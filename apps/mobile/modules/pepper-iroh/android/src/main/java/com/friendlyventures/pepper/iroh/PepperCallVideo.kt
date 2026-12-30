package com.friendlyventures.pepper.iroh

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min

// TextureView keeps the call controls above the picture and obeys clipping.
// Never reuse its last buffer across a source, camera, generation or call.
@SuppressLint("ViewConstructor")
class PepperCallVideo(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  internal var callId = ""
  internal var local = false
  internal var floating = false
  internal var cameraOnly = false
  internal fun showing(id: String) = !local && !floating && !cameraOnly && callId == id &&
    picture?.view?.let { it.isShown && it.alpha > 0f && it.getGlobalVisibleRect(android.graphics.Rect()) } == true
  internal var contentFit = "cover"
  private var displays: CallVideoDisplays? = null
  private var picture: Picture? = null
  private val render: (VideoTrack?) -> Unit = { track ->
    if (picture?.track !== track) {
      picture?.release()
      picture = track?.let { Picture(it) }
      picture?.let { addView(it.view, LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
    }
  }

  internal fun bind(hub: CallVideoDisplays) {
    displays = hub
    if (isAttachedToWindow) hub.bind(callId, local, render, floating, cameraOnly)
    picture?.fit()
  }

  internal fun dispose() {
    displays?.bind("", local, render)
    displays = null
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    displays?.bind(callId, local, render, floating, cameraOnly)
  }

  override fun onDetachedFromWindow() {
    displays?.bind("", local, render)
    super.onDetachedFromWindow()
  }

  private inner class Picture(val track: VideoTrack) : TextureView.SurfaceTextureListener {
    val view = TextureView(context).also {
      it.isOpaque = false
      it.surfaceTextureListener = this
    }
    private var sink: VideoSink? = null
    private var mediaWidth = 0
    private var mediaHeight = 0
    private var mirrored = false

    fun release() {
      detach()
      view.surfaceTextureListener = null
      removeView(view)
    }

    private fun detach() {
      if (track.sink === sink) track.sink = null
      sink?.surface?.release()
      sink = null
      view.alpha = 1f
    }

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
      if (picture !== this) return
      // Let TextureView create its surface before hiding the first buffer.
      // An initially transparent view can miss its first hardware draw.
      view.alpha = 0f
      val surface = Surface(texture)
      var lastWidth = 0
      var lastHeight = 0
      var lastMirror = false
      val next = VideoSink(surface) { w, h, mirror ->
        // Called on a codec thread. Only geometry changes need UI work.
        if (w != lastWidth || h != lastHeight || mirror != lastMirror) {
          lastWidth = w
          lastHeight = h
          lastMirror = mirror
          view.post {
            if (picture === this && sink?.surface === surface && track.sink === sink) {
              mediaWidth = w
              mediaHeight = h
              mirrored = mirror
              fit()
              view.alpha = 1f
            }
          }
        }
      }
      sink = next
      track.sink = next
    }

    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
      detach()
      return true
    }

    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = fit()
    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {
      val output = sink ?: return
      if (picture === this && view.isShown && view.alpha > 0f && view.windowVisibility == VISIBLE)
        track.displayed(output, view.display?.refreshRate ?: 0f)
    }

    fun fit() {
      val w = view.width.toFloat()
      val h = view.height.toFloat()
      if (w <= 0 || h <= 0 || mediaWidth <= 0 || mediaHeight <= 0) return
      val span = if (contentFit == "contain") min(w / mediaWidth, h / mediaHeight)
                 else max(w / mediaWidth, h / mediaHeight)
      val sx = span * mediaWidth / w
      val sy = span * mediaHeight / h
      view.setTransform(Matrix().apply {
        setScale(if (mirrored) -sx else sx, sy, w / 2, h / 2)
      })
    }
  }
}
