import Foundation
import ImageIO
import VideoToolbox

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
  private var failures = 0
  private var refinements = 0
  private lazy var encoder = AppleVideoEncoder(output: { [weak self] frame in
    guard let self else { return }
    let delivered = self.output(frame)
    let stamp = frame.pts.value
    self.queue.async {
      guard delivered else { self.recover(); return }
      self.failures = 0
      self.refineWhenIdle(after: stamp)
    }
  }, failure: { [weak self] in self?.queue.async { [weak self] in self?.recover() } })

  init(output: @escaping (AppleVideoEncoder.Frame) -> Bool, stopped: @escaping () -> Void) {
    self.output = output
    self.stopped = stopped
  }

  static func size(points: CGSize, scale: CGFloat) -> CGSize? {
    let w = points.width * scale, h = points.height * scale
    guard w.isFinite, h.isFinite, min(w, h) >= 16 else { return nil }
    let factor = min(1, 1920 / max(w, h), 1080 / min(w, h))
    let width = Int(w * factor) & ~1, height = Int(h * factor) & ~1
    guard min(width, height) >= 16 else { return nil }
    return CGSize(width: width, height: height)
  }

  func accept(_ image: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !closed else { return }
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
    let due = lastContent + (keyframe ? 100_000_000 : 33_333_333)
    if now < due {
      retry(at: due)
      return
    }
    let stamp = CMTime(value: Int64(now / 1000), timescale: 1_000_000)
    // Rotate only the coalesced frame. The wire format has no orientation
    // field and a 180-degree flip still needs a new keyframe.
    guard let upright = rotation.apply(pixels, orientation) else {
      if !refining { stopStream() }
      return
    }
    if encoder.submit(upright, pts: stamp, bitrate: 5_000_000, rotation: rotation.angle, forceIDR: keyframe) {
      keyframe = false
      latestStamp = stamp.value
      // Optional work must never delay a new capture or a requested repair.
      if !refining { lastContent = now }
    } else {
      refinements = 0
      if !refining { retry(at: now + 12_000_000) }
    }
  }

  private func retry(at due: UInt64) {
    pending = true
    queue.asyncAfter(deadline: DispatchTime(uptimeNanoseconds: due)) { [weak self] in
      self?.pending = false
      self?.submit()
    }
  }

  private func recover() {
    guard !closed else { return }
    refinements = 0
    failures += 1
    guard failures <= 10 else {
      stopStream()
      return
    }
    keyframe = true
    submit()
  }

  func requestIDR() {
    queue.async { [weak self] in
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

  func apply(_ image: CVPixelBuffer, _ orientation: CGImagePropertyOrientation, copy: Bool = false) -> CVPixelBuffer? {
    let source = CGSize(width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image))
    guard let size = ScreenFrames.size(points: source, scale: 1) else { return nil }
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
