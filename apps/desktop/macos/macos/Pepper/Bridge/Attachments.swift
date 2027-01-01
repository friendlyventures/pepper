import AppKit
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

@objc(PepperVideoBytes)
final class PepperVideoBytes: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }
  private static weak var current: PepperVideoBytes?
  private static let lock = NSLock()
  private let clips = ClipDownloads()

  override init() {
    super.init()
    Self.lock.withLock { Self.current = self }
  }

  static func take(_ token: String) -> DownloadedClip? {
    lock.withLock { current }?.clips.take(token)
  }

  @objc func begin(_ size: Double, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do { resolve(try clips.begin(size)) }
    catch { reject("E_VIDEO", "Couldn’t start the video download.", nil) }
  }

  @objc func write(_ token: String, offset: Double, data: String,
                   resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      try clips.write(token, offset: offset, data: data)
      resolve(nil)
    } catch { reject("E_VIDEO", "Couldn’t write the video chunk.", nil) }
  }

  @objc func cached(_ key: String, size: Double, touch: Bool,
                    resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(clips.cached(key, size: size, touch: touch))
  }

  @objc func keep(_ token: String, key: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    clips.keep(token, key: key)
    resolve(nil)
  }

  @objc func evict(_ key: String?) { clips.evict(key) }
  @objc func discard(_ token: String) { clips.discard(token) }
}

@objc(PepperAttachments)
@MainActor final class PepperAttachments: NSObject, AVAudioPlayerDelegate {
  @objc nonisolated static func requiresMainQueueSetup() -> Bool { true }
  @objc nonisolated var methodQueue: DispatchQueue { .main }

  private var exports: [String: Task<Void, Never>] = [:]

  @objc func claimDraftMedia(_ id: String) { Task { await MacDraftMedia.shared.claim(id) } }

  @objc func releaseDraftMedia(_ id: String) {
    cancelDraftExport(id)
    Task { await MacDraftMedia.shared.release(id) }
  }

  @objc func cancelDraftExport(_ id: String) { exports[id]?.cancel() }

  @objc func originalDraftMedia(_ id: String, large: Bool, resolve: @escaping RCTPromiseResolveBlock,
                                reject: @escaping RCTPromiseRejectBlock) {
    prepareMedia(id, resolve, reject) { try await MacDraftMedia.shared.original(id, large: large) }
  }

  @objc func exportDraftMedia(_ id: String, plan: [String: NSNumber], resolve: @escaping RCTPromiseResolveBlock,
                              reject: @escaping RCTPromiseRejectBlock) {
    prepareMedia(id, resolve, reject) { try await MacDraftMedia.shared.export(id, plan: plan) }
  }

  private func prepareMedia(_ id: String, _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
                            _ operation: @escaping () async throws -> [String: Any]) {
    guard exports[id] == nil else { return reject("busy", "This attachment is still being prepared.", nil) }
    exports[id] = Task {
      defer { exports[id] = nil }
      do {
        let result = try await operation()
        if Task.isCancelled {
          if let file = result["localFileId"] as? String { try? await LargeFileStore.shared.release(file) }
          throw CancellationError()
        }
        resolve(result)
      } catch is CancellationError {
        reject("cancelled", "Preparation cancelled.", nil)
      } catch CocoaError.fileReadTooLarge {
        reject("size", "This attachment is too large for this chat. Choose a lower quality or send a file.", nil)
      } catch CocoaError.fileWriteOutOfSpace {
        reject("space", "Free some space on your Mac and try again.", nil)
      } catch {
        reject("media", "Couldn’t prepare this attachment. Try adding it again.", nil)
      }
    }
  }

