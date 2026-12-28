import AppKit
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

// Each selection gets a private snapshot. No user-supplied path is accepted
// by the bridge, and changing the Finder file never changes a pending send.
actor MacDraftMedia {
  static let shared = MacDraftMedia()

  // A quit can bypass the JS unmount callbacks. A crash can bypass both.
  // Only collect our own stale process directories, never another open app.
  private static let prefix = (Bundle.main.bundleIdentifier ?? "PepperDraftTests") + ".media-draft-"
  private static let root = FileManager.default.temporaryDirectory.appendingPathComponent(
    prefix + String(getpid()) + "-" + UUID().uuidString, isDirectory: true)

  static func cleanAbandonedDrafts() {
    let files = FileManager.default
    guard let entries = try? files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: nil)
    else { return }
    for url in entries where url.lastPathComponent.hasPrefix(prefix) {
      let parts = url.lastPathComponent.dropFirst(prefix.count).split(separator: "-", maxSplits: 1)
      guard parts.count == 2, let pid = pid_t(parts[0]), pid > 0, UUID(uuidString: String(parts[1])) != nil,
            kill(pid, 0) == -1, errno == ESRCH else { continue }
      try? files.removeItem(at: url)
    }
  }

  static func close() { try? FileManager.default.removeItem(at: root) }

  static func privateFolder() throws -> URL {
    let files = FileManager.default
    try files.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    return folder
  }

  private final class Snapshot {
    let folder: URL
    let url: URL
    let originalName: String?
    let movie: Bool
    var claimed = false

    init(movie: Bool, originalName: String?) throws {
      self.movie = movie
      self.originalName = originalName
      folder = try MacDraftMedia.privateFolder()
      url = folder.appendingPathComponent(movie ? "source.mov" : "source.image")
    }

    deinit { try? FileManager.default.removeItem(at: folder) }

    func copy(_ input: URL) throws -> Int {
      try AttachmentData.withSource(input) { file, info in
        let size = Int(info.st_size)
        guard (1...LargeFileStore.limit).contains(size),
              movie || size <= MotionAttachment.inputLimit else { throw CocoaError(.fileReadTooLarge) }
        try checkSpace(size)
        guard FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600])
        else { throw CocoaError(.fileWriteUnknown) }
        let output = try FileHandle(forWritingTo: url)
        defer { try? output.close() }
        var remaining = size
        while remaining > 0 {
          try Task.checkCancellation()
          let length = min(remaining, LargeFileStore.chunk)
          try autoreleasepool {
            guard let bytes = try file.read(upToCount: length), bytes.count == length else {
              throw CocoaError(.fileReadUnknown)
            }
            try output.write(contentsOf: bytes)
          }
          remaining -= length
        }
        var after = stat()
        guard fstat(file.fileDescriptor, &after) == 0, after.st_size == info.st_size,
              after.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec,
              after.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec else { throw CocoaError(.fileReadUnknown) }
        return size
      }
    }

    func checkSpace(_ bytes: Int) throws {
      let free = try folder.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
      if let free, free < bytes + 32 * 1024 * 1024 { throw CocoaError(.fileWriteOutOfSpace) }
    }
  }

  private var sources: [String: Snapshot] = [:]
  private let spool: LargeFileStore

  init(spool: LargeFileStore = .shared) { self.spool = spool }

  func stage(_ file: URL, movie: Bool, original: Bool) async throws -> [String: Any]? {
    let source = try Snapshot(movie: movie, originalName: original ? file.lastPathComponent : nil)
    let count = try source.copy(file)
    return try await stage(source, count: count)
  }

  func stage(_ bytes: Data, movie: Bool) async throws -> [String: Any]? {
    let source = try Snapshot(movie: movie, originalName: nil)
    try source.checkSpace(bytes.count)
    try bytes.write(to: source.url, options: .withoutOverwriting)
    return try await stage(source, count: bytes.count)
  }

  private func stage(_ source: Snapshot, count: Int) async throws -> [String: Any]? {
    let id = UUID().uuidString.lowercased()
    var info: [String: Any] = ["id": id]
    var preview: [String: Any]
    if source.movie {
      let geometry = try await DraftVideo.inspect(source.url)
      let asset = DraftVideo.asset(source.url)
      let poster = AVAssetImageGenerator(asset: asset)
      poster.appliesPreferredTrackTransform = true
      poster.maximumSize = CGSize(width: 640, height: 640)
      let frame = try await poster.image(at: .zero).image
      let jpeg = NSMutableData()
      guard let target = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil)
      else { throw CocoaError(.fileWriteUnknown) }
      CGImageDestinationAddImage(target, frame, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
      guard CGImageDestinationFinalize(target) else { throw CocoaError(.fileWriteUnknown) }
      preview = ["kind": "video", "width": geometry.width, "height": geometry.height, "jpeg": jpeg.base64EncodedString()]
      info["kind"] = "video"
      info["width"] = geometry.width
      info["height"] = geometry.height
      info["durationMs"] = geometry.durationMs
      info["hdr"] = geometry.hdr
      if let video = try await asset.loadTracks(withMediaType: .video).first,
         let rate = try? await video.load(.estimatedDataRate), rate.isFinite, rate > 0 {
        info["sourceVideoBitrate"] = Int(min(rate, Float(Int32.max)))
      }
    } else {
      if let decoded = CGImageSourceCreateWithURL(source.url as CFURL, nil),
         CGImageSourceGetType(decoded) as String? == UTType.gif.identifier {
        return try await MotionAttachment.image(source.url)
      }
      let geometry = try DraftPhoto.inspect(source.url)
      let photo = try DraftPhoto.export(source.url, maxLongEdge: 640, jpegQuality: 0.82, maxBytes: 2 * 1024 * 1024)
      preview = ["width": photo.width, "height": photo.height, "jpeg": photo.data.base64EncodedString()]
      info["kind"] = "photo"
      info["width"] = geometry.width
      info["height"] = geometry.height
      info["hasAlpha"] = geometry.alpha
      info["hdr"] = geometry.hdr
    }
    if source.originalName != nil { info["originalSize"] = count }
    preview["draftMedia"] = info
    sources[id] = source
    // A window or account can disappear before the picker callback reaches JS.
    Task {
      try? await Task.sleep(nanoseconds: 180_000_000_000)
      if sources[id]?.claimed == false { release(id) }
    }
    return preview
  }

  func videoAsset(_ uri: String) -> AVURLAsset? {
    let prefix = "pepper-draft:"
    guard uri.hasPrefix(prefix), let source = sources[String(uri.dropFirst(prefix.count))], source.movie else { return nil }
    return DraftVideo.asset(source.url)
  }

  func claim(_ id: String) { sources[id]?.claimed = true }
  func release(_ id: String) { sources[id] = nil }

  func original(_ id: String, large: Bool) async throws -> [String: Any] {
    guard let source = sources[id], let name = source.originalName else { throw CocoaError(.fileReadNoSuchFile) }
    defer { withExtendedLifetime(source) {} }
    let size = try source.url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    try source.checkSpace(size)
    var file = try await spool.stage(source.url, large: large)
    file["name"] = name
    return file
  }

  func export(_ id: String, plan: [String: NSNumber]) async throws -> [String: Any] {
    guard let source = sources[id], let requested = plan["maxBytes"],
          let limit = Int(exactly: requested.doubleValue),
          (1...(source.movie ? DraftVideo.movieLimit : 8 * 1024 * 1024)).contains(limit)
    else { throw CocoaError(.fileReadNoSuchFile) }
    defer { withExtendedLifetime(source) {} }
    let output = source.folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(source.movie ? "mp4" : "image")
    defer { try? FileManager.default.removeItem(at: output) }
    try source.checkSpace(min(limit, DraftVideo.pairLimit) * 2)
    try Task.checkCancellation()
    let width: Int, height: Int
    var hdrSize: Int?
    if source.movie {
      width = plan["width"]?.intValue ?? 0
      height = plan["height"]?.intValue ?? 0
      hdrSize = try await DraftVideo.exportWithHDRIfAvailable(
        source.url, to: output, width: width, height: height,
        videoBitrate: plan["videoBitrate"]?.intValue ?? 0,
        audioBitrate: plan["audioBitrate"]?.intValue ?? 0, maxBytes: limit,
        includeHDR: plan["includeHDR"]?.boolValue == true)
    } else {
      let edge = plan["maxLongEdge"]?.intValue ?? 0
      guard [960, 1600, 2560].contains(edge), limit > 0, limit <= 8 * 1024 * 1024 else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let photo = try DraftPhoto.export(source.url, maxLongEdge: edge,
                                        jpegQuality: plan["jpegQuality"]?.doubleValue ?? 0, maxBytes: limit)
      width = photo.width
      height = photo.height
      guard limit > 384 * 1024 || max(width, height) <= 1600 else { throw CocoaError(.fileReadTooLarge) }
      if photo.data.count <= AttachmentData.maxSize {
        return ["width": width, "height": height, "jpeg": photo.data.base64EncodedString()]
      }
      try photo.data.write(to: output, options: .withoutOverwriting)
    }
    try Task.checkCancellation()
    let size = try FileManager.default.attributesOfItem(atPath: output.path)[.size] as? Int
    guard let size, (1...limit).contains(size) else { throw CocoaError(.fileReadTooLarge) }
    try source.checkSpace(size)
    var result = try await spool.stage(output, large: true)
    result.removeValue(forKey: "name")
    if let hdrSize { result["hdrSize"] = hdrSize }
    else if result["localFileId"] == nil { result.removeValue(forKey: "size") }
    result["width"] = width
    result["height"] = height
    if source.movie { result["kind"] = "video" }
    return result
  }
}
