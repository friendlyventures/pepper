import CoreText
import CryptoKit
import Foundation
import ImageIO
import Intents
import Security
import UserNotifications

struct Preview: Decodable {
  let sender: String
  let senderId: String?
  let groupId: String?
  let groupName: String?
  let body: String

  var reaction: Bool?
  var message: MessageHint?
  var botTag: String?

  // A bot card has no chat reply address. In particular an "Only you"
  // update in a group must never donate the group to Siri or quick reply.
  func botTarget(_ inbox: InboxSnapshot) -> String? {
    guard let botTag, let id = inbox.id, botTag == inbox.scope + id,
          senderId == nil, groupId == nil, message == nil, reaction != true else { return nil }
    return botTag
  }

  struct MessageHint: Decodable {
    let scope: String
    let tag: String
    let id: String
    let createdAt: Int64
    let entry: Int64
    let body: String?
    let photo: PhotoHint?
  }

  // A malformed optional thumbnail must not erase a valid caption or the
  // dimensions that reserve space for a photo before the first sync.
  struct PhotoHint: Decodable {
    private enum CodingKeys: CodingKey { case width, height, captioned, thumbnail }
    let fields: [String: Any]?
    let thumbnail: Data?

    init(from decoder: Decoder) {
      guard let values = try? decoder.container(keyedBy: CodingKeys.self),
            let width = try? values.decode(UInt16.self, forKey: .width), width > 0,
            let height = try? values.decode(UInt16.self, forKey: .height), height > 0 else {
        fields = nil
        thumbnail = nil
        return
      }
      var photo: [String: Any] = ["width": Int(width), "height": Int(height)]
      if (try? values.decode(Bool.self, forKey: .captioned)) == true { photo["captioned"] = true }
      if let encoded = try? values.decode(String.self, forKey: .thumbnail),
         encoded.utf8.count <= 1024, let data = Data(base64Encoded: encoded),
         data.base64EncodedString() == encoded, Self.isThumbnail(data) {
        thumbnail = data
        photo["thumbnail"] = encoded
      } else {
        thumbnail = nil
      }
      fields = photo
    }

    private static func isThumbnail(_ data: Data) -> Bool {
      // ImageIO can report complete metadata even for a truncated scan.
      guard data.starts(with: [0xff, 0xd8]), data.suffix(2).elementsEqual([0xff, 0xd9]),
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            CGImageSourceGetType(source) as String? == "public.jpeg",
            CGImageSourceGetCount(source) == 1,
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = properties[kCGImagePropertyPixelWidth] as? Int, (1...96).contains(width),
            let height = properties[kCGImagePropertyPixelHeight] as? Int, (1...96).contains(height)
      else { return false }
      return CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete
    }
  }

  // Never treat the outer APNs metadata, a reaction or a legacy banner
  // as message content. Both identifiers must come from inside the seal.
  func transcript(scope: String, tag: String, expiresAt: Int64) -> [String: Any]? {
    guard reaction != true, let senderId, !senderId.isEmpty, let message,
          message.scope == scope, message.tag == tag, !message.id.isEmpty,
          (1...9_007_199_254_740_991).contains(message.entry),
          (1...9_007_199_254_740_991).contains(message.createdAt) else { return nil }
    var result: [String: Any] = [
      "scope": scope, "tag": tag, "expiresAt": expiresAt, "senderId": senderId,
      "id": message.id, "createdAt": message.createdAt, "entry": message.entry,
      "body": message.body ?? body,
    ]
    result["groupId"] = groupId
    result["photo"] = message.photo?.fields
    return result
  }

