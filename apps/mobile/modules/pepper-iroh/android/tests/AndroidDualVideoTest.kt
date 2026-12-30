package com.friendlyventures.pepper.iroh

import android.graphics.SurfaceTexture
import android.opengl.GLES20.glGenTextures
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

// Synthetic Android runtime regression. Compile alongside AndroidVideoCodecTest
// for its GL marker. Uses real AVC encoders, decoders and surfaces, no sensors.
private class Loopback : VideoTransport {
  private val frames = LinkedBlockingQueue<Pair<VideoTrack, AndroidVideoEncoder.Frame>>()
  private val epochs = mutableMapOf<String, Long>()
  private val active = mutableSetOf<String>()
  @Volatile var dual = false

  @Synchronized override fun control(handle: Long, json: String): JSONObject {
    val cmd = JSONObject(json)
    val target = cmd.optString("track")
    val reply = JSONObject()
    when (cmd.getString("op")) {
      "source" -> {
        val enabled = cmd.getString("source") != "off"
        if (enabled) check(active.add(target)) else check(active.remove(target))
        epochs[target] = (epochs[target] ?: 0L) + 1
        reply.put("epoch", epochs[target])
      }
      "status" -> {
        val kind = target.ifEmpty { if ("screen" in active) "screen" else "camera" }
        val label = if (kind in active) kind else "off"
        reply.put("ready", true).put("generation", 1).put("dual", dual)
          .put("epoch", epochs[kind]).put("remoteEpoch", epochs[kind])
          .put("local", label).put("remote", label)
      }
      "keyframe" -> check(target in setOf("camera", "screen"))
      else -> error(json)
    }
    return reply
  }

  override fun send(handle: Long, track: VideoTrack, frame: AndroidVideoEncoder.Frame) = frames.offer(track to frame)

  override fun read(handle: Long, fields: LongArray, target: ByteBuffer): Int {
    val (track, frame) = frames.poll() ?: return 0
    longArrayOf(track.generation, track.epoch, frame.ptsUs, frame.width.toLong(), frame.height.toLong(),
      track.kind.toLong(), if (frame.idr) 1L else 0L).copyInto(fields)
    target.put(frame.bytes).flip()
    return frame.bytes.size
  }
}

private class Marker(val width: Int, texture: Int, events: Handler) {
  private val input = Gl()
  private val done = Semaphore(0)
  private val decoded = Semaphore(0)
  private val sink = SurfaceTexture(texture).apply {
    setOnFrameAvailableListener({ decoded.release() }, events)
  }
  val output = VideoSink(Surface(sink)) { w, _, _ -> check(w == width) }
  lateinit var send: (AndroidVideoEncoder.Frame) -> Boolean
  lateinit var live: () -> Boolean
  private val encoder = AndroidVideoEncoder({ check(send(it)) }, { error("encoder failed") })

  fun produce(index: Int, color: Int, repair: Boolean = false) {
    check(live())
    check(encoder.submit(width, 240, 1_000_000L + index * 33333L, 400000, forceIDR = repair) { out, ns -> input.draw(out, ns, color) })
  }

  fun verify(gl: Gl, texture: Int, color: Int) {
    check(decoded.tryAcquire(3, TimeUnit.SECONDS)) { "missing $width" }
    sink.updateTexImage()
    gl.checkDecoded(texture, color)
  }

  fun close() {
    encoder.close { input.close(); done.release() }
    check(done.tryAcquire(3, TimeUnit.SECONDS))
    output.surface.release()
    sink.release()
  }
}

private fun checkSurfaceOwnership(handler: Handler) {
  val hub = CallVideoDisplays(handler)
  val camera = VideoTrack("id", false, 1, 1, 1)
  val screen = VideoTrack("id", false, 1, 1, 2)
  var primary: VideoTrack? = null
  var inset: VideoTrack? = null
  var pip: VideoTrack? = null
  val float: (VideoTrack?) -> Unit = { pip = it }
  fun sync(action: () -> Unit) {
    val done = Semaphore(0)
    handler.post { action(); done.release() }
    check(done.tryAcquire(2, TimeUnit.SECONDS))
  }
  sync {
    hub.bind("id", false, { primary = it })
    hub.bind("id", false, { inset = it }, cameraInset = true)
  }
  hub.replace(null, camera)
  sync { check(primary === camera && inset == null) }
  hub.replace(null, screen)
  sync {
    check(primary === screen && inset === camera)
    hub.bind("id", false, float, pip = true)
    check(primary == null && inset == null && pip === screen)
  }
  hub.replace(screen, null)
  sync {
    check(pip === camera && inset == null)
    hub.bind("", false, float)
    check(primary === camera && inset == null && pip == null)
  }
}

