package com.friendlyventures.pepper.iroh

import android.app.KeyguardManager
import android.content.Context
import android.graphics.SurfaceTexture
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.os.Handler
import android.os.PowerManager
import android.view.Surface

// The OS owns the identity of the selected app/display. We never read pixels
// into the JS runtime, request playback audio, or reuse a projection grant.
internal class CallScreen(
  private val worker: Handler,
  private val context: Context,
  private val projection: MediaProjection,
  private val width: Int,
  private val height: Int,
  private val allowed: () -> Boolean,
  private val stopped: () -> Unit,
) : AutoCloseable {
  private val pacing = ScreenPacing()
  private val keyguard = checkNotNull(context.getSystemService(KeyguardManager::class.java))
  private val power = checkNotNull(context.getSystemService(PowerManager::class.java))
  private val density = context.resources.configuration.densityDpi
  private val encoders by lazy {
    MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.mapNotNull {
      if (!it.isEncoder || !it.isHardwareAccelerated || MediaFormat.MIMETYPE_VIDEO_AVC !in it.supportedTypes) null
      else it.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).videoCapabilities
    }
  }
  private var size: ScreenSize? = null
  private var display: VirtualDisplay? = null
  private var input: Surface? = null
  private var frames: SurfaceTexture? = null
  private var gl: CameraGl? = null
  private var pending: ((Boolean) -> Unit)? = null
  private var encoder: AndroidVideoEncoder? = null
  private var scheduled = false
  private var failures = 0
  private var handedOff = false
  @Volatile private var closed = false
  private lateinit var valid: () -> Boolean
  private lateinit var interrupted: () -> Unit

  private val callback = object : MediaProjection.Callback() {
    override fun onStop() = fail()
    override fun onCapturedContentResize(width: Int, height: Int) {
      if (!closed) try { resize(width, height) } catch (_: Exception) { fail() }
    }
  }

  private fun resize(w: Int, h: Int) {
    val next = checkNotNull(ScreenSize.choose(w, h) { x, y ->
      encoders.any { it.areSizeAndRateSupported(x, y, 30.0) }
    })
    if (size == next) return
    size = next
    pacing.resized()
    frames?.setDefaultBufferSize(next.width, next.height)
    display?.resize(next.width, next.height, density)
  }

  fun authorized() = !closed && allowed() && power.isInteractive && !keyguard.isKeyguardLocked
  private fun live() = authorized() && valid()
  private fun fail() { if (!closed) interrupted() }

  fun start(valid: () -> Boolean, send: (AndroidVideoEncoder.Frame) -> Boolean,
            interrupted: () -> Unit, started: (Boolean) -> Unit) {
    this.valid = valid
    this.interrupted = interrupted
    pending = started
    try {
      check(live())
      projection.registerCallback(callback, worker)
      val texture = SurfaceTexture(false)
      frames = texture
      resize(width, height)
      val target = checkNotNull(size)
      val surface = Surface(texture)
      input = surface
      val renderer = CameraGl(texture)
      gl = renderer
      encoder = AndroidVideoEncoder(output = { picture ->
        if (live() && send(picture)) handedOff = true
      }, failure = {}, detach = { renderer.detachEncoder() })
      texture.setOnFrameAvailableListener({
        if (!closed) {
          pacing.change()
          schedule()
        }
      }, worker)
      check(live())
      display = checkNotNull(projection.createVirtualDisplay("Pepper call", target.width, target.height,
        density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, worker))
      worker.postDelayed({ if (pending != null) fail() }, 5000)
    } catch (_: Exception) { fail() }
  }

  fun requestIDR() {
    pacing.idr()
    schedule()
  }

  private fun schedule() {
    if (closed || scheduled) return
    val delay = pacing.delay(System.nanoTime() / 1000L) ?: return
    scheduled = true
    worker.postDelayed(::draw, (delay + 999) / 1000)
  }

  private fun draw() {
    scheduled = false
    if (!live()) return fail()
    val now = System.nanoTime() / 1000L
    if (pacing.delay(now) != 0L) return schedule()
    val target = size ?: return
    val codec = encoder ?: return
    val renderer = gl ?: return
    val key = pacing.begin(now)
    val rate = (target.width * target.height * 3).coerceIn(1_500_000, 6_000_000)
    // release also runs for an expired job. Only the encoder thread writes
    // handedOff, and its posted completion serializes the next submission.
    if (!codec.submit(target.width, target.height, now, rate, forceIDR = key,
        release = {
          val sent = handedOff
          handedOff = false
          worker.post { completed(sent) }
        }) { out, ns ->
          live() && renderer.render(out, null, target.width, target.height, 0, false, ns)
        }) completed(false)
  }

  private fun completed(sent: Boolean) {
    if (closed) return
    pacing.finish(sent)
    if (!live()) return fail()
    if (sent) {
      failures = 0
      val notify = pending
      pending = null
      notify?.invoke(true)
    } else if (++failures >= 8) return fail()
    schedule()
  }

  override fun close() {
    if (closed) return
    closed = true
    runCatching { projection.unregisterCallback(callback) }
    runCatching { display?.release() }
    runCatching { projection.stop() }
    frames?.setOnFrameAvailableListener(null)
    input?.release()
    encoder?.close { gl?.close(); frames?.release() } ?: frames?.release()
    pending?.invoke(false)
    pending = null
    stopped()
  }
}
