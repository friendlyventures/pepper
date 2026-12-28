// From apps/desktop/macos, run
// xcrun swiftc macos/Pepper/Bridge/{ForegroundAlerts,PushPreviewKey}.swift \
//   ../../mobile/modules/pepper-preview/ios/NotificationInbox.swift \
//   tests/ForegroundAlertsTest.swift -o /tmp/alerts-test && /tmp/alerts-test
import UserNotifications

@main
struct ForegroundAlertsTest {
  @MainActor static func main() async {
    let alerts = ForegroundAlerts()
    let first = String(repeating: "a", count: 32)
    let second = String(repeating: "b", count: 32)
    let scope = String(repeating: "c", count: 32)
    func message(_ id: String) -> [AnyHashable: Any] {
      ["body": ["kind": "message"],
       "inbox": ["scope": scope, "revision": 2, "active": [first, second], "id": id] as [String: Any]]
    }

    // The list is in the foreground. A retry must not make a second sound.
    let list = await alerts.presentation(message(first), reading: false) { true }
    precondition(list.contains([.banner, .sound, .list]))
    precondition(!list.contains(.badge))
    let retry = await alerts.presentation(message(first), reading: false) { true }
    precondition(retry.isEmpty)

    // A different unread message sharing the same revision still alerts,
    // even when a transcript has focus.
    let another = await alerts.presentation(message(second), reading: true) { true }
    precondition(another.contains(.banner))

    // A read during the foreground grace period retires that specific alert.
    let fresh = ForegroundAlerts()
    let started = ContinuousClock.now
    let read = await fresh.presentation(message(first), reading: true) {
      started.duration(to: .now) < .milliseconds(300)
    }
    precondition(read.isEmpty)
    // A request is independent of transcript reads. Its tap can only open
    // the pending list for the same subscription while the tag is active.
    var request = message(first)
    request["body"] = ["kind": "request"]
    let banner = await fresh.presentation(request, reading: true) { true }
    precondition(banner.contains([.banner, .list, .sound]) && !banner.contains(.badge))
    let duplicate = await fresh.presentation(request, reading: false) { true }
    precondition(duplicate.isEmpty)
    let active = InboxSnapshot.from(request)
    precondition(ForegroundAlerts.requestScope(request, current: active) == scope)
    precondition(ForegroundAlerts.requestScope(message(first), current: active) == nil)
    let other = InboxSnapshot(scope: second, revision: 1, active: [first], id: nil)
    let resolved = InboxSnapshot(scope: scope, revision: 3, active: [], id: nil)
    precondition(ForegroundAlerts.requestScope(request, current: other) == nil)
    precondition(ForegroundAlerts.requestScope(request, current: resolved) == nil)
    let stale = await ForegroundAlerts().presentation(request, reading: false) { false }
    precondition(stale.isEmpty)

    let control = await fresh.presentation(["inbox": [:]], reading: false) { true }
    precondition(control.isEmpty)
  }
}
