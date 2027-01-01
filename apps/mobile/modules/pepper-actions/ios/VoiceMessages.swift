import AVFoundation

private enum VoiceError: Error { case unavailable }

final class VoiceMessages: NSObject, AVAudioPlayerDelegate, AVAudioRecorderDelegate {
  private let session = AVAudioSession.sharedInstance()
  private var savedSession: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var recorder: AVAudioRecorder?
  private var pausedAt: TimeInterval?
  private var onInterrupted: (() -> Void)?
  private var interruptedRecording: URL?
  private var player: AVAudioPlayer?
  private var onEnd: (() -> Void)?

  // PepperIroh announces a winning answer on the same main queue as
  // start/play. A queued voice-message action must not undo that transfer.
  private weak var call: AnyObject?

  override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(yieldAudio(_:)),
      name: Notification.Name("com.pepper.call.claimAudio"), object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(audioChange(_:)),
      name: AVAudioSession.interruptionNotification, object: session)
    NotificationCenter.default.addObserver(self, selector: #selector(audioChange(_:)),
      name: AVAudioSession.routeChangeNotification, object: session)
  }

  @objc private func audioChange(_ event: Notification) {
    let info = event.userInfo
    guard info?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue ||
          info?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
    else { return }
    // Route changes arrive on a background thread. Don't let an unplugged
    // headset move a private message to the speaker, or restart capture.
    DispatchQueue.main.async { [weak self] in
      self?.stopPlayback()
      self?.interruptRecording()
    }
  }

  private func interruptRecording() {
    let notify = onInterrupted
    if let url = stop() {
      interruptedRecording = url
      notify?()
    }
  }

  @objc private func yieldAudio(_ event: Notification) {
    call = event.object as AnyObject?
    // CallKit may win before React's prepareCallAudio finishes the
    // voice note. Stop capture now and leave its file for that one stop.
    suspend()
  }

  // Both a call claim and leaving the foreground stop the microphone now.
  // Keep one pending recording for JS to request as an unsent draft.
  func suspend() {
    if let url = stop() { interruptedRecording = url }
    stopPlayback()
  }

  private func activate(_ category: AVAudioSession.Category) throws {
    guard call == nil, session.mode != .voiceChat, savedSession == nil else { throw VoiceError.unavailable }
    savedSession = (session.category, session.mode, session.categoryOptions)
    try session.setCategory(category, mode: .default)
    try session.setActive(true)
  }

  private func deactivate() {
    guard let savedSession else { return }
    self.savedSession = nil
    guard session.mode == .default, session.category == .record || session.category == .playback else { return }
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    try? session.setCategory(savedSession.0, mode: savedSession.1, options: savedSession.2)
  }

  func start(onInterrupted: @escaping () -> Void) throws {
    guard recorder == nil else { throw VoiceError.unavailable }
    stopPlayback()
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).wav")
    do {
      try activate(.record)
      let recorder = try AVAudioRecorder(url: url, settings: VoiceWave.settings)
      recorder.delegate = self
      recorder.isMeteringEnabled = true
      guard recorder.record(forDuration: Double(VoiceWave.seconds)) else { throw VoiceError.unavailable }
      discardInterrupted()
      self.recorder = recorder
      self.onInterrupted = onInterrupted
    } catch {
      try? FileManager.default.removeItem(at: url)
      deactivate()
      throw error
    }
  }

  func recordingLevel() -> Double {
    guard let recorder, recorder.isRecording else { return 0 }
    recorder.updateMeters()
    return min(1, max(0, (Double(recorder.averagePower(forChannel: 0)) + 60) / 60))
  }

  func pauseRecording() throws {
    guard let recorder, recorder.isRecording else { throw VoiceError.unavailable }
    // currentTime is only valid while recording. Save the cumulative
    // position before pausing, so pauses never reset the recording budget.
    pausedAt = recorder.currentTime
    recorder.pause()
  }

  func resumeRecording() throws {
    guard let recorder, let pausedAt, call == nil, session.category == .record,
          session.mode == .default else { throw VoiceError.unavailable }
    let remaining = Double(VoiceWave.seconds) - pausedAt
    guard remaining > 0, recorder.record(forDuration: remaining) else { throw VoiceError.unavailable }
    self.pausedAt = nil
  }

  private func stop() -> URL? {
    guard let recorder else { return nil }
    self.recorder = nil
    onInterrupted = nil
    pausedAt = nil
    recorder.stop()
    deactivate()
    return recorder.url
  }

  func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
    if self.recorder === recorder { interruptRecording() }
  }

  func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
    if self.recorder === recorder { interruptRecording() }
  }

  private func discardInterrupted() {
    if let url = interruptedRecording { try? FileManager.default.removeItem(at: url) }
    interruptedRecording = nil
  }

  func cancel() {
    if let url = stop() { try? FileManager.default.removeItem(at: url) }
    discardInterrupted()
  }

  func finish(_ completion: @escaping ([String: Any]?) -> Void) {
    guard let url = stop() ?? interruptedRecording else { completion(nil); return }
    interruptedRecording = nil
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
      player.enableRate = true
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

  func playbackPosition() -> Double {
    guard let player else { return -1 }
    return player.currentTime * 1_000
  }

  func seekPlayback(_ milliseconds: Double) throws {
    guard let player, milliseconds.isFinite else { throw VoiceError.unavailable }
    // Seeking exactly to duration can restart playback from the beginning.
    player.currentTime = max(0, min(milliseconds / 1_000, player.duration - 0.001))
  }

  func setPlaybackRate(_ rate: Double) throws {
    guard let player, [1, 1.25, 1.5, 2].contains(rate) else { throw VoiceError.unavailable }
    player.rate = Float(rate)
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
