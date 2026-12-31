// From apps/desktop/macos, no live window, picker, camera or display access:
// xcrun swiftc -O -j 2 macos/Pepper/Bridge/CallScreen.swift ../../mobile/modules/pepper-iroh/ios/{ScreenFrames,Video/AppleVideoCodec,Video/VideoAnnexB}.swift tests/CallScreenTest.swift -o /tmp/pepper-presentation
import AppKit
import ScreenCaptureKit

private func picture(_ value: Int32) -> CVPixelBuffer {
  var pixel: CVPixelBuffer?
  precondition(CVPixelBufferCreate(nil, 1920, 1080, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &pixel) == kCVReturnSuccess)
  let p = pixel!
  CVPixelBufferLockBaseAddress(p, [])
  for plane in 0...1 {
    let ptr = CVPixelBufferGetBaseAddressOfPlane(p, plane)!
    let stride = CVPixelBufferGetBytesPerRowOfPlane(p, plane)
    memset(ptr, plane == 0 ? value : 128, stride * CVPixelBufferGetHeightOfPlane(p, plane))
    if plane == 0 {
      // One- and two-pixel bars stand in for text stems at native scale.
      for y in 64..<192 {
        for x in Swift.stride(from: 16, to: 1840, by: 8) {
          memset(ptr.advanced(by: y * stride + x), 16, 1 + y % 2)
        }
      }
    }
  }
  CVPixelBufferUnlockBaseAddress(p, [])
  return p
}

