import CryptoKit
import Foundation
import UserNotifications

struct ShareTarget: Codable {
  let id: String
  let name: String
  let group: Bool
  let photo: String?
  var saved: Bool?

  // Donated identifiers never expose the node, account or peer IDs.
  func handle(_ account: String) -> String {
    Data(SHA256.hash(data: Data((account + ":" + id).utf8))).base64EncodedString()
  }
}

struct ShareDirectory: Codable {
  let account: String
  let session: UUID
  let targets: [ShareTarget]
  let notificationScope: String?

  func suggested(_ handle: String?) -> ShareTarget? {
    guard let handle else { return nil }
    return targets.first { target in
      if target.handle(account) == handle { return true }
      // Communication notifications donate incoming interactions with
      // subscription-local identifiers. Match those suggestions too.
      guard target.saved != true, let scope = notificationScope else { return false }
      let digest = SHA256.hash(data: Data((scope + target.id).utf8))
      return handle == (target.group ? digest.map { String(format: "%02x", $0) }.joined()
                        : Data(digest).base64EncodedString())
    }
  }
}

// The extension cannot launch its containing app. Share only a directory of
// destinations and confirmed outgoing items. Session keys stay in the host.
struct ShareInbox {
  static let signal = "com.friendlyventures.pepper.share.pending"
  private let root: URL
  private var directory: URL { root.appendingPathComponent("targets") }

  static func open() throws -> Self {
    guard let group = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: "group.com.friendlyventures.pepper.share"
    ) else { throw CocoaError(.fileNoSuchFile) }
    return try ShareInbox(group: group)
  }

  init(group: URL) throws {
    var folder = group.appendingPathComponent("ShareInbox", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var attributes = URLResourceValues()
    attributes.isExcludedFromBackup = true
    try folder.setResourceValues(attributes)
    root = folder
  }

  func read() throws -> ShareDirectory? {
    do { return try PropertyListDecoder().decode(ShareDirectory.self, from: Data(contentsOf: directory)) }
    catch CocoaError.fileReadNoSuchFile { return nil }
  }

  func sync(account: String, targets: [ShareTarget], scope: String?) throws -> ShareDirectory? {
    let old = try read()
    if old?.account != account { try clear() }
    let session = old.flatMap { $0.account == account ? $0.session : nil } ?? UUID()
    let updated = ShareDirectory(account: account, session: session, targets: targets, notificationScope: scope)
    let data = try PropertyListEncoder().encode(updated)
    try data.write(to: directory, options: [.atomic, .completeFileProtection])
    return old
  }

  private func items() throws -> [URL] {
    try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
      .filter { $0.pathExtension == "share" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
  }

  func clear() throws {
    if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    for file in try items() { try FileManager.default.removeItem(at: file) }
    cancelReminderIfEmpty()
  }

  func enqueue(session: UUID, peer: String, text: String, media: [[String: Any]]) throws {
    guard let current = try read(), session == current.session, current.targets.contains(where: { $0.id == peer }),
          (!text.isEmpty || !media.isEmpty), text.utf8.count <= 4000, media.count <= 6 else {
      throw CocoaError(.fileWriteUnknown)
    }
    let id = UUID().uuidString
    let payload: [String: Any] = ["accountId": current.account, "peer": peer, "id": id,
                                  "text": text, "media": media, "confirmed": true]
    let file = root.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(id).share")
    let data = try PropertyListSerialization.data(fromPropertyList: payload, format: .binary, options: 0)
    try data.write(to: file, options: [.atomic, .completeFileProtection])
    // Logout may have raced a large attachment write.
    guard try read()?.session == session else {
      try? FileManager.default.removeItem(at: file)
      throw CocoaError(.fileNoSuchFile)
    }
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName(Self.signal as CFString), nil, nil, true)
  }

  func pending() throws -> [String: Any]? {
    guard let file = try items().first else { return nil }
    let data = try Data(contentsOf: file)
    return try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
  }

  func finish(_ id: String) throws {
    guard UUID(uuidString: id) != nil else { return }
    if let file = try items().first(where: { $0.lastPathComponent.hasSuffix("-\(id).share") }) {
      try FileManager.default.removeItem(at: file)
    }
    cancelReminderIfEmpty()
  }

  #if os(iOS)
  private static let reminder = "pepper.share.pending"

  func remindIfPending() async {
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus),
          (try? items().isEmpty) == false else { return }
    let content = UNMutableNotificationContent()
    content.title = "Message queued"
    content.body = "Tap to open Pepper and send."
    content.interruptionLevel = .passive
    let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 4, repeats: false)
    try? await center.add(UNNotificationRequest(identifier: Self.reminder, content: content, trigger: trigger))
    // The foreground reader may have acknowledged during notification setup.
    cancelReminderIfEmpty()
  }
  #endif

  private func cancelReminderIfEmpty() {
    #if os(iOS)
    guard (try? items().isEmpty) == true else { return }
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [Self.reminder])
    center.removeDeliveredNotifications(withIdentifiers: [Self.reminder])
    #endif
  }
}
