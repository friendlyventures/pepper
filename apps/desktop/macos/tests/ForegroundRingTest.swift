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
    let owner = UUID()
    let tones = CallTones(output: .init(
      now: { now }, foreground: { active },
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
  }
}
