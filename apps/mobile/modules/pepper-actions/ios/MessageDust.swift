import AVFoundation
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
    let source = convert(crop, to: bubble)
    guard !source.isEmpty, !source.isInfinite else { return 0 }
    cloud = DustCloud(bubble, source: source, rect: crop)
    return cloud == nil ? 0 : Double(frame.height)
  }

  func finish(_ success: Bool) {
    guard success, let cloud, let window, !UIAccessibility.isReduceMotionEnabled else { return clear() }
    addSubview(cloud.original)
    layer.addSublayer(cloud.dust)
    start = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
    // Ask only for the duration of the effect. Keep following the actual
    // display timestamps when iOS limits refresh rate or skips a tick.
    if window.screen.maximumFramesPerSecond >= 120 {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    }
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
    cloud?.original.removeFromSuperview()
    cloud?.dust.removeFromSuperlayer()
    cloud = nil
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { clear() }
  }
}

@MainActor
private final class DustCloud {
  let original = UIView()
  let dust = CALayer()
  private let rect: CGRect
  private let plane: CGContext
  private let pad, columns: Int
  private struct Grain {
    let color: UInt32
    let x, y, release, life, vx, vy: Float
  }
  private var grains = [Grain]()

  init?(_ bubble: UIView, source: CGRect, rect: CGRect) {
    self.rect = rect
    original.clipsToBounds = true
    original.isUserInteractionEnabled = false
    original.accessibilityElementsHidden = true
    // Pin the right edge. Moving the clipping bounds reveals the dust
    // without stretching or repositioning the snapshot underneath.
    original.layer.anchorPoint = CGPoint(x: 1, y: 0.5)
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
      bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue),
      let data = buffer.data else { return nil }
    plane = buffer
    dust.frame = rect.insetBy(dx: -CGFloat(pad) / scale, dy: -CGFloat(pad) / scale)
    dust.magnificationFilter = .nearest

    func containsVideo(_ layer: CALayer) -> Bool {
      layer is AVPlayerLayer || layer.sublayers?.contains(where: containsVideo) == true
    }

    let sample = CGRect(x: pad, y: pad, width: w, height: h)
    let sharp: UIView
    // Avoid a full 2x CPU readback for a large bubble. UIKit keeps the
    // sharp snapshot and we rasterize only the visible grain samples.
    // A player layer is missing from render(in:), so capture clips as before.
    if scale < 1, !containsVideo(bubble.layer),
       let snapshot = bubble.resizableSnapshotView(from: source, afterScreenUpdates: false, withCapInsets: .zero) {
      sharp = snapshot
      buffer.saveGState()
      buffer.translateBy(x: sample.minX, y: sample.maxY)
      buffer.scaleBy(x: sample.width / source.width, y: -sample.height / source.height)
      buffer.translateBy(x: -source.minX, y: -source.minY)
      buffer.clip(to: source)
      buffer.interpolationQuality = .low
      bubble.layer.render(in: buffer)
      buffer.restoreGState()
    } else {
      let format = UIGraphicsImageRendererFormat()
      format.scale = min(2, bubble.window?.screen.scale ?? 2)
      format.preferredRange = .standard
      let image = UIGraphicsImageRenderer(size: rect.size, format: format).image { _ in
        bubble.drawHierarchy(in: bubble.bounds.offsetBy(dx: -source.minX, dy: -source.minY), afterScreenUpdates: false)
      }
      guard let bitmap = image.cgImage else { return nil }
      sharp = UIImageView(image: image)
      buffer.draw(bitmap, in: sample)
    }
    sharp.frame = original.bounds
    original.addSubview(sharp)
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
    let edge = CGFloat(min(1, max(0, elapsed / 0.46)))
    if !original.isHidden {
      if edge == 1 {
        original.isHidden = true
      } else {
        original.bounds = CGRect(x: edge * rect.width, y: 0, width: (1 - edge) * rect.width, height: rect.height)
      }
    }
    guard let data = plane.data else { return }
    let width = plane.width, height = plane.height
    memset(data, 0, plane.bytesPerRow * height)
    let pixels = data.assumingMemoryBound(to: UInt32.self)
    let limit = Float(pad) + Float(columns) * Float(edge)
    for grain in grains where grain.x < limit {
      let t = max(0, (elapsed - grain.release) / grain.life)
      if t >= 1 { continue }
      let x = Int(grain.x + t * grain.vx + 0.5)
      let y = Int(grain.y + t * grain.vy + 0.5)
      guard x >= 0, y >= 0, x < width, y < height else { continue }
      // Fade premultiplied BGRA in two pairs of independent byte lanes.
      let f = UInt32(256 * (1 - t * t))
      let mask: UInt32 = 0x00ff00ff
      let rb = (((grain.color & mask) * f) >> 8) & mask
      let ga = (((grain.color >> 8) & mask) * f) & 0xff00ff00
      pixels[y * width + x] = rb | ga
    }
    dust.contents = plane.makeImage()
  }
}
