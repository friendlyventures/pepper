import ExpoModulesCore
import UIKit

public final class PepperLayoutModule: Module {
  private var composerObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PepperLayout")
    // React Native exposes scrollEnabled but no indicator props on multiline TextInput.
    OnCreate {
      self.composerObserver = NotificationCenter.default.addObserver(
        forName: UITextView.textDidBeginEditingNotification, object: nil, queue: .main
      ) { note in
        guard let editor = note.object as? UITextView, editor.accessibilityIdentifier == "composer" else { return }
        editor.showsVerticalScrollIndicator = false
        editor.showsHorizontalScrollIndicator = false
      }
    }
    OnDestroy {
      if let observer = self.composerObserver { NotificationCenter.default.removeObserver(observer) }
    }
    View(LayoutProbe.self) {
      Events("onGeometry")
    }
    View(CapsuleEffect.self) {
      Prop("progress") { (view: CapsuleEffect, progress: Double) in
        view.progress = progress
      }
    }
  }
}

// A probe fills its own presentation, so sheets and Split View never borrow
// another window's insets or assume a particular camera position.
final class LayoutProbe: ExpoView {
  let onGeometry = EventDispatcher()
  private var previous: [String: CGFloat]?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    if #available(iOS 27.1, *) {
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: LayoutProbe, _: UITraitCollection) in view.setNeedsLayout()
      }
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  @available(iOS 27.1, *)
  private func barFrame(on edge: UIRectEdge) -> CGRect {
    let bar: UIView.LayoutRegion
    if #available(iOS 27.2, *) {
      bar = .bar(onEdge: edge)
    } else {
      // 27.1 requires the actual control size.
      bar = .bar(onEdge: edge, extent: 44)
    }
    return bounds.inset(by: edgeInsets(for: bar))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, !bounds.isEmpty, #available(iOS 27.1, *) else { return }
    let edge = traitCollection.verticalBarEdge
    let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
    let left = (edge == .leading) != rtl
    let vertical = edge != .unspecified
    var extent: CGFloat = 0
    var top = safeAreaInsets.top
    var bottom = safeAreaInsets.bottom
    var side: CGFloat = 0
    if vertical {
      let bar = barFrame(on: left ? .left : .right)
      extent = bar.width
      top = max(top, bar.minY)
      bottom = max(bottom, bounds.maxY - bar.maxY)
      side = left ? bar.minX : bounds.maxX - bar.maxX
    }
    for region in reservedRegions(kind: .occlusion) {
      let rect = region.frame
      guard rect.intersects(bounds) else { continue }
      if rect.midY < bounds.midY {
        top = max(top, rect.maxY)
      } else {
        bottom = max(bottom, bounds.maxY - rect.minY)
      }
    }
    let fold = reservedRegions(kind: .division).first {
      $0.frame.height > $0.frame.width && $0.frame.intersects(bounds)
    }?.frame
    var values: [String: CGFloat] = [
      "side": vertical ? (left ? -1 : 1) : 0, "extent": extent,
      "inset": side, "top": top, "bottom": bottom,
      "foldStart": fold?.minX ?? 0, "foldEnd": fold?.maxX ?? 0
    ]
    if !vertical {
      let bar = barFrame(on: .top)
      if bar.minY < top && !bar.isEmpty {
        values["barCenter"] = bar.midY
        values["barLeft"] = bar.minX
        values["barRight"] = bounds.maxX - bar.maxX
      }
    }
    guard values != previous else { return }
    previous = values
    onGeometry(values)
  }
}
