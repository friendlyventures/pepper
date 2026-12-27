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
  private var pending = [NSItemProvider]()
  private var images = [[String: Any]]()
  private var skipped = false
  private var loading: Progress?

  init?(_ view: UIView, importer: AppleDraftImporter, emit: @escaping ([[String: Any]], Bool) -> Void) {
    self.importer = importer
    // The Fabric multiline input hosts its native editor as a direct subview.
    guard let editor = view as? UITextView ?? view.subviews.compactMap({ $0 as? UITextView }).first,
          editor.pasteDelegate == nil else { return nil }
    self.editor = editor
    original = editor.pasteConfiguration
    originalAllowsAttributes = editor.allowsEditingTextAttributes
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
    NSAttributedString(string: strings.map(\.string).joined(), attributes: editor?.typingAttributes)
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
    let request: Progress
    if !fromPicker && type != .movie {
      request = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
        let task = Task { @MainActor in
          guard !progress.isCancelled else { return }
          guard let data else { return completion(nil) }
          let image = try? await pastedImage(data, importer: type == .gif ? nil : importer)
          if !progress.isCancelled { completion(image) }
          else { importer?.discard(image) }
        }
        progress.cancellationHandler = { task.cancel() }
      }
    } else {
      let loop = !fromPicker && type == .movie && provider.registeredTypeIdentifiers.contains(loopMarker)
      request = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        guard !progress.isCancelled else { return }
        guard let url, url.isFileURL else {
          return DispatchQueue.main.async { if !progress.isCancelled { completion(nil) } }
        }
        let copy = MotionAttachment.temporary(url.pathExtension)
        do {
          try FileManager.default.copyItem(at: url, to: copy)
        } catch {
          try? FileManager.default.removeItem(at: copy)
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
    }
    progress.addChild(request, withPendingUnitCount: 1)
    return progress
  }

  private static func pastedImage(_ data: Data, importer: AppleDraftImporter?) async throws -> [String: Any]? {
    guard data.count <= MotionAttachment.inputLimit else { return nil }
    guard let importer else { return try await MotionAttachment.image(data) }
    let url = MotionAttachment.temporary("image")
    defer { try? FileManager.default.removeItem(at: url) }
    try data.write(to: url, options: .completeFileProtection)
    return try await importer.load(url, false)
  }
}
