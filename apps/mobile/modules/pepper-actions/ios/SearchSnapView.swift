import ExpoModulesCore
import React
import UIKit

// Mounted inside the list header. Listen through React Native's delegate
// splitter so UIKit still owns the pan, deceleration and rubber banding.
final class SearchSnapView: ExpoView, UIScrollViewDelegate {
  var distance: CGFloat = 0
  private weak var list: (UIView & RCTScrollableProtocol)?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    list?.removeScrollListener(self)
    list = nil
    guard window != nil else { return }
    var ancestor = superview
    while let view = ancestor {
      if let scrollable = view as? UIView & RCTScrollableProtocol {
        list = scrollable
        scrollable.addScrollListener(self)
        break
      }
      ancestor = view.superview
    }
  }

  func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint,
                                 targetContentOffset target: UnsafeMutablePointer<CGPoint>) {
    // Changing an edge target, even to the same limit, can cut off a flick.
    // Only resolve a stop that would leave part of the search field visible.
    let projected = target.pointee.y
    guard projected > 0, projected < distance else { return }
    let collapse = velocity.y == 0 ? projected >= distance / 2 : velocity.y > 0
    target.pointee.y = collapse ? distance : 0
  }
}
