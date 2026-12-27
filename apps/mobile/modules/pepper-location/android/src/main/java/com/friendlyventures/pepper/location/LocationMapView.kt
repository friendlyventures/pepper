package com.friendlyventures.pepper.location

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import androidx.core.graphics.createBitmap
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.findViewTreeLifecycleOwner
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.GoogleMapOptions
import com.google.android.gms.maps.MapView
import com.google.android.gms.maps.model.BitmapDescriptorFactory
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.LatLngBounds
import com.google.android.gms.maps.model.MapColorScheme
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

@Suppress("DEPRECATION")
internal fun nativeMapAvailable(context: Context): Boolean {
  val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
  return !info.metaData?.getString("com.google.android.geo.API_KEY").isNullOrBlank() &&
    GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
}

class MapScene : Record {
  @Field val latitude = 0.0
  @Field val longitude = 0.0
  @Field val picking = false
  @Field val dark = false
  @Field val layer = "standard"
  @Field val focus = "pin"
  @Field val revision = 0
  @Field val userLatitude: Double? = null
  @Field val userLongitude: Double? = null
  @Field val topInset = 0.0
  @Field val bottomInset = 0.0

  val pin get() = LatLng(latitude, longitude)
  val user get() = if (userLatitude != null && userLongitude != null) LatLng(userLatitude, userLongitude) else null
  val zoom get() = if (picking) 15f else 16f
  val scheme get() = if (dark) MapColorScheme.DARK else MapColorScheme.LIGHT
  val type get() = when (layer) {
    "hybrid" -> GoogleMap.MAP_TYPE_HYBRID
    "satellite" -> GoogleMap.MAP_TYPE_SATELLITE
    else -> GoogleMap.MAP_TYPE_NORMAL
  }
}

@SuppressLint("ViewConstructor") // Expo supplies AppContext and never inflates this view from XML.
class LocationMapView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), DefaultLifecycleObserver {
  override val shouldUseAndroidLayout = true
  private val onProjection by EventDispatcher()
  private val onPick by EventDispatcher()
  private val onMoving by EventDispatcher()
  private val onUnavailable by EventDispatcher()
  private val density = resources.displayMetrics.density
  private var scene: MapScene? = null
  private var applied: MapScene? = null
  private var lifecycle: Lifecycle? = null
  private var view: MapView? = null
  private var map: GoogleMap? = null
  private var dot: Marker? = null
  private var pickerCenter: Point? = null
  private var lastProjection: Point? = null
  private var panned = false
  private var moving = false
  private val reportUnavailable = Runnable {
    if (map == null && isAttachedToWindow) onUnavailable(emptyMap<String, Any>())
  }

  fun update(next: MapScene) {
    scene = next
    if (lifecycle == null) attach() else render()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attach()
  }

  private fun attach() {
    if (!isAttachedToWindow || scene == null || lifecycle != null) return
    val owner = findViewTreeLifecycleOwner() ?: appContext.currentActivity as? LifecycleOwner
    if (owner == null || !nativeMapAvailable(context)) {
      post(reportUnavailable)
      return
    }
    removeCallbacks(reportUnavailable)
    lifecycle = owner.lifecycle
    lifecycle?.addObserver(this)
  }

