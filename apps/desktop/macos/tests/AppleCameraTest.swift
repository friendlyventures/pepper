// From apps/desktop/macos. Permission and capture are simulated; the codec is real.
// xcrun swiftc -j 2 ../../mobile/modules/pepper-iroh/ios/Video/*.swift tests/AppleCameraTest.swift \
//   -o /tmp/pepper-camera-test && /tmp/pepper-camera-test
import AVFoundation

private final class FakeSource: AppleCameraSource {
  private(set) var position: AVCaptureDevice.Position?
  private(set) var frame: ((CVPixelBuffer, CMTime, Int, Bool) -> Void)?
  private(set) var interrupted: (() -> Void)?
  var available = true
  let tiers: UInt8 = 31
  private(set) var queue: DispatchQueue!
  func configure(_ quality: CameraQuality) -> Bool {
    dispatchPrecondition(condition: .onQueue(queue))
    return true
  }
  let stopped = DispatchSemaphore(value: 0)

  func start(position: AVCaptureDevice.Position, queue: DispatchQueue,
             active: @escaping () -> Bool, interrupted: @escaping () -> Void,
             frame: @escaping (CVPixelBuffer, CMTime, Int, Bool) -> Void) -> Bool {
    dispatchPrecondition(condition: .onQueue(queue))
    precondition(active())
    self.queue = queue
    self.position = position
    self.interrupted = interrupted
    self.frame = frame
    return available
  }

  func stop() { stopped.signal() }

  func emit(_ pixels: CVPixelBuffer, _ index: Int) {
    frame!(pixels, CMTime(value: Int64(index), timescale: 30), 0, position == .front)
  }
}

private func target(_ w: Int, _ h: Int) -> CVPixelBuffer {
  var result: CVPixelBuffer?
  let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary
  precondition(CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                                   attrs, &result) == kCVReturnSuccess)
  let pixels = result!
  CVPixelBufferLockBaseAddress(pixels, [])
  defer { CVPixelBufferUnlockBaseAddress(pixels, []) }
  let base = CVPixelBufferGetBaseAddressOfPlane(pixels, 0)!
  let stride = CVPixelBufferGetBytesPerRowOfPlane(pixels, 0)
  for y in 0..<h {
    memset(base + y * stride, 210, w/2)
    memset(base + y * stride + w/2, 40, w/2)
  }
  memset(CVPixelBufferGetBaseAddressOfPlane(pixels, 1)!, 128, CVPixelBufferGetBytesPerRowOfPlane(pixels, 1) * h/2)
  return pixels
}

private func verify(_ frame: AppleVideoEncoder.Frame, width: Int, height: Int) {
  precondition(frame.idr && frame.width == width && frame.height == height)
  let format = VideoAnnexB.decode(frame.bytes)!.format!
  let size = CMVideoFormatDescriptionGetPresentationDimensions(format, usePixelAspectRatio: false,
                                                               useCleanAperture: true)
  precondition(size == CGSize(width: width, height: height))
  let ready = DispatchSemaphore(value: 0)
  let decoder = AppleVideoDecoder(output: { pixels, _, _ in
    let visible = CVImageBufferGetCleanRect(pixels)
    precondition(visible.size == size)
    CVPixelBufferLockBaseAddress(pixels, .readOnly)
    let base = CVPixelBufferGetBaseAddressOfPlane(pixels, 0)!
    precondition(base.load(fromByteOffset: 20, as: UInt8.self) > 180)
    precondition(base.load(fromByteOffset: width - 20, as: UInt8.self) < 75)
    CVPixelBufferUnlockBaseAddress(pixels, .readOnly)
    ready.signal()
  }, needsIDR: { fatalError("Invalid keyframe") })
  precondition(decoder.submit(frame.bytes, pts: frame.pts, expectedSize: size, expectedIDR: true))
  precondition(ready.wait(timeout: .now() + 3) == .success)
  decoder.close()

  let mismatch = AppleVideoDecoder(output: { _, _, _ in fatalError("Presented mismatched dimensions") },
                                   needsIDR: { ready.signal() })
  precondition(mismatch.submit(frame.bytes, pts: frame.pts,
                               expectedSize: CGSize(width: width + 2, height: height), expectedIDR: true))
  precondition(ready.wait(timeout: .now() + 3) == .success)
  mismatch.close()
}

