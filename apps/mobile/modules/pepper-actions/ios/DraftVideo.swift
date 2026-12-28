import AVFoundation
import VideoToolbox

// Shared by the iPhone and Mac draft exporters. Keep source timestamps and
// write only the selected picture and audio tracks for both renditions.
// No camera metadata, auxiliary tracks or external references enter the MP4.
enum DraftVideo {
  static let movieLimit = 4 * 1024 * 1024 * 1024
  static let pairLimit = 64 * 1024 * 1024

  static func asset(_ url: URL) -> AVURLAsset {
    AVURLAsset(url: url, options: [
      AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
    ])
  }

  // Camera edits can mute a track without removing its samples. Do not
  // accidentally restore the hidden track by selecting the first stream.
  private static func enabledTrack(_ asset: AVAsset, _ type: AVMediaType) async throws -> AVAssetTrack? {
    var selected: AVAssetTrack?
    let tracks = try await asset.loadTracks(withMediaType: type)
    // The native poster / player may select a different angle or layer.
    guard type != .video || tracks.count <= 1 else { throw CocoaError(.fileReadCorruptFile) }
    for track in tracks {
      guard try await track.load(.isEnabled) else { continue }
      guard selected == nil else { throw CocoaError(.fileReadCorruptFile) }
      selected = track
    }
    return selected
  }

  private static func geometry(_ track: AVAssetTrack) async throws -> (Int, Int, CGAffineTransform) {
    let (size, transform) = try await track.load(.naturalSize, .preferredTransform)
    let linear = CGAffineTransform(a: transform.a, b: transform.b, c: transform.c, d: transform.d, tx: 0, ty: 0)
    let display = CGRect(origin: .zero, size: size).applying(linear)
    guard (2...8192).contains(size.width), (2...8192).contains(size.height),
          (2...8192).contains(display.width), (2...8192).contains(display.height),
          [linear.a, linear.b, linear.c, linear.d].allSatisfy({ abs($0) == 1 || $0 == 0 }),
          abs(linear.a) + abs(linear.b) == 1, abs(linear.c) + abs(linear.d) == 1,
          abs(linear.a * linear.d - linear.b * linear.c) == 1
    else { throw CocoaError(.fileReadCorruptFile) }
    return (Int(display.width.rounded()), Int(display.height.rounded()), linear)
  }

  static func inspect(_ url: URL) async throws -> (width: Int, height: Int, durationMs: Int, hdr: Bool) {
    guard url.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let source = asset(url)
    guard let video = try await enabledTrack(source, .video) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let (width, height, _) = try await geometry(video)
    let duration = try await source.load(.duration).seconds
    guard duration > 0, duration <= 86_400 else { throw CocoaError(.fileReadCorruptFile) }
    let hdr = duration <= 600 ? await supportsHLG(video) : false
    return (width, height, max(1, Int((duration * 1000).rounded())), hdr)
  }

  private static let rec709 = [
    AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
    AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
    AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
  ]

  private static let hlg = [
    AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_2020,
    AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_2100_HLG,
    AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_2020,
  ]

