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
  private var player: AVAudioPlayer?
  private var completion: RCTResponseSenderBlock?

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
      guard window?.isVisible == true, NSApp.isActive else {
        return reject("inactive", "Return to your chat to record a voice message.", nil)
      }
      let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
      do {
        let audio = try AVAudioRecorder(url: url, settings: VoiceWave.settings)
        guard audio.record(forDuration: Double(VoiceWave.seconds)) else { throw CocoaError(.fileWriteUnknown) }
        recorder = audio
        resolve(nil)
      } catch {
        try? FileManager.default.removeItem(at: url)
        reject("record", "Couldn’t start recording. Check your microphone.", error)
      }
    }
  }

  @objc func stopVoice(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let audio = recorder else { return reject("missing", "No voice message is being recorded.", nil) }
    recorder = nil
    // The native duration cap can fire before React's stop timer.
    if audio.isRecording { audio.stop() }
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
    recorder = nil
    audio.stop()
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
    finishPlayback()
    do {
      let audio = try AVAudioPlayer(data: VoiceWave.decode(jpeg), fileTypeHint: AVFileType.wav.rawValue)
      audio.delegate = self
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
    completion?([])
    completion = nil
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
      discard()
      completion = nil
      finishPlayback()
    }
  }
}
