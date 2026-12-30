import AVFoundation
#if os(iOS)
import UIKit
#else
import AppKit
#endif

// Constructing the camera never discovers devices or asks for permission.
// Start and setSending(true) must come from an explicit user choice.
@MainActor final class AppleCamera {
  enum State { case requesting, previewing, sending, stopped, denied, unavailable, interrupted }

  struct Permission {
    let present: (AVCaptureDevice.Position) -> Bool
    let status: () -> AVAuthorizationStatus
    let request: (@escaping @Sendable (Bool) -> Void) -> Void

    var canFlip: Bool { present(.front) && present(.back) }

    static let system = Permission(
      present: { AppleCameraCapture.choose($0) != nil },
      status: {
        guard let reason = Bundle.main.object(forInfoDictionaryKey: "NSCameraUsageDescription") as? String,
              !reason.isEmpty else { return .denied }
        return AVCaptureDevice.authorizationStatus(for: .video)
      },
      request: { AVCaptureDevice.requestAccess(for: .video, completionHandler: $0) })
  }

  private let permission: Permission
  private let makeSource: () -> AppleCameraSource
  private let preview: (CVPixelBuffer, Bool) -> Void
  private let output: (AppleVideoEncoder.Frame) -> Void
  private let changed: (State) -> Void
  private let queue = DispatchQueue(label: "com.pepper.camera", qos: .userInitiated)
  private let previewSlot = DispatchSemaphore(value: 1)
  private var observers: [(NotificationCenter, NSObjectProtocol)] = []
  private var current: CameraRun?
  private var closed = false
  private var foreground = true
  private(set) var state = State.stopped

  // Preview and state changes arrive on main. Compressed output goes directly
  // to the transport on the encoder worker, without a second frame queue.
  init(permission: Permission = .system,
       makeSource: @escaping () -> AppleCameraSource = { AppleCameraCapture() },
       preview: @escaping (CVPixelBuffer, Bool) -> Void,
       output: @escaping (AppleVideoEncoder.Frame) -> Void,
       state: @escaping (State) -> Void) {
    self.permission = permission
    self.makeSource = makeSource
    self.preview = preview
    self.output = output
    self.changed = state
    #if os(iOS)
    foreground = UIApplication.shared.applicationState != .background
    observe(.default, UIApplication.didEnterBackgroundNotification) { $0.setForeground(false) }
    observe(.default, UIApplication.willEnterForegroundNotification) { $0.setForeground(true) }
    #else
    observe(NSWorkspace.shared.notificationCenter, NSWorkspace.willSleepNotification) { $0.setForeground(false) }
    observe(NSWorkspace.shared.notificationCenter, NSWorkspace.didWakeNotification) { $0.setForeground(true) }
    #endif
    // While the permission UI is outstanding there is no session to observe.
    observe(.default, AVCaptureSession.wasInterruptedNotification) {
      if $0.state == .requesting { $0.interrupt() }
    }
  }

