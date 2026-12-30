#if os(macOS)
import AppKit
#else
import UIKit
#endif
import os
import AudioToolbox
import AVFoundation

#if os(macOS)
/// Each native session owns its activity. Releasing a retired bridge's token
/// cannot end a newer call's activity, even when the two share a call ID.
final class CallActivity {
  private let token: NSObjectProtocol

  init(_ option: ProcessInfo.ActivityOptions, reason: String) {
    token = ProcessInfo.processInfo.beginActivity(options: option, reason: reason)
  }

  deinit { ProcessInfo.processInfo.endActivity(token) }
}
#endif

// CallKit and successive app bridges have independent control queues but
// share one physical microphone. Never hold this lock across an OS call.
final class AppleAudioClaim {
  private static let lock = NSLock()
  private static weak var owner: AppleAudioClaim?
  private init() {}
  // Static stage names only. No peer identifiers, endpoints, or device names.
  static let log = Logger(subsystem: "com.pepper.calls", category: "audio")
  var dismissRoute: (() -> Void)?

  static func acquire(system: Bool = false) -> AppleAudioClaim? {
    let claim = AppleAudioClaim()
    guard lock.withLock({
      guard owner == nil else { return false }
      owner = claim
      return true
    }) else {
      log.error("audio-device-busy")
      return nil
    }
    #if os(iOS)
    guard claim.configure(system: system) else {
      log.error("audio-session-configuration-failed")
      return nil
    }
    #endif
    return claim
  }

  #if os(iOS)
  var videoRouteConsidered = false
  var preferredUID: String?
  var resetRoute: (() -> Void)?
  var restore: (() -> Void)?
  #endif
}

/// One call per bridge. State, Core Audio setup and teardown are serialized.
/// Waiting on a remote peer never occupies this queue, so Close always runs.
final class AppleVoiceSession {
  static let groupVoiceSupported = true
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
    // Set only by an authenticated call response. A timer tick, incoming
    // media or an ordinary chat sync must never extend this authorization.
    var lease: ContinuousClock.Instant?
    var checkAudio = ContinuousClock.now
    var visualEnabled = false
    @MainActor var visual: AppleVisualSession?
    @MainActor var adopted = false
    var connecting = false
    var audio: OpaquePointer?
    var timer: DispatchSourceTimer?
    var group: Group?
    var expiry: DispatchSourceTimer?
    var observers = [NSObjectProtocol]()
    var claim: AppleAudioClaim?
    #if os(macOS)
    var activity: CallActivity?
    var lastLive = ContinuousClock.now

    func refreshActivity(at now: ContinuousClock.Instant) {
      lastLive = now
      if activity == nil {
        activity = CallActivity(.idleSystemSleepDisabled, reason: "Pepper audio call")
      }
    }
    #endif

