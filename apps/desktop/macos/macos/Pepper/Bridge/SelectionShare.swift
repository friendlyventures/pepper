import AppKit

// Only opaque tickets cross the bridge. A message can supply a filename,
// never a source URL to share or a path to replace on this Mac.
@objc(PepperSelectionShare)
@MainActor final class PepperSelectionShare: NSObject, @preconcurrency NSSharingServicePickerDelegate {
  @objc nonisolated static func requiresMainQueueSetup() -> Bool { true }
  @objc nonisolated var methodQueue: DispatchQueue { .main }

  private let io = DispatchQueue(label: "Pepper.SelectionShare", qos: .userInitiated)
  private var folder: URL?
  private var files: [URL] = []
  private var pending: (id: String, file: URL, size: Int)?
  private var writing = false
  private var picker: NSSharingServicePicker?
  private var completion: RCTPromiseResolveBlock?
  private static let lifetime: TimeInterval = 3600
  private let root = FileManager.default.temporaryDirectory.appendingPathComponent("PepperShares", isDirectory: true)

  private static func privateDirectory(_ url: URL) -> Bool {
    var info = stat()
    return lstat(url.path, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR &&
      info.st_uid == geteuid() && info.st_mode & 0o077 == 0
  }

  override init() {
    super.init()
    // The app may have quit before a previous handoff expired. Limit the
    // scan to our own directory and keep the original expiry after launch.
    guard Self.privateDirectory(root) else { return }
    let now = Date(), lifetime = Self.lifetime
    io.async { [root, io] in
      let fm = FileManager.default
      let entries = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.creationDateKey])
      for url in entries ?? [] {
        guard UUID(uuidString: url.lastPathComponent) != nil,
              let created = try? url.resourceValues(forKeys: [.creationDateKey]).creationDate, created < now else { continue }
        let remaining = max(0, lifetime - now.timeIntervalSince(created))
        io.asyncAfter(deadline: .now() + remaining) { try? fm.removeItem(at: url) }
      }
    }
  }

  @objc func begin(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard folder == nil else { return reject("busy", "A share is already in progress.", nil) }
    let name = UUID().uuidString
    let url = root.appendingPathComponent(name, isDirectory: true)
    do {
      guard mkdir(root.path, 0o700) == 0 || Self.privateDirectory(root) else {
        throw CocoaError(.fileWriteNoPermission)
      }
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false,
                                               attributes: [.posixPermissions: 0o700])
      folder = url
      resolve(name)
    } catch {
      reject("share", "Couldn’t prepare temporary files.", error)
    }
  }

  @objc func append(_ token: String, name: String, base64: String, offset: Int, size: Int,
                    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let folder, folder.lastPathComponent == token, picker == nil, !writing else {
      return reject("expired", "Select the messages again.", nil)
    }
    writing = true
    Task {
      defer { writing = false }
      do {
        if offset == -1 && size == -1 && pending == nil {
          let file = try await Task.detached(priority: .userInitiated) {
            let file = try Self.destination(name, in: folder)
            let padding = base64.hasSuffix("==") ? 2 : base64.hasSuffix("=") ? 1 : 0
            try AttachmentData.save(base64, size: base64.utf8.count / 4 * 3 - padding, to: file)
            return file
          }.value
          files.append(file)
        } else {
          // Reuse the download writer's 64-bit offset checks, chunk bound and
          // quarantine. Only a complete, closed file becomes a picker item.
          let store = LargeFileStore.shared
          if offset == 0 && pending == nil {
            let file = try Self.destination(name, in: folder)
            pending = (try await store.begin(to: file, size: size), file, size)
          }
          guard let part = pending, part.size == size, part.file.lastPathComponent == name else {
            throw CocoaError(.fileWriteUnknown)
          }
          try await store.write(part.id, offset: offset, data: base64)
          if size - offset <= LargeFileStore.chunk {
            try await store.finish(part.id)
            pending = nil
            files.append(part.file)
          }
        }
        resolve(nil)
      } catch {
        reject("share", "Couldn’t prepare the attachment.", error)
      }
    }
  }

  nonisolated private static func destination(_ name: String, in folder: URL) throws -> URL {
    guard name.wholeMatch(of: #/(photo|video|voice|file)-[0-9]+\.[a-z0-9]+/#) != nil else {
      throw CocoaError(.fileWriteInvalidFileName)
    }
    let file = folder.appendingPathComponent(name)
    guard !FileManager.default.fileExists(atPath: file.path) else { throw CocoaError(.fileWriteFileExists) }
    return file
  }

  @objc func present(_ token: String, text: String,
                     resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard folder?.lastPathComponent == token, !writing, pending == nil, picker == nil, !files.isEmpty || !text.isEmpty,
          let window = (NSApp.delegate as? AppDelegate)?.chats, window.isKeyWindow,
          let view = window.contentView else { return reject("inactive", "Return to your chat to share.", nil) }
    var items: [Any] = files
    if !text.isEmpty { items.insert(text, at: 0) }
    let panel = NSSharingServicePicker(items: items)
    picker = panel
    completion = resolve
    panel.delegate = self
    var anchor = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
    if !view.bounds.contains(anchor) {
      anchor = NSPoint(x: view.bounds.midX, y: view.isFlipped ? view.bounds.maxY - 28 : 28)
    }
    panel.show(relativeTo: NSRect(origin: anchor, size: .zero), of: view, preferredEdge: .maxY)
  }

  func sharingServicePicker(_ picker: NSSharingServicePicker, didChoose service: NSSharingService?) {
    guard picker === self.picker else { return }
    let resolve = completion
    self.picker = nil
    completion = nil
    // AppKit announces the choice *before* the service reads the URLs.
    clear(after: service == nil ? 0 : Self.lifetime)
    resolve?(nil)
  }

  @objc func discard(_ token: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    if folder?.lastPathComponent == token, !writing, picker == nil { clear(after: 0) }
    resolve(nil)
  }

  private func clear(after delay: TimeInterval) {
    guard let folder else { return }
    self.folder = nil
    if let part = pending {
      pending = nil
      Task { await LargeFileStore.shared.abort(part.id) }
    }
    files.removeAll()
    io.asyncAfter(deadline: .now() + delay) { try? FileManager.default.removeItem(at: folder) }
  }
}
