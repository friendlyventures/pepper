import CoreMedia
import Foundation
import Network

// The only shared resource is a short-lived UNIX socket in a dedicated App
// Group. This target never receives a call ID, a key or a network address.
enum BroadcastPipe {
  static let bundleID = "com.friendlyventures.pepper.broadcast"
  static let start: UInt8 = 1, refresh: UInt8 = 2, heartbeat: UInt8 = 3
  // Private, same-build app ↔ extension only. One distinct control byte
  // per known profile. No screen source or route can be chosen over IPC.
  static let qualityBase: UInt8 = 4
  static let headerSize = 17
  static var directory: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + bundleID)
  }

  static func endpoint(_ url: URL) -> NWEndpoint? {
    let path = url.path
    guard path.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path) else { return nil }
    return .unix(path: path)
  }

  static func encode(_ frame: AppleVideoEncoder.Frame, fast: Bool, overloaded: Bool) -> Data {
    var data = Data(capacity: headerSize + frame.bytes.count)
    func append<T: FixedWidthInteger>(_ x: T) {
      withUnsafeBytes(of: x.bigEndian) { data.append(contentsOf: $0) }
    }
    append(UInt32(frame.bytes.count))
    append(UInt16(frame.width))
    append(UInt16(frame.height))
    append(frame.pts.convertScale(1_000_000, method: .default).value)
    data.append((frame.idr ? 1 : 0) | (fast ? 2 : 0) | (overloaded ? 4 : 0))
    data.append(frame.bytes)
    return data
  }

  struct Header {
    let length, width, height: Int
    let timestamp: Int64
    let idr, fast, overloaded: Bool

    init?(_ data: Data) {
      guard data.count == headerSize else { return nil }
      func read<T: FixedWidthInteger>(_ offset: Int, _: T.Type) -> T {
        data.withUnsafeBytes { T(bigEndian: $0.loadUnaligned(fromByteOffset: offset, as: T.self)) }
      }
      length = Int(read(0, UInt32.self))
      width = Int(read(4, UInt16.self))
      height = Int(read(6, UInt16.self))
      timestamp = read(8, Int64.self)
      let flag = read(16, UInt8.self)
      idr = flag & 1 != 0
      fast = flag & 2 != 0
      overloaded = flag & 4 != 0
      guard flag <= 7, timestamp >= 0, length > 0, length <= VideoAnnexB.limit,
            width.isMultiple(of: 2), height.isMultiple(of: 2),
            min(width, height) >= 16, min(width, height) <= 1080, max(width, height) <= 1920 else { return nil }
    }

    func frame(_ bytes: Data) -> AppleVideoEncoder.Frame {
      .init(bytes: bytes, pts: CMTime(value: timestamp, timescale: 1_000_000),
            idr: idr, width: width, height: height, hardwareAccelerated: nil)
    }
  }
}
