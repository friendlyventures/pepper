import AVFoundation
import Foundation
import UIKit
import UniformTypeIdentifiers

// The caller deletes its playback cache entry as soon as copy resolves.
// A private snapshot belongs to the provider until the pasteboard lets go.
final class ClipboardMovie {
  private let url: URL

  private init(_ url: URL) { self.url = url }
  deinit { try? FileManager.default.removeItem(at: url) }

  static func provider(name: String) -> NSItemProvider? {
    let files = FileManager.default
    guard let id = UUID(uuidString: String(name.dropLast(4))),
          id.uuidString.lowercased() + ".mp4" == name,
          let cache = files.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
    let folder = cache.resolvingSymlinksInPath().appendingPathComponent("transcript-clips")
    let source = folder.appendingPathComponent(name)
    guard source.resolvingSymlinksInPath().path == source.path,
          let info = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
          info.isRegularFile == true, let size = info.fileSize,
          size > OriginalDocuments.inlineLimit, size <= DraftVideo.movieLimit else { return nil }
    let copy = folder.appendingPathComponent("clipboard-\(UUID().uuidString).mp4")
    guard clonefile(source.path, copy.path, UInt32(CLONE_NOFOLLOW)) == 0 else { return nil }
    let snapshot = ClipboardMovie(copy)
    guard (try? files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)) != nil,
          let input = try? FileHandle(forReadingFrom: copy) else { return nil }
    defer { try? input.close() }
    guard let header = try? input.read(upToCount: 12),
          header.dropFirst(4).prefix(4).elementsEqual("ftyp".utf8), (try? input.seekToEnd()) == UInt64(size)
    else { return nil }
    let provider = NSItemProvider()
    provider.suggestedName = "Video.mp4"
    provider.registerFileRepresentation(forTypeIdentifier: UTType.mpeg4Movie.identifier, fileOptions: [],
                                        visibility: .all) { completion in
      completion(snapshot.url, false, nil)
      return nil
    }
    return provider
  }
}

