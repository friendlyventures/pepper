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
          let pcm = AVAudioPCMBuffer(pcmFormat: format,
                                    frameCapacity: AVAudioFrameCount(min(file.length, Int64(rate * seconds)))) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    try file.read(into: pcm, frameCount: pcm.frameCapacity)
    guard let samples = pcm.int16ChannelData, pcm.frameLength >= 8 else { throw CocoaError(.fileReadCorruptFile) }
    let count = Int(pcm.frameLength) * 2
    var bytes = header(count)
    bytes.append(Data(bytes: samples[0], count: count))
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
