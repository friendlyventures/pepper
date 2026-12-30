// From apps/desktop/macos:
// xcrun swiftc -O -j 2 ../../mobile/modules/pepper-iroh/ios/Video/*.swift tests/AppleVideoTest.swift \
//   -o /tmp/pepper-video && /tmp/pepper-video
import Foundation
import VideoToolbox

private func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e6 }
private func pts(_ i: Int) -> CMTime { CMTime(value: Int64(i), timescale: 30) }
private func wait(_ signal: DispatchSemaphore) {
  precondition(signal.wait(timeout: .now() + 3) == .success)
}

// Moving two-tone target over a scrolling, textured luma field. No capture.
private func pattern(_ width: Int, _ height: Int, _ i: Int) -> CVPixelBuffer {
  var buffer: CVPixelBuffer?
  let attributes = [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary
  precondition(CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                                   attributes, &buffer) == kCVReturnSuccess)
  let image = buffer!
  CVPixelBufferLockBaseAddress(image, [])
  defer { CVPixelBufferUnlockBaseAddress(image, []) }
  let base = CVPixelBufferGetBaseAddressOfPlane(image, 0)!
  let stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
  for y in 0..<height {
    let row = (base + stride * y).assumingMemoryBound(to: UInt8.self)
    for x in 0..<width {
      let u = x + i * 3
      row[x] = UInt8(32 + ((u ^ y) & 127) + ((u * y) & 31))
    }
    if y < 64 { memset(row, 220, 64) }
    if y >= height / 3 && y < height / 2 {
      let start = i * 9 % (width / 2)
      memset(row + start, 24, width / 8)
      memset(row + start + width / 8, 232, width / 8)
    }
  }
  memset(CVPixelBufferGetBaseAddressOfPlane(image, 1)!, 128, CVPixelBufferGetBytesPerRowOfPlane(image, 1) * (height / 2))
  return image
}

