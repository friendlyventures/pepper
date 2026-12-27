package com.friendlyventures.pepper.location

import android.annotation.SuppressLint
import android.content.Context
import com.google.android.gms.maps.GoogleMapOptions
import com.google.android.gms.maps.MapView
import com.google.android.gms.maps.model.CameraPosition
import com.google.android.gms.maps.model.MapColorScheme
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

// Lite mode uses the Maps SDK's own bitmap and cache. No GL renderer,
// location layer or gesture handlers competing with transcript scrolling.
@SuppressLint("ViewConstructor")
class LocationPreview(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private var scene: MapScene? = null
  private var view: MapView? = null

  fun update(next: MapScene) {
    if (next.pin == scene?.pin) return
    scene = next
    release()
    if (isAttachedToWindow) load()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    load()
  }

  override fun onDetachedFromWindow() {
    release()
    super.onDetachedFromWindow()
  }

  private fun release() {
    val previous = view ?: return
    view = null
    previous.onDestroy()
    removeView(previous)
  }

  private fun load() {
    val target = scene ?: return
    if (view != null || !nativeMapAvailable(context)) return
    try {
      // Maps SDK 20.1 requires an explicit light scheme for Lite Mode on
      // older Play services. Never request a full map for a dark theme.
      val options = GoogleMapOptions().liteMode(true).mapColorScheme(MapColorScheme.LIGHT)
        .camera(CameraPosition.fromLatLngZoom(target.pin, 15f))
        .mapToolbarEnabled(false)
      val child = MapView(context, options)
      child.onCreate(null)
      view = child
      child.isClickable = false
      child.alpha = 0f
      addView(child, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
      child.getMapAsync { map ->
        if (view !== child) return@getMapAsync
        map.setOnMapLoadedCallback { if (view === child) child.alpha = 1f }
      }
    } catch (_: RuntimeException) {
      // Leave the coordinates visible if Play services can't start.
      release()
    }
  }
}
