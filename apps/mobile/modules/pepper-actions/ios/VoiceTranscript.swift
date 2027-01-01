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
    case speech(SpeechTranscriber, PCM)
    case dictation(DictationTranscriber, PCM)

    static func installed() async -> Self? {
      if SpeechTranscriber.isAvailable,
         let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current),
         await SpeechTranscriber.installedLocales.contains(locale) {
        let module = SpeechTranscriber(locale: locale, preset: .transcription)
        if let format = PCM(await module.availableCompatibleAudioFormats) { return .speech(module, format) }
      }
      if let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current),
         await DictationTranscriber.installedLocales.contains(locale) {
        let module = DictationTranscriber(locale: locale, preset: .longDictation)
        if let format = PCM(await module.availableCompatibleAudioFormats) { return .dictation(module, format) }
      }
      return nil
    }
  }

  private struct PCM {
    let input: AVAudioFormat
    let converter: AVAudioConverter?

    init?(_ formats: [AVAudioFormat]) {
      // Installed locales can still advertise no usable audio format. Prefer
      // the original samples even when a recognizer lists 8 kHz first.
      let rate = Double(VoiceWave.rate)
      guard !formats.isEmpty,
            let native = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate,
                                       channels: 1, interleaved: true) else { return nil }
      if let direct = formats.first(where: {
        $0.sampleRate == rate && $0.channelCount == 1 && $0.commonFormat == .pcmFormatInt16
      }) {
        input = direct
        converter = nil
        return
      }
      // SpeechModule uses an all-zero format to indicate any PCM is valid.
      if formats.contains(where: { $0.sampleRate == 0 && $0.channelCount == 0 }) {
        input = native
        converter = nil
        return
      }
      for format in formats where format.channelCount == 1 && format.commonFormat != .otherFormat && format.sampleRate > 0 {
        if let conversion = AVAudioConverter(from: native, to: format) {
          input = native
          converter = conversion
          return
        }
      }
      return nil
    }

    func read(_ wave: Data, emit: (AVAudioPCMBuffer) -> Void) throws {
      var offset = 44
      func next() -> AVAudioPCMBuffer? {
        guard offset < wave.count else { return nil }
        let end = min(wave.count, offset + VoiceWave.rate * 2)
        let frames = AVAudioFrameCount((end - offset) / 2)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: frames),
              let samples = buffer.int16ChannelData?[0] else { return nil }
        buffer.frameLength = frames
        wave.copyBytes(to: UnsafeMutableBufferPointer(start: samples, count: Int(frames)), from: offset..<end)
        offset = end
        return buffer
      }

      if let converter {
        // Keep the same converter across chunks so its resampling filter is
        // continuous, and flush the final partial second before finishing.
        let format = converter.outputFormat
        while true {
          try Task.checkCancellation()
          guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(format.sampleRate))
          else { throw CocoaError(.fileReadCorruptFile) }
          var error: NSError?
          let status = converter.convert(to: buffer, error: &error) { _, status in
            let input = next()
            status.pointee = input == nil ? .endOfStream : .haveData
            return input
          }
          guard status != .error else { throw error ?? CocoaError(.fileReadUnknown) }
          if buffer.frameLength > 0 { emit(buffer) }
          if status == .endOfStream { break }
          guard buffer.frameLength > 0 else { throw CocoaError(.fileReadUnknown) }
        }
      } else {
        while let buffer = next() {
          try Task.checkCancellation()
          emit(buffer)
        }
      }
      guard offset == wave.count else { throw CocoaError(.fileReadCorruptFile) }
    }
  }

  @available(iOS 26, macOS 26, *)
  private static func analyze<M: SpeechModule>(
    _ wave: Data, format: PCM, using module: M, text: @Sendable (M.Results.Element) -> AttributedString
  ) async throws -> String {
    // Keep decrypted audio in memory and never attach the microphone.
    let analyzer = SpeechAnalyzer(modules: [module])
    async let transcript = module.results.reduce(into: "") { result, segment in
      result += String(text(segment).characters)
    }
    do {
      let (stream, source) = AsyncStream<AnalyzerInput>.makeStream()
      try format.read(wave) { source.yield(AnalyzerInput(buffer: $0)) }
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
