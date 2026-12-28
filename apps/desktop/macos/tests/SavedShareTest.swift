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
        try await checkOriginals(in: root, inbox: inbox, session: first)

        let item = NSExtensionItem()
        item.attachments = [NSItemProvider(object: NSURL(string: "https://example.org/")!)]
        let link = try await ShareDraft(items: [item])
        precondition(link.text == "https://example.org/" && link.files.isEmpty)

        // A browser can offer the same representations for a photo with a
        // source URL and a link with a preview. Preserve the preferred one.
        let url = NSURL(string: "https://example.org/card.jpg")!
        let jpeg = Data([0xff, 0xd8, 0xff, 0xd9])
        func browserItem(imageFirst: Bool, broken: Bool = false) -> NSExtensionItem {
            let provider = NSItemProvider()
            if !imageFirst { provider.registerObject(url, visibility: .all) }
            provider.registerDataRepresentation(forTypeIdentifier: UTType.jpeg.identifier, visibility: .all) { done in
                if broken { done(nil, CocoaError(.fileReadUnknown)) } else { done(jpeg, nil) }
                return nil
            }
            if imageFirst { provider.registerObject(url, visibility: .all) }
            let item = NSExtensionItem()
            item.attachments = [provider]
            return item
        }
        let photo = try await ShareDraft(items: [browserItem(imageFirst: true)])
        precondition(photo.text.isEmpty && photo.files.count == 1)
        let copied = try Data(contentsOf: photo.files[0])
        precondition(copied == jpeg)
        let page = try await ShareDraft(items: [browserItem(imageFirst: false)])
        precondition(page.files.isEmpty && page.text == url.absoluteString)
        let standalone = NSExtensionItem()
        let image = NSItemProvider()
        image.registerDataRepresentation(forTypeIdentifier: UTType.jpeg.identifier, visibility: .all) { done in
            done(jpeg, nil)
            return nil
        }
        standalone.attachments = [image]
        standalone.attributedContentText = NSAttributedString(string: "card.jpg 1,024 × 768 pixels")
        let origin = NSExtensionItem()
        origin.attachments = [NSItemProvider(object: url)]
        origin.attributedContentText = NSAttributedString(string: url.absoluteString!)
        let card = try await ShareDraft(items: [standalone, origin])
        precondition(card.files.count == 1 && card.text.isEmpty)
        standalone.attributedContentText = NSAttributedString(string: "My note")
        let note = try await ShareDraft(items: [standalone, origin])
        precondition(note.files.count == 1 && note.text == "My note")
        do {
            _ = try await ShareDraft(items: [browserItem(imageFirst: true, broken: true)])
            fatalError("A failed photo must not be replaced with its source URL")
        } catch {}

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
        let manifest = pending.files[0].deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("payload")
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: manifest.path)
        do {
            _ = try relaunched.next()
            fatalError("A temporary read error must not produce an item for acknowledgement")
        } catch CocoaError.fileReadNoPermission {}
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifest.path)
        let recovered = try relaunched.next()!
        precondition(recovered.id == pending.id && !recovered.invalid && recovered.text == link.text)
        precondition(pending.files.count == 1 && pending.files[0].lastPathComponent == "recipe.pdf")
        let bytes = try Data(contentsOf: pending.files[0])
        precondition(bytes == data)
        try relaunched.remove(pending.id)
        let after = try inbox.next()
        precondition(after == nil && !FileManager.default.fileExists(atPath: pending.files[0].path))

        let textFile = NSItemProvider()
        textFile.suggestedName = "notes.txt"
        textFile.registerDataRepresentation(forTypeIdentifier: UTType.utf8PlainText.identifier, visibility: .all) { done in
            done(data, nil)
            return nil
        }
        let textItem = NSExtensionItem()
        textItem.attachments = [textFile]
        let notes = try await ShareDraft(items: [textItem])
        precondition(notes.text.isEmpty && notes.files.first?.lastPathComponent == "notes.txt")
        let book = root.appendingPathComponent("book.epub")
        let bookBytes = Data(repeating: 42, count: 4 * 1024 * 1024 + 1)
        try bookBytes.write(to: book)
        let bookItem = NSExtensionItem()
        bookItem.attachments = [NSItemProvider(object: book as NSURL)]
        bookItem.attributedContentText = NSAttributedString(string: "Reading list")
        do {
            _ = try await ShareDraft(items: [bookItem])
            fatalError("A node without large files accepted an oversized document")
        } catch CocoaError.fileReadTooLarge {}
        try inbox.changeAccount("first", largeFiles: true)
        let upgraded = try inbox.session()!
        precondition(upgraded.largeFiles == true && upgraded.id == first.id)
        let reading = try await ShareDraft(items: [bookItem], largeFiles: true)
        try inbox.enqueue(upgraded, text: reading.text, files: reading.files)
        try inbox.changeAccount("first", largeFiles: false)
        let retained = try relaunched.next()!
        let retainedBytes = try Data(contentsOf: retained.files[0])
        precondition(retained.text == "Reading list" && retainedBytes == bookBytes)
        try inbox.remove(retained.id)
        do {
            _ = try await ShareDraft(items: [bookItem, standalone], largeFiles: true)
            fatalError("A mixed file and media share was accepted")
        } catch CocoaError.fileReadUnsupportedScheme {}
        let sparse = try FileHandle(forWritingTo: book)
        try sparse.truncate(atOffset: 4 * 1024 * 1024 * 1024 + 1)
        try sparse.close()
        do {
            _ = try await ShareDraft(items: [bookItem], largeFiles: true)
            fatalError("A document over 4 GiB was accepted")
        } catch CocoaError.fileReadTooLarge {}

        let gif = NSItemProvider()
        gif.suggestedName = "animation"
        gif.registerDataRepresentation(forTypeIdentifier: UTType.gif.identifier, visibility: .all) { done in
            done(data, nil)
            return nil
        }
        item.attributedContentText = NSAttributedString(string: "my caption")
        item.attachments = [gif]
        let captioned = try await ShareDraft(items: [item])
        precondition(captioned.text == "my caption" && captioned.files.count == 1)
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
        let folder = root.appendingPathComponent("SavedShares").appendingPathComponent(first.id.uuidString)
        let queued = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        let corrupt = queued.first { $0.pathExtension == "share" }!
        try Data("bad plist".utf8).write(to: corrupt.appendingPathComponent("payload"))
        let invalid = try inbox.next()!
        precondition(invalid.invalid && invalid.id == following?.id)
        try inbox.remove(invalid.id)
        let empty = try inbox.next()
        precondition(empty == nil)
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

    private static func checkOriginals(in root: URL, inbox: ShareInbox, session: ShareInbox.Session) async throws {
        let bytes = Data([0, 255, 1, 2, 0])
        func exported(_ type: String, _ name: String) -> NSExtensionItem {
            let provider = NSItemProvider()
            provider.suggestedName = name
            provider.registerDataRepresentation(forTypeIdentifier: type, visibility: .all) { done in
                done(bytes, nil)
                return nil
            }
            let item = NSExtensionItem()
            item.attachments = [provider]
            item.attributedContentText = NSAttributedString(string: "For later")
            return item
        }
        func file(_ url: URL) -> NSExtensionItem {
            let item = NSExtensionItem()
            item.attachments = [NSItemProvider(object: url as NSURL)]
            return item
        }
        for (type, name) in [("org.example.unfamiliar", "study.xyzzy"), ("public.data", "raw"),
                             ("public.utf8-plain-text", "README"), ("public.audio", "take.unusual")] {
            let draft = try await ShareDraft(items: [exported(type, name)])
            precondition(draft.document && !draft.canChooseFile && draft.files.count == 1)
            try inbox.enqueue(session, text: draft.text, files: draft.files, asFile: draft.document)
            let item = try inbox.next()!
            let copied = try Data(contentsOf: item.files[0])
            precondition(item.asFile == true && item.text == "For later")
            precondition(item.files[0].lastPathComponent == name && copied == bytes)
            try inbox.remove(item.id)
        }

        let binary = root.appendingPathComponent("payload")
        try bytes.write(to: binary)
        let selection = try await ShareDraft(items: [file(binary)])
        precondition(selection.document && selection.files[0].lastPathComponent == "payload")
        let text = NSExtensionItem()
        text.attachments = [NSItemProvider(object: binary.path as NSString)]
        let message = try await ShareDraft(items: [text])
        precondition(message.files.isEmpty && message.text == binary.path)
        let link = root.appendingPathComponent("symlink")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: binary)
        let empty = root.appendingPathComponent("empty")
        try Data().write(to: empty)
        for item in [file(root), file(link), file(empty), exported("public.data", "../wrong"),
                     exported("public.data", "bad\0name"), exported("public.jpeg", "..")] {
            do {
                _ = try await ShareDraft(items: [item])
                fatalError("Invalid share accepted")
            } catch {}
        }

        // Unknown image encodings are still media unless a user opts in.
        let image = try await ShareDraft(items: [exported("public.image", "scan.unusual")])
        precondition(image.canChooseFile && !image.document && !image.requiresFile)
        for original in [false, true] {
            try inbox.enqueue(session, text: image.text, files: image.files, asFile: original)
            let item = try inbox.next()!
            precondition(item.asFile == original)
            try inbox.remove(item.id)
        }
    }
}