  override fun onCreate(owner: LifecycleOwner) {
    val initial = scene ?: return
    try {
      val options = GoogleMapOptions()
        .camera(CameraPosition.fromLatLngZoom(initial.pin, initial.zoom))
        .mapType(initial.type).mapColorScheme(initial.scheme)
        .zoomControlsEnabled(false).compassEnabled(false).mapToolbarEnabled(false)
        .tiltGesturesEnabled(false).rotateGesturesEnabled(false)
      val child = MapView(context, options)
      child.onCreate(null)
      view = child
      addView(child, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
      child.getMapAsync { ready ->
        if (view !== child) return@getMapAsync
        map = ready
        // A slow network or continuous gestures can prevent this callback
        // indefinitely. Only use it to refresh the initial pin projection.
        ready.setOnMapLoadedCallback {
          if (map === ready) {
            lastProjection = null
            project()
          }
        }
        ready.setOnMarkerClickListener { true }
        ready.setOnCameraMoveStartedListener { reason ->
          if (map === ready && reason == GoogleMap.OnCameraMoveStartedListener.REASON_GESTURE) {
            panned = true
            if (scene?.picking == true) setMoving(true)
          }
        }
        ready.setOnCameraMoveListener { project() }
        ready.setOnCameraIdleListener {
          if (map !== ready) return@setOnCameraIdleListener
          project()
          if (moving && scene?.picking == true) {
            // The camera target accounts for map padding, just like the fixed picker pin.
            val center = ready.cameraPosition.target
            onPick(mapOf("latitude" to center.latitude, "longitude" to center.longitude))
          }
          setMoving(false)
        }
        render()
      }
    } catch (_: RuntimeException) {
      post(reportUnavailable)
    }
  }

  override fun onStart(owner: LifecycleOwner) { view?.onStart() }
  override fun onResume(owner: LifecycleOwner) { view?.onResume() }
  override fun onPause(owner: LifecycleOwner) { view?.onPause() }
  override fun onStop(owner: LifecycleOwner) { view?.onStop() }
  override fun onDestroy(owner: LifecycleOwner) = release()

  override fun onDetachedFromWindow() {
    val state = lifecycle?.currentState
    if (state == Lifecycle.State.RESUMED) view?.onPause()
    if (state?.isAtLeast(Lifecycle.State.STARTED) == true) view?.onStop()
    release()
    super.onDetachedFromWindow()
  }

  private fun release() {
    lifecycle?.removeObserver(this)
    lifecycle = null
    removeCallbacks(reportUnavailable)
    map = null
    dot = null
    view?.let { child ->
      child.onDestroy()
      removeView(child)
    }
    view = null
    pickerCenter = null
    lastProjection = null
    applied = null
    panned = false
    setMoving(false)
  }

  private fun setMoving(value: Boolean) {
    if (moving == value) return
    moving = value
    onMoving(mapOf("moving" to value))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    if (changed || applied == null) render(resized = true)
  }

  private fun render(resized: Boolean = false) {
    val ready = map ?: return
    val next = scene ?: return
    val previous = applied
    if (width == 0 || height == 0 || view?.isLaidOut != true) return
    val top = (next.topInset * density).roundToInt().coerceAtLeast(0)
    val bottom = (next.bottomInset * density).roundToInt().coerceAtLeast(0)
    if (top + bottom >= height) return
    val paddingChanged = resized || next.topInset != previous?.topInset || next.bottomInset != previous.bottomInset
    if (paddingChanged) ready.setPadding(0, top, 0, bottom)
    if (previous != null && previous.type != next.type) ready.mapType = next.type
    if (previous != null && previous.dark != next.dark) ready.mapColorScheme = next.scheme
    val user = next.user
    if (user != previous?.user) updateDot(ready, user)
    val refocus = previous?.revision != next.revision || previous.picking != next.picking
    if (refocus) {
      panned = false
      setMoving(false)
    }
    applied = next
    pickerCenter = if (next.picking) Point(width / 2, (height + top - bottom) / 2) else null
    val track = !next.picking && !panned && (paddingChanged ||
      (next.focus != "user" && next.pin != previous?.pin) ||
      (next.focus != "pin" && user != previous?.user))
    if (refocus || track || (next.picking && paddingChanged && !moving)) {
      val target = if (next.focus == "user" && user != null) user else next.pin
      val camera = if (next.focus == "all" && user != null && user != next.pin) {
        val bounds = LatLngBounds.builder().include(next.pin).include(user).build()
        val margin = minOf((60 * density).roundToInt(), minOf(width, height - top - bottom) / 4)
        CameraUpdateFactory.newLatLngBounds(bounds, margin)
      } else if (refocus) {
        CameraUpdateFactory.newLatLngZoom(target, next.zoom)
      } else {
        CameraUpdateFactory.newLatLng(target)
      }
      if (paddingChanged) ready.moveCamera(camera) else ready.animateCamera(camera)
    }
    project()
  }

  private fun project() {
    val ready = map ?: return
    val rendered = applied ?: return
    // The picker pin stays fixed in the padded viewport while the map moves.
    val point = pickerCenter ?: ready.projection.toScreenLocation(rendered.pin)
    if (point == lastProjection) return
    lastProjection = point
    onProjection(mapOf("x" to point.x / density, "y" to point.y / density))
  }

  // Render only the fix supplied by the caller. Never start a second location
  // subscription or invoke the SDK's permission-gated My Location layer.
  private fun updateDot(ready: GoogleMap, user: LatLng?) {
    if (user == null) {
      dot?.remove()
      dot = null
      return
    }
    dot?.let { it.position = user; return }
    val size = (18 * density).roundToInt()
    val icon = createBitmap(size, size)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    val center = size / 2f
    Canvas(icon).apply {
      paint.color = Color.WHITE
      drawCircle(center, center, center, paint)
      paint.color = Color.rgb(32, 135, 255)
      drawCircle(center, center, center - 2 * density, paint)
    }
    dot = ready.addMarker(MarkerOptions().position(user).anchor(.5f, .5f)
      .icon(BitmapDescriptorFactory.fromBitmap(icon)))
  }
}
