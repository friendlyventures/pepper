import Foundation
import ImageIO
import VideoToolbox

struct ScreenQuality: Decodable, Equatable {
  let tier, fps, bitrate: Int

  static let profiles = [
    ScreenQuality(tier: 0, fps: 15, bitrate: 1_500_000),
    ScreenQuality(tier: 1, fps: 30, bitrate: 5_000_000),
    ScreenQuality(tier: 2, fps: 60, bitrate: 9_000_000)
  ]
}

// Transport admission does not mean a large keyframe arrived in time.
// A retry of a second large IDR in a short burst needs a smaller picture.
// Keep that size while moving, then restore the negotiated profile on fresh
// input. Never start a timer that publishes an unsolicited keyframe.
struct ScreenRepair {
  private var large = 0
  private var until = DispatchTime(uptimeNanoseconds: 0)
  private var bytes = 0
  private var probing = false
  private var cooldown = 6

  var shortEdge: Int? {
    switch large {
    case 0, 1: return nil
    case 2: return 480
    case 3: return 360
    case 4: return 240
    default: return 144
    }
  }

  // Under persistent loss leave time for the prior repair to drain.
  var retryInterval: UInt64 { large >= 4 ? 300_000_000 : 100_000_000 }

  mutating func input(at now: DispatchTime) {
    guard large > 0, now >= until else { return }
    // Try one step on a new capture, even after a long idle period. Going
    // straight back to full size can stall a constrained link for seconds.
    large -= 1
    probing = large > 0
    cooldown = 6
    until = now + .seconds(cooldown)
    bytes = 0
  }

  mutating func encoded(_ count: Int) { bytes = count }

  mutating func request(at now: DispatchTime) {
    if probing && now < until {
      // The larger picture needed a repair. Return to the last working
      // size immediately and give the link longer before trying again.
      large += 1
      cooldown = 18
    } else {
      if large == 1 && now >= until { large = 0 }
      // Consume an IDR only once even when several polls see one request.
      let thresholds = [64, 64, 40, 24, 12]
      if large < thresholds.count, bytes > thresholds[large] * 1024 { large += 1 }
    }
    probing = false
    bytes = 0
    until = now + .seconds(cooldown)
  }
}

/// ScreenCaptureKit emits idle notifications for static text. Keep the most
/// recent complete frame for IDR repair and retry a final, backpressured frame
/// without waiting for the presenter to move the pointer.
final class ScreenFrames: NSObject, @unchecked Sendable {
  let queue = DispatchQueue(label: "com.pepper.presentation", qos: .userInitiated)
  private let output: (AppleVideoEncoder.Frame) -> Bool
  private let stopped: () -> Void
  private var pixels: CVPixelBuffer?
  private var orientation = CGImagePropertyOrientation.up
  private let rotation = ScreenRotation()
  private var pending = false
  private(set) var closed = false
  private var keyframe = true
  private var lastContent: UInt64 = 0
  private var latestStamp: Int64 = 0
  private var quality = ScreenQuality.profiles[1]
  private var firstInput = DispatchTime.now()
  private var inputs = 0
  private let lock = NSLock()
  private var fastUntil = DispatchTime(uptimeNanoseconds: 0)
  private var overloadedUntil = DispatchTime(uptimeNanoseconds: 0)
  private var accelerated = false
  private var repair = ScreenRepair()
  private var failures = 0
  private var refinements = 0
  private lazy var encoder = AppleVideoEncoder(output: { [weak self] frame in
    guard let self else { return }
    self.lock.withLock { self.accelerated = frame.hardwareAccelerated == true }
    let delivered = self.output(frame)
    let stamp = frame.pts.value
    let keyBytes = frame.idr ? frame.bytes.count : 0
    self.queue.async {
      if keyBytes > 0 { self.repair.encoded(keyBytes) }
      guard delivered else { self.recover(); return }
      self.failures = 0
      self.refineWhenIdle(after: stamp)
    }
  }, failure: { [weak self] in self?.queue.async { [weak self] in self?.recover(encoderFailed: true) } })