  static func open(_ encoded: String, key: Data?) -> Preview? {
    guard let key, key.count == 32, (39...2048).contains(encoded.utf8.count),
          encoded.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
    let base = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    let padded = base + String(repeating: "=", count: (4 - base.utf8.count % 4) % 4)
    guard let data = Data(base64Encoded: padded), data.base64EncodedString() == padded,
          let box = try? AES.GCM.SealedBox(combined: data),
          let json = try? AES.GCM.open(box, using: SymmetricKey(data: key),
                                       authenticating: Data("pepper-preview-v1".utf8)),
          json.count <= 1500,
          let result = try? JSONDecoder().decode(Preview.self, from: json),
          !result.sender.isEmpty, !result.body.isEmpty,
          (result.groupId == nil) == (result.groupName == nil),
          result.groupId?.hasPrefix("group:") != false, result.groupName?.isEmpty != true else { return nil }
    // Older nodes include the full fix in both the banner and transcript
    // hint. Withhold that hint from the cache and let sync load the pin.
    if result.body.hasPrefix("📍 Location") || result.message?.body?.hasPrefix("📍 Location") == true {
      return Preview(sender: result.sender, senderId: result.senderId, groupId: result.groupId,
                     groupName: result.groupName, body: "Location")
    }
    return result
  }
}

// Persist only the original encrypted payload, never the opened text. The
// extension and host replace the active set and ciphertexts in a single CAS.
struct SealedMessage: Codable, Equatable {
  let blob: String
  let expiresAt: Int64

  static let lifetime: Int64 = 3_600_000
  static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}

struct InboxSnapshot: Codable, Equatable {
  let scope: String
  let revision: Int64
  let active: [String]
  let id: String?
  // Local only. Active tags include reactions, which do not count as unread.
  var unreadCount: Int?
  var messages: [String: SealedMessage]?

  mutating func carryMessages(from previous: Self?, tag: String?, sealed: SealedMessage?, now: Int64 = SealedMessage.now) {
    if let previous, previous.scope == scope {
      // Keep an expired tag until it leaves the inbox. A delayed duplicate
      // must not restart its lifetime or resurrect the preview.
      messages = previous.messages?.filter { active.contains($0.key) }.mapValues {
        $0.expiresAt > now ? $0 : SealedMessage(blob: "", expiresAt: $0.expiresAt)
      }
    }
    guard let tag, let sealed, active.contains(tag), messages?[tag] == nil else { return }
    if messages == nil { messages = [:] }
    messages?[tag] = sealed
  }

  func pendingMessages(scope: String, key: Data, now: Int64) -> [[String: Any]] {
    guard scope == self.scope, let messages else { return [] }
    return active.compactMap { tag in
      guard let item = messages[tag], item.expiresAt > now, item.expiresAt <= now + SealedMessage.lifetime,
            let preview = Preview.open(item.blob, key: key) else { return nil }
      return preview.transcript(scope: scope, tag: tag, expiresAt: item.expiresAt)
    }
  }

  static func decode(_ data: Data) -> Self? {
    // Neither the gateway nor the sync bridge may seed local state.
    guard data.count <= 2048, let value = restore(data), value.messages == nil else { return nil }
    return value
  }

  static func restore(_ data: Data) -> Self? {
    func tag(_ value: String) -> Bool {
      value.utf8.count == 32 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    guard data.count <= 40_960,
          let value = try? JSONDecoder().decode(Self.self, from: data),
          tag(value.scope), (0...9_007_199_254_740_991).contains(value.revision),
          value.unreadCount.map({ (0...2_147_483_647).contains($0) }) ?? true,
          value.active.count <= 16, value.active.allSatisfy(tag),
          Set(value.active).count == value.active.count,
          value.id.map(value.active.contains) ?? true else { return nil }
    return value
  }

  static func from(_ info: [AnyHashable: Any]) -> Self? {
    guard let object = info["inbox"] as? [String: Any],
          let data = try? JSONSerialization.data(withJSONObject: object),
          var snapshot = decode(data) else { return nil }
    if let badge = (info["aps"] as? [String: Any])?["badge"] as? Int,
       (0...2_147_483_647).contains(badge) {
      snapshot.unreadCount = badge
    }
    return snapshot
  }

  // The delivered list may already contain a newer notification, even if we
  // haven't yet received its snapshot. Never delete it from an older read.
  func removes(_ alert: Self) -> Bool {
    guard scope == alert.scope, revision >= alert.revision, let tag = alert.id else { return false }
    return !active.contains(tag)
  }

  // Only present a scoped push if the committed inbox still includes this
  // exact alert. Another unread message may have advanced the revision.
  func canPresent(in latest: Self?) -> Bool {
    guard let id, let latest, latest.scope == scope, latest.revision >= revision else { return false }
    return latest.active.contains(id)
  }

  // A badge-only APNs update bypasses the notification service extension.
  // Use the newer sync/APNs total. A nonempty window alone cannot tell
  // us how many messages were unread, even when it has fewer than 16 tags.
  func replacementBadge(for info: [AnyHashable: Any]) -> Int? {
    guard let aps = info["aps"] as? [String: Any], aps["badge"] is Int, aps["alert"] == nil,
          let control = Self.from(info), control.id == nil, control.scope == scope,
          control.revision < revision else { return nil }
    return unreadCount ?? (active.isEmpty ? 0 : nil)
  }
}

// The reply action uses a subscription-local destination, bound to this
// exact alert and preview key even when the message hint has expired.
enum ReplyRoute {
  static let category = "pepper.message.reply"
  static let action = "pepper.reply"

