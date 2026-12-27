// xcrun swiftc macos/Share/*.swift tests/SavedShareTest.swift -o /tmp/share-test && /tmp/share-test
import AppKit
import UniformTypeIdentifiers

@main
struct SavedShareTest {
    static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let inbox = try ShareInbox(container: root)
        try inbox.changeAccount("first")
        let first = try inbox.session()!

        let item = NSExtensionItem()
        item.attachments = [NSItemProvider(object: NSURL(string: "https://example.org/")!)]
        let link = try await ShareDraft(items: [item])
        precondition(link.text == "https://example.org/" && link.files.isEmpty)

        let source = root.appendingPathComponent("recipe.pdf")
        let data = Data("document".utf8)
        try data.write(to: source)
        item.attachments = [NSItemProvider(object: source as NSURL)]
        let document = try await ShareDraft(items: [item])
        try inbox.enqueue(first, text: link.text, files: document.files)
        try FileManager.default.removeItem(at: source)

        let relaunched = try ShareInbox(container: root)
        try relaunched.changeAccount("first")
        let pending = try relaunched.next()!
        precondition(pending.account == "first" && pending.text == link.text)
        precondition(pending.files.count == 1 && pending.files[0].lastPathComponent == "recipe.pdf")
        let bytes = try Data(contentsOf: pending.files[0])
        precondition(bytes == data)
        try relaunched.remove(pending.id)
        let after = try inbox.next()
        precondition(after == nil && !FileManager.default.fileExists(atPath: pending.files[0].path))

        let gif = NSItemProvider()
        gif.suggestedName = "animation"
        gif.registerDataRepresentation(forTypeIdentifier: UTType.gif.identifier, visibility: .all) { done in
            done(data, nil)
            return nil
        }
        item.attachments = [gif, gif, NSItemProvider(object: "my caption" as NSString)]
        let images = try await ShareDraft(items: [item])
        precondition(images.text == "my caption" && images.files.map(\.lastPathComponent) == ["animation.gif", "animation.gif"])
        try inbox.enqueue(first, text: images.text, files: images.files)
        let saved = try inbox.next()!
        precondition(saved.files.count == 2 && saved.files[0] != saved.files[1])
        try FileManager.default.removeItem(at: saved.files[0])
        let damaged = try inbox.next()!
        precondition(damaged.invalid && damaged.text == nil && damaged.files.isEmpty)
        try inbox.enqueue(first, text: "Private note", files: [])
        try inbox.remove(damaged.id)
        let following = try inbox.next()
        precondition(following?.text == "Private note")
        try inbox.changeAccount("second")
        let switched = try inbox.next()
        precondition(switched == nil)
        try inbox.changeAccount(nil)
        try inbox.changeAccount("first")
        do {
            try inbox.enqueue(first, text: "Stale sheet", files: [])
            fatalError("A sheet left open during sign-out was accepted")
        } catch CocoaError.fileWriteUnknown {}
    }
}
