// From apps/desktop/macos, run
// xcrun swiftc ../../mobile/modules/pepper-iroh/ios/CallTones.swift tests/ForegroundRingTest.swift \
//   -o /tmp/pepper-ring-test && /tmp/pepper-ring-test
import AppKit
import UserNotifications

@main
struct ForegroundRingTest {
  @MainActor static func main() async {
    var now = 1_000.0
    var active = false
    var allowed = true
    var checks = 0
    var sounds = 0
    var cleared = 0
    var played = [String]()
    var playing: String?
    let owner = UUID()
    let tones = CallTones(output: .init(
      now: { now }, foreground: { active },
      start: { name, loop, device in
        precondition(playing == nil)
        playing = name
        played.append(name + (loop ? "*" : "") + (device.map { "@"+$0 } ?? ""))
        return { playing = nil }
      },
      allowed: { checks += 1; return allowed },
      send: { request in
        precondition(request.trigger == nil && request.identifier == CallTones.alert)
        precondition(request.content.sound != nil && request.content.userInfo.isEmpty)
        sounds += 1
      },
      clear: { cleared += 1 }
    ))
    func focus(_ value: Bool) {
      active = value
      NotificationCenter.default.post(name: value ? NSApplication.didBecomeActiveNotification
                                                  : NSApplication.didResignActiveNotification, object: nil)
    }
    func ring(_ id: String, until: Double) {
      precondition(tones.play(owner, id: id, name: "incoming", expiresAt: until))
    }
    ring("first", until: 10_000)
    await Task.yield()
    precondition(checks == 0 && sounds == 0)
    focus(true)
    focus(true)
    ring("first", until: 20_000)
    await Task.yield()
    precondition(checks == 1 && sounds == 1, "Do not start a second loop")
    focus(false)
    precondition(cleared == 1)
    allowed = false
    focus(true)
    await Task.yield()
    precondition(checks == 2 && sounds == 1, "Respect disabled notification sounds")
    focus(false)
    allowed = true
    focus(true)
    await Task.yield()
    precondition(sounds == 2, "Resume a live invitation on activation")
    focus(false)
    now = 10_000
    focus(true)
    await Task.yield()
    precondition(checks == 3 && sounds == 2, "A duplicate must not extend the original deadline")

    focus(false)
    ring("second", until: 20_000)
    precondition(tones.play(owner, id: "second", name: "stop"))
    focus(true)
    await Task.yield()
    precondition(checks == 3 && sounds == 2, "A stop while inactive is final")
    ring("third", until: 20_000)
    precondition(tones.play(owner, id: "second", name: "stop"))
    await Task.yield()
    precondition(sounds == 3, "A late stop must not cancel a redial")
    focus(false)
    tones.invalidate(owner)
    focus(true)
    await Task.yield()
    precondition(checks == 4 && sounds == 3, "Logout must cancel the pending invitation")

    // Switching desktop apps is not an audio interruption. The selected
    // device follows the active call only, even after a rapid redial.
    func play(_ name: String, id: String = "a") {
      precondition(tones.play(owner, id: id, name: name))
    }
    play("connecting")
    focus(false)
    precondition(playing == "connecting")
    play("ringback")
    tones.speechChanged(owner, id: "a", active: true)
    precondition(playing == nil)
    play("connected")
    tones.selectOutput(owner, id: "a", uid: "wired")
    play("reconnecting")
    tones.selectOutput(owner, id: "a", uid: "headset")
    precondition(played == ["connecting*", "ringback*", "connected", "reconnecting*@wired", "reconnecting*@headset"])

    // If the terminal request arrives first, wait for the speech route
    // to be released. If close arrives first, do not stop the later cue.
    play("busy")
    precondition(playing == nil)
    tones.speechChanged(owner, id: "a", active: false)
    precondition(playing == "busy" && played.last == "busy@headset")
    play("connecting", id: "b")
    precondition(played.last == "connecting*")
    tones.speechChanged(owner, id: "a", active: false)
    precondition(playing == "connecting")
    tones.speechChanged(owner, id: "b", active: true)
    play("reconnecting", id: "b")
    tones.speechChanged(owner, id: "b", active: false)
    precondition(playing == nil)
    play("disconnected", id: "b")
    tones.speechChanged(owner, id: "b", active: false)
    precondition(playing == "disconnected")
    tones.systemCall(true)
    precondition(playing == nil && !tones.play(owner, id: "b", name: "connecting"))
    tones.systemCall(false)
    play("connecting")
    tones.speechChanged(owner, id: "a", active: true)
    play("busy")
    tones.invalidate(owner)
    tones.speechChanged(owner, id: "a", active: false)
    precondition(playing == nil, "Logout must not revive a waiting cue")
    print("Incoming, focus, output, teardown order, redial and system call suppression passed")
  }
}
