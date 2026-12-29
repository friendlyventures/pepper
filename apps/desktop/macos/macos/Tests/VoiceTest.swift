// From apps/desktop/macos/macos
// clang -fblocks -c Tests/VoiceTest.c -o /tmp/pepper-voice-test.o
// xcrun swiftc -import-objc-header Tests/VoiceTest.h ../../../mobile/modules/pepper-iroh/ios/VoiceSession.swift \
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
    print("PCM, mute, consent, cancellation, paired discovery, home commands, LAN fallback, sleep, background and teardown passed")
  }
}
