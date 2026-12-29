import Dispatch
import ExpoModulesCore
import Network
import UIKit

public final class PepperIrohModule: Module {
  private var monitor: NWPathMonitor?
  private var previousPath: NWPath?

  private let voice = AppleVoiceSession()

  deinit {
    monitor?.cancel()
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
    Name("PepperIroh")
    Constant("hasReconnectEvents") { true }
    Constant("hasNetworkCost") { true }
    Events("onReconnect", "onNetworkCost")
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
      voice.invalidate()
      sending.end()
    }
    OnDestroy {
      voice.invalidate()
      sending.end()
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
