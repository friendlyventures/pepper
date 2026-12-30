import AVFoundation
#if os(iOS)
import UIKit
#endif
#if os(macOS)
import AppKit

/// This owns only local publication. Minimizing or switching apps is fine
/// while presenting. Returning to the session never starts a source.
@MainActor private final class CapturePrivacy: NSObject {
  private let workspace: NotificationCenter
  private let application: NotificationCenter
  private let locks: NotificationCenter
  private let stop: () -> Void
  private var away = false
  private var sleeping = false
  private var locked = false
  var permitsStart: Bool { !away && !sleeping && !locked }

  init(notifications: NotificationCenter?, stop: @escaping () -> Void) {
    workspace = notifications ?? NSWorkspace.shared.notificationCenter
    application = notifications ?? NotificationCenter.default
    locks = notifications ?? DistributedNotificationCenter.default()
    self.stop = stop
    super.init()
    for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification,
                 NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification] {
      workspace.addObserver(self, selector: #selector(change), name: name, object: nil)
    }
    application.addObserver(self, selector: #selector(change), name: NSApplication.didBecomeActiveNotification, object: nil)
    // The lock-only name is undocumented and delivery isn't guaranteed.
    // Treat this solely as a stop request. Ignore payloads and unlock broadcasts.
    let lock = Notification.Name("com.apple.screenIsLocked")
    if let distributed = locks as? DistributedNotificationCenter {
      distributed.addObserver(self, selector: #selector(change), name: lock, object: nil,
                              suspensionBehavior: .deliverImmediately)
    } else {
      locks.addObserver(self, selector: #selector(change), name: lock, object: nil)
    }
  }

  @objc private nonisolated func change(_ event: Notification) {
    let name = event.name
    if Thread.isMainThread {
      MainActor.assumeIsolated { update(name) }
    } else {
      DispatchQueue.main.async { [weak self] in self?.update(name) }
    }
  }

  private func update(_ name: Notification.Name) {
    switch name {
    case NSWorkspace.sessionDidResignActiveNotification: away = true
    case NSWorkspace.sessionDidBecomeActiveNotification: away = false
    case NSWorkspace.screensDidSleepNotification: sleeping = true
    case NSWorkspace.screensDidWakeNotification: sleeping = false
    case NSApplication.didBecomeActiveNotification: locked = false
    default: locked = true
    }
    if !permitsStart { stop() }
  }

  deinit {
    workspace.removeObserver(self)
    application.removeObserver(self)
    locks.removeObserver(self)
  }
}
#endif

/// Local, synchronous Rust operations only. Signaling, audio and codec work
/// all have separate queues. No sample or transport address crosses into JS.
private struct VideoPort {
  let handle: UInt64

  struct Status: Decodable {
    let ready, keyframe: Bool
    let generation, epoch, remoteEpoch: UInt64
    let local, remote: String
  }

  private func command<T: Decodable>(_ json: String) -> T? {
    guard let reply = pepper_voice_video(handle, json) else { return nil }
    defer { pepper_iroh_free(reply) }
    return try? JSONDecoder().decode(T.self, from: Data(bytes: reply, count: strlen(reply)))
  }

  func enable() -> Bool {
    let reply: [String: Bool]? = command(#"{"op":"enable"}"#)
    return reply?["ok"] == true
  }

  func upgrade() -> Bool {
    let reply: [String: Bool]? = command(#"{"op":"upgrade"}"#)
    return reply?["ok"] == true
  }

  func detach() {
    let _: [String: Bool]? = command(#"{"op":"detach"}"#)
  }

  func status() -> Status? { command(#"{"op":"status"}"#) }

  func source(_ name: String, generation: UInt64) -> UInt64? {
    let result: [String: UInt64]? = command(
      #"{"op":"source","generation":\#(generation),"source":"\#(name)"}"#)
    return result?["epoch"]
  }

  func requestIDR(_ generation: UInt64) {
    let _: [String: Bool]? = command(#"{"op":"keyframe","generation":\#(generation)}"#)
  }

  func send(_ frame: AppleVideoEncoder.Frame, generation: UInt64, epoch: UInt64, kind: UInt8 = 1) -> Bool {
    let stamp = frame.pts.convertScale(1_000_000, method: .default)
    guard stamp.isNumeric, stamp.value >= 0, !frame.bytes.isEmpty else { return false }
    var meta = PepperVideoMetadata(generation: generation, epoch: epoch, timestamp_us: UInt64(stamp.value),
      width: UInt16(frame.width), height: UInt16(frame.height), kind: kind, keyframe: frame.idr ? 1 : 0)
    return frame.bytes.withUnsafeBytes { raw in
      pepper_voice_video_send(handle, &meta, raw.bindMemory(to: UInt8.self).baseAddress!, raw.count)
    }
  }
}

@MainActor final class AppleVisualSession {
  // A headless Mac can still share or receive a screen. Keep the build
  // gate separate from the current camera inventory and user consent.
  nonisolated static let supported = ["NSMicrophoneUsageDescription", "NSCameraUsageDescription"].allSatisfy {
    guard let purpose = Bundle.main.object(forInfoDictionaryKey: $0) as? String else { return false }
    return !purpose.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
  nonisolated static var cameraAvailable: Bool {
    supported && AppleCamera.Permission.system.present(.front)
  }

  nonisolated static let inactive: [String: Any] = [
    "ready": false, "generation": 0, "local": "off", "remote": "off"
  ]

  nonisolated static func enable(_ handle: UInt64) -> Bool { VideoPort(handle: handle).enable() }

  // Called only after the authenticated owner response confirms the pair.
  // No source or device is requested here. Wait for mutual transport readiness.
  nonisolated static func upgrade(_ handle: UInt64) -> Bool { VideoPort(handle: handle).upgrade() }

  private let id: String
  private let port: VideoPort
  private let permission: AppleCamera.Permission
  private let makeSource: () -> AppleCameraSource
  private var timer: DispatchSourceTimer?
  private var closed = false
  private var foreground = true
  private var generation: UInt64 = 0
  private var epoch: UInt64?
  private var camera: AppleCamera?
  #if os(iOS)
  private var screen: (any IOSScreenSelection)?
  #else
  private var screen: CallScreen?
  private var privacy: CapturePrivacy?
  #endif

  private var canStart: Bool {
    #if os(macOS)
    foreground && privacy?.permitsStart == true
    #else
    foreground && UIApplication.shared.isProtectedDataAvailable
    #endif
  }
  private var screenEpoch: UInt64?
  private var selection: AppleVoiceSession.Resolve?
  private var position: AVCaptureDevice.Position = .front
  private var attempt = 0
  private var completion: AppleVoiceSession.Resolve?
  private var remoteEpoch: UInt64?
  private var remoteSource: String?
  private var remoteSize: CGSize?
  private var nextRefresh = DispatchTime.now()
  private var receiver: VideoReceiver?
  private let pullQueue = DispatchQueue(label: "com.pepper.video.receive", qos: .userInitiated)

  init(id: String, handle: UInt64, permission: AppleCamera.Permission = .system,
       notifications: NotificationCenter? = nil,
       makeSource: @escaping () -> AppleCameraSource = { AppleCameraCapture() }) {
    self.id = id
    port = VideoPort(handle: handle)
    self.permission = permission
    self.makeSource = makeSource
    #if os(macOS)
    privacy = CapturePrivacy(notifications: notifications) { [weak self] in
      self?.stopScreen(signal: true)
      self?.stopCamera(signal: true)
    }
    #endif
    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.setEventHandler { [weak self] in self?.poll() }
    timer.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(8))
    self.timer = timer
    timer.resume()
  }

  func close() {
    guard !closed else { return }
    closed = true
    #if os(macOS)
    privacy = nil
    #endif
    timer?.cancel()
    timer = nil
    stopScreen(signal: true)
    stopCamera(signal: true)
    clearRemote()
  }

  func detach() {
    close()
    port.detach()
  }

  func setForeground(_ value: Bool) {
    guard !closed, foreground != value else { return }
    foreground = value
    if !value {
      stopCamera(signal: true)
      clearRemote()
      if selection != nil { stopScreen(signal: true) }
      if screen == nil { timer?.schedule(deadline: .distantFuture) }
    } else {
      timer?.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(8))
      if let state = reconcile(), state.remote == "camera" || state.remote == "screen" {
        port.requestIDR(generation)
      }
    }
  }

  func status() -> [String: Any] {
    guard let snapshot = reconcile() else { return Self.inactive }
    var local = camera?.state == .sending ? "camera" : "off"
    if screenEpoch != nil { local = "screen" }
    var result: [String: Any] = ["ready": true, "generation": generation, "local": local,
      "remote": ["camera", "screen"].contains(snapshot.remote) ? snapshot.remote : "off"]
    if let remoteSize {
      result["remoteWidth"] = Int(remoteSize.width)
      result["remoteHeight"] = Int(remoteSize.height)
    }
    return result
  }

  // A new generation never inherits a permission callback, camera or frame.
  private func reconcile() -> VideoPort.Status? {
    guard !closed else { return nil }
    let state = port.status()
    let next = state?.ready == true ? state?.generation ?? 0 : 0
    if next != generation {
      generation = next
      stopScreen()
      stopCamera()
      clearRemote()
    }
    guard let state, next != 0 else { return nil }
    if let screenEpoch, state.epoch != screenEpoch || state.local != "screen" { stopScreen() }
    if let epoch, state.epoch != epoch || state.local != "camera" { stopCamera() }
    if let remoteEpoch, state.remoteEpoch != remoteEpoch || state.remote != remoteSource {
      clearRemote()
    }
    return state
  }

  func setCamera(_ enabled: Bool, resolve: @escaping AppleVoiceSession.Resolve) {
    if !enabled {
      stopCamera(signal: true)
      resolve(true)
      return
    }
    guard screen == nil, permission.present(.front) else { resolve(false); return }
    guard canStart, reconcile() != nil, camera == nil, completion == nil else { resolve(false); return }
    completion = resolve
    attempt += 1
    let ticket = attempt
    switch permission.status() {
    case .authorized: startCamera(ticket)
    case .notDetermined:
      permission.request { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, self.attempt == ticket else { return }
          if granted { self.startCamera(ticket) } else { self.stopCamera() }
        }
      }
    default: stopCamera()
    }
  }

  private func startCamera(_ ticket: Int) {
    guard canStart, reconcile() != nil, attempt == ticket, permission.present(.front),
          permission.status() == .authorized,
          let epoch = port.source("camera", generation: generation) else { stopCamera(); return }
    self.epoch = epoch
    position = .front
    // Capture the exact publication that authorized this encoder. A retired
    // callback cannot publish using a replacement camera's token.
    let camera = AppleCamera(permission: permission, makeSource: makeSource,
      preview: { [weak self] pixels, front in
        guard let self, self.attempt == ticket, self.reconcile() != nil, self.epoch == epoch else { return }
        PepperCallVideo.show(pixels, id: self.id, local: true, mirror: front)
      },
      output: { [weak self, port, generation] frame in
        if !port.send(frame, generation: generation, epoch: epoch) {
          DispatchQueue.main.async { [weak self] in
            guard let self, self.attempt == ticket else { return }
            self.camera?.requestIDR()
          }
        }
      },
      state: { [weak self] state in
        guard let self, self.attempt == ticket else { return }
        switch state {
        case .sending:
          guard self.reconcile() != nil, self.attempt == ticket else { return }
          self.finish(true)
        case .requesting: break
        default: self.stopCamera(signal: true)
        }
      })
    self.camera = camera
    camera.start(position: position, sending: true, bitrate: 1_800_000)
    if camera.state == .stopped { stopCamera(signal: true) }
  }

  #if os(iOS)
  func flip(_ resolve: @escaping AppleVoiceSession.Resolve) {
    guard reconcile() != nil, permission.canFlip, let camera, camera.state == .sending,
          completion == nil else { resolve(false); return }
    completion = resolve
    position = position == .front ? .back : .front
    PepperCallVideo.show(nil, id: id, local: true)
    camera.switchCamera(to: position)
  }
  #endif

  private func finish(_ ok: Bool) {
    let resolve = completion
    completion = nil
    resolve?(ok)
  }

  private func stopCamera(signal: Bool = false) {
    attempt += 1
    if signal, let epoch, let current = port.status(), current.generation == generation,
       current.epoch == epoch, current.local == "camera" {
      _ = port.source("off", generation: generation)
    }
    epoch = nil
    camera?.close()
    camera = nil
    PepperCallVideo.show(nil, id: id, local: true)
    finish(false)
  }

  func setScreen(_ enabled: Bool, resolve: @escaping AppleVoiceSession.Resolve) {
    if !enabled {
      stopScreen(signal: true)
      resolve(true)
      return
    }
    guard canStart, reconcile()?.local == "off", screen == nil, camera == nil, completion == nil else {
      resolve(false)
      return
    }
    let authorized = generation
    let valid = { [weak self] in
      guard let self, let state = self.port.status() else { return false }
      return !self.closed && state.ready && state.generation == authorized
    }
    let selected: () -> ((AppleVideoEncoder.Frame) -> Bool)? = { [weak self] in
      guard let self, let callback = self.selection,
            self.reconcile()?.local == "off", self.generation == authorized,
            let token = self.port.source("screen", generation: authorized) else { return nil }
      self.screenEpoch = token
      self.selection = nil
      callback(true)
      return { [port = self.port] frame in
        port.send(frame, generation: authorized, epoch: token, kind: 2)
      }
    }
    let stopped: () -> Void = { [weak self] in self?.stopScreen(signal: true) }
    #if os(iOS)
    let chooser: any IOSScreenSelection
    if #available(iOS 27, *) {
      chooser = CallScreen(valid: valid, selected: selected, stopped: stopped)
    } else {
      chooser = LegacyScreen(valid: valid, selected: selected, stopped: stopped)
    }
    #else
    let chooser = CallScreen(valid: valid, selected: selected, stopped: stopped)
    #endif
    selection = resolve
    screen = chooser
    chooser.present()
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self, weak chooser] in
      guard let self, let chooser, self.screen === chooser, self.selection != nil else { return }
      self.stopScreen(signal: true)
    }
  }

  private func stopScreen(signal: Bool = false) {
    if signal, let screenEpoch, let current = port.status(), current.generation == generation,
       current.epoch == screenEpoch, current.local == "screen" {
      _ = port.source("off", generation: generation)
    }
    screenEpoch = nil
    screen?.close()
    screen = nil
    if !foreground { timer?.schedule(deadline: .distantFuture) }
    let resolve = selection
    selection = nil
    resolve?(false)
  }

  private func clearRemote() {
    receiver?.close()
    receiver = nil
    remoteEpoch = nil
    remoteSource = nil
    remoteSize = nil
    PepperCallVideo.show(nil, id: id, local: false)
  }

  private func poll() {
    let state = reconcile()
    if state?.keyframe == true {
      camera?.requestIDR()
      screen?.requestIDR()
    }
    guard foreground else { return }
    // A static display may never change after we mount or restore the
    // video view. Request one fresh IDR instead of retaining private pixels.
    if let state, state.remote == "screen", receiver != nil, .now() >= nextRefresh,
       PepperCallVideo.needsPresentation(id) {
      nextRefresh = .now() + .seconds(1)
      port.requestIDR(generation)
    }
    guard let state, receiver == nil, state.remote == "camera" || state.remote == "screen" else { return }
    remoteEpoch = state.remoteEpoch
    remoteSource = state.remote
    receiver = VideoReceiver(queue: pullQueue, port: port, state: state) { [weak self] pixels in
      guard let self, self.foreground, self.reconcile() != nil, self.generation == state.generation,
            self.remoteEpoch == state.remoteEpoch, self.remoteSource == state.remote else { return }
      // Publish only the checked clean aperture accepted by a native surface.
      // An offer, decoded but dropped packet, or view bounds cannot set zoom.
      if PepperCallVideo.show(pixels, id: self.id, local: false) {
        self.remoteSize = CVImageBufferGetCleanRect(pixels).size
      }
    }
  }
}

// One pending image per publication. Never make the decoder wait for the
// main thread or discard the last update of a screen that has stopped moving.
private final class LatestVideoFrame {
  private let lock = NSLock()
  private var pending: CVPixelBuffer?
  private var closed = false

  func submit(_ pixels: CVPixelBuffer, display: @escaping @MainActor (CVPixelBuffer) -> Void) {
    let schedule = lock.withLock {
      guard !closed else { return false }
      let empty = pending == nil
      pending = pixels
      return empty
    }
    guard schedule else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let latest = self.lock.withLock {
        defer { self.pending = nil }
        return self.pending
      }
      if let latest { display(latest) }
    }
  }

  func close() {
    lock.withLock {
      closed = true
      pending = nil
    }
  }
}

private final class VideoReceiver {
  private let port: VideoPort
  private let state: VideoPort.Status
  private let decoder: AppleVideoDecoder
  private let frames = LatestVideoFrame()
  private let timer: DispatchSourceTimer
  private var buffer = [UInt8](repeating: 0, count: VideoAnnexB.limit)

  init(queue: DispatchQueue, port: VideoPort, state: VideoPort.Status,
       display: @escaping @MainActor (CVPixelBuffer) -> Void) {
    self.port = port
    self.state = state
    decoder = AppleVideoDecoder(output: { [frames] pixels, _, _ in
      frames.submit(pixels, display: display)
    }, needsIDR: { port.requestIDR(state.generation) })
    timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self] in self?.read() }
    timer.schedule(deadline: .now(), repeating: .milliseconds(12), leeway: .milliseconds(2))
    timer.resume()
  }

  private func read() {
    var meta = PepperVideoMetadata()
    let count = pepper_voice_video_read(port.handle, &meta, &buffer, buffer.count)
    guard count > 0 else { return }
    guard meta.generation == state.generation, meta.epoch == state.remoteEpoch else {
      // A newer publication arrived between status ticks. Do not drain its
      // remaining frames or lose its first IDR without requesting another.
      timer.cancel()
      port.requestIDR(meta.generation)
      return
    }
    guard count <= buffer.count, meta.kind == (state.remote == "camera" ? 1 : 2),
          meta.timestamp_us <= Int64.max, meta.keyframe <= 1 else {
      port.requestIDR(state.generation)
      return
    }
    let pts = CMTime(value: Int64(meta.timestamp_us), timescale: 1_000_000)
    _ = decoder.submit(Data(buffer.prefix(count)), pts: pts,
                       expectedSize: CGSize(width: Int(meta.width), height: Int(meta.height)),
                       expectedIDR: meta.keyframe == 1)
  }

  func close() {
    timer.cancel()
    frames.close()
    decoder.close()
  }
}
