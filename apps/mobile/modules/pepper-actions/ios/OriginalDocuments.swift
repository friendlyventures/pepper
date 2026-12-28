import Foundation
import os

// The URL from the picker is security scoped and short lived. Retain private,
// non-backed-up copies until the outbox retires the corresponding messages.
public enum OriginalDocuments {
  static let inlineLimit = 4 * 1024 * 1024
  static let limit = 4 * 1024 * 1024 * 1024
  static let chunk = 1024 * 1024

  private static let startup = OSAllocatedUnfairLock(initialState: true)

  private static func validID(_ id: String) -> Bool {
    guard let uuid = UUID(uuidString: id) else { return false }
    return uuid.uuidString.lowercased() == id && uuid.uuid.6 >> 4 == 4 && uuid.uuid.8 >> 6 == 2
  }

  private static func folder(create: Bool) throws -> URL {
    let files = FileManager.default
    var directory = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
                                  create: create).appendingPathComponent("OutgoingFiles", isDirectory: true)
    if !create { return directory }
    try files.createDirectory(at: directory, withIntermediateDirectories: true)
    guard try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
    else { throw CocoaError(.fileReadNoPermission) }
    var settings = URLResourceValues()
    settings.isExcludedFromBackup = true
    try directory.setResourceValues(settings)
    return directory
  }

  private static func source(_ id: String) throws -> URL {
    guard validID(id) else { throw CocoaError(.fileReadInvalidFileName) }
    return try folder(create: true).appendingPathComponent(id)
  }

  // React can reload in the same process. Once any picker has started a copy,
  // its snapshot might still be waiting for a queue commit. Never sweep again.
  static func prune(_ keep: [String]) throws {
    guard keep.allSatisfy(validID) else { return }
    let retained = Set(keep)
    try startup.withLock { eligible in
      guard eligible else { return }
      eligible = false
      let directory = try folder(create: false)
      guard FileManager.default.fileExists(atPath: directory.path),
            try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false else { return }
      let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey]
      for file in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)) {
        let id = file.lastPathComponent
        guard validID(id), !retained.contains(id), let info = try? file.resourceValues(forKeys: keys),
              info.isRegularFile == true, info.isSymbolicLink == false else { continue }
        // Non-recursive even if an entry changes while the directory is enumerated.
        _ = unlink(file.path)
      }
    }
  }

  static func stage(_ input: FileHandle, name: String, size: Int) throws -> [String: Any] {
    guard size > inlineLimit, size <= limit else { throw CocoaError(.fileReadTooLarge) }
    startup.withLock { $0 = false }
    let id = UUID().uuidString.lowercased()
    let url = try source(id)
    try Data().write(to: url, options: .withoutOverwriting)
    do {
      let output = try FileHandle(forWritingTo: url)
      defer { try? output.close() }
      var remaining = size
      while remaining > 0 {
        try Task.checkCancellation()
        try autoreleasepool {
          let length = min(remaining, chunk)
          guard let data = try input.read(upToCount: length), data.count == length else {
            throw CocoaError(.fileReadUnknown)
          }
          try output.write(contentsOf: data)
          remaining -= length
        }
      }
      guard try input.seekToEnd() == UInt64(size) else { throw CocoaError(.fileReadCorruptFile) }
      try output.synchronize()
      return ["name": name, "size": size, "jpeg": "", "localFileId": id]
    } catch {
      try? FileManager.default.removeItem(at: url)
      throw error
    }
  }

  // A share may be read again after a crash between outbox commit and
  // acknowledgement. Reuse its immutable upload without replacing a queued file.
  public static func stageShare(_ id: String, size: Int, copy: (URL) throws -> Void) throws {
    guard size > inlineLimit, size <= limit else { throw CocoaError(.fileReadTooLarge) }
    startup.withLock { $0 = false }
    let target = try source(id)
    if FileManager.default.fileExists(atPath: target.path) {
      let info = try target.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
      guard info.isRegularFile == true, info.isSymbolicLink == false, info.fileSize == size else {
        throw CocoaError(.fileReadCorruptFile)
      }
      return
    }
    let temporary = try source(UUID().uuidString.lowercased())
    defer { try? FileManager.default.removeItem(at: temporary) }
    try copy(temporary)
    try FileManager.default.moveItem(at: temporary, to: target)
  }

  static func read(_ id: String, offset: Double, length: Double) throws -> String {
    guard let start = Int(exactly: offset), let count = Int(exactly: length),
          (0..<limit).contains(start), start % chunk == 0, (1...chunk).contains(count) else {
      throw CocoaError(.fileReadUnknown)
    }
    let input = try FileHandle(forReadingFrom: source(id))
    defer { try? input.close() }
    guard let size = Int(exactly: try input.seekToEnd()), size <= limit, count == min(chunk, size - start) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    try input.seek(toOffset: UInt64(start))
    guard let data = try input.read(upToCount: count), data.count == count else { throw CocoaError(.fileReadUnknown) }
    return data.base64EncodedString()
  }

  static func release(_ id: String) throws {
    let url = try source(id)
    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
  }
}

