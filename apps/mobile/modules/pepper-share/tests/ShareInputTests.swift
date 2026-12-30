// swiftc extension/ShareInput.swift ../pepper-preview/ios/ShareInbox.swift tests/ShareInputTests.swift -o /tmp/share-input-tests
import Foundation
import UniformTypeIdentifiers

private let link = "https://example.invalid/image.jpg?token=synthetic"

@main
struct ShareInputTests {
  @MainActor
  static func main() async throws {
    func provider(_ types: UTType...) -> NSItemProvider {
      let source = NSItemProvider()
      for type in types {
        if type == .url {
          source.registerObject(URL(string: link)! as NSURL, visibility: .all)
          continue
        }
        source.registerDataRepresentation(for: type, visibility: .all) { _ in
          preconditionFailure("Unexpected representation read")
        }
      }
      return source
    }
    func item(_ caption: String, _ attachments: [NSItemProvider]) -> NSExtensionItem {
      let item = NSExtensionItem()
      item.attributedContentText = NSAttributedString(string: caption)
      item.attachments = attachments
      return item
    }

    let image = provider(.jpeg, .url, .plainText)
    let page = provider(.url, .jpeg)
    let photo = try await ShareInput.read([item(link, [image])])
    precondition(photo.media == [image] && photo.text.isEmpty && photo.file == nil)
    precondition(photo.mediaAsFile?.identifier == UTType.jpeg.identifier)
    let web = try await ShareInput.read([item(link, [page])])
    precondition(web.media.isEmpty && web.text == link && web.mediaAsFile == nil)

    // Safari supplies the title either on the page or on a separate canonical URL.
    let bare = "https://example.com/page"
    let www = "https://www.example.com/page"
    func urlProvider(_ href: String) -> NSItemProvider {
      NSItemProvider(object: URL(string: href)! as NSURL)
    }
    func pageItem(_ href: String) -> NSExtensionItem {
      let current = NSExtensionItem()
      current.userInfo = ["supportsJavaScript": true]
      current.attachments = [urlProvider(href)]
      return current
    }
    let single = pageItem(www)
    single.attributedContentText = NSAttributedString(string: "A page title")
    let standalone = try await ShareInput.read([single])
    precondition(standalone.text == www)
    let titled = item("A page title", [urlProvider(bare)])
    for current in [www, bare] {
      let shared = try await ShareInput.read([titled, pageItem(current)])
      precondition(shared.text == current, "Expected just the page URL, got \(shared.text)")
    }
    for title in [bare, www, "example.com"] {
      let shared = try await ShareInput.read([item(title, [urlProvider(bare)]), pageItem(www)])
      precondition(shared.text == www)
    }

    // Keep different links, including two URLs chosen independently, and notes.
    for current in [www + "?id=1", www + "#heading", www + "/other", "https://other.invalid/page"] {
      let pair = try await ShareInput.read([titled, pageItem(current)])
      precondition(pair.text == "A page title\n\(bare)\n\(current)")
    }
    for note in ["Read this\nfirst", "Compare https://other.invalid/"] {
      let shared = try await ShareInput.read([item(note, [urlProvider(bare)]), pageItem(www)])
      precondition(shared.text == "\(note)\n\(www)")
    }
    let independent = try await ShareInput.read([
      item("Compare", [urlProvider(bare)]), item("", [urlProvider(www)])
    ])
    precondition(independent.text == "Compare\n\(bare)\n\(www)")

    // A share host can return a string from a legacy URL handler, or offer
    // a working plain-text representation alongside an unreadable URL.
    let map = "https://maps.google.com/?q=Golden+Gate+Park&entry=tts"
    func legacy(_ type: UTType, _ text: String) -> NSItemProvider {
      NSItemProvider(item: text as NSString, typeIdentifier: type.identifier)
    }
    func unavailableURL() -> NSItemProvider {
      let source = NSItemProvider()
      source.registerDataRepresentation(for: .url, visibility: .all) { done in
        done(nil, CocoaError(.fileReadUnknown))
        return nil
      }
      return source
    }
    let fallback = unavailableURL()
    fallback.registerObject(map as NSString, visibility: .all)
    for share in [
      item("", [legacy(.url, map)]), item("", [legacy(.plainText, map)]),
      item("", [fallback]), item(map, [unavailableURL()]),
    ] {
      let draft = try await ShareInput.read([share])
      precondition(draft.text == map && draft.media.isEmpty && draft.file == nil)
    }
    // Neither a title nor another item can stand in for the missing destination.
    for items in [
      [item("Golden Gate Park", [unavailableURL()])],
      [item("", [legacy(.url, "file:///private/example")])],
      [item(map, [unavailableURL(), provider(.url)])],
      [item("", [unavailableURL()]), item(map, [provider(.url)])],
    ] {
      do {
        _ = try await ShareInput.read(items)
        preconditionFailure("Prepared a partial or unsafe link share")
      } catch {}
    }

    let clip = provider(.data, .jpeg, .mpeg4Movie, .fileURL)
    let video = try await ShareInput.read([item("Clip", [clip])])
    precondition(video.file == nil && video.mediaAsFile?.identifier == UTType.mpeg4Movie.identifier)
    let brokenPhoto = NSItemProvider()
    brokenPhoto.suggestedName = "Unrecognized.jpg"
    let invalidJPEG = Data([0, 0xff, 1])
    brokenPhoto.registerDataRepresentation(for: .jpeg, visibility: .all) { done in
      done(invalidJPEG, nil)
      return nil
    }
    let failedPhoto = try await ShareInput.read([item("A caption", [brokenPhoto]), item("", [provider(.url)])])
    precondition(failedPhoto.file == nil && failedPhoto.text == "A caption")
    let attachment = try await ShareInput.DraftFile.prepare(failedPhoto.mediaAsFile!)
    let attachedBytes = try Data(contentsOf: attachment.document.url)
    precondition(attachment.document.name == "Unrecognized.jpg" && attachedBytes == invalidJPEG)
    let path = "/private/example"
    let literal = try await ShareInput.read([item("", [NSItemProvider(object: path as NSString)])])
    precondition(literal.file == nil && literal.text == path)

    let safari = try await ShareInput.read([item("Photo.jpg 900×1,300 pixels", [provider(.jpeg)]), item("", [provider(.url)])])
    precondition(safari.media.count == 1 && safari.text.isEmpty)
    let caption = "https://example.invalid/details"
    let note = try await ShareInput.read([item(caption, [provider(.jpeg)]), item("", [provider(.url)])])
    precondition(note.media.count == 1 && note.text == caption)

    let plain = NSItemProvider(object: " Caption " as NSString)
    let movie = provider(.fileURL, .mpeg4Movie)
    let album = try await ShareInput.read([item("Caption", [image, plain, provider(.url)]), item("Caption", [movie])])
    precondition(album.media == [image, movie] && album.text == "Caption\nCaption")

    for type in [UTType.pdf, .zip, .mp3, .epub, .data, .svg, .plainText] {
      let entry = try await ShareInput.read([item("", [provider(type, .fileURL)])])
      precondition(entry.media.isEmpty && entry.file?.identifier == type.identifier)
    }
    for (identifier, name) in [
      (UTType.audio.identifier, "Memo.mp3"), (UTType.mp3.identifier, "Memo.mp3"),
      (UTType.data.identifier, "archive"), (UTType.plainText.identifier, "README"),
      ("org.example.sample-format", "model.sample"), (UTType.archive.identifier, "project.archive"),
      ("dyn.age8u", "Untitled"), ("dyn.age80g7pxsv104", "A.custom"),
    ] {
      let source = NSItemProvider()
      let bytes = Data([0x49, 0x44, 0x33, 0, 0xff])
      source.suggestedName = name
      source.registerDataRepresentation(forTypeIdentifier: identifier, visibility: .all) { done in
        done(bytes, nil)
        return nil
      }
      let input = try await ShareInput.read([item("File caption", [source])])
      let draft = try await ShareInput.DraftFile.prepare(input.file!)
      let copy = try Data(contentsOf: draft.document.url)
      precondition(input.text == "File caption" && draft.document.name == name && copy == bytes)
    }
    let photos = [provider(.gif, .fileURL), provider(.livePhoto, .jpeg)]
    let media = try await ShareInput.read([item("", photos)])
    precondition(media.media == photos && media.file == nil && media.mediaAsFile == nil)
    for type in [UTType.folder, .directory, .aliasFile, .symbolicLink] {
      do {
        _ = try await ShareInput.read([item("", [provider(type, .data, .fileURL)])])
        preconditionFailure("Unsafe share accepted")
      } catch CocoaError.fileReadUnsupportedScheme {}
    }
    for (name, payload) in [("Empty", Data()), ("../bad", Data([1]))] {
      let source = NSItemProvider()
      source.suggestedName = name
      source.registerDataRepresentation(for: .data, visibility: .all) { done in
        done(payload, nil)
        return nil
      }
      let input = try await ShareInput.read([item("", [source])])
      do {
        _ = try await ShareInput.DraftFile.prepare(input.file!)
        preconditionFailure("Invalid file accepted")
      } catch ShareInput.InputError.emptyFile where payload.isEmpty {
      } catch CocoaError.fileReadCorruptFile where !payload.isEmpty {}
    }
    for types in [[provider(.pdf), image], [provider(.zip), provider(.mp3)], Array(repeating: image, count: 7)] {
      do {
        _ = try await ShareInput.read([item("", types)])
        preconditionFailure("Unsupported share accepted")
      } catch let error as ShareInput.InputError {
        precondition(error == (types.count > 6 ? .tooManyMedia : .mixedFiles))
      }
    }

    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: root) }
    let original = root.appendingPathComponent("Notes.txt")
    let bytes = Data("Keep this document as a file.".utf8)
    try bytes.write(to: original)
    let source = NSItemProvider()
    source.suggestedName = "Notes.txt"
    source.registerFileRepresentation(for: .utf8PlainText, visibility: .all) { done in
      done(original, false, nil)
      return nil
    }
    let document = try await ShareInput.read([item("Please read", [source])])
    precondition(document.text == "Please read" && document.file?.identifier == UTType.utf8PlainText.identifier)
    let inbox = try ShareInbox(group: root)
    let saved = ShareTarget(id: "user", name: "Saved Messages", group: false, photo: nil, saved: true)
    _ = try inbox.sync(account: "local", targets: [saved], scope: nil)
    let directory = try inbox.read()!
    var draft: ShareInput.DraftFile? = try await ShareInput.DraftFile.prepare(document.file!)
    let copy = draft!.document
    try FileManager.default.removeItem(at: original)
    let copiedBytes = try Data(contentsOf: copy.url)
    precondition(copy.name == "Notes.txt" && copiedBytes == bytes)
    try inbox.enqueue(session: directory.session, peer: saved.id, text: document.text, media: [], file: copy)
    draft = nil
    precondition(!FileManager.default.fileExists(atPath: copy.url.path))
    let pending = try inbox.pending()!
    precondition(pending["peer"] as? String == saved.id && pending["text"] as? String == "Please read")
    let file = pending["file"] as? [String: Any]
    precondition(file?["name"] as? String == copy.name && file?["jpeg"] as? String == bytes.base64EncodedString())
  }
}
