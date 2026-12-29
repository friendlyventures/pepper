#if os(macOS)
import AppKit
#else
import UIKit
#endif
import AudioToolbox
import AVFoundation

/// One call per bridge. State, Core Audio setup and teardown are serialized.
/// Waiting on a remote peer never occupies this queue, so Close always runs.
final class AppleVoiceSession {
  typealias Resolve = (Any?) -> Void
  typealias Reject = (String, String) -> Void

  private final class Call {
    let id: String
    let handle: UInt64
    // Preserve allow/revoke order independently of audio and direct dialing.
    let homeQueue = DispatchQueue(label: "com.pepper.voice.home", qos: .userInitiated)
    enum Discovery {
      case idle, probing, probed(home: String), unavailable, confirmed
    }
    var discovery = Discovery.idle
    var offered = false
    var connecting = false
    var audio: OpaquePointer?
    var timer: DispatchSourceTimer?
    var observers = [NSObjectProtocol]()
    #if os(iOS)
    var restoreAudio: (() -> Void)?
    #endif

    init(id: String, handle: UInt64) {
      self.id = id
      self.handle = handle
    }
  }

  private let queue = DispatchQueue(label: "com.pepper.voice", qos: .userInteractive)
  private let authorized: () -> Bool
  private let requestAccess: (@escaping (Bool) -> Void) -> Void
  private let audioFocus: (UInt64, Bool) -> Void
  private let notifications: () -> NotificationCenter
  private var call: Call?
  private var invalid = false
  private var consent: DispatchTime?
  private var requesting = false
  private var foreground = true
  private var generation = 0

  init(authorized: @escaping () -> Bool = { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized },
       requestAccess: @escaping (@escaping (Bool) -> Void) -> Void = {
         AVCaptureDevice.requestAccess(for: .audio, completionHandler: $0)
       },
       audioFocus: @escaping (UInt64, Bool) -> Void = { _, _ in },
       notifications: @escaping () -> NotificationCenter = {
         #if os(macOS)
         NSWorkspace.shared.notificationCenter
         #else
         NotificationCenter.default
         #endif
       }) {
    self.authorized = authorized
    self.requestAccess = requestAccess
    self.audioFocus = audioFocus
    self.notifications = notifications
  }

  // This is the only entry point that can display a permission prompt. The
  // caller invokes it on dial/answer. Neither granting nor offering starts I/O.
  func permission(_ resolve: @escaping Resolve) {
    queue.async { [self] in
      guard !invalid, foreground, call == nil, !requesting else { resolve(false); return }
      consent = nil
      if authorized() {
        consent = .now() + 60
        resolve(true)
      } else {
        let ticket = generation
        requesting = true
        requestAccess { granted in
          self.queue.async {
            self.requesting = false
            let allowed = granted && !self.invalid && self.foreground && ticket == self.generation && self.authorized()
            if allowed { self.consent = .now() + 60 }
            resolve(allowed)
          }
        }
      }
    }
  }

  func open(_ id: String, caller: Bool,
            resolve: @escaping Resolve, reject: @escaping Reject) {
    queue.async { [self] in
      guard !invalid, foreground, call == nil, let deadline = consent, deadline >= .now(), authorized(),
            UUID(uuidString: id) != nil, !id.utf8.contains(0) else {
        reject("ERR_VOICE_OPEN", "The call is unavailable.")
        return
      }
      consent = nil
      let handle = pepper_voice_create(id, caller)
      guard handle != 0 else {
        reject("ERR_VOICE_OPEN", "Could not start this call.")
        return
      }
      let pending = Call(id: id, handle: handle)
      call = pending
      observeInterruptions(pending)
      DispatchQueue.global(qos: .userInitiated).async {
        let value = Self.takeString(pepper_voice_offer(handle))
        self.queue.async {
          guard self.call === pending, let value, !value.isEmpty else {
            self.stop(pending)
            reject("ERR_VOICE_OFFER", "Could not prepare this call.")
            return
          }
          pending.offered = true
          resolve(value)
        }
      }
    }
  }

  private static func takeString(_ value: UnsafeMutablePointer<CChar>?) -> String? {
    guard let value else { return nil }
    defer { pepper_iroh_free(value) }
    return String(validatingUTF8: value)
  }

