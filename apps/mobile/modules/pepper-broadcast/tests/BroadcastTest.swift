// From apps/mobile/modules/pepper-broadcast:
// xcrun swiftc -target arm64-apple-macosx14.0 -j 1 tests/BroadcastTest.swift extension/BroadcastSender.swift \
//   ../pepper-iroh/ios/{BroadcastPipe,BroadcastReceiver,ScreenFrames,Video/AppleVideoCodec,Video/VideoAnnexB}.swift \
//   -o /tmp/pepper-broadcast-test && /tmp/pepper-broadcast-test
import Foundation
import VideoToolbox

@main struct BroadcastTest {
  @MainActor static func main() async throws {
    // Exercise a real socket at device path length, including /private.
    let root = "/private/var/mobile/Containers/Shared/AppGroup/"
    let temporary = "/private/tmp/"
    let padding = String(repeating: "p", count: root.utf8.count - temporary.utf8.count)
    let directory = URL(fileURLWithPath: temporary + padding + UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }
    let lock = NSLock()
    var calls = 0, keys = 0
    var revoked = false
    var disconnected = false
    func until(_ condition: () -> Bool) async throws {
      let deadline = ContinuousClock.now + .seconds(4)
      while !condition() {
        precondition(.now < deadline)
        try await Task.sleep(for: .milliseconds(10))
      }
    }
    func open() async throws -> BroadcastSender {
      try await until { (try? FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty) == false }
      let sender = BroadcastSender(in: directory) { lock.withLock { revoked = true } }!
      let authorized = await Task.detached { sender.waitForGrant() }.value
      precondition(authorized)
      return sender
    }

    precondition(BroadcastSender(in: directory, stopped: {}) == nil)
    let receiver = BroadcastReceiver(in: directory, selected: {
      calls += 1
      return { packet in
        precondition(packet.width == 240 && packet.height == 320 && !packet.bytes.isEmpty)
        precondition(VideoAnnexB.decode(packet.bytes) != nil)
        return lock.withLock {
          if packet.idr { keys += 1 }
          return keys > 1 // reject the first IDR and require a repair with no new input
        }
      }
    }, stopped: { disconnected = true })!
    let sender = try await open()
    precondition(calls == 1 && BroadcastSender(in: directory, stopped: {}) == nil)
    var pixels: CVPixelBuffer?
    precondition(CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pixels) == kCVReturnSuccess)
    sender.accept(pixels!, orientation: .right)
    pixels = nil
    try await until { lock.withLock { keys >= 2 } }
    // A quality command is scoped to the granted socket. Repairing the
    // small rotated source must keep its native size across both changes.
    receiver.adapt(ScreenQuality.profiles[0])
    receiver.requestIDR()
    try await until { lock.withLock { keys >= 3 } }
    receiver.adapt(ScreenQuality.profiles[2])
    receiver.requestIDR()
    try await until { lock.withLock { keys >= 4 } }
    receiver.close()
    try await until { lock.withLock { revoked } }
    precondition(!disconnected)
    sender.close()

    let next = BroadcastReceiver(in: directory, selected: { { _ in fatalError("No previous frames") } },
                                 stopped: { disconnected = true })!
    let second = try await open()
    second.close()
    try await until { disconnected }
    next.close()
    // A generation change between showing the picker and iOS granting it
    // must not open a replacement session.
    disconnected = false
    let stale = BroadcastReceiver(in: directory, selected: { nil }, stopped: { disconnected = true })!
    try await until { (try? FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty) == false }
    let rejected = BroadcastSender(in: directory, stopped: { fatalError("Not granted") })!
    let granted = await Task.detached { rejected.waitForGrant() }.value
    precondition(!granted && disconnected)
    stale.close()

    let cancelled = BroadcastReceiver(in: directory, selected: { fatalError("Cancelled picker") },
                                      stopped: { fatalError() })!
    try await until { (try? FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty) == false }
    cancelled.close()
    precondition(BroadcastSender(in: directory, stopped: {}) == nil)
    print("Single-use broadcast, rotated H.264, repair, host stop, system stop and cancel passed")
  }
}
