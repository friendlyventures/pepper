// swiftc -j 1 RingState.swift RingDirectory.swift Tests/RingDirectoryTest.swift -o /tmp/ring-names && /tmp/ring-names
// Only synthetic labels and a disposable file. No device, contacts or push.
import Foundation
import UserNotifications

@main struct RingDirectoryTest {
  static func main() throws {
    let now: UInt64 = 1_800_000_000_000
    let event = UUID().uuidString.lowercased(), id = UUID()
    let peer = String(repeating: "a", count: 64), other = String(repeating: "b", count: 64)
    let payload = ["kind": "call", "action": "ring", "event": event, "expires": String(now + 30_000),
                   "peer": other, "name": "Unverified"]
    let invite = RingInvite(payload, now: now)!
    var state = RingState(invite: invite, received: now)
    func observe(_ status: RingState.Status) -> String? {
      _ = state.advance(status, now: now, elapsed: 1, allowed: true)
      return state.verifiedPeer
    }
    precondition(state.verifiedPeer == nil)
    precondition(observe(.init(state: .resolving, callId: nil, expiresAt: invite.expires, peer: other)) == nil)
    precondition(observe(.init(state: .ringing, callId: id, expiresAt: invite.expires)) == nil)
    let verified = try JSONDecoder().decode(RingState.Status.self, from: Data(
      #"{"state":"ringing","callId":"\#(id)","expiresAt":\#(invite.expires),"peer":"\#(peer)"}"#.utf8))
    precondition(observe(verified) == peer)
    precondition(observe(.init(state: .ringing, callId: id, expiresAt: invite.expires, peer: other)) == nil)
    precondition(observe(.init(state: .ended, callId: id, expiresAt: now, peer: peer)) == nil)
    precondition(observe(verified) == nil)

    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: url) }
    let cache = RingDirectory.Cache(url: url)
    let good = ["peer": peer, "name": "  André 👋 "]
    let data = try JSONSerialization.data(withJSONObject: [good, ["peer": other, "name": "Wrong\u{202E}label"]])
    precondition(cache.replace(data, revision: "first"))
    let cold = RingDirectory.Cache(url: url)
    precondition(cold.label(peer, revision: "first") == "André 👋")
    precondition(cold.label(other, revision: "first") == nil)
    precondition(cold.label(peer, revision: "replacement") == nil)
    precondition(cache.replace(Data("[]".utf8), revision: "second"))
    precondition(!FileManager.default.fileExists(atPath: url.path))
    let duplicate = try JSONSerialization.data(withJSONObject: [good, good])
    precondition(!cache.replace(duplicate, revision: "third"))
    precondition(cold.label(peer, revision: "third") == nil)
    for preview in [UNShowPreviewsSetting.always, .whenAuthenticated, .never] {
      precondition(RingDirectory.permitsCallerID(.authorized, .enabled, preview) == (preview != .never))
      for permission in [UNAuthorizationStatus.denied, .notDetermined, .provisional] {
        precondition(!RingDirectory.permitsCallerID(permission, .enabled, preview))
      }
      for alerts in [UNNotificationSetting.disabled, .notSupported] {
        precondition(!RingDirectory.permitsCallerID(.authorized, alerts, preview))
      }
    }
    print("Ring authentication, peer and registration binding, cold cache, purge and lock privacy passed")
  }
}
