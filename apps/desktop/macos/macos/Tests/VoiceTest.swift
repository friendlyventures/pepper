// From apps/desktop/macos/macos
// clang -target arm64-apple-macos14.0 -fblocks -c Tests/VoiceTest.c -o /tmp/pepper-voice-test.o
// xcrun swiftc -j 2 -target arm64-apple-macosx14.0 -import-objc-header Tests/VoiceTest.h ../../../mobile/modules/pepper-iroh/ios/Video/*.swift \
//   ../../../mobile/modules/pepper-iroh/ios/{VoiceSession,AppleVisualSession,CallVideoView,ScreenFrames}.swift Tests/VisualTest.swift Pepper/Bridge/CallScreen.swift \
//   Tests/VoiceTest.swift /tmp/pepper-voice-test.o -o /tmp/pepper-voice-test && /tmp/pepper-voice-test
import AppKit

@main struct VoiceTest {
  static func main() {
    test_pcm()
    let id = "10D042BC-8FC0-4C64-A3D0-EA645CB94B0B"
    let center = NotificationCenter()
    var granted = false
    var focus = [Bool]()
    let engine = AppleVoiceSession(authorized: { granted }, requestAccess: { $0(false) },
                                   audioFocus: { _, state in focus.append(state) }, notifications: { center })
    let done = DispatchSemaphore(value: 0)
    func wait() { precondition(done.wait(timeout: .now() + 2) == .success) }
    func result(_ expected: Bool) -> AppleVoiceSession.Resolve {
      { value in
        precondition((value as? Bool) == expected)
        done.signal()
      }
    }
    let reject: AppleVoiceSession.Reject = { _, _ in fatalError("Unexpected failure") }
    func offer() {
      engine.permission(result(true))
      wait()
      engine.open(id, caller: true, resolve: { value in
        precondition(value as? String == "local")
        done.signal()
      }, reject: reject)
      wait()
    }
    let status = #"{"op":"status"}"#
    func reply(_ expected: String) -> AppleVoiceSession.Resolve {
      { value in
        precondition(value as? String == expected)
        done.signal()
      }
    }
    engine.home(id, json: status, resolve: reply(""))
    wait()
    engine.permission(result(false))
    wait()
    granted = true
    engine.open(id, caller: false, resolve: { _ in fatalError() }, reject: { _, _ in done.signal() })
    wait()
    offer()
    precondition(start_count() == 0 && focus.isEmpty)
    engine.connect(id, offer: "delayed", muted: false, resolve: result(false))
    wait_connecting()
    // Home commands can complete while the direct connection is pending.
    engine.home(id, json: status, resolve: reply(#"{"route":1}"#))
    wait()
    for invalid in [status + "\0", String(repeating: "é", count: 2049), "refused"] {
      engine.home(id, json: invalid, resolve: reply(""))
      wait()
    }
    precondition(start_count() == 0 && focus.isEmpty)
    engine.close(id) { _ in done.signal() }
    wait()
    offer()
    unblock()
    wait()
    precondition(close_count() == 1 && start_count() == 0 && focus.isEmpty)
    engine.connect(id, offer: "remote", muted: false, resolve: result(true))
    wait()
    engine.alive(id, resolve: result(false), reject: reject)
    wait()
    // A stalled home worker must not delay mute or teardown. Discard its
    // response even if a replacement session reuses the same call ID.
    engine.home(id, json: "delayed", resolve: reply(""))
    wait_connecting()
    // Display and session interruptions retire visuals only.
    center.post(name: NSWorkspace.screensDidSleepNotification, object: nil)
    center.post(name: NSWorkspace.sessionDidResignActiveNotification, object: nil)
    engine.mute(id, muted: true, resolve: result(true))
    wait()
    precondition(start_count() == 1 && close_count() == 1 && focus == [true])
    center.post(name: NSWorkspace.willSleepNotification, object: nil)
    engine.alive(id, resolve: { _ in fatalError() }, reject: { code, _ in
      precondition(code == "ERR_VOICE_INTERRUPTED")
      done.signal()
    })
    wait()
    engine.close(id) { _ in done.signal() }
    wait()
    precondition(close_count() == 2 && focus == [true, false])
    offer()
    unblock()
    wait()
    engine.setForeground(false)
    engine.connect(id, offer: "remote", muted: false, resolve: result(false))
    wait()
    engine.permission(result(false))
    wait()
    precondition(close_count() == 3 && start_count() == 1)
    engine.setForeground(true)

    let home = String(repeating: "a", count: 64)
    func confirm(_ report: String, from paired: String, expecting expected: String) {
      engine.confirm(id, paired: paired, report: report) {
        precondition($0 as? String == expected)
        done.signal()
      }
      wait()
    }
    // A late probe cannot authorize a new handle, even with the same ID.
    offer()
    engine.probe(id, paired: home, homeOffer: "delayed", resolve: result(false))
    wait_connecting()
    engine.connect(id, offer: "remote", muted: false, resolve: result(false))
    wait()
    engine.close(id) { _ in done.signal() }
    wait()
    offer()
    unblock()
    wait()
    confirm("proof", from: home, expecting: "")
    engine.probe(id, paired: home, homeOffer: "home", resolve: result(true))
    wait()
    confirm("proof", from: String(repeating: "b", count: 64), expecting: "")
    confirm("invalid", from: home, expecting: "")
    engine.connect(id, offer: "peer", muted: true, observed: true, resolve: result(false))
    wait()
    precondition(start_count() == 1)
    engine.connect(id, offer: "remote", muted: true, resolve: result(true))
    wait()
    engine.close(id) { _ in done.signal() }
    wait()
    offer()
    engine.probe(id, paired: home, homeOffer: "home", resolve: result(true))
    wait()
    confirm("proof", from: home, expecting: "observed")
    confirm("proof", from: home, expecting: "")
    precondition(start_count() == 2)
    engine.connect(id, offer: "peer", muted: true, observed: true, resolve: result(true))
    wait()
    engine.close(id) { _ in done.signal() }
    wait()
    precondition(start_count() == 3 && close_count() == 6)
    engine.permission(result(true))
    wait()
    engine.invalidate()
    engine.open(id, caller: true, resolve: { _ in fatalError() }, reject: { _, _ in done.signal() })
    wait()
    // A voice answer can receive video without asking for camera access.
    // An abandoned video prompt must never authorize opening a new call.
    let prompted = DispatchSemaphore(value: 0)
    var permission: ((Bool) -> Void)?
    var approved = false
    var attached = false
    let media = AppleVoiceSession(authorized: { true }, videoSupported: true,
      cameraPermission: .init(present: { _ in attached }, status: { approved ? .authorized : .notDetermined },
                              request: { permission = $0; prompted.signal() }),
      notifications: { center })
    // A headless host still gets a media channel for screen sharing.
    media.permission(result(false), video: true)
    wait()
    precondition(permission == nil)
    media.permission(result(true))
    wait()
    media.open(id, caller: false, media: true, resolve: reply("local"), reject: reject)
    wait()
    precondition(permission == nil && start_count() == 3)
    media.close(id) { _ in done.signal() }
    wait()
    attached = true
    media.permission(result(false), video: true)
    precondition(prompted.wait(timeout: .now() + 2) == .success)
    media.close(id) { _ in done.signal() }
    wait()
    approved = true
    permission!(true)
    wait()
    media.open(id, caller: true, media: true, resolve: { _ in fatalError() }, reject: { _, _ in done.signal() })
    wait()
    attached = false
    media.permission(result(false), video: true)
    wait()
    attached = true
    media.permission(result(true), video: true)
    wait()
    media.open(id, caller: true, media: true, resolve: reply("local"), reject: reject)
    wait()
    precondition(start_count() == 3)
    media.close(id) { _ in done.signal() }
    wait()
    // Hangup after the grant but before open must retire one-use consent.
    media.permission(result(true))
    wait()
    media.close(id) { _ in done.signal() }
    wait()
    media.open(id, caller: true, resolve: { _ in fatalError() }, reject: { _, _ in done.signal() })
    wait()
    // The mobile bridge exposes this lease on iOS. Exercise it with the
    // audio fixture, including the case where JS stops executing entirely.
    let expired = DispatchSemaphore(value: 0)
    let active = AppleVoiceSession(authorized: { true }, videoSupported: true, audioFocus: { _, on in
      if !on { expired.signal() }
    }, notifications: { center })
    active.permission(result(true))
    wait()
    active.open(id, caller: true, resolve: reply("local"), reject: reject)
    wait()
    // The lease must retire the transport even before the audio pump starts.
    active.connect(id, offer: "delayed", muted: false, resolve: result(false))
    wait_connecting()
    active.lease(id, remainingMs: 100, resolve: result(true))
    wait()
    wait_for_close()
    active.home(id, json: status, resolve: reply(""))
    wait()
    unblock()
    wait()
    active.permission(result(true))
    wait()
    active.open(id, caller: true, resolve: reply("local"), reject: reject)
    wait()
    active.lease(id, remainingMs: 1000, resolve: result(true))
    wait()
    active.connect(id, offer: "peer", muted: true, resolve: result(true))
    wait()
    // Adopt only the existing audio handle, without another mic or camera.
    let starts = start_count()
    active.adoptVisual(id, event: "other-event", resolve: result(false))
    wait()
    active.adoptVisual("stale", event: "", resolve: result(false))
    wait()
    func waitForMain() {
      let timeout = Date().addingTimeInterval(0.5)
      while done.wait(timeout: .now()) != .success {
        precondition(Date() < timeout)
        RunLoop.main.run(until: Date().addingTimeInterval(0.005))
      }
    }
    active.adoptVisual(id, event: "", resolve: result(true))
    waitForMain()
    active.detachVisual(id, event: "other-event", resolve: result(false))
    wait()
    active.detachVisual(id, event: "", resolve: result(true))
    waitForMain()
    active.detachVisual(id, event: "", resolve: result(false))
    waitForMain()
    precondition(start_count() == starts)
    active.withAudio(id) { claim, _ in
      claim?.dismissRoute = { fatalError("already dismissed") }
      done.signal()
    }
    wait()
    active.setForeground(false)
    active.adoptVisual(id, event: "", resolve: result(false))
    wait()
    // Selection racing background can retire its picker, never change output.
    active.withAudio(id, dismissing: true) { claim, io in
      precondition(claim?.dismissRoute != nil && io == nil)
      claim?.dismissRoute = nil
      done.signal()
    }
    wait()
    active.lease("stale", remainingMs: 0, resolve: result(false))
    wait()
    active.mute(id, muted: true, resolve: result(true))
    wait()
    active.lease(id, remainingMs: 100, resolve: result(true))
    wait()
    precondition(expired.wait(timeout: .now() + 0.75) == .success)
    active.lease(id, remainingMs: 45000, resolve: result(false))
    wait()
    active.setForeground(true)
    active.mute(id, muted: false, resolve: result(false))
    wait()
    // A pending second leg cannot stall the first, enter the mix without
    // approval, or resurrect itself after revoke, close or replacement.
    let before = start_count()
    let group = AppleVoiceSession(authorized: { true },
                                  audioFocus: { _, on in if !on { expired.signal() } },
                                  notifications: { center })
    let first = UUID().uuidString.lowercased()
    let second = UUID().uuidString.lowercased()
    let replacement = UUID().uuidString.lowercased()
    func beginGroup() {
      group.permission(result(true))
      wait()
      group.groupOpen(id, resolve: result(true))
      wait()
      group.groupMute(id, muted: true, resolve: result(true))
      wait()
      group.groupOffer(id, slot: 1, edgeId: first, caller: true, resolve: reply(""))
      wait()
      group.lease(id, remainingMs: 10000, group: true, resolve: result(true))
      wait()
      group.groupOffer(id, slot: 1, edgeId: first, caller: true, resolve: reply("local"))
      wait()
    }
    group.groupOpen(id, resolve: result(false))
    wait()
    beginGroup()
    group.lease(id, remainingMs: 0, resolve: result(false))
    wait()
    group.connect(id, offer: "peer", muted: false, resolve: result(false))
    wait()
    group.groupConnect(id, slot: 1, edgeId: first, remote: "delayed", resolve: result(false))
    wait_connecting()
    group.groupOffer(id, slot: 2, edgeId: second, caller: false, resolve: reply("local"))
    wait()
    group.groupConnect(id, slot: 2, edgeId: second, remote: "peer", resolve: result(true))
    wait()
    group.groupAdmit(id, first: first, second: second, muted: false, resolve: result(false))
    wait()
    group.groupRevoke(id, slot: 1, edgeId: first, resolve: result(true))
    wait()
    precondition(start_count() == before)
    // Both roster snapshots predate the explicit mute in beginGroup().
    // Starting the device and adding a peer must preserve both mute gates.
    group.groupAdmit(id, first: "", second: second, muted: false, resolve: result(true))
    wait()
    precondition(group_mute_matches(true))
    unblock()
    wait()
    group.groupOffer(id, slot: 1, edgeId: first, caller: true, resolve: reply(""))
    wait()
    group.groupOffer(id, slot: 1, edgeId: replacement, caller: true, resolve: reply("local"))
    wait()
    group.groupRevoke(id, slot: 1, edgeId: first, resolve: result(false))
    wait()
    group.groupConnect(id, slot: 1, edgeId: replacement, remote: "peer", resolve: result(true))
    wait()
    group.groupAdmit(id, first: replacement, second: second, muted: false, resolve: result(true))
    wait()
    precondition(group_mute_matches(true))
    group.groupMute(id, muted: false, resolve: result(true))
    wait()
    precondition(group_mute_matches(false))
    group.groupRevoke(id, slot: 2, edgeId: second, resolve: result(true))
    wait()
    group.groupAlive(id, slot: 1, edgeId: replacement, resolve: result(true))
    wait()
    precondition(start_count() == before + 1 && expired.wait(timeout: .now()) == .timedOut)
    group.groupRevoke(id, slot: 1, edgeId: replacement, resolve: result(true))
    wait()
    precondition(expired.wait(timeout: .now()) == .success)
    group.groupClose(id, resolve: result(true))
    wait()

    for background in [true, false] {
      beginGroup()
      group.groupConnect(id, slot: 1, edgeId: first, remote: "peer", resolve: result(true))
      wait()
      group.groupAdmit(id, first: first, second: "", muted: false, resolve: result(true))
      wait()
      if background { group.setForeground(false) }
      else {
        group.lease(id, remainingMs: 100, group: true, resolve: result(true))
        wait()
      }
      precondition(expired.wait(timeout: .now() + 0.75) == .success)
      group.setForeground(true)
      group.lease(id, remainingMs: 10000, group: true, resolve: result(false))
      wait()
    }
    // A group without any audio yet relies entirely on its expiry timer.
    beginGroup()
    group.lease(id, remainingMs: 100, group: true, resolve: result(true))
    wait()
    wait_for_close()
    beginGroup()
    group.groupConnect(id, slot: 1, edgeId: first, remote: "delayed", resolve: result(false))
    wait_connecting()
    group.groupClose(id, resolve: result(true))
    wait()
    unblock()
    wait()
    group.permission(result(true))
    wait()
    group.groupOpen(id, resolve: result(true))
    wait()
    group.lease(id, remainingMs: 10000, group: true, resolve: result(true))
    wait()
    group.groupOffer(id, slot: 1, edgeId: first, caller: false, resolve: reply(""))
    wait_connecting()
    group.groupRevoke(id, slot: 1, edgeId: first, resolve: result(true))
    wait()
    group.groupOffer(id, slot: 1, edgeId: replacement, caller: true, resolve: reply("local"))
    unblock()
    wait()
    wait()
    group.groupClose(id, resolve: result(true))
    wait()
    precondition(start_count() == before + 3)
    print("Group consent, concurrent slots, roster, cancellation, one mixer, revoke and lease expiry passed")
    // Simulate a foreground bridge surviving a reload. Losing the
    // microphone grant must stop the pump without waiting for a JS poll.
    let released = DispatchSemaphore(value: 0)
    let revoked = DispatchSemaphore(value: 0)
    let unleased = AppleVoiceSession(authorized: { revoked.wait(timeout: .now()) == .timedOut },
      requestAccess: { $0(false) }, audioFocus: { _, active in if !active { released.signal() } },
      notifications: { center })
    unleased.permission(result(true))
    wait()
    unleased.open(id, caller: true, resolve: reply("local"), reject: reject)
    wait()
    unleased.connect(id, offer: "peer", muted: false, resolve: result(true))
    wait()
    var dismissed = false
    unleased.withAudio("other-call") { claim, io in
      precondition(claim == nil && io == nil)
      done.signal()
    }
    wait()
    unleased.withAudio(id) { claim, io in
      precondition(claim != nil && io != nil)
      claim?.dismissRoute = { dismissed = true }
      done.signal()
    }
    wait()
    precondition(AppleAudioClaim.acquire(system: true) == nil)
    revoked.signal()
    precondition(released.wait(timeout: .now() + 1.5) == .success)
    unleased.close(id) { _ in done.signal() }
    wait()
    unleased.withAudio(id) { claim, io in
      precondition(claim == nil && io == nil && dismissed)
      done.signal()
    }
    wait()
    precondition(AppleAudioClaim.acquire(system: true) != nil)
    print("Exclusive audio ownership and foreground permission loss passed")
    testVisualSession(id)
    print("PCM, mute, consent, cancellation, paired discovery, home commands, LAN fallback, sleep, background and teardown passed")
  }
}
