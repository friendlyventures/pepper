import CryptoKit
import Foundation
import UserNotifications

struct ShareDocument: Sendable {
  let url: URL
  let name: String
  let size: Int

  var valid: Bool {
    !name.isEmpty && name != "." && name != ".." && !name.contains("/") && !name.contains("\\")
      && !name.contains("\0") && name.utf8.count <= 1024 && (1...4 * 1024 * 1024 * 1024).contains(size)
  }

  func verify() throws {
    guard valid, url.isFileURL, url.host?.isEmpty != false else { throw CocoaError(.fileReadCorruptFile) }
    // A URL's resource values can outlive a file replaced at the same path.
    var info = stat()
    guard lstat(url.path, &info) == 0 else {
      if errno == ENOENT { throw CocoaError(.fileReadNoSuchFile) }
      throw CocoaError(.fileReadUnknown)
    }
    guard info.st_mode & S_IFMT == S_IFREG, info.st_size == size else {
      throw CocoaError(.fileReadCorruptFile)
    }
  }

  // Neither the original filename nor the source path chooses the destination.
  // Prefer an independent copy-on-write snapshot for multi-gigabyte files.
  func copy(to target: URL) throws {
    try verify()
    if clonefile(url.path, target.path, UInt32(CLONE_NOFOLLOW)) != 0 {
      try FileManager.default.copyItem(at: url, to: target)
    }
    try ShareDocument(url: target, name: name, size: size).verify()
    #if os(iOS)
    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
    #endif
  }
}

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
    // An extension terminated mid-copy can leave an unpublished package.
    for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
      where file.pathExtension == "share" || file.pathExtension == "preparing" {
      try FileManager.default.removeItem(at: file)
    }
    cancelReminderIfEmpty()
  }

  func enqueue(session: UUID, peer: String, text: String, media: [[String: Any]], file document: ShareDocument? = nil) throws {
    guard let current = try read(), session == current.session, current.targets.contains(where: { $0.id == peer }),
          (document == nil ? !text.isEmpty || !media.isEmpty : media.isEmpty),
          text.utf8.count <= 4000, media.count <= 6 else {
      throw CocoaError(.fileWriteUnknown)
    }
    let id = UUID().uuidString
    var payload: [String: Any] = ["accountId": current.account, "session": session.uuidString, "peer": peer, "id": id,
                                  "text": text, "media": media, "confirmed": true]
    let file = root.appendingPathComponent("\(Int(Date().timeIntervalSince1970 * 1000))-\(id).share")
    if let document {
      payload["document"] = ["name": document.name, "size": document.size]
    }
    let data = try PropertyListSerialization.data(fromPropertyList: payload, format: .binary, options: 0)
    if let document {
      let files = FileManager.default
      let scratch = files.temporaryDirectory.resolvingSymlinksInPath().path + "/"
      guard document.url.resolvingSymlinksInPath().path.hasPrefix(scratch) else {
        throw CocoaError(.fileReadNoPermission)
      }
      // Publish the metadata and original together. The host only observes
      // completed packages, and can remove both in one acknowledgement.
      let package = root.appendingPathComponent(id + ".preparing", isDirectory: true)
      try files.createDirectory(at: package, withIntermediateDirectories: false)
      defer { try? files.removeItem(at: package) }
      try document.copy(to: package.appendingPathComponent("original"))
      try data.write(to: package.appendingPathComponent("metadata"), options: [.atomic, .completeFileProtection])
      try Task.checkCancellation()
      try files.moveItem(at: package, to: file)
    } else {
      try data.write(to: file, options: [.atomic, .completeFileProtection])
    }
    // Logout may have raced a large attachment write.
    do {
      guard let latest = try read(), latest.session == session, latest.targets.contains(where: { $0.id == peer }) else {
        throw CocoaError(.fileNoSuchFile)
      }
    } catch {
      try? FileManager.default.removeItem(at: file)
      throw error
    }
    CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName(Self.signal as CFString), nil, nil, true)
  }

  func pending(stage: ((String, ShareDocument) throws -> Void)? = nil) throws -> [String: Any]? {
    guard let file = try items().first else { return nil }
    // A locked file must stay queued. Only classify the contents after a
    // successful read, and never acknowledge an ID from a damaged payload.
    let invalid = ["id": "invalid:" + file.lastPathComponent, "error": "Couldn’t read this item. Share it again."]
    let properties = try file.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
    guard properties.isSymbolicLink == false else { return invalid }
    let package = properties.isDirectory == true
    let data: Data
    if package {
      let metadata = file.appendingPathComponent("metadata")
      do {
        let info = try metadata.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard info.isRegularFile == true, info.isSymbolicLink == false, (info.fileSize ?? 0) <= 64 * 1024 else { return invalid }
        data = try Data(contentsOf: metadata)
      } catch CocoaError.fileReadNoSuchFile { return invalid }
    } else {
      data = try Data(contentsOf: file)
    }
    guard let item = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          let id = item["id"] as? String, UUID(uuidString: id) != nil, file.lastPathComponent.hasSuffix("-\(id).share"),
          let account = item["accountId"] as? String, !account.isEmpty,
          let peer = item["peer"] as? String, !peer.isEmpty,
          let confirmed = item["confirmed"] as? NSNumber, CFGetTypeID(confirmed) == CFBooleanGetTypeID(), confirmed.boolValue,
          let text = item["text"] as? String, text.utf8.count <= 4000,
          let media = item["media"] as? [[String: Any]], media.count <= 6,
          package == (item["document"] != nil), package ? media.isEmpty : !text.isEmpty || !media.isEmpty,
          media.allSatisfy({ ($0["jpeg"] as? String)?.isEmpty == false }),
          JSONSerialization.isValidJSONObject(media) else { return invalid }
    // Older extensions only supplied the account. New shares must also
    // belong to this sign-in, even if the same person has signed back in.
    if package || item["session"] != nil {
      guard let current = try read(), current.account == account,
            current.targets.contains(where: { $0.id == peer }),
            item["session"] as? String == current.session.uuidString else { return invalid }
    }
    var result: [String: Any] = ["id": id, "accountId": account, "peer": peer, "confirmed": true, "text": text, "media": media]
    if package {
      guard let descriptor = item["document"] as? [String: Any], let name = descriptor["name"] as? String,
            let size = descriptor["size"] as? Int else { return invalid }
      let document = ShareDocument(url: file.appendingPathComponent("original"), name: name, size: size)
      var attachment: [String: Any] = ["kind": "file", "name": name, "size": size, "jpeg": ""]
      do {
        try document.verify()
        if size <= 4 * 1024 * 1024 {
          let bytes = try Data(contentsOf: document.url)
          guard bytes.count == size else { return invalid }
          attachment["jpeg"] = bytes.base64EncodedString()
        } else {
          guard let stage else { throw CocoaError(.fileWriteUnknown) }
          try stage(id.lowercased(), document)
          attachment["localFileId"] = id.lowercased()
        }
      } catch CocoaError.fileReadNoSuchFile { return invalid }
        catch CocoaError.fileReadCorruptFile { return invalid }
        catch CocoaError.fileReadInvalidFileName { return invalid }
      result["file"] = attachment
    }
    return result
  }

  func finish(_ id: String) throws {
    // Match only an enumerated file. The discard token is never a path.
    let validID = UUID(uuidString: id) != nil
    if let file = try items().first(where: {
      validID ? $0.lastPathComponent.hasSuffix("-\(id).share") : "invalid:" + $0.lastPathComponent == id
    }) {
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