  // Load each reply independently. A locked or malformed item stays in
  // storage and must never authorize acknowledging a different reply.
  static func pending(_ ids: [String], load: (String) throws -> Data) -> [[String: String]] {
    ids.compactMap { id in
      guard let reply = try? PropertyListDecoder().decode([String: String].self, from: load(id)),
            reply["id"] == id, reply["target"]?.isEmpty == false, reply["text"]?.isEmpty == false else { return nil }
      return reply
    }
  }

  private static func signature(_ target: String, scope: String, id: String, key: Data) -> String {
    let context = Data("pepper.reply.v1:\(scope):\(id):\(target)".utf8)
    return Data(HMAC<SHA256>.authenticationCode(for: context, using: SymmetricKey(data: key))).base64EncodedString()
  }

  static func attach(to content: UNMutableNotificationContent, peer: String, inbox: InboxSnapshot, key: Data) {
    guard let id = inbox.id, !peer.isEmpty else { return }
    let target = SHA256.hash(data: Data((inbox.scope + peer).utf8)).map { String(format: "%02x", $0) }.joined()
    // Expo exposes userInfo.body as content.data. Keep the existing wire key
    // for both chat types and bind the default tap to the same peer as Reply.
    content.userInfo["body"] = ["kind": "message", "groupTag": target]
    content.userInfo["reply"] = ["target": target, "proof": signature(target, scope: inbox.scope, id: id, key: key)]
    content.categoryIdentifier = category
  }

  static func resolve(_ content: UNNotificationContent, current: InboxSnapshot?, key: Data?) -> (id: String, target: String)? {
    guard content.categoryIdentifier == category, let key, let current,
          let inbox = InboxSnapshot.from(content.userInfo), let id = inbox.id,
          current.scope == inbox.scope, !current.removes(inbox),
          let route = content.userInfo["reply"] as? [String: String],
          let target = route["target"], target.utf8.count == 64,
          route["proof"] == signature(target, scope: inbox.scope, id: id, key: key) else { return nil }
    return (id, target)
  }
}

enum NotificationInbox {
  static let changed = Notification.Name("PepperInboxChanged")

