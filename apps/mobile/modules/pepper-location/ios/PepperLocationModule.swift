import CoreLocation
import ExpoModulesCore
import UIKit

public final class PepperLocationModule: Module {
  public func definition() -> ModuleDefinition {
    let controller = Locations { [weak self] name, event in self?.sendEvent(name, event) }
    Name("PepperLocation")
    Events("onFix", "onStop")
    View(LocationMapView.self) {
      Events("onProjection", "onPick", "onMoving", "onUnavailable")
      Prop("scene") { (view: LocationMapView, scene: MapScene) in
        view.scene = scene
      }
    }
    Constant("hasMapPreview") { true }
    View(LocationPreview.self) {
      Prop("scene") { (view: LocationPreview, scene: MapScene) in view.scene = scene }
    }
    AsyncFunction("requestLocation") { (promise: Promise) in
      controller.request(promise)
    }.runOnQueue(.main)
    AsyncFunction("cancelLocationRequest") {
      controller.cancelRequest()
    }.runOnQueue(.main)
    AsyncFunction("startLocation") { (id: String, expiresAt: Double, promise: Promise) in
      controller.start(id, expiresAt, promise)
    }.runOnQueue(.main)
    AsyncFunction("stopLocation") { (id: String) in
      controller.stop(id)
    }.runOnQueue(.main)
    OnAppEntersForeground { DispatchQueue.main.async { controller.checkExpiry() } }
    OnAppEntersBackground { DispatchQueue.main.async { controller.cancelRequest() } }
    OnAppContextDestroys { DispatchQueue.main.async { controller.destroy() } }
    OnDestroy { DispatchQueue.main.async { controller.destroy() } }
  }
}

// Keep the foreground picker independent of an existing live share. All
// managers, deadlines and delegate callbacks run on the main run loop.
private final class Locations: NSObject, CLLocationManagerDelegate {
  private let emit: (String, [String: Any]) -> Void
  private var picker: CLLocationManager?
  private var pending: Promise?
  private var timeout: DispatchWorkItem?
  private var live: CLLocationManager?
  private var session: String?
  private var expiresAt = 0.0
  private var deadline = ContinuousClock.now
  private var expiry: Task<Void, Never>?
  private var destroyed = false

  init(emit: @escaping (String, [String: Any]) -> Void) {
    self.emit = emit
  }

  func request(_ promise: Promise) {
    guard !destroyed, UIApplication.shared.applicationState == .active else {
      promise.reject("ERR_LOCATION_UNAVAILABLE", "Open Pepper to share your location.")
      return
    }
    cancelRequest()
    pending = promise
    let manager = CLLocationManager()
    picker = manager
    manager.desiredAccuracy = kCLLocationAccuracyBest
    manager.delegate = self
    let task = DispatchWorkItem { [weak self, weak manager] in
      guard let self, let manager, self.picker === manager else { return }
      self.finish()?.reject("ERR_LOCATION_TIMEOUT", "Couldn’t find your location. Try again.")
    }
    timeout = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: task)
    if manager.authorizationStatus == .notDetermined {
      manager.requestWhenInUseAuthorization()
    } else {
      locationManagerDidChangeAuthorization(manager)
    }
  }

  private func finish() -> Promise? {
    timeout?.cancel()
    timeout = nil
    picker?.delegate = nil
    picker?.stopUpdatingLocation()
    picker = nil
    defer { pending = nil }
    return pending
  }

  func cancelRequest() {
    finish()?.reject("ERR_LOCATION_UNAVAILABLE", "Location request canceled.")
  }

  func start(_ id: String, _ end: Double, _ promise: Promise) {
    checkExpiry()
    guard session == nil else {
      promise.reject("ERR_LOCATION_ACTIVE", "Stop your current live location first.")
      return
    }
    let duration = end / 1000 - Date().timeIntervalSince1970
    guard !id.isEmpty, duration > 0, duration <= 8 * 3600 else {
      promise.reject("ERR_LOCATION_EXPIRED", "Choose a valid sharing duration.")
      return
    }
    guard !destroyed, UIApplication.shared.applicationState == .active,
          let modes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String],
          modes.contains("location") else {
      promise.reject("ERR_LOCATION_UNAVAILABLE", "Open Pepper to start sharing.")
      return
    }
    let manager = CLLocationManager()
    guard manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways else {
      promise.reject("ERR_LOCATION_PERMISSION", "Allow location access in Settings to share.")
      return
    }
    session = id
    live = manager
    expiresAt = end
    deadline = .now.advanced(by: .seconds(duration))
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    manager.distanceFilter = 25
    manager.allowsBackgroundLocationUpdates = true
    manager.showsBackgroundLocationIndicator = true
    manager.pausesLocationUpdatesAutomatically = false
    manager.startUpdatingLocation()
    // ContinuousClock includes system sleep. Recheck wall time on every fix
    // as well, before anything can cross the native boundary.
    expiry = Task { @MainActor [weak self, deadline] in
      do { try await ContinuousClock().sleep(until: deadline) } catch { return }
      guard !Task.isCancelled else { return }
      self?.stop(id)
    }
    promise.resolve()
  }

  func checkExpiry() {
    if let id = session, ContinuousClock.now >= deadline || Date().timeIntervalSince1970 * 1000 >= expiresAt {
      stop(id)
    }
  }

  func stop(_ id: String) {
    guard id == session else { return }
    session = nil
    expiry?.cancel()
    expiry = nil
    live?.delegate = nil
    live?.stopUpdatingLocation()
    live?.allowsBackgroundLocationUpdates = false
    live = nil
    if !destroyed { emit("onStop", ["sessionId": id]) }
  }

  func destroy() {
    destroyed = true
    cancelRequest()
    if let session { stop(session) }
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    switch manager.authorizationStatus {
    case .authorizedAlways, .authorizedWhenInUse:
      if manager === picker { manager.startUpdatingLocation() }
    case .notDetermined:
      break
    default:
      if manager === picker {
        finish()?.reject("ERR_LOCATION_PERMISSION", "Allow location access in Settings to share.")
      } else if manager === live, let session {
        stop(session)
      }
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    checkExpiry()
    guard let point = locations.last, CLLocationCoordinate2DIsValid(point.coordinate),
          (0...1_000_000).contains(point.horizontalAccuracy),
          (-15...1).contains(point.timestamp.timeIntervalSinceNow) else { return }
    let fix = [
      "latitude": point.coordinate.latitude,
      "longitude": point.coordinate.longitude,
      "accuracy": point.horizontalAccuracy,
      "timestamp": floor(point.timestamp.timeIntervalSince1970 * 1000)
    ]
    if manager === picker {
      finish()?.resolve(fix)
    } else if manager === live, let session {
      emit("onFix", ["sessionId": session, "fix": fix])
    }
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    if (error as? CLError)?.code == .locationUnknown { return }
    if manager === picker {
      finish()?.reject("ERR_LOCATION_UNAVAILABLE", "Couldn’t find your location. Check Location Services.")
    } else if manager === live, let session {
      stop(session)
    }
  }
}
