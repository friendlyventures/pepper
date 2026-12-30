import Foundation

struct RingRegistration: Codable {
  let pairing: String
  let owner: String
  let credential: String
  let expiresAt: UInt64
  let token: String

  static func hex(_ text: String) -> Bool {
    text.utf8.count == 64 && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  static func parse(_ json: Data, now: UInt64) -> Self? {
    guard json.count <= 1024,
          let fields = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
          fields.count == 5,
          let value = try? JSONDecoder().decode(Self.self, from: json),
          value.expiresAt > now, value.expiresAt - now <= 30 * 86400_000,
          value.credential.hasPrefix("ring1."),
          (32...512).contains(value.token.utf8.count), value.token.utf8.count.isMultiple(of: 2),
          value.token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
          [value.pairing, value.owner, String(value.credential.dropFirst(6))].allSatisfy(hex) else { return nil }
    return value
  }
}

struct RingInvite {
  let event: UUID
  let expires: UInt64

  init?(_ payload: [AnyHashable: Any], now: UInt64) {
    guard payload["kind"] as? String == "call", payload["action"] as? String == "ring",
          let raw = payload["event"] as? String, let uuid = UUID(uuidString: raw),
          raw == uuid.uuidString.lowercased(), uuid.uuid.6 >> 4 == 4, uuid.uuid.8 >> 6 == 2,
          let stamp = payload["expires"] as? String, let end = UInt64(stamp), String(end) == stamp,
          end > now, end - now <= 30_000 else { return nil }
    event = uuid
    expires = end
  }
}

// A sync and a VoIP push can arrive in either order. A duplicate mandatory
// delivery reports the same CallKit UUID without creating a second session.
struct RingLedger {
  enum Decision: Equatable { case start, duplicate, dismiss, ignore }
  private var seen = [UUID: UInt64]()

  mutating func receive(_ invite: RingInvite?, current: UUID?, enrolled: Bool,
                        required: Bool, now: UInt64) -> Decision {
    seen = seen.filter { $0.value > now }
    guard let invite else { return required ? .dismiss : .ignore }
    if current == invite.event { return .duplicate }
    guard enrolled, seen[invite.event] == nil, seen.count < 64 else {
      return required ? .dismiss : .ignore
    }
    seen[invite.event] = invite.expires
    if current != nil { return required ? .dismiss : .ignore }
    return .start
  }
}

// Keep the provider UUID distinct from the device-specific event and from
// the authenticated call ID. No name, offer, or network address in a push.
struct RingState {
  struct Status: Decodable {
    enum Phase: String, Decodable { case resolving, ringing, answering, connecting, connected, reconnecting, ended }
    let state: Phase
    let callId: UUID?
    let expiresAt: UInt64
    var peer: String? = nil
  }
  enum Step { case wait, fulfill, audio, stop }
  let invite: RingInvite
  let received: UInt64
  private(set) var answered = false
  private(set) var won = false
  private(set) var activated = false
  private var activationDeadline: UInt64?
  private(set) var callID: UUID?
  private var firstPeer: String?
  private(set) var verifiedPeer: String?
  private(set) var phase = Status.Phase.resolving
  private(set) var terminal = false

  init(invite: RingInvite, received: UInt64) {
    self.invite = invite
    self.received = received
  }

  mutating func answer(now: UInt64) -> Bool {
    guard !terminal, !answered, now < invite.expires else { return false }
    answered = true
    return true
  }

  mutating func activate(elapsed: UInt64) {
    guard won, !terminal, let activationDeadline, elapsed < activationDeadline else { return }
    activated = true
  }

  mutating func stop() -> Step {
    verifiedPeer = nil
    terminal = true
    activated = false
    return .stop
  }

  // The engine grants an answered lease only to the selected device.
  // Fail closed on a clock jump, expired scope, stale call or lost race.
  mutating func advance(_ status: Status, now: UInt64, elapsed: UInt64, allowed: Bool) -> Step {
    guard !terminal, allowed, status.state != .ended,
          abs(Double(received) + Double(elapsed) - Double(now)) < 2000,
          status.expiresAt > now,
          callID == nil || status.callId == callID else { return stop() }
    phase = status.state
    callID = status.callId
    // Only the paired node's authenticated, event-bound native status
    // can select a local contact. Older engines have no peer field.
    verifiedPeer = nil
    if phase != .resolving, callID != nil, let peer = status.peer, RingRegistration.hex(peer) {
      if firstPeer == nil { firstPeer = peer }
      if firstPeer == peer { verifiedPeer = peer }
    }
    switch phase {
    case .resolving, .ringing, .answering:
      guard !won, now < invite.expires, elapsed < invite.expires - received else { return stop() }
      return .wait
    case .connecting, .connected, .reconnecting:
      guard answered, callID != nil, status.expiresAt - now <= 45_000 else { return stop() }
      if !won {
        won = true
        activationDeadline = elapsed + 10_000
        return .fulfill
      }
      if !activated, let activationDeadline, elapsed >= activationDeadline { return stop() }
      return activated && phase != .connecting ? .audio : .wait
    case .ended:
      return stop()
    }
  }
}
