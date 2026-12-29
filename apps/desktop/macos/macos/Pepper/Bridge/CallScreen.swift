import AppKit
import ScreenCaptureKit

/// A single system picker and a single immutable source per user action.
/// Pepper never enumerates windows or reads screen pixels before OS selection.
@MainActor final class CallScreen: NSObject, SCContentSharingPickerObserver, SCStreamDelegate {
  typealias SendFrame = (AppleVideoEncoder.Frame) -> Bool
  private let stopped: () -> Void
  private let valid: () -> Bool
  private var selected: (() -> SendFrame?)?
  private var stream: SCStream?
  private var sink: ScreenFrames?
  private weak var host: NSWindow?
  private var confirmation: NSAlert?
  private var backdrop: Any?
  private var watching = false
  private var closed = false
  private static weak var owner: CallScreen?

  init(valid: @escaping () -> Bool, selected: @escaping () -> SendFrame?,
       stopped: @escaping () -> Void) {
    self.valid = valid
    self.selected = selected
    self.stopped = stopped
  }

  func present() {
    guard !closed, Self.owner == nil, valid() else { finish(); return }
    Self.owner = self
    host = NSApp.keyWindow ?? NSApp.mainWindow
    var config = SCContentSharingPickerConfiguration()
    config.allowedPickerModes = [.singleWindow, .singleDisplay]
    config.allowsChangingSelectedContent = false
    if let app = Bundle.main.bundleIdentifier { config.excludedBundleIDs = [app] }
    let picker = SCContentSharingPicker.shared
    picker.defaultConfiguration = config
    picker.add(self)
    watching = true
    picker.isActive = true
    picker.present(using: .window)
  }

  nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
    Task { @MainActor [weak self] in
      if self?.stream === stream { self?.finish() }
    }
  }

  nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
    Task { @MainActor [weak self] in self?.finish() }
  }

  nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker,
                                       didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
    Task { @MainActor [weak self] in
      guard let self, !self.closed, self.stream == nil, stream == nil, self.watching else { return }
      guard self.confirmation == nil else { return }
      if filter.style == .display { self.confirmDisplay(filter) }
      else { self.start(filter) }
    }
  }

  nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
    Task { @MainActor [weak self] in
      if self?.stream === stream { self?.finish() }
    }
  }

  // Selecting a window needs no second prompt. Full-display capture can
  // include private notifications that aren't visible in the picker preview.
  private func confirmDisplay(_ filter: SCContentFilter) {
    guard let host, host.isVisible, host.attachedSheet == nil, valid() else { finish(); return }
    let alert = NSAlert()
    alert.messageText = "Share this entire display?"
    alert.informativeText = "The other person will see everything on this display, including notifications. System audio stays off."
    let share = alert.addButton(withTitle: "Share Display")
    share.keyEquivalent = ""
    alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
    confirmation = alert
    backdrop = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self, weak host] event in
      guard let self, let host, event.window === host else { return event }
      self.finish()
      return nil
    }
    alert.beginSheetModal(for: host) { [weak self] choice in
      guard let self, !self.closed else { return }
      self.clearConfirmation()
      if choice == .alertFirstButtonReturn { self.start(filter) } else { self.finish() }
    }
  }

  private func clearConfirmation() {
    if let backdrop { NSEvent.removeMonitor(backdrop) }
    backdrop = nil
    let panel = confirmation?.window
    confirmation = nil
    if let panel, let parent = panel.sheetParent { parent.endSheet(panel, returnCode: .cancel) }
  }

  private func start(_ filter: SCContentFilter) {
    guard filter.style == .window || filter.style == .display,
          let config = Self.configuration(points: filter.contentRect.size, scale: CGFloat(filter.pointPixelScale)),
          valid(), let output = selected?(), !closed else { finish(); return }
    selected = nil
    let capture = SCStream(filter: filter, configuration: config, delegate: self)
    let frames = ScreenFrames(output: output, stopped: { [weak self] in
      DispatchQueue.main.async { self?.finish() }
    })
    stream = capture
    sink = frames
    do {
      try capture.addStreamOutput(frames, type: .screen, sampleHandlerQueue: frames.queue)
    } catch { finish(); return }
    Task { @MainActor [weak self] in
      guard self?.closed == false else { return }
      do {
        try await capture.startCapture()
        guard let self, !self.closed else { try? await capture.stopCapture(); return }
        if !self.valid() { self.finish() }
      } catch { self?.finish() }
    }
  }

  static func configuration(points: CGSize, scale: CGFloat) -> SCStreamConfiguration? {
    let w = points.width * scale, h = points.height * scale
    guard w.isFinite, h.isFinite, min(w, h) >= 2 else { return nil }
    let factor = min(1, 1920 / max(w, h), 1080 / min(w, h))
    let config = SCStreamConfiguration()
    config.width = Int(w * factor) & ~1
    config.height = Int(h * factor) & ~1
    guard min(config.width, config.height) >= 2 else { return nil }
    config.preservesAspectRatio = true
    config.scalesToFit = true
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    config.capturesAudio = false
    config.showsCursor = true
    config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    config.queueDepth = 4
    return config
  }

  func requestIDR() { sink?.requestIDR() }

  private func finish() {
    guard !closed else { return }
    close()
    stopped()
  }

  func close() {
    guard !closed else { return }
    closed = true
    clearConfirmation()
    selected = nil
    if watching {
      let picker = SCContentSharingPicker.shared
      picker.remove(self)
      picker.isActive = false
      watching = false
    }
    if Self.owner === self { Self.owner = nil }
    sink?.close()
    if let sink { try? stream?.removeStreamOutput(sink, type: .screen) }
    sink = nil
    stream?.stopCapture(completionHandler: nil)
    stream = nil
  }
}

extension ScreenFrames: SCStreamOutput {
  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
              of type: SCStreamOutputType) {
    guard !closed, type == .screen, sampleBuffer.isValid,
          let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
            as? [[SCStreamFrameInfo: Any]], let raw = attachments.first?[.status] as? Int,
          let status = SCFrameStatus(rawValue: raw) else { return }
    switch status {
    case .idle: break
    case .complete, .started:
      if let image = sampleBuffer.imageBuffer { accept(image) }
    default:
      // Never resend the last visible window after a suspension or lock.
      stopStream()
    }
  }
}
