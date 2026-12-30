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
    var permission = CallTones.Output.Permission.audible
    var checks = 0
    var requests: [UNNotificationRequest] = []
    var cleared = [String]()
    var sleeps: [CheckedContinuation<Void, Never>] = []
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
      permission: { checks += 1; return permission },
      send: { request in
        precondition(request.trigger == nil && (request.content.sound != nil) == (permission == .audible))
        precondition(request.content.userInfo.isEmpty && !request.content.title.isEmpty)
        requests.append(request)
      },
      clear: { cleared.append($0) },
      pause: { await withCheckedContinuation { sleeps.append($0) } }
    ))
    func focus(_ value: Bool) {
      active = value
      NotificationCenter.default.post(name: value ? NSApplication.didBecomeActiveNotification
                                                  : NSApplication.didResignActiveNotification, object: nil)
    }
    func ring(_ id: String, until: Double, video: Bool = false) {
      precondition(tones.play(owner, id: id, name: "incoming", expiresAt: until, video: video))
    }
    func tick() async {
      let waiting = sleeps
      sleeps.removeAll()
      for item in waiting { item.resume() }
      for _ in 0..<4 { await Task.yield() }
    }
    ring("first", until: 10_000, video: true)
    await tick()
    precondition(requests.count == 1 && requests[0].content.title == "Incoming video call")
    let first = requests[0].identifier
    precondition(tones.presentation(first).contains([.banner, .list, .sound]))
    await tick()
    precondition(requests.count == 1, "Only one background banner")
    focus(true)
    focus(true)
    ring("first", until: 20_000)
    await tick()
    precondition(requests.count == 2 && requests[1].identifier == first)
    precondition(tones.presentation(first) == [.sound])
    focus(false)
    await tick()
    precondition(requests.count == 2)
    now = 10_000
    await tick()
    precondition(!tones.ringing(first) && cleared == [first], "Duplicate must not extend the deadline")
    ring("second", until: 20_000)
    precondition(tones.play(owner, id: "second", name: "stop"))
    await tick()
    precondition(requests.count == 2)
    permission = .denied
    focus(true)
    ring("denied", until: 20_000)
    await tick()
    precondition(requests.count == 2 && checks > 0)
    permission = .audible
    ring("third", until: 20_000)
    precondition(tones.play(owner, id: "second", name: "stop"))
    await tick()
    precondition(requests.count == 3 && requests[2].content.title == "Incoming voice call")
    let last = requests[2].identifier
    precondition(last != first && tones.presentation(first).isEmpty)
    precondition(tones.presentation(last) == [.sound])
    focus(false)
    await tick()
    precondition(requests.count == 4 && requests[3].identifier == last)
    precondition(tones.presentation(last).contains(.banner))
    tones.invalidate(owner)
    await tick()
    precondition(!tones.ringing(last) && cleared.last == last && requests.count == 4)

    permission = .silent
    ring("silent", until: 20_000)
    await tick()
    precondition(requests.count == 5 && requests.last?.content.sound == nil)
    focus(true)
    await tick()
    precondition(requests.count == 5)
    tones.invalidate(owner)
    await tick()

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