// A file becomes eligible for the system export sheet only after a complete,
// sequential download. In-flight handles have no access to upload snapshots.
final class DocumentDownloads {
  private struct Download {
    let url: URL
    let size: Int
  }

  private let lock = NSLock()
  private var downloads = [String: Download]()

  func begin(_ name: String, size: Double) throws -> String {
    guard let length = Int(exactly: size), length > OriginalDocuments.inlineLimit,
          length <= OriginalDocuments.limit, !name.isEmpty, name != ".", name != "..",
          !name.contains("\\"), name == (name as NSString).lastPathComponent,
          name.rangeOfCharacter(from: .controlCharacters) == nil else { throw CocoaError(.fileWriteInvalidFileName) }
    let id = UUID().uuidString.lowercased()
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(id, isDirectory: true)
    let url = folder.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    do {
      try Data().write(to: url, options: .withoutOverwriting)
    } catch {
      try? FileManager.default.removeItem(at: folder)
      throw error
    }
    lock.lock()
    defer { lock.unlock() }
    downloads[id] = Download(url: url, size: length)
    return id
  }

  func write(_ id: String, offset: Double, data: String) throws {
    lock.lock()
    defer { lock.unlock() }
    let chunk = OriginalDocuments.chunk
    guard let item = downloads[id], let start = Int(exactly: offset),
          (0..<item.size).contains(start), start % chunk == 0 else { throw CocoaError(.fileWriteUnknown) }
    let length = min(chunk, item.size - start)
    guard data.utf8.count == (length + 2) / 3 * 4,
          let bytes = Data(base64Encoded: data), bytes.count == length else { throw CocoaError(.fileReadCorruptFile) }
    let output = try FileHandle(forWritingTo: item.url)
    defer { try? output.close() }
    guard try output.seekToEnd() == UInt64(start) else { throw CocoaError(.fileWriteUnknown) }
    try output.write(contentsOf: bytes)
  }

  func finish(_ id: String) throws -> URL {
    lock.lock()
    defer { lock.unlock() }
    guard let item = downloads[id],
          try item.url.resourceValues(forKeys: [.fileSizeKey]).fileSize == item.size else {
      throw CocoaError(.fileReadCorruptFile)
    }
    downloads[id] = nil
    return item.url
  }

  func abort(_ id: String) {
    lock.lock()
    defer { lock.unlock() }
    if let item = downloads.removeValue(forKey: id) {
      try? FileManager.default.removeItem(at: item.url.deletingLastPathComponent())
    }
  }

  deinit {
    for item in downloads.values { try? FileManager.default.removeItem(at: item.url.deletingLastPathComponent()) }
  }
}