  // Never label a tone-mapped or PQ source as HLG. Check both the color
  // description and the HEVC record (Main10, 4:2:0, 10-bit luma and chroma).
  private static func supportsHLG(_ track: AVAssetTrack) async -> Bool {
    guard let formats = try? await track.load(.formatDescriptions), !formats.isEmpty else { return false }
    return formats.allSatisfy { format in
      func value(_ key: CFString) -> Any? { CMFormatDescriptionGetExtension(format, extensionKey: key) }
      guard CMFormatDescriptionGetMediaSubType(format) == kCMVideoCodecType_HEVC,
            value(kCMFormatDescriptionExtension_ColorPrimaries) as? String == AVVideoColorPrimaries_ITU_R_2020,
            value(kCMFormatDescriptionExtension_TransferFunction) as? String == AVVideoTransferFunction_ITU_R_2100_HLG,
            value(kCMFormatDescriptionExtension_YCbCrMatrix) as? String == AVVideoYCbCrMatrix_ITU_R_2020,
            value(kCMFormatDescriptionExtension_FullRangeVideo) as? Bool != true,
            let atoms = value(kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
            let hvcc = atoms["hvcC"] as? Data, hvcc.count >= 23 else { return false }
      return hvcc[0] == 1 && hvcc[1] & 31 == 2 && hvcc[16] & 3 == 1 &&
             hvcc[17] & 7 == 2 && hvcc[18] & 7 == 2
    }
  }

  // An app clipboard marker requests looping, but says nothing about hidden
  // audio, location metadata or other tracks in the supplied container.
  static func loop(_ url: URL) async throws -> [String: Any]? {
    let info = try await inspect(url)
    guard info.durationMs <= 30_000 else { return nil }
    let scale = min(1, 640 / Double(max(info.width, info.height)))
    let width = min(info.width / 2, max(1, Int((Double(info.width) * scale / 2).rounded()))) * 2
    let height = min(info.height / 2, max(1, Int((Double(info.height) * scale / 2).rounded()))) * 2
    let output = MotionAttachment.temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    try await export(url, to: output, width: width, height: height,
                     videoBitrate: min(2_000_000, 28_000_000_000 / info.durationMs),
                     audioBitrate: 128_000, maxBytes: 4 * 1024 * 1024, includeAudio: false)
    return try await MotionAttachment.attachment(output, kind: "gif")
  }

  static func export(_ source: URL, to destination: URL, width: Int, height: Int,
                     videoBitrate: Int, audioBitrate: Int, maxBytes: Int, includeAudio: Bool = true) async throws {
    try await render(source, to: destination, width: width, height: height, videoBitrate: videoBitrate,
                     audioBitrate: audioBitrate, maxBytes: maxBytes, includeAudio: includeAudio, hdr: false)
  }

  static func exportWithHDRIfAvailable(_ source: URL, to destination: URL, width: Int, height: Int,
                                       videoBitrate: Int, audioBitrate: Int, maxBytes: Int, includeHDR: Bool) async throws -> Int? {
    try await export(source, to: destination, width: width, height: height, videoBitrate: videoBitrate,
                     audioBitrate: audioBitrate, maxBytes: maxBytes)
    guard includeHDR else { return nil }
    let baseBytes = try byteCount(destination)
    // A large AVC movie is independently playable. Only append an HLG
    // rendition if the complete pair fits the existing paired-media format.
    let remaining = min(maxBytes, pairLimit) - baseBytes - 24
    guard baseBytes > 0, remaining > 0 else { return nil }
    let companion = destination.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".mp4")
    defer { try? FileManager.default.removeItem(at: companion) }
    do {
      let base = try await timeline(destination, width: width, height: height, hdr: false)
      try await render(source, to: companion, width: width, height: height, videoBitrate: videoBitrate,
                       audioBitrate: audioBitrate, maxBytes: remaining, includeAudio: true, hdr: true)
      let alternate = try await timeline(companion, width: width, height: height, hdr: true)
      let bytes = try byteCount(companion)
      try Task.checkCancellation()
      guard base == alternate, (1...remaining).contains(bytes) else { return nil }
      try append(companion, bytes: bytes, to: destination, offset: baseBytes)
      return bytes
    } catch {
      // The AVC is complete. An unavailable Main10 encoder, insufficient
      // space or incompatible output must leave that rendition usable.
      if Task.isCancelled {
        try? FileManager.default.removeItem(at: destination)
        throw CancellationError()
      }
      guard try byteCount(destination) == baseBytes else { throw error }
      return nil
    }
  }

  // Require the same orientation, duration and audible track policy. Leave
  // room for AAC priming within the node's 100 ms track-duration tolerance.
  private static func timeline(_ url: URL, width: Int, height: Int, hdr: Bool) async throws -> (CMTime, Bool) {
    let movie = asset(url)
    let duration = try await movie.load(.duration)
    guard duration.seconds > 0, duration.seconds <= 600, let video = try await enabledTrack(movie, .video)
    else { throw CocoaError(.fileReadCorruptFile) }
    let (w, h, _) = try await geometry(video)
    guard w == width, h == height else { throw CocoaError(.fileReadCorruptFile) }
    if hdr {
      guard await supportsHLG(video) else { throw CocoaError(.fileReadCorruptFile) }
    }
    let audio = try await enabledTrack(movie, .audio)
    for track in [video, audio].compactMap({ $0 }) {
      let range = try await track.load(.timeRange)
      guard abs(range.start.seconds) <= 0.05, abs(range.duration.seconds - duration.seconds) <= 0.05
      else { throw CocoaError(.fileReadCorruptFile) }
    }
    return (duration, audio != nil)
  }

