import AVFoundation

private enum VoiceError: Error { case unavailable }

final class VoiceMessages: NSObject, AVAudioPlayerDelegate {
  private let session = AVAudioSession.sharedInstance()
  private var savedSession: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var recorder: AVAudioRecorder?
  private var player: AVAudioPlayer?
  private var onEnd: (() -> Void)?

  private func activate(_ category: AVAudioSession.Category) throws {
    guard savedSession == nil else { throw VoiceError.unavailable }
    savedSession = (session.category, session.mode, session.categoryOptions)
    try session.setCategory(category, mode: .default)
    try session.setActive(true)
  }

  private func deactivate() {
    guard let savedSession else { return }
    self.savedSession = nil
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    try? session.setCategory(savedSession.0, mode: savedSession.1, options: savedSession.2)
  }

  func start() throws {
    guard recorder == nil else { throw VoiceError.unavailable }
    stopPlayback()
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).wav")
    do {
      try activate(.record)
      let recorder = try AVAudioRecorder(url: url, settings: VoiceWave.settings)
      guard recorder.record(forDuration: Double(VoiceWave.seconds)) else { throw VoiceError.unavailable }
      self.recorder = recorder
    } catch {
      try? FileManager.default.removeItem(at: url)
      deactivate()
      throw error
    }
  }

  private func stop() -> URL? {
    guard let recorder else { return nil }
    recorder.stop()
    self.recorder = nil
    deactivate()
    return recorder.url
  }

  func cancel() {
    if let url = stop() { try? FileManager.default.removeItem(at: url) }
  }

  func finish(_ completion: @escaping ([String: Any]?) -> Void) {
    guard let url = stop() else { completion(nil); return }
    DispatchQueue.global(qos: .userInitiated).async {
      defer { try? FileManager.default.removeItem(at: url) }
      guard let data = try? VoiceWave.encode(url) else { completion(nil); return }
      completion(["size": data.count, "durationMs": (data.count - 44 + 16) / 32,
                  "jpeg": data.base64EncodedString()])
    }
  }

  func play(_ data: Data, onEnd: @escaping () -> Void) throws {
    stopPlayback()
    guard recorder == nil else { throw VoiceError.unavailable }
    do {
      try activate(.playback)
      let player = try AVAudioPlayer(data: data, fileTypeHint: AVFileType.wav.rawValue)
      player.delegate = self
      guard player.play() else { throw VoiceError.unavailable }
      self.player = player
      self.onEnd = onEnd
    } catch {
      deactivate()
      throw error
    }
  }

  func pause() { player?.pause() }
  func resume() throws {
    guard player?.play() == true else { stopPlayback(); throw VoiceError.unavailable }
  }

  func stopPlayback() {
    guard let player else { return }
    player.stop()
    self.player = nil
    deactivate()
    onEnd?()
    onEnd = nil
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    if self.player === player { stopPlayback() }
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    if self.player === player { stopPlayback() }
  }
}
