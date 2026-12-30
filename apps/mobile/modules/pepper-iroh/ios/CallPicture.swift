#if os(iOS)
import AVKit
import UIKit

/// AVKit owns the floating window. Its only input is another display of the
/// same authenticated, decoded remote frames as the inline call view.
@MainActor final class CallPicture: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
  nonisolated static var supported: Bool {
    let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String]
    return modes?.contains("audio") == true && AVPictureInPictureController.isPictureInPictureSupported()
  }

  private let id: String
  private let changed: () -> Void
  private var controller: AVPictureInPictureController?
  private var pending: AppleVoiceSession.Resolve?
  private var startTimeout: DispatchWorkItem?
  private var restore: ((Bool) -> Void)?
  private var restoreRequested = false
  private var restoreTimeout: DispatchWorkItem?
  private var display: PepperCallVideo?
  // Will-start allows rendering during the transition. The inline UI may
  // collapse only after AVKit reports success, never on a failed attempt.
  private(set) var presenting = false
  private(set) var active = false
  private var missingSince: ContinuousClock.Instant?

  init(id: String, changed: @escaping () -> Void) {
    self.id = id
    self.changed = changed
  }

  func update(size: CGSize?, foreground: Bool, receiving: Bool) {
    if !receiving {
      // A camera ↔ display switch can briefly signal off. The owner has
      // already removed the previous pixels, never hold the last frame.
      if presenting && missingSince == nil { missingSince = .now }
      if !presenting || missingSince.map({ $0 + .seconds(2) <= .now }) == true { invalidate() }
      return
    }
    missingSince = nil
    guard let size, size.width > 0, size.height > 0 else { return }
    if foreground && restore != nil {
      if !restoreRequested && PepperCallVideo.inlineRemote(id, excluding: display) != nil {
        finishRestore(true)
      }
    } else if foreground && !presenting && pending == nil {
      guard let source = PepperCallVideo.inlineRemote(id, excluding: display) else {
        invalidate()
        return
      }
      if controller?.contentSource?.activeVideoCallSourceView !== source {
        invalidate()
        let content = AVPictureInPictureVideoCallViewController()
        content.preferredContentSize = size
        content.view.backgroundColor = .black
        let video = PepperCallVideo(appContext: nil)
        video.contentFit = "contain"
        video.frame = content.view.bounds
        video.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        content.view.addSubview(video)
        display = video
        let input = AVPictureInPictureController.ContentSource(
          activeVideoCallSourceView: source, contentViewController: content)
        let pip = AVPictureInPictureController(contentSource: input)
        pip.delegate = self
        pip.canStartPictureInPictureAutomaticallyFromInline = true
        controller = pip
      }
    }
    if let content = controller?.contentSource?.activeVideoCallContentViewController,
       content.preferredContentSize != size { content.preferredContentSize = size }
  }

  func start(_ resolve: @escaping AppleVoiceSession.Resolve) {
    guard let controller, pending == nil else { resolve(false); return }
    if controller.isPictureInPictureActive { resolve(active); return }
    guard !presenting, controller.isPictureInPicturePossible else { resolve(false); return }
    pending = resolve
    let timeout = DispatchWorkItem { [weak self] in self?.invalidate() }
    startTimeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: timeout)
    controller.startPictureInPicture()
  }

  func stop() -> Bool {
    guard let controller, active, restore == nil else { return false }
    controller.stopPictureInPicture()
    return true
  }

  func invalidate() {
    let retired = controller
    controller = nil
    retired?.delegate = nil
    display?.callId = ""
    display?.removeFromSuperview()
    display = nil
    if presenting || pending != nil { retired?.stopPictureInPicture() }
    retired?.contentSource = nil
    active = false
    presenting = false
    missingSince = nil
    finish(false)
    finishRestore(false)
  }

  func takeRestoreRequest() -> Bool {
    defer { restoreRequested = false }
    return restoreRequested
  }

  private func finishRestore(_ shown: Bool) {
    restoreTimeout?.cancel()
    restoreTimeout = nil
    restoreRequested = false
    let complete = restore
    restore = nil
    complete?(shown)
  }

  // The system's restore action returns to this call, unlike closing PiP.
  // Wait for the foreground bridge to restore the inline view before
  // completing the animation. Call end and lock cancel the pending request.
  func pictureInPictureController(_ pip: AVPictureInPictureController,
      restoreUserInterfaceForPictureInPictureStopWithCompletionHandler complete: @escaping (Bool) -> Void) {
    guard pip === controller, restore == nil, UIApplication.shared.isProtectedDataAvailable else {
      complete(false)
      return
    }
    restore = complete
    restoreRequested = true
    let timeout = DispatchWorkItem { [weak self] in self?.finishRestore(false) }
    restoreTimeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: timeout)
  }

  private func finish(_ ok: Bool) {
    startTimeout?.cancel()
    startTimeout = nil
    let resolve = pending
    pending = nil
    resolve?(ok)
  }

  func pictureInPictureControllerWillStartPictureInPicture(_ pip: AVPictureInPictureController) {
    guard pip === controller else { return }
    guard UIApplication.shared.isProtectedDataAvailable else { invalidate(); return }
    presenting = true
    display?.callId = id
    changed()
  }

  func pictureInPictureControllerDidStartPictureInPicture(_ pip: AVPictureInPictureController) {
    guard pip === controller else { return }
    active = presenting
    finish(active)
  }

  func pictureInPictureController(_ pip: AVPictureInPictureController,
                                  failedToStartPictureInPictureWithError error: Error) {
    guard pip === controller else { return }
    invalidate()
    changed()
  }

  func pictureInPictureControllerDidStopPictureInPicture(_ pip: AVPictureInPictureController) {
    guard pip === controller else { return }
    display?.callId = ""
    active = false
    presenting = false
    finish(false)
    changed()
  }
}
#endif