  private static func append(_ companion: URL, bytes: Int, to destination: URL, offset: Int) throws {
    let input = try FileHandle(forReadingFrom: companion)
    defer { try? input.close() }
    let output = try FileHandle(forWritingTo: destination)
    defer { try? output.close() }
    guard try output.seekToEnd() == UInt64(offset) else { throw CocoaError(.fileWriteUnknown) }
    do {
      var boxSize = UInt32(24 + bytes).bigEndian
      var header = withUnsafeBytes(of: &boxSize) { Data($0) }
      header.append(contentsOf: "uuid".utf8)
      header.append(contentsOf: [0x7b, 0x49, 0x45, 0x3e, 0x79, 0x7b, 0x47, 0x04,
                                 0x89, 0x18, 0x45, 0x62, 0xac, 0x3e, 0x31, 0xf0])
      try output.write(contentsOf: header)
      var remaining = bytes
      while remaining > 0 {
        try Task.checkCancellation()
        try autoreleasepool {
          guard let data = try input.read(upToCount: min(remaining, 1024 * 1024)), !data.isEmpty
          else { throw CocoaError(.fileReadUnknown) }
          try output.write(contentsOf: data)
          remaining -= data.count
        }
      }
      try Task.checkCancellation()
    } catch {
      try output.truncate(atOffset: UInt64(offset))
      throw error
    }
  }