  override init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(discard(_:)),
      name: NSApplication.willTerminateNotification, object: nil)
    for name in [NSApplication.willResignActiveNotification, NSWindow.didResignKeyNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(leaveWindow(_:)), name: name, object: nil)
    }
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                 NSWorkspace.sessionDidResignActiveNotification] {
      NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(lock(_:)), name: name, object: nil)
    }
    DistributedNotificationCenter.default().addObserver(self, selector: #selector(lock(_:)),
      name: Notification.Name("com.apple.screenIsLocked"), object: nil, suspensionBehavior: .deliverImmediately)
  }

  private var window: NSWindow? {
    guard let chats = (NSApp.delegate as? AppDelegate)?.chats, chats.isVisible,
          chats.attachedSheet == nil else { return nil }
    return chats
  }

  // Loading an uncached message may take a network round trip. Never let
  // an older request replace a newer copy, including one from another app.
  private var pendingCopy: (token: String, changeCount: Int)?
  @objc func beginMediaCopy(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let token = UUID().uuidString
    pendingCopy = (token, NSPasteboard.general.changeCount)
    resolve(token)
  }

  @objc func copyMedia(_ uri: String, kind: String, token: String,
                       resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .userInitiated).async {
      let media = MediaClipboard(uri, kind: kind)
      DispatchQueue.main.async {
        let board = NSPasteboard.general
        guard let pending = self.pendingCopy, pending.token == token, board.changeCount == pending.changeCount else {
          return reject("superseded", "Clipboard changed.", nil)
        }
        self.pendingCopy = nil
        guard media?.write(to: board) == true else { return reject("copy", "Couldn’t copy this media.", nil) }
        resolve(nil)
      }
    }
  }

  @objc func pickProfilePhoto(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let window else { return reject("busy", "Close the open sheet first.", nil) }
    let panel = NSOpenPanel()
    panel.prompt = "Choose"
    panel.allowedContentTypes = [.image]
    panel.beginSheetModal(for: window) { response in
      guard response == .OK, let url = panel.url else { return resolve(nil) }
      DispatchQueue.global(qos: .userInitiated).async {
        guard let photo = Self.profilePhoto(url) else {
          return reject("image", "Choose another image.", nil)
        }
        resolve(photo)
      }
    }
  }

  // Match the mobile avatar format. Downsample before cropping and re-encode
  // only the pixels so camera metadata never leaves the Mac.
  nonisolated private static func profilePhoto(_ url: URL) -> String? {
    guard url.isFileURL, (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true,
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 640
          ] as CFDictionary)
    else { return nil }
    let side = CGFloat(min(thumb.width, thumb.height))
    let square = CGRect(x: (CGFloat(thumb.width) - side) / 2, y: (CGFloat(thumb.height) - side) / 2,
                        width: side, height: side)
    guard let crop = thumb.cropping(to: square) else { return nil }
    // Check the crop's actual alpha. Many opaque photos have an alpha channel.
    for size in [160, 144, 128, 112, 96, 80, 64, 48] {
      guard let canvas = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue |
                CGImageAlphaInfo.premultipliedLast.rawValue),
            let rgba = canvas.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
      canvas.interpolationQuality = .high
      canvas.setBlendMode(.copy)
      canvas.draw(crop, in: CGRect(x: 0, y: 0, width: size, height: size))
      guard let image = canvas.makeImage() else { return nil }
      let rep = NSBitmapImageRep(cgImage: image)
      if size == 160 && stride(from: 3, to: size * size * 4, by: 4).allSatisfy({ rgba[$0] == 255 }) {
        for quality in [0.8, 0.55, 0.35] {
          if let bytes = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]),
             bytes.count <= 18_432 { return bytes.base64EncodedString() }
        }
        break
      }
      if let bytes = rep.representation(using: .png, properties: [:]),
         bytes.count <= 18_432 { return bytes.base64EncodedString() }
    }
    return nil
  }

  @objc func pickFile(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    chooseFile(large: false, resolve: resolve, reject: reject)
  }

  @objc func pickOriginal(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    chooseFile(large: true, resolve: resolve, reject: reject)
  }

  private func chooseFile(large: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let window else { return reject("busy", "Return to your chat to choose a file.", nil) }
    let panel = NSOpenPanel()
    panel.prompt = "Add"
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    panel.beginSheetModal(for: window) { response in
      guard response == .OK, let url = panel.url else { return resolve(nil) }
      self.stage(url, large: large, resolve: resolve, reject: reject)
    }
  }

  // A drop can arrive while its target composer is going away. Defer copying
  // until that specific composer accepts the item, and never expose its path.
  private static var drops: [String: URL] = [:]
  static func offer(_ url: URL) -> String {
    let ticket = UUID().uuidString
    drops[ticket] = url
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) { drops[ticket] = nil }
    return ticket
  }

  @objc func takeDrop(_ ticket: String, large: Bool, resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
    guard let url = Self.drops.removeValue(forKey: ticket) else { return reject("expired", "Drop the file again.", nil) }
    stage(url, large: large, resolve: resolve, reject: reject)
  }

  private func stage(_ url: URL, large: Bool, resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do {
        resolve(try await LargeFileStore.shared.stage(url, large: large))
      } catch CocoaError.fileReadTooLarge {
        reject("size", large ? "Choose a nonempty file up to 4 GB." :
          "Choose a nonempty file up to 4 MiB or update your node for larger files.", nil)
      } catch {
        reject("file", "Couldn’t prepare that file. Check your storage and permissions.", nil)
      }
    }
  }

  @objc func readChunk(_ id: String, offset: Int, length: Int,
                       resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do { resolve(try await LargeFileStore.shared.read(id, offset: offset, length: length)) }
      catch { reject("read", "Couldn’t read the staged file.", nil) }
    }
  }

  @objc func pruneLarge(_ keep: [String], resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let bundle = Bundle.main.bundleIdentifier,
          NSRunningApplication.runningApplications(withBundleIdentifier: bundle).allSatisfy({ $0.processIdentifier == getpid() })
    else { return resolve(nil) }
    Task {
      do {
        try await LargeFileStore.shared.prune(keep)
        resolve(nil)
      } catch { reject("prune", "Couldn’t clean up unused files.", nil) }
    }
  }

  @objc func releaseFile(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do { try await LargeFileStore.shared.release(id); resolve(nil) }
      catch { reject("release", "Couldn’t remove the staged file.", nil) }
    }
  }

  @objc func beginFile(_ name: String, size: Int, resolve: @escaping RCTPromiseResolveBlock,
                       reject: @escaping RCTPromiseRejectBlock) {
    guard let window else { return reject("busy", "Return to your chat to save the attachment.", nil) }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = (name as NSString).lastPathComponent
    panel.canCreateDirectories = true
    panel.beginSheetModal(for: window) { response in
      guard response == .OK, let url = panel.url else { return resolve(nil) }
      Task {
        do { resolve(try await LargeFileStore.shared.begin(to: url, size: size)) }
        catch { reject("save", "Couldn’t start saving the file.", nil) }
      }
    }
  }

  @objc func writeChunk(_ id: String, offset: Int, data: String, resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do { try await LargeFileStore.shared.write(id, offset: offset, data: data); resolve(nil) }
      catch { reject("write", "Couldn’t write the download.", nil) }
    }
  }

  @objc func finishFile(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do { try await LargeFileStore.shared.finish(id); resolve(nil) }
      catch { reject("save", "Couldn’t save the file.", nil) }
    }
  }

  @objc func abortFile(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task { await LargeFileStore.shared.abort(id); resolve(nil) }
  }

  @objc func previewDocument(_ name: String, kind: String, size: Int, encoded: String,
                             resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do {
        let file = try await Task.detached(priority: .userInitiated) {
          try PreviewDocument(name: name, kind: kind, size: size, encoded: encoded)
        }.value
        guard let window, window.isKeyWindow else {
          file.discard()
          return resolve(false)
        }
        let shown = try await DocumentPreview.present(file, in: window)
        resolve(shown)
      } catch {
        reject("preview", "Couldn’t preview this file. Try saving a copy.", nil)
      }
    }
  }

  @objc func saveAttachment(_ name: String, size: Int, jpeg: String,
                            resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let window else { return reject("busy", "Return to your chat to save the attachment.", nil) }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = (name as NSString).lastPathComponent
    panel.canCreateDirectories = true
    panel.beginSheetModal(for: window) { response in
      guard response == .OK, let url = panel.url else { return resolve(nil) }
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          try AttachmentData.save(jpeg, size: size, to: url)
          resolve(nil)
        } catch {
          reject("save", "Couldn’t save the attachment.", error)
        }
      }
    }
  }

  private var recorder: AVAudioRecorder?
  private var recordingRequest: UUID?
  private var remainingOnPause: TimeInterval?
  private var player: AVAudioPlayer?
  private var completion: RCTResponseSenderBlock?
  private var needsForeground = false

  // A blurred chat can keep playing a message. The microphone, however, must
  // stop immediately, even if JS is busy. Keep the file for stopVoice.
  @objc private func leaveWindow(_ event: Notification) {
    if let sender = event.object as? NSWindow, sender !== (NSApp.delegate as? AppDelegate)?.chats { return }
    closeMicrophone()
  }

  private func closeMicrophone() {
    if let audio = recorder, audio.isRecording || remainingOnPause != nil { audio.stop() }
    remainingOnPause = nil
  }

  @objc private func lock(_ event: Notification) {
    recordingRequest = nil
    closeMicrophone()
    // A download already in flight mustn't start playback on the lock screen.
    needsForeground = true
    finishPlayback()
  }

  @objc func startVoice(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard recordingRequest == nil, recorder == nil else {
      return reject("busy", "Finish the current voice message first.", nil)
    }
    finishPlayback()
    let request = UUID()
    recordingRequest = request
    Task {
      let granted = await AVCaptureDevice.requestAccess(for: .audio)
      // Leaving the conversation can cancel the request while macOS asks for access.
      guard recordingRequest == request else { return reject("cancelled", "Recording canceled.", nil) }
      recordingRequest = nil
      guard granted else {
        return reject("permission", "Allow microphone access for Pepper in System Settings to record voice messages.", nil)
      }
      guard window != nil, MacWindow.canReadTranscript else {
        return reject("inactive", "Return to your chat to record a voice message.", nil)
      }
      let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
      do {
        let audio = try AVAudioRecorder(url: url, settings: VoiceWave.settings)
        audio.isMeteringEnabled = true
        guard audio.record(forDuration: Double(VoiceWave.seconds)) else { throw CocoaError(.fileWriteUnknown) }
        recorder = audio
        resolve(nil)
      } catch {
        try? FileManager.default.removeItem(at: url)
        reject("record", "Couldn’t start recording. Check your microphone.", error)
      }
    }
  }

  @objc func recordingLevel(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let audio = recorder, audio.isRecording else { return resolve(0) }
    audio.updateMeters()
    resolve(min(1, max(0, (audio.averagePower(forChannel: 0) + 60) / 60)))
  }

  @objc func pauseRecording(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let audio = recorder, audio.isRecording else {
      return reject("missing", "No voice message is being recorded.", nil)
    }
    // AVAudioRecorder only guarantees currentTime while recording.
    remainingOnPause = Double(VoiceWave.seconds) - audio.currentTime
    audio.pause()
    resolve(nil)
  }

  @objc func resumeRecording(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let audio = recorder, let remaining = remainingOnPause, remaining > 0,
          window != nil, MacWindow.canReadTranscript, audio.record(forDuration: remaining) else {
      return reject("record", "Couldn’t resume recording.", nil)
    }
    remainingOnPause = nil
    resolve(nil)
  }

  @objc func stopVoice(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let audio = recorder else { return reject("missing", "No voice message is being recorded.", nil) }
    closeMicrophone()
    recorder = nil
    let url = audio.url
    DispatchQueue.global(qos: .userInitiated).async {
      defer { try? FileManager.default.removeItem(at: url) }
      do {
        let data = try VoiceWave.encode(url)
        resolve(["kind": "voice", "size": data.count, "durationMs": (data.count - 44 + 16) / 32,
                 "jpeg": data.base64EncodedString()])
      } catch {
        reject("record", "Couldn’t finish that voice message. Try recording again.", error)
      }
    }
  }

  @objc private func discard(_ notification: Notification? = nil) {
    recordingRequest = nil
    guard let audio = recorder else { return }
    closeMicrophone()
    recorder = nil
    try? FileManager.default.removeItem(at: audio.url)
  }

  @objc func cancelVoice(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    discard()
    resolve(nil)
  }

  @objc func playVoice(_ jpeg: String, onEnd: @escaping RCTResponseSenderBlock,
                       resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard recordingRequest == nil, recorder == nil else {
      return reject("busy", "Finish recording before playing a voice message.", nil)
    }
    guard !needsForeground || MacWindow.canReadTranscript else {
      return reject("inactive", "Return to your chat to play a voice message.", nil)
    }
    needsForeground = false
    finishPlayback()
    do {
      let audio = try AVAudioPlayer(data: VoiceWave.decode(jpeg), fileTypeHint: AVFileType.wav.rawValue)
      audio.delegate = self
      audio.enableRate = true
      guard audio.play() else { throw CocoaError(.fileReadUnknown) }
      player = audio
      completion = onEnd
      resolve(nil)
    } catch {
      reject("play", "Couldn’t play this voice message.", error)
    }
  }

  private func finishPlayback() {
    player?.stop()
    player = nil
    let callback = completion
    completion = nil
    callback?([])
  }

  @objc func playbackPosition(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(player.map { $0.currentTime * 1_000 } ?? -1)
  }

  @objc func pausePlayback(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    player?.pause()
    resolve(nil)
  }

  @objc func resumePlayback(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard player?.play() == true else {
      finishPlayback()
      return reject("play", "Couldn’t resume playback.", nil)
    }
    resolve(nil)
  }

  @objc func seekPlayback(_ ms: Double, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let audio = player, ms.isFinite else {
      return reject("seek", "Couldn’t seek in this voice message.", nil)
    }
    audio.currentTime = max(0, min(ms / 1_000, audio.duration - 0.001))
    resolve(nil)
  }

  @objc func setPlaybackRate(_ rate: Double, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let audio = player, [1, 1.25, 1.5, 2].contains(rate) else {
      return reject("rate", "Couldn’t change playback speed.", nil)
    }
    audio.rate = Float(rate)
    resolve(nil)
  }

  @objc func canTranscribeVoice(_ resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    Task { resolve(await VoiceTranscript.available()) }
  }

  @objc func transcribeVoice(_ jpeg: String, resolve: @escaping RCTPromiseResolveBlock,
                             reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do {
        resolve(try await VoiceTranscript.transcribe(VoiceWave.decode(jpeg)))
      } catch {
        reject("transcribe", "Couldn’t transcribe this voice message on this Mac.", nil)
      }
    }
  }

  func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    if self.player === player { finishPlayback() }
  }

  func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    if self.player === player { finishPlayback() }
  }

  @objc func stopPlayback(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    finishPlayback()
    resolve(nil)
  }

  @objc nonisolated func invalidate() {
    DispatchQueue.main.async { [self] in
      NotificationCenter.default.removeObserver(self)
      NSWorkspace.shared.notificationCenter.removeObserver(self)
      DistributedNotificationCenter.default().removeObserver(self)
      discard()
      completion = nil
      finishPlayback()
    }
  }
}
