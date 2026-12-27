package com.friendlyventures.pepper.location

import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal fun Context.canLocate() =
  checkSelfPermission(ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
    checkSelfPermission(ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

private fun Location.fix(): Map<String, Double>? {
  val age = (SystemClock.elapsedRealtimeNanos() - elapsedRealtimeNanos) / 1_000_000
  if (age !in 0..15_000 || System.currentTimeMillis() - time !in -1000..15_000 ||
    latitude !in -90.0..90.0 || longitude !in -180.0..180.0 ||
    !hasAccuracy() || accuracy !in 0f..1_000_000f) return null
  return mapOf("latitude" to latitude, "longitude" to longitude,
    "accuracy" to accuracy.toDouble(), "timestamp" to time.toDouble())
}

// Prefer the platform fused provider, with GPS/network fallback on older
// devices and builds without Play services. Coarse-only grants are valid.
internal class LocationFeed(
  private val context: Context,
  private val onFix: (Map<String, Double>) -> Unit,
  private val onUnavailable: () -> Unit
) : LocationListener {
  private val manager = checkNotNull(context.getSystemService(LocationManager::class.java))
  private val providers = mutableSetOf<String>()

  @Suppress("DEPRECATION")
  fun start(live: Boolean, duration: Long): Boolean {
    if (!context.canLocate()) return false
    val choices = buildList {
      if (Build.VERSION.SDK_INT >= 31) add(LocationManager.FUSED_PROVIDER)
      add(LocationManager.NETWORK_PROVIDER)
      if (context.checkSelfPermission(ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
        add(LocationManager.GPS_PROVIDER)
      }
    }
    val interval = if (live) 15_000L else 1_000L
    val distance = if (live) 25f else 0f
    for (provider in choices) {
      try {
        if (!manager.isProviderEnabled(provider)) continue
        if (Build.VERSION.SDK_INT >= 31) {
          val request = LocationRequest.Builder(interval)
            .setQuality(if (live) LocationRequest.QUALITY_BALANCED_POWER_ACCURACY else LocationRequest.QUALITY_HIGH_ACCURACY)
            .setMinUpdateDistanceMeters(distance)
            .setDurationMillis(duration)
            .build()
          manager.requestLocationUpdates(provider, request, context.mainExecutor, this)
        } else {
          manager.requestLocationUpdates(provider, interval, distance, this, Looper.getMainLooper())
        }
        providers.add(provider)
        if (Build.VERSION.SDK_INT >= 31 && provider == LocationManager.FUSED_PROVIDER) break
      } catch (_: IllegalArgumentException) {
        // Some devices advertise a provider that cannot serve this request.
      } catch (_: SecurityException) {
        // Approximate permission may not provide access to this provider.
      }
    }
    return providers.isNotEmpty()
  }

  fun close() {
    providers.clear()
    try { manager.removeUpdates(this) } catch (_: SecurityException) { /* Permission revoked. */ }
  }

  override fun onLocationChanged(location: Location) {
    if (providers.isEmpty()) return
    if (!context.canLocate()) return onUnavailable()
    location.fix()?.let(onFix)
  }

  override fun onProviderDisabled(provider: String) {
    if (providers.remove(provider) && providers.isEmpty()) onUnavailable()
  }
  override fun onProviderEnabled(provider: String) {}
  @Deprecated("Required on Android 9 and earlier")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
}

class PepperLocationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val owner = Any()
  private var pending: Promise? = null
  private var picker: LocationFeed? = null
  private val foreground get() = (appContext.reactContext as? ReactContext)?.lifecycleState == LifecycleState.RESUMED
  private val timeout = Runnable {
    finish()?.reject("ERR_LOCATION_TIMEOUT", "Couldn’t find your location. Try again.", null)
  }

  private fun finish(): Promise? {
    main.removeCallbacks(timeout)
    picker?.close()
    picker = null
    val result = pending
    pending = null
    return result
  }

  private fun cancelRequest() {
    finish()?.reject("ERR_LOCATION_UNAVAILABLE", "Location request canceled.", null)
  }

  private fun request(promise: Promise) {
    val activity = appContext.currentActivity
    if (activity == null || activity.isFinishing || activity.isDestroyed || !foreground) {
      return promise.reject("ERR_LOCATION_UNAVAILABLE", "Open Pepper to share your location.", null)
    }
    cancelRequest()
    pending = promise
    main.postDelayed(timeout, 30_000)
    val context = activity.applicationContext
    if (context.canLocate()) return locate(context)
    val permissions = appContext.permissions ?: return cancelRequest()
    permissions.askForPermissions({
      main.post {
        if (pending === promise) locate(context)
      }
    }, ACCESS_COARSE_LOCATION, ACCESS_FINE_LOCATION)
  }

  private fun locate(context: Context) {
    if (!context.canLocate()) {
      finish()?.reject("ERR_LOCATION_PERMISSION", "Allow location access in Settings to share.", null)
      return
    }
    fun unavailable() {
      finish()?.reject("ERR_LOCATION_UNAVAILABLE", "Couldn’t find your location. Check Location Services.", null)
    }
    val feed = LocationFeed(context, { fix -> finish()?.resolve(fix) }, ::unavailable)
    picker = feed
    if (!feed.start(false, 30_000)) unavailable()
  }

  override fun definition() = ModuleDefinition {
    Name("PepperLocation")
    Events("onFix", "onStop")
    View(LocationMapView::class) {
      Events("onProjection", "onPick", "onMoving", "onUnavailable")
      Prop("scene") { view: LocationMapView, scene: MapScene -> view.update(scene) }
    }
    Constant("hasMapPreview") { true }
    View(LocationPreview::class) {
      Prop("scene") { view: LocationPreview, scene: MapScene -> view.update(scene) }
    }
    AsyncFunction("requestLocation") { promise: Promise -> request(promise) }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelLocationRequest") { cancelRequest() }.runOnQueue(Queues.MAIN)
    AsyncFunction("startLocation") { id: String, expiresAt: Double, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing || activity.isDestroyed || !foreground) {
        promise.reject("ERR_LOCATION_UNAVAILABLE", "Open Pepper to start sharing.", null)
      } else {
        LocationService.start(activity.applicationContext, owner, id, expiresAt.toLong(), promise) { name, payload ->
          sendEvent(name, payload)
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopLocation") { id: String ->
      LocationService.stop(owner, id)
    }.runOnQueue(Queues.MAIN)
    OnActivityEntersForeground { main.post { LocationService.checkExpiry() } }
    OnActivityEntersBackground {
      // A system permission prompt can pause the activity before it
      // answers us. Only tear down a picker already using a provider.
      main.post { if (picker != null) cancelRequest() }
    }
    OnDestroy {
      main.post {
        cancelRequest()
        LocationService.stop(owner, null)
      }
    }
  }
}
