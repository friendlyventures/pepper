package com.friendlyventures.pepper.iroh

import android.graphics.SurfaceTexture
import android.opengl.EGL14.*
import android.opengl.EGLExt
import android.opengl.GLES20.*
import android.opengl.GLES11Ext.GL_TEXTURE_EXTERNAL_OES
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

// Standalone Android runtime test using synthetic GL frames only. Compile
// together with the Android call sources, dex with kotlin-stdlib,
// and run com.friendlyventures.pepper.iroh.AndroidVideoCodecTestKt via app_process.
// Use host graphics on API 35. SwiftShader can return black encoder frames.
internal class Gl {
  private val display = eglGetDisplay(EGL_DEFAULT_DISPLAY)
  private val config = arrayOfNulls<android.opengl.EGLConfig>(1)
  private val context: android.opengl.EGLContext
  private var target = EGL_NO_SURFACE
  private val sampleProgram by lazy {
    val p = glCreateProgram()
    fun shader(type: Int, source: String) {
      val shader = glCreateShader(type)
      glShaderSource(shader, source)
      glCompileShader(shader)
      glAttachShader(p, shader)
      glDeleteShader(shader)
    }
    shader(GL_VERTEX_SHADER, "void main(){ gl_Position=vec4(0.,0.,0.,1.); gl_PointSize=1.; }")
    shader(GL_FRAGMENT_SHADER, """
      #extension GL_OES_EGL_image_external : require
      precision mediump float;
      uniform samplerExternalOES image;
      void main(){ gl_FragColor=texture2D(image,vec2(0.5)); }
    """.trimIndent())
    glLinkProgram(p)
    p
  }

  // A successful swap on an emulated codec can still deliver black pixels.
  fun checkDecoded(texture: Int, i: Int) {
    glUseProgram(sampleProgram)
    glBindTexture(GL_TEXTURE_EXTERNAL_OES, texture)
    glViewport(0, 0, 1, 1)
    glDrawArrays(GL_POINTS, 0, 1)
    val pixel = java.nio.ByteBuffer.allocateDirect(4)
    glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, pixel)
    val rgb = (0..2).map { pixel.get(it).toInt() and 255 }
    println("decoded pixel $rgb")
    check(glGetError() == GL_NO_ERROR && rgb[2] > 150 && kotlin.math.abs(rgb[0] - i * 25) < 40)
  }

  init {
    check(eglInitialize(display, null, 0, null, 0))
    val attrs = intArrayOf(EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8,
      EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_SURFACE_TYPE, EGL_WINDOW_BIT or EGL_PBUFFER_BIT,
      EGLExt.EGL_RECORDABLE_ANDROID, 1, EGL_NONE)
    check(eglChooseConfig(display, attrs, 0, config, 0, 1, IntArray(1), 0))
    context = eglCreateContext(display, config[0], EGL_NO_CONTEXT,
      intArrayOf(EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE), 0)
    check(context != EGL_NO_CONTEXT)
  }

  fun bind(surface: Surface?) {
    if (target != EGL_NO_SURFACE) return
    target = if (surface == null) eglCreatePbufferSurface(display, config[0],
      intArrayOf(EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE), 0)
    else eglCreateWindowSurface(display, config[0], surface, intArrayOf(EGL_NONE), 0)
    check(eglMakeCurrent(display, target, target, context))
  }

  fun draw(surface: Surface, time: Long, i: Int): Boolean {
    bind(surface)
    glClearColor(i / 10f, 0.25f, 0.85f, 1f)
    glClear(GL_COLOR_BUFFER_BIT)
    glEnable(GL_SCISSOR_TEST)
    glScissor(i * 12, 10, 40, 80)
    glClearColor(1f, 1f, 1f, 1f)
    glClear(GL_COLOR_BUFFER_BIT)
    glDisable(GL_SCISSOR_TEST)
    val checkPixel = java.nio.ByteBuffer.allocateDirect(4)
    glReadPixels(i * 12 + 1, 20, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, checkPixel)
    check((checkPixel.get(0).toInt() and 255) > 225)
    check(EGLExt.eglPresentationTimeANDROID(display, target, time))
    return eglSwapBuffers(display, target)
  }

  fun detach() {
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT)
    eglDestroySurface(display, target)
    target = EGL_NO_SURFACE
  }

  fun close() {
    if (target != EGL_NO_SURFACE) detach()
    eglDestroyContext(display, context)
    eglTerminate(display)
  }
}

