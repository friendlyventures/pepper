#if os(iOS)
import ReplayKit
import UIKit

// ReplayKit exposes a system button, not a programmatic presentation API.
// The user taps the real button. Do not search its subviews or synthesize taps.
@available(iOS, deprecated: 27)
@MainActor final class LegacyScreen: UIViewController, AppleScreenSelection, UIAdaptivePresentationControllerDelegate {
  private static weak var owner: LegacyScreen?
  private let valid: () -> Bool
  private let selected: () -> BroadcastReceiver.Output?
  private let stopped: () -> Void
  private var receiver: BroadcastReceiver?
  private var closed = false

  nonisolated static var available: Bool {
    guard let path = Bundle.main.builtInPlugInsURL?.appendingPathComponent("PepperBroadcast.appex"),
          Bundle(url: path)?.bundleIdentifier == BroadcastPipe.bundleID,
          let directory = BroadcastPipe.directory else { return false }
    return BroadcastPipe.endpoint(directory.appendingPathComponent("pb-000000000000")) != nil
  }

  init(valid: @escaping () -> Bool, selected: @escaping () -> BroadcastReceiver.Output?,
       stopped: @escaping () -> Void) {
    self.valid = valid
    self.selected = selected
    self.stopped = stopped
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { nil }

  func present() {
    let app = UIApplication.shared
    guard !closed, Self.owner == nil, Self.available, valid(), app.applicationState == .active,
          let scene = app.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive && $0.keyWindow != nil }),
          var presenter = scene.keyWindow?.rootViewController else { finish(); return }
    while let next = presenter.presentedViewController { presenter = next }
    guard !presenter.isBeingDismissed, presenter.viewIfLoaded?.window != nil else { finish(); return }
    Self.owner = self
    NotificationCenter.default.addObserver(self, selector: #selector(finish),
      name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
    modalPresentationStyle = .pageSheet
    sheetPresentationController?.detents = [.custom { _ in 172 }]
    sheetPresentationController?.prefersGrabberVisible = true
    presentationController?.delegate = self
    presenter.present(self, animated: true)
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 60, height: 60))
    picker.preferredExtension = BroadcastPipe.bundleID
    picker.showsMicrophoneButton = false
    picker.tintColor = .label
    let cancel = UIButton(type: .system)
    cancel.setTitle("Cancel", for: .normal)
    cancel.addTarget(self, action: #selector(finish), for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [picker, cancel])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      picker.widthAnchor.constraint(equalToConstant: 60),
      picker.heightAnchor.constraint(equalToConstant: 60),
      cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      cancel.widthAnchor.constraint(greaterThanOrEqualToConstant: 90),
      stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !closed, receiver == nil else { return }
    guard valid(), let directory = BroadcastPipe.directory else { finish(); return }
    receiver = BroadcastReceiver(in: directory, selected: { [weak self] in
      guard let self, !self.closed, !self.isBeingDismissed, self.view.window != nil,
            UIApplication.shared.applicationState != .background,
            UIApplication.shared.isProtectedDataAvailable, self.valid(), let output = self.selected()
      else { return nil }
      self.dismiss(animated: true)
      return output
    }, stopped: { [weak self] in self?.finish() })
    if receiver == nil { finish() }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish() }
  var tiers: UInt8 { receiver?.tiers ?? 0 }
  var overloaded: Bool { receiver?.overloaded ?? false }
  func adapt(_ quality: ScreenQuality) { receiver?.adapt(quality) }
  func requestIDR() { receiver?.requestIDR() }

  @objc private func finish() {
    guard !closed else { return }
    close()
    stopped()
  }

  func close() {
    guard !closed else { return }
    closed = true
    if Self.owner === self { Self.owner = nil }
    NotificationCenter.default.removeObserver(self)
    receiver?.close()
    receiver = nil
    if presentingViewController != nil && !isBeingDismissed { dismiss(animated: false) }
  }
}
#endif
