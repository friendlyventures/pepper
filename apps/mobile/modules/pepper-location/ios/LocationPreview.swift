import ExpoModulesCore
import MapKit

// A transcript row only needs an image. Keep the most recent snapshots in
// memory as rows recycle, with no files or URLs containing the coordinates.
final class LocationPreview: ExpoView {
  private static let snapshots: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.countLimit = 24
    cache.totalCostLimit = 12 * 1024 * 1024
    return cache
  }()

  var scene: MapScene? { didSet { setNeedsLayout() } }
  private var request: MKMapSnapshotter?
  private var key: NSString?
  private let image = UIImageView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    addSubview(image)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { clear() } else { setNeedsLayout() }
  }

  private func clear() {
    request?.cancel()
    request = nil
    key = nil
    image.image = nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, let scene, CLLocationCoordinate2DIsValid(scene.pin), !bounds.isEmpty else {
      clear()
      return
    }
    image.frame = bounds
    let scale = traitCollection.displayScale
    let id = "\(scene.latitude):\(scene.longitude):\(scene.dark):\(bounds.size):\(scale)" as NSString
    guard key != id else { return }
    clear()
    key = id
    if let cached = Self.snapshots.object(forKey: id) {
      image.image = cached
      return
    }

    let options = MKMapSnapshotter.Options()
    options.size = bounds.size
    options.traitCollection = UITraitCollection(traitsFrom: [
      UITraitCollection(displayScale: scale),
      UITraitCollection(userInterfaceStyle: scene.dark ? .dark : .light)
    ])
    // Keep the small tile legible under the pin. Leave businesses and other
    // points of interest available on the interactive map.
    if #available(iOS 17, *) {
      let style = MKStandardMapConfiguration()
      style.pointOfInterestFilter = .excludingAll
      options.preferredConfiguration = style
    } else {
      options.pointOfInterestFilter = .excludingAll
    }
    // Same Mercator zoom 16 as the Android thumbnail. Center the coordinate
    // precisely under the marker's dot, regardless of card aspect ratio.
    let center = MKMapPoint(scene.pin)
    let unit = MKMapRect.world.width / Double(256 << 16)
    let w = bounds.width * unit, h = bounds.height * unit
    options.mapRect = MKMapRect(x: center.x - w / 2, y: center.y - h / 2, width: w, height: h)
    let snapshotter = MKMapSnapshotter(options: options)
    request = snapshotter
    snapshotter.start { [weak self, weak snapshotter] snapshot, _ in
      guard let self, let snapshotter, self.request === snapshotter else { return }
      self.request = nil
      guard let result = snapshot?.image, let pixels = result.cgImage else { return }
      Self.snapshots.setObject(result, forKey: id, cost: pixels.bytesPerRow * pixels.height)
      self.image.image = result
    }
  }
}
