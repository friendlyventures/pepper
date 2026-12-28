import AVFoundation
import ImageIO
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#endif

// GIFs and movies travel through the same bounded H.264 attachment path as
// @gif results. All conversions happen locally, before staging the draft.
enum MotionAttachment {
  private static let maxBytes = 4 * 1024 * 1024
  static let inputLimit = 128 * 1024 * 1024

  static func temporary(_ ext: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
  }

  static func image(_ data: Data) async throws -> [String: Any]? {
    guard data.count <= inputLimit, let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return try await image(source)
  }

  static func image(_ url: URL) async throws -> [String: Any]? {
    guard allowedInput(url), let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return try await image(source)
  }

  private static func allowedInput(_ url: URL) -> Bool {
    guard url.isFileURL,
          let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
          values.isRegularFile == true, values.isSymbolicLink == false,
          let size = values.fileSize, (1...inputLimit).contains(size) else { return false }
    return true
  }

  private static func image(_ source: CGImageSource) async throws -> [String: Any]? {
    let count = CGImageSourceGetCount(source)
    guard count > 1, CGImageSourceGetType(source) as String? == UTType.gif.identifier else {
      return PhotoJPEG.encode(source)
    }
    // Bound both one decode and total work before allocating pixel buffers.
    guard count <= 600,
          let canvas = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = canvas[kCGImagePropertyPixelWidth] as? Int,
          let h = canvas[kCGImagePropertyPixelHeight] as? Int,
          (1...4096).contains(w), (1...4096).contains(h), count * w * h <= 160_000_000 else { return nil }
    let scale = min(1, 640 / Double(max(w, h)))
    let width = max(16, Int((Double(w) * scale / 2).rounded()) * 2)
    let height = max(16, Int((Double(h) * scale / 2).rounded()) * 2)
    var times = [CMTime]()
    var end = CMTime.zero
    for i in 0..<count {
      let properties = CGImageSourceCopyPropertiesAtIndex(source, i, nil) as? [CFString: Any]
      let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
      let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double
        ?? gif?[kCGImagePropertyGIFDelayTime] as? Double ?? 0.1
      times.append(end)
      // Browsers treat 0 and 10 ms frames as 100 ms.
      end = end + CMTime(seconds: delay < 0.02 ? 0.1 : delay, preferredTimescale: 600)
      guard end.seconds <= 30 else { return nil }
    }

    let output = temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: min(2_000_000, Int(28_000_000 / end.seconds)),
        AVVideoAllowFrameReorderingKey: false,
      ],
    ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
      kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
      kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
    ])
    guard writer.canAdd(input) else { return nil }
    writer.add(input)
    guard writer.startWriting() else { return nil }
    defer { if writer.status == .writing { writer.cancelWriting() } }
    writer.startSession(atSourceTime: .zero)
    guard let pool = adaptor.pixelBufferPool else { return nil }
    for (i, time) in times.enumerated() {
      try Task.checkCancellation()
      while !input.isReadyForMoreMediaData {
        guard writer.status == .writing else { return nil }
        try await Task.sleep(nanoseconds: 2_000_000)
      }
      // Decode only one composited frame at a time.
      let ok = autoreleasepool { () -> Bool in
        var buffer: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess, let buffer,
              let frame = CGImageSourceCreateImageAtIndex(source, i, [kCGImageSourceShouldCache: false] as CFDictionary),
              draw(frame, into: buffer) else { return false }
        return adaptor.append(buffer, withPresentationTime: time)
      }
      if !ok { return nil }
    }
    writer.endSession(atSourceTime: end)
    input.markAsFinished()
    await writer.finishWriting()
    guard writer.status == .completed else { return nil }
    return try await attachment(output, kind: "gif")
  }

  private static func draw(_ image: CGImage, into buffer: CVPixelBuffer) -> Bool {
    guard CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
    guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: w, height: h,
                                  bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue)
    else { return false }
    let rect = CGRect(x: 0, y: 0, width: w, height: h)
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(rect)
    context.draw(image, in: rect)
    return true
  }

  static func movie(_ data: Data) async throws -> [String: Any]? {
    guard data.count <= inputLimit else { return nil }
    let url = temporary("mov")
    defer { try? FileManager.default.removeItem(at: url) }
    try data.write(to: url)
    return try await movie(url)
  }

  // Re-export movies from Photos and the clipboard, including HEVC and
  // QuickTime, to a self-contained MP4 with a share-safe metadata filter.
  static func movie(_ input: URL) async throws -> [String: Any]? {
    guard allowedInput(input) else { return nil }
    let asset = AVURLAsset(url: input, options: [
      AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
    ])
    guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetMediumQuality),
          session.supportedFileTypes.contains(.mp4) else { return nil }
    let output = temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    session.metadataItemFilter = AVMetadataItemFilter.forSharing()
    session.fileLengthLimit = Int64(maxBytes)
    session.outputURL = output
    session.outputFileType = .mp4
    session.shouldOptimizeForNetworkUse = true
    try Task.checkCancellation()
    await withTaskCancellationHandler {
      await session.export()
    } onCancel: { session.cancelExport() }
    try Task.checkCancellation()
    guard session.status == .completed else { return nil }
    return try await attachment(output, kind: "video")
  }

  static func attachment(_ output: URL, kind: String) async throws -> [String: Any]? {
    guard let size = try output.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maxBytes else { return nil }
    let exported = AVURLAsset(url: output)
    guard let track = try await exported.loadTracks(withMediaType: .video).first,
          let format = try await track.load(.formatDescriptions).first,
          CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_H264 else { return nil }
    let dimensions = try await track.load(.naturalSize, .preferredTransform)
    let display = dimensions.0.applying(dimensions.1)
    let width = Int(abs(display.width).rounded()), height = Int(abs(display.height).rounded())
    guard (1...1920).contains(width), (1...1920).contains(height) else { return nil }
    let data = try Data(contentsOf: output)
    var result: [String: Any] = ["width": width, "height": height, "kind": kind, "jpeg": data.base64EncodedString()]
    #if os(iOS)
    let generator = AVAssetImageGenerator(asset: exported)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 320, height: 320)
    let frame = try await generator.image(at: .zero).image
    guard let poster = UIImage(cgImage: frame).jpegData(compressionQuality: 0.8) else { return nil }
    result["poster"] = poster.base64EncodedString()
    #endif
    return result
  }
}