private fun checkOverload() {
  val started = Semaphore(0)
  val resume = Semaphore(0)
  val closed = Semaphore(0)
  val released = Semaphore(0)
  val encoder = AndroidVideoEncoder({ error("unexpected packet") }, { error("closed encoder") })
  check(encoder.submit(320, 240, 1, 400000, release = { released.release() }) { _, _ ->
    started.release()
    check(resume.tryAcquire(3, TimeUnit.SECONDS))
    false
  })
  check(started.tryAcquire(3, TimeUnit.SECONDS))
  var draws = 0
  fun enqueue() = encoder.submit(320, 240, 2, 400000, release = { released.release() }) { _, _ ->
    draws++
    false
  }
  check(enqueue() && !enqueue())
  encoder.close { closed.release() }
  resume.release()
  check(closed.tryAcquire(3, TimeUnit.SECONDS))
  check(released.availablePermits() == 2 && draws == 0 && !enqueue())
}

fun main() {
  checkOverload()
  val display = Gl()
  display.bind(null)
  val texture = IntArray(1)
  glGenTextures(1, texture, 0)
  val sink = SurfaceTexture(texture[0])
  val surface = Surface(sink)
  val frames = Semaphore(0)
  val events = HandlerThread("synthetic display").apply { start() }
  sink.setOnFrameAvailableListener({ frames.release() }, Handler(events.looper))
  val encoded = LinkedBlockingQueue<Any>()
  val decoded = LinkedBlockingQueue<String>()
  val producer = Gl()
  val input = SurfaceTexture(false).apply { setDefaultBufferSize(320, 240) }
  val camera = Surface(input)
  val ready = Semaphore(0)
  val worker = Handler(events.looper)
  input.setOnFrameAvailableListener({ ready.release() }, worker)
  val gl = CameraGl(input)
  val encoder = AndroidVideoEncoder({ encoded.offer(it) }, { encoded.offer("encode failed") }, { gl.detachEncoder() })
  val decoder = AndroidVideoDecoder(surface, { pts, w, h, hw ->
    println("decoded $pts ${w}x$h hw=$hw")
    decoded.offer("$pts $w $h")
  }, { decoded.offer("loss") })
  try {
    for (i in 0..6) {
      val w = if (i < 4) 320 else 240
      val h = if (i < 4) 240 else 320
      val pts = 1_000_000L + i * 33333L
      val rotation = if (i < 4) 0 else if (i == 4) 90 else 270
      worker.post { check(producer.draw(camera, pts * 1000L, i)) }
      check(ready.tryAcquire(3, TimeUnit.SECONDS))
      check(encoder.submit(w, h, pts, if (i < 2) 400000 else 650000, rotation, i == 3) {
        target, ns -> gl.render(target, null, w, h, rotation, false, ns)
      })
      val result = encoded.poll(3, TimeUnit.SECONDS)
      check(result is AndroidVideoEncoder.Frame) { "encode $i: $result" }
      println("encoded $pts bytes=${result.bytes.size} idr=${result.idr} hw=${result.hardwareAccelerated}")
      check(result.ptsUs == pts && result.width == w && result.height == h)
      check(result.bytes.size <= VideoAnnexB.LIMIT)
      if (i in listOf(0, 3, 4, 5)) check(result.idr)
      if (i == 0) {
        val picture = VideoAnnexB.picture(result.bytes)
        check(runCatching { VideoAnnexB.picture(picture.slices) }.isFailure)
        check(!decoder.submit(ByteArray(VideoAnnexB.LIMIT + 1), pts))
        check(decoded.poll(3, TimeUnit.SECONDS) == "loss")
      }
      if (i == 4) {
        // A rejected replacement IDR must request another even when no
        // decoded frame separated the failures (e.g. a still screen).
        repeat(2) {
          check(decoder.submit(result.bytes, pts, expectedWidth = w + 16, expectedIDR = true))
          check(decoded.poll(3, TimeUnit.SECONDS) == "loss") { "Missing repair request ${it + 1}" }
        }
      }
      if (i == 1) {
        check(!result.idr && decoder.submit(result.bytes, pts, discontinuity = true))
        check(decoded.poll(3, TimeUnit.SECONDS) == "loss")
        continue
      }
      if (i == 2) continue
      check(decoder.submit(result.bytes, pts))
      val output = decoded.poll(3, TimeUnit.SECONDS)
      check(output == "$pts $w $h") { "decode $i: $output" }
      check(frames.tryAcquire(3, TimeUnit.SECONDS))
      sink.updateTexImage()
      display.checkDecoded(texture[0], i)
    }
    // Simulate a four-picture network burst while the first input is
    // waiting on its display. Keep the complete prediction chain in order.
    val burst = (7..10).map { i ->
      val pts = 1_000_000L + i * 33333L
      worker.post { check(producer.draw(camera, pts * 1000L, i)) }
      check(ready.tryAcquire(3, TimeUnit.SECONDS))
      check(encoder.submit(240, 320, pts, 650000, 270, i == 7) { target, ns ->
        gl.render(target, null, 240, 320, 270, false, ns)
      })
      val packet = encoded.poll(3, TimeUnit.SECONDS)
      check(packet is AndroidVideoEncoder.Frame && packet.ptsUs == pts)
      packet
    }
    check(burst.first().idr && burst.any { !it.idr })
    val blocked = Semaphore(0)
    val release = java.util.concurrent.CountDownLatch(1)
    try {
      burst.forEachIndexed { index, frame ->
        check(decoder.submit(frame.bytes, frame.ptsUs, expectedIDR = frame.idr) {
          if (index == 0) {
            blocked.release()
            check(release.await(2, TimeUnit.SECONDS))
          }
          true
        })
        if (index == 0) check(blocked.tryAcquire(2, TimeUnit.SECONDS))
      }
    } finally { release.countDown() }
    for (packet in burst) {
      check(decoded.poll(3, TimeUnit.SECONDS) == "${packet.ptsUs} 240 320")
      if (frames.tryAcquire()) sink.updateTexImage()
    }
    println("Synthetic surface round trip, loss, IDR, rate, rotation and burst passed")
  } finally {
    val closed = Semaphore(0)
    worker.post { producer.close(); closed.release() }
    encoder.close { gl.close(); closed.release() }
    decoder.close { closed.release() }
    check(closed.tryAcquire(3, 3, TimeUnit.SECONDS))
    camera.release()
    input.release()
    events.quitSafely()
    surface.release()
    sink.release()
    display.close()
  }
}

