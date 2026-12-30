package com.friendlyventures.pepper.iroh

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.os.Build
import android.os.Handler
import android.view.OrientationEventListener
import android.view.Surface
import java.util.concurrent.atomic.AtomicBoolean

internal interface CallCamera : AutoCloseable {
  fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
            send: (AndroidVideoEncoder.Frame) -> Boolean,
            interrupted: () -> Unit, started: (Boolean) -> Unit)
  fun requestIDR()
  val tiers: Int get() = 0
  fun quality(tier: CameraTier?) {}
  fun pressure(): Boolean = false
}

// A SurfaceTexture producer can replace a queued image without another
// callback until updateTexImage consumes it. Remember one pending image
// across both the frame-rate delay and a busy encoder. Confine scheduling
// to the visual worker, even when the codec releases an expired job.
internal class CameraFrames(
  private val worker: Handler,
  private val texture: SurfaceTexture,
  private val draw: (Long, (Boolean) -> Unit) -> Unit,
) : AutoCloseable {
  private var pending = false
  private var busy = false
  private var closed = false
  private var next = 0L
  var fps = 30
  private val render = Runnable {
    if (closed) return@Runnable
    pending = false
    val now = System.nanoTime() / 1000L
    next = now + 1_000_000L / fps
    draw(now, ::released)
  }

  init {
    texture.setOnFrameAvailableListener({
      pending = true
      schedule()
    }, worker)
  }

  private fun schedule() {
    if (closed || busy || !pending) return
    busy = true
    val delay = (next - System.nanoTime() / 1000L).coerceAtLeast(0)
    worker.postDelayed(render, (delay + 999) / 1000)
  }

  private fun released(consumed: Boolean) {
    worker.post {
      busy = false
      if (!consumed) pending = true
      schedule()
    }
  }

  override fun close() {
    closed = true
    texture.setOnFrameAvailableListener(null)
    worker.removeCallbacks(render)
  }
}

