import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Decode only a thumbnail, orient it, and encode fresh pixels. Never copy
// GPS, camera or other metadata from the picker or pasteboard.
enum PhotoJPEG {
  private static let maxBytes = 384 * 1024

  static func encode(url: URL) -> [String: Any]? {
    guard url.isFileURL else { return nil }
    return encode(CGImageSourceCreateWithURL(url as CFURL, nil))
  }

  static func encode(data: Data) -> [String: Any]? {
    encode(CGImageSourceCreateWithData(data as CFData, nil))
  }

  static func encode(_ source: CGImageSource?) -> [String: Any]? {
    guard let source, CGImageSourceGetCount(source) > 0 else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 1600,
    ]
    guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }

    // The legacy "jpeg" slot also carries PNG. An alpha channel alone
    // doesn't imply transparency (e.g. most full-screen screenshots).
    let alpha = ![CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(decoded.alphaInfo)
    var png = false
    var edge = max(decoded.width, decoded.height)
    while edge > 0 {
      let scale = min(1, CGFloat(edge) / CGFloat(max(decoded.width, decoded.height)))
      let w = max(1, Int((CGFloat(decoded.width) * scale).rounded()))
      let h = max(1, Int((CGFloat(decoded.height) * scale).rounded()))
      guard let canvas = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                   bytesPerRow: w * 4, space: space,
                                   bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue |
                                     (alpha ? CGImageAlphaInfo.premultipliedLast : .noneSkipLast).rawValue)
      else { return nil }
      let frame = CGRect(x: 0, y: 0, width: w, height: h)
      canvas.setBlendMode(.copy)
      canvas.interpolationQuality = .high
      canvas.draw(decoded, in: frame)
      if alpha && !png {
        guard let pixels = canvas.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        png = stride(from: 3, to: w * h * 4, by: 4).contains { pixels[$0] != 255 }
      }
      guard let image = canvas.makeImage() else { return nil }
      let type: UTType = png ? .png : .jpeg
      for quality in png ? [1.0] : [0.84, 0.65] {
        let bytes = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
        else { return nil }
        let options = png ? nil : [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
        CGImageDestinationAddImage(target, image, options)
        guard CGImageDestinationFinalize(target) else { return nil }
        if bytes.length <= maxBytes {
          return ["width": w, "height": h, "jpeg": bytes.base64EncodedString()]
        }
        if png {
          // PNG is lossless. Estimate the next pixel budget from the encoded size.
          edge = Int(Double(edge) * sqrt(Double(maxBytes) / Double(bytes.length)) * 0.95)
        }
      }
      if !png { edge = edge > 1024 ? 1024 : edge > 640 ? 640 : 0 }
    }
    return nil
  }
}
