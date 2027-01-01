import AVFoundation

enum VoiceWave {
  static let rate = 16_000
  static let seconds = 120
  static let settings: [String: Any] = [
    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate,
    AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
  ]

  private static func header(_ count: Int) -> Data {
    var data = Data("RIFF".utf8)
    func append(_ n: Int) {
      withUnsafeBytes(of: UInt32(n).littleEndian) { data.append(contentsOf: $0) }
    }
    append(count + 36)
    data.append(contentsOf: "WAVEfmt ".utf8)
    append(16)
    data.append(contentsOf: [1, 0, 1, 0])
    append(rate)
    append(rate * 2)
    data.append(contentsOf: [2, 0, 16, 0])
    data.append(contentsOf: "data".utf8)
    append(count)
    return data
  }

  // Extract only the recorded samples. AVAudioRecorder can insert extra
  // container chunks that aren't part of the cross-platform wire format.
  static func encode(_ url: URL) throws -> Data {
    let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatInt16, interleaved: true)
    let format = file.processingFormat
    guard format.sampleRate == Double(rate), format.channelCount == 1, file.length >= 8,
          let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096),
          let samples = pcm.int16ChannelData else {
      throw CocoaError(.fileReadCorruptFile)
    }
    // A single read can stop at a packet boundary even with PCM left in
    // the file. Drain the final partial block so the last word isn't cut off.
    var remaining = AVAudioFrameCount(min(file.length, Int64(rate * seconds)))
    var bytes = header(Int(remaining) * 2)
    bytes.reserveCapacity(44 + Int(remaining) * 2)
    while remaining > 0 {
      try file.read(into: pcm, frameCount: min(remaining, pcm.frameCapacity))
      guard pcm.frameLength > 0 else { throw CocoaError(.fileReadCorruptFile) }
      bytes.append(UnsafeBufferPointer(start: samples[0], count: Int(pcm.frameLength)))
      remaining -= pcm.frameLength
    }
    return bytes
  }

  static func decode(_ encoded: String) throws -> Data {
    guard encoded.utf8.count <= (rate * seconds * 2 + 46) / 3 * 4,
          let bytes = Data(base64Encoded: encoded), bytes.count >= 60,
          bytes.count.isMultiple(of: 2), bytes.starts(with: header(bytes.count - 44)) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    return bytes
  }
}
