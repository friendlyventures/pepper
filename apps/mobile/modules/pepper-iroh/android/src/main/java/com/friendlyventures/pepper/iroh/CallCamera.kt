package com.friendlyventures.pepper.iroh

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.view.Surface
import java.util.concurrent.atomic.AtomicBoolean

internal interface CallCamera : AutoCloseable {
  fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
            send: (AndroidVideoEncoder.Frame) -> Boolean,
            interrupted: () -> Unit, started: (Boolean) -> Unit)
  fun requestIDR()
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
  private var encoder: AndroidVideoEncoder? = null
  private var pending: ((Boolean) -> Unit)? = null
  private val force = AtomicBoolean(true)
  @Volatile private var closed = false
  private var last = -1L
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
      val hardware = Build.VERSION.SDK_INT >= 29 &&
        MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any {
          it.isEncoder && it.isHardwareAccelerated && MediaFormat.MIMETYPE_VIDEO_AVC in it.supportedTypes &&
            it.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).videoCapabilities?.let { sizes ->
              sizes.isSizeSupported(1280, 720) && sizes.isSizeSupported(720, 1280)
            } == true
        }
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
      frames.setOnFrameAvailableListener({
        if (!live()) {
          fail()
          return@setOnFrameAvailableListener
        }
        val now = System.nanoTime() / 1000L
        if (now - last < 30_000L) return@setOnFrameAvailableListener
        val rotation = (sensor + (if (front) 1 else -1) * displayRotation() + 360) % 360
        val swap = rotation % 180 != 0
        val w = if (swap) size.height else size.width
        val h = if (swap) size.width else size.height
        val idr = force.getAndSet(false)
        if (codec.submit(w, h, now, if (hardware) 1_800_000 else 600_000, rotation, idr) { out, ns ->
            live() && gl.render(out, track.sink, w, h, rotation, front, ns)
          }) last = now
        else if (idr) force.set(true)
      }, worker)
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
    texture?.setOnFrameAvailableListener(null)
    runCatching { session?.close() }
    runCatching { device?.close() }
    input?.release()
    encoder?.close { onRelease?.invoke() } ?: texture?.release()
    pending?.invoke(false)
    pending = null
  }
}
