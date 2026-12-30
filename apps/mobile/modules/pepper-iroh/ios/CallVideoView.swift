import AVFoundation
#if os(iOS)
import ExpoModulesCore
import UIKit
typealias CallVideoBase = ExpoView
#else
import AppKit
typealias CallVideoBase = NSView
#endif

/// The view never owns a camera or starts a track. A recycled view must lose
/// its last pixel before it can be bound to another call or participant.
@objc(PepperCallVideo)
final class PepperCallVideo: CallVideoBase {
  private static let attached = NSHashTable<PepperCallVideo>.weakObjects()
  private var display: AVSampleBufferDisplayLayer?
  @objc var callId = "" { didSet { if callId != oldValue { clear() } } }
  @objc var local = false { didSet { if local != oldValue { clear() } } }
  @objc var contentFit = "cover" { didSet { display?.videoGravity = gravity } }
  private var gravity: AVLayerVideoGravity { contentFit == "contain" ? .resizeAspect : .resizeAspectFill }

  #if os(iOS)
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    clipsToBounds = true
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    resize()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateAttachment()
  }
  #else
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.masksToBounds = true
  }

  required init?(coder: NSCoder) { nil }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func layout() {
    super.layout()
    resize()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    updateAttachment()
  }
  #endif

  private func updateAttachment() {
    if window == nil {
      Self.attached.remove(self)
      clear()
    } else {
      Self.attached.add(self)
    }
  }

  private func resize() {
    guard let display else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    display.bounds = CGRect(origin: .zero, size: bounds.size)
    display.position = CGPoint(x: bounds.midX, y: bounds.midY)
    CATransaction.commit()
  }

  @discardableResult
  static func show(_ pixels: CVPixelBuffer?, id: String, local: Bool, mirror: Bool = false) -> Bool {
    var presented = false
    for view in attached.allObjects where view.callId == id && view.local == local {
      if let pixels {
        // A busy renderer can leave an older frame visible indefinitely.
        // Retry static shares until this view accepts a current picture.
        view.hasCurrentFrame = !view.bounds.isEmpty && view.drawFrame(pixels, mirror: mirror)
        if view.hasCurrentFrame { presented = true }
      } else { view.clear() }
    }
    return presented
  }

  static func needsPresentation(_ id: String) -> Bool {
    attached.allObjects.contains { $0.callId == id && !$0.local && !$0.hasCurrentFrame && !$0.bounds.isEmpty }
  }

  private var hasCurrentFrame = false

  private func clear() {
    hasCurrentFrame = false
    display?.removeFromSuperlayer()
    display = nil
  }

  private func drawFrame(_ pixels: CVPixelBuffer, mirror: Bool) -> Bool {
    let surface = display ?? AVSampleBufferDisplayLayer()
    if display == nil {
      display = surface
      surface.videoGravity = gravity
      #if os(iOS)
      layer.addSublayer(surface)
      #else
      layer?.addSublayer(surface)
      #endif
      resize()
    }
    let renderer: AVQueuedSampleBufferRendering
    if #available(iOS 17, macOS 14, *) {
      if surface.sampleBufferRenderer.status == .failed { clear(); return false }
      renderer = surface.sampleBufferRenderer
    } else {
      if surface.status == .failed { clear(); return false }
      renderer = surface
    }
    guard renderer.isReadyForMoreMediaData,
          let format = try? CMVideoFormatDescription(imageBuffer: pixels),
          let sample = try? CMSampleBuffer(imageBuffer: pixels, formatDescription: format,
            sampleTiming: .init(duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid))
    else { return false }
    sample.sampleAttachments[0][.displayImmediately] = true
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    surface.setAffineTransform(CGAffineTransform(scaleX: mirror ? -1 : 1, y: 1))
    CATransaction.commit()
    renderer.enqueue(sample)
    return true
  }
}