  private static func query(_ item: String) -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecUseDataProtectionKeychain: true,
     kSecAttrService: "com.friendlyventures.pepper.notifications", kSecAttrAccount: item,
     kSecAttrAccessGroup: "W2M45J7495.com.friendlyventures.pepper.preview-key"]
  }

  private static func read(_ item: String) throws -> Data? {
    var request = query(item)
    request[kSecReturnData] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    return data
  }

  private static func remove(_ item: String) throws {
    let status = SecItemDelete(query(item) as CFDictionary)
    if status != errSecSuccess && status != errSecItemNotFound {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }

  // The app and notification extension are separate processes. Compare the
  // prior value on update so a delayed push cannot rewind a concurrent sync.
  private static func replace(_ item: String, from old: Data?, to data: Data) throws -> Bool {
    var request = query(item)
    let attributes: [CFString: Any] = [
      kSecValueData: data, kSecAttrGeneric: Data(SHA256.hash(data: data)),
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status: OSStatus
    if let old {
      request[kSecAttrGeneric] = Data(SHA256.hash(data: old))
      status = SecItemUpdate(request as CFDictionary, attributes as CFDictionary)
      if status == errSecItemNotFound { return false }
    } else {
      status = SecItemAdd(request.merging(attributes) { _, new in new } as CFDictionary, nil)
      if status == errSecDuplicateItem { return false }
    }
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    return true
  }

  static func clearAvatars() throws {
    INInteraction.delete(with: "pepper-notifications", completion: nil)
    try remove("avatars")
  }

  static func reset() throws {
    try remove("snapshot")
    try clearAvatars()
  }

  static func current() -> InboxSnapshot? {
    (try? read("snapshot")).flatMap(InboxSnapshot.restore)
  }

  static func pendingMessages(scope: String) -> [[String: Any]] {
    guard let snapshot = current(), snapshot.scope == scope, snapshot.messages?.isEmpty == false,
          let key = PreviewKey.read() else { return [] }
    let rows = snapshot.pendingMessages(scope: scope, key: key, now: SealedMessage.now)
    guard PreviewKey.read() == key, let latest = current(), latest.scope == scope else { return [] }
    return rows.filter { row in
      guard let tag = row["tag"] as? String else { return false }
      return latest.messages?[tag]?.blob == snapshot.messages?[tag]?.blob
    }
  }

  static func clearMessages() throws {
    for _ in 0..<4 {
      guard let data = try read("snapshot"), var snapshot = InboxSnapshot.restore(data),
            snapshot.messages != nil else { return }
      snapshot.messages = nil
      if try replace("snapshot", from: data, to: JSONEncoder().encode(snapshot)) { return }
    }
    throw CocoaError(.fileWriteUnknown)
  }

  static func reconcileInbox(_ json: String) async throws {
    if json == "{}" { try reset(); return }
    guard let update = InboxSnapshot.decode(Data(json.utf8)), update.id == nil else {
      throw CocoaError(.coderReadCorrupt)
    }
    _ = try await apply(update, authenticated: true)
  }

  @discardableResult
  static func receive(_ info: [AnyHashable: Any], sealed: SealedMessage? = nil) async -> Bool {
    guard info["inbox"] != nil else { return true } // Legacy notification.
    guard let update = InboxSnapshot.from(info) else { return false }
    return (try? await apply(update, authenticated: false, sealed: sealed)) ?? false
  }

  static func repairStaleBadge(_ info: [AnyHashable: Any]) async {
    // A newer sync or delivery can finish during the asynchronous OS write.
    // Recheck the pinned snapshot, never applying a count across accounts.
    var lastWrite: Int?
    for _ in 0..<4 {
      guard let snapshot = current(), let count = snapshot.replacementBadge(for: info),
            count != lastWrite else { return }
      do { try await UNUserNotificationCenter.current().setBadgeCount(count) }
      catch { return } // The next authenticated foreground sync retries.
      lastWrite = count
    }
  }

  private static func apply(_ update: InboxSnapshot, authenticated: Bool, sealed: SealedMessage? = nil) async throws -> Bool {
    for _ in 0..<4 {
      let data = try read("snapshot")
      let previous = data.flatMap(InboxSnapshot.restore)
      var current: InboxSnapshot
      if let previous, previous.scope == update.scope,
         previous.revision > update.revision ||
         (previous.revision == update.revision && (previous.unreadCount != nil || update.unreadCount == nil)) {
        current = previous
      } else {
        // Only the app's authenticated subscribe/sync response can bind a scope.
        if previous?.scope != update.scope {
          guard authenticated else { return false }
          try clearAvatars()
        }
        current = update
      }
      current.carryMessages(from: previous, tag: update.id, sealed: sealed)
      if current != previous {
        guard try replace("snapshot", from: data, to: JSONEncoder().encode(current)) else { continue }
      }

      let center = UNUserNotificationCenter.current()
      let notifications = await center.deliveredNotifications()
      let stale = notifications.compactMap { note -> String? in
        guard let alert = InboxSnapshot.from(note.request.content.userInfo), current.removes(alert) else { return nil }
        return note.request.identifier
      }
      if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
      // A read, logout or subscription replacement can commit while the
      // notification center enumerates delivered alerts in another process.
      return update.id != nil && update.canPresent(in: Self.current())
    }
    throw CocoaError(.fileWriteUnknown)
  }

  // Only the preview key holder can look up a sender's local thumbnail. Cache
  // keys change with both subscription and preview key, including re-enrollment.
  private static func photoID(_ sender: String, scope: String, key: Data) -> String {
    Data(HMAC<SHA256>.authenticationCode(for: Data((scope + sender).utf8),
                                        using: SymmetricKey(data: key))).base64EncodedString()
  }

  static func avatar(_ sender: String, scope: String, key: Data) -> Data? {
    guard let bytes = try? read("avatars"),
          let photos = try? PropertyListDecoder().decode([String: Data].self, from: bytes) else { return nil }
    return photos[photoID(sender, scope: scope, key: key)]
  }

  static func setAvatars(_ json: String) throws {
    guard json != "{}" else { try clearAvatars(); return }
    guard let scope = try read("snapshot").flatMap(InboxSnapshot.restore)?.scope,
          let key = PreviewKey.read() else { return }
    let old = try read("avatars")
    let map = try JSONDecoder().decode([String: String].self, from: Data(json.utf8))
    var photos = [String: Data]()
    for (sender, encoded) in map.prefix(64) {
      guard encoded.utf8.count <= 24576, let data = Data(base64Encoded: encoded),
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let type = CGImageSourceGetType(source) as String?,
            type == "public.jpeg" || type == "public.png",
            CGImageSourceGetCount(source) == 1,
            let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
              kCGImageSourceCreateThumbnailFromImageAlways: true,
              kCGImageSourceCreateThumbnailWithTransform: true,
              kCGImageSourceThumbnailMaxPixelSize: 128,
            ] as CFDictionary) else { continue }
      let output = NSMutableData()
      guard let destination = CGImageDestinationCreateWithData(output, type as CFString, 1, nil) else { continue }
      let options = type == "public.jpeg" ? [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary : nil
      CGImageDestinationAddImage(destination, image, options)
      guard CGImageDestinationFinalize(destination) else { continue }
      photos[photoID(sender, scope: scope, key: key)] = output as Data
    }
    guard PreviewKey.read() == key, try read("snapshot").flatMap(InboxSnapshot.restore)?.scope == scope else { return }
    let bytes = try PropertyListEncoder().encode(photos)
    if old != bytes { _ = try replace("avatars", from: old, to: bytes) }
  }
}

