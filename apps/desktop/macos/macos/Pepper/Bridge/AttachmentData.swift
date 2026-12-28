import Foundation
import CoreServices

enum AttachmentData {
  static let maxSize = 4 * 1024 * 1024

  static func isLocalFile(_ url: URL) -> Bool {
    url.isFileURL && url.path.hasPrefix("/") && !url.path.hasPrefix("//") && !url.path.contains("\0") &&
      (url.host?.isEmpty != false || url.host == "localhost") &&
      url.user == nil && url.password == nil && url.port == nil && url.query == nil && url.fragment == nil &&
      !url.pathComponents.contains("..") && !url.hasDirectoryPath
  }

  // Only read a regular file explicitly chosen, dropped or pasted. Bound
  // the read itself in case the file grows after the metadata check.
  static func withSource<T>(_ url: URL, _ work: (FileHandle, stat) throws -> T) throws -> T {
    guard isLocalFile(url) else {
      throw CocoaError(.fileReadUnsupportedScheme)
    }
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else { throw CocoaError(.fileReadUnknown) }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? file.close() }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else {
      throw CocoaError(.fileReadUnsupportedScheme)
    }
    return try work(file, info)
  }

  static func pick(_ url: URL) throws -> Data {
    try withSource(url) { try inline($0, size: Int($1.st_size)) }
  }

  static func inline(_ file: FileHandle, size: Int) throws -> Data {
    guard (1...maxSize).contains(size) else { throw CocoaError(.fileReadTooLarge) }
    guard let data = try file.read(upToCount: maxSize + 1), data.count == size else {
      throw CocoaError(.fileReadUnknown)
    }
    return data
  }

  static func save(_ encoded: String, size: Int, to url: URL) throws {
    guard (1...maxSize).contains(size), encoded.utf8.count == (size + 2) / 3 * 4,
          let bytes = Data(base64Encoded: encoded), bytes.count == size else {
      throw CocoaError(.fileReadCorruptFile)
    }
    // Apply macOS download protection before making the attachment visible.
    let files = FileManager.default
    let dir = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                            appropriateFor: url, create: true)
    defer { try? files.removeItem(at: dir) }
    let temp = dir.appendingPathComponent("attachment")
    try bytes.write(to: temp, options: .withoutOverwriting)
    try publish(temp, to: url)
  }

  static func publish(_ temp: URL, to url: URL) throws {
    let files = FileManager.default
    let quarantine = [kLSQuarantineTypeKey as String: kLSQuarantineTypeInstantMessageAttachment]
    try (temp as NSURL).setResourceValue(quarantine, forKey: .quarantinePropertiesKey)
    if files.fileExists(atPath: url.path) {
      _ = try files.replaceItemAt(url, withItemAt: temp, options: .usingNewMetadataOnly)
    } else {
      try files.moveItem(at: temp, to: url)
    }
  }
}

