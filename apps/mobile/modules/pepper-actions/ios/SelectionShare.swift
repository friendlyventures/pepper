import UIKit

// Keep an ordered list of files actually written by this invocation. The
// bridge accepts opaque handles, never caller-supplied URLs to share or erase.
final class SelectionShare {
  private final class Batch {
    let folder: URL
    var files = [(url: URL, size: Int)]()
    init(folder: URL) { self.folder = folder }

    func complete() -> Bool {
      !files.isEmpty && files.allSatisfy { file in
        // URL resource values can still report the first chunk's size.
        let attributes = try? FileManager.default.attributesOfItem(atPath: file.url.path)
        return (attributes?[.size] as? NSNumber)?.intValue == file.size
      }
    }
  }

  private let lock = NSLock()
  private var pending = [String: Batch]()

  func begin() throws -> String {
    let files = FileManager.default
    let root = files.temporaryDirectory.appendingPathComponent("SelectionShares", isDirectory: true)
    try files.createDirectory(at: root, withIntermediateDirectories: true)
    // iOS may have terminated the previous process before the sheet finished.
    let expired = Date().addingTimeInterval(-3600)
    lock.lock()
    let active = Set(pending.keys)
    lock.unlock()
    for url in (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
      if let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
         date < expired, !active.contains(url.lastPathComponent) { try? files.removeItem(at: url) }
    }
    let id = UUID().uuidString
    let folder = root.appendingPathComponent(id, isDirectory: true)
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    lock.lock()
    defer { lock.unlock() }
    pending[id] = Batch(folder: folder)
    return id
  }

  func write(_ id: String, name: String, base64: String, offset: Double, size: Double) throws {
    guard name.range(of: #"\A[a-z]+-[0-9]+\.[a-z0-9]+\z"#, options: .regularExpression) != nil,
          let start = Int(exactly: offset), let declared = Int(exactly: size),
          let bytes = Data(base64Encoded: base64), !bytes.isEmpty else { throw CocoaError(.fileWriteUnknown) }
    let length = declared == 0 ? bytes.count : declared
    if declared == 0 {
      guard start == 0, length <= OriginalDocuments.inlineLimit else { throw CocoaError(.fileWriteUnknown) }
    } else {
      guard start >= 0, start < length, length <= OriginalDocuments.limit, start % OriginalDocuments.chunk == 0,
            bytes.count == min(OriginalDocuments.chunk, length - start) else { throw CocoaError(.fileWriteUnknown) }
    }
    lock.lock()
    defer { lock.unlock() }
    guard let batch = pending[id] else { throw CocoaError(.fileWriteUnknown) }
    let file = batch.folder.appendingPathComponent(name)
    if start == 0 {
      try bytes.write(to: file, options: [.withoutOverwriting, .completeFileProtection])
      batch.files.append((file, length))
    } else {
      guard let last = batch.files.last, last.url == file, last.size == length else { throw CocoaError(.fileWriteUnknown) }
      let handle = try FileHandle(forWritingTo: file)
      defer { try? handle.close() }
      guard try handle.seekToEnd() == UInt64(start) else { throw CocoaError(.fileWriteUnknown) }
      try handle.write(contentsOf: bytes)
    }
  }

  private func take(_ id: String) -> Batch? {
    lock.lock()
    defer { lock.unlock() }
    return pending.removeValue(forKey: id)
  }

  func abort(_ id: String) {
    if let batch = take(id) { try? FileManager.default.removeItem(at: batch.folder) }
  }

  @MainActor
  func present(_ id: String, text: String, from presenter: UIViewController?, done: @escaping (Error?) -> Void) throws {
    guard let presenter, let window = presenter.viewIfLoaded?.window,
          window.windowScene?.activationState == .foregroundActive, !presenter.isBeingDismissed,
          presenter.presentedViewController == nil, let batch = take(id) else { throw CocoaError(.userCancelled) }
    guard batch.complete() else {
      try? FileManager.default.removeItem(at: batch.folder)
      throw CocoaError(.fileReadNoSuchFile)
    }
    var items: [Any] = batch.files.map { $0.url }
    if !text.isEmpty { items.append(text) }
    let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
    sheet.popoverPresentationController?.sourceView = presenter.view
    sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX,
      y: presenter.view.bounds.maxY - presenter.view.safeAreaInsets.bottom - 24, width: 1, height: 1)
    sheet.completionWithItemsHandler = { _, _, _, error in
      try? FileManager.default.removeItem(at: batch.folder)
      done(error)
    }
    presenter.present(sheet, animated: true)
  }
}
