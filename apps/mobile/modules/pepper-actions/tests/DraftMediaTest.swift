import AVFoundation
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers

// A synthetic PhotoKit-style import. The input deliberately has a private
// camera tag, rotation and dimensions larger than the composer thumbnail.
@main
enum DraftMediaTest {
  static func fixture(_ url: URL, transparent: Bool) {
    let context = CGContext(data: nil, width: 3000, height: 1500, bitsPerComponent: 8,
                            bytesPerRow: 12000, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(UIColor.red.cgColor)
    context.fill(CGRect(x: 0, y: 0, width: transparent ? 1500 : 3000, height: 1500))
    let type = transparent ? UTType.png : .jpeg
    let target = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil)!
    let props: [CFString: Any] = [
      kCGImagePropertyOrientation: transparent ? 1 : 6,
      kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "PRIVATE-FIXTURE"],
      kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 12.5, kCGImagePropertyGPSLatitudeRef: "N"],
    ]
    CGImageDestinationAddImage(target, context.makeImage()!, props as CFDictionary)
    precondition(CGImageDestinationFinalize(target))
  }

  static func main() async throws {
    let store = DraftMedia.shared
    let image = MotionAttachment.temporary("jpg")
    fixture(image, transparent: false)
    let original = try Data(contentsOf: image)
    precondition(original.range(of: Data("PRIVATE-FIXTURE".utf8)) != nil)
    let provider = NSItemProvider(item: original as NSData, typeIdentifier: UTType.jpeg.identifier)
    let pasted = await withCheckedContinuation { continuation in
      _ = AppleMediaProvider.load(provider) { continuation.resume(returning: $0) }
    }
    precondition(pasted?["jpeg"] as? String != nil, "A data-backed provider must load through a bounded file")
    try await checkProviderBounds()
    let preview = try await store.preview(image, movie: false, original: "Photo.jpg")
    try FileManager.default.removeItem(at: image)
    let source = preview["source"] as! [String: Any]
    let id = source["id"] as! String
    precondition(preview["height"] as? Int == 1600 && source["height"] as? Int == 3000)
    precondition(source["width"] as? Int == 1500 && source["hasAlpha"] as? Bool == false)
    for edge in [960, 1600, 2560] {
      let result = try await store.export(id, options: [
        "maxLongEdge": Double(edge), "jpegQuality": 0.9, "maxBytes": Double(8 * 1024 * 1024),
      ])
      precondition(result["source"] == nil && result["height"] as? Int == edge && result["width"] as? Int == edge / 2)
      let data = Data(base64Encoded: result["jpeg"] as! String)!
      let check = CGImageSourceCreateWithData(data as CFData, nil)!
      let props = CGImageSourceCopyPropertiesAtIndex(check, 0, nil) as! [CFString: Any]
      precondition(props[kCGImagePropertyGPSDictionary] == nil)
      precondition(data.range(of: Data("PRIVATE-FIXTURE".utf8)) == nil)
    }
    do {
      _ = try await store.export(id, options: ["maxLongEdge": 2560, "jpegQuality": 0.9, "maxBytes": 100])
      fatalError("A file over the byte limit must require user intervention.")
    } catch CocoaError.fileReadTooLarge {}
    let file = try await store.export(id, options: nil)
    precondition(Data(base64Encoded: file["jpeg"] as! String) == original)
    let cancelled = Task {
      withUnsafeCurrentTask { $0?.cancel() }
      return try await store.export(id, options: nil)
    }
    do {
      _ = try await cancelled.value
      fatalError("A cancelled export cannot produce a new send.")
    } catch is CancellationError {}
    await store.release(id)
    do {
      _ = try await store.export(id, options: nil)
      fatalError("A released draft cannot be exported.")
    } catch CocoaError.fileNoSuchFile {}

    let png = MotionAttachment.temporary("png")
    fixture(png, transparent: true)
    let paste = try await store.preview(png, movie: false)
    try FileManager.default.removeItem(at: png)
    let pasteID = (paste["source"] as! [String: Any])["id"] as! String
    do {
      _ = try await store.export(pasteID, options: nil)
      fatalError("Pastes must not offer an original.")
    } catch CocoaError.fileReadNoPermission {}
    let alpha = try await store.export(pasteID, options: [
      "maxLongEdge": 2560, "jpegQuality": 0.92, "maxBytes": 8 * 1024 * 1024,
    ])
    precondition((alpha["jpeg"] as! String).hasPrefix("iVBORw0KGgo"))
    await store.clear()
    print("PASS orientation, three sizes, source lifetime, cancellation, privacy, exact original, alpha, paste and byte limits")
    try await checkLargeStill()
    try await checkAnimation()
    if let path = ProcessInfo.processInfo.environment["PEPPER_HLG_INPUT"] {
      try await checkHDR(URL(fileURLWithPath: path))
    }

    if let clip = CommandLine.arguments.dropFirst().first {
      try await checkMovie(URL(fileURLWithPath: clip))
      if CommandLine.arguments.count >= 3 {
        try await checkLivePhoto(URL(fileURLWithPath: clip), long: URL(fileURLWithPath: CommandLine.arguments[2]))
      }
    }
  }

  static func checkProviderBounds() async throws {
    let source = MotionAttachment.temporary("bin")
    let copy = MotionAttachment.temporary("bin")
    let rejected = MotionAttachment.temporary("bin")
    defer {
      for url in [source, copy, rejected] { try? FileManager.default.removeItem(at: url) }
    }
    try Data([1, 2, 3]).write(to: source)
    try AppleMediaProvider.copyBounded(source, to: copy, limit: 3)
    let copied = try Data(contentsOf: copy)
    precondition(copied == Data([1, 2, 3]))
    do {
      try AppleMediaProvider.copyBounded(source, to: rejected, limit: 2)
      fatalError("An oversized provider file must be rejected before copying")
    } catch CocoaError.fileReadTooLarge {
      precondition(!FileManager.default.fileExists(atPath: rejected.path))
    }

    let large = MotionAttachment.temporary("mov")
    defer { try? FileManager.default.removeItem(at: large) }
    try Data().write(to: large)
    let output = try FileHandle(forWritingTo: large)
    try output.truncate(atOffset: UInt64(MotionAttachment.inputLimit + 1))
    try output.close()
    let movie = try await MotionAttachment.movie(large)
    let image = try await MotionAttachment.image(large)
    precondition(movie == nil && image == nil)

    // A file-backed copy must still work after JS removes the playback file.
    let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let folder = cache.appendingPathComponent("transcript-clips")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let name = UUID().uuidString.lowercased() + ".mp4"
    let clip = folder.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: clip) }
    try Data([0, 0, 0, 12] + Array("ftypisom".utf8)).write(to: clip, options: .withoutOverwriting)
    let writer = try FileHandle(forWritingTo: clip)
    try writer.truncate(atOffset: UInt64(DraftVideo.pairLimit + 1))
    try writer.close()
    precondition(ClipboardMovie.provider(name: "../" + name) == nil)
    let provider = ClipboardMovie.provider(name: name)!
    try FileManager.default.removeItem(at: clip)
    let length: Int? = await withCheckedContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.mpeg4Movie.identifier) { url, _ in
        continuation.resume(returning: try? url?.resourceValues(forKeys: [.fileSizeKey]).fileSize)
      }
    }
    precondition(length == DraftVideo.pairLimit + 1)
  }

  static func checkLivePhoto(_ clip: URL, long: URL) async throws {
    precondition(LivePhotoSource.pairedIndex([.pairedVideo, .photo], adjusted: false) == 0)
    precondition(LivePhotoSource.pairedIndex([.photo, .pairedVideo], adjusted: true) == nil)
    precondition(LivePhotoSource.pairedIndex([.photo, .pairedVideo, .adjustmentData], adjusted: false) == nil)
    precondition(LivePhotoSource.pairedIndex([.photo, .pairedVideo, .fullSizePairedVideo], adjusted: true) == 2)
    let store = DraftMedia.shared
    let image = MotionAttachment.temporary("jpg")
    let output = MotionAttachment.temporary("mp4")
    defer {
      try? FileManager.default.removeItem(at: image)
      try? FileManager.default.removeItem(at: output)
    }
    fixture(image, transparent: false)
    var fetched: [URL] = []
    let live = LivePhotoSource { destination in
      fetched.append(destination)
      try FileManager.default.copyItem(at: clip, to: destination)
    }
    let draft = try await DraftMedia.importer(live: live).load(image, false)
    let meta = draft["source"] as! [String: Any]
    let id = meta["id"] as! String
    precondition(meta["motionAvailable"] as? Bool == true && meta["originalAvailable"] as? Bool == false)
    var options: [String: Any] = ["maxLongEdge": 960, "jpegQuality": 0.76, "maxBytes": 8 * 1024 * 1024]
    let still = try await store.export(id, options: options)
    let jpeg = Data(base64Encoded: still["jpeg"] as! String)!
    precondition(fetched.isEmpty && still["motionSize"] == nil && jpeg.suffix(2) == Data([0xff, 0xd9]))
    options["includeMotion"] = NSNumber(value: 1)
    do {
      _ = try await store.export(id, options: options)
      fatalError("An integer cannot opt into motion.")
    } catch CocoaError.fileWriteUnsupportedScheme {}
    precondition(fetched.isEmpty)
    options["includeMotion"] = true
    let result = try await store.export(id, options: options)
    precondition(fetched.count == 1 && !FileManager.default.fileExists(atPath: fetched[0].path))
    let bytes = Data(base64Encoded: result["jpeg"] as! String)!
    let length = result["motionSize"] as! Int
    if let path = ProcessInfo.processInfo.environment["PEPPER_LIVE_FIXTURE"] {
      try bytes.write(to: URL(fileURLWithPath: path), options: .withoutOverwriting)
    }
    precondition(bytes.count == result["size"] as? Int && length <= 4 * 1024 * 1024)
    precondition(bytes.starts(with: [0xff, 0xd8, 0xff, 0xe1]))
    let end = 4 + Int(bytes[4]) * 256 + Int(bytes[5])
    let xmp = String(decoding: bytes[6..<end], as: UTF8.self)
    precondition(xmp.hasPrefix("http://ns.adobe.com/xap/1.0/\0") && xmp.contains("Item:Length=\"\(length)\""))
    precondition(bytes[(bytes.count - length - 2)..<(bytes.count - length)] == Data([0xff, 0xd9]))
    precondition(bytes[end..<(bytes.count - length)].range(of: Data([0xff, 0xe1])) == nil)
    precondition(bytes.range(of: Data("PRIVATE-FIXTURE".utf8)) == nil)
    let decoded = CGImageSourceCreateWithData(bytes as CFData, nil)!
    precondition(CGImageSourceCreateImageAtIndex(decoded, 0, nil)?.height == 960)
    try bytes.suffix(length).write(to: output)
    let tracks = try await DraftVideo.asset(output).load(.tracks)
    precondition(tracks.count == 2 && tracks.contains { $0.mediaType == .audio })
    let frame = try await AVAssetImageGenerator(asset: DraftVideo.asset(output)).image(at: .zero).image
    precondition(frame.width == 854 && frame.height == 480)
    options["includeMotion"] = false
    let again = try await store.export(id, options: options)
    precondition(again["motionSize"] == nil && fetched.count == 1 && again["jpeg"] as? String == still["jpeg"] as? String)
    await store.release(id)
    options["includeMotion"] = true
    let plain = try await store.preview(image, movie: false)
    let plainID = (plain["source"] as! [String: Any])["id"] as! String
    do {
      _ = try await store.export(plainID, options: options)
      fatalError("An unavailable pair must fail the opted-in send.")
    } catch CocoaError.fileWriteUnsupportedScheme {}
    await store.release(plainID)
    do {
      _ = try await MotionPhoto.encode(jpeg: jpeg, movie: long, maxLongEdge: 960, maxBytes: 8 * 1024 * 1024)
      fatalError("A movie longer than four seconds must fail.")
    } catch CocoaError.fileReadTooLarge {}
    do {
      _ = try await MotionPhoto.encode(jpeg: jpeg, movie: clip, maxLongEdge: 960, maxBytes: jpeg.count + 32)
      fatalError("A combined export over budget must fail.")
    } catch CocoaError.fileReadTooLarge {}
    print("PASS Live Photo opt-in, JPEG+XMP, decoded AVC + audio, metadata stripping, opt-out and pair/byte/duration guards")
  }

  static func checkLargeStill() async throws {
    let store = DraftMedia.shared
    // An incompressible translucent PNG must cross the inline threshold.
    let url = MotionAttachment.temporary("png")
    let width = 1500, height = 1100
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                            bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let ptr = context.data!.assumingMemoryBound(to: UInt8.self)
    arc4random_buf(ptr, width * height * 4)
    for i in stride(from: 3, to: width * height * 4, by: 4) { ptr[i] = 255 }
    ptr[3] = 0
    try UIImage(cgImage: context.makeImage()!).pngData()!.write(to: url)
    let draft = try await store.preview(url, movie: false)
    try FileManager.default.removeItem(at: url)
    let id = (draft["source"] as! [String: Any])["id"] as! String
    let exported = try await store.export(id, options: [
      "maxLongEdge": 2560, "jpegQuality": 0.92, "maxBytes": 8 * 1024 * 1024,
    ])
    await store.release(id)
    precondition(exported["jpeg"] as? String == "" && exported["width"] as? Int == width)
    let file = exported["localFileId"] as! String
    defer { try? OriginalDocuments.release(file) }
    let bytes = try OriginalDocuments.read(file, offset: 0, length: Double(OriginalDocuments.chunk))
    precondition(bytes.hasPrefix("iVBORw0KGgo"))
    print("PASS unscaled large PNG and separate readable staged upload after draft release")
  }

  static func verifyLoop(_ item: [String: Any]) async throws {
    precondition(item["kind"] as? String == "gif" && item["source"] == nil)
    let output = MotionAttachment.temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    let data = Data(base64Encoded: item["jpeg"] as! String)!
    precondition(data.range(of: Data("PRIVATE-FIXTURE".utf8)) == nil)
    try data.write(to: output)
    let (tracks, duration) = try await DraftVideo.asset(output).load(.tracks, .duration)
    precondition(tracks.count == 1 && tracks[0].mediaType == .video && duration.seconds >= 0.1)
  }

  static func checkAnimation() async throws {
    let url = MotionAttachment.temporary("gif")
    defer { try? FileManager.default.removeItem(at: url) }
    let gif = CGImageDestinationCreateWithURL(url as CFURL, UTType.gif.identifier as CFString, 2, nil)!
    let context = CGContext(data: nil, width: 80, height: 60, bitsPerComponent: 8, bytesPerRow: 320,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    for color in [UIColor.red, UIColor.blue] {
      context.setFillColor(color.cgColor)
      context.fill(CGRect(x: 0, y: 0, width: 80, height: 60))
      CGImageDestinationAddImage(gif, context.makeImage()!, nil)
    }
    precondition(CGImageDestinationFinalize(gif))
    try await verifyLoop(DraftMedia.importer().load(url, false))
    print("PASS animated GIF imported as silent loop from generic image provider")
  }

  // Use a short, synthetic hvc1 Main10 HLG clip. Simulators that cannot
  // encode Main10 must still return an independently playable SDR file.
  static func checkHDR(_ clip: URL) async throws {
    let store = DraftMedia.shared
    let draft = try await store.preview(clip, movie: true)
    let meta = draft["source"] as! [String: Any]
    let id = meta["id"] as! String
    precondition(meta["hdr"] as? Bool == true)
    let output = MotionAttachment.temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    for (quality, allowed) in [("standard", true), ("high", false), ("high", true)] {
      let result = try await store.export(id, options: [
        "maxBytes": 64 * 1024 * 1024, "width": meta["width"]!, "height": meta["height"]!,
        "videoBitrate": 3_000_000, "audioBitrate": 128_000, "quality": quality, "includeHDR": allowed,
      ])
      let data = Data(base64Encoded: result["jpeg"] as! String)!
      let size = result["hdrSize"] as? Int
      let base = data.count - (size.map { $0 + 24 } ?? 0)
      precondition(base > 0 && result["motionSize"] == nil)
      try data.prefix(base).write(to: output)
      let sdr = try await DraftVideo.inspect(output)
      precondition(!sdr.hdr && data.prefix(base).range(of: Data("avc1".utf8)) != nil)
      if let size {
        precondition(quality == "high" && allowed)
        precondition(result["size"] as? Int == data.count,
                     "Expected \(data.count) bytes including \(size) HDR. Reported \(result["size"] ?? 0).")
        precondition(data.dropFirst(base + 4).starts(with: "uuid".utf8))
        try data.suffix(size).write(to: output)
        let hdr = try await DraftVideo.inspect(output)
        precondition(hdr.hdr && hdr.width == sdr.width && hdr.height == sdr.height && hdr.durationMs == sdr.durationMs)
        if let path = ProcessInfo.processInfo.environment["PEPPER_HDR_FIXTURE"] {
          try data.write(to: URL(fileURLWithPath: path), options: .withoutOverwriting)
        }
        print("PASS HDR output with SDR base, bytes \(data.count), hdrSize \(size)")
      } else {
        precondition(result["size"] == nil && data.range(of: Data("hvc1".utf8)) == nil)
        print("PASS SDR-only output for \(quality), negotiated \(allowed)")
      }
    }
    await store.release(id)
  }

  static func checkMovie(_ clip: URL) async throws {
    let audio = try await DraftVideo.asset(clip).loadTracks(withMediaType: .audio)
    precondition(audio.count == 1)
    try await verifyLoop(DraftMedia.importer().loop(clip))
    print("PASS marked MP4 stripped to silent loop with no ancillary tracks or private tag")
    let store = DraftMedia.shared
    let draft = try await store.preview(clip, movie: true)
    let meta = draft["source"] as! [String: Any]
    let id = meta["id"] as! String
    let local = URL(string: meta["previewUri"] as! String)!
    precondition(local.isFileURL && local != clip && FileManager.default.fileExists(atPath: local.path))
    precondition(draft["jpeg"] as? String == "" && (draft["poster"] as! String).hasPrefix("/9j/"))
    let options: [String: Any] = [
      "maxBytes": Double(4 * 1024 * 1024 * 1024),
      "width": 854.0, "height": 480.0, "videoBitrate": 1_200_000.0, "audioBitrate": 128_000.0,
    ]
    let video = try await store.export(id, options: options)
    precondition(video["width"] as? Int == 854 && video["height"] as? Int == 480)
    precondition(video["source"] == nil && video["kind"] as? String == "video")
    let bytes = Data(base64Encoded: video["jpeg"] as! String)!
    precondition(bytes.range(of: Data("PRIVATE-FIXTURE".utf8)) == nil)
    precondition(bytes.range(of: Data("avc1".utf8)) != nil)
    await store.release(id)
    precondition(!FileManager.default.fileExists(atPath: local.path))
    print("PASS deferred video, private preview, H.264, 480p, metadata removal and release")
  }
}
