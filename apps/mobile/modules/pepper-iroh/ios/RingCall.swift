#if os(iOS)
import AVFoundation
import CallKit
import Foundation
import PushKit
import UIKit

final class RingCall {
  let uuid = UUID()
  let received = ContinuousClock.now
  var state: RingState
  var handle: UInt64 = 0
  var audio: OpaquePointer?
  // Borrowed from the active ring worker. Never close it as a direct call.
  var borrowed: UInt64 = 0
  @MainActor var visual: (owner: UUID, session: AppleVisualSession)?
  var muted = false
  // A newer mandatory delivery can race the previous worker's cancel
  // poll. It has a CallKit report only, no native handle or audio.
  var successor: RingCall?
  var reports = RingReports()
  var reported: Bool { reports.accepted }
  var lookup: UUID?
  var named = false
  var pendingAnswer: CXAnswerCallAction?
  var timer: DispatchSourceTimer?
  var pump: DispatchSourceTimer?
  var observers = [NSObjectProtocol]()
  var claim: AppleAudioClaim?
  var elapsed: UInt64 {
    let d = received.duration(to: .now).components
    return UInt64(d.seconds * 1000 + d.attoseconds / 1_000_000_000_000_000)
  }

  init(_ invite: RingInvite, now: UInt64) {
    state = RingState(invite: invite, received: now)
  }
}

extension AppleRing {
  // The ordinary authenticated bridge may borrow visual controls only
  // after CallKit won and activated this exact call. Never activate audio
  // here. Rust independently checks the live media lease on every access.
  func withVisual(_ id: String, owner: UUID, adopting event: String? = nil,
                  perform: @escaping @MainActor (AppleVisualSession?) -> Void) {
    queue.async { [self] in
      guard let call, call.state.callID?.uuidString.lowercased() == id,
            call.state.activated, call.audio != nil, call.borrowed != 0,
            authorized, (registration?.expiresAt ?? 0) > now else {
        DispatchQueue.main.async { perform(nil) }
        return
      }
      let handle = call.borrowed
      let eligible = event.map { call.state.canAdopt(id: id, event: $0) } ?? true
      DispatchQueue.main.async {
        guard eligible, UIApplication.shared.isProtectedDataAvailable else { perform(nil); return }
        if event != nil {
          guard UIApplication.shared.applicationState == .active,
                call.visual == nil || call.visual?.owner == owner,
                AppleVisualSession.upgrade(handle) else { perform(nil); return }
          if call.visual == nil {
            call.visual = (owner, AppleVisualSession(id: id, handle: handle))
          }
        }
        perform(call.visual?.owner == owner ? call.visual?.session : nil)
      }
    }
  }

  func detachVisual(_ id: String, event: String, owner: UUID, resolve: @escaping Reply) {
    queue.async { [self] in
      guard let call, call.state.callID?.uuidString.lowercased() == id,
            call.state.invite.event.uuidString.lowercased() == event else { resolve(false); return }
      DispatchQueue.main.async {
        guard let visual = call.visual, visual.owner == owner else { resolve(false); return }
        call.visual = nil
        visual.session.detach()
        resolve(true)
      }
    }
  }

  // A bridge reload relinquishes only the optional visual track. The
  // system's call, mute state and microphone survive independently.
  func visualLifecycle(owner: UUID, foreground: Bool?) {
    queue.async { [self] in
      guard let call else { return }
      DispatchQueue.main.async {
        guard let visual = call.visual, visual.owner == owner else { return }
        if let foreground { visual.session.setForeground(foreground) }
        else { visual.session.detach(); call.visual = nil }
      }
    }
  }
}

