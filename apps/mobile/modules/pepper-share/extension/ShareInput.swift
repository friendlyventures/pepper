import Foundation
import UniformTypeIdentifiers

struct ShareInput {
  let text: String
  let media: [NSItemProvider]
  let file: FileSource?

  enum InputError: Error {
    case mixedFiles, tooManyMedia, fileTooLarge, emptyFile
  }

  private static func load<T: NSItemProviderReading>(_ type: T.Type, from provider: NSItemProvider) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadObject(ofClass: type) { value, error in
        if let value = value as? T { continuation.resume(returning: value) }
        else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnsupportedScheme)) }
      }
    }
  }

  struct FileSource {
    let provider: NSItemProvider
    let identifier: String
  }

  // Only an explicit second choice can attach an unprocessed image or clip.
  // Never send a poster, URL or partial album instead of the selected media.
  var mediaAsFile: FileSource? {
    guard media.count == 1, let provider = media.first else { return nil }
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    guard !types.contains(where: { $0.conforms(to: .livePhoto) }) else { return nil }
    for family in [UTType.gif, .movie, .image] {
      if let type = types.first(where: { $0.conforms(to: family) }) {
        return FileSource(provider: provider, identifier: type.identifier)
      }
    }
    return nil
  }

  private enum Kind: Equatable {
    case media, url, text, file(String)
  }

  private static func isPlainText(_ type: UTType) -> Bool {
    type == .text || type.conforms(to: .plainText)
  }

  // loadObject can fail on the first advertised type even when the host
  // offers another usable encoding. Request that exact representation.
  private static func string(_ type: UTType, from provider: NSItemProvider) async -> String? {
    let bytes: Data? = await withCheckedContinuation { continuation in
      _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
        continuation.resume(returning: data)
      }
    }
    guard let bytes, !bytes.isEmpty else { return nil }
    // Legacy providers can vend an NSString under public.url or public.plain-text.
    // Foundation exposes its keyed archive as data and may coerce it to a relative URL.
    if bytes.starts(with: "bplist00".utf8) {
      guard bytes.count <= 32 * 1024 else { return nil }
      return try? NSKeyedUnarchiver.unarchivedObject(ofClass: NSString.self, from: bytes) as String?
    }
    if type == .utf16PlainText || type == .utf16ExternalPlainText {
      return String(data: bytes, encoding: .utf16)
    }
    return String(data: bytes, encoding: .utf8)
  }

  private static func readString(_ kind: Kind, from provider: NSItemProvider, caption: String?) async throws -> String {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    if kind == .url {
      if let url = try? await load(NSURL.self, from: provider) as URL, let scheme = url.scheme?.lowercased() {
        guard !url.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
        if !["https", "http"].contains(scheme) || url.host?.isEmpty == false { return url.absoluteString }
      }
    } else if let text = try? await load(NSString.self, from: provider) as String,
              !text.contains("\0"), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return text
    }
    let links = kind == .url ? types.filter { $0.conforms(to: .url) } : []
    for type in links + types.filter(isPlainText) {
      try Task.checkCancellation()
      guard let text = await string(type, from: provider), !text.contains("\0"),
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
      if kind == .text { return text }
      if isLink(text) { return text }
    }
    // A host may supply the link as the item's attributed content as well.
    // Never substitute a title or another item's URL for a failed provider.
    if kind == .url, let caption, isLink(caption) { return caption }
    throw CocoaError(.fileReadCorruptFile)
  }

  // A provider offers alternative representations of one item in fidelity
  // order. A link can have a preview image, or a photo a source URL.
  private static func representation(_ provider: NSItemProvider) throws -> Kind {
    let identifiers = provider.registeredTypeIdentifiers
    let types = identifiers.compactMap { UTType($0) }
    guard !types.contains(where: {
      $0.conforms(to: .directory) || $0.conforms(to: .symbolicLink) || $0.conforms(to: .aliasFile)
    }) else { throw CocoaError(.fileReadUnsupportedScheme) }
    let fileURL = types.contains { $0.conforms(to: .fileURL) }
    let namedFile = fileURL || (provider.suggestedName?.isEmpty == false && !types.contains(.url)) ||
      !provider.registeredTypeIdentifiers(fileOptions: .openInPlace).isEmpty
    let plain = types.contains(where: isPlainText)
    for type in types {
      if type.conforms(to: .svg) { return .file(type.identifier) }
      if type.conforms(to: .livePhoto) { return .media }
      if type.conforms(to: .image) || type.conforms(to: .movie) { return .media }
      if type.conforms(to: .url) {
        if !fileURL { return .url }
        continue
      }
      // A browser or selection can offer HTML, rich text, plain text and
      // a link. Only treat a text representation as a file for file shares.
      if type.conforms(to: .text) && !namedFile && plain { continue }
      if type != .data, type.conforms(to: .data), namedFile || type.preferredFilenameExtension != nil {
        return .file(type.identifier)
      }
    }
    if plain && !namedFile { return .text }
    if let data = types.first(where: { $0.conforms(to: .data) && !$0.conforms(to: .url) }) {
      return .file(data.identifier)
    }
    if fileURL { return .file(UTType.fileURL.identifier) }
    // A host can vend a custom or dynamic type with no declared conformance.
    // Ask for exactly that representation, never interpret its contents as a path.
    if let identifier = identifiers.first(where: {
      $0.utf8.count <= 255 && $0.range(of: #"^[\p{L}\p{N}][\p{L}\p{N}.-]*\z"#, options: .regularExpression) != nil
    }) { return .file(identifier) }
    throw CocoaError(.fileReadUnsupportedScheme)
  }

  @MainActor
  static func read(_ items: [NSExtensionItem]) async throws -> Self {
    let groups = try items.map { item in
      try (item.attachments ?? []).map { provider in
        (provider, try representation(provider))
      }
    }
    let providers = groups.flatMap { $0 }
    let media = providers.compactMap { provider, type in
      type == .media ? provider : nil
    }
    let files = providers.compactMap { provider, type -> FileSource? in
      guard case .file(let format) = type else { return nil }
      return FileSource(provider: provider, identifier: format)
    }
    if files.count > 1 || (!files.isEmpty && !media.isEmpty) { throw InputError.mixedFiles }
    let hasAttachment = !media.isEmpty || !files.isEmpty
    guard media.count <= 6 else { throw InputError.tooManyMedia }

    // Safari's standalone image has a generated filename and dimensions,
    // plus a separate item for its source URL. The units are localized.
    let browserImage = groups.count == 2 && groups[0].count == 1 && groups[1].count == 1
      && groups[0][0].1 == .media && groups[1][0].1 == .url
    var parts: [String] = []
    var urls: [String] = []
    for (index, item) in items.enumerated() {
      var seen = Set<String>()
      func appendText(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, seen.insert(trimmed).inserted { parts.append(value) }
      }
      if let caption = item.attributedContentText?.string,
         !(browserImage && index == 0 && caption.range(
            of: #"\s\d[\d\p{Zs}.,]*×[\d\p{Zs}.,]*\d"#, options: .regularExpression) != nil) {
        appendText(caption)
      }
      for (provider, type) in groups[index] {
        try Task.checkCancellation()
        if type == .text || (type == .url && !hasAttachment) {
          let caption = providers.count == 1 && items.count == 1 ? item.attributedContentText?.string : nil
          let text = try await readString(type, from: provider, caption: caption)
          try Task.checkCancellation()
          if type == .url { urls.append(text) }
          appendText(text)
        }
      }
    }

    // Sources can repeat a private URL as a caption. Keep independent
    // captions, including intentional links to a different destination.
    if hasAttachment {
      parts.removeAll { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("file:") }
      for (source, _) in providers where source.registeredTypeIdentifiers.contains(UTType.url.identifier) {
        guard parts.contains(where: { webURL($0) != nil }) else { break }
        let origin = try? await load(NSURL.self, from: source) as URL
        parts.removeAll { value in
          guard let url = webURL(value) else { return false }
          return origin?.scheme == nil || url == origin
        }
      }
    }
    let text = safariPage(items, urls: urls) ?? parts.joined(separator: "\n")
    return Self(text: text, media: media, file: files.first)
  }

  // Safari can supply a titled canonical URL followed by the actual page
  // URL. Its optional page hint distinguishes this from two chosen links.
  // Unknown payloads keep all text. Never rewrite the address we send.
  private static func safariPage(_ items: [NSExtensionItem], urls: [String]) -> String? {
    guard (1...2).contains(items.count), urls.count == items.count,
          items.allSatisfy({ item in
            item.attributedTitle == nil && item.attachments?.count == 1 &&
              item.attachments?.first?.registeredTypeIdentifiers == [UTType.url.identifier]
          }),
          items.last?.userInfo?["supportsJavaScript"] as? Bool == true,
          let title = items[0].attributedContentText?.string,
          let address = urls.last, let page = URLComponents(string: address),
          let current = page.host, !current.isEmpty,
          page.scheme == "https" || page.scheme == "http", page.user == nil, page.password == nil
    else { return nil }
    if items.count == 2 {
      guard items[0].userInfo?["supportsJavaScript"] == nil, items[1].attributedContentText == nil,
            var canonical = URLComponents(string: urls[0]), let host = canonical.host, !host.isEmpty
      else { return nil }
      if host == "www." + current || current == "www." + host { canonical.host = current }
      guard canonical == page else { return nil }
    }
    // Preserve separate commentary rather than confusing it with a page title.
    let label = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if urls.contains(label) || label == current || "www." + label == current { return address }
    guard let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue),
          !label.contains(where: { $0.isNewline }),
          links.firstMatch(in: label, range: NSRange(label.startIndex..., in: label)) == nil
    else { return title + "\n" + address }
    return address
  }

  private static func isLink(_ caption: String) -> Bool {
    let value = caption.trimmingCharacters(in: .whitespacesAndNewlines)
    return !value.contains(where: { $0.isWhitespace }) && webURL(value)?.host?.isEmpty == false
  }

  private static func webURL(_ caption: String) -> URL? {
    guard let url = URL(string: caption.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
    return url
  }

  // Only copy a provider's temporary file inside its callback. The app-group
  // inbox gets its own durable copy after the user confirms the destination.
  final class DraftFile: Sendable {
    let document: ShareDocument

    private init(_ source: URL, suggestedName: String?) throws {
      guard source.isFileURL, source.host?.isEmpty != false else { throw CocoaError(.fileReadNoPermission) }
      let info = try source.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
      guard info.isRegularFile == true, info.isSymbolicLink == false,
            let size = info.fileSize else { throw CocoaError(.fileReadCorruptFile) }
      guard size > 0 else { throw InputError.emptyFile }
      guard size <= 4 * 1024 * 1024 * 1024 else { throw InputError.fileTooLarge }
      let name = suggestedName.flatMap { $0.isEmpty ? nil : $0 } ?? source.lastPathComponent
      let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      document = ShareDocument(url: url, name: name, size: size)
      do {
        try ShareDocument(url: source, name: name, size: size).copy(to: url)
      } catch {
        try? FileManager.default.removeItem(at: url)
        throw error
      }
    }

    static func prepare(_ file: FileSource) async throws -> DraftFile {
      let name = file.provider.suggestedName
      if file.identifier == UTType.fileURL.identifier {
        let source = try await load(NSURL.self, from: file.provider) as URL
        guard source.isFileURL, source.host?.isEmpty != false, source.startAccessingSecurityScopedResource() else {
          throw CocoaError(.fileReadNoPermission)
        }
        defer { source.stopAccessingSecurityScopedResource() }
        return try DraftFile(source, suggestedName: source.lastPathComponent)
      }
      return try await withCheckedThrowingContinuation { continuation in
        _ = file.provider.loadFileRepresentation(forTypeIdentifier: file.identifier) { url, error in
          do {
            if let error { throw error }
            guard let url else { throw CocoaError(.fileReadCorruptFile) }
            continuation.resume(returning: try DraftFile(url, suggestedName: name))
          } catch { continuation.resume(throwing: error) }
        }
      }
    }

    deinit { try? FileManager.default.removeItem(at: document.url) }
  }
}
