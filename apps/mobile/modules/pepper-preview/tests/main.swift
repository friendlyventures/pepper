import CryptoKit
import Foundation
import ImageIO
import UserNotifications

// Node.js AES-256-GCM, key bytes 0...31, nonce bytes 0...11, AAD pepper-preview-v1.
let key = Data(0..<32)
let blob = "AAECAwQFBgcICQoLPCClfquBp2mve7XR3irTT6_05VuUAn1GGiqA4GlJbdchcdrcmf4yaOso7c_19IAOoQUxRr0S2i8TqBDjow"
// Same synthetic input under a different application context.
let otherContext = "AAECAwQFBgcICQoLPCClfquBp2mve7XR3irTT6_05VuUAn1GGiqA4GlJbdchcdrcmf4yaOso7c_1W1syObKm9gTRj3GfnfTrfw"
precondition(Preview.open(otherContext, key: key) == nil)
let message = Preview.open(blob, key: key)
precondition(message?.sender == "Zoë" && message?.body == "Meet me at 6? 🌒")
precondition(Preview.open(blob, key: nil) == nil)
precondition(Preview.open(blob, key: Data(repeating: 0, count: 32)) == nil)
precondition(Preview.open("B" + blob.dropFirst(), key: key) == nil)
precondition(Preview.open(blob + "==", key: key) == nil)

let scope = String(repeating: "1", count: 32)
let groupID = "group:" + String(repeating: "2", count: 64) + ":40646e25-112a-42dc-b862-6d08c259701c"
let group = Preview(sender: "Jo", senderId: "author", groupId: groupID, groupName: "Trip", body: "See you")
precondition(group.title == "Jo in Trip" && group.sender == "Jo")
precondition(group.groupTag(scope: scope) == "0ccec56127d542b9225a1c1bdb2df37308620cec1b8e29c7685a87aed2b8c4fb")
precondition(message?.groupTag(scope: scope) == nil)
let a = String(repeating: "a", count: 32)
let b = String(repeating: "b", count: 32)
func snapshot(_ revision: Int64, _ active: [String], _ id: String? = nil, in subscription: String = scope) -> InboxSnapshot? {
  let update = InboxSnapshot(scope: subscription, revision: revision, active: active, id: id)
  return InboxSnapshot.decode(try! JSONEncoder().encode(update))
}

let read = snapshot(3, [b])!
let privateCard = Preview(sender: "Poll", senderId: nil, groupId: nil, groupName: nil,
                          body: "Private update", botTag: scope + b)
precondition(privateCard.botTarget(snapshot(2, [b], b)!) == scope + b)
precondition(privateCard.botTarget(snapshot(2, [a], a)!) == nil)
precondition(privateCard.botTarget(snapshot(2, [b], b, in: a)!) == nil)
precondition(privateCard.botTarget(read) == nil)
precondition(read.removes(snapshot(1, [a], a)!))
precondition(!read.removes(snapshot(2, [a, b], b)!))
precondition(!read.removes(snapshot(4, [a], a)!))
precondition(!read.removes(snapshot(1, [a], a, in: b)!))
let sameRevision = snapshot(4, [a, b])!
precondition(!sameRevision.removes(snapshot(4, [a, b], a)!))
precondition(!sameRevision.removes(snapshot(4, [a, b], b)!))

// Presentation completes after an asynchronous notification-center lookup.
// A newer sync can retire just one alert, or replace the subscription.
let arriving = snapshot(2, [a, b], a)!
precondition(!arriving.canPresent(in: read))
precondition(!arriving.canPresent(in: nil))
precondition(!arriving.canPresent(in: snapshot(3, [a], in: b)))
precondition(arriving.canPresent(in: snapshot(2, [a, b])))
precondition(arriving.canPresent(in: sameRevision))
precondition(snapshot(2, [a, b], b)!.canPresent(in: read))

precondition(snapshot(-1, []) == nil && snapshot(9_007_199_254_740_992, []) == nil)
precondition(snapshot(1, [a, a]) == nil && snapshot(1, [a], b) == nil)
precondition(snapshot(1, [a.uppercased()]) == nil && snapshot(1, [], in: "bad") == nil)
precondition(snapshot(1, (0...16).map { String(format: "%032x", $0) }) == nil)