  init(output: @escaping (AppleVideoEncoder.Frame) -> Bool, stopped: @escaping () -> Void) {
    self.output = output
    self.stopped = stopped
  }

  // The capture callback establishes available motion independently of
  // encoder pacing. A static desktop should not count as missed frames.
  var tiers: UInt8 { lock.withLock { accelerated && .now() < fastUntil ? 7 : 3 } }
  var overloaded: Bool { lock.withLock { .now() < overloadedUntil } }

  func adapt(_ value: ScreenQuality) {
    guard ScreenQuality.profiles.contains(value) else { return }
    queue.async { [weak self] in
      guard let self, !closed, quality != value else { return }
      self.quality = value
      // Do not manufacture a frame on an idle display. The next actual
      // update or repair will start the new format with parameter sets.
      self.refinements = 0
      self.keyframe = true
    }
  }

  static func size(points: CGSize, scale: CGFloat, reduced: Bool = false, repairEdge: Int? = nil) -> CGSize? {
    let w = points.width * scale, h = points.height * scale
    guard w.isFinite, h.isFinite, min(w, h) >= 16 else { return nil }
    var factor = min(1, (reduced ? 1280 : 1920) / max(w, h), (reduced ? 720 : 1080) / min(w, h))
    if let repairEdge {
      let repair = min(CGFloat(repairEdge) / min(w, h), CGFloat(repairEdge) * 16 / 9 / max(w, h))
      if repair * min(w, h) >= 16 { factor = min(factor, repair) }
    }
    let width = Int(w * factor) & ~1, height = Int(h * factor) & ~1
    guard min(width, height) >= 16 else { return nil }
    return CGSize(width: width, height: height)
  }

  func accept(_ image: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !closed else { return }
    let now = DispatchTime.now()
    repair.input(at: now)
    let elapsed = now.uptimeNanoseconds - firstInput.uptimeNanoseconds
    inputs += 1
    if elapsed >= 500_000_000 {
      if Double(inputs) * 1e9 / Double(elapsed) >= 50 {
        lock.withLock { fastUntil = now + .seconds(2) }
      }
      firstInput = now
      inputs = 0
    }
    pixels = image
    self.orientation = orientation
    refinements = failures == 0 ? 2 : 0
    submit()
  }

  // Static text can stay blurry if capture stops after a large change.
  // Refine with ordinary deltas, spaced from successful output. A later
  // submission supersedes the timer without retaining any frames in it.
  private func refineWhenIdle(after stamp: Int64) {
    guard refinements > 0, !closed, !pending, !keyframe, latestStamp == stamp else { return }
    queue.asyncAfter(deadline: .now() + .milliseconds(120)) { [weak self] in
      guard let self, !closed, !pending, !keyframe, refinements > 0,
            latestStamp == stamp else { return }
      refinements -= 1
      submit(refining: true)
    }
  }

  private func submit(refining: Bool = false) {
    guard !pending, !closed, let pixels else { return }
    let now = DispatchTime.now().uptimeNanoseconds
    let due = lastContent + (keyframe ? repair.retryInterval : 1_000_000_000 / UInt64(quality.fps))
    if now < due {
      retry(at: due)
      return
    }
    let stamp = CMTime(value: Int64(now / 1000), timescale: 1_000_000)
    // Rotate only the coalesced frame. The wire format has no orientation
    // field and a 180-degree flip still needs a new keyframe.
    guard let upright = rotation.apply(pixels, orientation, reduced: quality.tier == 0, repairEdge: repair.shortEdge) else {
      if !refining { stopStream() }
      return
    }
    if encoder.submit(upright, pts: stamp, bitrate: quality.bitrate, rotation: rotation.angle,
                      forceIDR: keyframe, fps: quality.fps) {
      keyframe = false
      latestStamp = stamp.value
      // Optional work must never delay a new capture or a requested repair.
      if !refining { lastContent = now }
    } else {
      refinements = 0
      if !refining {
        lock.withLock { overloadedUntil = .now() + .milliseconds(600) }
        retry(at: now + 12_000_000)
      }
    }
  }

  private func retry(at due: UInt64) {
    pending = true
    queue.asyncAfter(deadline: DispatchTime(uptimeNanoseconds: due)) { [weak self] in
      self?.pending = false
      self?.submit()
    }
  }

