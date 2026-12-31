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
  let deadline: UInt64

  // A required push can be late even though the answered call is
  // still active. Equality can reuse that call, never create a new one.
  func matches(_ payload: [AnyHashable: Any]) -> Bool {
    payload["kind"] as? String == "call" && payload["action"] as? String == "ring" &&
      payload["event"] as? String == event.uuidString.lowercased() &&
      payload["expires"] as? String == String(expires)
  }

  init?(_ payload: [AnyHashable: Any], now: UInt64) {
    guard payload["kind"] as? String == "call", payload["action"] as? String == "ring",
          let raw = payload["event"] as? String, let uuid = UUID(uuidString: raw),
          raw == uuid.uuidString.lowercased(), uuid.uuid.6 >> 4 == 4, uuid.uuid.8 >> 6 == 2,
          let stamp = payload["expires"] as? String, let end = UInt64(stamp), String(end) == stamp,
          end > now, end - now <= 35_000 else { return nil }
    event = uuid
    // The node accepts up to five seconds of caller clock skew. Preserve
    // the signed-in node's exact expiry for resolution, never ring longer.
    expires = end
    deadline = now + min(30_000, end - now)
  }
}

// A sync and a VoIP push can arrive in either order. A duplicate mandatory
// delivery reports the same CallKit UUID without creating a second session.
struct RingLedger {
  enum Decision: Equatable { case start, queue, duplicate, dismiss, ignore }
  private struct Delivery {
    let expires: UInt64
    var report: UUID?
  }
  private var seen = [UUID: Delivery]()

  // Mandatory redeliveries must be reported, even after local hangup.
  // Keep the original opaque CallKit UUID so this is never a new call.
  mutating func reportID(_ invite: RingInvite?, session: UUID?) -> UUID {
    let id = session ?? invite.flatMap { seen[$0.event]?.report } ?? UUID()
    if let invite { seen[invite.event]?.report = id }
    return id
  }

  private var deferred: RingInvite?
  private var retry: (invite: RingInvite, failures: Int)?
  private var fallback: RingInvite?

  mutating func invalidateRecovery() {
    deferred = nil
    retry = nil
    fallback = nil
  }

  func fallbackEvent(now: UInt64) -> String? {
    guard let fallback, now < fallback.deadline else { return nil }
    return fallback.event.uuidString.lowercased()
  }

  mutating func receive(_ invite: RingInvite?, current: UUID?, enrolled: Bool,
                        required: Bool, now: UInt64, foreground: Bool = false, canQueue: Bool = false) -> Decision {
    seen = seen.filter { $0.value.expires > now }
    let reject: Decision = required ? .dismiss : .ignore
    guard let invite else { return reject }
    if current == invite.event { return .duplicate }
    guard enrolled else { return reject }
    // During a rapid redial the previous worker may still be resolving
    // cancellation. Only a fresh foreground sync can revisit a delivery
    // that never went to CallKit. A mandatory report consumes it instead.
    if deferred?.event == invite.event {
      if deferred?.expires == invite.expires && ((foreground && current == nil) || (required && canQueue)) {
        seen.removeValue(forKey: invite.event)
        deferred = nil
      } else if required { deferred = nil }
    }
    guard seen[invite.event] == nil, seen.count < 64 else { return reject }
    seen[invite.event] = Delivery(expires: invite.expires)
    if current != nil {
      if required && canQueue { return .queue }
      if !required { deferred = invite }
      return reject
    }
    if !foreground || required || retry?.invite.event != invite.event || retry?.invite.expires != invite.expires {
      invalidateRecovery()
    }
    return .start
  }

  // Only for a foreground attempt that acquired neither a native handle
  // nor an OS report. Never retry CallKit filtering or an answered, ended
  // or declined event. A late push cannot reclaim a foreground handoff.
  mutating func openFailed(_ invite: RingInvite) {
    let failures = (retry?.failures ?? 0) + 1
    if failures < 3 {
      seen.removeValue(forKey: invite.event)
      retry = (invite, failures)
    } else {
      retry = nil
      fallback = invite
    }
  }
}

// Foreground and mandatory reports share one CallKit UUID. Either report
// can win. Only the first success can submit a pending answer, and a
// duplicate error must never tear down the winning session.
struct RingReports {
  enum Result { case accept, pending, duplicate, reject }
  private var pending = 0
  private(set) var accepted = false

  mutating func begin() { pending += 1 }

  mutating func finish(success: Bool) -> Result {
    pending -= 1
    if accepted { return .duplicate }
    guard success else { return pending == 0 ? .reject : .pending }
    accepted = true
    return .accept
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
    var video: Bool? = nil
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
  private var offeredVideo: Bool?
  private(set) var reportedVideo: Bool?

  // PushKit must report immediately, before resolution. Send the verified
  // mode once both CallKit and the paired node have accepted this event.
  mutating func takeModeUpdate(reported: Bool) -> Bool? {
    guard reported, !terminal, verifiedPeer != nil, reportedVideo == nil,
          let offeredVideo else { return nil }
    reportedVideo = offeredVideo
    return offeredVideo
  }

  var genericTitle: String {
    guard let reportedVideo else { return "Pepper call" }
    return reportedVideo ? "Pepper video call" : "Pepper voice call"
  }
  private(set) var phase = Status.Phase.resolving
  private(set) var terminal = false

  init(invite: RingInvite, received: UInt64) {
    self.invite = invite
    self.received = received
  }

  // The receipt acknowledges an accepted native UI report only. Rust
  // checks the same live handle again before latching the signal.
  private var presentationSent = false
  mutating func confirmPresentation(reported: Bool, send: () -> Bool) {
    guard reported, !presentationSent, !terminal, !answered,
          phase == .ringing, verifiedPeer != nil else { return }
    presentationSent = send()
  }

  // Expiries from different homes cannot order calls. A distinct live
  // event can wait for the previous worker to confirm the remote end.
  func canQueue(_ next: RingInvite) -> Bool {
    !terminal && !answered && (phase == .resolving || phase == .ringing) &&
      next.event != invite.event
  }

  // The opaque event is distinct from both the call ID and CallKit UUID.
  // The original ring deadline no longer applies to a connected winner.
  func canAdopt(id: String, event: String) -> Bool {
    !terminal && won && activated && phase == .connected &&
      callID?.uuidString.lowercased() == id && invite.event.uuidString.lowercased() == event
  }

  mutating func answer(now: UInt64) -> Bool {
    guard !terminal, !answered, now < invite.deadline else { return false }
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
      if firstPeer == nil {
        firstPeer = peer
        offeredVideo = status.video ?? false
      }
      if firstPeer == peer { verifiedPeer = peer }
    }
    switch phase {
    case .resolving, .ringing, .answering:
      guard !won, now < invite.deadline, elapsed < invite.deadline - received else { return stop() }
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