// Same SurfaceTexture consumer as a live camera, including a lens restart.
// Run CameraFramesTest via app_process on host graphics. Every replacement
// must show up on the preview and after an AVC round trip.
internal object CameraFramesTest {
  @JvmStatic fun main(args: Array<String>) {
    val events = HandlerThread("synthetic camera").apply { start() }
    try {
      for (front in listOf(true, false)) verify(Handler(events.looper), front)
    } finally {
      events.quitSafely()
    }
  }

  private fun verify(worker: Handler, front: Boolean) {
    val display = Gl()
    display.bind(null)
    val textures = IntArray(2)
    glGenTextures(2, textures, 0)
    val preview = SurfaceTexture(textures[0]).apply { setDefaultBufferSize(320, 240) }
    val remote = SurfaceTexture(textures[1])
    val available = Semaphore(0)
    remote.setOnFrameAvailableListener({ available.release() }, worker)
    val local = VideoSink(Surface(preview)) { _, _, mirrored -> check(mirrored == front) }
    val surface = Surface(remote)
    val producer = Gl()
    val input = SurfaceTexture(false).apply { setDefaultBufferSize(320, 240) }
    val camera = Surface(input)
    val gl = CameraGl(input)
    val encoded = LinkedBlockingQueue<Any>()
    val encoder = AndroidVideoEncoder({ encoded.offer(it) }, { encoded.offer("encode failed") },
      { gl.detachEncoder() })
    val decoder = AndroidVideoDecoder(surface, { _, _, _, _ -> }, { error("decode failed") })
    var attempt = 0
    val pump = CameraFrames(worker, input) { now, released ->
      // Simulate a rejected or expired submission. No new frame notification
      // should be necessary to consume the texture once the worker is free.
      if (++attempt == 3) {
        released(false)
        return@CameraFrames
      }
      check(encoder.submit(320, 240, now, 400000, forceIDR = attempt == 6,
        release = { released(true) }) { target, ns ->
        gl.render(target, local, 320, 240, 0, front, ns)
      })
    }
    try {
      for (i in 0..9) {
        val marker = (i * 5) % 11
        worker.post { check(producer.draw(camera, System.nanoTime(), marker)) }
        val packet = encoded.poll(3, TimeUnit.SECONDS)
        check(packet is AndroidVideoEncoder.Frame) { "camera stalled on frame $i" }
        println("front=$front frame=$i idr=${packet.idr} bytes=${packet.bytes.size}")
        if (i == 0 || i == 4) check(packet.idr)
        preview.updateTexImage()
        display.checkDecoded(textures[0], marker)
        check(decoder.submit(packet.bytes, packet.ptsUs, expectedIDR = packet.idr))
        check(available.tryAcquire(3, TimeUnit.SECONDS))
        remote.updateTexImage()
        display.checkDecoded(textures[1], marker)
      }
    } finally {
      val closed = Semaphore(0)
      worker.post { pump.close(); producer.close(); closed.release() }
      check(closed.tryAcquire(3, TimeUnit.SECONDS))
      encoder.close { gl.close(); closed.release() }
      decoder.close { closed.release() }
      check(closed.tryAcquire(2, 3, TimeUnit.SECONDS))
      camera.release()
      input.release()
      local.surface.release()
      preview.release()
      surface.release()
      remote.release()
      display.close()
    }
  }
}
