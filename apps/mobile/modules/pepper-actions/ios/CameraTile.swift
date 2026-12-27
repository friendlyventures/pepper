import AVFoundation
import os
import UIKit

// Preview only. The keyboard neither records audio nor reads frames into memory.
// Serialize starts and stops across trays, including a quick close and reopen.
final class CameraTile: UIButton {
  private static let queue = DispatchQueue(label: "pepper.camera.preview", qos: .userInitiated)
  // A tile can disappear while the previous camera is still shutting down
  // or while this one is acquiring its input. Never wait on the capture
  // queue from a keyboard or collection-view callback.
  private final class Request {
    private let cancelled = OSAllocatedUnfairLock(initialState: false)
    var active: Bool { cancelled.withLock { !$0 } }
    func cancel() { cancelled.withLock { $0 = true } }
  }
  private var request: Request?
  private var preview: AVCaptureVideoPreviewLayer?
  private var retire: (() -> Void)?
  private var suspended = true

  // UIKit can host the input view in a separate keyboard window. Visibility
  // depends on the tile being attached, but activation belongs to the chat.
  weak var ownerScene: UIWindowScene? {
    didSet { if ownerScene !== oldValue { refresh() } }
  }

  init() {
    super.init(frame: .zero)
    accessibilityIdentifier = "photo-camera"
    accessibilityLabel = "Camera"
    backgroundColor = .secondarySystemGroupedBackground
    clipsToBounds = true
    setImage(UIImage(systemName: "camera.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 25)), for: .normal)
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(refresh), name: UIScene.didActivateNotification, object: nil)
    center.addObserver(self, selector: #selector(resign(_:)), name: UIScene.willDeactivateNotification, object: nil)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    refresh()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    preview?.frame = bounds
  }

  @objc private func resign(_ note: Notification) {
    if note.object as? UIScene === ownerScene { stop() }
  }

  func setSuspended(_ value: Bool) {
    guard value != suspended else { return }
    suspended = value
    refresh()
  }

  // Give the full-screen camera exclusive ownership before presenting it.
  func handOff(_ ready: @escaping @MainActor () -> Void) {
    setSuspended(true)
    Self.queue.async { DispatchQueue.main.async(execute: ready) }
  }

  @objc private func refresh() {
    guard !suspended, window != nil, ownerScene?.activationState == .foregroundActive,
          AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return stop() }
    guard request == nil else { return }
    let request = Request()
    self.request = request
    Self.queue.async { [weak self] in
      guard request.active else { return }
      let session = AVCaptureSession()
      DispatchQueue.main.async {
        guard let self, self.request === request else { return }
        self.install(session, request: request)
      }
    }
  }

  private func install(_ session: AVCaptureSession, request: Request) {
    let layer = AVCaptureVideoPreviewLayer(session: session)
    layer.videoGravity = .resizeAspectFill
    layer.frame = bounds
    layer.opacity = 0
    self.layer.insertSublayer(layer, at: 0)
    preview = layer
    let observation = layer.observe(\.isPreviewing, options: .new) { [weak self] _, change in
      guard let live = change.newValue else { return }
      DispatchQueue.main.async {
        guard let self, self.request === request, let layer = self.preview else { return }
        CATransaction.begin()
        CATransaction.setAnimationDuration(live && !UIAccessibility.isReduceMotionEnabled ? 0.18 : 0)
        layer.opacity = live ? 1 : 0
        self.imageView?.isHidden = live
        CATransaction.commit()
      }
    }
    // Never query the layer's session during a restart. Keep the detached
    // layer until capture has stopped, then release it back on the UI queue.
    retire = {
      Self.queue.async {
        session.stopRunning()
        observation.invalidate()
        DispatchQueue.main.async { withExtendedLifetime(layer) {} }
      }
    }
    Self.queue.async {
      guard request.active,
            let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
              ?? AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return }
      if session.canSetSessionPreset(.medium) { session.sessionPreset = .medium }
      session.addInput(input)
      guard request.active else { return }
      session.startRunning()
    }
  }

  private func stop() {
    request?.cancel()
    request = nil
    preview?.removeFromSuperlayer()
    self.preview = nil
    imageView?.isHidden = false
    retire?()
    retire = nil
  }
}
