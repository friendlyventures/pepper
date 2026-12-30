import Foundation
import VideoToolbox

// Serialize VT operations. Keep capture shallow, but admit a short burst of
// ordered, compressed pictures for decode. Never wait on capture or transport.
// Closing invalidates queued and pending results.
private final class VideoWorker {
  private let queue: DispatchQueue
  private let capacity: Int
  private let lock = NSLock()
  private var closed = false
  private var count = 0
  private var reportingLoss = false

  init(_ label: String, capacity: Int = 2) {
    self.capacity = capacity
    queue = DispatchQueue(label: "com.pepper.video." + label, qos: .userInitiated)
  }

  var active: Bool { lock.withLock { !closed } }

  func submit(onLoss: (() -> Void)? = nil, _ work: @escaping () -> Void) -> Bool {
    lock.withLock {
      guard !closed else { return false }
      guard count < capacity else {
        if let onLoss { scheduleLoss(onLoss) }
        return false
      }
      count += 1
      let submitted = DispatchTime.now()
      queue.async { [self] in
        if active {
          if let onLoss, DispatchTime.now() > submitted + .milliseconds(150) { onLoss() }
          else { work() }
        }
        lock.withLock { count -= 1 }
      }
      return true
    }
  }

  func loss(_ work: @escaping () -> Void) {
    lock.withLock { scheduleLoss(work) }
  }

  // Called under lock. A dropped compressed frame breaks the prediction
  // chain. Enqueue that boundary before accepting another frame.
  private func scheduleLoss(_ work: @escaping () -> Void) {
    guard !closed, !reportingLoss else { return }
    reportingLoss = true
    queue.async { [self] in
      lock.withLock { reportingLoss = false }
      if active { work() }
    }
  }

  func close(_ release: @escaping () -> Void) {
    lock.withLock {
      guard !closed else { return }
      closed = true
      queue.async { release() }
    }
  }
}

private func validSize(_ width: Int, _ height: Int) -> Bool {
  min(width, height) >= 16 && min(width, height) <= 1080 && max(width, height) <= 1920 &&
    width.isMultiple(of: 2) && height.isMultiple(of: 2)
}

private func hardware(_ session: VTSession, _ key: CFString) -> Bool {
  var value: Unmanaged<CFTypeRef>?
  guard VTSessionCopyProperty(session, key: key, allocator: nil, valueOut: &value) == noErr else { return false }
  return value?.takeRetainedValue() as? Bool == true
}

// CompleteFrames and synchronous decode fence these per-frame callback results.
private final class VTResult<Value>: @unchecked Sendable {
  var value: Value?
}

final class AppleVideoEncoder {
  struct Frame {
    let bytes: Data
    let pts: CMTime
    let idr: Bool
    let width: Int
    let height: Int
    let hardwareAccelerated: Bool?
  }

  private let worker = VideoWorker("encode")
  private let output: (Frame) -> Void
  private let failure: () -> Void
  private var session: VTCompressionSession?
  private var size = CGSize.zero
  private var rotation = 0
  private var bitrate = 0
  private var previous = CMTime.invalid
  private var accelerated: Bool?

  init(output: @escaping (Frame) -> Void, failure: @escaping () -> Void) {
    self.output = output
    self.failure = failure
  }

  // Supply upright NV12 frames. Rotation identifies a change of capture
  // orientation (including 180 degrees), not a transform for the receiver.
  // False means this frame was not admitted. Retry outstanding IDR requests.
  func submit(_ pixels: CVPixelBuffer, pts: CMTime, bitrate: Int, rotation: Int = 0,
              forceIDR: Bool = false, fps: Int = 30) -> Bool {
    let width = CVPixelBufferGetWidth(pixels), height = CVPixelBufferGetHeight(pixels)
    let type = CVPixelBufferGetPixelFormatType(pixels)
    guard validSize(width, height), [0, 90, 180, 270].contains(rotation), pts.isNumeric,
          type == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
            type == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
          bitrate > 0, bitrate <= Int(Int32.max) else { return false }
    return worker.submit { [self] in
      let next = CGSize(width: width, height: height)
      // Restart the rate controller on an explicit recovery keyframe. Forcing
      // a warm encoder can spend the accumulated bitrate budget in one burst.
      if forceIDR || next != size || self.rotation != rotation || (previous.isValid && pts <= previous) {
        reset()
        size = next
        self.rotation = rotation
      }
      let force = session == nil
      if session == nil { session = create(width, height, bitrate, fps) }
      guard let session, let sample = compress(session, pixels, pts, bitrate, force),
            let packet = VideoAnnexB.encode(sample), !force || packet.idr else {
        reset()
        if worker.active { failure() }
        return
      }
      previous = pts
      if worker.active {
        // Transport metadata describes the visible NV12 picture, never the
        // macroblock-padded H.264 raster (for example 1080 versus 1088).
        output(Frame(bytes: packet.bytes, pts: pts, idr: packet.idr, width: width, height: height,
                     hardwareAccelerated: accelerated))
      }
    }
  }

