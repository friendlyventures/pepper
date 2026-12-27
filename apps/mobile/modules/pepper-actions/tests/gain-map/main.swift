// swiftc ios/DraftPhoto.swift tests/gain-map/main.swift -o /tmp/pepper-gain-map
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Exercise real ImageIO compression and both paths through the recipient decoder.
// Orientation 6 means the landscape raster must become a portrait without EXIF.
@available(macOS 15, iOS 18, *)
func checkAdaptiveJPEG() throws {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
  defer { try? FileManager.default.removeItem(at: url) }
  let flags = CGBitmapInfo.byteOrder16Little.rawValue | CGBitmapInfo.floatComponents.rawValue |
    CGImageAlphaInfo.noneSkipLast.rawValue
  let canvas = CGContext(data: nil, width: 3000, height: 1000, bitsPerComponent: 16,
                         bytesPerRow: 3000 * 8, space: CGColorSpace(name: CGColorSpace.extendedLinearSRGB)!,
                         bitmapInfo: flags)!
  for x in 0..<3000 {
    let luminance = 4 * CGFloat(x) / 2999
    canvas.setFillColor(red: luminance, green: luminance, blue: luminance, alpha: 1)
    canvas.fill(CGRect(x: x, y: 0, width: 1, height: 1000))
  }
  let input = CGImageCreateCopyWithContentHeadroom(4, canvas.makeImage()!)!
  let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
  let settings: [CFString: Any] = [
    kCGImageDestinationEncodeRequest: kCGImageDestinationEncodeToISOGainmap,
    kCGImageDestinationEncodeRequestOptions: [kCGImageDestinationEncodeBaseIsSDR: true],
    kCGImagePropertyOrientation: 6,
    kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "PRIVATE-CAMERA"],
    kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 12.34, kCGImagePropertyGPSLatitudeRef: "N"],
  ]
  CGImageDestinationAddImage(destination, input, settings as CFDictionary)
  precondition(CGImageDestinationFinalize(destination))
  let source = try DraftPhoto.inspect(url)
  let original = try Data(contentsOf: url)
  precondition(source.hdr && source.width == 1000 && source.height == 3000)
  precondition(original.range(of: Data("PRIVATE-CAMERA".utf8)) != nil)

  let hdr: [CFString: Any] = [kCGImageSourceDecodeRequest: kCGImageSourceDecodeToHDR,
                             kCGImageSourceShouldAllowFloat: true]
  for edge in [1600, 2560] {
    let result = try DraftPhoto.export(url, maxLongEdge: edge, jpegQuality: 0.92, maxBytes: 8 * 1024 * 1024)
    let encoded = CGImageSourceCreateWithData(result.data as CFData, nil)!
    let props = CGImageSourceCopyPropertiesAtIndex(encoded, 0, nil) as! [CFString: Any]
    precondition(props[kCGImagePropertyGPSDictionary] == nil)
    precondition(result.data.range(of: Data("PRIVATE-CAMERA".utf8)) == nil)
    let sdr = CGImageSourceCreateImageAtIndex(encoded, 0, nil)!
    let expanded = CGImageSourceCreateImageAtIndex(encoded, 0, hdr as CFDictionary)!
    precondition(sdr.width == result.width && sdr.height == result.height)
    precondition(abs(3 * sdr.width - edge) <= 3 && sdr.height == edge)
    precondition(sdr.contentHeadroom == 1)
    precondition(edge == 2560 ? expanded.contentHeadroom > 1 : expanded.contentHeadroom == 1)
  }
}

if #available(macOS 15, iOS 18, *) { try checkAdaptiveJPEG() }
