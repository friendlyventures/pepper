import Dispatch
import ExpoModulesCore
import Network
import ScreenCaptureKit
import UIKit

public final class PepperIrohModule: Module {
  private var monitor: NWPathMonitor?
  private var previousPath: NWPath?

  private let voice = AppleVoiceSession(toneFocus: { token, id, active in
    CallTones.shared.speechChanged(token, id: id, active: active)
  })
  private var ringObserver: NSObjectProtocol?

  private static var canShare: Bool {
    guard AppleVisualSession.supported,
          let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String],
          modes.contains("audio") else { return false }
    if #available(iOS 27, *) {
      return modes.contains("screen-capture") && SCContentSharingPicker.shared.isAvailable
    }
    return LegacyScreen.available
  }

  deinit {
    monitor?.cancel()
    if let ringObserver { NotificationCenter.default.removeObserver(ringObserver) }
    voice.invalidate()
  }

  private func reportCost(_ path: NWPath) {
    let unmetered = path.status == .satisfied && !path.usesInterfaceType(.cellular)
      && !path.isExpensive && !path.isConstrained
    sendEvent("onNetworkCost", ["unmetered": unmetered])
  }

  private func startMonitoring() {
    guard monitor == nil else { return }
    let observer = NWPathMonitor()
    monitor = observer
    observer.pathUpdateHandler = { [weak self, weak observer] path in
      guard let self, let observer, self.monitor === observer else { return }
      let previous = self.previousPath
      self.previousPath = path
      self.reportCost(path)
      // The initial report establishes a baseline. A satisfied path can
      // change directly to another one on a Wi-Fi to cellular handoff.
      if let previous, path.status == .satisfied, path != previous {
        pepper_iroh_network_change()
        self.sendEvent("onReconnect")
      }
    }
    observer.start(queue: .main)
  }

  private func stopMonitoring() {
    monitor?.cancel()
    monitor = nil
    previousPath = nil
  }

  public func definition() -> ModuleDefinition {
    let sending = SendWindow()
    let voice = self.voice
    let toneOwner = voice.toneOwner
    Name("PepperIroh")
    Constant("groupVoiceSupported") { AppleVoiceSession.groupVoiceSupported }
    Constant("voiceContinuationSupported") {
      let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
      return modes?.contains("audio") == true
    }
    Constant("videoSupported") { AppleVisualSession.cameraAvailable }
    Constant("flipCameraSupported") { AppleVisualSession.supported && AppleCamera.Permission.system.canFlip }
    Constant("voicePictureInPictureSupported") { AppleVisualSession.supported && CallPicture.supported }
    Constant("screenReceiveSupported") { AppleVisualSession.supported }
    Constant("screenSendSupported") { Self.canShare }
    View(PepperCallVideo.self) {
      Prop("callId") { (view: PepperCallVideo, id: String) in view.callId = id }
      Prop("cameraOnly") { (view: PepperCallVideo, enabled: Bool) in view.cameraOnly = enabled }
      Prop("local") { (view: PepperCallVideo, local: Bool) in view.local = local }
      Prop("contentFit") { (view: PepperCallVideo, fit: String) in view.contentFit = fit }
    }
    Constant("hasReconnectEvents") { true }
    Constant("hasNetworkCost") { true }
    Events("onReconnect", "onNetworkCost", "onRingChange")
    Constant("incomingCallsSupported") { AppleRing.supported && RingProof.supported }
    Constant("ringVideoSupported") { AppleRing.supported && RingProof.supported }
    OnStartObserving("onRingChange") { [weak self] in
      guard let self, AppleRing.supported, ringObserver == nil else { return }
      ringObserver = NotificationCenter.default.addObserver(forName: AppleRing.changed, object: nil, queue: .main) {
        [weak self] event in
        if event.userInfo?["tokenChanged"] as? Bool == true {
          self?.sendEvent("onRingChange", ["tokenChanged": true])
        } else { self?.sendEvent("onRingChange", [:]) }
      }
    }
    OnStopObserving("onRingChange") { [weak self] in
      if let token = self?.ringObserver { NotificationCenter.default.removeObserver(token) }
      self?.ringObserver = nil
    }

    AsyncFunction("ringPermission") { (promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(false); return }
      ring.requestPermission { promise.resolve($0) }
    }
    AsyncFunction("ringToken") { (promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(""); return }
      ring.getToken { promise.resolve($0) }
    }
    AsyncFunction("ringProof") { (route: String, promise: Promise) in
      guard let ring = AppleRing.shared else { promise.reject("ERR_RING", "Unavailable"); return }
      ring.requestProof(route) { proof in
        if let proof { promise.resolve(proof) }
        else { promise.reject("ERR_RING", "Could not verify this device.") }
      }
    }
    AsyncFunction("ringConfigure") { (json: String, promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(false); return }
      ring.queue.async { promise.resolve(ring.configure(json)) }
    }
    AsyncFunction("ringDirectory") { (pairing: String, json: String, promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(false); return }
      ring.queue.async {
        ring.replaceDirectory(pairing: pairing, json: json) { promise.resolve($0) }
      }
    }
    AsyncFunction("ringClear") { (promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(nil); return }
      ring.queue.async {
        if ring.clear() { promise.resolve(nil) }
        else { promise.reject("ERR_RING", "Could not remove call authorization.") }
      }
    }
    AsyncFunction("ringStatus") { (promise: Promise) in
      guard let ring = AppleRing.shared else {
        promise.resolve(#"{"active":false,"state":"idle","callId":null,"muted":false}"#)
        return
      }
      ring.queue.async { promise.resolve(ring.status()) }
    }
    AsyncFunction("ringPresent") { (event: String, expires: Double, promise: Promise) in
      guard let ring = AppleRing.shared, let deadline = UInt64(exactly: expires) else { promise.resolve(false); return }
      ring.queue.async {
        ring.present(["kind": "call", "action": "ring", "event": event, "expires": String(deadline)],
                     required: false, foreground: true) { promise.resolve($0) }
      }
    }
    AsyncFunction("ringAction") { (id: String, action: String, promise: Promise) in
      guard let ring = AppleRing.shared else { promise.resolve(false); return }
      ring.action(id: id, action: action) { promise.resolve($0) }
    }

    OnStartObserving("onNetworkCost") { [weak self] in
      DispatchQueue.main.async {
        if let self, let path = self.previousPath { self.reportCost(path) }
      }
    }
    OnStartObserving("onReconnect") { [weak self] in
      DispatchQueue.main.async { self?.startMonitoring() }
    }
    OnStopObserving("onReconnect") { [weak self] in
      DispatchQueue.main.async { self?.stopMonitoring() }
    }

    // Claim time synchronously at enqueue, before a switch away from the app.
    Function("setSending") { (active: Bool) -> Bool in
      if active { return sending.begin() }
      sending.end()
      return false
    }
    AsyncFunction("waitToRetrySend") { (delayMs: Int, promise: Promise) in
      sending.wait(delayMs) { promise.resolve($0) }
    }
    OnAppEntersForeground { [weak self] in
      voice.setForeground(true)
      sending.foreground()
      if self?.monitor != nil { pepper_iroh_network_change() }
    }
    OnAppEntersBackground { voice.setForeground(false) }
    OnAppContextDestroys {
      AppleRing.shared?.cancelEnrollment()
      Task { @MainActor in CallTones.shared.invalidate(toneOwner) }
      voice.invalidate()
      sending.end()
    }
    OnDestroy {
      AppleRing.shared?.cancelEnrollment()
      Task { @MainActor in CallTones.shared.invalidate(toneOwner) }
      voice.invalidate()
      sending.end()
    }

    AsyncFunction("groupOpen") { (id: String, promise: Promise) in
      voice.groupOpen(id) { promise.resolve($0) }
    }
    AsyncFunction("groupLease") { (id: String, remainingMs: Double, promise: Promise) in
      voice.lease(id, remainingMs: remainingMs, group: true) { promise.resolve($0) }
    }
    AsyncFunction("groupOffer") { (id: String, slot: Double, edgeId: String, caller: Bool, promise: Promise) in
      voice.groupOffer(id, slot: slot, edgeId: edgeId, caller: caller) { promise.resolve($0) }
    }
    AsyncFunction("groupConnect") { (id: String, slot: Double, edgeId: String, remote: String, promise: Promise) in
      voice.groupConnect(id, slot: slot, edgeId: edgeId, remote: remote) { promise.resolve($0) }
    }
    AsyncFunction("groupAdmit") { (id: String, first: String, second: String, muted: Bool, promise: Promise) in
      voice.groupAdmit(id, first: first, second: second, muted: muted) { promise.resolve($0) }
    }
    AsyncFunction("groupAlive") { (id: String, slot: Double, edgeId: String, promise: Promise) in
      voice.groupAlive(id, slot: slot, edgeId: edgeId) { promise.resolve($0) }
    }
    AsyncFunction("groupRevoke") { (id: String, slot: Double, edgeId: String, promise: Promise) in
      voice.groupRevoke(id, slot: slot, edgeId: edgeId) { promise.resolve($0) }
    }
    AsyncFunction("groupMute") { (id: String, muted: Bool, promise: Promise) in
      voice.groupMute(id, muted: muted) { promise.resolve($0) }
    }
    AsyncFunction("groupClose") { (id: String, promise: Promise) in
      voice.groupClose(id) { promise.resolve($0) }
    }

    AsyncFunction("voiceLease") { (id: String, remainingMs: Double, promise: Promise) in
      voice.lease(id, remainingMs: remainingMs) { promise.resolve($0) }
    }
    AsyncFunction("voiceMediaPermission") { (promise: Promise) in
      voice.permission({ promise.resolve($0) }, video: true)
    }
    AsyncFunction("voiceOpenMedia") { (id: String, caller: Bool, promise: Promise) in
      voice.open(id, caller: caller, media: true, resolve: { promise.resolve($0) }) { promise.reject($0, $1) }
    }
    AsyncFunction("voiceAdoptVisual") { (id: String, event: String, promise: Promise) in
      voice.adoptVisual(id, event: event) { promise.resolve($0) }
    }
    AsyncFunction("voiceDetachVisual") { (id: String, event: String, promise: Promise) in
      voice.detachVisual(id, event: event) { promise.resolve($0) }
    }
    AsyncFunction("voiceCameraQuality") { (mode: String, promise: Promise) in
      DispatchQueue.main.async { promise.resolve(AppleVisualSession.chooseCameraQuality(mode)) }
    }
    AsyncFunction("voiceCamera") { (id: String, enabled: Bool, promise: Promise) in
      voice.camera(id, enabled: enabled) { promise.resolve($0) }
    }
    AsyncFunction("voiceScreen") { (id: String, enabled: Bool, promise: Promise) in
      guard !enabled || Self.canShare else { promise.resolve(false); return }
      voice.screen(id, enabled: enabled) { promise.resolve($0) }
    }
    AsyncFunction("voicePictureInPicture") { (id: String, promise: Promise) in
      voice.pictureInPicture(id) { promise.resolve($0) }
    }
    AsyncFunction("voiceStopPictureInPicture") { (id: String, promise: Promise) in
      voice.stopPictureInPicture(id) { promise.resolve($0) }
    }
    AsyncFunction("voiceFlipCamera") { (id: String, promise: Promise) in
      voice.flipCamera(id) { promise.resolve($0) }
    }
    AsyncFunction("voiceVisualStatus") { (id: String, promise: Promise) in
      voice.visualStatus(id) { promise.resolve($0) }
    }
    AsyncFunction("voicePermission") { (promise: Promise) in
      voice.permission { promise.resolve($0) }
    }
    AsyncFunction("voiceOpen") { (id: String, caller: Bool, promise: Promise) in
      voice.open(id, caller: caller, resolve: { promise.resolve($0) }) { promise.reject($0, $1) }
    }
    AsyncFunction("voiceProbe") { (id: String, paired: String, homeOffer: String, promise: Promise) in
      voice.probe(id, paired: paired, homeOffer: homeOffer) { promise.resolve($0) }
    }
    AsyncFunction("voiceConfirm") { (id: String, paired: String, report: String, promise: Promise) in
      voice.confirm(id, paired: paired, report: report) { promise.resolve($0) }
    }
    AsyncFunction("voiceHome") { (id: String, json: String, promise: Promise) in
      voice.home(id, json: json) { promise.resolve($0) }
    }
    AsyncFunction("voiceConnectObserved") { (id: String, remote: String, muted: Bool, promise: Promise) in
      voice.connect(id, offer: remote, muted: muted, observed: true) { promise.resolve($0) }
    }
    AsyncFunction("voiceConnect") { (id: String, offer: String, muted: Bool, promise: Promise) in
      voice.connect(id, offer: offer, muted: muted) { promise.resolve($0) }
    }
    AsyncFunction("voiceMute") { (id: String, muted: Bool, promise: Promise) in
      voice.mute(id, muted: muted) { promise.resolve($0) }
    }
    AsyncFunction("voiceRing") { (id: String, expires: Double, promise: Promise) in
      DispatchQueue.main.async {
        promise.resolve(CallTones.shared.play(toneOwner, id: id, name: "incoming", expiresAt: expires))
      }
    }
    AsyncFunction("voiceTone") { (id: String, cue: String, promise: Promise) in
      DispatchQueue.main.async { promise.resolve(CallTones.shared.play(toneOwner, id: id, name: cue)) }
    }
    AsyncFunction("voiceVideoSpeaker") { (id: String, promise: Promise) in
      voice.videoSpeaker(id) { promise.resolve($0) }
    }
    AsyncFunction("voiceChooseAudioRoute") { (id: String, promise: Promise) in
      voice.chooseAudioRoute(id) { promise.resolve($0) }
    }
    AsyncFunction("voiceAudioRoute") { (id: String, promise: Promise) in
      voice.withAudio(id) { claim, _ in promise.resolve(claim == nil ? "other" : CallRoute.current) }
    }
    AsyncFunction("voiceAlive") { (id: String, promise: Promise) in
      voice.alive(id, resolve: { promise.resolve($0) }) { promise.reject($0, $1) }
    }
    AsyncFunction("voiceClose") { (id: String, promise: Promise) in
      voice.close(id) { _ in promise.resolve() }
    }

    Function("canPreview") { (href: String) in
      LinkPreview(href)?.eligible ?? false
    }

    AsyncFunction("preview") { (href: String) -> String? in
      LinkPreview(href)?.fetch()
    }
    .runOnQueue(DispatchQueue.global(qos: .utility))

    AsyncFunction("request") { (endpointID: String, json: String, promise: Promise) in
      Self.exchange(endpointID, json, nil, promise)
    }
    .runOnQueue(DispatchQueue.global(qos: .userInitiated))

    AsyncFunction("transfer") { (endpointID: String, json: String, id: Double, promise: Promise) in
      guard let token = Self.transferToken(id) else {
        promise.reject("ERR_IROH_INPUT", "Invalid transfer ID.")
        return
      }
      Self.exchange(endpointID, json, token, promise)
    }
    .runOnQueue(DispatchQueue.global(qos: .userInitiated))

    AsyncFunction("transferProgress") { (id: Double) -> Double in
      guard let token = Self.transferToken(id) else { return -1 }
      return pepper_iroh_transfer_progress(token)
    }

    AsyncFunction("transferRoute") { (id: Double) -> Double in
      guard let token = Self.transferToken(id) else { return 0 }
      return pepper_iroh_transfer_route(token)
    }

    AsyncFunction("cancelTransfer") { (id: Double) -> Bool in
      guard let token = Self.transferToken(id) else { return false }
      return pepper_iroh_cancel_transfer(token)
    }
  }

  private static func transferToken(_ id: Double) -> UInt64? {
    guard let token = UInt64(exactly: id), (1...9_007_199_254_740_991).contains(token) else { return nil }
    return token
  }

  // Only the blocking exchanges run on a worker. Progress stays independent.
  private static func exchange(_ endpointID: String, _ json: String, _ id: UInt64?, _ promise: Promise) {
    guard !endpointID.utf8.contains(0), !json.utf8.contains(0) else {
      promise.reject("ERR_IROH_INPUT", "Invalid endpoint ID or request.")
      return
    }
    let reply = id.map { pepper_iroh_transfer(endpointID, json, $0) } ?? pepper_iroh_request(endpointID, json)
    guard let payload = reply.json else {
      let error = reply.error.map { String(cString: $0) } ?? "Unable to reach your node."
      promise.reject("ERR_IROH_REQUEST", error)
      return
    }
    defer { pepper_iroh_free(payload) }
    promise.resolve(String(cString: payload))
  }
}

