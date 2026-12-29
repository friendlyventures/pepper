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
  static let shared = CallTones()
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

  private override init() {
    super.init()
    #if os(iOS)
    let stops = [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification,
                 AVAudioSession.mediaServicesWereLostNotification, AVAudioSession.mediaServicesWereResetNotification]
    #else
    let stops = [NSApplication.didResignActiveNotification, NSApplication.willTerminateNotification]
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

  private var foreground: Bool {
    #if os(iOS)
    return UIApplication.shared.applicationState == .active
    #else
    return NSApp.isActive
    #endif
  }

  func systemCall(_ active: Bool) {
    system = active
    if active && cue == .incoming { stop() }
  }

  func invalidate(_ token: UUID) {
    if owner == token { stop() }
  }

  func play(_ token: UUID, id: String, name: String) -> Bool {
    guard !id.isEmpty, id.utf8.count <= 128 else { return false }
    if name == "stop" {
      if call == id { invalidate(token) }
      return true
    }
    guard let next = Cue(rawValue: name), foreground, !(next == .incoming && system) else { return false }
    if owner == token && id == call && next == cue { return true }
    stop()
    guard let url = Bundle.main.url(forResource: name, withExtension: "wav") else { return false }
    if next == .incoming {
      // Only the OS knows whether this notification may sound under
      // Focus, silent mode and the user's notification preferences.
      alerts = Task { await self.ring() }
    } else {
      guard let sound = try? AVAudioPlayer(contentsOf: url) else { return false }
      sound.numberOfLoops = next.looping ? -1 : 0
      guard sound.play() else { return false }
      player = sound
    }
    owner = token
    call = id
    cue = next
    timeout = Task {
      do { try await Task.sleep(for: .seconds(next.looping ? 30 : 1)) }
      catch { return }
      self.stop()
    }
    return true
  }

  private func ring() async {
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard !Task.isCancelled, settings.authorizationStatus == .authorized, settings.soundSetting == .enabled else { return }
    // One immediate sound per 2.8 s WAV, always replacing the same slot.
    // No remote alert can use this path. The payload contains no call data.
    let content = UNMutableNotificationContent()
    content.sound = UNNotificationSound(named: UNNotificationSoundName("incoming.wav"))
    let request = UNNotificationRequest(identifier: Self.alert, content: content, trigger: nil)
    while !Task.isCancelled && cue == .incoming && !system && foreground {
      do {
        try await center.add(request)
        try await Task.sleep(for: .milliseconds(2800))
      } catch { return }
    }
  }

  private func stop() {
    timeout?.cancel()
    timeout = nil
    alerts?.cancel()
    alerts = nil
    player?.stop()
    player = nil
    if cue == .incoming {
      let center = UNUserNotificationCenter.current()
      center.removePendingNotificationRequests(withIdentifiers: [Self.alert])
      center.removeDeliveredNotifications(withIdentifiers: [Self.alert])
    }
    owner = nil
    call = nil
    cue = nil
  }
}
