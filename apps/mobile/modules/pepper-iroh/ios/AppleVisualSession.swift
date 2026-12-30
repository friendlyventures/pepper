import AVFoundation
import VideoToolbox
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
    let dual: Bool
  }

  struct Snapshot {
    let camera, screen: Status
    var generation: UInt64 { camera.generation }
    var dual: Bool { camera.dual && screen.dual }
    var remote: String {
      if screen.remote == "screen" { return "screen" }
      return camera.remote == "camera" ? "camera" : "off"
    }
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

  func status(_ track: String) -> Status? {
    command(#"{"op":"status","track":"\#(track)"}"#)
  }

  func snapshot() -> Snapshot? {
    guard let camera = status("camera"), camera.ready,
          let screen = status("screen"), screen.ready,
          camera.generation == screen.generation else { return nil }
    return Snapshot(camera: camera, screen: screen)
  }

  func quality(_ generation: UInt64, mode: String, send: UInt8, receive: UInt8,
               pressure: Bool, presented: UInt32) -> CameraQuality? {
    command(#"{"op":"quality","generation":\#(generation),"mode":"\#(mode)","send":\#(send),"receive":\#(receive),"pressure":\#(pressure),"presented":\#(presented)}"#)
  }

  func screenQuality(_ generation: UInt64, send: UInt8, receive: UInt8,
                     pressure: Bool, presented: UInt32) -> ScreenQuality? {
    command(#"{"op":"screenQuality","generation":\#(generation),"send":\#(send),"receive":\#(receive),"pressure":\#(pressure),"presented":\#(presented)}"#)
  }

  func source(_ track: String, enabled: Bool = true, generation: UInt64) -> UInt64? {
    let name = enabled ? track : "off"
    let result: [String: UInt64]? = command(
      #"{"op":"source","track":"\#(track)","generation":\#(generation),"source":"\#(name)"}"#)
    return result?["epoch"]
  }

  func requestIDR(_ generation: UInt64, track: String) {
    let _: [String: Bool]? = command(#"{"op":"keyframe","track":"\#(track)","generation":\#(generation)}"#)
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
    "dual": false, "localCamera": false, "remoteCamera": false,
    "ready": false, "generation": 0, "local": "off", "remote": "off"
  ]

  nonisolated static func enable(_ handle: UInt64) -> Bool { VideoPort(handle: handle).enable() }

  // Called only after the authenticated owner response confirms the pair.
  // No source or device is requested here. Wait for mutual transport readiness.
  nonisolated static func upgrade(_ handle: UInt64) -> Bool { VideoPort(handle: handle).upgrade() }

  private static var mode = "auto"
  static func chooseCameraQuality(_ value: String) -> Bool {
    guard ["auto", "save", "hd"].contains(value) else { return false }
    mode = value
    return true
  }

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
  typealias ScreenFactory = (@escaping () -> Bool, @escaping () -> ((AppleVideoEncoder.Frame) -> Bool)?,
                             @escaping () -> Void) -> any AppleScreenSelection
  private let makeScreen: ScreenFactory
  private var screen: (any AppleScreenSelection)?
  private var screenAttempt = 0
  #if os(iOS)
  private var picture: CallPicture?
  private var lockObserver: NSObjectProtocol?
  private var locked = false

  private var mayReceive: Bool {
    !locked && UIApplication.shared.isProtectedDataAvailable && (foreground || picture?.presenting == true)
  }

  func startPicture(_ resolve: @escaping AppleVoiceSession.Resolve) {
    guard canStart, !locked, UIApplication.shared.applicationState == .active, let picture,
          let state = reconcile(), state.remote == "camera" || state.remote == "screen",
          remoteSize != nil else { resolve(false); return }
    picture.update(size: remoteSize, foreground: true, receiving: true)
    picture.start(resolve)
  }

  func stopPicture() -> Bool { picture?.stop() ?? false }

  private func pictureChanged() {
    guard !closed else { return }
    if mayReceive {
      timer?.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(8))
      if picture?.presenting == true, let state = reconcile(), state.remote == "screen" {
        nextRefresh = .now() + .seconds(1)
        port.requestIDR(generation, track: "screen")
      }
    } else {
      clearRemote()
      if screen == nil { timer?.schedule(deadline: .distantFuture) }
    }
  }
  #else
  private var mayReceive: Bool { foreground }
  private var privacy: CapturePrivacy?
  private var displayActivity: CallActivity?
  private var lastStatus = ContinuousClock.now
  #endif

  private var canStart: Bool {
    #if os(macOS)
    foreground && privacy?.permitsStart == true
    #else
    foreground && !locked && UIApplication.shared.isProtectedDataAvailable
    #endif
  }
  private var screenEpoch: UInt64?
  private var selection: AppleVoiceSession.Resolve?
  private var position: AVCaptureDevice.Position = .front
  private var attempt = 0
  private var completion: AppleVoiceSession.Resolve?
  private var cameraReceiver: VideoReceiver?
  private var screenReceiver: VideoReceiver?
  private var remoteSize: CGSize?
  private var nextRefresh = DispatchTime.now()
  private var nextQuality = DispatchTime.now()
  private var cameraPresented: UInt32 = 0
  private var cameraDrops = 0
  private var screenPresented: UInt32 = 0
  private var screenDrops = 0
  private var reader: VideoReader?
  private let pullQueue = DispatchQueue(label: "com.pepper.video.receive", qos: .userInitiated)

  init(id: String, handle: UInt64, permission: AppleCamera.Permission = .system,
       notifications: NotificationCenter? = nil, makeScreen: ScreenFactory? = nil,
       makeSource: @escaping () -> AppleCameraSource = { AppleCameraCapture() }) {
    self.id = id
    port = VideoPort(handle: handle)
    self.permission = permission
    self.makeSource = makeSource
    self.makeScreen = makeScreen ?? { valid, selected, stopped in
      #if os(iOS)
      if #available(iOS 27, *) {
        return CallScreen(valid: valid, selected: selected, stopped: stopped)
      }
      return LegacyScreen(valid: valid, selected: selected, stopped: stopped)
      #else
      return CallScreen(valid: valid, selected: selected, stopped: stopped)
      #endif
    }
    #if os(iOS)
    if CallPicture.supported {
      picture = CallPicture(id: id) { [weak self] in self?.pictureChanged() }
    }
    lockObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.locked = true
        self.stopScreen(signal: true)
        self.picture?.invalidate()
        self.stopCamera(signal: true)
        self.clearRemote()
      }
    }
    #else
    privacy = CapturePrivacy(notifications: notifications) { [weak self] in
      self?.displayActivity = nil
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
    #if os(iOS)
    if let lockObserver { NotificationCenter.default.removeObserver(lockObserver) }
    picture?.invalidate()
    picture = nil
    #else
    privacy = nil
    displayActivity = nil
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
      #if os(macOS)
      displayActivity = nil
      #endif
      stopCamera(signal: true)
      if !mayReceive { clearRemote() }
      else { PepperCallVideo.show(nil, id: id, local: false, cameraOnly: true) }
      if selection != nil { stopScreen(signal: true) }
      if !mayReceive && screen == nil { timer?.schedule(deadline: .distantFuture) }
    } else {
      #if os(iOS)
      locked = false
      #endif
      timer?.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(8))
      if let state = reconcile() {
        if state.camera.remote == "camera" { port.requestIDR(generation, track: "camera") }
        if state.screen.remote == "screen" { port.requestIDR(generation, track: "screen") }
      }
    }
  }

  func status() -> [String: Any] {
    guard let snapshot = reconcile() else { return Self.inactive }
    #if os(macOS)
    lastStatus = .now
    #endif
    let localCamera = camera?.state == .sending
    let local = screenEpoch != nil ? "screen" : localCamera ? "camera" : "off"
    var result: [String: Any] = ["ready": true, "generation": generation, "local": local,
      "remote": snapshot.remote, "dual": snapshot.dual, "localCamera": localCamera,
      "remoteCamera": snapshot.camera.remote == "camera"]
    #if os(iOS)
    if picture?.active == true { result["pictureActive"] = true }
    if foreground && mayReceive && picture?.takeRestoreRequest() == true { result["restorePicture"] = true }
    #endif
    if let remoteSize {
      result["remoteWidth"] = Int(remoteSize.width)
      result["remoteHeight"] = Int(remoteSize.height)
    }
    return result
  }

  // A new generation never inherits a permission callback, camera or frame.
  private func reconcile() -> VideoPort.Snapshot? {
    guard !closed else { return nil }
    let state = port.snapshot()
    let next = state?.generation ?? 0
    if next != generation {
      #if os(iOS)
      picture?.invalidate()
      #endif
      generation = next
      stopScreen()
      stopCamera()
      clearRemote()
    }
    guard let state, next != 0 else { return nil }
    if let screenEpoch, state.screen.epoch != screenEpoch || state.screen.local != "screen" { stopScreen() }
    if let epoch, state.camera.epoch != epoch || state.camera.local != "camera" { stopCamera() }
    if mayReceive { updateReceivers(state) }
    return state
  }

  func setCamera(_ enabled: Bool, resolve: @escaping AppleVoiceSession.Resolve) {
    if !enabled {
      stopCamera(signal: true)
      resolve(true)
      return
    }
    guard canStart, let state = reconcile(), state.camera.local == "off",
          state.dual || screen == nil, camera == nil, completion == nil, permission.present(.front)
    else { resolve(false); return }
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
    guard canStart, let state = reconcile(), state.dual || screen == nil, state.camera.local == "off",
          attempt == ticket, permission.present(.front),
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
    if signal, let epoch, let current = port.status("camera"), current.generation == generation,
       current.epoch == epoch, current.local == "camera" {
      _ = port.source("camera", enabled: false, generation: generation)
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
    guard canStart, let state = reconcile(), state.screen.local == "off", screen == nil,
          state.dual || (camera == nil && completion == nil) else {
      resolve(false)
      return
    }
    screenAttempt += 1
    let ticket = screenAttempt
    let authorized = generation
    let valid = { [weak self] in
      guard let self, self.screenAttempt == ticket, let state = self.port.status("screen") else { return false }
      return !self.closed && state.ready && state.generation == authorized
    }
    let selected: () -> ((AppleVideoEncoder.Frame) -> Bool)? = { [weak self] in
      guard let self, self.screenAttempt == ticket, self.canStart, let callback = self.selection,
            let state = self.reconcile(), self.generation == authorized, state.screen.local == "off",
            state.dual || (self.camera == nil && self.completion == nil),
            let token = self.port.source("screen", generation: authorized) else { return nil }
      self.screenEpoch = token
      self.selection = nil
      callback(true)
      return { [port = self.port] frame in
        port.send(frame, generation: authorized, epoch: token, kind: 2)
      }
    }
    let chooser = makeScreen(valid, selected, { [weak self] in
      guard let self, self.screenAttempt == ticket else { return }
      self.stopScreen(signal: true)
    })
    selection = resolve
    screen = chooser
    chooser.present()
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self, weak chooser] in
      guard let self, let chooser, self.screen === chooser, self.selection != nil else { return }
      self.stopScreen(signal: true)
    }
  }

  private func stopScreen(signal: Bool = false) {
    screenAttempt += 1
    if signal, let screenEpoch, let current = port.status("screen"), current.generation == generation,
       current.epoch == screenEpoch, current.local == "screen" {
      _ = port.source("screen", enabled: false, generation: generation)
    }
    screenEpoch = nil
    screen?.close()
    screen = nil
    if !foreground && !mayReceive { timer?.schedule(deadline: .distantFuture) }
    let resolve = selection
    selection = nil
    resolve?(false)
  }

  private func clearRemote() {
    reader?.close()
    reader = nil
    cameraReceiver?.close()
    screenReceiver?.close()
    cameraReceiver = nil
    screenReceiver = nil
    cameraPresented = 0
    cameraDrops = 0
    screenPresented = 0
    screenDrops = 0
    remoteSize = nil
    PepperCallVideo.show(nil, id: id, local: false)
    PepperCallVideo.show(nil, id: id, local: false, cameraOnly: true)
  }

  // A source may arrive or retire without changing the other track's
  // publication. Retain that decoder and its H.264 reference frames.
  private func updateReceivers(_ state: VideoPort.Snapshot) {
    let cameraEpoch = state.camera.remote == "camera" ? state.camera.remoteEpoch : nil
    let screenEpoch = state.screen.remote == "screen" ? state.screen.remoteEpoch : nil
    let cameraChanged = cameraReceiver?.epoch != cameraEpoch
    let screenChanged = screenReceiver?.epoch != screenEpoch
    guard cameraChanged || screenChanged else { return }
    reader?.close()
    reader = nil
    if screenChanged || screenEpoch == nil {
      remoteSize = nil
      PepperCallVideo.show(nil, id: id, local: false)
    }
    if cameraChanged || screenEpoch == nil {
      PepperCallVideo.show(nil, id: id, local: false, cameraOnly: true)
    }
    if cameraChanged {
      cameraReceiver?.close()
      cameraPresented = 0
      cameraDrops = 0
      cameraReceiver = cameraEpoch.map { receive(state.camera, epoch: $0) }
    }
    if screenChanged {
      screenReceiver?.close()
      screenPresented = 0
      screenDrops = 0
      nextRefresh = .now()
      screenReceiver = screenEpoch.map { receive(state.screen, epoch: $0) }
    }
    if cameraReceiver != nil || screenReceiver != nil {
      reader = VideoReader(queue: pullQueue, port: port, camera: cameraReceiver, screen: screenReceiver)
    }
  }

  private func receive(_ track: VideoPort.Status, epoch: UInt64) -> VideoReceiver {
    VideoReceiver(port: port, state: track) { [weak self] pixels in
      guard let self, self.mayReceive, let state = self.reconcile(),
            state.generation == track.generation else { return }
      let camera = track.remote == "camera"
      let current = camera ? state.camera : state.screen
      guard current.remote == track.remote, current.remoteEpoch == epoch else { return }
      // The primary surface always follows the screen. A camera inset is
      // independent of both the shared content's zoom and the local preview.
      let inset = camera && state.remote == "screen"
      guard !inset || self.foreground else { return }
      if PepperCallVideo.show(pixels, id: self.id, local: false, cameraOnly: inset) {
        if !inset { self.remoteSize = CVImageBufferGetCleanRect(pixels).size }
        if camera { self.cameraPresented &+= 1 }
        else { self.screenPresented &+= 1 }
      } else if PepperCallVideo.needsPresentation(self.id, cameraOnly: inset) {
        if camera { self.cameraDrops += 1 }
        else { self.screenDrops += 1 }
      }
    }
  }

  private func updateQuality(_ state: VideoPort.Snapshot) {
    guard .now() >= nextQuality else { return }
    nextQuality = .now() + .milliseconds(500)
    let visibleCamera = state.remote == "screen" ? foreground && mayReceive : mayReceive
    let fps = state.camera.remote == "camera" && visibleCamera
      ? PepperCallVideo.receiverFPS(id, cameraOnly: state.remote == "screen") : 0
    let send = camera?.tiers ?? 0
    let thermal = ProcessInfo.processInfo.thermalState
    let stressed = thermal == .serious || thermal == .critical
    if screenEpoch != nil || state.remote == "screen" {
      let visible = state.remote == "screen" && mayReceive ? PepperCallVideo.receiverFPS(id) : 0
      let fast = visible >= 60 && VTIsHardwareDecodeSupported(kCMVideoCodecType_H264)
      let tiers: UInt8 = visible == 0 ? 0 : fast ? 7 : 3
      let pressure = stressed || screenDrops >= 2 || screen?.overloaded == true
      if let next = port.screenQuality(generation, send: screen?.tiers ?? 0, receive: tiers,
                                       pressure: pressure, presented: screenPresented) {
        screen?.adapt(next)
      }
      screenDrops = 0
    }
    guard send != 0 || state.camera.remote == "camera" else { return }
    let receive: UInt8 = fps == 0 ? 0 : !VTIsHardwareDecodeSupported(kCMVideoCodecType_H264) ? 3 : fps >= 60 ? 31 : 11
    let backlog = camera?.consumePressure() ?? false
    let quality = port.quality(generation, mode: Self.mode, send: send, receive: receive,
                               pressure: stressed || backlog || cameraDrops >= 2, presented: cameraPresented)
    cameraDrops = 0
    if let quality { camera?.adapt(quality) }
  }

  private func poll() {
    let state = reconcile()
    if let state { updateQuality(state) }
    if state?.camera.keyframe == true { camera?.requestIDR() }
    if state?.screen.keyframe == true { screen?.requestIDR() }
    #if os(macOS)
    // A negotiated track, pending permission or open picker has no media.
    // A presenter can work in another app while sharing a static screen.
    let publishing = screenEpoch != nil || camera?.state == .sending
    let viewing = (cameraReceiver != nil || screenReceiver != nil) && PepperCallVideo.remoteVisible(id)
    if canStart && state != nil && (publishing || viewing) && ContinuousClock.now - lastStatus <= .seconds(45) {
      if displayActivity == nil {
        displayActivity = CallActivity(.idleDisplaySleepDisabled, reason: "Pepper video or screen sharing")
      }
    } else {
      displayActivity = nil
    }
    #endif
    #if os(iOS)
    picture?.update(size: remoteSize, foreground: foreground && mayReceive,
                    receiving: state?.remote == "camera" || state?.remote == "screen")
    #endif
    guard mayReceive else {
      if reader != nil { clearRemote() }
      if !foreground && screen == nil { timer?.schedule(deadline: .distantFuture) }
      return
    }
    // A static display may never change after we mount or restore the
    // video view. Request one fresh IDR instead of retaining private pixels.
    if screenReceiver != nil, .now() >= nextRefresh, PepperCallVideo.needsPresentation(id) {
      nextRefresh = .now() + .seconds(1)
      port.requestIDR(generation, track: "screen")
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

// One consumer owns the interleaved FFI read. Two competing timers could
// take each other's frames, particularly the first IDR of a static share.
private final class VideoReader {
  private let port: VideoPort
  private let camera, screen: VideoReceiver?
  private let timer: DispatchSourceTimer
  private var buffer = [UInt8](repeating: 0, count: VideoAnnexB.limit)
  private var invalid = Set<UInt8>()

  init(queue: DispatchQueue, port: VideoPort, camera: VideoReceiver?, screen: VideoReceiver?) {
    self.port = port
    self.camera = camera
    self.screen = screen
    timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self] in self?.read() }
    timer.schedule(deadline: .now(), repeating: .milliseconds(12), leeway: .milliseconds(2))
    timer.resume()
  }

  private func read() {
    // Bounded drain allows two 60Hz sources to make forward progress.
    for _ in 0..<3 {
      guard !timer.isCancelled else { return }
      var meta = PepperVideoMetadata()
      let count = pepper_voice_video_read(port.handle, &meta, &buffer, buffer.count)
      guard count > 0 else { return }
      guard meta.kind == 1 || meta.kind == 2 else { continue }
      let receiver = meta.kind == 1 ? camera : screen
      guard let receiver, receiver.generation == meta.generation, receiver.epoch == meta.epoch else {
        // A publication arrived between status ticks. Repair only its
        // first missed keyframe, leaving the other stream uninterrupted.
        if invalid.insert(meta.kind).inserted {
          port.requestIDR(meta.generation, track: meta.kind == 1 ? "camera" : "screen")
        }
        continue
      }
      guard count <= buffer.count, meta.timestamp_us <= Int64.max, meta.keyframe <= 1 else {
        port.requestIDR(meta.generation, track: meta.kind == 1 ? "camera" : "screen")
        continue
      }
      receiver.submit(Data(buffer.prefix(count)), meta)
    }
  }

  func close() { timer.cancel() }
}

private final class VideoReceiver {
  let generation, epoch: UInt64
  private let decoder: AppleVideoDecoder
  private let frames = LatestVideoFrame()

  init(port: VideoPort, state: VideoPort.Status, display: @escaping @MainActor (CVPixelBuffer) -> Void) {
    generation = state.generation
    epoch = state.remoteEpoch
    decoder = AppleVideoDecoder(output: { [frames] pixels, _, _ in
      frames.submit(pixels, display: display)
    }, needsIDR: { port.requestIDR(state.generation, track: state.remote) })
  }

  func submit(_ bytes: Data, _ meta: PepperVideoMetadata) {
    let pts = CMTime(value: Int64(meta.timestamp_us), timescale: 1_000_000)
    _ = decoder.submit(bytes, pts: pts, expectedSize: CGSize(width: Int(meta.width), height: Int(meta.height)),
                       expectedIDR: meta.keyframe == 1)
  }

  func close() {
    frames.close()
    decoder.close()
  }
}
