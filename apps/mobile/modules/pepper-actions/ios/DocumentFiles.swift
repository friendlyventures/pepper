import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

private let fileLimit = OriginalDocuments.inlineLimit

// Keep the delegate alive until the picker returns, including interactive dismissal.
final class DocumentFiles: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private var pending: Promise?
  private var directory: URL?
  private var originals = false

  func present(from presenter: UIViewController?, export: (String, Data)? = nil,
               completed: URL? = nil, originals: Bool = false, promise: Promise) {
    guard let presenter, presenter.view.window != nil, !presenter.isBeingDismissed, pending == nil else {
      if let completed { try? FileManager.default.removeItem(at: completed.deletingLastPathComponent()) }
      promise.reject("ERR_DOCUMENT", "Return to the chat and try again.")
      return
    }
    pending = promise
    self.originals = originals
    let picker: UIDocumentPickerViewController
    if let completed {
      directory = completed.deletingLastPathComponent()
      picker = UIDocumentPickerViewController(forExporting: [completed], asCopy: true)
    } else if let (name, data) = export {
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      directory = folder
      guard !data.isEmpty, data.count <= fileLimit, !name.isEmpty,
            name != ".", name != "..", name == (name as NSString).lastPathComponent else {
        finish(error: true)
        return
      }
      let url = folder.appendingPathComponent(name)
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        try data.write(to: url)
      } catch {
        finish(error: true)
        return
      }
      picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
    } else {
      picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
    }
    picker.delegate = self
    picker.presentationController?.delegate = self
    presenter.present(picker, animated: true)
  }

  private func finish(error: Bool = false) {
    if let directory { try? FileManager.default.removeItem(at: directory) }
    directory = nil
    if error { pending?.reject("ERR_DOCUMENT", "Could not save the file.") }
    else { pending?.resolve(nil) }
    pending = nil
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish() }
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish() }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard directory == nil, let url = urls.first, let promise = pending else { finish(); return }
    pending = nil
    let allowOriginal = originals
    DispatchQueue.global(qos: .userInitiated).async {
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      var result: [String: Any]?
      var error: NSError?
      NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { source in
        guard let properties = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              properties.isRegularFile == true, let size = properties.fileSize, size > 0,
              let handle = try? FileHandle(forReadingFrom: source) else { return }
        defer { try? handle.close() }
        if allowOriginal && size > fileLimit {
          result = try? OriginalDocuments.stage(handle, name: url.lastPathComponent, size: size)
        } else if size <= fileLimit, let data = try? handle.read(upToCount: fileLimit + 1), data.count == size {
          result = ["name": url.lastPathComponent, "size": size, "jpeg": data.base64EncodedString()]
        }
      }
      guard error == nil, let result else {
        if let id = result?["localFileId"] as? String { try? OriginalDocuments.release(id) }
        promise.reject("ERR_DOCUMENT", allowOriginal ? "Choose a file up to 4 GB." : "Choose a file up to 4 MiB.")
        return
      }
      promise.resolve(result)
    }
  }
}
