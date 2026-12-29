#if os(iOS)
import AVFoundation
import CallKit
import Foundation
import PushKit

final class RingCall {
  let uuid = UUID()
  let received = ContinuousClock.now
  var state: RingState
  var handle: UInt64 = 0
  var audio: OpaquePointer?
  var muted = false
  var reported = false
  var pendingAnswer: CXAnswerCallAction?
  var timer: DispatchSourceTimer?
  var pump: DispatchSourceTimer?
  var observers = [NSObjectProtocol]()
  var restoreCategory: (() -> Void)?
  var elapsed: UInt64 {
    let d = received.duration(to: .now).components
    return UInt64(d.seconds * 1000 + d.attoseconds / 1_000_000_000_000_000)
  }

  init(_ invite: RingInvite, now: UInt64) {
    state = RingState(invite: invite, received: now)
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
  func present(_ payload: [AnyHashable: Any], required: Bool, reply: @escaping Reply) {
    let time = now
    let invite = RingInvite(payload, now: time)
    let current = call
    let decision = ledger.receive(invite, current: current?.state.invite.event, enrolled: registration != nil,
                                  required: required, now: time)
    if decision == .ignore { reply(false); return }
    if decision == .duplicate && !required { reply(true); return }
    let candidate = decision == .start ? invite.map { RingCall($0, now: time) } : nil
    let duplicate = decision == .duplicate
    let uuid = (duplicate ? current?.uuid : candidate?.uuid) ?? UUID()
    let update = CXCallUpdate()
    update.localizedCallerName = "Pepper voice call"
    update.remoteHandle = CXHandle(type: .generic, value: "Pepper")
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsHolding = false
    update.supportsDTMF = false
    provider.reportNewIncomingCall(with: uuid, update: update) { [self] error in
      queue.async { [self] in
        if duplicate, call === current { reply(true); return }
        guard let candidate, call === candidate else {
          if error == nil { provider.reportCall(with: uuid, endedAt: nil, reason: .failed) }
          reply(false)
          return
        }
        if error != nil {
          end(candidate, .failed, report: false)
          reply(false)
          return
        }
        candidate.reported = true
        if candidate.pendingAnswer != nil { submitAnswer(candidate) }
        poll(candidate)
        reply(call === candidate)
      }
    }
    guard let candidate else { return }
    call = candidate
    notify()
    guard let registration, registration.expiresAt > now, authorized else {
      end(candidate, .failed)
      return
    }
    let event = candidate.state.invite
    candidate.handle = pepper_ring_open(registration.owner, registration.credential,
                                        event.event.uuidString.lowercased(), event.expires)
    guard candidate.handle != 0 else { end(candidate, .failed); return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.setEventHandler { [weak self, weak candidate] in
      if let candidate { self?.poll(candidate) }
    }
    timer.schedule(deadline: .now(), repeating: .milliseconds(175), leeway: .milliseconds(10))
    candidate.timer = timer
    timer.resume()
  }

  private func poll(_ session: RingCall) {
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
    switch session.state.advance(status, now: now, elapsed: session.elapsed, allowed: allowed) {
    case .stop:
      end(session, status.state == .ended ? .remoteEnded : .failed)
      return
    case .fulfill:
      guard let action = session.pendingAnswer, action.timeoutDate > Date() else { end(session, .failed); return }
      do {
        // CallKit alone activates/deactivates this session. Do not invoke
        // AppleVoiceSession's foreground permission or setActive paths.
        let audio = AVAudioSession.sharedInstance()
        let saved = (audio.category, audio.mode, audio.categoryOptions)
        try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        session.restoreCategory = {
          guard audio.category == .playAndRecord, audio.mode == .voiceChat else { return }
          try? audio.setCategory(saved.0, mode: saved.1, options: saved.2)
        }
      } catch { end(session, .failed); return }
      observeInterruptions(session)
      guard action.timeoutDate > Date() else { end(session, .failed); return }
      session.pendingAnswer = nil
      action.fulfill()
    case .audio:
      if session.audio == nil { startAudio(session) }
      else {
        let audio = AVAudioSession.sharedInstance()
        if audio.category != .playAndRecord || audio.mode != .voiceChat { end(session, .failed); return }
      }
    case .wait:
      break
    }
    if previous != status.state || previousID != status.callId { notify() }
  }

  private func observeInterruptions(_ session: RingCall) {
    let names = [AVAudioSession.interruptionNotification, AVAudioSession.mediaServicesWereLostNotification,
                 AVAudioSession.mediaServicesWereResetNotification, AVAudioSession.routeChangeNotification]
    session.observers = names.map { name in
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self, weak session] event in
        if name == AVAudioSession.routeChangeNotification,
           event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt != AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { return }
        if name == AVAudioSession.interruptionNotification,
           event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.ended.rawValue { return }
        guard let self, let session else { return }
        self.queue.async { self.end(session, .failed) }
      }
    }
  }

  private func startAudio(_ session: RingCall) {
    let audio = AVAudioSession.sharedInstance()
    guard audio.category == .playAndRecord, audio.mode == .voiceChat, authorized,
          session.state.won, session.state.activated else { end(session, .failed); return }
    let borrowed = pepper_ring_audio(session.handle, true, session.muted)
    guard borrowed != 0, let io = PepperVoiceStart(borrowed, session.muted, false) else {
      end(session, .failed)
      return
    }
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
    session.observers.forEach { NotificationCenter.default.removeObserver($0) }
    if session.handle != 0 {
      _ = pepper_ring_audio(session.handle, false, true)
      if let io = session.audio { PepperVoiceStop(io); session.audio = nil }
      session.restoreCategory?()
      session.restoreCategory = nil
      pepper_ring_close(session.handle)
    }
    if let action = session.pendingAnswer, action.timeoutDate > Date() { action.fail() }
    session.pendingAnswer = nil
    if report && session.reported { provider.reportCall(with: session.uuid, endedAt: nil, reason: reason) }
    notify()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard action.timeoutDate > Date() else { return }
    guard let call, call.uuid == action.callUUID, authorized,
          now < (registration?.expiresAt ?? 0), call.state.answer(now: now) else { action.fail(); return }
    call.pendingAnswer = action
    if call.reported { submitAnswer(call) }
  }

  private func submitAnswer(_ session: RingCall) {
    guard let action = session.pendingAnswer, action.timeoutDate > Date(),
          authorized, now < (registration?.expiresAt ?? 0), now < session.state.invite.expires,
          pepper_ring_answer(session.handle) else { end(session, .failed); return }
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    guard let call else { return }
    call.state.activate()
    poll(call)
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    if let call, call.state.activated { end(call, .failed) }
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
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
    guard let call, call.uuid == action.callUUID else { action.fail(); return }
    if !call.state.answered { pepper_ring_decline(call.handle) }
    end(call, .remoteEnded, report: false)
    action.fulfill()
  }

  func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
    guard let action = action as? CXCallAction, let call, action.callUUID == call.uuid else { return }
    if action === call.pendingAnswer { call.pendingAnswer = nil }
    end(call, .failed)
  }

  func providerDidReset(_ provider: CXProvider) {
    if let call {
      call.pendingAnswer = nil
      end(call, .failed, report: false)
    }
  }
}
#endif
