// swiftc -j 1 RingState.swift Tests/RingTest.swift -o /tmp/ring-test && /tmp/ring-test
// Pure, synthetic lifecycle fixture. No framework, device, Keychain or network.
import Foundation

@main struct RingTest {
  static func main() throws {
    let now: UInt64 = 1_800_000_000_000
    let event = UUID().uuidString.lowercased()
    let id = UUID()
    let payload = ["kind": "call", "action": "ring", "event": event, "expires": String(now + 30_000)]
    let invite = RingInvite(payload, now: now)!
    precondition(RingInvite(payload, now: now - 1) == nil)
    precondition(RingInvite(payload, now: now + 30_000) == nil)
    for (key, bad) in [("kind", "message"), ("action", "stop"), ("event", "missing"), ("expires", "NaN")] {
      var invalid = payload
      invalid[key] = bad
      precondition(RingInvite(invalid, now: now) == nil)
    }
    let hex = String(repeating: "a", count: 64)
    let config: [String: Any] = ["pairing": hex, "owner": hex, "credential": "ring1." + hex,
                                "expiresAt": now + 300_000, "token": hex]
    let raw = try JSONSerialization.data(withJSONObject: config)
    precondition(RingRegistration.parse(raw, now: now) != nil)
    precondition(RingRegistration.parse(raw, now: now + 300_000) == nil)
    for (key, bad) in [("credential", hex), ("owner", "iroh://" + hex), ("token", ""), ("secret", hex)] {
      var invalid = config
      invalid[key] = bad
      let json = try JSONSerialization.data(withJSONObject: invalid)
      precondition(RingRegistration.parse(json, now: now) == nil)
    }

    var ledger = RingLedger()
    precondition(ledger.receive(invite, current: nil, enrolled: false, required: true, now: now) == .dismiss)
    precondition(ledger.receive(invite, current: nil, enrolled: true, required: false, now: now) == .start)
    precondition(ledger.receive(invite, current: invite.event, enrolled: true, required: true, now: now) == .duplicate)
    precondition(ledger.receive(invite, current: nil, enrolled: true, required: true, now: now) == .dismiss)
    precondition(ledger.receive(invite, current: nil, enrolled: true, required: false, now: now) == .ignore)

    // A second invite dismissed during another call cannot be resurrected
    // by a delayed foreground sync or mandatory push after hangup.
    for required in [true, false] {
      var busy = RingLedger()
      let result = busy.receive(invite, current: id, enrolled: true, required: required, now: now)
      precondition(result == (required ? .dismiss : .ignore))
      precondition(busy.receive(invite, current: nil, enrolled: true, required: false, now: now + 1) == .ignore)
      precondition(busy.receive(invite, current: nil, enrolled: true, required: true, now: now + 2) == .dismiss)
    }

    func fresh() -> RingState { RingState(invite: invite, received: now) }
    let resolving = RingState.Status(state: .resolving, callId: nil, expiresAt: invite.expires)
    let status = try JSONDecoder().decode(RingState.Status.self, from: Data(
      #"{"state":"connected","callId":"\#(id.uuidString.lowercased())","expiresAt":\#(now + 45000)}"#.utf8))
    let won = RingState.Status(state: .connecting, callId: id, expiresAt: now + 45_000)
    let ended = RingState.Status(state: .ended, callId: id, expiresAt: now)
    var unsolicited = fresh()
    unsolicited.activate(elapsed: 0)
    precondition(unsolicited.advance(status, now: now, elapsed: 0, allowed: true) == .stop)
    var loser = fresh()
    precondition(loser.answer(now: now))
    precondition(loser.advance(ended, now: now, elapsed: 0, allowed: true) == .stop)
    loser.activate(elapsed: 0)
    precondition(loser.advance(status, now: now, elapsed: 0, allowed: true) == .stop)
    var pending = fresh()
    precondition(pending.advance(resolving, now: now, elapsed: 0, allowed: true) == .wait)
    precondition(pending.answer(now: now) && !pending.answer(now: now))
    pending.activate(elapsed: 0) // Unrelated activation before the answer won.
    precondition(pending.advance(won, now: now, elapsed: 0, allowed: true) == .fulfill)
    precondition(pending.advance(status, now: now, elapsed: 0, allowed: true) == .wait)
    var timeout = pending
    precondition(timeout.advance(status, now: now + 11_000, elapsed: 11_000, allowed: true) == .stop)
    // The OS activation may run before the first poll after the deadline.
    var late = pending
    late.activate(elapsed: 10_000)
    precondition(late.advance(status, now: now + 10_000, elapsed: 10_000, allowed: true) == .stop)
    pending.activate(elapsed: 0)
    precondition(pending.advance(won, now: now, elapsed: 0, allowed: true) == .wait)
    precondition(pending.advance(status, now: now, elapsed: 0, allowed: true) == .audio)
    for (wall, elapsed, policy) in [(0, 0, false), (2, 4900, true), (45000, 45000, true)] {
      var stale = pending
      precondition(stale.advance(status, now: now + UInt64(wall), elapsed: UInt64(elapsed), allowed: policy) == .stop)
    }
    let other = RingState.Status(state: .connected, callId: UUID(), expiresAt: now + 45_000)
    precondition(pending.advance(other, now: now, elapsed: 0, allowed: true) == .stop)
    print("Scoped registration, invitation dedupe, winner, activation, cancellation, revocation and clocks passed")
  }
}
