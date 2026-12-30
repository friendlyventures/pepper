import Foundation

@objc(PepperIroh)
final class PepperIroh: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  // This callback runs on the voice control queue, never a render thread.
  // Pause audible clips before the first microphone packet can be sent.
  let voice = AppleVoiceSession(toneFocus: { token, id, active in
    CallTones.shared.speechChanged(token, id: id, active: active)
  }, audioFocus: { handle, active in
    DispatchQueue.main.sync { ClipSurface.callAudio(handle, active: active) }
  })

  private var toneOwner: UUID { voice.toneOwner }

  @objc(voiceRingOffer:expiresAt:video:resolve:reject:)
  func voiceRingOffer(_ id: String, expiresAt: NSNumber, video: Bool, resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { [toneOwner] in
      resolve(CallTones.shared.play(toneOwner, id: id, name: "incoming", expiresAt: expiresAt.doubleValue, video: video))
    }
  }

  @objc(voiceRing:expiresAt:resolve:reject:)
  func voiceRing(_ id: String, expiresAt: NSNumber, resolve: @escaping RCTPromiseResolveBlock,
                 reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { [toneOwner] in
      resolve(CallTones.shared.play(toneOwner, id: id, name: "incoming", expiresAt: expiresAt.doubleValue))
    }
  }

  @objc(voiceTone:cue:resolve:reject:)
  func voiceTone(_ id: String, cue: String, resolve: @escaping RCTPromiseResolveBlock,
                 reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { [toneOwner] in
      resolve(CallTones.shared.play(toneOwner, id: id, name: cue))
    }
  }

  @objc func invalidate() {
    DispatchQueue.main.async { [toneOwner] in CallTones.shared.invalidate(toneOwner) }
    voice.invalidate()
  }
  deinit { invalidate() }

  @objc(waitForChanges:token:revision:resolve:reject:)
  func waitForChanges(_ endpointID: String, token: String, revision: NSNumber,
                      resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .utility).async {
      guard !endpointID.utf8.contains(0), !token.utf8.contains(0) else {
        resolve(false)
        return
      }
      resolve(pepper_iroh_wait(endpointID, token, revision.uint64Value))
    }
  }

  @objc(canPreview:)
  func canPreview(_ href: String) -> NSNumber {
    NSNumber(value: LinkPreview(href)?.eligible ?? false)
  }

  @objc(preview:resolve:reject:)
  func preview(_ href: String,
               resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .utility).async {
      resolve(LinkPreview(href)?.fetch())
    }
  }

  @objc(request:json:resolve:reject:)
  func request(_ endpointID: String, json: String,
               resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    exchange(endpointID, json, nil, resolve, reject)
  }

  private static func transferToken(_ transferID: NSNumber) -> UInt64? {
    guard let id = UInt64(exactly: transferID.doubleValue), (1...9_007_199_254_740_991).contains(id) else { return nil }
    return id
  }

  @objc(transfer:json:transferID:resolve:reject:)
  func transfer(_ endpointID: String, json: String, transferID: NSNumber,
                resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let id = Self.transferToken(transferID) else {
      reject("ERR_IROH_INPUT", "Invalid transfer ID.", nil)
      return
    }
    exchange(endpointID, json, id, resolve, reject)
  }

  @objc(transferProgress:resolve:reject:)
  func transferProgress(_ transferID: NSNumber,
                        resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let id = Self.transferToken(transferID) else {
      resolve(-1)
      return
    }
    resolve(pepper_iroh_transfer_progress(id))
  }

  @objc(transferRoute:resolve:reject:)
  func transferRoute(_ transferID: NSNumber,
                     resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let id = Self.transferToken(transferID) else {
      resolve(0)
      return
    }
    resolve(pepper_iroh_transfer_route(id))
  }

  @objc(cancelTransfer:resolve:reject:)
  func cancelTransfer(_ transferID: NSNumber,
                      resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let id = Self.transferToken(transferID) else {
      resolve(false)
      return
    }
    resolve(pepper_iroh_cancel_transfer(id))
  }

  private func exchange(_ endpointID: String, _ json: String, _ id: UInt64?,
                        _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    // Rust waits for the response synchronously. Keep the JS and UI queues free.
    DispatchQueue.global(qos: .userInitiated).async {
      guard !endpointID.utf8.contains(0), !json.utf8.contains(0) else {
        reject("ERR_IROH_INPUT", "Invalid endpoint ID or request.", nil)
        return
      }
      let reply = id.map { pepper_iroh_transfer(endpointID, json, $0) } ?? pepper_iroh_request(endpointID, json)
      guard let payload = reply.json else {
        let error = reply.error.map { String(cString: $0) } ?? "Unable to reach your node."
        reject("ERR_IROH_REQUEST", error, nil)
        return
      }
      defer { pepper_iroh_free(payload) }
      resolve(String(cString: payload))
    }
  }
}
