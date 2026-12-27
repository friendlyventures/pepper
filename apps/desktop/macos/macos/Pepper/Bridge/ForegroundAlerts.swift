import UserNotifications

@MainActor
final class ForegroundAlerts {
  private var presented: [String] = []

  func presentation(_ info: [AnyHashable: Any], reading: Bool,
                    reconcile: () async -> Bool) async -> UNNotificationPresentationOptions {
    let message = (info["body"] as? [String: Any])?["kind"] as? String == "message"
    guard message else {
      if info["inbox"] != nil { _ = await reconcile() }
      return []
    }
    let snapshot = InboxSnapshot.from(info)
    if reading && snapshot?.id != nil {
      // Let the 300 ms visible-row timer and its sync round trip retire this
      // exact alert. A focused window alone says nothing about what was read.
      try? await Task.sleep(for: .milliseconds(800))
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
