import ExpoModulesCore
import UIKit

// Keep both interactions on the same view so UIKit can arbitrate between
// holding for the menu, dragging to reorder and scrolling the list.
final class PinInteractionView: ExpoView, UIContextMenuInteractionDelegate, UIDragInteractionDelegate, UIDropInteractionDelegate {
  let onPinDrag = EventDispatcher()
  let onPinAction = EventDispatcher()
  var group = false
  var muteChoices: [String] = []
  var slot = -1
  var liftHeight: CGFloat = 0
  private var target = -1
  private var destination: Int?
  private weak var activeSession: UIDragSession?
  private let liftMask = CALayer()
  private var dragShade: UIView?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(UIContextMenuInteraction(delegate: self))
    let drag = UIDragInteraction(delegate: self)
    drag.isEnabled = true
    addInteraction(drag)
    addInteraction(UIDropInteraction(delegate: self))
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                              configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    onPinAction(["action": "hold"])
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self else { return nil }
      var items: [UIMenuElement] = [
        UIAction(title: self.group ? "View group" : "View profile",
                 image: UIImage(systemName: self.group ? "person.2" : "person.crop.circle")) { [weak self] _ in
          self?.onPinAction(["action": "profile"])
        },
        UIAction(title: "Unpin", image: UIImage(systemName: "pin.slash")) { [weak self] _ in
          self?.onPinAction(["action": "unpin"])
        },
      ]
      let choices = self.muteChoices.map { label in
        UIAction(title: label) { [weak self] _ in
          self?.onPinAction(["action": "mute", "label": label])
        }
      }
      if choices.count == 1 {
        choices[0].image = UIImage(systemName: "bell")
        items.append(choices[0])
      } else if !choices.isEmpty {
        items.append(UIMenu(title: "Mute", image: UIImage(systemName: "bell.slash"), children: choices))
      }
      return UIMenu(children: items)
    }
  }

  // The lifted snapshot stops above the caption. Its center has to return
  // to that same rectangle, even when the destination is the original pin.
  fileprivate var liftBounds: CGRect {
    guard liftHeight > 0, liftHeight < bounds.height else { return bounds }
    return CGRect(origin: bounds.origin, size: CGSize(width: bounds.width, height: liftHeight))
  }

  private func landingPreview(_ preview: UITargetedDragPreview) -> UITargetedDragPreview? {
    guard window != nil else { return nil }
    let center = CGPoint(x: liftBounds.midX, y: liftBounds.midY)
    return preview.retargetedPreview(with: UIDragPreviewTarget(container: self, center: center))
  }

  private func pinPreview(lift: Bool = false) -> UITargetedDragPreview? {
    guard window != nil else { return nil }
    let parameters = UIDragPreviewParameters()
    parameters.backgroundColor = .clear
    // UIKit crossfades the menu and lift snapshots. Let only the menu
    // carry the caption so two names never overlap as the pin moves.
    if lift && liftBounds != bounds {
      parameters.visiblePath = UIBezierPath(rect: liftBounds)
    }
    parameters.shadowPath = UIBezierPath()
    return UITargetedDragPreview(view: self, parameters: parameters)
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                              highlightPreviewForItemWithIdentifier identifier: NSCopying) -> UITargetedPreview? {
    pinPreview()
  }

  func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                              dismissalPreviewForItemWithIdentifier identifier: NSCopying) -> UITargetedPreview? {
    pinPreview()
  }

  func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
    guard slot >= 0 else { return [] }
    // No message, name, peer ID or transferable representation leaves the grid.
    session.localContext = self
    return [UIDragItem(itemProvider: NSItemProvider())]
  }

  func dragInteraction(_ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: UIDragSession) -> Bool {
    true
  }

  func dragInteraction(_ interaction: UIDragInteraction, previewForLifting item: UIDragItem,
                       session: UIDragSession) -> UITargetedDragPreview? {
    pinPreview(lift: true)
  }

  func dragInteraction(_ interaction: UIDragInteraction, previewForCancelling item: UIDragItem,
                       withDefault preview: UITargetedDragPreview) -> UITargetedDragPreview? {
    landingPreview(preview)
  }

  func dragInteraction(_ interaction: UIDragInteraction, sessionWillBegin session: UIDragSession) {
    // UIKit has its snapshot now. Hide the source before React receives
    // "begin", keeping this view hit-testable for drops in its own slot.
    layer.mask = liftMask
    activeSession = session
    destination = nil
    target = slot
    showDragShade()
    onPinDrag(["action": "begin", "slot": slot])
  }

  func dragInteraction(_ interaction: UIDragInteraction, session: UIDragSession, willEndWith operation: UIDropOperation) {
    // React now hides the content. UIKit must see an unmasked drop
    // target, otherwise it fades the preview before returning it.
    if activeSession === session { layer.mask = nil }
  }

  func dragInteraction(_ interaction: UIDragInteraction, session: UIDragSession, didEndWith operation: UIDropOperation) {
    hideDragShade(animated: true)
    // The drag session can end long before UIKit lands the preview.
    // Leave the source hidden and the destination vacant until then.
    if activeSession === session, destination == nil { finishDrag() }
  }

  private func finishDrag() {
    if layer.mask === liftMask { layer.mask = nil }
    activeSession = nil
    let index = destination ?? -1
    destination = nil
    onPinDrag(["action": "end", "slot": index])
  }

  func dragInteraction(_ interaction: UIDragInteraction, item: UIDragItem,
                       willAnimateCancelWith animator: UIDragAnimating) {
    guard let session = activeSession else { return }
    destination = -1
    animator.addCompletion { [weak self] _ in
      guard let self, self.activeSession === session else { return }
      self.finishDrag()
    }
  }

  // UIKit dims the whole scene while the menu is open, then lifts the
  // drag preview above the window. Continue the tint under that preview,
  // including the navigation bar, status rail and any second pane.
  private func showDragShade() {
    guard let window, dragShade == nil else { return }
    let shade = UIView(frame: window.bounds)
    shade.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    shade.isUserInteractionEnabled = false
    shade.accessibilityElementsHidden = true
    shade.backgroundColor = .black
    shade.alpha = 0
    window.addSubview(shade)
    dragShade = shade
    NotificationCenter.default.addObserver(self, selector: #selector(interruptDrag),
                                            name: UIScene.willDeactivateNotification, object: window.windowScene)
    // Match the menu's dismissal fade. A faster entrance stacks both
    // shades briefly, most noticeably on a long hold before a drag.
    let opacity: CGFloat = traitCollection.userInterfaceStyle == .dark ? 0.45 : 0.20
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.24) {
      shade.alpha = opacity
    }
  }

  private func hideDragShade(animated: Bool) {
    guard let shade = dragShade else { return }
    dragShade = nil
    NotificationCenter.default.removeObserver(self, name: UIScene.willDeactivateNotification, object: nil)
    guard animated, !UIAccessibility.isReduceMotionEnabled else {
      shade.removeFromSuperview()
      return
    }
    UIView.animate(withDuration: 0.16, delay: 0, options: .beginFromCurrentState) {
      shade.alpha = 0
    } completion: { _ in shade.removeFromSuperview() }
  }

  @objc private func interruptDrag() {
    if layer.mask === liftMask { layer.mask = nil }
    hideDragShade(animated: false)
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    if newWindow !== window { interruptDrag() }
    super.willMove(toWindow: newWindow)
  }

  private func source(_ session: UIDropSession) -> PinInteractionView? {
    guard let source = session.localDragSession?.localContext as? PinInteractionView,
          source.window != nil, source.window === window, slot >= 0 else { return nil }
    return source
  }

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    source(session) != nil
  }

  func hover(_ index: Int) {
    guard target != index else { return }
    target = index
    onPinDrag(["action": "target", "slot": index])
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    guard let source = source(session) else { return UIDropProposal(operation: .cancel) }
    source.hover(slot)
    let proposal = UIDropProposal(operation: .move)
    proposal.prefersFullSizePreview = true
    return proposal
  }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    source(session)?.destination = slot
  }

  func dropInteraction(_ interaction: UIDropInteraction, concludeDrop session: UIDropSession) {
    guard let drag = session.localDragSession, let pin = drag.localContext as? PinInteractionView,
          pin.activeSession === drag else { return }
    pin.finishDrag()
  }

  func dropInteraction(_ interaction: UIDropInteraction, previewForDropping item: UIDragItem,
                       withDefault preview: UITargetedDragPreview) -> UITargetedDragPreview? {
    landingPreview(preview)
  }
}

