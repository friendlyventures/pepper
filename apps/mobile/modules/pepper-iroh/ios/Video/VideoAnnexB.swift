import CoreMedia
import Foundation

// One complete H.264 picture per packet. VideoToolbox uses AVCC lengths;
// the wire uses Annex B start codes, with the parameter sets on every IDR.
enum VideoAnnexB {
  static let limit = 512 * 1024
  private static let prefix: [UInt8] = [0, 0, 0, 1]

  static func encode(_ sample: CMSampleBuffer) -> (bytes: Data, idr: Bool)? {
    guard let block = sample.dataBuffer, let format = sample.formatDescription else { return nil }
    let count = CMBlockBufferGetDataLength(block)
    guard count > 4, count <= limit else { return nil }
    var sets = 0, header: Int32 = 0
    guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0,
      parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &sets,
      nalUnitHeaderLengthOut: &header) == noErr, header == 4 else { return nil }
    var bytes = Data(count: count)
    var idr = false
    let valid = bytes.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> Bool in
      guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count,
                                      destination: raw.baseAddress!) == noErr else { return false }
      var cursor = 0
      while cursor < count {
        guard count - cursor > 4 else { return false }
        let length = Int(UInt32(bigEndian: raw.loadUnaligned(fromByteOffset: cursor, as: UInt32.self)))
        guard length > 0, length <= count - cursor - 4 else { return false }
        if raw[cursor + 4] & 31 == 5 { idr = true }
        raw.storeBytes(of: UInt32(1).bigEndian, toByteOffset: cursor, as: UInt32.self)
        cursor += length + 4
      }
      return true
    }
    guard valid else { return nil }
    if !idr { return (bytes, false) }
    guard sets >= 2 else { return nil }
    var packet = Data()
    for i in 0..<sets {
      var address: UnsafePointer<UInt8>?
      var length = 0
      guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: i,
        parameterSetPointerOut: &address, parameterSetSizeOut: &length, parameterSetCountOut: nil,
        nalUnitHeaderLengthOut: nil) == noErr, let address, length > 0,
        packet.count + 4 + length + count <= limit else { return nil }
      packet.append(contentsOf: prefix)
      packet.append(address, count: length)
    }
    packet.append(bytes)
    return (packet, true)
  }

  struct Picture {
    let bytes: Data
    let format: CMVideoFormatDescription? // present on IDR only

    func sample(using format: CMVideoFormatDescription, pts: CMTime) -> CMSampleBuffer? {
      var block: CMBlockBuffer?
      guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: bytes.count,
        blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: bytes.count,
        flags: 0, blockBufferOut: &block) == noErr, let block,
        bytes.withUnsafeBytes({ raw in
          CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: block,
                                        offsetIntoDestination: 0, dataLength: raw.count)
        }) == noErr else { return nil }
      var sample: CMSampleBuffer?
      var size = bytes.count
      var time = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: pts, decodeTimeStamp: .invalid)
      guard CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format,
        sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &time, sampleSizeEntryCount: 1,
        sampleSizeArray: &size, sampleBufferOut: &sample) == noErr else { return nil }
      return sample
    }
  }

  static func decode(_ packet: Data) -> Picture? {
    guard !packet.isEmpty, packet.count <= limit else { return nil }
    return packet.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Picture? in
      let bytes = raw.bindMemory(to: UInt8.self)
      var start = 0, zeros = 0, units = 0
      var sps: Range<Int>?, pps: Range<Int>?
      var idr = false, delta = false
      var payload = Data()
      payload.reserveCapacity(bytes.count)

      func append(until end: Int) -> Bool {
        guard start < end, units < 256, bytes[start] & 0x80 == 0 else { return false }
        units += 1
        switch bytes[start] & 31 {
        case 7: sps = start..<end
        case 8: pps = start..<end
        case 5: idr = true
        case 1: delta = true
        case 6, 9, 12: return true // SEI, delimiter, filler
        default: return false
        }
        if bytes[start] & 31 == 1 || bytes[start] & 31 == 5 {
          var length = UInt32(end - start).bigEndian
          withUnsafeBytes(of: &length) { payload.append(contentsOf: $0) }
          payload.append(bytes.baseAddress! + start, count: end - start)
        }
        return true
      }

      // Accept both three- and four-byte prefixes, including trailing zero padding.
      for index in bytes.indices {
        if bytes[index] == 0 { zeros += 1; continue }
        if bytes[index] == 1 && zeros >= 2 {
          guard start == 0 ? index == zeros : append(until: index - zeros) else { return nil }
          start = index + 1
        }
        zeros = 0
      }
      guard start != 0, append(until: bytes.count - zeros), idr != delta else { return nil }
      if !idr {
        guard sps == nil, pps == nil else { return nil }
        return Picture(bytes: payload, format: nil)
      }
      guard let sps, let pps, let base = bytes.baseAddress else { return nil }
      var format: CMVideoFormatDescription?
      guard CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: 2,
        parameterSetPointers: [base + sps.lowerBound, base + pps.lowerBound],
        parameterSetSizes: [sps.count, pps.count], nalUnitHeaderLength: 4,
        formatDescriptionOut: &format) == noErr, let format else { return nil }
      return Picture(bytes: payload, format: format)
    }
  }
}