extension AppleRing: CXProviderDelegate {
  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                    for type: PKPushType, completion: @escaping () -> Void) {
    guard type == .voIP else { completion(); return }
    present(payload.dictionaryPayload, required: true) { _ in completion() }
  }

  @available(iOS 26.4, *)
  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingVoIPPushWith payload: PKPushPayload,
                    metadata: PKVoIPPushMetadata, withCompletionHandler completion: @escaping () -> Void) {
    present(payload.dictionaryPayload, required: metadata.mustReport) { _ in completion() }
  }

  // PushKit and foreground sync can race. One OS call and one native
  // session per event. Mandatory deliveries must report even if invalid,
  // or if the same UUID is already known to CallKit. Never await React.
  func present(_ payload: [AnyHashable: Any], required: Bool, foreground: Bool = false,
               reply: @escaping Reply) {
    let time = now
    let invite = RingInvite(payload, now: time)
    // The worker may have ended between 175 ms polls. Release it before
    // the ledger decides whether a new event is a busy second caller.
    if let current = call, let invite, invite.event != current.state.invite.event {
      poll(current)
    }
    let current = call
    let match = invite.flatMap { event in
      current?.successor.flatMap { $0.state.invite.event == event.event ? $0 : nil }
    } ?? current
    let decision: RingLedger.Decision
    if required, invite == nil, current?.state.answered == true, current?.state.invite.matches(payload) == true {
      decision = .duplicate
    } else {
      let canQueue = current?.successor == nil && invite.map { current?.state.canQueue($0) == true } == true
      decision = ledger.receive(invite, current: match?.state.invite.event, enrolled: registration != nil,
                                required: required, now: time, foreground: foreground, canQueue: canQueue)
    }
    if decision == .ignore { reply(false); return }
    if decision == .duplicate && !required { reply(true); return }
    let candidate = decision == .start || decision == .queue ? invite.map { RingCall($0, now: time) } : nil
    if let candidate, foreground && !required {
      // No system report has been attempted. Only this path can safely
      // allow another authenticated foreground sync to retry a busy open.
      guard let registration, registration.expiresAt > now, authorized else { reply(false); return }
      guard open(candidate, registration) else {
        ledger.openFailed(candidate.state.invite)
        reply(false)
        return
      }
    }
    let session = decision == .duplicate ? match : candidate
    let uuid = ledger.reportID(invite, session: session?.uuid)
    session?.reports.begin()
    let update = CXCallUpdate()
    update.localizedCallerName = session?.state.genericTitle ?? "Pepper call"
    update.hasVideo = session?.state.reportedVideo == true
    update.remoteHandle = CXHandle(type: .generic, value: "Pepper")
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsHolding = false
    update.supportsDTMF = false
    provider.reportNewIncomingCall(with: uuid, update: update) { [self] error in
      queue.async { [self] in
        guard let session, call === session || call?.successor === session else {
          if error == nil { provider.reportCall(with: uuid, endedAt: nil, reason: .failed) }
          reply(false)
          return
        }
        switch session.reports.finish(success: error == nil) {
        case .reject:
          if call === session { end(session, .failed, report: false) }
          else if let call { discardSuccessor(of: call, report: false) }
        case .accept:
          if call === session {
            if session.pendingAnswer != nil { submitAnswer(session) }
            poll(session)
          }
        case .pending:
          break
        case .duplicate:
          if error == nil { resetName(session) }
        }
        reply(call === session)
      }
    }
    guard let candidate else { return }
    if decision == .queue, let current {
      current.successor = candidate
      // One sync interval plus the worker's four-second request timeout.
      let grace = min(5000, candidate.state.invite.deadline - time)
      queue.asyncAfter(deadline: .now() + .milliseconds(Int(grace))) { [weak self, weak current] in
        guard let self, let current, self.call === current, current.successor === candidate else { return }
        self.discardSuccessor(of: current)
      }
      return
    }
    // Always submit mandatory PushKit reports immediately. Their failures
    // never transfer ownership back to the foreground path.
    if candidate.handle == 0 {
      guard let registration, registration.expiresAt > now, authorized,
            open(candidate, registration) else { return }
    }
    install(candidate)
  }

  private func install(_ candidate: RingCall) {
    call = candidate
    notify()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self, weak candidate] in
      if let candidate { self?.poll(candidate) }
    }
    timer.schedule(deadline: .now(), repeating: .milliseconds(175), leeway: .milliseconds(10))
    candidate.timer = timer
    timer.resume()
    if candidate.reported, candidate.pendingAnswer != nil { submitAnswer(candidate) }
  }

  private func discardSuccessor(of prior: RingCall, report: Bool = true) {
    guard let next = prior.successor else { return }
    prior.successor = nil
    _ = next.state.stop()
    if let answer = next.pendingAnswer, answer.timeoutDate > Date() { answer.fail() }
    next.pendingAnswer = nil
    if report && next.reported { provider.reportCall(with: next.uuid, endedAt: nil, reason: .failed) }
  }

  private func open(_ candidate: RingCall, _ registration: RingRegistration) -> Bool {
    let event = candidate.state.invite
    candidate.handle = pepper_ring_open(registration.owner, registration.credential,
                                        event.event.uuidString.lowercased(), event.expires)
    return candidate.handle != 0
  }

  func poll(_ session: RingCall) {
    guard call === session else { return }
    guard let raw = pepper_ring_status(session.handle) else { end(session, .failed); return }
    defer { pepper_iroh_free(raw) }
    guard let status = try? JSONDecoder().decode(RingState.Status.self, from: Data(bytes: raw, count: strlen(raw))) else {
      end(session, .failed)
      return
    }
    let previous = session.state.phase
    let previousID = session.state.callID
    let allowed = authorized && (registration?.expiresAt ?? 0) > now
    let step = session.state.advance(status, now: now, elapsed: session.elapsed, allowed: allowed)
    if let video = session.state.takeModeUpdate(reported: session.reported) {
      // Offer type only. Answer still borrows audio, and a camera or
      // screen needs a separate explicit action in the unlocked app.
      let update = CXCallUpdate()
      update.hasVideo = video
      update.localizedCallerName = session.state.genericTitle
      provider.reportCall(with: session.uuid, updated: update)
    }
    switch step {
    case .stop:
      if status.state != .ended { AppleAudioClaim.log.error("callkit-activation-or-lease-lost") }
      end(session, status.state == .ended ? .remoteEnded : .failed)
      return
    case .fulfill:
      guard let action = session.pendingAnswer, action.timeoutDate > Date() else { end(session, .failed); return }
      observeInterruptions(session)
      session.claim = AppleAudioClaim.acquire(system: true)
      guard session.claim != nil, action.timeoutDate > Date(), authorized,
            now < status.expiresAt, now < (registration?.expiresAt ?? 0) else {
        end(session, .failed)
        return
      }
      session.pendingAnswer = nil
      action.fulfill()
    case .audio:
      if session.audio == nil { startAudio(session) }
      else if !AppleAudioClaim.configured { end(session, .failed); return }
    case .wait:
      break
    }
    guard call === session else { return }
    session.state.confirmPresentation(reported: session.reported) {
      pepper_ring_presented(session.handle)
    }
    if session.reported { identify(session) }
    if previous != status.state || previousID != status.callId { notify() }
  }

  private func observeInterruptions(_ session: RingCall) {
    let names = [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereLostNotification,
                 AVAudioSession.mediaServicesWereResetNotification, AVAudioSession.routeChangeNotification]
    session.observers = names.map { name in
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self, weak session] event in
        guard let self, let session, AppleAudioClaim.interrupted(by: event) else { return }
        self.queue.async { self.end(session, .failed) }
      }
    }
  }

  private func startAudio(_ session: RingCall) {
    guard session.claim != nil, AppleAudioClaim.configured, authorized,
          session.state.won, session.state.activated else { end(session, .failed); return }
    let borrowed = pepper_ring_audio(session.handle, true, session.muted)
    guard borrowed != 0, let io = PepperVoiceStart(borrowed, session.muted, false) else {
      AppleAudioClaim.log.error("callkit-audio-start-failed")
      end(session, .failed)
      return
    }
    session.borrowed = borrowed
    session.audio = io
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self, weak session] in
      guard let self, let session, self.call === session, let io = session.audio else { return }
      if !PepperVoicePump(io) { self.end(session, .failed) }
    }
    timer.schedule(deadline: .now(), repeating: .milliseconds(5), leeway: .milliseconds(1))
    session.pump = timer
    timer.resume()
  }

  func end(_ session: RingCall, _ reason: CXCallEndedReason, report: Bool = true) {
    guard call === session else { return }
    call = nil
    _ = session.state.stop()
    session.timer?.cancel()
    session.pump?.cancel()
    session.borrowed = 0
    DispatchQueue.main.async {
      session.visual?.session.close()
      session.visual = nil
    }
    session.observers.forEach { NotificationCenter.default.removeObserver($0) }
    if session.handle != 0 {
      _ = pepper_ring_audio(session.handle, false, true)
      if let io = session.audio { PepperVoiceStop(io); session.audio = nil }
      session.claim?.dismissRoute?()
      session.claim?.restore?()
      session.claim = nil
      pepper_ring_close(session.handle)
    }
    if let action = session.pendingAnswer, action.timeoutDate > Date() { action.fail() }
    session.pendingAnswer = nil
    if report && session.reported { provider.reportCall(with: session.uuid, endedAt: nil, reason: reason) }
    // Only a terminal worker, never a push or local dismissal, can retire
    // the predecessor for a queued redial. Resolve the new event afresh.
    if let next = session.successor, report, reason == .remoteEnded, !session.state.answered,
       next.elapsed < 5000, now < next.state.invite.deadline,
       let registration, registration.expiresAt > now, authorized, open(next, registration) {
      session.successor = nil
      install(next)
      return
    }
    discardSuccessor(of: session)
    notify()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard action.timeoutDate > Date() else { return }
    guard let call, authorized, now < (registration?.expiresAt ?? 0) else { action.fail(); return }
    if let next = call.successor, next.uuid == action.callUUID {
      guard next.state.answer(now: now) else { action.fail(); return }
      next.pendingAnswer = action
      return
    }
    guard call.uuid == action.callUUID, call.state.answer(now: now) else { action.fail(); return }
    discardSuccessor(of: call)
    call.pendingAnswer = action
    if call.reported { submitAnswer(call) }
  }

  private func submitAnswer(_ session: RingCall) {
    guard let action = session.pendingAnswer, action.timeoutDate > Date(),
          authorized, now < (registration?.expiresAt ?? 0), now < session.state.invite.deadline,
          pepper_ring_answer(session.handle) else { end(session, .failed); return }
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    guard let call else { return }
    call.state.activate(elapsed: call.elapsed)
    poll(call)
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    if let call, call.state.activated { end(call, .failed) }
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    guard action.timeoutDate > Date() else { return }
    guard let call, call.uuid == action.callUUID, call.state.answered else { action.fail(); return }
    call.muted = action.isMuted
    if let io = call.audio {
      PepperVoiceSetMute(io, call.muted)
      guard pepper_ring_audio(call.handle, true, call.muted) != 0 else {
        action.fail()
        end(call, .failed)
        return
      }
    }
    action.fulfill()
    notify()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let call, call.successor?.uuid == action.callUUID {
      discardSuccessor(of: call, report: false)
      if action.timeoutDate > Date() { action.fulfill() }
      return
    }
    guard let call, call.uuid == action.callUUID else {
      if action.timeoutDate > Date() { action.fail() }
      return
    }
    if !call.state.answered { pepper_ring_decline(call.handle) }
    end(call, .remoteEnded, report: false)
    if action.timeoutDate > Date() { action.fulfill() }
  }

  func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
    guard let action = action as? CXCallAction, let call else { return }
    if let next = call.successor, action.callUUID == next.uuid {
      if action === next.pendingAnswer { next.pendingAnswer = nil }
      discardSuccessor(of: call)
      return
    }
    guard action.callUUID == call.uuid else { return }
    if action === call.pendingAnswer { call.pendingAnswer = nil }
    end(call, .failed)
  }

  func providerDidReset(_ provider: CXProvider) {
    if let call {
      call.pendingAnswer = nil
      discardSuccessor(of: call, report: false)
      end(call, .failed, report: false)
    }
  }
}
#endif