// The app and service extension use the same artwork for SiriKit.
enum CommunicationAvatar {
  // Notification and share icons outlive theme changes. Use the Cayenne
  // swatches in the same order as mobile avatars and Android notifications.
  private static let palette = [0xCBDFF7, 0xFFD3AF, 0xE6D8F7, 0xBDEBDD]

  static func initials(_ name: String) -> String {
    let words = name.split(whereSeparator: \.isWhitespace)
    guard let first = words.first else { return "?" }
    let last = words.count > 1 ? String(words[words.count - 1].prefix(1)) : ""
    return (String(first.prefix(1)) + last).uppercased()
  }

  static func monogram(_ name: String, _ sender: String) -> Data? {
    let rgb = CGColorSpaceCreateDeviceRGB()
    func color(_ hex: Int) -> CGColor {
      CGColor(red: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255,
              blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
    let swatch = Int(UInt8(sender.prefix(2), radix: 16) ?? 0) % palette.count
    guard let ctx = CGContext(data: nil, width: 160, height: 160, bitsPerComponent: 8, bytesPerRow: 0,
                              space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    ctx.setFillColor(color(palette[swatch]))
    ctx.fill(CGRect(x: 0, y: 0, width: 160, height: 160))
    let text = NSAttributedString(string: initials(name), attributes: [
      NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("HelveticaNeue-Medium" as CFString, 62, nil),
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color(0x291F23),
    ])
    let line = CTLineCreateWithAttributedString(text)
    let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
    let scale = min(1, 124 / max(1, bounds.width))
    ctx.translateBy(x: 80, y: 80)
    ctx.scaleBy(x: scale, y: scale)
    ctx.textPosition = CGPoint(x: -bounds.midX, y: -bounds.midY)
    CTLineDraw(line, ctx)
    let bytes = NSMutableData()
    guard let image = ctx.makeImage(),
          let png = CGImageDestinationCreateWithData(bytes, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(png, image, nil)
    return CGImageDestinationFinalize(png) ? bytes as Data : nil
  }
}
