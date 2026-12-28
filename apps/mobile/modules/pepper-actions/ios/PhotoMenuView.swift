import ExpoModulesCore
import UIKit

// The viewer and the toolbar share the same actions. UIKit owns the
// long-press lift, button expansion and dismissal, including cancellation.
final class PhotoMenuView: ExpoView, UIContextMenuInteractionDelegate {
  let onPhotoMenu = EventDispatcher()
  var menuButton = false {
    didSet {
      guard menuButton != oldValue else { return }
      if menuButton {
        removeInteraction(hold)
        let button = PhotoOptionsButton(frame: bounds)
        button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        button.accessibilityIdentifier = "photo-options"
        button.accessibilityLabel = "Photo options"
        button.showsMenuAsPrimaryAction = true
        button.menu = menu()
        button.isEnabled = canOpen
        button.visibility = { [weak self] visible in self?.visibility(visible) }
        addSubview(button)
        self.button = button
      } else {
        button?.removeFromSuperview()
        button = nil
        addInteraction(hold)
      }
    }
  }
  var canOpen = false {
    didSet {
      button?.isEnabled = canOpen
      if !canOpen { dismiss() }
    }
  }
  var saved = false {
    didSet { button?.menu = menu() }
  }
  var showInChat = false {
    didSet { button?.menu = menu() }
  }
  var photoActions = true {
    didSet { button?.menu = menu() }
  }
  private lazy var hold = UIContextMenuInteraction(delegate: self)
  private var button: PhotoOptionsButton?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(hold)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { dismiss() }
  }

  private func dismiss() {
    button?.contextMenuInteraction?.dismissMenu()
    hold.dismissMenu()
  }

  private func visibility(_ visible: Bool) {
    onPhotoMenu(["action": visible ? "open" : "dismiss"])
  }

  private func menu() -> UIMenu {
    var actions: [UIAction] = []
    if showInChat {
      actions.append(UIAction(title: "Show in Chat", image: UIImage(systemName: "bubble.left")) { [weak self] _ in
        self?.onPhotoMenu(["action": "showInChat"])
      })
    }
    if photoActions {
      actions.append(UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
        self?.onPhotoMenu(["action": "copy"])
      })
      actions.append(UIAction(title: "Save", image: UIImage(systemName: "square.and.arrow.down"),
                              attributes: saved ? .disabled : []) { [weak self] _ in
        self?.onPhotoMenu(["action": "save"])
      })
    }
    return UIMenu(children: actions)
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                              configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard canOpen else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in self?.menu() }
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration,
                              animator: UIContextMenuInteractionAnimating?) { visibility(true) }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                              animator: UIContextMenuInteractionAnimating?) { visibility(false) }
}

private final class PhotoOptionsButton: UIButton {
  var visibility: ((Bool) -> Void)?

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                       animator: UIContextMenuInteractionAnimating?) {
    super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
    visibility?(true)
  }

  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                                       animator: UIContextMenuInteractionAnimating?) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    visibility?(false)
  }
}