// The pin cells handle reordering. The enclosing list accepts only local
// drops below the entire grid, including when the last row isn't full.
final class PinListDropView: ExpoView, UIDropInteractionDelegate {
  let onPinDropFinished = EventDispatcher()
  var landing: [String: Double]?
  private var drops: [ObjectIdentifier: String] = [:]
  private var destination: (center: CGPoint, transform: CGAffineTransform)?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(UIDropInteraction(delegate: self))
  }

  private func source(_ session: UIDropSession) -> PinInteractionView? {
    guard let pin = session.localDragSession?.localContext as? PinInteractionView,
          pin.isDescendant(of: self), pin.slot >= 0 else { return nil }
    return pin
  }

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    source(session) != nil
  }

  private func accepts(_ session: UIDropSession) -> Bool {
    let point = session.location(in: self)
    guard let edge = landing?["edge"] else { return false }
    return bounds.contains(point) && point.y >= edge
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    guard let pin = source(session) else { return UIDropProposal(operation: .cancel) }
    pin.hover(pin.slot)
    let proposal = UIDropProposal(operation: accepts(session) ? .move : .cancel)
    proposal.prefersFullSizePreview = true
    return proposal
  }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    destination = nil
    guard let pin = source(session), accepts(session), let landing,
          let x = landing["x"], let y = landing["y"], let scale = landing["scale"] else { return }
    // Capture before the React commit removes the tile and moves its neighbors.
    // The list supplies the scaled center of the full tile.
    let center = CGPoint(x: x, y: y + (pin.liftBounds.midY - pin.bounds.midY) * scale)
    destination = (center, CGAffineTransform(scaleX: scale, y: scale))
    let dropID = UUID().uuidString
    drops[ObjectIdentifier(session)] = dropID
    pin.onPinDrag(["action": "unpin", "slot": pin.slot, "dropID": dropID])
  }

  // Unpinning removes the source view. The list survives the move and
  // can reveal the new row's avatar when UIKit relinquishes the preview.
  func dropInteraction(_ interaction: UIDropInteraction, concludeDrop session: UIDropSession) {
    guard let dropID = drops.removeValue(forKey: ObjectIdentifier(session)) else { return }
    onPinDropFinished(["dropID": dropID])
  }

  func dropInteraction(_ interaction: UIDropInteraction, previewForDropping item: UIDragItem,
                       withDefault preview: UITargetedDragPreview) -> UITargetedDragPreview? {
    guard let destination else { return nil }
    self.destination = nil
    return preview.retargetedPreview(with: UIDragPreviewTarget(container: self, center: destination.center,
                                                             transform: destination.transform))
  }
}
