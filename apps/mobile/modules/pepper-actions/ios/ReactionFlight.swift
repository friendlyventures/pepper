import UIKit

// The menu and inverted transcript live in different coordinate spaces.
// Keep one glyph above both, even after the menu is gone. The final position
// comes from the selected pill, including wraps, clock and album insets.
final class ReactionFlight: UILabel {
  private weak var bubble: MessageActionsView?
  private weak var destination: UIView?
  private var marker = ""
  private var start = CACurrentMediaTime()
  private var previous: CGFloat = 0
  private var initialScale: CGFloat = 1
  private var link: CADisplayLink?
  private static let hideKey = "reactionFlight"

  static func launch(_ emoji: String, from source: UILabel, to bubble: MessageActionsView, in window: UIWindow) {
    guard source.window === window, !source.bounds.isEmpty else { return }
    let flight = ReactionFlight()
    flight.bubble = bubble
    flight.marker = "reaction-emoji-" + emoji
    flight.text = emoji
    flight.font = .systemFont(ofSize: 20)
    flight.textAlignment = .center
    flight.isAccessibilityElement = false
    flight.isUserInteractionEnabled = false
    flight.bounds.size = CGSize(width: 44, height: 44)
    let frame = source.convert(source.bounds, to: window)
    flight.center = CGPoint(x: frame.midX, y: frame.midY)
    flight.initialScale = source.font.pointSize / flight.font.pointSize
    flight.transform = CGAffineTransform(scaleX: flight.initialScale, y: flight.initialScale)
    source.alpha = 0
    window.addSubview(flight)
    let link = CADisplayLink(target: flight, selector: #selector(step(_:)))
    flight.link = link
    link.add(to: .main, forMode: .common)
  }

  private func findGlyph(in view: UIView) -> UIView? {
    if view.accessibilityIdentifier == marker { return view }
    for child in view.subviews {
      if let glyph = findGlyph(in: child) { return glyph }
    }
    return nil
  }

  @objc private func step(_ link: CADisplayLink) {
    let t = CGFloat((link.targetTimestamp - start) / 0.32)
    guard t < 1, let window, let bubble, bubble.window === window,
          !UIAccessibility.isReduceMotionEnabled, UIApplication.shared.applicationState == .active else {
      return removeFromSuperview()
    }

    if let destination {
      guard destination.accessibilityIdentifier == marker, destination.isDescendant(of: bubble) else {
        return removeFromSuperview()
      }
    } else if let text, bubble.selectedReactions.contains(text), let glyph = findGlyph(in: bubble), !glyph.bounds.isEmpty {
      destination = glyph
      // Hide just the glyph. The pill and its avatars reveal underneath.
      // Never change a recycled Fabric view's model opacity.
      let hide = CABasicAnimation(keyPath: "opacity")
      hide.fromValue = 0
      hide.toValue = 0
      hide.duration = 0.32
      glyph.layer.add(hide, forKey: Self.hideKey)
    }

    // Advance by the remaining distance, so measuring a new pill partway
    // through the flight redirects the path without a position jump.
    let rect = bubble.convert(bubble.bounds, to: window)
    let target = destination.map { $0.convert($0.bounds, to: window) }
    let x = target?.midX ?? rect.minX + 26
    let y = target?.midY ?? rect.maxY - 23
    let progress = t * t * (3 - 2 * t)
    let fraction = (progress - previous) / (1 - previous)
    center = CGPoint(x: center.x + (x - center.x) * fraction, y: center.y + (y - center.y) * fraction)
    previous = progress
    let scale = 1 + (initialScale - 1) * (1 - progress) + 0.2 * sin(.pi * t)
    transform = CGAffineTransform(scaleX: scale, y: scale)
    // A removed message, failed local write or offscreen pill may never land.
    if destination == nil { alpha = min(1, (1 - t) * 4) }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window == nil else { return }
    link?.invalidate()
    link = nil
    destination?.layer.removeAnimation(forKey: Self.hideKey)
  }
}
