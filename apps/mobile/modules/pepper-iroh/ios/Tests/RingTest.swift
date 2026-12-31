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
    let skewed = RingInvite(payload, now: now - 5000)!
    precondition(skewed.expires == invite.expires && skewed.deadline == now + 25_000)
    precondition(RingInvite(payload, now: now - 5001) == nil)
    var limited = RingState(invite: skewed, received: now - 5000)
    precondition(!limited.answer(now: skewed.deadline))
    precondition(RingInvite(payload, now: now + 30_000) == nil && invite.matches(payload))
    for (key, bad) in [("kind", "message"), ("action", "stop"), ("event", "missing"), ("expires", "NaN")] {
      var invalid = payload
      invalid[key] = bad
      precondition(RingInvite(invalid, now: now) == nil && !invite.matches(invalid))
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

    // Both completions can arrive in either order. An early answer must
    // be submitted just once even if the first report loses the race.
    for results in [[true, false], [false, true], [true, true], [false, false]] {
      var reports = RingReports()
      reports.begin()
      reports.begin()
      let steps = results.map { reports.finish(success: $0) }
      precondition(steps.filter { $0 == .accept }.count == (results.contains(true) ? 1 : 0))
      precondition(steps.contains(.reject) == !results.contains(true))
    }

    var overlap = RingLedger()
    precondition(overlap.receive(invite, current: id, enrolled: true, required: false, now: now) == .ignore)
    precondition(overlap.receive(invite, current: nil, enrolled: true, required: false, now: now + 1,
                                 foreground: true) == .start)
    let providerID = UUID()
    precondition(overlap.reportID(invite, session: providerID) == providerID)
    precondition(overlap.receive(invite, current: nil, enrolled: true, required: true, now: now + 2) == .dismiss)
    precondition(overlap.reportID(invite, session: nil) == providerID)
    precondition(overlap.receive(invite, current: nil, enrolled: true, required: false, now: now + 3,
                                 foreground: true) == .ignore)

    var retry = RingLedger()
    for _ in 1...3 {
      precondition(retry.fallbackEvent(now: now) == nil)
      precondition(retry.receive(invite, current: nil, enrolled: true, required: false,
                                 now: now, foreground: true) == .start)
      retry.openFailed(invite)
    }
    precondition(retry.fallbackEvent(now: now) == event)
    precondition(retry.fallbackEvent(now: invite.deadline) == nil)
    precondition(retry.receive(invite, current: nil, enrolled: true, required: true, now: now) == .dismiss)
    retry.invalidateRecovery()
    precondition(retry.fallbackEvent(now: now) == nil)

    var prior = RingState(invite: invite, received: now)
    var nextPayload = payload
    nextPayload["event"] = UUID().uuidString.lowercased()
    nextPayload["expires"] = String(now + 31_000)
    let redial = RingInvite(nextPayload, now: now + 1000)!
    // Home clocks can disagree. A redial with equal or earlier expiry
    // can race cancellation and its own foreground sync.
    var firstPayload = payload
    firstPayload["expires"] = String(now + 32_000)
    let first = RingInvite(firstPayload, now: now)!
    let stopping = RingState(invite: first, received: now)
    for offset: UInt64 in [29_000, 32_000] {
      nextPayload["expires"] = String(now + offset)
      let second = RingInvite(nextPayload, now: now + 1000)!
      var ledger = RingLedger()
      precondition(ledger.receive(second, current: first.event, enrolled: true, required: false,
                                  now: now + 1000, foreground: true) == .ignore)
      let decision = ledger.receive(second, current: first.event, enrolled: true, required: true,
                                    now: now + 1001, canQueue: stopping.canQueue(second))
      precondition(decision == .queue)
    }
    precondition(prior.canQueue(redial))
    precondition(!prior.canQueue(invite))
    var queue = RingLedger()
    precondition(queue.receive(redial, current: invite.event, enrolled: true, required: true,
                               now: now + 1000, canQueue: prior.canQueue(redial)) == .queue)
    precondition(queue.receive(redial, current: redial.event, enrolled: true, required: true,
                               now: now + 1001) == .duplicate)
    precondition(prior.answer(now: now + 1002) && !prior.canQueue(redial))
    // Dismissing the queued report must not create a foreground retry.
    precondition(queue.receive(redial, current: nil, enrolled: true, required: false, now: now + 1003,
                               foreground: true) == .ignore)

    func fresh() -> RingState { RingState(invite: invite, received: now) }
    let resolving = RingState.Status(state: .resolving, callId: nil, expiresAt: invite.expires)
    let ringing = RingState.Status(state: .ringing, callId: id, expiresAt: invite.expires, peer: hex)
    // Neither an unverified push nor a missing report grants a mode update.
    // A quick audio answer may already be in flight when the video offer resolves.
    let video = try JSONDecoder().decode(RingState.Status.self, from: Data(
      #"{"state":"ringing","callId":"\#(id)","expiresAt":\#(invite.expires),"peer":"\#(hex)","video":true}"#.utf8))
    for reportFirst in [true, false] {
      var offer = fresh()
      precondition(offer.genericTitle == "Pepper call")
      precondition(offer.takeModeUpdate(reported: reportFirst) == nil)
      precondition(offer.advance(video, now: now, elapsed: 0, allowed: true) == .wait)
      if !reportFirst { precondition(offer.takeModeUpdate(reported: false) == nil) }
      precondition(offer.takeModeUpdate(reported: true) == true)
      precondition(offer.genericTitle == "Pepper video call")
      precondition(offer.takeModeUpdate(reported: true) == nil && !offer.activated)
    }
    var early = fresh()
    precondition(early.answer(now: now))
    precondition(early.advance(video, now: now, elapsed: 0, allowed: true) == .wait)
    precondition(early.takeModeUpdate(reported: true) == true && !early.activated)
    var visible = fresh()
    var receipts = 0
    func send() -> Bool { receipts += 1; return true }
    visible.confirmPresentation(reported: true, send: send)
    precondition(visible.advance(ringing, now: now, elapsed: 0, allowed: true) == .wait)
    precondition(visible.takeModeUpdate(reported: true) == false)
    precondition(visible.genericTitle == "Pepper voice call")
    visible.confirmPresentation(reported: false, send: send)
    var answered = visible
    precondition(answered.answer(now: now))
    answered.confirmPresentation(reported: true, send: send)
    var canceled = visible
    _ = canceled.stop()
    canceled.confirmPresentation(reported: true, send: send)
    precondition(receipts == 0)
    visible.confirmPresentation(reported: true, send: send)
    visible.confirmPresentation(reported: true, send: send)
    precondition(receipts == 1)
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
    let winner = id.uuidString.lowercased()
    precondition(!pending.canAdopt(id: winner, event: event))
    pending.activate(elapsed: 0)
    precondition(pending.advance(won, now: now, elapsed: 0, allowed: true) == .wait)
    precondition(pending.advance(status, now: now, elapsed: 0, allowed: true) == .audio)
    precondition(pending.canAdopt(id: winner, event: event))
    precondition(!pending.canAdopt(id: winner, event: ""))
    precondition(!pending.canAdopt(id: event, event: winner))
    precondition(!pending.canAdopt(id: winner, event: redial.event.uuidString.lowercased()))
    for (wall, elapsed, policy) in [(0, 0, false), (2, 4900, true), (45000, 45000, true)] {
      var stale = pending
      precondition(stale.advance(status, now: now + UInt64(wall), elapsed: UInt64(elapsed), allowed: policy) == .stop)
      precondition(!stale.canAdopt(id: winner, event: event))
    }
    let other = RingState.Status(state: .connected, callId: UUID(), expiresAt: now + 45_000)
    precondition(pending.advance(other, now: now, elapsed: 0, allowed: true) == .stop)
    print("Scoped registration, invitation dedupe, winner, activation, cancellation, revocation and clocks passed")
  }
}
