extension PepperIroh {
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
