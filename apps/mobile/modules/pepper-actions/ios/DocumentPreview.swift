import QuickLook
import UIKit

// Prepare only the selected attachment off the UI thread. Nothing here accepts a
// remote URL or an existing path. Quick Look and share extensions need a real file.
final class PreviewFile: NSObject, Sendable {
  let url: URL
  let text: String?

  private static let root: URL = {
    let files = FileManager.default
    let root = files.temporaryDirectory.appendingPathComponent("DocumentPreviews", isDirectory: true)
    // Once per process, discard any previews left by a force quit.
    if files.fileExists(atPath: root.path) { try? files.removeItem(at: root) }
    return root
  }()

  init?(name: String, base64: String) {
    let ext = (name as NSString).pathExtension.lowercased()
    let plain = ["txt", "md", "markdown"].contains(ext)
    let limit = (plain ? 1 : 16) * 1024 * 1024
    guard name.utf8.count <= 180, name == (name as NSString).lastPathComponent,
          !name.contains("\\"), !name.contains(":"), name.rangeOfCharacter(from: .controlCharacters) == nil,
          base64.utf8.count <= (limit + 2) / 3 * 4, let bytes = Data(base64Encoded: base64),
          !bytes.isEmpty, bytes.count <= limit else { return nil }

    if plain {
      guard !bytes.contains(0), let decoded = String(data: bytes, encoding: .utf8) else { return nil }
      text = decoded
    } else {
      text = nil
      switch ext {
      case "pdf":
        guard bytes.starts(with: "%PDF-".utf8), let provider = CGDataProvider(data: bytes as CFData),
              let pdf = CGPDFDocument(provider), pdf.numberOfPages > 0 else { return nil }
      case "epub", "docx", "xlsx", "pptx":
        guard bytes.starts(with: [0x50, 0x4b, 3, 4]) else { return nil }
      case "doc", "xls", "ppt":
        guard bytes.starts(with: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) else { return nil }
      default: return nil
      }
    }
    let directory = Self.root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    url = directory.appendingPathComponent(name, isDirectory: false)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      try bytes.write(to: url, options: [.withoutOverwriting, .completeFileProtection])
    } catch {
      try? FileManager.default.removeItem(at: directory)
      return nil
    }
  }

  deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

extension PreviewFile: QLPreviewControllerDataSource {
  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    url as NSURL
  }
}

// QLPreviewController holds both its delegate and its data source weakly.
final class DocumentPreview: NSObject {
  private var file: PreviewFile?
  private weak var shown: UIViewController?

  @MainActor
  func present(_ file: PreviewFile, from presenter: UIViewController?) -> Bool {
    guard shown == nil, let presenter, presenter.presentedViewController == nil,
          presenter.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive,
          !presenter.isBeingDismissed else { return false }

    let controller: UIViewController
    if let text = file.text {
      // Never interpret Markdown, pasted HTML or links as active content.
      let reader = UIViewController()
      let view = UITextView()
      view.isEditable = false
      view.font = .preferredFont(forTextStyle: .body)
      view.adjustsFontForContentSizeCategory = true
      view.textContainerInset = UIEdgeInsets(top: 16, left: 15, bottom: 16, right: 15)
      view.showsVerticalScrollIndicator = false
      view.text = text
      reader.view = view
      reader.title = file.url.lastPathComponent
      reader.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in
        self?.shown?.dismiss(animated: true) { self?.finish() }
      })
      reader.navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .action, primaryAction: UIAction { [weak reader, weak file] _ in
        guard let reader, let file else { return }
        let sheet = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
        sheet.popoverPresentationController?.barButtonItem = reader.navigationItem.rightBarButtonItem
        reader.present(sheet, animated: true)
      })
      controller = UINavigationController(rootViewController: reader)
    } else if file.url.pathExtension.lowercased() == "epub" {
      let sheet = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = presenter.view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX,
        y: presenter.view.bounds.maxY - presenter.view.safeAreaInsets.bottom - 24, width: 1, height: 1)
      sheet.completionWithItemsHandler = { [weak self, weak sheet] _, _, _, _ in
        if self?.shown === sheet { self?.finish() }
      }
      controller = sheet
    } else {
      guard QLPreviewController.canPreview(file.url as NSURL) else { return false }
      let preview = QLPreviewController()
      preview.delegate = self
      preview.dataSource = file
      controller = preview
    }
    self.file = file
    shown = controller
    controller.presentationController?.delegate = self
    presenter.present(controller, animated: true)
    return true
  }

  @MainActor
  func cancel() {
    shown?.dismiss(animated: false)
    finish()
  }

  private func finish() {
    shown = nil
    file = nil
  }

}

extension DocumentPreview: UIAdaptivePresentationControllerDelegate {
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    if presentationController.presentedViewController === shown { finish() }
  }
}

extension DocumentPreview: QLPreviewControllerDelegate {
  func previewControllerDidDismiss(_ controller: QLPreviewController) {
    if controller === shown { finish() }
  }

  func previewController(_ controller: QLPreviewController, shouldOpen url: URL, for item: QLPreviewItem) -> Bool {
    false
  }
}
