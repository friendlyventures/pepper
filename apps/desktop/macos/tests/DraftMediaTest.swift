// From apps/desktop/macos, run
// xcrun swiftc macos/Pepper/Bridge/{AttachmentData,MacDraftMedia}.swift \
//   ../../mobile/modules/pepper-actions/ios/{DraftVideo,DraftPhoto,MotionAttachment,PhotoJPEG}.swift \
//   tests/DraftMediaTest.swift -o /tmp/draft-test && /tmp/draft-test
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

@main
struct DraftMediaTest {
  static func main() async throws {
    let files = FileManager.default
    let dir = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try files.createDirectory(at: dir, withIntermediateDirectories: false)
    defer {
      try? files.removeItem(at: dir)
      MacDraftMedia.close()
    }

    // Changing quality should always use the picked pixels, even if Finder
    // deletes the file or the user picks the same file twice.
    let url = dir.appendingPathComponent("transparent.png")
    let context = CGContext(data: nil, width: 2400, height: 1200, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(red: 1, green: 0, blue: 0, alpha: 0.5)
    context.fill(CGRect(x: 0, y: 0, width: 600, height: 800))
    let image = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(image, context.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(image))
    let bytes = try Data(contentsOf: url)
    let store = MacDraftMedia.shared
    let picked = try await store.stage(url, movie: false, original: true)!
    let pasted = try await store.stage(bytes, movie: false)!
    try files.removeItem(at: url)
    let id = (picked["draftMedia"] as! [String: Any])["id"] as! String
    let pasteInfo = pasted["draftMedia"] as! [String: Any]
    let other = pasteInfo["id"] as! String
    precondition(id != other && pasteInfo["originalSize"] == nil)
    let original = try await store.original(id, large: false)
    precondition(original["jpeg"] as? String == bytes.base64EncodedString())
    let denied = try? await store.original(other, large: false)
    precondition(denied == nil)
    await store.release(other)
    for (edge, expected) in [(960, 960), (2560, 2400)] {
      let result = try await store.export(id, plan: [
        "maxLongEdge": NSNumber(value: edge), "jpegQuality": 0.84, "maxBytes": 8_388_608,
      ])
      precondition(result["width"] as? Int == expected && result["height"] as? Int == expected / 2)
      let base64 = result["jpeg"] as! String
      precondition(base64.hasPrefix("iVBORw0KGgo"))
    }
    await store.release(id)
    let expired = try? await store.original(id, large: false)
    precondition(expired == nil)

    // Crash recovery must preserve retained and unknown files and refuse to
    // delete anything after this launch has begun staging new files.
    let spool = LargeFileStore(testFolder: dir)
    let uploads = dir.appendingPathComponent("OutgoingFiles")
    try files.createDirectory(at: uploads, withIntermediateDirectories: false)
    let retained = uploads.appendingPathComponent(UUID().uuidString.lowercased())
    let orphan = uploads.appendingPathComponent(UUID().uuidString.lowercased())
    let unrelated = uploads.appendingPathComponent("other")
    let link = uploads.appendingPathComponent(UUID().uuidString.lowercased())
    for path in [retained, orphan, unrelated] { try bytes.write(to: path) }
    try files.createSymbolicLink(at: link, withDestinationURL: unrelated)
    do {
      try await spool.prune(["invalid"])
      preconditionFailure("invalid keep list")
    } catch CocoaError.fileReadInvalidFileName {}
    precondition(files.fileExists(atPath: orphan.path))
    try await spool.prune([retained.lastPathComponent])
    try await spool.prune([])
    precondition(!files.fileExists(atPath: orphan.path))
    for path in [retained, unrelated, link] { precondition(files.fileExists(atPath: path.path)) }
    let active = LargeFileStore(testFolder: dir)
    _ = try await active.stage(retained, large: false)
    try await active.prune([])
    precondition(files.fileExists(atPath: retained.path))

    // A noisy transparent PNG crosses the inline threshold. The queue owns
    // the prepared file independently of the staged picker source.
    let pixels = CGContext(data: nil, width: 1500, height: 1000, bitsPerComponent: 8, bytesPerRow: 6000,
                           space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    arc4random_buf(pixels.data!, 6_000_000)
    let rgba = pixels.data!.assumingMemoryBound(to: UInt8.self)
    for i in stride(from: 3, to: 6_000_000, by: 4) { rgba[i] = 255 }
    pixels.clear(CGRect(x: 0, y: 0, width: 10, height: 10))
    let noisy = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(noisy, pixels.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(noisy))
    let drafts = MacDraftMedia(spool: active)
    let selection = try await drafts.stage(url, movie: false, original: true)!
    let handle = (selection["draftMedia"] as! [String: Any])["id"] as! String
    let exported = try await drafts.export(handle, plan: ["maxLongEdge": 1600, "jpegQuality": 0.84, "maxBytes": 8_388_608])
    await drafts.release(handle)
    let upload = exported["localFileId"] as! String
    precondition(exported["jpeg"] as? String == "" && (exported["size"] as! Int) > AttachmentData.maxSize)
    let first = try await active.read(upload, offset: 0, length: LargeFileStore.chunk)
    precondition(first.hasPrefix("iVBORw0KGgo"))
    try await active.release(upload)
    precondition(!files.fileExists(atPath: uploads.appendingPathComponent(upload).path))

    // A small video must still export inline when the node allows 4 GiB.
    let clip = URL(fileURLWithPath: "../../node/tests/fixtures/clip.mp4")
    let movie = try await drafts.stage(clip, movie: true, original: true)!
    let movieID = (movie["draftMedia"] as! [String: Any])["id"] as! String
    var plan: [String: NSNumber] = [
      "maxBytes": 4_294_967_296, "width": 32, "height": 24,
      "videoBitrate": 1_200_000, "audioBitrate": 128_000,
    ]
    let result = try await drafts.export(movieID, plan: plan)
    precondition(result["kind"] as? String == "video" && result["localFileId"] == nil)
    precondition(Data(base64Encoded: result["jpeg"] as! String)?.range(of: Data("avc1".utf8)) != nil)
    plan["maxBytes"] = 4_294_967_297
    let rejected = try? await drafts.export(movieID, plan: plan)
    precondition(rejected == nil)
    await drafts.release(movieID)

    // Optional long, synthetic 720p H.264 fixture for the full encode/spool path.
    if let path = ProcessInfo.processInfo.environment["PEPPER_TEST_MOVIE"] {
      let large = try await drafts.stage(URL(fileURLWithPath: path), movie: true, original: true)!
      let id = (large["draftMedia"] as! [String: Any])["id"] as! String
      let encoded = try await drafts.export(id, plan: [
        "maxBytes": 4_294_967_296, "width": 1280, "height": 720, "includeHDR": true,
        "videoBitrate": 6_000_000, "audioBitrate": 128_000,
      ])
      await drafts.release(id)
      let token = encoded["localFileId"] as! String
      let length = encoded["size"] as! Int
      precondition(length > 64 * LargeFileStore.chunk && encoded["hdrSize"] == nil)
      let end = (length - 1) / LargeFileStore.chunk * LargeFileStore.chunk
      let tail = try await active.read(token, offset: end, length: length - end)
      precondition(Data(base64Encoded: tail)?.count == length - end)
      try await active.release(token)
      print("PASS large H.264 export and final upload chunk (\(length) bytes)")
    }
  }
}
