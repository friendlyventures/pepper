import Dispatch

extension PepperIroh {
  @objc func constantsToExport() -> [AnyHashable: Any] {
    ["groupVoiceSupported": AppleVoiceSession.groupVoiceSupported,
     "videoSupported": AppleVisualSession.cameraAvailable,
     "screenReceiveSupported": AppleVisualSession.supported,
     "screenSendSupported": AppleVisualSession.supported && CallScreen.available]
  }

  // React Native snapshots constants once. Recheck external webcams
  // off the UI and audio queues when refreshing idle call capabilities.
  @objc(voiceCameraAvailable:reject:)
  func voiceCameraAvailable(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.global(qos: .utility).async { resolve(AppleVisualSession.cameraAvailable) }
  }

  @objc(voiceMediaPermission:reject:)
  func voiceMediaPermission(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.permission(resolve, video: true)
  }

  @objc(voiceOpenMedia:caller:resolve:reject:)
  func voiceOpenMedia(_ id: String, caller: Bool,
                      resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.open(id, caller: caller, media: true, resolve: resolve) { reject($0, $1, nil) }
  }

  @objc(voiceAdoptVisual:event:resolve:reject:)
  func voiceAdoptVisual(_ id: String, event: String,
                        resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.adoptVisual(id, event: event, resolve: resolve)
  }

  @objc(voiceDetachVisual:event:resolve:reject:)
  func voiceDetachVisual(_ id: String, event: String,
                         resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.detachVisual(id, event: event, resolve: resolve)
  }

  @objc(voiceCameraQuality:resolve:reject:)
  func voiceCameraQuality(_ mode: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { resolve(AppleVisualSession.chooseCameraQuality(mode)) }
  }

  @objc(voiceCamera:enabled:resolve:reject:)
  func voiceCamera(_ id: String, enabled: Bool,
                   resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.camera(id, enabled: enabled, resolve: resolve)
  }

  @objc(voiceScreen:enabled:resolve:reject:)
  func voiceScreen(_ id: String, enabled: Bool,
                   resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.screen(id, enabled: enabled, resolve: resolve)
  }

  @objc(voiceVisualStatus:resolve:reject:)
  func voiceVisualStatus(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.visualStatus(id, resolve: resolve)
  }

  @objc(groupOpen:resolve:reject:)
  func groupOpen(_ id: String,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupOpen(id, resolve: resolve)
  }

  @objc(groupLease:remainingMs:resolve:reject:)
  func groupLease(_ id: String, remainingMs: Double,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.lease(id, remainingMs: remainingMs, group: true, resolve: resolve)
  }

  @objc(groupOffer:slot:edgeId:caller:resolve:reject:)
  func groupOffer(_ id: String, slot: Double, edgeId: String, caller: Bool,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupOffer(id, slot: slot, edgeId: edgeId, caller: caller, resolve: resolve)
  }

  @objc(groupConnect:slot:edgeId:remote:resolve:reject:)
  func groupConnect(_ id: String, slot: Double, edgeId: String, remote: String,
                    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupConnect(id, slot: slot, edgeId: edgeId, remote: remote, resolve: resolve)
  }

  @objc(groupAdmit:first:second:muted:resolve:reject:)
  func groupAdmit(_ id: String, first: String, second: String, muted: Bool,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupAdmit(id, first: first, second: second, muted: muted, resolve: resolve)
  }

  @objc(groupAlive:slot:edgeId:resolve:reject:)
  func groupAlive(_ id: String, slot: Double, edgeId: String,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupAlive(id, slot: slot, edgeId: edgeId, resolve: resolve)
  }

  @objc(groupRevoke:slot:edgeId:resolve:reject:)
  func groupRevoke(_ id: String, slot: Double, edgeId: String,
                   resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupRevoke(id, slot: slot, edgeId: edgeId, resolve: resolve)
  }

  @objc(groupMute:muted:resolve:reject:)
  func groupMute(_ id: String, muted: Bool,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupMute(id, muted: muted, resolve: resolve)
  }

  @objc(groupClose:resolve:reject:)
  func groupClose(_ id: String,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.groupClose(id, resolve: resolve)
  }

  @objc(voicePermission:reject:)
  func voicePermission(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.permission(resolve)
  }

  @objc(voiceOpen:caller:resolve:reject:)
  func voiceOpen(_ id: String, caller: Bool,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.open(id, caller: caller, resolve: resolve) { reject($0, $1, nil) }
  }

  @objc(voiceProbe:paired:homeOffer:resolve:reject:)
  func voiceProbe(_ id: String, paired: String, homeOffer: String,
                  resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.probe(id, paired: paired, homeOffer: homeOffer, resolve: resolve)
  }

  @objc(voiceConfirm:paired:report:resolve:reject:)
  func voiceConfirm(_ id: String, paired: String, report: String,
                    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.confirm(id, paired: paired, report: report, resolve: resolve)
  }

  @objc(voiceHome:json:resolve:reject:)
  func voiceHome(_ id: String, json: String,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.home(id, json: json, resolve: resolve)
  }

  @objc(voiceConnectObserved:remote:muted:resolve:reject:)
  func voiceConnectObserved(_ id: String, remote: String, muted: Bool,
                            resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.connect(id, offer: remote, muted: muted, observed: true, resolve: resolve)
  }

  @objc(voiceConnect:remoteOffer:muted:resolve:reject:)
  func voiceConnect(_ id: String, remoteOffer: String, muted: Bool,
                    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.connect(id, offer: remoteOffer, muted: muted, resolve: resolve)
  }

  @objc(voiceMute:muted:resolve:reject:)
  func voiceMute(_ id: String, muted: Bool,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.mute(id, muted: muted, resolve: resolve)
  }

  @objc(voiceAlive:resolve:reject:)
  func voiceAlive(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.alive(id, resolve: resolve) { reject($0, $1, nil) }
  }

  @objc(voiceClose:resolve:reject:)
  func voiceClose(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.close(id, resolve: resolve)
  }
}