  // Paired comes from the local account independently of the network payload.
  // Rust authenticates that home against this call's ephemeral socket.
  func probe(_ id: String, paired: String, homeOffer: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let pending = call, pending.id == id, pending.offered, !pending.connecting,
            case .idle = pending.discovery, authorized(),
            paired.utf8.count == 64, !paired.utf8.contains(0),
            !homeOffer.isEmpty, homeOffer.utf8.count <= 1024, !homeOffer.utf8.contains(0) else {
        resolve(false)
        return
      }
      pending.discovery = .probing
      DispatchQueue.global(qos: .userInitiated).async {
        let ok = pepper_voice_probe(pending.handle, paired, homeOffer)
        self.queue.async {
          guard self.call === pending else { resolve(false); return }
          pending.discovery = ok ? .probed(home: paired) : .unavailable
          resolve(ok)
        }
      }
    }
  }

  func confirm(_ id: String, paired: String, report: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let pending = call, pending.id == id, !pending.connecting,
            case let .probed(home) = pending.discovery, home == paired, authorized(),
            !report.isEmpty, report.utf8.count <= 1024, !report.utf8.contains(0) else {
        resolve("")
        return
      }
      // Local one-shot proof check only. Failed discovery leaves ordinary
      // connect available on the original handle.
      let offer = Self.takeString(pepper_voice_confirm(pending.handle, home, report)) ?? ""
      pending.discovery = offer.isEmpty ? .unavailable : .confirmed
      resolve(offer)
    }
  }

  func home(_ id: String, json: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let pending = call, pending.id == id, pending.offered,
            !json.isEmpty, json.utf8.count <= 4096, !json.utf8.contains(0) else {
        resolve("")
        return
      }
      pending.homeQueue.async {
        guard self.queue.sync(execute: { self.call === pending }) else { resolve(""); return }
        let reply = Self.takeString(pepper_voice_home(pending.handle, json)) ?? ""
        self.queue.async {
          resolve(self.call === pending ? reply : "")
        }
      }
    }
  }

  func connect(_ id: String, offer: String, muted: Bool, observed: Bool = false, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let pending = call, pending.id == id, pending.offered, !pending.connecting,
            !offer.isEmpty, offer.utf8.count <= 16384, !offer.utf8.contains(0) else {
        resolve(false)
        return
      }
      if case .probing = pending.discovery { resolve(false); return }
      if observed {
        guard case .confirmed = pending.discovery else { resolve(false); return }
      }
      pending.connecting = true
      DispatchQueue.global(qos: .userInitiated).async {
        let connected = observed ? pepper_voice_connect_observed(pending.handle, offer)
                                 : pepper_voice_connect(pending.handle, offer)
        self.queue.async {
          guard self.call === pending, connected, self.authorized(),
                pepper_voice_mute(pending.handle, muted),
                self.activate(pending),
                let audio = PepperVoiceStart(pending.handle, muted) else {
            self.stop(pending)
            resolve(false)
            return
          }
          pending.audio = audio
          self.audioFocus(pending.handle, true)
          let timer = DispatchSource.makeTimerSource(queue: self.queue)
          timer.setEventHandler { [weak self, weak pending = pending] in
            guard let self, let pending, self.call === pending, let io = pending.audio else { return }
            if !PepperVoicePump(io) { self.stop(pending) }
          }
          timer.schedule(deadline: .now(), repeating: .milliseconds(5), leeway: .milliseconds(1))
          pending.timer = timer
          timer.resume()
          resolve(true)
        }
      }
    }
  }

  func mute(_ id: String, muted: Bool, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = call, current.id == id, let audio = current.audio else {
        resolve(false)
        return
      }
      PepperVoiceSetMute(audio, muted)
      let ok = pepper_voice_mute(current.handle, muted)
      if !ok { stop(current) }
      resolve(ok)
    }
  }

  func alive(_ id: String, resolve: @escaping Resolve, reject: @escaping Reject) {
    queue.async { [self] in
      guard let current = call, current.id == id, current.audio != nil, authorized() else {
        if let current = call, current.id == id { stop(current) }
        reject("ERR_VOICE_INTERRUPTED", "Audio is unavailable.")
        return
      }
      resolve(pepper_voice_alive(current.handle))
    }
  }

  func close(_ id: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      if let current = call, current.id == id { stop(current) }
      resolve(nil)
    }
  }

  private func observeInterruptions(_ pending: Call) {
    #if os(iOS)
    let names = [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereLostNotification,
                 AVAudioSession.mediaServicesWereResetNotification, AVAudioSession.routeChangeNotification]
    #else
    let names = [NSWorkspace.willSleepNotification]
    #endif
    pending.observers = names.map { name in
      notifications().addObserver(forName: name, object: nil, queue: nil) { [weak self, weak pending] event in
        guard let self, let pending else { return }
        #if os(iOS)
        if event.name == AVAudioSession.interruptionNotification,
           event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.ended.rawValue { return }
        // Do not move a private call to the speaker when headphones disconnect.
        if event.name == AVAudioSession.routeChangeNotification,
           event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt != AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { return }
        #endif
        self.queue.async { self.stop(pending) }
      }
    }
  }

  private func activate(_ pending: Call) -> Bool {
    #if os(iOS)
    let session = AVAudioSession.sharedInstance()
    let saved = (session.category, session.mode, session.categoryOptions)
    do {
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
      pending.restoreAudio = {
        guard session.category == .playAndRecord, session.mode == .voiceChat else { return }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(saved.0, mode: saved.1, options: saved.2)
      }
      try session.setActive(true)
    } catch {
      return false
    }
    #endif
    return true
  }

  // A system permission sheet can make the app inactive. Only an actual
  // background transition ends a foreground-only call.
  func setForeground(_ value: Bool) {
    queue.async { [self] in
      foreground = value
      if !value {
        generation += 1
        consent = nil
        if let current = call { stop(current) }
      }
    }
  }

  func invalidate() {
    queue.async { [self] in
      invalid = true
      consent = nil
      if let current = call { stop(current) }
    }
  }

  private func stop(_ current: Call) {
    guard call === current else { return }
    call = nil
    current.timer?.cancel()
    for observer in current.observers { notifications().removeObserver(observer) }
    if let audio = current.audio {
      PepperVoiceStop(audio)
      current.audio = nil
      audioFocus(current.handle, false)
    }
    #if os(iOS)
    current.restoreAudio?()
    current.restoreAudio = nil
    #endif
    pepper_voice_close(current.handle)
  }
}
