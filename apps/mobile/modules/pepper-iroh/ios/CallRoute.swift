#if os(iOS)
import AVFoundation
import UIKit

// The voice session already allows HFP. Picking an HFP input routes both
// directions. Avoid A2DP (playback only) and avoid changing the category.
struct CallRoute {
  let label: String
  let uid: String?
  let selected: Bool

  static var current: String {
    switch AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType {
    case .builtInSpeaker: return "speaker"
    case .builtInReceiver: return "receiver"
    case .bluetoothHFP, .bluetoothLE, .bluetoothA2DP: return "bluetooth"
    case .headphones, .lineOut, .usbAudio: return "wired"
    default: return "other"
    }
  }

  static func choices(phone: Bool) -> [Self] {
    let session = AVAudioSession.sharedInstance()
    let currentInput = session.currentRoute.inputs.first?.uid
    let speaker = current == "speaker"
    var choices = [Self(label: "Speaker", uid: nil, selected: speaker)]
    for port in session.availableInputs ?? [] {
      let name: String
      switch port.portType {
      case .builtInMic:
        // Wired, output-only headphones still carry the built-in mic's output.
        if current == "wired" && port.uid == currentInput { name = "Headphones" }
        else if phone { name = "iPhone" }
        else { continue }
      case .bluetoothHFP, .headsetMic, .usbAudio:
        name = port.portName
      default: continue
      }
      choices.append(Self(label: name, uid: port.uid, selected: !speaker && currentInput == port.uid))
    }
    return choices
  }

  // A tap with no accessory should change the route, even if the session
  // temporarily omits the built-in mic from its available input list.
  static func builtInToggle(phone: Bool) -> Bool? {
    let session = AVAudioSession.sharedInstance()
    let route = session.currentRoute
    guard phone, route.outputs.count == 1,
          route.inputs.map(\.portType) == [.builtInMic],
          let inputs = session.availableInputs,
          inputs.allSatisfy({ $0.portType == .builtInMic }) else { return nil }
    switch route.outputs[0].portType {
    case .builtInSpeaker: return false
    case .builtInReceiver: return true
    default: return nil
    }
  }

  func apply(_ claim: AppleAudioClaim) -> Bool {
    guard AppleAudioClaim.configured else { return false }
    let session = AVAudioSession.sharedInstance()
    let prior = session.preferredInput
    let speaker = Self.current == "speaker"
    let port = session.availableInputs?.first { $0.uid == uid }
    guard uid == nil || port != nil else { return false }
    do {
      if uid == nil {
        try session.setPreferredInput(nil)
        try session.overrideOutputAudioPort(.speaker)
      } else {
        try session.overrideOutputAudioPort(.none)
        try session.setPreferredInput(port)
      }
      let saved = claim.preferredUID
      claim.resetRoute = {
        if Self.current == "speaker" { try? session.overrideOutputAudioPort(.none) }
        if session.preferredInput?.uid == uid {
          try? session.setPreferredInput(session.availableInputs?.first { $0.uid == saved })
        }
      }
      return true
    } catch {
      try? session.setPreferredInput(prior)
      if speaker { try? session.overrideOutputAudioPort(.speaker) }
      return false
    }
  }
}

extension AppleVoiceSession {
  // Only route live media. Leave CallKit activation, ringing and the
  // voice-processing audio category alone. Never reapply on camera flips.
  func videoSpeaker(_ id: String, resolve: @escaping Resolve) {
    withAudio(id) { claim, io in
      guard let claim, io != nil, !claim.videoRouteConsidered else { resolve(false); return }
      claim.videoRouteConsidered = true
      let session = AVAudioSession.sharedInstance()
      let route = session.currentRoute
      guard AppleAudioClaim.configured, claim.dismissRoute == nil, claim.resetRoute == nil,
            route.outputs.map(\.portType) == [.builtInReceiver],
            route.inputs.map(\.portType) == [.builtInMic],
            session.preferredInput == nil,
            session.availableInputs?.allSatisfy({ $0.portType == .builtInMic }) == true else {
        resolve(false)
        return
      }
      do {
        try session.overrideOutputAudioPort(.speaker)
        claim.resetRoute = {
          if CallRoute.current == "speaker" { try? session.overrideOutputAudioPort(.none) }
        }
        resolve(true)
      } catch { resolve(false) }
    }
  }

  func chooseAudioRoute(_ id: String, resolve: @escaping Resolve) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { resolve(false); return }
      self.chooseAudioRoute(id, phone: UIDevice.current.userInterfaceIdiom == .phone, resolve: resolve)
    }
  }

  private func chooseAudioRoute(_ id: String, phone: Bool, resolve: @escaping Resolve) {
    withAudio(id) { [weak self] claim, io in
      guard let claim, io != nil, claim.dismissRoute == nil else { resolve(false); return }
      if let speaker = CallRoute.builtInToggle(phone: phone), AppleAudioClaim.configured {
        do {
          try AVAudioSession.sharedInstance().overrideOutputAudioPort(speaker ? .speaker : .none)
          claim.videoRouteConsidered = true
          // Preserve any preferred-input cleanup left by an earlier picker.
          if claim.resetRoute == nil {
            claim.resetRoute = {
              if CallRoute.current == "speaker" { try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none) }
            }
          }
          resolve(true)
          return
        } catch { /* Offer the native route list if the direct change failed. */ }
      }
      let sheet = RouteSheet { [weak self, weak claim] choice in
        guard let self else { resolve(false); return }
        self.withAudio(id, dismissing: true) { [weak claim] current, io in
          guard let claim, claim === current else { resolve(false); return }
          claim.dismissRoute = nil
          guard io != nil, let choice else { resolve(false); return }
          resolve(choice.apply(claim))
        }
      }
      claim.dismissRoute = { DispatchQueue.main.async { sheet.close() } }
      DispatchQueue.main.async { sheet.show() }
    }
  }
}

private final class RouteSheet: NSObject, UIAdaptivePresentationControllerDelegate {
  private var reply: ((CallRoute?) -> Void)?
  private weak var alert: UIAlertController?
  init(_ reply: @escaping (CallRoute?) -> Void) { self.reply = reply }

  @MainActor func show() {
    guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
      .first(where: { $0.activationState == .foregroundActive })?.keyWindow,
      var presenter = window.rootViewController else { finish(nil); return }
    while let next = presenter.presentedViewController { presenter = next }
    guard !(presenter is UIAlertController), presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed else { finish(nil); return }
    let menu = UIAlertController(title: "Call audio", message: nil, preferredStyle: .actionSheet)
    for route in CallRoute.choices(phone: UIDevice.current.userInterfaceIdiom == .phone) {
      let action = UIAlertAction(title: route.selected ? "✓  " + route.label : route.label, style: .default) { [weak self] _ in self?.finish(route) }
      menu.addAction(action)
    }
    menu.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.finish(nil) })
    if let popover = menu.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 56, width: 1, height: 1)
    }
    NotificationCenter.default.addObserver(self, selector: #selector(close),
      name: UIApplication.didEnterBackgroundNotification, object: nil)
    alert = menu
    menu.presentationController?.delegate = self
    presenter.present(menu, animated: true)
  }

  @MainActor func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish(nil) }
  @MainActor @objc func close() { alert?.dismiss(animated: false); finish(nil) }
  @MainActor private func finish(_ route: CallRoute?) {
    NotificationCenter.default.removeObserver(self)
    let result = reply
    reply = nil
    result?(route)
  }
}
#endif
