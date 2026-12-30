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
  private val render = Runnable {
    if (closed) return@Runnable
    pending = false
    val now = System.nanoTime() / 1000L
    next = now + 30_000L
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
      val size = formats.getOutputSizes(SurfaceTexture::class.java).filter {
        VideoAnnexB.validSize(it.width, it.height) &&
          it.width <= (if (hardware) 1280 else 640) && it.height <= (if (hardware) 720 else 480)
      }.maxBy { it.width * it.height }
      val frames = SurfaceTexture(false)
      texture = frames
      frames.setDefaultBufferSize(size.width, size.height)
      val cameraSurface = Surface(frames)
      input = cameraSurface
      val gl = CameraGl(frames)
      val codec = AndroidVideoEncoder(output = { frame ->
        if (live()) {
          val accepted = send(frame)
          if (!accepted) force.set(true)
          worker.post {
            if (accepted && live()) {
              failures = 0
              val result = pending
              pending = null
              result?.invoke(true)
            }
          }
        }
      }, failure = {
        force.set(true)
        worker.post { if (++failures >= 3) fail() }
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
        val w = if (swap) size.height else size.width
        val h = if (swap) size.width else size.height
        val idr = force.getAndSet(false)
        var consumed = false
        fun complete() {
          if (!consumed && idr) force.set(true)
          released(consumed)
        }
        if (!codec.submit(w, h, now, if (hardware) 1_800_000 else 600_000, rotation, idr,
            release = ::complete) { out, ns ->
            consumed = live() && gl.render(out, track.sink, w, h, device, front, ns, display)
            consumed
          }) complete()
      }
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
                  if (live()) value.setRepeatingRequest(request.build(), null, worker) else fail()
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
    runCatching { session?.close() }
    runCatching { device?.close() }
    input?.release()
    encoder?.close { onRelease?.invoke() } ?: texture?.release()
    pending?.invoke(false)
    pending = null
  }
}
