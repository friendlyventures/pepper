import Foundation
import Security
import UserNotifications

// Shared by the iOS and macOS hosts only. Persist before waking React so a
// cold launch or suspension cannot strand a reply between Apple and SQLite.
enum NotificationReply {
  static let changed = Notification.Name("PepperReplyPending")
  private static let queue = DispatchQueue(label: "com.friendlyventures.pepper.replies")
  private static var completions: [String: () -> Void] = [:]

  static func register() {
    let action = UNTextInputNotificationAction(identifier: ReplyRoute.action, title: "Reply",
      options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: "Message")
    let category = UNNotificationCategory(identifier: ReplyRoute.category, actions: [action],
      intentIdentifiers: ["INSendMessageIntent"], options: [])
    UNUserNotificationCenter.current().setNotificationCategories([category])
  }

  static func handle(_ response: UNNotificationResponse, complete: @escaping () -> Void) -> Bool {
    guard response.actionIdentifier == ReplyRoute.action else { return false }
    receive(response.notification.request.content, input: (response as? UNTextInputNotificationResponse)?.userText ?? "",
            complete: complete)
    return true
  }

  static func receive(_ content: UNNotificationContent, input: String, complete callback: @escaping () -> Void) {
    // iOS may restore the background scene snapshot from this callback.
    // Complete on main even when the action times out or storage fails.
    let complete = { DispatchQueue.main.async { callback() } }
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    queue.async {
      guard !text.isEmpty, text.utf8.count <= 4000,
            let (id, target) = ReplyRoute.resolve(content, current: NotificationInbox.current(), key: PreviewKey.read()) else {
        feedback()
        complete()
        return
      }
      if completions[id] != nil { complete(); return }
      do {
        let data = try PropertyListEncoder().encode(["id": id, "target": target, "text": text])
        var item = query(id)
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status != errSecDuplicateItem { try check(status) }
      } catch {
        feedback()
        complete()
        return
      }
      completions[id] = complete
      DispatchQueue.main.async { NotificationCenter.default.post(name: changed, object: nil) }
      // The OS may suspend a cold launch before JavaScript finishes. Leave
      // the entry for the next launch and end the OS action exactly once.
      queue.asyncAfter(deadline: .now() + 15) {
        guard let done = completions.removeValue(forKey: id) else { return }
        feedback(pending: id)
        done()
      }
    }
  }

  // Keep the user's reply in the private host keychain, never in the
  // extension's shared preview access group or the notification payload.
  private static func query(_ id: String? = nil) -> [CFString: Any] {
    var request: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword, kSecUseDataProtectionKeychain: true,
      kSecAttrAccessGroup: "W2M45J7495.com.friendlyventures.pepper",
      kSecAttrService: "com.friendlyventures.pepper.reply",
    ]
    request[kSecAttrAccount] = id
    return request
  }

  private static func check(_ status: OSStatus) throws {
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }

  static func pending() throws -> [[String: String]] {
    try queue.sync {
      var request = query()
      request[kSecMatchLimit] = kSecMatchLimitAll
      request[kSecReturnAttributes] = true
      var result: CFTypeRef?
      let status = SecItemCopyMatching(request as CFDictionary, &result)
      if status == errSecItemNotFound { return [] }
      try check(status)
      guard let rows = result as? [[CFString: Any]] else { throw CocoaError(.coderReadCorrupt) }
      func date(_ row: [CFString: Any]) -> Date { row[kSecAttrCreationDate] as? Date ?? .distantPast }
      return try rows.sorted { date($0) < date($1) }.map { row in
        // Keychain forbids returning all generic-password values in one call.
        guard let id = row[kSecAttrAccount] as? String else { throw CocoaError(.coderReadCorrupt) }
        var item = query(id)
        item[kSecReturnData] = true
        var value: CFTypeRef?
        try check(SecItemCopyMatching(item as CFDictionary, &value))
        guard let data = value as? Data else { throw CocoaError(.coderReadCorrupt) }
        return try PropertyListDecoder().decode([String: String].self, from: data)
      }
    }
  }

  static func finish(_ id: String, accepted: Bool) throws {
    try queue.sync {
      let status = SecItemDelete(query(id) as CFDictionary)
      if status != errSecItemNotFound {
        try check(status)
        if !accepted { feedback() }
      }
      UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["pending-" + id])
      completions.removeValue(forKey: id)?()
    }
  }

  static func clear() throws {
    try queue.sync {
      let status = SecItemDelete(query() as CFDictionary)
      if status != errSecItemNotFound { try check(status) }
      for done in completions.values { done() }
      completions.removeAll()
    }
  }

  private static func feedback(pending: String? = nil) {
    let notice = UNMutableNotificationContent()
    notice.userInfo = ["body": ["kind": "replyStatus"]]
    notice.body = pending == nil ? "Couldn't send reply. Open Pepper to try again." : "Open Pepper to finish sending your reply."
    UNUserNotificationCenter.current().add(UNNotificationRequest(
      identifier: pending.map { "pending-" + $0 } ?? "pepper.reply.failed", content: notice, trigger: nil))
  }
}