private func check(_ pixels: CVPixelBuffer, _ width: Int, _ height: Int) {
  precondition(CVPixelBufferGetWidth(pixels) == width && CVPixelBufferGetHeight(pixels) == height)
  CVPixelBufferLockBaseAddress(pixels, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
  let stride = CVPixelBufferGetBytesPerRowOfPlane(pixels, 0)
  let base = CVPixelBufferGetBaseAddressOfPlane(pixels, 0)!
  precondition(base.load(fromByteOffset: 16 * stride + 16, as: UInt8.self) > 175)
}

private func controls() {
  let ready = DispatchSemaphore(value: 0)
  var frame: AppleVideoEncoder.Frame?
  var recovery = false
  var image: CVPixelBuffer?
  let encoder = AppleVideoEncoder(output: { frame = $0; ready.signal() }, failure: { fatalError("encode") })
  let decoder = AppleVideoDecoder(output: { pixels, _, _ in image = pixels; ready.signal() },
                                  needsIDR: { recovery = true; ready.signal() })
  for i in 0...5 {
    let w = i < 4 ? 320 : 240, h = i < 4 ? 240 : 320
    let rotation = i == 5 ? 270 : i >= 4 ? 90 : 0
    precondition(encoder.submit(pattern(w, h, i), pts: pts(i), bitrate: i < 2 ? 400_000 : 800_000,
                                rotation: rotation, forceIDR: i == 3))
    wait(ready)
    let packet = frame!
    precondition(packet.pts == pts(i))
    if i == 0 || i >= 3 { precondition(packet.idr) }
    if i == 1 {
      precondition(!packet.idr)
      precondition(decoder.submit(packet.bytes, pts: packet.pts, discontinuity: true))
      wait(ready)
      precondition(recovery)
      recovery = false
      continue
    }
    if i == 2 { continue }
    image = nil
    precondition(decoder.submit(packet.bytes, pts: packet.pts))
    wait(ready)
    precondition(!recovery)
    check(image!, w, h)
  }
  decoder.close()
  encoder.close()
  precondition(!decoder.submit(frame!.bytes, pts: pts(6)))
  precondition(VideoAnnexB.decode(Data([0,0,1,0x65])) == nil)
  precondition(VideoAnnexB.decode(Data([0,0,1,0x41,128]))?.bytes == Data([0,0,0,2,0x41,128]))
  // Hold the consumer. There is room for just one more frame. Closing while
  // the first is being delivered must suppress the pending one.
  let resume = DispatchSemaphore(value: 0)
  let busy = AppleVideoEncoder(output: { packet in
    precondition(packet.pts == .zero)
    ready.signal()
    wait(resume)
  }, failure: { fatalError("busy") })
  let small = pattern(320, 240, 0)
  precondition(busy.submit(small, pts: pts(0), bitrate: 400_000))
  wait(ready)
  precondition(busy.submit(small, pts: pts(1), bitrate: 400_000))
  precondition(!busy.submit(small, pts: pts(2), bitrate: 400_000))
  busy.close()
  resume.signal()
  precondition(!busy.submit(small, pts: pts(3), bitrate: 400_000))
  print("Keyframes, loss recovery, bitrate, orientation, resize, queue and close passed")
}

// Four consecutive camera pictures can arrive together. Stall the first
// output until every compressed frame in that burst has been submitted.
private func burst() {
  let ready = DispatchSemaphore(value: 0)
  let resume = DispatchSemaphore(value: 0)
  var frames = [AppleVideoEncoder.Frame]()
  let encoder = AppleVideoEncoder(output: { frames.append($0); ready.signal() },
                                  failure: { fatalError("encode") })
  for i in 0..<4 {
    precondition(encoder.submit(pattern(720, 1280, i), pts: pts(i), bitrate: 1_800_000))
    wait(ready)
  }
  encoder.close()
  precondition(frames[0].idr && frames.contains { !$0.idr })
  var delivered = 0
  let decoder = AppleVideoDecoder(output: { pixels, timestamp, _ in
    precondition(timestamp == pts(delivered))
    check(pixels, 720, 1280)
    delivered += 1
    ready.signal()
    if timestamp == .zero { wait(resume) }
  }, needsIDR: { fatalError("lost prediction") })
  for (i, frame) in frames.enumerated() {
    precondition(decoder.submit(frame.bytes, pts: frame.pts,
                                expectedSize: CGSize(width: 720, height: 1280), expectedIDR: frame.idr))
    if i == 0 { wait(ready) }
  }
  resume.signal()
  for _ in 1..<4 { wait(ready) }
  precondition(delivered == 4)
  decoder.close()
  print("Ordered portrait camera burst passed")
}

private func stats(_ samples: [Double]) -> String {
  let sorted = samples.sorted()
  return String(format: "%.2f/%.2f/%.2f", sorted[sorted.count/2], sorted[(95*sorted.count-1)/100], sorted.last!)
}

private func benchmark(_ w: Int, _ h: Int, _ bitrate: Int) {
  let count = 120
  let drained = DispatchGroup()
  let lock = NSLock()
  var start = [Double](repeating: 0, count: count), encoded = start, decoded = start, sizes = start
  var hardwareEncode: Bool?, hardwareDecode: Bool?
  let decoder = AppleVideoDecoder(output: { pixels, timestamp, hw in
    let end = now()
    check(pixels, w, h)
    hardwareDecode = hw
    decoded[Int(timestamp.value)] = end
    drained.leave()
  }, needsIDR: { fatalError("decode") })
  let encoder = AppleVideoEncoder(output: { packet in
    let i = Int(packet.pts.value)
    lock.withLock { encoded[i] = now() }
    sizes[i] = Double(packet.bytes.count)
    hardwareEncode = packet.hardwareAccelerated
    if !decoder.submit(packet.bytes, pts: packet.pts) { drained.leave() }
  }, failure: { fatalError("encode") })
  let begin = now()
  var backlogged = 0
  for i in 0..<count {
    let pixels = pattern(w, h, i)
    let remaining = begin + Double(i) * 1000 / 30 - now()
    if remaining > 0 { Thread.sleep(forTimeInterval: remaining / 1000) }
    drained.enter()
    if i > 0 && lock.withLock({ encoded[i-1] == 0 }) { backlogged += 1 }
    start[i] = now()
    if !encoder.submit(pixels, pts: pts(i), bitrate: bitrate, forceIDR: i == 60) { drained.leave() }
  }
  precondition(drained.wait(timeout: .now() + 3) == .success)
  encoder.close()
  decoder.close()
  let ok = decoded.indices.filter { decoded[$0] != 0 }
  precondition(ok.count == count)
  print("\(w)x\(h) target=\(bitrate) hw=\(String(describing: hardwareEncode))/\(String(describing: hardwareDecode)) delivered=\(ok.count)/\(count) backlogged=\(backlogged)")
  print("p50/p95/max ms encode=\(stats(ok.map { encoded[$0]-start[$0] })) decode=\(stats(ok.map { decoded[$0]-encoded[$0] })) roundtrip=\(stats(ok.map { decoded[$0]-start[$0] }))")
  print("p50/p95/max bytes=\(stats(sizes)) mean bps=\(Int(sizes.reduce(0, +) * 8 * 30 / Double(count)))")
}

@main struct AppleVideoTest {
  static func main() {
    controls()
    burst()
    benchmark(1280, 720, 2_500_000)
    benchmark(1920, 1080, 5_000_000)
  }
}