  private func recover(encoderFailed: Bool = false) {
    guard !closed else { return }
    // A locally oversized access unit cannot reach the transport at all.
    if encoderFailed { repair.encoded(VideoAnnexB.limit) }
    repair.request(at: .now())
    refinements = 0
    failures += 1
    if failures > 1 { lock.withLock { overloadedUntil = .now() + .milliseconds(600) } }
    guard failures <= 10 else {
      stopStream()
      return
    }
    keyframe = true
    submit()
  }

  func requestIDR() {
    queue.async { [weak self] in
      self?.repair.request(at: .now())
      self?.refinements = 0
      self?.keyframe = true
      self?.submit()
    }
  }

  func stopStream() {
    guard !closed else { return }
    invalidate()
    stopped()
  }

  private func invalidate() {
    guard !closed else { return }
    closed = true
    pixels = nil
    encoder.close()
  }

  func close() { queue.async { self.invalidate() } }
}

// iOS does not allow choosing SCStreamConfiguration.pixelFormat. Convert
// only if needed. Reuse bounded IOSurface pools for scale and rotation.
private final class ScreenPool {
  private var pool: CVPixelBufferPool?
  private var size = CGSize.zero

  func next(_ target: CGSize) -> CVPixelBuffer? {
    if size != target {
      let properties: [CFString: Any] = [
        kCVPixelBufferWidthKey: Int(target.width), kCVPixelBufferHeightKey: Int(target.height),
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]
      ]
      guard CVPixelBufferPoolCreate(nil, nil, properties as CFDictionary, &pool) == kCVReturnSuccess else { return nil }
      size = target
    }
    var output: CVPixelBuffer?
    let limit = [kCVPixelBufferPoolAllocationThresholdKey: 4] as CFDictionary
    guard let pool, CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(nil, pool, limit, &output) == kCVReturnSuccess
    else { return nil }
    return output
  }
}

final class ScreenRotation {
  private(set) var angle = 0
  private var session: VTPixelRotationSession?
  private var transfer: VTPixelTransferSession?
  private let converted = ScreenPool()
  private let rotated = ScreenPool()

  func apply(_ image: CVPixelBuffer, _ orientation: CGImagePropertyOrientation, copy: Bool = false,
             reduced: Bool = false, repairEdge: Int? = nil) -> CVPixelBuffer? {
    let source = CGSize(width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image))
    guard let size = ScreenFrames.size(points: source, scale: 1, reduced: reduced, repairEdge: repairEdge) else { return nil }
    var normalized = image
    if copy || source != size || CVPixelBufferGetPixelFormatType(image) != kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange {
      if transfer == nil, VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) != noErr {
        return nil
      }
      guard let transfer, let output = converted.next(size),
            VTPixelTransferSessionTransferImage(transfer, from: image, to: output) == noErr else { return nil }
      normalized = output
    }
    let rotation: CFString
    switch orientation {
    case .up: angle = 0; return normalized
    case .right: angle = 90; rotation = kVTRotation_CW90
    case .left: angle = 270; rotation = kVTRotation_CCW90
    case .down: angle = 180; rotation = kVTRotation_180
    default: return nil
    }
    if session == nil, VTPixelRotationSessionCreate(nil, &session) != noErr { return nil }
    let target = angle == 180 ? size : CGSize(width: size.height, height: size.width)
    guard let session, VTSessionSetProperty(session, key: kVTPixelRotationPropertyKey_Rotation,
                                          value: rotation) == noErr,
          let output = rotated.next(target),
          VTPixelRotationSessionRotateImage(session, normalized, output) == noErr else { return nil }
    return output
  }

  deinit {
    if let transfer { VTPixelTransferSessionInvalidate(transfer) }
    if let session { VTPixelRotationSessionInvalidate(session) }
  }
}

@MainActor protocol AppleScreenSelection: AnyObject {
  func present()
  func close()
  var tiers: UInt8 { get }
  var overloaded: Bool { get }
  func adapt(_ quality: ScreenQuality)
  func requestIDR()
}