/// Only user-selected items get a local handle. Exports never take paths
/// from JavaScript. The outbox owns a separate snapshot after preparation.
actor DraftMedia {
  static let shared = DraftMedia()

  private struct Source {
    let url: URL
    let video: Bool
    let live: LivePhotoSource?
    let originalName: String?
  }

  private typealias Export = Task<[String: Any], Error>
  private var sources = [String: Source]()
  private var jobs = [String: Export]()
  private var tail: Export?
  private let folder = FileManager.default.temporaryDirectory.appendingPathComponent("ComposerMedia", isDirectory: true)

  private init() {
    // Draft handles are session-local. Remove abandoned sources from an
    // interrupted launch, never files already transferred to the outbox.
    try? FileManager.default.removeItem(at: folder)
  }

  nonisolated static func importer(original: String? = nil, live: LivePhotoSource? = nil) -> AppleDraftImporter {
    AppleDraftImporter(load: { url, movie in
      try await shared.preview(url, movie: movie, original: original, live: live)
    }, loop: { url in
      guard let clip = try await DraftVideo.loop(url) else { throw CocoaError(.fileReadCorruptFile) }
      return clip
    }, discard: discard)
  }

  nonisolated static func discard(_ item: [String: Any]?) {
    if let source = item?["source"] as? [String: Any], let id = source["id"] as? String {
      Task { await shared.release(id) }
    }
  }

  func release(_ id: String) {
    cancel(id)
    if let source = sources.removeValue(forKey: id) { try? FileManager.default.removeItem(at: source.url) }
  }

  func clear() {
    for id in Array(sources.keys) { release(id) }
  }

  func cancel(_ id: String) {
    jobs[id]?.cancel()
  }

  private static func checkSpace(_ size: Int, in directory: URL) throws {
    if let free = try directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      .volumeAvailableCapacityForImportantUsage, free < Int64(size) + 8 * 1024 * 1024 {
      throw CocoaError(.fileWriteOutOfSpace)
    }
  }

  func preview(_ url: URL, movie: Bool, original: String? = nil, live: LivePhotoSource? = nil) async throws -> [String: Any] {
    try Task.checkCancellation()
    let files = FileManager.default
    guard url.isFileURL, let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
          (1...OriginalDocuments.limit).contains(size), movie || size <= MotionAttachment.inputLimit else {
      throw CocoaError(.fileReadTooLarge)
    }
    // Some providers declare only public.image even for an animated GIF.
    if !movie, let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       CGImageSourceGetType(source) as String? == UTType.gif.identifier, CGImageSourceGetCount(source) > 1 {
      guard let gif = try await MotionAttachment.image(url) else { throw CocoaError(.fileReadCorruptFile) }
      return gif
    }
    try files.createDirectory(at: folder, withIntermediateDirectories: true)
    try Self.checkSpace(size, in: folder)
    let id = UUID().uuidString.lowercased()
    let copy = folder.appendingPathComponent(id).appendingPathExtension(movie ? "mov" : "image")
    var retained = false
    defer { if !retained { try? files.removeItem(at: copy) } }
    // Picker URLs are borrowed. A paste, imported clip or captured movie
    // can disappear immediately after this call.
    try files.copyItem(at: url, to: copy)
    try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)
    var result: [String: Any]
    var metadata: [String: Any] = ["id": id, "originalAvailable": original != nil]
    if movie {
      let info = try await DraftVideo.inspect(copy)
      metadata["width"] = info.width
      metadata["height"] = info.height
      metadata["durationMs"] = info.durationMs
      metadata["hdr"] = info.hdr
      metadata["previewUri"] = copy.absoluteString
      let asset = DraftVideo.asset(copy)
      if let track = try await asset.loadTracks(withMediaType: .video).first,
         let rate = try? await track.load(.estimatedDataRate), rate.isFinite, rate > 0, rate < 1e10 {
        metadata["sourceVideoBitrate"] = Int(rate.rounded())
      }
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 320, height: 320)
      let frame = try await generator.image(at: .zero).image
      guard let poster = UIImage(cgImage: frame).jpegData(compressionQuality: 0.8) else {
        throw CocoaError(.fileReadCorruptFile)
      }
      result = ["width": info.width, "height": info.height, "kind": "video",
                "jpeg": "", "poster": poster.base64EncodedString()]
    } else {
      let info = try DraftPhoto.inspect(copy)
      guard let preview = PhotoJPEG.encode(url: copy) else { throw CocoaError(.fileReadCorruptFile) }
      metadata["width"] = info.width
      metadata["height"] = info.height
      // Opaque screenshots frequently carry a redundant alpha channel.
      metadata["hasAlpha"] = (preview["jpeg"] as? String)?.hasPrefix("iVBORw0KGgo") == true
      metadata["hdr"] = info.hdr
      result = preview
    }
    try Task.checkCancellation()
    let motion = movie || metadata["hasAlpha"] as? Bool == true ? nil : live
    if motion != nil { metadata["motionAvailable"] = true }
    result["source"] = metadata
    sources[id] = Source(url: copy, video: movie, live: motion, originalName: original)
    retained = true
    return result
  }

  /// Run at most one full encoder even for batches, keeping cancellation
  /// independently addressable while AVFoundation is working.
  func export(_ id: String, options: [String: Any]?) async throws -> [String: Any] {
    try Task.checkCancellation()
    guard let source = sources[id], jobs[id] == nil else { throw CocoaError(.fileNoSuchFile) }
    let job = Task.detached(priority: .userInitiated) { [tail] in
      if let tail { _ = await tail.result }
      try Task.checkCancellation()
      if let options { return try await Self.encode(source, options) }
      guard let name = source.originalName else { throw CocoaError(.fileReadNoPermission) }
      return try Self.attachment(source.url, name: name, maxBytes: OriginalDocuments.limit, original: true)
    }
    jobs[id] = job
    tail = job
    defer {
      jobs[id] = nil
      if jobs.isEmpty { tail = nil }
    }
    let result = try await withTaskCancellationHandler {
      try await job.value
    } onCancel: {
      job.cancel()
    }
    if job.isCancelled {
      if let file = result["localFileId"] as? String { try? OriginalDocuments.release(file) }
      throw CancellationError()
    }
    return result
  }

  private static func encode(_ source: Source, _ options: [String: Any]) async throws -> [String: Any] {
    // Expo's untyped dictionaries can contain Swift Doubles, even when the
    // JavaScript value is an integer. Require an exact conversion.
    func integer(_ key: String) -> Int? {
      guard let number = options[key] as? NSNumber else { return nil }
      return Int(exactly: number.doubleValue)
    }
    // NSNumber(1) also bridges to Bool. Only a real consent flag permits
    // reading the paired resource and including its sound.
    func flag(_ key: String) throws -> Bool {
      guard let value = (options[key] ?? false) as? NSNumber,
            CFGetTypeID(value) == CFBooleanGetTypeID() else { throw CocoaError(.fileWriteUnsupportedScheme) }
      return value.boolValue
    }
    let includeMotion = try flag("includeMotion")
    guard !includeMotion || source.live != nil, let maxBytes = integer("maxBytes"),
          (1...(source.video ? DraftVideo.movieLimit : 8 * 1024 * 1024)).contains(maxBytes) else {
      throw CocoaError(.fileWriteUnsupportedScheme)
    }
    let output = MotionAttachment.temporary(source.video ? "mp4" : "image")
    defer { try? FileManager.default.removeItem(at: output) }
    // Budget for starting the encode, then for the measured staging copy.
    try checkSpace(min(maxBytes, DraftVideo.pairLimit) * 2, in: output.deletingLastPathComponent())
    if source.video {
      guard let width = integer("width"), let height = integer("height"),
            let video = integer("videoBitrate"), let audio = integer("audioBitrate"),
            (2...1920).contains(width), (2...1920).contains(height), min(width, height) <= 1080,
            (1...6_000_000).contains(video), (1...128_000).contains(audio) else {
        throw CocoaError(.fileWriteUnknown)
      }
      let includeHDR = try flag("includeHDR") && options["quality"] as? String == "high"
      let hdrSize = try await DraftVideo.exportWithHDRIfAvailable(
        source.url, to: output, width: width, height: height, videoBitrate: video,
        audioBitrate: audio, maxBytes: maxBytes, includeHDR: includeHDR)
      try Task.checkCancellation()
      let info = try await DraftVideo.inspect(output)
      var result = try attachment(output, name: "Video.mp4", maxBytes: maxBytes, hdrSize: hdrSize)
      result["width"] = info.width
      result["height"] = info.height
      result["kind"] = "video"
      return result
    }
    guard let edge = integer("maxLongEdge"), let quality = options["jpegQuality"] as? Double else {
      throw CocoaError(.fileWriteUnknown)
    }
    // The motion container has exactly two items. A gain map would need
    // another directory entry and cannot be appended as a hidden payload.
    let photo = try DraftPhoto.export(source.url, maxLongEdge: edge, jpegQuality: quality, maxBytes: maxBytes,
                                      allowGainMap: !includeMotion)
    try Task.checkCancellation()
    var bytes = photo.data
    var motionSize: Int?
    if includeMotion {
      guard let live = source.live, !photo.png else { throw CocoaError(.fileWriteUnsupportedScheme) }
      let movie = source.url.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".mov")
      defer { try? FileManager.default.removeItem(at: movie) }
      try await live.write(movie)
      let pair = try await MotionPhoto.encode(jpeg: bytes, movie: movie, maxLongEdge: edge, maxBytes: maxBytes)
      bytes = pair.data
      motionSize = pair.motionSize
    }
    try Task.checkCancellation()
    var result: [String: Any]
    if bytes.count <= OriginalDocuments.inlineLimit {
      result = ["jpeg": bytes.base64EncodedString()]
    } else {
      try bytes.write(to: output, options: .completeFileProtection)
      result = try attachment(output, name: photo.png ? "Photo.png" : "Photo.jpg", maxBytes: maxBytes)
    }
    if let motionSize {
      result["motionSize"] = motionSize
      result["size"] = bytes.count
    }
    result["width"] = photo.width
    result["height"] = photo.height
    if photo.png { result["format"] = "png" }
    return result
  }

  private static func attachment(_ url: URL, name: String, maxBytes: Int, original: Bool = false,
                                 hdrSize: Int? = nil) throws -> [String: Any] {
    // URL resource values can retain the pre-append length of the AVC.
    guard let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int,
          size > 0, size <= maxBytes else {
      throw CocoaError(.fileReadTooLarge)
    }
    if let hdrSize, hdrSize <= 0 || hdrSize >= size - 24 { throw CocoaError(.fileReadCorruptFile) }
    try Task.checkCancellation()
    var result: [String: Any]
    if size > OriginalDocuments.inlineLimit {
      try checkSpace(size, in: url.deletingLastPathComponent())
      let input = try FileHandle(forReadingFrom: url)
      defer { try? input.close() }
      result = try OriginalDocuments.stage(input, name: name, size: size)
      if !original { result["name"] = nil }
    } else {
      result = ["jpeg": try Data(contentsOf: url).base64EncodedString()]
    }
    if let hdrSize {
      result["hdrSize"] = hdrSize
      result["size"] = size
    }
    if original {
      result["name"] = name
      result["size"] = size
      result["kind"] = "file"
    }
    return result
  }
}
