import Foundation
import ImageIO
import UniformTypeIdentifiers

// Do all image processing in the app, never in the extension. Writing the
// complete snapshot atomically also removes thumbnails of unpinned people.
enum WidgetSnapshot {
  private struct Input: Decodable {
    let pins: [WidgetPin]
  }

  static func clear(_ file: URL) throws {
    do {
      try FileManager.default.removeItem(at: file)
    } catch CocoaError.fileNoSuchFile {
      // Eviction can remove the disk cache while WidgetKit keeps a timeline.
    }
  }

  static func replace(_ json: String, at file: URL) throws -> Bool {
    let pins = try json.isEmpty ? [] : JSONDecoder().decode(Input.self, from: Data(json.utf8)).pins
    if pins.isEmpty {
      try clear(file)
      return true
    }

    guard pins.count <= 4, Set(pins.map(\.key)).count == pins.count else { throw CocoaError(.fileReadCorruptFile) }
    let snapshot = try pins.map { pin in
      guard pin.key.utf8.count == 64, pin.key.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
      else { throw CocoaError(.fileReadCorruptFile) }
      return WidgetPin(key: pin.key, name: String(pin.name.prefix(40)), initials: String(pin.initials.prefix(2)),
                       color: pin.color, photo: pin.photo.flatMap(thumbnail))
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try encoder.encode(snapshot)
    if (try? Data(contentsOf: file)) == data { return false }
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: file, options: [.atomic, .completeFileProtection])
    return true
  }

  private static func thumbnail(_ data: Data) -> Data? {
    let result = NSMutableData()
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 160
          ] as CFDictionary),
          let destination = CGImageDestinationCreateWithData(result, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return result as Data
  }
}
