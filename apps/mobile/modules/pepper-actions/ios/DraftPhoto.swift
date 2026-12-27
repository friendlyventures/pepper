import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The bounded composer thumbnail is never used as the source for a send.
/// Render into fresh pixels so the selected resource's EXIF, GPS, edit history,
/// depth data and Live Photo identifiers do not travel with the message.
enum DraftPhoto {
  private typealias Info = (width: Int, height: Int, alpha: Bool, hdr: Bool)

  static func inspect(_ url: URL) throws -> (width: Int, height: Int, alpha: Bool, hdr: Bool) {
    try properties(open(url))
  }

  private static func open(_ url: URL) throws -> CGImageSource {
    guard url.isFileURL, let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          CGImageSourceGetCount(source) > 0 else { throw CocoaError(.fileReadCorruptFile) }
    return source
  }

  private static func properties(_ source: CGImageSource) throws -> Info {
    guard let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
          (1...65535).contains(w), (1...65535).contains(h), w * h <= 160_000_000 else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let swap = (5...8).contains(info[kCGImagePropertyOrientation] as? Int ?? 1)
    let alpha = info[kCGImagePropertyHasAlpha] as? Bool ?? false
    var hdr = false
    if #available(iOS 18, macOS 15, *) {
      hdr = gainMap(source, kCGImageAuxiliaryDataTypeISOGainMap)
        || gainMap(source, kCGImageAuxiliaryDataTypeHDRGainMap)
    }
    return (swap ? h : w, swap ? w : h, alpha, hdr)
  }

  private static func gainMap(_ source: CGImageSource, _ type: CFString) -> Bool {
    CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, 0, type) != nil
  }

  static func export(_ url: URL, maxLongEdge: Int, jpegQuality: Double, maxBytes: Int, allowGainMap: Bool = true) throws
    -> (data: Data, width: Int, height: Int, png: Bool) {
    guard (1...2560).contains(maxLongEdge), (0...1).contains(jpegQuality) else {
      throw CocoaError(.fileWriteUnknown)
    }
    let source = try open(url)
    let info = try properties(source)
    let edge = min(maxLongEdge, max(info.width, info.height))
    var decode: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: edge,
    ]
    let options: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: jpegQuality]

    if #available(iOS 18, macOS 15, *), allowGainMap, info.hdr, !info.alpha, maxLongEdge == 2560 {
      // Use ImageIO to regenerate an ISO gain map with a standard JPEG base.
      // Do not copy auxiliary payloads supplied by a camera or pasteboard.
      decode[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToHDR
      decode[kCGImageSourceShouldAllowFloat] = true
      if let hdr = CGImageSourceCreateThumbnailAtIndex(source, 0, decode as CFDictionary),
         max(hdr.width, hdr.height) == edge,
         hdr.contentHeadroom.isFinite, hdr.contentHeadroom > 1,
         let data = try? hdrJPEG(hdr, options) {
        guard data.count <= maxBytes else { throw CocoaError(.fileReadTooLarge) }
        return (data, hdr.width, hdr.height, false)
      }
      decode.removeValue(forKey: kCGImageSourceShouldAllowFloat)
    }

    if #available(iOS 17, macOS 14, *) {
      decode[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToSDR
    }
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, decode as CFDictionary),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { throw CocoaError(.fileReadCorruptFile) }
    let w = image.width, h = image.height
    let hasAlpha = ![CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
    let bitmap = CGBitmapInfo.byteOrder32Big.rawValue |
      (hasAlpha ? CGImageAlphaInfo.premultipliedLast : .noneSkipLast).rawValue
    guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: 4 * w, space: space, bitmapInfo: bitmap),
          let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { throw CocoaError(.fileWriteUnknown) }
    context.setBlendMode(.copy)
    context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    let png = hasAlpha && stride(from: 3, to: w * h * 4, by: 4).contains { pixels[$0] != 255 }
    guard let rendered = context.makeImage() else { throw CocoaError(.fileWriteUnknown) }
    let data = try encode(rendered, png ? .png : .jpeg, png ? [:] : options)
    guard data.count <= maxBytes else { throw CocoaError(.fileReadTooLarge) }
    return (data, w, h, png)
  }

  private static func encode(_ image: CGImage, _ type: UTType, _ options: [CFString: Any]) throws -> Data {
    let output = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil)
    else { throw CocoaError(.fileWriteUnknown) }
    CGImageDestinationAddImage(target, image, options as CFDictionary)
    guard CGImageDestinationFinalize(target) else { throw CocoaError(.fileWriteUnknown) }
    return output as Data
  }

  @available(iOS 18, macOS 15, *)
  private static func hdrJPEG(_ image: CGImage, _ options: [CFString: Any]) throws -> Data {
    var settings = options
    settings[kCGImageDestinationEncodeRequest] = kCGImageDestinationEncodeToISOGainmap
    settings[kCGImageDestinationEncodeRequestOptions] = [kCGImageDestinationEncodeBaseIsSDR: true]
    let data = try encode(image, .jpeg, settings)
    // A successful encode can still be SDR-only. Check the primary image and
    // independently expand a small sample, without retaining a second HDR raster.
    let sample: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: 128,
      kCGImageSourceDecodeRequest: kCGImageSourceDecodeToHDR,
      kCGImageSourceShouldAllowFloat: true,
    ]
    guard let check = CGImageSourceCreateWithData(data as CFData, nil),
          gainMap(check, kCGImageAuxiliaryDataTypeISOGainMap),
          let sdr = CGImageSourceCreateImageAtIndex(check, 0, nil),
          sdr.width == image.width, sdr.height == image.height, sdr.contentHeadroom == 1,
          let expanded = CGImageSourceCreateThumbnailAtIndex(check, 0, sample as CFDictionary),
          expanded.contentHeadroom.isFinite, expanded.contentHeadroom > 1 else {
      throw CocoaError(.fileWriteUnknown)
    }
    return data
  }
}
