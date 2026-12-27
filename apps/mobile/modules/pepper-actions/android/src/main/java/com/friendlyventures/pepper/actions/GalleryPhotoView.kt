package com.friendlyventures.pepper.actions

import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.Base64
import android.view.Window
import android.widget.ImageView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.WeakHashMap

/** Keep the gain map attached to the original JPEG pixels, including during pinch zoom. */
class GalleryPhotoView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onPhotoLoad by EventDispatcher()
  private val onPhotoError by EventDispatcher()
  private val image = ImageView(context)
  private var source: String? = null
  private var job: Job? = null
  private var active = false
  private var hdr = false
  private var hdrWindow: Window? = null

  init {
    image.scaleType = ImageView.ScaleType.FIT_CENTER
    addView(image, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  fun setSource(value: String?) {
    if (source == value) return
    source = value
    clear()
    if (isAttachedToWindow) load()
  }

  fun setActive(value: Boolean) {
    active = value
    updateRange()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    load()
  }

  override fun onDetachedFromWindow() {
    clear()
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    updateRange()
  }

  private fun clear() {
    job?.cancel()
    image.setImageDrawable(null)
    hdr = false
    updateRange()
  }

  private fun load() {
    val uri = source ?: return
    job = appContext.mainQueue.launch {
      val bitmap = withContext(Dispatchers.Default) { decode(uri) }
      if (bitmap == null) {
        onPhotoError(emptyMap<String, Any>())
        return@launch
      }
      image.setImageBitmap(bitmap)
      hdr = Build.VERSION.SDK_INT >= 34 && bitmap.hasGainmap()
      updateRange()
      onPhotoLoad(emptyMap<String, Any>())
    }
  }

  private fun updateRange() {
    if (Build.VERSION.SDK_INT < 34) return
    val target = if (active && hdr && hasWindowFocus() && display?.isHdr == true)
      appContext.currentActivity?.window else null
    if (target === hdrWindow) return
    // During a swipe the incoming page can activate before the outgoing page
    // deactivates. Only the final release may restore the previous mode.
    hdrWindow?.let { window ->
      modes[window]?.let { mode ->
        if (--mode.users == 0) {
          modes.remove(window)
          if (window.colorMode == ActivityInfo.COLOR_MODE_HDR) window.colorMode = mode.previous
        }
      }
    }
    hdrWindow = target
    if (target != null) {
      modes.getOrPut(target) { Mode(target.colorMode) }.users++
      target.colorMode = ActivityInfo.COLOR_MODE_HDR
    }
  }

  private class Mode(val previous: Int, var users: Int = 0)
  private companion object {
    val modes = WeakHashMap<Window, Mode>()
    const val PREFIX = "data:image/jpeg;base64,"
    const val LIMIT = 8 * 1024 * 1024

    fun decode(uri: String): Bitmap? {
      if (!uri.startsWith(PREFIX) || uri.length > PREFIX.length + ((LIMIT + 2) / 3) * 4) return null
      return try {
        val bytes = Base64.decode(uri.substring(PREFIX.length), Base64.NO_WRAP)
        if (bytes.size > LIMIT) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outMimeType != "image/jpeg" || bounds.outWidth !in 1..2560 || bounds.outHeight !in 1..2560) return null
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
      } catch (_: RuntimeException) {
        null
      }
    }
  }
}