    init(id: String, handle: UInt64) {
      self.id = id
      self.handle = handle
    }
  }

  private let queue = DispatchQueue(label: "com.pepper.voice", qos: .userInteractive)
  private let videoSupported: Bool
  private let cameraPermission: AppleCamera.Permission
  private let authorized: () -> Bool
  private let requestAccess: (@escaping (Bool) -> Void) -> Void
  let toneOwner = UUID()
  private let toneFocus: (@MainActor (UUID, String, Bool) -> Void)?
  private let audioFocus: (UInt64, Bool) -> Void
  private let notifications: () -> NotificationCenter
  private let supportsGroups: Bool
  private var call: Call?
  private var direct: Call? { call?.group == nil ? call : nil }
  private var invalid = false
  private var consent: DispatchTime?
  private var requesting = false
  private var foreground = true
  private var generation = 0

  init(authorized: @escaping () -> Bool = { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized },
       requestAccess: @escaping (@escaping (Bool) -> Void) -> Void = {
         AVCaptureDevice.requestAccess(for: .audio, completionHandler: $0)
       },
       supportsGroups: Bool = AppleVoiceSession.groupVoiceSupported,
       videoSupported: Bool = AppleVisualSession.supported,
       cameraPermission: AppleCamera.Permission = .system,
       toneFocus: (@MainActor (UUID, String, Bool) -> Void)? = nil,
       audioFocus: @escaping (UInt64, Bool) -> Void = { _, _ in },
       notifications: @escaping () -> NotificationCenter = {
         #if os(macOS)
         NSWorkspace.shared.notificationCenter
         #else
         NotificationCenter.default
         #endif
       }) {
    self.supportsGroups = supportsGroups
    self.videoSupported = videoSupported
    self.cameraPermission = cameraPermission
    self.authorized = authorized
    self.requestAccess = requestAccess
    self.audioFocus = audioFocus
    self.toneFocus = toneFocus
    self.notifications = notifications
  }

  // Dial/answer may request both permissions. Audio-only consent can also
  // negotiate a visual channel for receiving, but never starts the camera.
  func permission(_ resolve: @escaping Resolve, video: Bool = false) {
    queue.async { [self] in
      guard !invalid, foreground, call == nil, !requesting,
            !video || (videoSupported && cameraPermission.present(.front)) else {
        resolve(false)
        return
      }
      consent = nil
      let ticket = generation
      requesting = true
      let finish: (Bool) -> Void = { granted in
        self.queue.async {
          self.requesting = false
          let ok = granted && !self.invalid && self.foreground && ticket == self.generation &&
            self.authorized() && (!video || (self.cameraPermission.present(.front) &&
                                            self.cameraPermission.status() == .authorized))
          if ok { self.consent = .now() + 60 }
          resolve(ok)
        }
      }
      let afterMic: (Bool) -> Void = { granted in
        self.queue.async {
          guard granted, video, !self.invalid, self.foreground, ticket == self.generation,
                self.cameraPermission.present(.front),
                self.cameraPermission.status() == .notDetermined else { finish(granted); return }
          self.cameraPermission.request { granted in finish(granted) }
        }
      }
      if authorized() { afterMic(true) } else { requestAccess(afterMic) }
    }
  }

  func open(_ id: String, caller: Bool, media: Bool = false,
            resolve: @escaping Resolve, reject: @escaping Reject) {
    queue.async { [self] in
      guard !invalid, foreground, call == nil, !media || videoSupported, let deadline = consent, deadline >= .now(), authorized(),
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
      if media {
        guard AppleVisualSession.enable(handle) else {
          stop(pending)
          reject("ERR_VOICE_MEDIA", "Could not prepare video.")
          return
        }
        pending.visualEnabled = true
      }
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
      guard let pending = direct, pending.id == id, pending.offered, !pending.connecting,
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
      guard let pending = direct, pending.id == id, !pending.connecting,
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
      guard let pending = direct, pending.id == id, pending.offered,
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
      guard let pending = direct, pending.id == id, pending.offered, !pending.connecting,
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
          guard self.call === pending else { resolve(false); return }
          if !connected { AppleAudioClaim.log.error("media-transport-unavailable") }
          else if !self.foreground || !self.authorized() { AppleAudioClaim.log.error("media-authorization-lost") }
          else if let deadline = pending.lease, deadline <= .now { AppleAudioClaim.log.error("media-lease-expired") }
          guard connected, self.foreground, self.authorized(),
                pending.lease.map({ $0 > .now }) ?? true,
                pepper_voice_mute(pending.handle, muted),
                self.startAudio(pending, muted: muted) else {
            self.stop(pending)
            resolve(false)
            return
          }
          AppleAudioClaim.log.debug("media-audio-started")
          resolve(true)
        }
      }
    }
  }

  // The pointer is borrowed only within the owning control queue. Always
  // resolve again after a picker returns, including the identity of the claim.
  // A picker selection can race backgrounding. Allow cleanup on the same
  // claim then, but withhold the device so the choice cannot be applied.
  func withAudio(_ id: String, dismissing: Bool = false, perform: @escaping (AppleAudioClaim?, OpaquePointer?) -> Void) {
    queue.async { [self] in
      guard !invalid, foreground || dismissing, authorized() else { perform(nil, nil); return }
      let canChangeRoute = foreground
      if let call, call.id == id, let io = call.audio, let claim = call.claim,
         call.lease.map({ $0 > .now }) ?? true {
        perform(claim, canChangeRoute ? io : nil)
        return
      }
      #if os(iOS)
      if let ring = AppleRing.shared {
        ring.queue.async {
          guard let call = ring.call, call.state.callID?.uuidString.lowercased() == id,
                call.state.activated, let claim = call.claim, let io = call.audio,
                ring.authorized, (ring.registration?.expiresAt ?? 0) > ring.now else {
            perform(nil, nil)
            return
          }
          perform(claim, canChangeRoute ? io : nil)
        }
        return
      }
      #endif
      perform(nil, nil)
    }
  }

  private func startAudio(_ pending: Call, muted: Bool) -> Bool {
    if let toneFocus { DispatchQueue.main.sync { toneFocus(toneOwner, pending.id, true) } }
    pending.claim = AppleAudioClaim.acquire()
    guard pending.claim != nil, authorized(),
          pending.lease.map({ $0 > .now }) ?? (pending.group == nil),
          let audio = PepperVoiceStart(pending.handle, muted, pending.group != nil) else {
      AppleAudioClaim.log.error("audio-start-failed")
      return false
    }
    pending.audio = audio
    #if os(macOS)
    pending.refreshActivity(at: .now)
    #endif
    self.audioFocus(pending.handle, true)
    if pending.visualEnabled {
      DispatchQueue.main.async { [permission = self.cameraPermission] in
        pending.visual = AppleVisualSession(id: pending.id, handle: pending.handle, permission: permission)
      }
    }
    let timer = DispatchSource.makeTimerSource(queue: self.queue)
    timer.setEventHandler { [weak self, weak pending = pending] in
      guard let self, let pending, self.call === pending, let io = pending.audio else { return }
      let now = ContinuousClock.now
      if let deadline = pending.lease, deadline <= now { self.stop(pending); return }
      if now >= pending.checkAudio {
        pending.checkAudio = now + .seconds(1)
        guard self.authorized() else { self.stop(pending); return }
        #if os(iOS)
        guard AppleAudioClaim.configured else { self.stop(pending); return }
        #else
        // Group audio is lease-bound. On Mac a direct call has no lease.
        // Outlast the 30s reconnect window, but no orphaned power claim
        // if the controller stops checking the call.
        if pending.group == nil, now - pending.lastLive > .seconds(45) {
          pending.activity = nil
        }
        #endif
      }
      if !PepperVoicePump(io) { self.stop(pending) }
    }
    timer.schedule(deadline: .now(), repeating: .milliseconds(5), leeway: .milliseconds(1))
    pending.timer = timer
    timer.resume()
    return true
  }

  func adoptVisual(_ id: String, event: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard !invalid, foreground, authorized(), videoSupported else { resolve(false); return }
      #if os(iOS)
      if !event.isEmpty, call == nil, let ring = AppleRing.shared {
        ring.withVisual(id, owner: toneOwner, adopting: event) { resolve($0 != nil) }
        return
      }
      #endif
      guard event.isEmpty, let current = direct, current.id == id, current.audio != nil,
            current.lease.map({ $0 > .now }) ?? true else { resolve(false); return }
      // Serialize attachment with detachment, lifecycle and teardown. The
      // original early-negotiated track is never converted to a late one.
      current.visualEnabled = true
      DispatchQueue.main.async { [permission = cameraPermission] in
        #if os(iOS)
        guard UIApplication.shared.applicationState == .active, UIApplication.shared.isProtectedDataAvailable else {
          resolve(false)
          return
        }
        #endif
        if current.visual != nil { resolve(true); return }
        guard AppleVisualSession.upgrade(current.handle) else { resolve(false); return }
        current.visual = AppleVisualSession(id: id, handle: current.handle, permission: permission)
        current.adopted = true
        resolve(true)
      }
    }
  }

  func detachVisual(_ id: String, event: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard !invalid else { resolve(false); return }
      #if os(iOS)
      if !event.isEmpty, call == nil, let ring = AppleRing.shared {
        ring.detachVisual(id, event: event, owner: toneOwner, resolve: resolve)
        return
      }
      #endif
      guard event.isEmpty, let current = direct, current.id == id else { resolve(false); return }
      DispatchQueue.main.async {
        guard current.adopted, let visual = current.visual else { resolve(false); return }
        current.adopted = false
        current.visual = nil
        visual.detach()
        resolve(true)
      }
    }
  }

  private func visual(_ id: String, requireLease: Bool = false, perform: @escaping @MainActor (AppleVisualSession?) -> Void) {
    queue.async { [self] in
      #if os(iOS)
      if !invalid, call == nil, (!requireLease || foreground), let ring = AppleRing.shared {
        ring.withVisual(id, owner: toneOwner, perform: perform)
        return
      }
      #endif
      let current = direct
      let active = !invalid && current?.id == id && current?.audio != nil &&
        (!requireLease || (foreground && current?.lease.map { $0 > .now } == true))
      DispatchQueue.main.async { perform(active ? current?.visual : nil) }
    }
  }

  func camera(_ id: String, enabled: Bool, resolve: @escaping Resolve) {
    visual(id) { session in
      guard let session else { resolve(!enabled); return }
      session.setCamera(enabled, resolve: resolve)
    }
  }

  #if os(iOS)
  func pictureInPicture(_ id: String, resolve: @escaping Resolve) {
    visual(id, requireLease: true) { session in
      guard let session else { resolve(false); return }
      session.startPicture(resolve)
    }
  }

  func stopPictureInPicture(_ id: String, resolve: @escaping Resolve) {
    visual(id) { resolve($0?.stopPicture() ?? false) }
  }

  func flipCamera(_ id: String, resolve: @escaping Resolve) {
    visual(id) { session in
      guard let session else { resolve(false); return }
      session.flip(resolve)
    }
  }
  #endif

  func screen(_ id: String, enabled: Bool, resolve: @escaping Resolve) {
    #if os(iOS)
    let requiresLease = enabled
    #else
    let requiresLease = false
    #endif
    visual(id, requireLease: requiresLease) { session in
      guard let session else { resolve(!enabled); return }
      session.setScreen(enabled, resolve: resolve)
    }
  }

  func visualStatus(_ id: String, resolve: @escaping Resolve) {
    visual(id) { resolve($0?.status() ?? AppleVisualSession.inactive) }
  }

  // Only a matching open group or offered direct call may renew. Use a clock
  // that advances across sleep and include time waiting for the control queue.
  func lease(_ id: String, remainingMs: Double, group: Bool = false, resolve: @escaping Resolve) {
    let received = ContinuousClock.now
    queue.async { [self] in
      guard let pending = call, pending.id == id, group == (pending.group != nil),
            group || pending.offered else { resolve(false); return }
      let now = ContinuousClock.now
      guard remainingMs.isFinite, remainingMs >= 1, remainingMs <= 45_000,
            (pending.lease ?? pending.group?.initialDeadline).map({ $0 > now }) ?? foreground,
            received + .milliseconds(Int(remainingMs)) > now else {
        stop(pending)
        resolve(false)
        return
      }
      pending.lease = received + .milliseconds(Int(remainingMs))
      scheduleExpiry(pending)
      resolve(true)
    }
  }

  func mute(_ id: String, muted: Bool, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = direct, current.id == id, let audio = current.audio else {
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
      guard let current = direct, current.id == id, current.audio != nil, authorized() else {
        if let current = direct, current.id == id { stop(current) }
        reject("ERR_VOICE_INTERRUPTED", "Audio is unavailable.")
        return
      }
      let live = pepper_voice_alive(current.handle)
      #if os(macOS)
      if live { current.refreshActivity(at: .now) }
      #endif
      resolve(live)
    }
  }

  func close(_ id: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      if let current = direct, current.id == id { stop(current) }
      else if call == nil {
        consent = nil
        if requesting { generation += 1 }
      }
      resolve(nil)
    }
  }

  private func observeInterruptions(_ pending: Call) {
    #if os(iOS)
    let names = [UIApplication.willTerminateNotification, AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereLostNotification,
                 AVAudioSession.mediaServicesWereResetNotification, AVAudioSession.routeChangeNotification]
    #else
    let names = [NSWorkspace.willSleepNotification]
    #endif
    pending.observers = names.map { name in
      notifications().addObserver(forName: name, object: nil, queue: nil) { [weak self, weak pending] event in
        guard let self, let pending else { return }
        #if os(iOS)
        guard AppleAudioClaim.interrupted(by: event) else { return }
        #endif
        self.queue.async { self.stop(pending) }
      }
    }
  }

  // A system permission sheet can make the app inactive. Only an actual
  // background transition cancels pending work. Continue established audio
  // while leased for a one-to-one call, with the existing audio pump enforcing the deadline.
  func setForeground(_ value: Bool) {
    queue.async { [self] in
      foreground = value
      #if os(iOS)
      AppleRing.shared?.visualLifecycle(owner: toneOwner, foreground: value)
      #endif
      if !value {
        generation += 1
        consent = nil
      }
      guard let current = call else { return }
      if !value && (current.group != nil || current.audio == nil || current.lease.map({ $0 > .now }) != true) {
        stop(current)
        return
      }
      if current.visualEnabled {
        DispatchQueue.main.async { current.visual?.setForeground(value) }
      }
    }
  }

  func invalidate() {
    queue.async { [self] in
      invalid = true
      #if os(iOS)
      AppleRing.shared?.visualLifecycle(owner: toneOwner, foreground: nil)
      #endif
      consent = nil
      if let current = call { stop(current) }
    }
  }

  private func stop(_ current: Call) {
    guard call === current else { return }
    call = nil
    if current.visualEnabled {
      DispatchQueue.main.async {
        current.visual?.close()
        current.visual = nil
      }
    }
    current.expiry?.cancel()
    for observer in current.observers { notifications().removeObserver(observer) }
    stopAudio(current)
    if current.group != nil { pepper_group_close(current.handle) }
    else { pepper_voice_close(current.handle) }
  }

  private func stopAudio(_ current: Call) {
    current.timer?.cancel()
    current.timer = nil
    #if os(macOS)
    // The last group peer can leave without closing the group session.
    current.activity = nil
    #endif
    if let audio = current.audio {
      PepperVoiceStop(audio)
      current.audio = nil
      audioFocus(current.handle, false)
    }
    current.claim?.dismissRoute?()
    #if os(iOS)
    current.claim?.restore?()
    #endif
    current.claim = nil
    if let toneFocus { DispatchQueue.main.async { [toneOwner] in toneFocus(toneOwner, current.id, false) } }
  }
}

