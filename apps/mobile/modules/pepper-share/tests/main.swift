import Foundation

let group = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: group) }
let host = try ShareInbox(group: group)
let sheet = try ShareInbox(group: group)
let direct = ShareTarget(id: "direct", name: "Echo", group: false, photo: nil)
let chat = ShareTarget(id: "group:one", name: "Family", group: true, photo: nil)
let saved = ShareTarget(id: "user", name: "Saved Messages", group: false, photo: nil, saved: true)
_ = try host.sync(account: "node-user", targets: [saved, direct, chat], scope: nil)
let first = try sheet.read()!
precondition(first.targets.first?.saved == true)
precondition(first.suggested(saved.handle(first.account))?.saved == true)
precondition(first.suggested(saved.handle("other-node-user")) == nil)
precondition(first.suggested(chat.handle(first.account))?.id == chat.id)
precondition(first.suggested(chat.handle("another-account")) == nil)
precondition(first.suggested(nil) == nil)

func send(_ peer: ShareTarget) throws {
  try sheet.enqueue(session: first.session, peer: peer.id, text: "A share", media: [["jpeg": "test"]])
}
try send(saved)
let item = try host.pending()!
precondition(item["peer"] as? String == saved.id && item["accountId"] as? String == first.account)
precondition(item["confirmed"] as? Bool == true && item["text"] as? String == "A share")
precondition((item["media"] as? [[String: String]])?.first?["jpeg"] == "test")
let id = item["id"] as! String
let retry = try host.pending()
precondition(retry?["id"] as? String == id)
try host.finish(id)
let drained = try host.pending()
precondition(drained == nil)

// The share sheet can remain onscreen while a chat is removed or the user
// signs out and signs back in to the same account.
_ = try host.sync(account: first.account, targets: [chat], scope: nil)
precondition((try? send(saved)) == nil)
precondition((try? send(direct)) == nil)
try send(chat)
try host.clear()
_ = try host.sync(account: first.account, targets: [chat], scope: nil)
precondition((try? send(chat)) == nil)
let signedIn = try host.pending()
precondition(signedIn == nil)

// A bad head must never borrow the next item's ID or masquerade as an empty inbox.
let folder = group.appendingPathComponent("ShareInbox")
let session = try host.read()!.session
try sheet.enqueue(session: session, peer: chat.id, text: "Keep me", media: [])
let good = try host.pending()!
let goodID = good["id"] as! String
let file = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
  .first { $0.pathExtension == "share" }!
let bytes = try Data(contentsOf: file)
let bad = folder.appendingPathComponent("000-\(UUID().uuidString).share")
let wrongType = try PropertyListSerialization.data(fromPropertyList: ["wrong shape"], format: .binary, options: 0)
for data in [wrongType, Data("not a plist".utf8), bytes] {
  try data.write(to: bad)
  let damaged = try host.pending()!
  let discard = damaged["id"] as! String
  precondition(damaged["error"] != nil && discard != goodID)
  try host.finish(discard)
  let next = try host.pending()
  precondition(next?["id"] as? String == goodID)
}
try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
do {
  _ = try host.pending()
  fatalError("Locked data should be retried, not discarded")
} catch CocoaError.fileReadNoPermission {}
try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
let unlocked = try host.pending()
precondition(unlocked?["id"] as? String == goodID)

// Simulate the extension finishing a write across logout and a new sign-in.
try host.clear()
_ = try host.sync(account: first.account, targets: [chat], scope: nil)
try bytes.write(to: file)
let stale = try host.pending()!
precondition(stale["error"] != nil && stale["confirmed"] == nil)
try host.finish(stale["id"] as! String)
let final = try host.pending()
precondition(final == nil)

// The provider's URL is temporary. Check both sides of the inline limit,
// and ensure replay after an interrupted handoff keeps the same upload ID.
_ = try host.sync(account: first.account, targets: [saved], scope: nil)
let shareSession = try host.read()!.session
let source = group.appendingPathComponent("picked")
func shareFile(_ count: Int) throws {
  try Data(repeating: 42, count: count).write(to: source)
  let document = ShareDocument(url: source, name: "Book.epub", size: count)
  try sheet.enqueue(session: shareSession, peer: saved.id, text: "Read later", media: [], file: document)
  try FileManager.default.removeItem(at: source)
}
let limit = 4 * 1024 * 1024
try shareFile(limit)
let inline = try host.pending()!
let attachment = inline["file"] as! [String: Any]
precondition(inline["peer"] as? String == saved.id && inline["text"] as? String == "Read later")
precondition(attachment["kind"] as? String == "file" && attachment["name"] as? String == "Book.epub")
precondition(attachment["localFileId"] == nil && attachment["url"] == nil)
precondition(Data(base64Encoded: attachment["jpeg"] as! String) == Data(repeating: 42, count: limit))
try host.finish(inline["id"] as! String)

try shareFile(limit + 1)
do {
  _ = try host.pending { _, _ in throw CocoaError(.fileWriteOutOfSpace) }
  fatalError("Transient staging failures must leave the document pending")
} catch CocoaError.fileWriteOutOfSpace {}
let upload = group.appendingPathComponent("upload")
var tokens = [String]()
func stage(_ token: String, _ document: ShareDocument) throws {
  tokens.append(token)
  if tokens.count == 1 { try document.copy(to: upload) }
}
let original = try host.pending(stage: stage)!
let large = original["file"] as! [String: Any]
let redelivery = try host.pending(stage: stage)!
let originalID = original["id"] as! String
precondition(redelivery["id"] as? String == originalID)
precondition(tokens == [originalID.lowercased(), originalID.lowercased()])
precondition(large["localFileId"] as? String == tokens[0] && large["jpeg"] as? String == "")
try host.finish(originalID)
precondition((try? Data(contentsOf: upload)) == Data(repeating: 42, count: limit + 1))

// A damaged document must not become a text-only message or block the next share.
try shareFile(7)
let package = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
  .first { $0.pathExtension == "share" }!
try FileManager.default.removeItem(at: package.appendingPathComponent("original"))
let damaged = try host.pending()!
precondition(damaged["error"] != nil && damaged["confirmed"] == nil)
try host.finish(damaged["id"] as! String)
precondition(!FileManager.default.fileExists(atPath: package.path))

try Data([1]).write(to: source)
let one = ShareDocument(url: source, name: "Plan.txt", size: 1)
precondition((try? sheet.enqueue(session: shareSession, peer: saved.id, text: "", media: [["jpeg": "test"]], file: one)) == nil)
let alias = group.appendingPathComponent("alias")
try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: source)
let link = ShareDocument(url: alias, name: "Plan.txt", size: 1)
precondition((try? sheet.enqueue(session: shareSession, peer: saved.id, text: "", media: [], file: link)) == nil)
let interrupted = folder.appendingPathComponent(UUID().uuidString + ".preparing", isDirectory: true)
try FileManager.default.createDirectory(at: interrupted, withIntermediateDirectories: false)
try one.copy(to: interrupted.appendingPathComponent("original"))
let unpublished = try host.pending()
precondition(unpublished == nil)
try sheet.enqueue(session: shareSession, peer: saved.id, text: "", media: [], file: one)
try host.clear()
let empty = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
precondition(empty.isEmpty)
