import ExpoModulesCore
import UIKit

// One transparent, non-interactive overlay per visible transcript. Neither
// the source pixels nor the animation cross the bridge.
final class MessageDustView: ExpoView {
  private var cloud: DustCloud?
  private var link: CADisplayLink?
  private var start: CFTimeInterval = 0

  func capture(_ tag: Int) -> Double {
    clear()
    guard !UIAccessibility.isReduceMotionEnabled, let window,
          let bubble = appContext?.findView(withTag: tag, ofType: UIView.self),
          bubble.window === window, !bubble.isHidden, bubble.alpha > 0.1 else { return 0 }
    let frame = bubble.convert(bubble.bounds, to: self)
    let crop = frame.intersection(bounds)
    guard crop.width > 1, crop.height > 1 else { return 0 }
    let format = UIGraphicsImageRendererFormat()
    format.scale = min(2, window.screen.scale)
    format.preferredRange = .standard
    let image = UIGraphicsImageRenderer(size: crop.size, format: format).image { _ in
      bubble.drawHierarchy(in: frame.offsetBy(dx: -crop.minX, dy: -crop.minY), afterScreenUpdates: false)
    }
    cloud = DustCloud(image, crop)
    return cloud == nil ? 0 : Double(frame.height)
  }

  func finish(_ success: Bool) {
    guard success, let cloud, window != nil, !UIAccessibility.isReduceMotionEnabled else { return clear() }
    layer.addSublayer(cloud.original)
    layer.addSublayer(cloud.dust)
    start = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
    self.link = link
    link.add(to: .main, forMode: .common)
  }

  @objc private func frame(_ link: CADisplayLink) {
    let elapsed = Float(link.targetTimestamp - start)
    guard elapsed < 1.25, !UIAccessibility.isReduceMotionEnabled else { return clear() }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cloud?.render(elapsed)
    CATransaction.commit()
  }

  private func clear() {
    link?.invalidate()
    link = nil
    cloud?.original.removeFromSuperlayer()
    cloud?.dust.removeFromSuperlayer()
    cloud = nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { clear() }
  }
}

private final class DustCloud {
  let original = CALayer()
  let dust = CALayer()
  private let rect: CGRect
  private let plane: CGContext
  private let pad, columns: Int
  private struct Grain {
    let color: UInt32
    let x, y, release, life, vx, vy: Float
  }
  private var grains = [Grain]()

  init?(_ image: UIImage, _ rect: CGRect) {
    guard let source = image.cgImage else { return nil }
    self.rect = rect
    original.contents = source
    original.frame = rect

    // Keep an intact, sharp snapshot ahead of the sweep. Sample only a
    // bounded number of grains and composite them into a single small plane.
    let scale = min(1.5, sqrt(44000 / (rect.width * rect.height)))
    let w = max(1, Int(rect.width * scale)), h = max(1, Int(rect.height * scale))
    columns = w
    pad = Int(80 * scale)
    let width = w + 2 * pad, height = h + 2 * pad
    guard let buffer = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
      bytesPerRow: 4 * width, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
      let data = buffer.data else { return nil }
    plane = buffer
    dust.frame = rect.insetBy(dx: -CGFloat(pad) / scale, dy: -CGFloat(pad) / scale)
    dust.magnificationFilter = .nearest
    buffer.draw(source, in: CGRect(x: pad, y: pad, width: w, height: h))
    let pixels = data.assumingMemoryBound(to: UInt32.self)
    grains.reserveCapacity(w * h)
    var seed: UInt32 = 41
    func random() -> Float {
      seed = seed &* 1664525 &+ 1013904223
      return Float(seed >> 8) / 16777216
    }
    let s = Float(scale)
    for y in 0..<h {
      for x in 0..<w {
        let color = pixels[(y + pad) * width + x + pad]
        if color == 0 { continue }
        grains.append(Grain(color: color, x: Float(x + pad), y: Float(y + pad),
          release: Float(x) / Float(w) * 0.46 + random() * 0.13, life: 0.37 + random() * 0.29,
          vx: (random() * 95 - 30) * s, vy: (random() * 110 - 78) * s))
      }
    }
    if grains.isEmpty { return nil }
  }

  func render(_ elapsed: Float) {
    let edge = CGFloat(min(1, elapsed / 0.46))
    original.contentsRect = CGRect(x: edge, y: 0, width: 1 - edge, height: 1)
    original.frame = CGRect(x: rect.minX + edge * rect.width, y: rect.minY, width: (1 - edge) * rect.width, height: rect.height)
    guard let data = plane.data else { return }
    let width = plane.width
    memset(data, 0, plane.bytesPerRow * plane.height)
    let pixels = data.assumingMemoryBound(to: UInt32.self)
    let limit = Float(pad) + Float(columns) * Float(edge)
    for grain in grains where grain.x < limit {
      let t = max(0, (elapsed - grain.release) / grain.life)
      if t >= 1 { continue }
      let x = Int(grain.x + t * grain.vx + 0.5)
      let y = Int(grain.y + t * grain.vy + 0.5)
      guard x >= 0, y >= 0, x < width, y < plane.height else { continue }
      // Fade premultiplied RGBA in two pairs of independent byte lanes.
      let f = UInt32(256 * (1 - t * t))
      let mask: UInt32 = 0x00ff00ff
      let rb = (((grain.color & mask) * f) >> 8) & mask
      let ga = (((grain.color >> 8) & mask) * f) & 0xff00ff00
      pixels[y * width + x] = rb | ga
    }
    dust.contents = plane.makeImage()
  }
}