fun main() {
  val events = HandlerThread("display").apply { start() }
  val handler = Handler(events.looper)
  checkSurfaceOwnership(handler)
  val gl = Gl().apply { bind(null) }
  val names = IntArray(2)
  glGenTextures(2, names, 0)
  val camera = Marker(320, names[0], handler)
  val screen = Marker(352, names[1], handler)
  val wire = Loopback()
  val starts = LinkedBlockingQueue<Boolean>()
  val cameras = LinkedBlockingQueue<Boolean>()
  val shares = LinkedBlockingQueue<Boolean>()
  val previews = LinkedBlockingQueue<VideoTrack>()
  val display = object : VideoDisplay {
    override fun replace(previous: VideoTrack?, next: VideoTrack?) {
      previous?.sink = null
      if (next == null) return
      if (next.local) previews.offer(next)
      else next.sink = if (next.kind == 1) camera.output else screen.output
    }
  }
  val session = CallVideoSession("test", 1, display, { true }, {
    object : CallCamera {
      override fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
                         send: (AndroidVideoEncoder.Frame) -> Boolean, interrupted: () -> Unit,
                         started: (Boolean) -> Unit) {
        camera.live = valid
        camera.send = send
        started(true)
      }
      override fun requestIDR() {}
      override fun close() { cameras.offer(true) }
    }
  }, wire)
  fun share() = session.share(1, {
    object : ScreenInput {
      override fun authorized() = true
      override fun start(valid: () -> Boolean, send: (AndroidVideoEncoder.Frame) -> Boolean,
                         interrupted: () -> Unit, started: (Boolean) -> Unit) {
        screen.live = valid
        screen.send = send
        started(true)
      }
      override fun requestIDR() {}
      override fun close() { shares.offer(true) }
    }
  }) { starts.offer(it) }
  fun toggle(on: Boolean) {
    session.setCamera(1, on, false) { starts.offer(it) }
    check(starts.poll(2, TimeUnit.SECONDS) == true)
  }
  session.start()
  try {
    toggle(true)
    val original = camera.live
    share()
    check(starts.poll(2, TimeUnit.SECONDS) == false && original()) // Older peer.
    wire.dual = true
    share()
    check(starts.poll(2, TimeUnit.SECONDS) == true)
    with(session.status().map()) {
      check(get("local") == "screen" && get("remote") == "screen")
      check(get("localCamera") == true && get("remoteCamera") == true)
    }
    repeat(8) { i ->
      val a = (i % 2) * 3
      val b = 9 - a
      camera.produce(i, a)
      screen.produce(i, b)
      camera.verify(gl, names[0], a)
      screen.verify(gl, names[1], b)
    }
    check(session.status().remoteWidth == screen.width)
    session.unshare()
    check(shares.poll(2, TimeUnit.SECONDS) == true)
    camera.produce(8, 1)
    camera.verify(gl, names[0], 1)
    check(original() && !screen.live() && cameras.isEmpty() && previews.size == 1)
    check(session.status().remoteWidth == camera.width)
    share()
    check(starts.poll(2, TimeUnit.SECONDS) == true)
    toggle(false)
    check(!original() && screen.live())
    toggle(true)
    check(!original() && camera.live() && screen.live())
    session.pipActive = true
    session.pauseVisual()
    repeat(2) { check(cameras.poll(2, TimeUnit.SECONDS) == true) }
    screen.produce(9, 8, repair = true)
    screen.verify(gl, names[1], 8)
    check(session.status().remoteWidth == screen.width && !camera.live())
    session.pipActive = false
    session.resumeVisual()
    check(!camera.live() && screen.live() && previews.size == 2)
    println("8 paired moving frames each, camera continuity, toggle, PiP, paused privacy and legacy isolation passed")
  } finally {
    session.close()
    shares.poll(2, TimeUnit.SECONDS)
    camera.close()
    screen.close()
    gl.close()
    events.quitSafely()
  }
}