  private static func render(_ source: URL, to destination: URL, width: Int, height: Int,
                             videoBitrate: Int, audioBitrate: Int, maxBytes: Int, includeAudio: Bool, hdr: Bool) async throws {
    try Task.checkCancellation()
    guard source.isFileURL, destination.isFileURL,
          (2...1920).contains(width), (2...1920).contains(height), min(width, height) <= 1080,
          width % 2 == 0, height % 2 == 0, (1...6_000_000).contains(videoBitrate),
          (1...128_000).contains(audioBitrate), (1...movieLimit).contains(maxBytes)
    else { throw CocoaError(.fileReadCorruptFile) }
    let input = asset(source)
    let duration = try await input.load(.duration).seconds
    guard duration > 0, duration <= 600 else { throw CocoaError(.fileReadTooLarge) }
    guard let video = try await enabledTrack(input, .video) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let (w, h, transform) = try await geometry(video)
    if hdr {
      guard await supportsHLG(video) else { throw CocoaError(.fileReadCorruptFile) }
    }
    guard width <= w, height <= h, abs(width * h - height * w) <= w + h else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let rotated = transform.a == 0
    let encoded = CGSize(width: rotated ? height : width, height: rotated ? width : height)
    let bounds = CGRect(origin: .zero, size: encoded).applying(transform)
    let rate = try await video.load(.estimatedDataRate)
    let bitrate = rate.isFinite && rate >= 1 ? Int(min(rate, Float(videoBitrate))) : videoBitrate
    let reader = try AVAssetReader(asset: input)
    let writer = try AVAssetWriter(outputURL: destination, fileType: .mp4)
    var complete = false
    defer { if !complete { try? FileManager.default.removeItem(at: destination) } }
    let colors = hdr ? hlg : rec709
    let pixels = hdr ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    let output = AVAssetReaderTrackOutput(track: video, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: pixels,
      AVVideoColorPropertiesKey: colors,
    ])
    var compression: [String: Any] = [AVVideoAverageBitRateKey: bitrate, AVVideoAllowFrameReorderingKey: false]
    if hdr {
      compression[AVVideoProfileLevelKey] = kVTProfileLevel_HEVC_Main10_AutoLevel
      compression[kVTCompressionPropertyKey_PreserveDynamicHDRMetadata as String] = false
      compression[kVTCompressionPropertyKey_HDRMetadataInsertionMode as String] = kVTHDRMetadataInsertionMode_None
    }
    let settings: [String: Any] = [
      AVVideoCodecKey: hdr ? AVVideoCodecType.hevc : AVVideoCodecType.h264,
      AVVideoWidthKey: encoded.width, AVVideoHeightKey: encoded.height,
      AVVideoColorPropertiesKey: colors, AVVideoScalingModeKey: AVVideoScalingModeResize,
      AVVideoCompressionPropertiesKey: compression,
    ]
    guard writer.canApply(outputSettings: settings, forMediaType: .video) else { throw CocoaError(.fileWriteUnknown) }
    let sink = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    sink.transform = transform.concatenating(CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY))
    var tracks: [(AVAssetReaderOutput, AVAssetWriterInput)] = [(output, sink)]
    if includeAudio, let audio = try await enabledTrack(input, .audio),
       try await input.load(.preferredVolume) > 0, try await audio.load(.preferredVolume) > 0 {
      let samples = AVAssetReaderAudioMixOutput(audioTracks: [audio], audioSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
      let volume = try await input.load(.preferredVolume) * audio.load(.preferredVolume)
      let parameters = AVMutableAudioMixInputParameters(track: audio)
      parameters.setVolume(min(1, volume), at: .zero)
      let mix = AVMutableAudioMix()
      mix.inputParameters = [parameters]
      samples.audioMix = mix
      let aac = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVEncoderBitRateKey: audioBitrate,
        AVNumberOfChannelsKey: 2, AVSampleRateKey: 48_000,
      ])
      tracks.append((samples, aac))
    }
    for (output, sink) in tracks {
      guard reader.canAdd(output), writer.canAdd(sink) else { throw CocoaError(.fileReadCorruptFile) }
      output.alwaysCopiesSampleData = false
      reader.add(output)
      writer.add(sink)
    }
    guard reader.startReading(), writer.startWriting() else { throw CocoaError(.fileWriteUnknown) }
    writer.startSession(atSourceTime: .zero)
    defer {
      if reader.status == .reading { reader.cancelReading() }
      if writer.status == .writing { writer.cancelWriting() }
    }

    // Interleave samples using writer backpressure. Keep cancellation and
    // size checks bounded even when a long clip is picked on an old home.
    var frames = 0
    while !tracks.isEmpty {
      try Task.checkCancellation()
      guard reader.status != .failed, writer.status == .writing else { throw CocoaError(.fileWriteUnknown) }
      var progressed = false
      for i in tracks.indices.reversed() {
        let (samples, target) = tracks[i]
        guard target.isReadyForMoreMediaData else { continue }
        progressed = true
        try autoreleasepool {
          if let buffer = samples.copyNextSampleBuffer() {
            guard target.append(buffer) else { throw CocoaError(.fileWriteUnknown) }
            if samples === output {
              frames += 1
              if frames % 30 == 0 { try checkSize(destination, maxBytes) }
            }
          } else {
            target.markAsFinished()
            tracks.remove(at: i)
          }
        }
      }
      if !progressed { try await Task.sleep(nanoseconds: 5_000_000) }
    }
    guard frames > 0, reader.status == .completed else { throw CocoaError(.fileReadCorruptFile) }
    try Task.checkCancellation()
    await writer.finishWriting()
    try Task.checkCancellation()
    guard writer.status == .completed else { throw CocoaError(.fileWriteUnknown) }
    try checkSize(destination, maxBytes)
    complete = true
  }

  // URL resource values can retain the first mid-encode file size and
  // undercount a finalized movie. Read fresh attributes on each check.
  private static func byteCount(_ url: URL) throws -> Int {
    guard let size = try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int
    else { throw CocoaError(.fileReadUnknown) }
    return size
  }

  private static func checkSize(_ url: URL, _ maxBytes: Int) throws {
    guard try byteCount(url) <= maxBytes else { throw CocoaError(.fileReadTooLarge) }
  }
}
