import SafariServices
import UIKit

// Safari owns navigation, website data, and Open in Browser. Only the native
// dismissal returns to Pepper. In particular, a redirect is never a callback.
@MainActor
final class InAppBrowser: NSObject, @MainActor SFSafariViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  private weak var viewer: SFSafariViewController?
  private var completion: ((Bool) -> Void)?

  nonisolated override init() { super.init() }

  func open(_ raw: String, from presenter: UIViewController?, completion: @escaping (Bool) -> Void) {
    guard self.completion == nil, let presenter,
          raw.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil,
          !raw.contains("\\"), let url = URL(string: raw),
          let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
          url.host?.isEmpty == false, url.user == nil, url.password == nil else {
      completion(false)
      return
    }
    self.completion = completion
    // A link confirmation can still be animating out when its action fires.
    if let alert = presenter.presentedViewController, alert.isBeingDismissed,
       let transition = alert.transitionCoordinator,
       transition.animate(alongsideTransition: nil, completion: { [weak self, weak presenter] _ in
         self?.present(url, from: presenter)
       }) { return }
    present(url, from: presenter)
  }

  private func present(_ url: URL, from presenter: UIViewController?) {
    guard completion != nil, let presenter,
          presenter.presentedViewController == nil, !presenter.isBeingDismissed,
          !(presenter is UIAlertController),
          presenter.viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive else {
      finish(false)
      return
    }
    let controller = SFSafariViewController(url: url)
    controller.dismissButtonStyle = .close
    controller.delegate = self
    controller.presentationController?.delegate = self
    viewer = controller
    presenter.present(controller, animated: true)
    if controller.presentingViewController == nil { finish(false) }
  }

  func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
    if controller === viewer { finish(true) }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    if presentationController.presentedViewController === viewer { finish(true) }
  }

  func cancel() {
    viewer?.dismiss(animated: false)
    finish(false)
  }

  private func finish(_ opened: Bool) {
    let done = completion
    viewer = nil
    completion = nil
    done?(opened)
  }
}
