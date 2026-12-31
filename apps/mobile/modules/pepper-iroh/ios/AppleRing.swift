#if os(iOS)
import AVFoundation
import CallKit
import ExpoModulesCore
import PushKit
import UIKit

// This subscriber survives JS suspension, reload and teardown. It never
// takes over the Expo or Pepper message notification delegate.
public final class PepperRingSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication,
                          didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    AppleRing.shared?.launch()
    return true
  }

  public func applicationDidEnterBackground(_ application: UIApplication) {
    AppleRing.shared?.cancelEnrollment()
  }

  public func application(_ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any],
                          fetchCompletionHandler complete: @escaping (UIBackgroundFetchResult) -> Void) {
    guard let ring = AppleRing.shared, application.applicationState == .active,
          let nonce = info["callChallenge"] as? String else { complete(.noData); return }
    ring.challenge(nonce) { complete($0 ? .newData : .noData) }
  }
}

// One serial owner across PushKit, CallKit, the Rust handle and audio.
// React can observe the call but does not own it or answer on the user's behalf.
final class AppleRing: NSObject, PKPushRegistryDelegate {
  static var supported: Bool {
    guard Bundle.main.object(forInfoDictionaryKey: "PepperIncomingCalls") as? Bool == true,
          let microphone = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") as? String,
          !microphone.isEmpty,
          let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] else { return false }
    return modes.contains("audio") && modes.contains("voip") && modes.contains("remote-notification")
  }
  static let shared = supported ? AppleRing() : nil
  static let changed = Notification.Name("com.pepper.ring.changed")
  typealias Reply = (Any?) -> Void

  let queue = DispatchQueue(label: "com.pepper.ring", qos: .userInteractive)
  let provider: CXProvider
  private let controller = CXCallController()
  private var registry: PKPushRegistry?
  private var token: String?
  private var returnedToken: String?
  private var optIn: ContinuousClock.Instant?
  private var proven: ContinuousClock.Instant?
  private var generation = 0
  private var waiting: Reply?
  private var tokenDeadline: ContinuousClock.Instant?
  private var proof: RingProof?
  private(set) var registration: RingRegistration?
  var call: RingCall?
  var ledger = RingLedger()
  var now: UInt64 { UInt64(max(0, Date().timeIntervalSince1970 * 1000)) }
  var authorized: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }

  private override init() {
    let config = CXProviderConfiguration()
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportsVideo = AppleVisualSession.supported
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    provider = CXProvider(configuration: config)
    super.init()
    provider.setDelegate(self, queue: queue)
    for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
                 UIApplication.protectedDataWillBecomeUnavailableNotification,
                 UIApplication.protectedDataDidBecomeAvailableNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(visibilityChanged), name: name, object: nil)
    }
    // A cold launch can race the first unlock or miss its notification.
    // Recheck the installation's own stored grant when returning as well.
    for name in [UIApplication.protectedDataDidBecomeAvailableNotification, UIApplication.didBecomeActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(restoreRegistration), name: name, object: nil)
    }
  }

  @objc private func restoreRegistration(_ notification: Notification) {
    queue.async { [self] in
      guard registration == nil, RingStore.enrolled, let restored = RingStore.read(now: now) else { return }
      if let token, token != restored.token {
        _ = clear()
        notify(rotation: true)
      } else {
        registration = restored
        notify()
      }
    }
  }

  func launch() {
    queue.async { [self] in
      guard RingStore.enrolled else { return }
      registration = RingStore.read(now: now)
      register()
    }
  }

  private func register() {
    guard registry == nil else { return }
    let registry = PKPushRegistry(queue: queue)
    self.registry = registry
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
  }

  func notify(rotation: Bool = false) {
    let active = call != nil
    DispatchQueue.main.async {
      CallTones.shared.systemCall(active)
      NotificationCenter.default.post(name: Self.changed, object: nil,
                                      userInfo: rotation ? ["tokenChanged": true] : nil)
    }
  }

  func requestPermission(_ reply: @escaping Reply) {
    queue.async { [self] in
      cancelPending()
      guard RingProof.supported else { reply(false); return }
      let ticket = generation
      DispatchQueue.main.async {
        guard UIApplication.shared.applicationState == .active else { reply(false); return }
        AVCaptureDevice.requestAccess(for: .audio) { granted in
          self.queue.async {
            guard granted, self.authorized, self.generation == ticket else { reply(false); return }
            self.optIn = .now + .seconds(120)
            reply(true)
          }
        }
      }
    }
  }

  func getToken(_ reply: @escaping Reply) {
    queue.async { [self] in
      guard authorized, waiting == nil, registration != nil || optingIn else { reply(""); return }
      if let token {
        returnedToken = token
        reply(token)
        return
      }
      waiting = reply
      register()
      let deadline = ContinuousClock.now + .seconds(15)
      tokenDeadline = deadline
      queue.asyncAfter(deadline: .now() + 15) {
        guard self.tokenDeadline == deadline else { return }
        self.waiting?("")
        self.waiting = nil
      }
    }
  }

  private var optingIn: Bool { optIn.map { $0 > .now } ?? false }

  private func cancelPending() {
    generation += 1
    optIn = nil
    proven = nil
    returnedToken = nil
    tokenDeadline = nil
    waiting?("")
    waiting = nil
    proof?.finish(nil)
    proof = nil
  }

  func cancelEnrollment() { queue.async { self.cancelPending() } }

  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP, self.registry === registry else { return }
    let next = credentials.token.map { String(format: "%02x", $0) }.joined()
    let previous = token ?? registration?.token
    token = next
    if let previous, next != previous {
      _ = clear()
      notify(rotation: true)
    } else if let reply = waiting {
      tokenDeadline = nil
      waiting = nil
      returnedToken = next
      reply(next)
    }
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP, self.registry === registry else { return }
    token = nil
    _ = clear()
    notify(rotation: true)
  }

  func requestProof(_ route: String, reply: @escaping (String?) -> Void) {
    queue.async { [self] in
      guard authorized, optingIn, proof == nil, proven == nil, let token, returnedToken == token,
            RingRegistration.hex(route), RingProof.supported else { reply(nil); return }
      let pending = RingProof(route: route, token: token, reply: reply)
      proof = pending
      queue.asyncAfter(deadline: .now() + 60) { [weak pending] in
        if let pending, self.proof === pending { self.cancelPending() }
      }
    }
  }

  func challenge(_ nonce: String, complete: @escaping (Bool) -> Void) {
    queue.async { [self] in
      guard let pending = proof, optingIn, authorized, token == pending.token,
            let binding = pending.consume(nonce) else { complete(false); return }
      pending.attest(binding) { [weak pending] value in
        self.queue.async { [weak pending] in
          guard let pending, self.proof === pending else { return }
          guard let value, self.optingIn, self.authorized, self.token == pending.token,
                self.returnedToken == pending.token, .now < pending.deadline else {
            self.cancelPending()
            return
          }
          self.proof = nil
          self.proven = pending.deadline
          pending.finish(value)
        }
      }
      complete(true)
    }
  }

  func configure(_ json: String) -> Bool {
    guard let next = RingRegistration.parse(Data(json.utf8), now: now),
          authorized, token == next.token, returnedToken == token else { return false }
    let renewing = registration.map {
      $0.pairing == next.pairing && $0.owner == next.owner && $0.credential == next.credential &&
        $0.token == next.token && $0.expiresAt > now
    } ?? false
    guard renewing || (optingIn && proven.map { $0 > .now } == true) else { return false }
    if !renewing {
      ledger.invalidateRecovery()
      if let call { end(call, .failed) }
    }
    guard RingStore.write(next) else { return false }
    clearDirectory()
    registration = next
    cancelPending()
    notify()
    return true
  }

  func clear() -> Bool {
    cancelPending()
    clearDirectory()
    ledger.invalidateRecovery()
    registration = nil
    if let call { end(call, .failed) }
    let erased = RingStore.erase()
    notify()
    return erased
  }

  func status() -> String {
    var state: [String: Any] = [
      "active": call != nil, "muted": call?.muted ?? false,
      "state": call?.state.phase.rawValue ?? "idle", "callId": NSNull()
    ]
    if let id = call?.state.callID { state["callId"] = id.uuidString.lowercased() }
    if let registration, authorized, registration.expiresAt > now {
      state["pairing"] = registration.pairing
      state["expiresAt"] = registration.expiresAt
      if call == nil, let event = ledger.fallbackEvent(now: now) { state["fallbackEvent"] = event }
    }
    guard let value = try? JSONSerialization.data(withJSONObject: state) else { return "" }
    return String(decoding: value, as: UTF8.self)
  }

  func action(id: String, action: String, reply: @escaping Reply) {
    queue.async { [self] in
      guard let call, call.state.callID?.uuidString.lowercased() == id, call.state.won,
            call.state.phase == .connected || call.state.phase == .reconnecting else { reply(false); return }
      let item: CXAction
      switch action {
      case "end": item = CXEndCallAction(call: call.uuid)
      case "mute", "unmute": item = CXSetMutedCallAction(call: call.uuid, muted: action == "mute")
      default: reply(false); return
      }
      controller.request(CXTransaction(action: item)) { error in reply(error == nil) }
    }
  }
}
#endif