// Only the native picker, paste and drag receivers supply source URLs. Pending messages
// retain an opaque handle to an immutable copy across application restarts.
actor LargeFileStore {
  static let shared = LargeFileStore()
  static let limit = 4 * 1024 * 1024 * 1024
  static let chunk = 1024 * 1024
  private let files = FileManager.default
  private let testFolder: URL?
  private var canPrune = true
  private var downloads: [String: Download] = [:]

  init(testFolder: URL? = nil) { self.testFolder = testFolder }

  private func withFolder<T>(_ work: (Int32) throws -> T) throws -> T {
    let folder: URL
    if let testFolder {
      folder = testFolder
    } else {
      guard let bundle = Bundle.main.bundleIdentifier else { throw CocoaError(.fileNoSuchFile) }
      folder = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                             appropriateFor: nil, create: true).appendingPathComponent(bundle)
    }
    let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
    let parent = open(folder.path, flags)
    guard parent >= 0 else { throw CocoaError(.fileReadNoPermission) }
    defer { close(parent) }
    let name = "OutgoingFiles"
    guard mkdirat(parent, name, 0o700) == 0 || errno == EEXIST else { throw CocoaError(.fileWriteUnknown) }
    let dir = openat(parent, name, flags)
    guard dir >= 0 else { throw CocoaError(.fileReadNoPermission) }
    defer { close(dir) }
    guard fchmod(dir, 0o700) == 0 else { throw CocoaError(.fileWriteNoPermission) }
    return try work(dir)
  }

  private func validate(_ id: String) throws {
    guard let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id,
          uuid.uuid.6 >> 4 == 4, uuid.uuid.8 >> 6 == 2 else { throw CocoaError(.fileReadInvalidFileName) }
  }

  func stage(_ url: URL, large: Bool) throws -> [String: Any] {
    canPrune = false
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    return try AttachmentData.withSource(url) { input, info in
      let size = Int(info.st_size)
      guard large && size > AttachmentData.maxSize else {
        let bytes = try AttachmentData.inline(input, size: size)
        return ["name": url.lastPathComponent, "size": size, "jpeg": bytes.base64EncodedString()]
      }
      guard size <= Self.limit else { throw CocoaError(.fileReadTooLarge) }
      let id = UUID().uuidString.lowercased()
      return try withFolder { dir in
        let fd = openat(dir, id, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
          var remaining = size
          while remaining > 0 {
            try Task.checkCancellation()
            let count = min(remaining, Self.chunk)
            try autoreleasepool {
              guard let bytes = try input.read(upToCount: count), bytes.count == count else {
                throw CocoaError(.fileReadUnknown)
              }
              try output.write(contentsOf: bytes)
            }
            remaining -= count
          }
          var end = stat()
          guard fstat(input.fileDescriptor, &end) == 0, end.st_size == info.st_size,
                end.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec,
                end.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec else { throw CocoaError(.fileReadUnknown) }
          try output.synchronize()
          try output.close()
          return ["name": url.lastPathComponent, "size": size, "jpeg": "", "localFileId": id]
        } catch {
          unlinkat(dir, id, 0)
          throw error
        }
      }
    }
  }

  func read(_ id: String, offset: Int, length: Int) throws -> String {
    try validate(id)
    guard (0..<Self.limit).contains(offset), offset % Self.chunk == 0, (1...Self.chunk).contains(length)
    else { throw CocoaError(.fileReadCorruptFile) }
    return try withFolder { dir in
      let fd = openat(dir, id, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
      guard fd >= 0 else { throw CocoaError(.fileReadNoSuchFile) }
      let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
      defer { try? file.close() }
      var info = stat()
      guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
            info.st_size <= Self.limit, length == min(Self.chunk, Int(info.st_size) - offset)
      else { throw CocoaError(.fileReadCorruptFile) }
      try file.seek(toOffset: UInt64(offset))
      guard let data = try file.read(upToCount: length), data.count == length else {
        throw CocoaError(.fileReadUnknown)
      }
      return data.base64EncodedString()
    }
  }

  func release(_ id: String) throws {
    try validate(id)
    try withFolder { dir in
      guard unlinkat(dir, id, 0) == 0 || errno == ENOENT else { throw CocoaError(.fileWriteUnknown) }
    }
  }

  // Only before this process stages its first upload. The caller supplies
  // every retained queue UUID, including failed sends, or skips this entirely.
  func prune(_ keep: [String]) throws {
    guard canPrune else { return }
    try keep.forEach(validate)
    let retained = Set(keep)
    canPrune = false
    try withFolder { dir in
      let fd = dup(dir)
      guard fd >= 0 else { throw CocoaError(.fileReadUnknown) }
      guard let listing = fdopendir(fd) else { close(fd); throw CocoaError(.fileReadUnknown) }
      defer { closedir(listing) }
      while let item = readdir(listing) {
        let name = withUnsafeBytes(of: item.pointee.d_name) { String(decoding: $0.prefix(Int(item.pointee.d_namlen)), as: UTF8.self) }
        guard !retained.contains(name), (try? validate(name)) != nil else { continue }
        var info = stat()
        guard fstatat(dir, name, &info, AT_SYMLINK_NOFOLLOW) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == geteuid(), info.st_nlink == 1 else { continue }
        guard unlinkat(dir, name, 0) == 0 || errno == ENOENT else { throw CocoaError(.fileWriteUnknown) }
      }
    }
  }

  // Only publish to the URL chosen by the user. The temporary file is on
  // the same volume so an interruption cannot truncate the destination.
  private final class Download {
    let url: URL
    let size: Int
    let temp: URL
    let file: FileHandle

    init(url: URL, size: Int) throws {
      self.url = url
      self.size = size
      let dir = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                            appropriateFor: url, create: true)
      temp = dir.appendingPathComponent("attachment")
      let fd = open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
      guard fd >= 0 else {
        try? FileManager.default.removeItem(at: dir)
        throw CocoaError(.fileWriteUnknown)
      }
      file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    deinit {
      try? file.close()
      try? FileManager.default.removeItem(at: temp.deletingLastPathComponent())
    }
  }

  func begin(to url: URL, size: Int) throws -> String {
    guard url.isFileURL, size > AttachmentData.maxSize, size <= Self.limit else {
      throw CocoaError(.fileWriteUnknown)
    }
    let id = UUID().uuidString.lowercased()
    downloads[id] = try Download(url: url, size: size)
    return id
  }

  func write(_ id: String, offset: Int, data: String) throws {
    guard let sink = downloads[id] else { throw CocoaError(.fileWriteUnknown) }
    try Self.writeChunk(data, to: sink.file, offset: offset, size: sink.size)
  }

  static func writeChunk(_ data: String, to file: FileHandle, offset: Int, size: Int, movie: Bool = false) throws {
    guard (0..<size).contains(offset), offset % chunk == 0,
          try file.offset() == UInt64(offset) else { throw CocoaError(.fileWriteUnknown) }
    let count = min(chunk, size - offset)
    guard data.utf8.count == (count + 2) / 3 * 4,
          let bytes = Data(base64Encoded: data), bytes.count == count,
          !movie || offset != 0 || bytes.dropFirst(4).prefix(4).elementsEqual("ftyp".utf8) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    try file.write(contentsOf: bytes)
  }

  func finish(_ id: String) throws {
    guard let sink = downloads.removeValue(forKey: id),
          try sink.file.offset() == UInt64(sink.size) else { throw CocoaError(.fileReadCorruptFile) }
    try sink.file.synchronize()
    try sink.file.close()
    try AttachmentData.publish(sink.temp, to: sink.url)
  }

  func abort(_ id: String) { downloads[id] = nil }
}
