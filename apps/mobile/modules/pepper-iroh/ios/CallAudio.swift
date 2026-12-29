#if os(iOS)
import AVFoundation
import Foundation

extension AppleAudioClaim {
  static var configured: Bool {
    let audio = AVAudioSession.sharedInstance()
    return audio.category == .playAndRecord && audio.mode == .voiceChat
  }

  // Called once on the owning control queue. Drain voice messages before
  // saving the category so hangup cannot resurrect a recording session.
  func configure(system: Bool) -> Bool {
    let audio = AVAudioSession.sharedInstance()
    do {
      try DispatchQueue.main.sync {
        NotificationCenter.default.post(name: Notification.Name("com.pepper.call.claimAudio"), object: self)
        preferredUID = audio.preferredInput?.uid
        let saved = (audio.category, audio.mode, audio.categoryOptions)
        try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        restore = { [weak self] in
          guard Self.configured else { return }
          self?.resetRoute?()
          // Only CallKit may activate or deactivate a system call.
          if !system { try? audio.setActive(false, options: .notifyOthersOnDeactivation) }
          try? audio.setCategory(saved.0, mode: saved.1, options: saved.2)
        }
      }
      if !system { try audio.setActive(true) }
      return Self.configured
    } catch {
      restore?()
      return false
    }
  }

  static func interrupted(by event: Notification) -> Bool {
    if event.name == AVAudioSession.interruptionNotification {
      return event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt != AVAudioSession.InterruptionType.ended.rawValue
    }
    guard event.name == AVAudioSession.routeChangeNotification else { return true }
    guard let raw = event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
          let reason = AVAudioSession.RouteChangeReason(rawValue: raw) else { return false }
    switch reason {
    case .noSuitableRouteForCategory, .oldDeviceUnavailable:
      return true
    case .routeConfigurationChange, .categoryChange:
      // Some headsets lose their call profile without disappearing.
      // Do not continue a private conversation on the loudspeaker.
      let previous = event.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
      guard let outputs = previous?.outputs, !outputs.isEmpty,
            !outputs.contains(where: { $0.portType == .builtInSpeaker }) else { return false }
      return AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
    default:
      return false
    }
  }
}
#endif
