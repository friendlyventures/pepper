import Darwin
import UIKit
import UniformTypeIdentifiers

// This file also builds into PepperShare. Only the composer supplies
// a private draft store. Extensions continue to return inline attachments.
struct AppleDraftImporter {
  let load: (URL, Bool) async throws -> [String: Any]
  let loop: (URL) async throws -> [String: Any]
  let discard: ([String: Any]?) -> Void
}

// UIKit supplies item providers only for a user-initiated paste or drop.
final class ImagePaste: NSObject, UITextPasteDelegate {
  private let importer: AppleDraftImporter
  private weak var editor: UITextView?
  private let original: UIPasteConfiguration?
  private let originalAllowsAttributes: Bool
  private var restoreFormatting: (() -> Void)?
  private let emit: ([[String: Any]], Bool) -> Void
  private let pastedText: (String) -> Void
  private var pending = [NSItemProvider]()
  private var images = [[String: Any]]()
  private var skipped = false
  private var loading: Progress?

  init?(_ view: UIView, importer: AppleDraftImporter, pastedText: @escaping (String) -> Void,
        emit: @escaping ([[String: Any]], Bool) -> Void) {
    self.importer = importer
    // The Fabric multiline input hosts its native editor as a direct subview.
    guard let editor = view as? UITextView ?? view.subviews.compactMap({ $0 as? UITextView }).first,
          editor.pasteDelegate == nil else { return nil }
    self.editor = editor
    original = editor.pasteConfiguration
    originalAllowsAttributes = editor.allowsEditingTextAttributes
    self.pastedText = pastedText
    self.emit = emit
    super.init()
    // UIKit only offers Paste for an image when attachments are editable.
    // The delegate consumes it before it can become attributed input text.
    editor.allowsEditingTextAttributes = true
    if #available(iOS 18.0, *) {
      let formatting = editor.textFormattingConfiguration
      editor.textFormattingConfiguration = nil
      restoreFormatting = { [weak editor] in editor?.textFormattingConfiguration = formatting }
    }
    let text = original?.acceptableTypeIdentifiers ?? [UTType.text.identifier]
    editor.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: text + [UTType.gif.identifier, UTType.movie.identifier, UTType.image.identifier])
    editor.pasteDelegate = self
  }

  func detach() {
    loading?.cancel()
    loading = nil
    images.forEach(importer.discard)
    images.removeAll()
    guard let editor, editor.pasteDelegate === self else { return }
    editor.pasteDelegate = nil
    restoreFormatting?()
    editor.allowsEditingTextAttributes = originalAllowsAttributes
    editor.pasteConfiguration = original
  }

  // Accept UIKit's normal text conversions, but apply only the composer's style.
  func textPasteConfigurationSupporting(_ supporting: UITextPasteConfigurationSupporting,
                                        combineItemAttributedStrings strings: [NSAttributedString],
                                        for range: UITextRange) -> NSAttributedString {
    let text = strings.map(\.string).joined()
    // UIKit has already supplied these items for an explicit paste or drop.
    // Keep the default insertion. JS matches the URL to the resulting draft.
    if editor?.pasteDelegate === self, !text.isEmpty, text.utf16.count <= 4000 {
      pastedText(text)
    }
    return NSAttributedString(string: text, attributes: editor?.typingAttributes)
  }

  func textPasteConfigurationSupporting(_ supporting: UITextPasteConfigurationSupporting,
                                        transform item: UITextPasteItem) {
    let provider = item.itemProvider
    guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ||
            provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) else {
      item.setDefaultResult()
      return
    }
    // Don't insert a text attachment or replace the selected caption.
    item.setNoResult()
    guard pending.count + images.count < 6 else { skipped = true; return }
    pending.append(provider)
    if pending.count == 1 { loadNext() }
  }

  // Decode in paste order, keeping at most one full-sized source in memory.
  private func loadNext() {
    guard let provider = pending.first else {
      emit(images, skipped)
      images.removeAll()
      skipped = false
      return
    }
    loading = AppleMediaProvider.load(provider, importer: importer) { [weak self, importer] image in
      guard let self, self.editor?.pasteDelegate === self else { return importer.discard(image) }
      self.loading = nil
      if let image { self.images.append(image) } else { self.skipped = true }
      self.pending.removeFirst()
      self.loadNext()
    }
  }
}

// Ask explicitly for animation before generic image, which can offer only a
// first-frame PNG. Keep the provider's temporary URL inside its callback.
enum AppleMediaProvider {
  // Keep these values local: the share extension links this file without the
  // host app's OriginalDocuments implementation.
  private static let originalMovieLimit = 4 * 1024 * 1024 * 1024
  private static let copyChunk = 1024 * 1024
  // Pepper stores animated GIFs as MP4s. Other apps receive a normal movie.
  static let loopMarker = "org.friendlyventures.pepper.loop"

