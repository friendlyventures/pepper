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
    var looping: Bool {
      self == .incoming || self == .connecting || self == .ringback || self == .reconnecting
    }
  }

  private var system = false
  private var owner: UUID?
  private var call: String?
  private var cue: Cue?
  private var player: AVAudioPlayer?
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

  private let output: Output
  private var deadline: Double?

  init(output: Output) {
    self.output = output
    super.init()
    #if os(iOS)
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

  #if os(macOS)
  // AppKit posts these on the main thread. Suspend only the output, not the
  // invitation. Its original timeout and the owner's stop remain in force.
  @objc private func focusChanged(_ notification: Notification) {
    let active = notification.name == NSApplication.didBecomeActiveNotification
    guard let deadline else {
      if !active { stop() }
      return
    }
    guard output.now() < deadline else { return stop() }
    if !active {
      silence()
    } else if alerts == nil {
      alerts = Task { await self.ring() }
    }
  }
  #endif

  func systemCall(_ active: Bool) {
    system = active
    if active && cue == .incoming { stop() }
  }

  func invalidate(_ token: UUID) {
    if owner == token { stop() }
  }

  func play(_ token: UUID, id: String, name: String, expiresAt: Double? = nil) -> Bool {
    guard !id.isEmpty, id.utf8.count <= 128 else { return false }
    if name == "stop" {
      if call == id { invalidate(token) }
      return true
    }
    guard let next = Cue(rawValue: name), !(next == .incoming && system) else { return false }
    var lifetime: Double = next.looping ? 30 : 1
    if next == .incoming, let expiresAt {
      let remaining = (expiresAt - output.now()) / 1000
      guard remaining.isFinite, remaining > 0 else { return false }
      lifetime = min(lifetime, remaining)
    } else if !output.foreground() {
      if deadline != nil && owner == token && id == call { stop() }
      return false
    }
    if owner == token && id == call && next == cue { return true }
    stop()
    if next == .incoming {
      deadline = expiresAt
      if output.foreground() { alerts = Task { await self.ring() } }
    } else {
      guard let url = Bundle.main.url(forResource: name, withExtension: "wav"),
            let sound = try? AVAudioPlayer(contentsOf: url) else { return false }
      sound.numberOfLoops = next.looping ? -1 : 0
      guard sound.play() else { return false }
      player = sound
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
    player?.stop()
    player = nil
    owner = nil
    call = nil
    cue = nil
  }
}