@main struct AppleCameraTest {
  @MainActor static func expect(_ condition: () -> Bool) async throws {
    for _ in 0..<300 {
      if condition() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    fatalError("Timed out")
  }

  @MainActor static func main() async throws {
    var permission = AVAuthorizationStatus.notDetermined
    var grant: ((Bool) -> Void)?
    var sources: [FakeSource] = []
    var previews: [Bool] = []
    var packets: [AppleVideoEncoder.Frame] = []
    var available = true
    var frontAttached = false
    var rearAttached = false
    let access = AppleCamera.Permission(
      present: { $0 == .front ? frontAttached : rearAttached },
      status: { permission }, request: { grant = $0 })
    let camera = AppleCamera(permission: access,
      makeSource: {
        let source = FakeSource()
        source.available = available
        sources.append(source)
        return source
      }, preview: { _, mirror in previews.append(mirror) },
      output: { frame in DispatchQueue.main.async { packets.append(frame) } }, state: { _ in })
    func start() { camera.start(position: .front, sending: true, bitrate: 4_000_000) }
    start()
    precondition(camera.state == .unavailable && sources.isEmpty && grant == nil)
    frontAttached = true
    precondition(!access.canFlip)
    rearAttached = true
    precondition(access.canFlip)
    start()
    precondition(camera.state == .requesting)
    let delayed = grant!
    camera.interrupt()
    precondition(camera.state == .interrupted)
    start()
    permission = .denied
    grant!(false)
    try await expect { camera.state == .denied }
    permission = .authorized
    delayed(true)
    await Task.yield()
    precondition(sources.allSatisfy { $0.position == nil })
    permission = .notDetermined
    start()
    camera.setSending(false)
    let revoked = grant!
    camera.start(position: .front, sending: false, bitrate: 3_000_000)
    permission = .authorized
    revoked(true)
    grant!(true)
    try await expect { camera.state == .previewing }
    precondition(sources.dropLast().allSatisfy { $0.position == nil })
    let front = sources.last!
    let landscape = target(1920, 1080)
    for i in 0..<90 { front.emit(landscape, i) }
    try await expect { previews == [true] }
    precondition(packets.isEmpty)
    camera.setSending(true)
    front.emit(landscape, 90)
    try await expect { packets.count == 1 }
    verify(packets[0], width: 1920, height: 1080)
    camera.setBitrate(2_000_000)
    camera.requestIDR()
    front.emit(landscape, 91)
    try await expect { packets.count == 2 && previews.count == 3 }
    precondition(packets[1].idr)
    camera.setSending(false)
    front.emit(landscape, 92)
    camera.switchCamera(to: .back)
    try await expect { camera.state == .previewing }
    precondition(front.stopped.wait(timeout: .now()) == .success)
    let back = sources.last!
    precondition(back.position == .back && previews.count == 3)
    front.interrupted!()
    front.emit(landscape, 93)
    camera.setSending(true)
    back.emit(target(1080, 1920), 94)
    try await expect { packets.count == 3 && previews.count == 4 }
    precondition(!previews.last!)
    verify(packets[2], width: 1080, height: 1920)
    back.interrupted!()
    back.emit(landscape, 95)
    try await expect { camera.state == .interrupted }
    camera.setForeground(true)
    precondition(camera.state == .interrupted)
    available = false
    start()
    try await expect { camera.state == .unavailable }
    available = true
    start()
    try await expect { camera.state == .sending }
    let last = sources.last!
    camera.setForeground(false)
    last.emit(landscape, 96)
    camera.setForeground(true)
    precondition(camera.state == .interrupted)
    start()
    try await expect { camera.state == .sending }
    // Reconfigure the live source without a new grant or a publication.
    // A delayed 1080p callback must not undo a downshift. At 15 fps the
    // extra sample one tick later must not become a second packet.
    let source = sources.last!
    let small = target(640, 480)
    camera.adapt(.init(tier: 0, fps: 15, bitrate: 500_000))
    source.queue.sync {
      source.emit(landscape, 97)
      source.emit(small, 98)
      source.emit(small, 99)
    }
    try await expect { packets.count == 4 }
    verify(packets[3], width: 640, height: 480)
    camera.adapt(.init(tier: 4, fps: 60, bitrate: 6_000_000))
    source.queue.sync {
      source.emit(landscape, 98)
      source.emit(landscape, 100)
    }
    try await expect { packets.count == 5 }
    verify(packets[4], width: 1920, height: 1080)
    precondition(packets[4].pts > packets[3].pts && sources.last === source)
    let count = previews.count
    source.emit(landscape, 101)
    camera.close()
    start()
    try await Task.sleep(for: .milliseconds(100))
    precondition(camera.state == .stopped && previews.count == count && packets.count == 5)
    print("Permission, preview bounds, front-only mirroring, 1080p metadata both ways, IDR, flip, loss, background and close passed")
  }
}