@main struct ScreenTest {
  @MainActor static func main() {
    // Two oversized IDRs need another repair, not the same oversized
    // packet. Several polls of one request only count its bytes once.
    let now = DispatchTime.now()
    var repair = ScreenRepair()
    let portrait = CGSize(width: 720, height: 1280)
    func repairedSize() -> CGSize? {
      ScreenFrames.size(points: portrait, scale: 1, reduced: true, repairEdge: repair.shortEdge)
    }
    repair.encoded(204_113)
    repair.request(at: now)
    repair.request(at: now)
    precondition(repairedSize() == portrait)
    repair.encoded(204_113)
    repair.request(at: now + .seconds(1))
    precondition(repairedSize() == CGSize(width: 480, height: 852))
    repair.encoded(48_000)
    repair.request(at: now + .seconds(2))
    precondition(repairedSize() == CGSize(width: 360, height: 640))
    repair.encoded(15_000)
    repair.request(at: now + .seconds(3))
    repair.input(at: now + .seconds(5))
    precondition(repairedSize() == CGSize(width: 360, height: 640))
    repair.encoded(35_000)
    repair.request(at: now + .seconds(5))
    precondition(repairedSize() == CGSize(width: 240, height: 426))
    precondition(repair.retryInterval == 300_000_000)
    repair.encoded(35_000)
    repair.request(at: now + .seconds(6))
    precondition(repairedSize() == CGSize(width: 144, height: 256))
    // Even a long idle only promotes one step. If that probe fails, the
    // previous size holds for 18 seconds, then fresh input climbs gradually.
    repair.input(at: now + .seconds(60))
    precondition(repairedSize()?.width == 240)
    repair.encoded(35_000)
    repair.request(at: now + .seconds(61))
    repair.input(at: now + .seconds(78))
    precondition(repairedSize()?.width == 144)
    for (index, width) in [240, 360, 480, 720].enumerated() {
      repair.input(at: now + .seconds(79 + 6 * index))
      precondition(repairedSize()?.width == CGFloat(width))
    }

    let cfg = CallScreen.configuration(points: CGSize(width: 1080, height: 1920), scale: 2)!
    precondition(cfg.width == 1080 && cfg.height == 1920 && !cfg.capturesAudio && cfg.preservesAspectRatio)
    precondition(CallScreen.configuration(points: .zero, scale: 1) == nil)
    var cancelled = false
    let noGrant = CallScreen(valid: { false }, selected: { fatalError() },
                             stopped: { cancelled = true })
    noGrant.present()
    precondition(cancelled)

    let signal = DispatchSemaphore(value: 0)
    var frame: AppleVideoEncoder.Frame?
    var count = 0
    let sink = ScreenFrames(output: { next in
      count += 1
      if count == 1 { return false }
      frame = next
      signal.signal()
      return true
    }, stopped: { fatalError("unexpected stop") })
    let first = picture(40), last = picture(220)
    let rotation = ScreenRotation()
    precondition(ScreenFrames.size(points: CGSize(width: 402, height: 874), scale: 3) == CGSize(width: 882, height: 1920))
    precondition(ScreenFrames.size(points: .zero, scale: 3) == nil)
    precondition(rotation.apply(last, .up) === last)
    var rgb: CVPixelBuffer?
    precondition(CVPixelBufferCreate(nil, 384, 216, kCVPixelFormatType_32BGRA,
      [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &rgb) == kCVReturnSuccess)
    let converted = rotation.apply(rgb!, .right)!
    precondition(CVPixelBufferGetPixelFormatType(converted) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange)
    precondition(CVPixelBufferGetWidth(converted) == 216 && CVPixelBufferGetHeight(converted) == 384)
    for (orientation, x, y, dx, dy) in [(CGImagePropertyOrientation.right, 999, 16, 0, 3),
                                          (.down, 1903, 999, -3, 0), (.left, 80, 1903, 0, -3)] {
      let rotated = rotation.apply(last, orientation)!
      CVPixelBufferLockBaseAddress(rotated, .readOnly)
      let stride = CVPixelBufferGetBytesPerRowOfPlane(rotated, 0)
      let base = CVPixelBufferGetBaseAddressOfPlane(rotated, 0)!
      precondition(base.load(fromByteOffset: y * stride + x, as: UInt8.self) == 16)
      precondition(base.load(fromByteOffset: (y + dy) * stride + x + dx, as: UInt8.self) == 220)
      CVPixelBufferUnlockBaseAddress(rotated, .readOnly)
    }
    sink.queue.sync { sink.accept(first) }
    precondition(signal.wait(timeout: .now() + 2) == .success)
    precondition(frame!.idr && count == 2)
    // A rejected frame already forced a fresh IDR. Do not pile more work
    // onto the same backpressured presentation without new screen input.
    precondition(signal.wait(timeout: .now() + 0.3) == .timedOut)
    sink.queue.sync { sink.accept(last) }
    for _ in 0..<3 {
      precondition(signal.wait(timeout: .now() + 2) == .success)
      precondition(!frame!.idr)
    }
    precondition(signal.wait(timeout: .now() + 0.3) == .timedOut)
    let prior = frame!.pts
    sink.queue.sync {
      for _ in 0..<80 { sink.accept(first) }
      sink.accept(last)
    }
    // Explicit repair wins over the idle refinements of the burst.
    sink.requestIDR()
    precondition(signal.wait(timeout: .now() + 2) == .success)
    precondition(signal.wait(timeout: .now() + 2) == .success)
    if signal.wait(timeout: .now() + 0.3) == .success {
      // Under scheduler pressure the coalesced update can beat the repair.
      precondition(signal.wait(timeout: .now() + 0.3) == .timedOut)
    }
    let after = count
    precondition((7...8).contains(after))
    let packet = frame!
    precondition(packet.idr && packet.pts > prior && packet.width == 1920 && packet.height == 1080)
    let decoder = AppleVideoDecoder(output: { image, _, _ in
      CVPixelBufferLockBaseAddress(image, .readOnly)
      let bytes = CVPixelBufferGetBaseAddressOfPlane(image, 0)!.assumingMemoryBound(to: UInt8.self)
      let row = CVPixelBufferGetBytesPerRowOfPlane(image, 0) * 80
      precondition(bytes[row + 19] > 180 && bytes[row + 16] < 60)
      CVPixelBufferUnlockBaseAddress(image, .readOnly)
      signal.signal()
    }, needsIDR: { fatalError("unexpected recovery") })
    precondition(decoder.submit(packet.bytes, pts: packet.pts))
    precondition(signal.wait(timeout: .now() + 2) == .success)
    decoder.close()
    precondition(signal.wait(timeout: .now() + 0.3) == .timedOut)
    // An idle change of target must not produce an unsolicited picture.
    // A repair then uses the new bound, including the original full image
    // on recovery without requiring another capture callback.
    sink.adapt(ScreenQuality.profiles[0])
    precondition(signal.wait(timeout: .now() + 0.15) == .timedOut)
    sink.requestIDR()
    precondition(signal.wait(timeout: .now() + 2) == .success)
    let reduced = frame!
    precondition(reduced.idr && reduced.width == 1280 && reduced.height == 720)
    sink.adapt(ScreenQuality.profiles[2])
    sink.requestIDR()
    precondition(signal.wait(timeout: .now() + 2) == .success)
    precondition(frame!.pts > reduced.pts && frame!.idr && frame!.width == 1920 && frame!.height == 1080)
    sink.queue.sync { sink.accept(first) }
    precondition(signal.wait(timeout: .now() + 2) == .success)
    sink.close()
    sink.requestIDR()
    sink.queue.sync { sink.accept(first) }
    precondition(signal.wait(timeout: .now() + 0.15) == .timedOut)
    print("1920x1080. Recovered missed static frame. 81 updates coalesced to", after - 5,
          "frames. Static IDR bytes", packet.bytes.count, "thin strokes decoded. Clean stop.")
  }
}
