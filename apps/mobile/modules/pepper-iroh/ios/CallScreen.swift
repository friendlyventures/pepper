#if os(iOS)
import ScreenCaptureKit
import UIKit

// Keep iOS 16–26 call sessions free of strong references to iOS 27 types.
@MainActor protocol IOSScreenSelection: AnyObject {
  func close()
  func requestIDR()
}

/// One explicit action, one system selection, one immutable display.
/// Never read microphone or app audio from the screen stream.
@available(iOS 27.0, *)
@MainActor final class CallScreen: NSObject, IOSScreenSelection, SCContentSharingPickerObserver, SCStreamDelegate {
  typealias SendFrame = (AppleVideoEncoder.Frame) -> Bool
  private static weak var owner: CallScreen?
  private let valid: () -> Bool
  private var selected: (() -> SendFrame?)?
  private let stopped: () -> Void
  private var warning: UIAlertController?
  private var watching = false
  private var stream: SCStream?
  private var sink: ScreenFrames?
  private var closed = false
  private var lockObserver: NSObjectProtocol?

  init(valid: @escaping () -> Bool, selected: @escaping () -> SendFrame?, stopped: @escaping () -> Void) {
    self.valid = valid
    self.selected = selected
    self.stopped = stopped
  }

  func present() {
    let app = UIApplication.shared
    guard !closed, Self.owner == nil, valid(), app.applicationState == .active,
          SCContentSharingPicker.shared.isAvailable,
          let scene = app.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive && $0.keyWindow != nil }),
          var presenter = scene.keyWindow?.rootViewController else { finish(); return }
    while let next = presenter.presentedViewController { presenter = next }
    guard !presenter.isBeingDismissed, presenter.viewIfLoaded?.window != nil else { finish(); return }
    Self.owner = self
    lockObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main
    ) { [weak self] _ in MainActor.assumeIsolated { self?.finish() } }
    let alert = UIAlertController(title: "Share your screen?",
      message: "The other person can see your whole screen, including notifications. You’ll confirm with iOS next.",
      preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.finish() })
    warning = alert
    presenter.present(alert, animated: true) { [weak self] in self?.countdown(3) }
  }

  private func countdown(_ seconds: Int) {
    guard !closed, let warning, warning.presentingViewController != nil, !warning.isBeingDismissed,
          valid(), UIApplication.shared.applicationState == .active else { finish(); return }
    if seconds == 0 {
      warning.dismiss(animated: true) { [weak self] in self?.presentPicker() }
      return
    }
    warning.title = "Screen picker in \(seconds)…"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
      self?.countdown(seconds - 1)
    }
  }

  private func presentPicker() {
    warning = nil
    let picker = SCContentSharingPicker.shared
    guard !closed, valid(), UIApplication.shared.applicationState == .active,
          picker.isAvailable, !picker.isActive else { finish(); return }
    var config = SCContentSharingPickerConfiguration()
    config.showsCameraControl = false
    config.showsMicrophoneControl = false
    picker.defaultConfiguration = config
    picker.add(self)
    watching = true
    picker.isActive = true
    picker.present()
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
      guard let self, !self.closed, self.watching, self.stream == nil, stream == nil else { return }
      self.start(filter)
    }
  }

  nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
    Task { @MainActor [weak self] in
      if self?.stream === stream { self?.finish() }
    }
  }

  private func start(_ filter: SCContentFilter) {
    guard filter.style == .display, UIApplication.shared.applicationState != .background,
          let size = ScreenFrames.size(points: filter.contentRect.size, scale: CGFloat(filter.pointPixelScale)),
          valid(), let output = selected?(), !closed else { finish(); return }
    selected = nil
    let config = SCStreamConfiguration()
    config.width = Int(size.width)
    config.height = Int(size.height)
    config.captureDynamicRange = .SDR
    config.capturesAudio = false
    let capture = SCStream(filter: filter, configuration: config, delegate: self)
    let frames = ScreenFrames(output: output) { [weak self] in
      DispatchQueue.main.async { self?.finish() }
    }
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
        if !self.valid() || !capture.isCapturing { self.finish() }
      } catch { self?.finish() }
    }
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
    selected = nil
    if let lockObserver { NotificationCenter.default.removeObserver(lockObserver) }
    lockObserver = nil
    warning?.dismiss(animated: false)
    warning = nil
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

@available(iOS 27.0, *)
extension ScreenFrames: SCStreamOutput {
  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
              of type: SCStreamOutputType) {
    guard !closed, type == .screen else { return }
    guard sampleBuffer.isValid,
          let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
            as? [[SCStreamFrameInfo: Any]], let first = attachments.first,
          let raw = first[.status] as? Int, let status = SCFrameStatus(rawValue: raw)
    else { stopStream(); return }
    switch status {
    case .idle: break
    case .complete, .started:
      guard let image = sampleBuffer.imageBuffer else { return }
      let rotation = first[.videoOrientation] as? UInt32 ?? CGImagePropertyOrientation.up.rawValue
      guard let orientation = CGImagePropertyOrientation(rawValue: rotation) else { stopStream(); return }
      accept(image, orientation: orientation)
    default: stopStream()
    }
  }
}
#endif
