import AppKit
import QuickLookUI

// Keep the original name for display only. Quick Look receives a quarantined
// regular file with a known suffix, never a URL or a path supplied by a peer.
struct PreviewDocument {
  let name: String
  let url: URL

  init(name: String, kind: String, size: Int, encoded: String) throws {
    let ext = (name as NSString).pathExtension.lowercased()
    let limit = (kind == "text" ? 1 : 16) * 1024 * 1024
    guard (1...limit).contains(size), encoded.utf8.count == (size + 2) / 3 * 4,
          let data = Data(base64Encoded: encoded), data.count == size else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let suffix: String
    switch kind {
    case "pdf" where ext == "pdf" && data.starts(with: "%PDF-".utf8):
      suffix = "pdf"
    case "epub" where ext == "epub" && data.starts(with: [80, 75, 3, 4]) &&
      data.dropFirst(30).starts(with: "mimetypeapplication/epub+zip".utf8):
      suffix = "epub"
    case "office" where ["docx", "pptx", "xlsx"].contains(ext) && data.starts(with: [80, 75, 3, 4]):
      suffix = ext
    case "office" where ["doc", "ppt", "xls"].contains(ext) && data.starts(with: [208, 207, 17, 224, 161, 177, 26, 225]):
      suffix = ext
    case "text" where ["txt", "md", "markdown"].contains(ext) && !data.contains(0) && String(data: data, encoding: .utf8) != nil:
      suffix = "txt"
    default:
      throw CocoaError(.fileReadUnsupportedScheme)
    }
    let fm = FileManager.default
    let dir = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: fm.temporaryDirectory, create: true)
    self.name = (name as NSString).lastPathComponent
    url = dir.appendingPathComponent("Document." + suffix)
    do {
      let staged = dir.appendingPathComponent("download")
      try data.write(to: staged, options: .withoutOverwriting)
      try AttachmentData.publish(staged, to: url)
    } catch {
      try? fm.removeItem(at: dir)
      throw error
    }
  }

  func discard() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

@MainActor final class DocumentPreview: NSPanel {
  private let preview: QLPreviewView

  init?(file: PreviewDocument, parent: NSWindow) {
    let bounds = parent.screen?.visibleFrame ?? parent.frame
    let width = min(720, bounds.width * 0.9)
    let height = min(820, bounds.height * 0.8)
    guard let view = QLPreviewView(frame: NSRect(x: 0, y: 54, width: width, height: height - 54), style: .normal)
    else { return nil }
    preview = view
    super.init(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
               styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    isReleasedWhenClosed = false
    minSize = NSSize(width: 300, height: 200)
    title = file.name
    preview.shouldCloseWithWindow = false
    preview.autoresizingMask = [.width, .height]
    contentView?.addSubview(view)
    preview.previewItem = file.url as NSURL

    let done = NSButton(title: "Done", target: self, action: #selector(closePreview))
    done.keyEquivalent = "\r"
    let save = NSButton(title: "Save a Copy…", target: self, action: #selector(saveCopy))
    save.keyEquivalent = "s"
    save.keyEquivalentModifierMask = .command
    let controls = NSStackView(views: [save, done])
    controls.translatesAutoresizingMaskIntoConstraints = false
    guard let contentView else { return nil }
    contentView.addSubview(controls)
    NSLayoutConstraint.activate([
      controls.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
      controls.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -14)
    ])
  }

  override func cancelOperation(_ sender: Any?) { closePreview() }
  @objc private func closePreview() { sheetParent?.endSheet(self, returnCode: .cancel) }
  @objc private func saveCopy() { sheetParent?.endSheet(self, returnCode: .OK) }

  static func present(_ file: PreviewDocument, in parent: NSWindow) async throws -> Bool {
    var handedOff = false
    defer {
      // Books imports asynchronously after accepting the URL.
      if handedOff {
        DispatchQueue.global().asyncAfter(deadline: .now() + 300) { file.discard() }
      } else { file.discard() }
    }
    if file.url.pathExtension == "epub" {
      let books = URL(fileURLWithPath: "/System/Applications/Books.app")
      guard Bundle(url: books)?.bundleIdentifier == "com.apple.iBooksX" else { return false }
      let prompt = NSAlert()
      prompt.messageText = "Open “\(file.name)” in Books?"
      prompt.informativeText = "Books will add this EPUB to your library."
      prompt.addButton(withTitle: "Open in Books")
      prompt.addButton(withTitle: "Cancel")
      guard await prompt.beginSheetModal(for: parent) == .alertFirstButtonReturn else { return true }
      _ = try await NSWorkspace.shared.open([file.url], withApplicationAt: books, configuration: .init())
      handedOff = true
      return true
    }
    guard let panel = DocumentPreview(file: file, parent: parent) else { return false }
    let monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) { event in
      guard parent.attachedSheet === panel, panel.attachedSheet == nil else { return event }
      if event.type == .leftMouseDown && event.window === parent ||
        event.type == .keyDown && event.window === panel && event.keyCode == 53 {
        panel.closePreview()
        return nil
      }
      return event
    }
    defer {
      if let monitor { NSEvent.removeMonitor(monitor) }
      panel.preview.close()
    }
    guard await parent.beginSheet(panel) == .OK else { return true }
    let save = NSSavePanel()
    save.nameFieldStringValue = file.name
    guard await save.beginSheetModal(for: parent) == .OK, let url = save.url else { return true }
    try await Task.detached(priority: .userInitiated) {
      let fm = FileManager.default
      let dir = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
      defer { try? fm.removeItem(at: dir) }
      let copy = dir.appendingPathComponent("download")
      try fm.copyItem(at: file.url, to: copy)
      try AttachmentData.publish(copy, to: url)
    }.value
    return true
  }
}