  private func observe(_ center: NotificationCenter, _ name: Notification.Name,
                       _ action: @escaping @MainActor (AppleCamera) -> Void) {
    let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { if let self { action(self) } }
    }
    observers.append((center, token))
  }

  func start(position: AVCaptureDevice.Position, sending: Bool, bitrate: Int) {
    guard !closed, foreground, current == nil, position == .front || position == .back,
          bitrate > 0, bitrate <= Int(Int32.max) else { return }
    guard permission.present(position) else { change(.unavailable); return }
    let run = CameraRun(position: position, bitrate: bitrate, source: makeSource())
    current = run
    change(.requesting)
    guard current === run else { return }
    switch permission.status() {
    case .authorized: begin(run, sending: sending)
    case .notDetermined:
      permission.request { [weak self, weak run] granted in
        DispatchQueue.main.async {
          guard let self, let run, self.current === run else { return }
          guard granted, self.permission.status() == .authorized else { self.finish(.denied); return }
          self.begin(run, sending: sending)
        }
      }
    default: finish(.denied)
    }
  }

  private func begin(_ run: CameraRun, sending: Bool) {
    let queue = self.queue
    let previewSlot = self.previewSlot
    queue.async { [weak self, run] in
      guard run.active else { return }
      let started = run.source.start(position: run.position, queue: queue,
        active: { [weak run] in run?.active == true },
        interrupted: { [weak self, weak run] in
          guard let run else { return }
          run.cancel()
          DispatchQueue.main.async {
            if let self, self.current === run { self.finish(.interrupted) }
          }
        },
        frame: { [weak self, weak run] pixels, pts, rotation, front in
          guard let run, run.active else { return }
          run.encode(pixels, pts: pts, rotation: rotation)
          guard previewSlot.wait(timeout: .now()) == .success else { return }
          DispatchQueue.main.async {
            defer { previewSlot.signal() }
            guard let self, self.current === run, run.active else { return }
            self.preview(pixels, front)
          }
        })
      DispatchQueue.main.async {
        guard let self, self.current === run, run.active else { return }
        guard started else { self.finish(.unavailable); return }
        self.changeSending(run, sending)
      }
    }
  }

  func switchCamera(to position: AVCaptureDevice.Position) {
    guard let run = current, run.active, state == .sending || state == .previewing,
          position != run.position, position == .front || position == .back else { return }
    let sending = state == .sending
    retire()
    start(position: position, sending: sending, bitrate: run.bitrate)
  }

  func setSending(_ sending: Bool) {
    if !sending && state == .requesting { stop(); return }
    guard let run = current, run.active, state == (sending ? .previewing : .sending) else { return }
    changeSending(run, sending)
  }

  private func changeSending(_ run: CameraRun, _ sending: Bool) {
    run.publish(sending, output: output) { [weak self, weak run] in
      guard let self, let run, self.current === run else { return }
      self.finish(.unavailable)
    }
    change(sending ? .sending : .previewing)
  }

  func setBitrate(_ bitrate: Int) {
    if bitrate > 0 && bitrate <= Int(Int32.max) { current?.bitrate = bitrate }
  }

  func requestIDR() { current?.requestIDR() }

  func setForeground(_ value: Bool) {
    foreground = value
    if !value { interrupt() }
  }

  func interrupt() { if current != nil { finish(.interrupted) } }
  func stop() { if current != nil { finish(.stopped) } }

  func close() {
    closed = true
    stop()
    for (center, token) in observers { center.removeObserver(token) }
    observers.removeAll()
  }

  private func change(_ next: State) {
    state = next
    changed(next)
  }

  private func finish(_ next: State) {
    retire()
    change(next)
  }

  private func retire() {
    guard let run = current else { return }
    current = nil
    run.cancel()
    queue.async { run.source.stop() }
  }

  deinit {
    for (center, token) in observers { center.removeObserver(token) }
    if let run = current {
      run.cancel()
      queue.async { run.source.stop() }
    }
  }
}

// Retire on the caller's thread even if startRunning is still blocking the
// capture worker. Each new publication gets its own encoder and generation.
private final class CameraRun: @unchecked Sendable {
  let source: AppleCameraSource
  let position: AVCaptureDevice.Position
  private let lock = NSLock()
  private var cancelled = false
  private var generation = 0
  private var target: Int
  private var forceIDR = false
  private var encoder: AppleVideoEncoder?

  init(position: AVCaptureDevice.Position, bitrate: Int, source: AppleCameraSource) {
    self.position = position
    self.source = source
    target = bitrate
  }

  var active: Bool { lock.withLock { !cancelled } }
  var bitrate: Int {
    get { lock.withLock { target } }
    set { lock.withLock { target = newValue } }
  }

  func publish(_ sending: Bool, output: @escaping (AppleVideoEncoder.Frame) -> Void,
               failure: @escaping @MainActor () -> Void) {
    lock.withLock {
      guard !cancelled else { return }
      generation += 1
      let ticket = generation
      encoder?.close()
      encoder = nil
      if sending {
        encoder = AppleVideoEncoder(output: { [weak self] frame in
          if self?.live(ticket) == true { output(frame) }
        }, failure: { [weak self] in
          DispatchQueue.main.async {
            if self?.live(ticket) == true { failure() }
          }
        })
      }
    }
  }

  private func live(_ ticket: Int) -> Bool { lock.withLock { !cancelled && generation == ticket } }

  func requestIDR() { lock.withLock { forceIDR = true } }

  func encode(_ pixels: CVPixelBuffer, pts: CMTime, rotation: Int) {
    lock.withLock {
      guard let encoder else { return }
      if encoder.submit(pixels, pts: pts, bitrate: target, rotation: rotation, forceIDR: forceIDR) {
        forceIDR = false
      }
    }
  }

  func cancel() {
    lock.withLock {
      cancelled = true
      encoder?.close()
      encoder = nil
    }
  }
}
