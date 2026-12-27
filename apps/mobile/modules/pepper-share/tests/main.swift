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