// Keep camera state on the visual worker. Deliver device opens through main
// so a late callback can still release its camera after that worker quits.
internal class CameraInput(
  private val context: Context,
  private val worker: Handler,
  private val displayRotation: () -> Int,
) : CallCamera {
  private var device: CameraDevice? = null
  private var session: CameraCaptureSession? = null
  private var input: Surface? = null
  private var texture: SurfaceTexture? = null
  private var orientation: OrientationEventListener? = null
  @Volatile private var physicalRotation: Int? = null
  private var encoder: AndroidVideoEncoder? = null
  private var pending: ((Boolean) -> Unit)? = null
  private val force = AtomicBoolean(true)
  @Volatile private var closed = false
  private var pump: CameraFrames? = null
  private var failures = 0
  override var tiers = 0
    private set
  private var fallback: CameraTier? = null
  private val busy = AtomicBoolean()
  private var slow = 0
  private var applyFps: ((Int) -> Unit)? = null
  private class Setting(val tier: CameraTier?)
  @Volatile private var setting = Setting(null)
  private var encoding = setting

  override fun pressure() = busy.getAndSet(false)

  override fun quality(tier: CameraTier?) {
    if (closed) return
    var next = tier?.takeIf { tiers and it.bit != 0 && (pending == null || it <= CameraTier.HD) } ?: fallback
    if (setting.tier == next) return
    if (setting.tier?.fps != next?.fps) {
      try {
        applyFps?.invoke(next?.fps ?: 30)
      } catch (_: Exception) {
        // A well-formed high-rate request can still be refused by the HAL.
        // Keep the working repeating request and pace the encoder locally.
        tiers = tiers and (CameraTier.HD_FAST.bit or CameraTier.FULL_FAST.bit).inv()
        next = fallback
        busy.set(true)
      }
    }
    setting = Setting(next)
    pump?.fps = next?.fps ?: 30
    force.set(true)
  }

  override fun requestIDR() { force.set(true) }

  @SuppressLint("MissingPermission")
  @Suppress("DEPRECATION")
  override fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
                     send: (AndroidVideoEncoder.Frame) -> Boolean,
                     interrupted: () -> Unit, started: (Boolean) -> Unit) {
    pending = started
    fun live() = !closed && valid()
    fun fail() { if (!closed) interrupted() }
    worker.postDelayed({ if (pending != null) fail() }, 5000)
    try {
      check(live() && Build.VERSION.SDK_INT >= 26)
      val manager = checkNotNull(context.getSystemService(CameraManager::class.java))
      val id = manager.cameraIdList.first { id ->
        val lens = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)
        lens == if (front) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
      }
      val caps = manager.getCameraCharacteristics(id)
      val sensor = checkNotNull(caps.get(CameraCharacteristics.SENSOR_ORIENTATION))
      val formats = checkNotNull(caps.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP))
      val hardware = CallVideoCodecs.cameraHD
      val available = formats.getOutputSizes(SurfaceTexture::class.java)
      val standard = available.filter {
        VideoAnnexB.validSize(it.width, it.height) &&
          it.width <= (if (hardware) 1280 else 640) && it.height <= (if (hardware) 720 else 480)
      }.maxBy { it.width * it.height }
      val ranges = caps.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)
        .orEmpty().groupBy { it.upper }.mapValues { (_, options) -> options.minBy { it.lower } }
      fun supported(size: android.util.Size): Int {
        val duration = runCatching {
          formats.getOutputMinFrameDuration(SurfaceTexture::class.java, size)
        }.getOrDefault(0L)
        return CameraTier.sendMask(size.width, size.height, duration, ranges.keys, CallVideoCodecs::canEncode)
      }
      val full = available.firstOrNull { it.width == 1920 && it.height == 1080 }
      val fullMask = if (hardware && full != null) supported(full) else 0
      val required = CameraTier.VGA.bit or CameraTier.HD.bit or CameraTier.FULL.bit
      val size = if (full != null && fullMask and required == required) full else standard
      tiers = if (size === full) fullMask else supported(size)
      fallback = when {
        tiers and CameraTier.HD.bit != 0 -> CameraTier.HD
        tiers and CameraTier.VGA.bit != 0 -> CameraTier.VGA
        else -> null
      }
      setting = Setting(fallback)
      val frames = SurfaceTexture(false)
      texture = frames
      frames.setDefaultBufferSize(size.width, size.height)
      val cameraSurface = Surface(frames)
      input = cameraSurface
      val gl = CameraGl(frames)
      val codec = AndroidVideoEncoder(output = { frame ->
        val submitted = encoding
        if (submitted === setting && live()) {
          val accepted = send(frame)
          if (!accepted) force.set(true)
          worker.post {
            if (accepted && submitted === setting && live()) {
              failures = 0
              val result = pending
              pending = null
              result?.invoke(true)
            }
          }
        }
      }, failure = {
        force.set(true)
        val failed = encoding
        busy.set(true)
        worker.post {
          if (failed === setting && !closed) {
            if (failed.tier != null && failed.tier != fallback) {
              tiers = tiers and failed.tier.bit.inv()
              quality(null)
            } else if (++failures >= 3) fail()
          }
        }
      }, detach = { gl.detachEncoder() })
      encoder = codec
      onRelease = { gl.close(); frames.release() }
      // The activity can stay portrait while the phone turns. Only the
      // transmitted frame follows gravity. Preview follows the actual UI.
      runCatching {
        orientation = object : OrientationEventListener(context) {
          override fun onOrientationChanged(angle: Int) {
            physicalRotation = CameraOrientation.device(angle, physicalRotation)
          }
        }
        orientation?.enable()
      }
      pump = CameraFrames(worker, frames) { now, released ->
        if (!live()) {
          fail()
          return@CameraFrames
        }
        val display = displayRotation()
        val device = physicalRotation ?: display
        val rotation = CameraOrientation.encoded(sensor, front, device)
        val swap = rotation % 180 != 0
        val current = setting
        encoding = current
        val tier = current.tier
        val width = tier?.width ?: standard.width
        val height = tier?.outputHeight(size.width, size.height) ?: standard.height
        val w = if (swap) height else width
        val h = if (swap) width else height
        val fps = tier?.fps ?: 30
        val rate = tier?.bitrate ?: if (hardware) 1_800_000 else 600_000
        val idr = force.getAndSet(false)
        var consumed = false
        fun complete() {
          if (!consumed && idr) force.set(true)
          slow = if (System.nanoTime() / 1000L - now > 1_500_000L / fps) slow + 1 else 0
          if (current === setting && (slow >= 3 || !consumed)) busy.set(true)
          released(consumed)
        }
        if (!codec.submit(w, h, now, rate, rotation, idr, release = ::complete, fps = fps) { out, ns ->
            consumed = current === setting && live() &&
              gl.render(out, track.sink, w, h, device, front, ns, display)
            consumed
          }) complete()
      }
      pump?.fps = setting.tier?.fps ?: 30
      check(live())
      manager.openCamera(id, object : CameraDevice.StateCallback() {
        override fun onOpened(cam: CameraDevice) {
          if (closed || !worker.post { configure(cam) }) cam.close()
        }
        private fun configure(cam: CameraDevice) {
          if (!live()) {
            cam.close()
            fail()
            return
          }
          device = cam
          try {
            cam.createCaptureSession(listOf(cameraSurface), object : CameraCaptureSession.StateCallback() {
              override fun onConfigured(value: CameraCaptureSession) {
                if (!live()) {
                  value.close()
                  fail()
                  return
                }
                session = value
                try {
                  val request = cam.createCaptureRequest(CameraDevice.TEMPLATE_RECORD)
                  request.addTarget(cameraSurface)
                  request.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                  if (Build.VERSION.SDK_INT >= 31 &&
                      caps.get(CameraCharacteristics.SCALER_AVAILABLE_ROTATE_AND_CROP_MODES)
                        ?.contains(CaptureRequest.SCALER_ROTATE_AND_CROP_NONE) == true) {
                    request.set(CaptureRequest.SCALER_ROTATE_AND_CROP, CaptureRequest.SCALER_ROTATE_AND_CROP_NONE)
                  }
                  fun repeatAt(fps: Int) {
                    if (!live()) return fail()
                    val range = ranges[fps] ?: ranges[30]
                    if (range != null) request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, range)
                    value.setRepeatingRequest(request.build(), null, worker)
                  }
                  applyFps = ::repeatAt
                  repeatAt(setting.tier?.fps ?: 30)
                } catch (_: Exception) { fail() }
              }
              override fun onConfigureFailed(value: CameraCaptureSession) {
                value.close()
                fail()
              }
            }, worker)
          } catch (_: Exception) { fail() }
        }
        override fun onDisconnected(cam: CameraDevice) {
          cam.close()
          worker.post { fail() }
        }
        override fun onError(cam: CameraDevice, error: Int) = onDisconnected(cam)
      }, Handler(android.os.Looper.getMainLooper()))
    } catch (_: Exception) { fail() }
  }

  private var onRelease: (() -> Unit)? = null

  override fun close() {
    if (closed) return
    closed = true
    runCatching { orientation?.disable() }
    orientation = null
    pump?.close()
    applyFps = null
    runCatching { session?.close() }
    runCatching { device?.close() }
    input?.release()
    encoder?.close { onRelease?.invoke() } ?: texture?.release()
    pending?.invoke(false)
    pending = null
  }
}
