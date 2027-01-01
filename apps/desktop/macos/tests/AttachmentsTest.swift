// From apps/desktop/macos, run
// xcrun swiftc macos/Pepper/Bridge/AttachmentData.swift \
//   ../../mobile/modules/pepper-actions/ios/VoiceWave.swift tests/AttachmentsTest.swift \
//   -o /tmp/attachments-test && /tmp/attachments-test
import AVFoundation

@main
struct AttachmentsTest {
  static func main() async throws {
    let files = FileManager.default
    let directory = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try files.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? files.removeItem(at: directory) }

    // Use the recorder's format without requesting microphone access.
    let url = directory.appendingPathComponent("sample.caf")
    do {
      let file = try AVAudioFile(forWriting: url, settings: VoiceWave.settings,
                                 commonFormat: .pcmFormatInt16, interleaved: true)
      let pcm = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16_000)!
      pcm.frameLength = pcm.frameCapacity
      for i in 0..<16_000 { pcm.int16ChannelData![0][i] = Int16(i) }
      try file.write(from: pcm)
    }
    let wave = try VoiceWave.encode(url)
    precondition(wave.count == 32_044)
    precondition(wave[36..<44] == Data("data\u{00}\u{7d}\u{00}\u{00}".utf8))
    precondition(wave[44..<50] == Data([0, 0, 1, 0, 2, 0]))
    let valid = try VoiceWave.decode(wave.base64EncodedString())
    let player = try AVAudioPlayer(data: valid)
    precondition(abs(player.duration - 1) < 0.001)
    precondition((try? VoiceWave.decode(wave.dropLast(2).base64EncodedString())) == nil)

    // A CAF read can end at a packet boundary. The short final block must
    // survive, including the last audible sample before Stop.
    let tailURL = directory.appendingPathComponent("tail.caf")
    let frames: AVAudioFrameCount = 71_278
    do {
      let file = try AVAudioFile(forWriting: tailURL, settings: VoiceWave.settings,
                                 commonFormat: .pcmFormatInt16, interleaved: true)
      let pcm = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames)!
      pcm.frameLength = frames
      for i in 0..<Int(frames) { pcm.int16ChannelData![0][i] = i == Int(frames) - 1 ? 0x1234 : 0 }
      try file.write(from: pcm)
    }
    let complete = try VoiceWave.encode(tailURL)
    precondition(complete.count == 44 + Int(frames) * 2)
    precondition(complete.suffix(2) == Data([0x34, 0x12]))

    let output = directory.appendingPathComponent("download.dat")
    let data = Data(repeating: 0xaa, count: AttachmentData.maxSize)
    try AttachmentData.save(data.base64EncodedString(), size: data.count, to: output)
    let read = try AttachmentData.pick(output)
    precondition(read == data)
    try AttachmentData.save(wave.base64EncodedString(), size: wave.count, to: output)
    let replaced = try AttachmentData.pick(output)
    precondition(replaced == wave)
    let metadata = try output.resourceValues(forKeys: [.quarantinePropertiesKey])
    precondition(metadata.quarantineProperties != nil)
    let original = data + Data([0x7b])
    try original.write(to: output)
    precondition((try? AttachmentData.pick(output)) == nil)
    let link = directory.appendingPathComponent("link")
    try files.createSymbolicLink(at: link, withDestinationURL: url)
    precondition((try? AttachmentData.pick(link)) == nil)

    // A staged upload must survive a restart and changes to its source.
    let store = LargeFileStore(testFolder: directory)
    let rejected = try? await store.stage(output, large: false)
    precondition(rejected == nil)
    let staged = try await store.stage(output, large: true)
    guard let id = staged["localFileId"] as? String else { fatalError("Missing upload handle") }
    precondition(staged["jpeg"] as? String == "")
    try wave.write(to: output)
    let reopened = LargeFileStore(testFolder: directory)
    let first = try await reopened.read(id, offset: 0, length: LargeFileStore.chunk)
    let aborted = try await reopened.begin(to: output, size: original.count)
    try await reopened.write(aborted, offset: 0, data: first)
    do {
      try await reopened.write(aborted, offset: 0, data: first)
      fatalError("Out-of-order write")
    } catch {}
    await reopened.abort(aborted)
    let untouched = try Data(contentsOf: output)
    precondition(untouched == wave)

    let download = try await reopened.begin(to: output, size: original.count)
    for offset in stride(from: 0, to: original.count, by: LargeFileStore.chunk) {
      let length = min(LargeFileStore.chunk, original.count - offset)
      let chunk = try await reopened.read(id, offset: offset, length: length)
      try await reopened.write(download, offset: offset, data: chunk)
    }
    try await reopened.finish(download)
    let restored = try Data(contentsOf: output)
    precondition(restored == original)
    let quarantine = try output.resourceValues(forKeys: [.quarantinePropertiesKey])
    precondition(quarantine.quarantineProperties != nil)
    try await reopened.release(id)
    let removed = try? await reopened.read(id, offset: 0, length: LargeFileStore.chunk)
    precondition(removed == nil)

    // Exercise the final 64-bit offset without writing a 4 GiB fixture in CI.
    let upper = directory.appendingPathComponent("OutgoingFiles").appendingPathComponent(id)
    let end = UInt64(1) << 32
    try Data().write(to: upper)
    let sparse = try FileHandle(forWritingTo: upper)
    try sparse.seek(toOffset: end - 1)
    try sparse.write(contentsOf: Data([0xf3]))
    let tail = try await reopened.read(id, offset: Int(end) - LargeFileStore.chunk, length: LargeFileStore.chunk)
    precondition(Data(base64Encoded: tail)?.last == 0xf3)
    try sparse.truncate(atOffset: end + 1)
    try sparse.close()
    let oversized = try? await reopened.stage(upper, large: true)
    precondition(oversized == nil)
  }
}