  private func create(_ width: Int, _ height: Int, _ target: Int, _ fps: Int) -> VTCompressionSession? {
    var encoder: VTCompressionSession?
    // Hardware preferred by default. Avoid the High-only low-latency preset
    // to remain decodable by constrained-baseline mobile receivers.
    guard VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height),
      codecType: kCMVideoCodecType_H264, encoderSpecification: nil, imageBufferAttributes: nil,
      compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &encoder) == noErr,
      let encoder else { return nil }
    // Some VideoToolbox encoders reject Constrained Baseline after a
    // successful session creation. Keep the same H.264 baseline family
    // and low-delay settings for both camera and screen on those encoders.
    let profile = kVTCompressionPropertyKey_ProfileLevel
    let constrained = VTSessionSetProperty(encoder, key: profile, value: kVTProfileLevel_H264_ConstrainedBaseline_AutoLevel)
    let settings: [CFString: Any] = [
      kVTCompressionPropertyKey_RealTime: true,
      kVTCompressionPropertyKey_AllowFrameReordering: false,
      kVTCompressionPropertyKey_ExpectedFrameRate: fps,
      kVTCompressionPropertyKey_MaxKeyFrameInterval: 120,
    ]
    guard constrained == noErr ||
            VTSessionSetProperty(encoder, key: profile, value: kVTProfileLevel_H264_Baseline_AutoLevel) == noErr,
          VTSessionSetProperties(encoder, propertyDictionary: settings as CFDictionary) == noErr,
          setBitrate(target, on: encoder),
          VTCompressionSessionPrepareToEncodeFrames(encoder) == noErr else {
      VTCompressionSessionInvalidate(encoder)
      return nil
    }
    if #available(iOS 17.4, *) {
      accelerated = hardware(encoder, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder)
    }
    return encoder
  }

  private func setBitrate(_ target: Int, on encoder: VTCompressionSession) -> Bool {
    guard VTSessionSetProperty(encoder, key: kVTCompressionPropertyKey_AverageBitRate,
                               value: NSNumber(value: target)) == noErr else { return false }
    // Aim for 125% of the target over a quarter second. Codec support
    // varies, so the packetizer always enforces its own hard size limit.
    let bytes = max(1, target * 5 / 128)
    let limits = [NSNumber(value: bytes), NSNumber(value: 0.25)] as CFArray
    VTSessionSetProperty(encoder, key: kVTCompressionPropertyKey_DataRateLimits, value: limits)
    bitrate = target
    return true
  }

  private func compress(_ session: VTCompressionSession, _ pixels: CVPixelBuffer,
                        _ pts: CMTime, _ target: Int, _ force: Bool) -> CMSampleBuffer? {
    guard target == bitrate || setBitrate(target, on: session) else { return nil }
    let result = VTResult<CMSampleBuffer>()
    let options = force ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let status = VTCompressionSessionEncodeFrame(session, imageBuffer: pixels, presentationTimeStamp: pts,
      duration: .invalid, frameProperties: options, infoFlagsOut: nil) { error, flags, sample in
      if error == noErr && !flags.contains(.frameDropped) { result.value = sample }
    }
    guard status == noErr,
          VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: pts) == noErr
    else { return nil }
    return result.value
  }

  private func reset() {
    if let session { VTCompressionSessionInvalidate(session) }
    session = nil
    previous = .invalid
  }

  func close() { worker.close { [self] in reset() } }
  deinit { reset() }
}

final class AppleVideoDecoder {
  private let worker = VideoWorker("decode", capacity: 4)
  private let output: (CVPixelBuffer, CMTime, Bool?) -> Void
  private let needsIDR: () -> Void
  private var session: VTDecompressionSession?
  private var format: CMVideoFormatDescription?
  private var accelerated: Bool?
  private var waiting = false

  init(output: @escaping (CVPixelBuffer, CMTime, Bool?) -> Void, needsIDR: @escaping () -> Void) {
    self.output = output
    self.needsIDR = needsIDR
  }

  // Pass discontinuity on the first complete access unit following a loss.
  func submit(_ bytes: Data, pts: CMTime, discontinuity: Bool = false,
              expectedSize: CGSize? = nil, expectedIDR: Bool? = nil) -> Bool {
    guard bytes.count <= VideoAnnexB.limit, pts.isNumeric else {
      worker.loss { [self] in lost() }
      return false
    }
    return worker.submit(onLoss: { [self] in lost() }) { [self] in
      if discontinuity { reset() }
      guard let picture = VideoAnnexB.decode(bytes),
            expectedIDR == nil || expectedIDR == (picture.format != nil) else { lost(); return }
      if let next = picture.format, format != next {
        reset()
        guard create(next) else { lost(); return }
      }
      guard let session, let format, let sample = picture.sample(using: format, pts: pts) else {
        lost()
        return
      }
      let result = VTResult<CVPixelBuffer>()
      // Clear both async and temporal flags so no frames wait for reordering.
      let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample,
        flags: [], infoFlagsOut: nil) { error, flags, pixels, _, _ in
        if error == noErr && !flags.contains(.frameDropped) { result.value = pixels }
      }
      guard status == noErr, let pixels = result.value,
            expectedSize == nil || expectedSize == CVImageBufferGetCleanRect(pixels).size else { lost(); return }
      waiting = false
      if worker.active { output(pixels, pts, accelerated) }
    }
  }

  private func create(_ next: CMVideoFormatDescription) -> Bool {
    let dimensions = CMVideoFormatDescriptionGetDimensions(next)
    guard validSize(Int(dimensions.width), Int(dimensions.height)) else { return false }
    let attributes: [CFString: Any] = [
      kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]
    ]
    var decoder: VTDecompressionSession?
    guard VTDecompressionSessionCreate(allocator: nil, formatDescription: next,
      decoderSpecification: nil, imageBufferAttributes: attributes as CFDictionary,
      outputCallback: nil, decompressionSessionOut: &decoder) == noErr, let decoder else { return false }
    VTSessionSetProperty(decoder, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    if #available(iOS 17.0, *) {
      accelerated = hardware(decoder, kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder)
    }
    format = next
    session = decoder
    return true
  }

  private func lost() {
    reset()
    if !waiting && worker.active {
      waiting = true
      needsIDR()
    }
  }

  private func reset() {
    if let session { VTDecompressionSessionInvalidate(session) }
    session = nil
    format = nil
  }

  func close() { worker.close { [self] in reset() } }
  deinit { reset() }
}
