import ExpoModulesCore
import MapKit

struct MapScene: Record {
  @Field var latitude: Double
  @Field var longitude: Double
  @Field var picking = false
  @Field var dark = false
  @Field var layer = "standard"
  @Field var focus = "pin"
  @Field var revision = 0
  @Field var userLatitude: Double?
  @Field var userLongitude: Double?
  @Field var topInset = 0.0
  @Field var bottomInset = 0.0

  var pin: CLLocationCoordinate2D { .init(latitude: latitude, longitude: longitude) }

  var user: CLLocationCoordinate2D? {
    guard let userLatitude, let userLongitude else { return nil }
    let point = CLLocationCoordinate2D(latitude: userLatitude, longitude: userLongitude)
    return CLLocationCoordinate2DIsValid(point) ? point : nil
  }
}

final class LocationMapView: ExpoView, MKMapViewDelegate {
  let onProjection = EventDispatcher()
  let onPick = EventDispatcher()
  let onMoving = EventDispatcher()
  // Keep the build 151 event contract. MapKit can fail or cancel individual
  // tile loads during a zoom, so leave recovery and the camera with MapKit.
  let onUnavailable = EventDispatcher()
  var scene: MapScene? { didSet { setNeedsLayout() } }

  private let map = MKMapView(frame: .zero)
  private var userDot: MKPointAnnotation?
  private var applied: MapScene?
  private var following = true
  private var moving = false
  private var lastProjection: CGPoint?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    map.delegate = self
    map.insetsLayoutMarginsFromSafeArea = false
    map.isPitchEnabled = false
    map.isRotateEnabled = false
    addSubview(map)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let scene, !bounds.isEmpty, CLLocationCoordinate2DIsValid(scene.pin) else { return }
    // MapKit centers within layoutMargins and positions its legal attribution
    // there too. Supplying these again as edgePadding would double the offset.
    let top = min(max(0, scene.topInset), bounds.height - 1)
    let bottom = min(max(0, scene.bottomInset), bounds.height - top - 1)
    let margins = UIEdgeInsets(top: top, left: 12, bottom: bottom, right: 12)
    guard bounds.width > 24 else { return }
    let previous = applied
    let reset = previous?.revision != scene.revision || previous?.picking != scene.picking
    let resized = map.frame != bounds || map.layoutMargins != margins
    let moved = previous?.latitude != scene.latitude || previous?.longitude != scene.longitude
    let userMoved = previous?.userLatitude != scene.userLatitude || previous?.userLongitude != scene.userLongitude
    applied = scene
    if resized {
      map.frame = bounds
      map.layoutMargins = margins
    }
    if previous?.dark != scene.dark {
      map.overrideUserInterfaceStyle = scene.dark ? .dark : .light
    }
    if previous?.layer != scene.layer {
      switch scene.layer {
      case "hybrid": map.preferredConfiguration = MKHybridMapConfiguration()
      case "satellite": map.preferredConfiguration = MKImageryMapConfiguration()
      default: map.preferredConfiguration = MKStandardMapConfiguration()
      }
    }
    if userMoved { updateDot(scene.user) }
    let tracking = !scene.picking && following &&
      ((moved && scene.focus != "user") || (userMoved && scene.focus != "pin"))
    if reset {
      following = true
      setMoving(false)
      focus(scene, animated: previous != nil)
    } else if scene.picking && resized && !moving {
      map.setCenter(scene.pin, animated: false)
    } else if tracking || (!scene.picking && following && resized) {
      focus(scene, animated: !resized)
    }
    project()
  }

  private func focus(_ scene: MapScene, animated: Bool) {
    let target = scene.focus == "user" ? scene.user ?? scene.pin : scene.pin
    if scene.focus == "all", let user = scene.user {
      let a = MKMapPoint(scene.pin)
      var b = MKMapPoint(user)
      // Frame the short way across the international date line.
      let world = MKMapRect.world.width
      b.x -= ((b.x - a.x) / world).rounded() * world
      // MapKit's Mercator scale falls to zero near the poles. Keep even two
      // coincident fixes in a nonempty rect without altering the shared fix.
      let radius = MKMapPointsPerMeterAtLatitude(min(85, abs(scene.latitude))) * 70
      let rect = MKMapRect(x: min(a.x, b.x), y: min(a.y, b.y),
                           width: abs(a.x - b.x), height: abs(a.y - b.y))
      let horizontal = min(60, (bounds.width - 24) / 4)
      let vertical = min(60, (bounds.height - map.layoutMargins.top - map.layoutMargins.bottom) / 4)
      let padding = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
      map.setVisibleMapRect(rect.insetBy(dx: -radius, dy: -radius), edgePadding: padding, animated: animated)
    } else {
      let delta = scene.picking ? 0.016 : 0.008
      let span = MKCoordinateSpan(latitudeDelta: delta, longitudeDelta: delta)
      map.setRegion(MKCoordinateRegion(center: target, span: span), animated: animated)
    }
  }

  // Never enable showsUserLocation. Only draw the fix explicitly supplied
  // by the app so opening a received pin never requests device location.
  private func updateDot(_ point: CLLocationCoordinate2D?) {
    if let point {
      let dot = userDot ?? MKPointAnnotation()
      dot.coordinate = point
      if userDot == nil { map.addAnnotation(dot) }
      userDot = dot
    } else if let dot = userDot {
      map.removeAnnotation(dot)
      userDot = nil
    }
  }

  func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
    let dot = MKAnnotationView(annotation: annotation, reuseIdentifier: nil)
    dot.frame.size = CGSize(width: 18, height: 18)
    dot.backgroundColor = .systemBlue
    dot.layer.cornerRadius = 9
    dot.layer.borderColor = UIColor.white.cgColor
    dot.layer.borderWidth = 2.5
    dot.layer.shadowOpacity = 0.24
    dot.layer.shadowRadius = 3
    dot.layer.shadowOffset = CGSize(width: 0, height: 1)
    dot.isEnabled = false
    dot.displayPriority = .required
    dot.accessibilityLabel = "My location"
    return dot
  }

  private var pickerAnchor: CGPoint {
    let viewport = map.bounds.inset(by: map.layoutMargins)
    return CGPoint(x: viewport.midX, y: viewport.midY)
  }

  private func project() {
    guard let applied else { return }
    let point = applied.picking ? pickerAnchor : map.convert(applied.pin, toPointTo: self)
    guard point.x.isFinite, point.y.isFinite, point != lastProjection else { return }
    lastProjection = point
    onProjection(["x": point.x, "y": point.y])
  }

  private func setMoving(_ value: Bool) {
    guard value != moving else { return }
    moving = value
    onMoving(["moving": value])
  }

  private func detectGesture() {
    guard following || (applied?.picking == true && !moving) else { return }
    for view in [map] + map.subviews {
      for gesture in view.gestureRecognizers ?? [] where gesture.state == .began ||
        gesture.state == .changed || gesture.state == .ended {
        guard gesture is UIPanGestureRecognizer || gesture is UIPinchGestureRecognizer ||
          gesture is UITapGestureRecognizer else { continue }
        following = false
        if applied?.picking == true { setMoving(true) }
        return
      }
    }
  }

  func mapView(_ mapView: MKMapView, regionWillChangeAnimated animated: Bool) {
    detectGesture()
  }

  func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) {
    detectGesture()
    project()
  }

  func mapViewDidFinishLoadingMap(_ mapView: MKMapView) {
    // Fabric may still be mounting the overlay during the first layout pass.
    lastProjection = nil
    project()
  }

  func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
    project()
    guard moving else { return }
    let point = map.convert(pickerAnchor, toCoordinateFrom: map)
    if CLLocationCoordinate2DIsValid(point) {
      onPick(["latitude": point.latitude, "longitude": point.longitude])
    }
    setMoving(false)
  }
}
