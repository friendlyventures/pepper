// From apps/desktop/macos, run
// xcrun swiftc macos/Pepper/Bridge/{ForegroundAlerts,PushPreviewKey}.swift \
//   ../../mobile/modules/pepper-preview/ios/NotificationInbox.swift \
//   tests/ForegroundAlertsTest.swift -o /tmp/alerts-test && /tmp/alerts-test
import UserNotifications

@main
struct ForegroundAlertsTest {
  @MainActor static func main() async {
    var waits: [Duration] = []
    let alerts = ForegroundAlerts { waits.append($0) }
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
    precondition(waits.isEmpty, "The chat list should alert immediately")

    // A different unread message sharing the same revision still alerts,
    // even when a transcript has focus.
    let another = await alerts.presentation(message(second), reading: true) {
      precondition(waits == [.milliseconds(800)], "Reconcile after the read grace period")
      return true
    }
    precondition(another.contains([.banner, .sound]))

    // A read during the foreground grace period retires that specific alert.
    var unread = true
    var reconciliations = 0
    let fresh = ForegroundAlerts { duration in
      waits.append(duration)
      unread = false
    }
    let read = await fresh.presentation(message(first), reading: true) {
      reconciliations += 1
      return unread
    }
    precondition(read.isEmpty && reconciliations == 1, "A read during the wait should suppress the alert")

    // A request is independent of transcript reads. Its tap can only open
    // the pending list for the same subscription while the tag is active.
    var request = message(first)
    request["body"] = ["kind": "request"]
    let banner = await fresh.presentation(request, reading: true) { true }
    precondition(banner.contains([.banner, .list, .sound]) && !banner.contains(.badge))
    let duplicate = await fresh.presentation(request, reading: false) { true }
    precondition(duplicate.isEmpty)
    precondition(waits.count == 2, "Request alerts must bypass the transcript read wait")
    let active = InboxSnapshot.from(request)
    precondition(ForegroundAlerts.requestScope(request, current: active) == scope)
    precondition(ForegroundAlerts.requestScope(message(first), current: active) == nil)
    let other = InboxSnapshot(scope: second, revision: 1, active: [first], id: nil)
    let resolved = InboxSnapshot(scope: scope, revision: 3, active: [], id: nil)
    precondition(ForegroundAlerts.requestScope(request, current: other) == nil)
    precondition(ForegroundAlerts.requestScope(request, current: resolved) == nil)
    let stale = await ForegroundAlerts().presentation(request, reading: false) { false }
    precondition(stale.isEmpty)

    let control = await fresh.presentation(["inbox": [:]], reading: true) {
      reconciliations += 1
      return true
    }
    precondition(control.isEmpty && reconciliations == 2, "Silent inbox changes still need reconciliation")
    precondition(waits.count == 2, "Silent changes should bypass the wait")
  }
}