// APNs can deliver the prior badge after the phone already synced a read.
let control: [AnyHashable: Any] = [
  "aps": ["badge": 1], "inbox": ["scope": scope, "revision": 2, "active": [a]],
]
let empty = snapshot(3, [])!
precondition(empty.replacementBadge(for: control) == 0)
// A reaction can keep a tag active with zero unread messages. A delayed
// badge must use the actual total from APNs or the local sync bridge.
let reaction = InboxSnapshot.from([
  "aps": ["badge": 0, "alert": "New message"],
  "inbox": ["scope": scope, "revision": 4, "active": [b], "id": b],
])!
precondition(reaction.replacementBadge(for: control) == 0)
let mixed = InboxSnapshot.decode(try! JSONSerialization.data(withJSONObject: [
  "scope": scope, "revision": 4, "active": [a, b], "unreadCount": 1,
]))!
precondition(mixed.replacementBadge(for: control) == 1)
precondition(snapshot(4, [a, b])!.replacementBadge(for: control) == nil)
precondition(snapshot(2, [a])!.replacementBadge(for: control) == nil)
precondition(snapshot(3, [], in: b)!.replacementBadge(for: control) == nil)
let full = snapshot(3, (0..<16).map { String(format: "%032x", $0) })!
precondition(full.replacementBadge(for: control) == nil)
var messageAlert = control
messageAlert["inbox"] = ["scope": scope, "revision": 2, "active": [a], "id": a]
precondition(empty.replacementBadge(for: messageAlert) == nil)
var silent = control
silent["aps"] = ["content-available": 1]
precondition(empty.replacementBadge(for: silent) == nil)

// Only the originating alert under this preview key may authorize a reply.
let content = UNMutableNotificationContent()
content.userInfo = messageAlert
func destination() -> String? { ReplyRoute.resolve(content, current: read, key: key)?.target }
func tap() -> String? {
  let body = content.userInfo["body"] as? [String: String]
  return body?["kind"] == "message" ? body?["groupTag"] : nil
}
precondition(destination() == nil)
precondition(tap() == nil)
let alert = snapshot(2, [a, b], a)!

// The extension can deliver two messages at one revision. The host restores
// only authenticated, unexpired entries still in this subscription's inbox.
func sealed(_ tag: String, reaction: Bool = false, body: String = "two\nlines", photo: Any? = nil) -> SealedMessage {
  var message: [String: Any] = ["scope": scope, "tag": tag, "entry": 7, "createdAt": 100, "id": "note", "body": body]
  message["photo"] = photo
  let payload: [String: Any] = [
    "sender": "Alice", "senderId": String(repeating: "d", count: 64),
    "groupId": groupID, "groupName": "Trip", "body": body.replacingOccurrences(of: "\n", with: " "), "reaction": reaction,
    "message": message,
  ]
  let box = try! AES.GCM.seal(JSONSerialization.data(withJSONObject: payload), using: SymmetricKey(data: key),
                              authenticating: Data("pepper-preview-v1".utf8))
  let encoded = box.combined!.base64EncodedString().replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  return SealedMessage(blob: encoded, expiresAt: 200)
}
let pin = sealed(a, body: "📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000")
let legacy = Preview.open(pin.blob, key: key)
precondition(legacy?.body == "Location" && legacy?.title == "Alice in Trip")
precondition(legacy?.transcript(scope: scope, tag: a, expiresAt: 200) == nil)
var first = alert
first.carryMessages(from: nil, tag: a, sealed: sealed(a), now: 100)
var both = sameRevision
both.carryMessages(from: first, tag: b, sealed: sealed(b), now: 101)
let stored = try! JSONEncoder().encode(both)
precondition(!String(decoding: stored, as: UTF8.self).contains("Alice"))
precondition(InboxSnapshot.decode(stored) == nil) // Never trust local fields over the wire.
let restored = InboxSnapshot.restore(stored)!
let rows = restored.pendingMessages(scope: scope, key: key, now: 102)
precondition(rows.count == 2 && rows[1]["body"] as? String == "two\nlines" && rows[1]["groupId"] as? String == groupID)
precondition(restored.pendingMessages(scope: b, key: key, now: 102).isEmpty)
precondition(restored.pendingMessages(scope: scope, key: Data(repeating: 0, count: 32), now: 102).isEmpty)
var pruned = read
pruned.carryMessages(from: restored, tag: a, sealed: sealed(a), now: 103)
precondition(pruned.pendingMessages(scope: scope, key: key, now: 103).map { $0["tag"] as? String } == [b])
var retry = read
retry.carryMessages(from: pruned, tag: b, sealed: SealedMessage(blob: sealed(b).blob, expiresAt: 400), now: 201)
precondition(retry.pendingMessages(scope: scope, key: key, now: 201).isEmpty)
var invalid = alert
invalid.messages = [a: sealed(b), b: sealed(b, reaction: true)]
precondition(invalid.pendingMessages(scope: scope, key: key, now: 100).isEmpty)