// UIKit permits beginning and ending background tasks on any thread. Serialize
// the JS queue and the main-thread expiration callback without waiting on JS
// or dispatching synchronously to the main queue.
private final class SendWindow {
  private let lock = NSLock()
  private var task: UIBackgroundTaskIdentifier = .invalid
  private var generation = 0
  private var expired = false

  func begin() -> Bool {
    lock.withLock {
      guard !expired else { return false }
      if task != .invalid { return true }
      generation &+= 1
      let current = generation
      task = UIApplication.shared.beginBackgroundTask(withName: "Send messages") { [weak self] in
        self?.end(expiring: current)
      }
      return task != .invalid
    }
  }

  func foreground() {
    lock.withLock { expired = false }
  }

  func end(expiring: Int? = nil) {
    let id: UIBackgroundTaskIdentifier = lock.withLock {
      guard task != .invalid else { return .invalid }
      if let expiring {
        guard expiring == generation else { return .invalid }
        expired = true
      }
      defer { task = .invalid }
      return task
    }
    if id != .invalid { UIApplication.shared.endBackgroundTask(id) }
  }

  // React Native timers pause in the background. A delayed wake must never
  // grant a retry against a later drain (including after changing accounts).
  func wait(_ delayMs: Int, resume: @escaping (Bool) -> Void) {
    guard let current = lock.withLock({ task == .invalid ? nil : generation }) else {
      resume(false)
      return
    }
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .milliseconds(max(0, delayMs))) {
      resume(self.lock.withLock { self.task != .invalid && current == self.generation })
    }
  }
}