  static func type(_ provider: NSItemProvider) -> UTType {
    if provider.hasItemConformingToTypeIdentifier(UTType.gif.identifier) { return .gif }
    if provider.hasItemConformingToTypeIdentifier(UTType.livePhoto.identifier) { return .image }
    if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) { return .movie }
    return .image
  }

  static func load(_ provider: NSItemProvider, fromPicker: Bool = false, importer: AppleDraftImporter? = nil,
                   completion: @escaping @MainActor ([String: Any]?) -> Void) -> Progress {
    // Some providers put an opaque JPEG before the original PNG.
    let preferred = type(provider)
    let type: UTType = preferred == .image && provider.hasItemConformingToTypeIdentifier(UTType.png.identifier)
      ? .png : preferred
    let progress = Progress(totalUnitCount: 1)
    // A data representation materializes the entire provider value before our
    // size check. File representations also work for data-backed providers and
    // let us reject an oversized item before making an app-owned copy.
    let loop = !fromPicker && type == .movie && provider.registeredTypeIdentifiers.contains(loopMarker)
    let request = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
      guard !progress.isCancelled else { return }
      guard let url, url.isFileURL else {
        return DispatchQueue.main.async { if !progress.isCancelled { completion(nil) } }
      }
      let copy = MotionAttachment.temporary(url.pathExtension)
      // Only file-backed composer imports support large movies. The inline
      // share extension and animated loops keep their smaller input bound.
      let limit = importer != nil && type == .movie && !loop
        ? originalMovieLimit : MotionAttachment.inputLimit
      do {
        try copyBounded(url, to: copy, limit: limit, progress: progress)
      } catch {
        return DispatchQueue.main.async { if !progress.isCancelled { completion(nil) } }
      }
      let task = Task { @MainActor in
        defer { try? FileManager.default.removeItem(at: copy) }
        guard !progress.isCancelled else { return }
        var item: [String: Any]?
        if loop {
          // The private clipboard marker is a request, not proof that the
          // MP4 is silent or free from auxiliary tracks.
          item = try? await importer?.loop(copy)
        } else if let importer, type != .gif {
          item = try? await importer.load(copy, type == .movie)
        } else {
          item = try? await (type == .movie ? MotionAttachment.movie(copy) : MotionAttachment.image(copy))
        }
        if !progress.isCancelled { completion(item) }
        else { importer?.discard(item) }
      }
      progress.cancellationHandler = { task.cancel() }
    }
    progress.addChild(request, withPendingUnitCount: 1)
    return progress
  }

  static func copyBounded(_ source: URL, to destination: URL, limit: Int, progress: Progress? = nil) throws {
    guard source.isFileURL, destination.isFileURL, (1...originalMovieLimit).contains(limit) else {
      throw CocoaError(.fileReadUnsupportedScheme)
    }
    let properties = try source.resourceValues(forKeys: [.isSymbolicLinkKey])
    guard properties.isSymbolicLink == false else { throw CocoaError(.fileReadNoPermission) }
    let input = try FileHandle(forReadingFrom: source)
    defer { try? input.close() }
    var attributes = stat()
    guard fstat(input.fileDescriptor, &attributes) == 0,
          attributes.st_mode & S_IFMT == S_IFREG,
          let expected = Int(exactly: attributes.st_size), (1...limit).contains(expected) else {
      throw CocoaError(.fileReadTooLarge)
    }
    if let free = try destination.deletingLastPathComponent()
      .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      .volumeAvailableCapacityForImportantUsage, free < Int64(expected) + 8 * 1024 * 1024 {
      throw CocoaError(.fileWriteOutOfSpace)
    }
    do {
      try Data().write(to: destination, options: [.withoutOverwriting, .completeFileProtection])
      let output = try FileHandle(forWritingTo: destination)
      defer { try? output.close() }
      var copied = 0
      while true {
        if progress?.isCancelled == true { throw CancellationError() }
        // Recheck while streaming in case the provider mutates its file.
        let bytes = try autoreleasepool { try input.read(upToCount: min(copyChunk, limit - copied + 1)) ?? Data() }
        if bytes.isEmpty { break }
        guard bytes.count <= limit - copied else { throw CocoaError(.fileReadTooLarge) }
        try output.write(contentsOf: bytes)
        copied += bytes.count
      }
      guard copied == expected else { throw CocoaError(.fileReadCorruptFile) }
    } catch {
      try? FileManager.default.removeItem(at: destination)
      throw error
    }
  }
}
