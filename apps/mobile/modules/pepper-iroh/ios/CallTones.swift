import AVFoundation
import UserNotifications
#if os(iOS)
import UIKit
#else
import AppKit
#endif

// Only one local feedback cue at a time. Never change the microphone
// session, system volume, or transport, and never enqueue future alerts.
@MainActor final class CallTones: NSObject {
  static let shared = CallTones(output: Output())
  nonisolated static let alert = "com.pepper.calls.foreground-ring"
  private enum Cue: String {
    case incoming, connecting, ringback, connected, busy, reconnecting, disconnected
    var terminal: Bool { self == .busy || self == .disconnected }
    var inCall: Bool { self == .connected || self == .reconnecting }
    var looping: Bool {
      self == .incoming || self == .connecting || self == .ringback || self == .reconnecting
    }
  }

  private var system = false
  private var owner: UUID?
  private var call: String?
  private var cue: Cue?
  private var stopPlayer: (() -> Void)?
  private var speech: (owner: UUID, id: String)?
  private var route: (owner: UUID, id: String, uid: String)?
  private var timeout: Task<Void, Never>?
  private var alerts: Task<Void, Never>?

  // The OS remains the sole authority for incoming sounds, including Focus.
  @MainActor struct Output {
    var now: () -> Double = { Date().timeIntervalSince1970 * 1000 }
    #if os(iOS)
    var foreground: () -> Bool = { UIApplication.shared.applicationState == .active }
    #else
    var foreground: () -> Bool = { NSApp.isActive }
    #endif
    // An outgoing call is an explicit playback action. A system
    // permission dialog can leave the application temporarily inactive.
    #if os(iOS)
    var canPlay: () -> Bool = { UIApplication.shared.applicationState != .background }
    #else
    var canPlay: () -> Bool = { true }
    #endif
    var start: (String, Bool, String?) -> (() -> Void)? = { name, loop, device in
      guard let url = Bundle.main.url(forResource: name, withExtension: "wav"),
            let sound = try? AVAudioPlayer(contentsOf: url) else { return nil }
      #if os(macOS)
      if let device { sound.currentDevice = device }
      #else
      guard let release = CallTones.playback() else { return nil }
      #endif
      sound.numberOfLoops = loop ? -1 : 0
      guard sound.play() else {
        #if os(iOS)
        release()
        #endif
        return nil
      }
      return {
        sound.stop()
        #if os(iOS)
        release()
        #endif
      }
    }
    var allowed: @MainActor () async -> Bool = {
      guard Bundle.main.url(forResource: "incoming", withExtension: "wav") != nil else { return false }
      let settings = await UNUserNotificationCenter.current().notificationSettings()
      return settings.authorizationStatus == .authorized && settings.soundSetting == .enabled
    }
    var send: @MainActor (UNNotificationRequest) async throws -> Void = {
      try await UNUserNotificationCenter.current().add($0)
    }
    var clear: () -> Void = {
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: [CallTones.alert])
      center.removeDeliveredNotifications(withIdentifiers: [CallTones.alert])
    }
  }

  #if os(iOS)
  // Borrow an existing speech session without touching its device. Before
  // it exists, use output only. Release before the voice claim snapshots
  // the category, and never undo a category taken by another component.
  private static func playback() -> (() -> Void)? {
    let audio = AVAudioSession.sharedInstance()
    if audio.category == .playAndRecord && audio.mode == .voiceChat { return {} }
    if audio.category == .playback { return {} }
    guard audio.category == .ambient || audio.category == .soloAmbient else { return nil }
    let saved = (audio.category, audio.mode, audio.categoryOptions)
    let restore = {
      guard audio.category == .playback && audio.mode == .default,
            audio.categoryOptions == [.mixWithOthers] else { return }
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
      try? audio.setCategory(saved.0, mode: saved.1, options: saved.2)
    }
    do {
      try audio.setCategory(.playback, mode: .default, options: [.mixWithOthers])
      try audio.setActive(true)
      return restore
    } catch { restore(); return nil }
  }
  #endif

  private let output: Output
  private var deadline: Double?

  init(output: Output) {
    self.output = output
    super.init()
    #if os(iOS)
    NotificationCenter.default.addObserver(self, selector: #selector(resumeRing),
      name: UIApplication.didBecomeActiveNotification, object: nil)
    let stops = [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification,
                 AVAudioSession.mediaServicesWereLostNotification, AVAudioSession.mediaServicesWereResetNotification]
    #else
    let stops = [NSApplication.willTerminateNotification]
    for name in [NSApplication.didResignActiveNotification, NSApplication.didBecomeActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(focusChanged(_:)), name: name, object: nil)
    }
    #endif
    for name in stops {
      NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: name, object: nil)
    }
  }

  @objc private nonisolated func interrupted(_ notification: Notification) {
    #if os(iOS)
    if notification.name == AVAudioSession.interruptionNotification,
       notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.ended.rawValue { return }
    #endif
    Task { @MainActor in self.stop() }
  }

  @objc private func resumeRing() {
    guard cue == .incoming, let deadline, alerts == nil else { return }
    guard output.now() < deadline else { return stop() }
    alerts = Task { await self.ring() }
  }

  #if os(macOS)
  // AppKit posts these on the main thread. Suspend only the output, not the
  // invitation. Its original timeout and the owner's stop remain in force.
  @objc private func focusChanged(_ notification: Notification) {
    guard cue == .incoming else { return }
    let active = notification.name == NSApplication.didBecomeActiveNotification
    guard let deadline else {
      if !active { stop() }
      return
    }
    guard output.now() < deadline else { return stop() }
    if !active {
      silence()
    } else {
      resumeRing()
    }
  }
  #endif

  func systemCall(_ active: Bool) {
    system = active
    if active { stop() }
  }

  // Serialized by the native call owner before claiming audio and after
  // restoring it. JS can request the final sound on either side of close.
  func speechChanged(_ token: UUID, id: String, active: Bool) {
    if active {
      speech = (token, id)
      route = nil
      stop()
      return
    }
    if speech?.owner == token && speech?.id == id { speech = nil }
    guard owner == token, call == id, let cue else { return }
    guard cue.terminal else { return stop() }
    if stopPlayer == nil {
      stop()
      _ = play(token, id: id, name: cue.rawValue)
    }
  }

  #if os(macOS)
  func selectOutput(_ token: UUID, id: String, uid: String) {
    guard speech?.owner == token, speech?.id == id else { return }
    route = (token, id, uid)
    if owner == token, call == id, cue == .reconnecting {
      stop()
      _ = play(token, id: id, name: "reconnecting")
    }
  }
  #endif

  func invalidate(_ token: UUID) {
    if owner == token { stop() }
    if route?.owner == token { route = nil }
  }

  func play(_ token: UUID, id: String, name: String, expiresAt: Double? = nil) -> Bool {
    guard !id.isEmpty, id.utf8.count <= 128 else { return false }
    if name == "stop" {
      if owner == token && call == id { stop() }
      return true
    }
    guard let next = Cue(rawValue: name), !system else { return false }
    if let speech {
      guard speech.owner == token, speech.id == id, next.inCall || next.terminal else { return false }
    } else if next.inCall { return false }
    var lifetime: Double = next.looping ? 30 : 1
    if next == .incoming, let expiresAt {
      let remaining = (expiresAt - output.now()) / 1000
      guard remaining.isFinite, remaining > 0 else { return false }
      lifetime = min(lifetime, remaining)
    } else if !(next == .incoming ? output.foreground() : output.canPlay()) {
      if deadline != nil && owner == token && id == call { stop() }
      return false
    }
    if owner == token && id == call && next == cue { return true }
    stop()
    if next == .incoming {
      deadline = expiresAt
      if output.foreground() { alerts = Task { await self.ring() } }
    } else if !next.terminal || speech == nil {
      let uid = route?.id == id && route?.owner == token ? route?.uid : nil
      guard let release = output.start(name, next.looping, uid) else { return false }
      stopPlayer = release
    }
    owner = token
    call = id
    cue = next
    let until = ContinuousClock.now + .seconds(lifetime)
    timeout = Task {
      do { try await Task.sleep(until: until, clock: .continuous) }
      catch { return }
      self.stop()
    }
    return true
  }

  private func ring() async {
    guard !Task.isCancelled, await output.allowed() else { return }
    // One immediate sound per 2.8 s WAV, always replacing the same slot.
    // No remote alert can use this path. The payload contains no call data.
    let content = UNMutableNotificationContent()
    content.sound = UNNotificationSound(named: UNNotificationSoundName("incoming.wav"))
    let request = UNNotificationRequest(identifier: Self.alert, content: content, trigger: nil)
    while !Task.isCancelled && cue == .incoming && !system && output.foreground() {
      if let deadline, output.now() >= deadline { return }
      do {
        try await output.send(request)
        try await Task.sleep(for: .milliseconds(2800))
      } catch { return }
    }
  }

  private func silence() {
    alerts?.cancel()
    alerts = nil
    if cue == .incoming { output.clear() }
  }

  private func stop() {
    timeout?.cancel()
    timeout = nil
    silence()
    deadline = nil
    stopPlayer?()
    stopPlayer = nil
    owner = nil
    call = nil
    cue = nil
  }
}
