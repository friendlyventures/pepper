import UserNotifications

@MainActor
final class ForegroundAlerts {
  private let sleep: @MainActor (Duration) async -> Void
  private var presented: [String] = []

  init(sleep: @escaping @MainActor (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
    self.sleep = sleep
  }

  nonisolated static func requestScope(_ info: [AnyHashable: Any], current: InboxSnapshot?) -> String? {
    guard (info["body"] as? [String: Any])?["kind"] as? String == "request",
          let snapshot = InboxSnapshot.from(info), snapshot.id != nil,
          let current, current.scope == snapshot.scope, !current.removes(snapshot) else { return nil }
    return snapshot.scope
  }

  func presentation(_ info: [AnyHashable: Any], reading: Bool,
                    reconcile: () async -> Bool) async -> UNNotificationPresentationOptions {
    let kind = (info["body"] as? [String: Any])?["kind"] as? String
    guard kind == "message" || kind == "request" else {
      if info["inbox"] != nil { _ = await reconcile() }
      return []
    }
    let snapshot = InboxSnapshot.from(info)
    if kind == "request" && snapshot?.id == nil { return [] }
    if kind == "message" && reading && snapshot?.id != nil {
      // Let the 300 ms visible-row timer and its sync round trip retire this
      // exact alert. A focused window alone says nothing about what was read.
      await sleep(.milliseconds(800))
    }
    guard await reconcile() else { return [] }
    if let snapshot, let id = snapshot.id {
      // Retries can share a tag. Distinct messages can share a revision.
      let key = snapshot.scope + id
      guard !presented.contains(key) else { return [] }
      presented.append(key)
      if presented.count > 16 { presented.removeFirst() }
    }
    // A badge embedded in an alert may already be out of date after the
    // grace period. Authenticated sync owns the foreground count.
    return [.banner, .list, .sound]
  }
}