func jpeg(width: Int) -> String {
  let context = CGContext(data: nil, width: width, height: 16, bitsPerComponent: 8, bytesPerRow: 0,
                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let data = NSMutableData()
  let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)!
  CGImageDestinationAddImage(destination, context.makeImage()!, nil)
  precondition(CGImageDestinationFinalize(destination))
  return (data as Data).base64EncodedString()
}
let tiny = jpeg(width: 16)
let photo: [String: Any] = ["width": 3024, "height": 4032, "thumbnail": tiny, "captioned": true]
var photos = alert
photos.carryMessages(from: nil, tag: a, sealed: sealed(a, body: "Trip", photo: photo), now: 100)
let encryptedPhotos = try! JSONEncoder().encode(photos)
precondition(!String(decoding: encryptedPhotos, as: UTF8.self).contains("thumbnail"))
let item = InboxSnapshot.restore(encryptedPhotos)!.pendingMessages(scope: scope, key: key, now: 101).first!
precondition(item["body"] as? String == "Trip" && (item["photo"] as? NSDictionary) == photo as NSDictionary)
func photoRow(_ value: Any) -> [String: Any] {
  Preview.open(sealed(a, body: "Photo", photo: value).blob, key: key)!
    .transcript(scope: scope, tag: a, expiresAt: 200)!
}
let dimensions = ["width": 3024, "height": 4032]
let truncated = Data(Data(base64Encoded: tiny)!.dropLast(5)).base64EncodedString()
for damaged in ["invalid", "SGVsbG8=", jpeg(width: 97), truncated] {
  let row = photoRow(["width": 3024, "height": 4032, "thumbnail": damaged] as [String: Any])
  precondition(row["body"] as? String == "Photo" && row["photo"] as? [String: Int] == dimensions)
}
precondition(photoRow(["width": 0, "height": 2])["photo"] == nil)
precondition(photoRow(["width": 1, "height": 65536])["photo"] == nil)
precondition(photoRow("broken")["photo"] == nil)

ReplyRoute.attach(to: content, peer: groupID, inbox: alert, key: key)
precondition(tap() == group.groupTag(scope: scope))
precondition(ReplyRoute.resolve(content, current: alert, key: key)?.target == group.groupTag(scope: scope))
precondition(destination() == nil) // A newer read cleared this notification.
precondition(ReplyRoute.resolve(content, current: alert, key: nil) == nil)
precondition(ReplyRoute.resolve(content, current: snapshot(2, [a], a, in: b), key: key) == nil)
content.userInfo["inbox"] = ["scope": scope, "revision": 2, "active": [a, b], "id": b]
precondition(destination() == nil)
ReplyRoute.attach(to: content, peer: String(repeating: "d", count: 64), inbox: snapshot(2, [a, b], b)!, key: key)
precondition(destination()?.count == 64)
precondition(tap() == destination())
var route = content.userInfo["reply"] as! [String: String]
route["target"] = group.groupTag(scope: scope)
content.userInfo["reply"] = route
precondition(destination() == nil)

// A failed read or mismatched stored ID must not block a later reply.
let reply = ["id": b, "target": group.groupTag(scope: scope), "text": "On my way"]
let encodedReply = try PropertyListEncoder().encode(reply)
let readable = ReplyRoute.pending(["locked", "broken", a, b]) { id in
  if id == "locked" { throw CocoaError(.fileReadNoPermission) }
  if id == "broken" { return Data() }
  return encodedReply
}
precondition(readable == [reply])
