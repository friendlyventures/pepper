import AVFAudio
import Speech

// SpeechAnalyzer's two local models only. Use an installed locale, never
// request an asset installation or fall back to server-based recognition.
enum VoiceTranscript {
  static func available() async -> Bool {
    guard #available(iOS 26, macOS 26, *) else { return false }
    return await Model.installed() != nil
  }

  // The caller supplies the validated, bounded PCM returned by VoiceWave.decode.
  static func transcribe(_ wave: Data) async throws -> String {
    guard #available(iOS 26, macOS 26, *), let model = await Model.installed() else {
      throw CocoaError(.featureUnsupported)
    }
    switch model {
    case .speech(let module, let format):
      return try await analyze(wave, format: format, using: module) { $0.text }
    case .dictation(let module, let format):
      return try await analyze(wave, format: format, using: module) { $0.text }
    }
  }

  @available(iOS 26, macOS 26, *)
  private enum Model {
    case speech(SpeechTranscriber, AVAudioFormat)
    case dictation(DictationTranscriber, AVAudioFormat)

    static func installed() async -> Self? {
      if SpeechTranscriber.isAvailable,
         let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current),
         await SpeechTranscriber.installedLocales.contains(locale) {
        let module = SpeechTranscriber(locale: locale, preset: .transcription)
        if let format = await pcmFormat(for: module) { return .speech(module, format) }
      }
      if let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current),
         await DictationTranscriber.installedLocales.contains(locale) {
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        if let format = await pcmFormat(for: module) { return .dictation(module, format) }
      }
      return nil
    }

    // An installed locale can still have no usable recognizer on this device.
    private static func pcmFormat(for module: some SpeechModule) async -> AVAudioFormat? {
      await module.availableCompatibleAudioFormats.first {
        $0.sampleRate == Double(VoiceWave.rate) && $0.channelCount == 1 && $0.commonFormat == .pcmFormatInt16
      }
    }
  }

  @available(iOS 26, macOS 26, *)
  private static func analyze<M: SpeechModule>(
    _ wave: Data, format: AVAudioFormat, using module: M, text: @Sendable (M.Results.Element) -> AttributedString
  ) async throws -> String {
    // Keep decrypted audio in memory and never attach the microphone.
    let analyzer = SpeechAnalyzer(modules: [module])
    async let transcript = module.results.reduce(into: "") { result, segment in
      result += String(text(segment).characters)
    }
    do {
      let (stream, source) = AsyncStream<AnalyzerInput>.makeStream()
      let chunkBytes = VoiceWave.rate * 2
      for start in stride(from: 44, to: wave.count, by: chunkBytes) {
        try Task.checkCancellation()
        let end = min(wave.count, start + chunkBytes)
        let frames = AVAudioFrameCount((end - start) / 2)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let samples = buffer.int16ChannelData?[0] else { throw CocoaError(.fileReadCorruptFile) }
        buffer.frameLength = frames
        wave.copyBytes(to: UnsafeMutableBufferPointer(start: samples, count: Int(frames)), from: start..<end)
        source.yield(AnalyzerInput(buffer: buffer))
      }
      source.finish()
      guard let last = try await analyzer.analyzeSequence(stream) else { throw CocoaError(.fileReadUnknown) }
      try await analyzer.finalizeAndFinish(through: last)
      let result = try await transcript.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !result.isEmpty else { throw CocoaError(.fileReadUnknown) }
      return result
    } catch {
      await analyzer.cancelAndFinishNow()
      throw error
    }
  }
}
