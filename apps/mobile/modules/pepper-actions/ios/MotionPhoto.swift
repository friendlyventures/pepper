import AVFoundation
import Foundation

/// A freshly rendered SDR JPEG with a sanitized motion track. The MP4 is
/// the last item so a JPEG-only decoder can stop at the normal EOI marker.
enum MotionPhoto {
  private static let videoLimit = 4 * 1024 * 1024

  static func encode(jpeg: Data, movie: URL, maxLongEdge: Int, maxBytes: Int) async throws
    -> (data: Data, motionSize: Int) {
    try Task.checkCancellation()
    guard jpeg.starts(with: [0xff, 0xd8]), jpeg.suffix(2) == Data([0xff, 0xd9]),
          jpeg.count < maxBytes, maxBytes <= 8 * 1024 * 1024 else {
      throw CocoaError(.fileWriteUnsupportedScheme)
    }
    let target: (long: Int, short: Int, bitrate: Int)
    switch maxLongEdge {
    case 960: target = (854, 480, 1_200_000)
    case 1600: target = (1280, 720, 3_000_000)
    case 2560: target = (1920, 1080, 6_000_000)
    default: throw CocoaError(.fileWriteUnsupportedScheme)
    }
    let info = try await DraftVideo.inspect(movie)
    try await checkDuration(movie)
    let scale = min(1, Double(target.long) / Double(max(info.width, info.height)),
                       Double(target.short) / Double(min(info.width, info.height)))
    func fit(_ edge: Int) -> Int {
      min(edge / 2, max(1, Int((Double(edge) * scale / 2).rounded()))) * 2
    }
    let output = MotionAttachment.temporary("mp4")
    defer { try? FileManager.default.removeItem(at: output) }
    try await DraftVideo.export(movie, to: output, width: fit(info.width), height: fit(info.height),
                                videoBitrate: target.bitrate, audioBitrate: 128_000,
                                maxBytes: min(videoLimit, maxBytes - jpeg.count))
    // AAC framing can change the encoded duration slightly.
    try await checkDuration(output)
    try Task.checkCancellation()
    let video = try Data(contentsOf: output)
    let packet = xmp(length: video.count)
    let primary = try primaryImage(jpeg)
    let total = primary.count + packet.count + 6 + video.count
    guard !video.isEmpty, video.count <= videoLimit, total <= maxBytes else {
      throw CocoaError(.fileReadTooLarge)
    }
    var data = Data(capacity: total)
    data.append(contentsOf: [0xff, 0xd8, 0xff, 0xe1])
    let length = packet.count + 2
    data.append(contentsOf: [UInt8(length >> 8), UInt8(length & 255)])
    data.append(packet)
    data.append(primary)
    data.append(video)
    return (data, video.count)
  }

  // Even for new pixels ImageIO emits default EXIF (APP1) and Photoshop
  // (APP13) tags. Remove them on marker boundaries, never in scan data.
  private static func primaryImage(_ jpeg: Data) throws -> Data {
    var body = Data()
    var i = 2
    while i + 4 <= jpeg.count, jpeg[i] == 0xff {
      let tag = jpeg[i + 1]
      let length = Int(jpeg[i + 2]) * 256 + Int(jpeg[i + 3])
      let end = i + 2 + length
      guard length >= 2, end <= jpeg.count else { break }
      if tag == 0xda {
        body.append(jpeg[i...])
        guard body.range(of: Data([0xff, 0xe1])) == nil else { break }
        return body
      }
      if tag != 0xe1 && tag != 0xed { body.append(jpeg[i..<end]) }
      i = end
    }
    throw CocoaError(.fileReadCorruptFile)
  }

  private static func checkDuration(_ url: URL) async throws {
    let duration = try await DraftVideo.asset(url).load(.duration)
    guard duration.isNumeric, duration > .zero, duration <= CMTime(value: 4, timescale: 1) else {
      throw CocoaError(.fileReadTooLarge)
    }
  }

  // Android Motion Photo v1. No inferred key frame time when PhotoKit
  // doesn't expose a presentation timestamp for the rendered pair.
  private static func xmp(length: Int) -> Data {
    let xml = """
    <x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\
    <rdf:Description xmlns:Camera="http://ns.google.com/photos/1.0/camera/" \
    xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/" \
    Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="-1">\
    <Container:Directory><rdf:Seq>\
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Padding="0"/></rdf:li>\
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="\(length)"/></rdf:li>\
    </rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>
    """
    return Data(("http://ns.adobe.com/xap/1.0/\0" + xml).utf8)
  }
}