// Both group legs share one device and audio pump. Only the blocking
// negotiation runs on separate queues, so either slot can be retired while
// the other is still dialing. All membership changes run on the voice queue.
extension AppleVoiceSession {
  private final class Group {
    enum Phase { case preparing, offered, connecting, connected, admitted }
    struct Edge {
      let id: String
      var phase: Phase
    }
    let workers = [1, 2].map { DispatchQueue(label: "com.pepper.voice.edge.\($0)", qos: .userInitiated) }
    let initialDeadline = ContinuousClock.now + .seconds(45)
    var edges = [UInt8: Edge]()
    var seen = Set<String>()
    // Owned by the voice queue and retained even when the audio unit stops.
    var mutePreference: Bool?

    func matches(_ first: String, _ second: String) -> Bool {
      guard !edges.isEmpty else { return false }
      for (slot, id) in [(UInt8(1), first), (UInt8(2), second)] {
        guard let edge = edges[slot] else {
          if !id.isEmpty { return false }
          continue
        }
        guard edge.id == id, edge.phase == .connected || edge.phase == .admitted else { return false }
      }
      return true
    }
  }

  func groupOpen(_ id: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard supportsGroups, !invalid, foreground, call == nil, let deadline = consent,
            deadline >= .now(), authorized(), UUID(uuidString: id) != nil,
            !id.utf8.contains(0) else { resolve(false); return }
      consent = nil
      let handle = pepper_group_create()
      guard handle != 0 else { resolve(false); return }
      let pending = Call(id: id, handle: handle)
      pending.group = Group()
      call = pending
      observeInterruptions(pending)
      scheduleExpiry(pending)
      resolve(true)
    }
  }

  // Direct connection setup and waiting for group members both precede
  // the audio pump. Enforce the lease even if JS stalls during that interval.
  private func scheduleExpiry(_ pending: Call) {
    guard let deadline = pending.lease ?? pending.group?.initialDeadline else { return }
    // Round up to the next millisecond. Dispatch timers can also fire
    // early, so recheck the continuous clock before accepting expiry.
    let milliseconds = ContinuousClock.now.duration(to: deadline) / .milliseconds(1)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self, weak pending] in
      guard let self, let pending, self.call === pending,
            let current = pending.lease ?? pending.group?.initialDeadline else { return }
      if current <= .now { self.stop(pending) }
      else { self.scheduleExpiry(pending) }
    }
    pending.expiry?.cancel()
    pending.expiry = timer
    timer.schedule(deadline: .now() + .milliseconds(max(0, Int(milliseconds) + 1)))
    timer.resume()
  }

  private func activeGroup(_ id: String, requiresLease: Bool = true) -> Call? {
    guard let current = call, let group = current.group, current.id == id else { return nil }
    guard foreground, (current.lease ?? group.initialDeadline) > .now, authorized() else {
      stop(current)
      return nil
    }
    return requiresLease && current.lease == nil ? nil : current
  }

  func groupOffer(_ id: String, slot: Double, edgeId: String, caller: Bool, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = activeGroup(id), let group = current.group,
            let index = UInt8(exactly: slot), index == 1 || index == 2, group.edges[index] == nil,
            let uuid = UUID(uuidString: edgeId), uuid.uuidString.lowercased() == edgeId,
            uuid.uuid.6 >> 4 == 4, uuid.uuid.8 >> 6 == 2,
            group.seen.count < 64, group.seen.insert(edgeId).inserted else { resolve(""); return }
      group.edges[index] = .init(id: edgeId, phase: .preparing)
      group.workers[Int(index) - 1].async {
        guard self.queue.sync(execute: {
          self.activeGroup(id) === current && group.edges[index]?.id == edgeId
        }) else { resolve(""); return }
        let offer = Self.takeString(pepper_group_offer(current.handle, index, edgeId, caller)) ?? ""
        self.queue.sync {
          guard self.activeGroup(id) === current, group.edges[index]?.id == edgeId else {
            // Revoke might have run just before Rust reserved the slot.
            // Finish that cancellation before a replacement offer can run.
            pepper_group_revoke(current.handle, index, edgeId)
            resolve("")
            return
          }
          if !offer.isEmpty { group.edges[index]?.phase = .offered }
          resolve(offer)
        }
      }
    }
  }

  func groupConnect(_ id: String, slot: Double, edgeId: String, remote: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = activeGroup(id), let group = current.group, let index = UInt8(exactly: slot),
            let edge = group.edges[index], edge.id == edgeId, edge.phase == .offered,
            !remote.isEmpty, remote.utf8.count <= 1024, !remote.utf8.contains(0) else { resolve(false); return }
      group.edges[index]?.phase = .connecting
      group.workers[Int(index) - 1].async {
        guard self.queue.sync(execute: {
          self.activeGroup(id) === current && group.edges[index]?.id == edgeId
        }) else { resolve(false); return }
        let connected = pepper_group_connect(current.handle, index, edgeId, remote)
        self.queue.async {
          guard connected, self.activeGroup(id) === current, group.edges[index]?.id == edgeId else {
            resolve(false)
            return
          }
          group.edges[index]?.phase = .connected
          resolve(true)
        }
      }
    }
  }

  func groupAdmit(_ id: String, first: String, second: String, muted: Bool, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = activeGroup(id), let group = current.group,
            group.matches(first, second) else { resolve(false); return }
      // A roster can predate a local mute change. It may supply an initial
      // mute, but only groupMute can change an established preference.
      if group.mutePreference == nil && muted && !setGroupMute(current, true) { resolve(false); return }
      let admitted = first.withCString { a in
        second.withCString { b in
          pepper_group_admit(current.handle, first.isEmpty ? nil : a, second.isEmpty ? nil : b)
        }
      }
      guard admitted else { resolve(false); return }
      if let audio = current.audio, group.edges.values.contains(where: { $0.phase != .admitted }) {
        PepperVoiceResetMix(audio)
      }
      for slot in group.edges.keys { group.edges[slot]?.phase = .admitted }
      guard current.audio != nil || startAudio(current, muted: group.mutePreference ?? false) else {
        stop(current)
        resolve(false)
        return
      }
      resolve(true)
    }
  }

  private func setGroupMute(_ current: Call, _ muted: Bool) -> Bool {
    if let audio = current.audio { PepperVoiceSetMute(audio, muted) }
    guard pepper_group_mute(current.handle, muted) else { stop(current); return false }
    current.group?.mutePreference = muted
    return true
  }

  func groupMute(_ id: String, muted: Bool, resolve: @escaping Resolve) {
    queue.async { [self] in
      // The UI can mute during Start/Join before the first sync. Changing
      // this preference alone cannot dial a peer or open the audio unit.
      guard let current = activeGroup(id, requiresLease: false) else { resolve(false); return }
      resolve(setGroupMute(current, muted))
    }
  }

  func groupAlive(_ id: String, slot: Double, edgeId: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = activeGroup(id), let index = UInt8(exactly: slot),
            let edge = current.group?.edges[index], edge.id == edgeId,
            edge.phase == .connected || edge.phase == .admitted else { resolve(false); return }
      resolve(pepper_group_alive(current.handle, index, edgeId))
    }
  }

  func groupRevoke(_ id: String, slot: Double, edgeId: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      guard let current = call, current.id == id, let group = current.group,
            let index = UInt8(exactly: slot), let edge = group.edges[index],
            edge.id == edgeId else { resolve(false); return }
      group.edges[index] = nil
      let removed = pepper_group_revoke(current.handle, index, edgeId)
      if edge.phase == .admitted {
        guard removed else { stop(current); resolve(false); return }
        if !group.edges.values.contains(where: { $0.phase == .admitted }) {
          stopAudio(current)
        } else if let audio = current.audio {
          PepperVoiceResetMix(audio)
        }
      }
      resolve(true)
    }
  }

  func groupClose(_ id: String, resolve: @escaping Resolve) {
    queue.async { [self] in
      if let current = call {
        guard current.id == id, current.group != nil else { resolve(false); return }
        stop(current)
      } else {
        consent = nil
        if requesting { generation += 1 }
      }
      resolve(true)
    }
  }
}
