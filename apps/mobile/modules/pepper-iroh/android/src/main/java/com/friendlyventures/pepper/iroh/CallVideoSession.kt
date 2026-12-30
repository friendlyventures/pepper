package com.friendlyventures.pepper.iroh

import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

internal class VideoSink(val surface: Surface, val frame: (width: Int, height: Int, mirror: Boolean) -> Unit) {
  @Volatile var refreshRate = 0f
}
internal class VideoTrack(val id: String, val local: Boolean, val generation: Long, val epoch: Long, val kind: Int) {
  @Volatile var sink: VideoSink? = null
  @Volatile var presented = 0L
  val overloaded = AtomicBoolean()

  fun displayed(output: VideoSink, hz: Float) {
    if (local || (kind != 1 && kind != 2) || output !== sink) return
    output.refreshRate = hz
    presented = (presented + 1L) and 0xffff_ffffL
  }
}

// A sink is attached only for a live epoch. Rendering is optional; hiding a
// preview never hands its surface to the next stream or account.
internal interface VideoDisplay {
  fun replace(previous: VideoTrack?, next: VideoTrack?)
}

// Bind each live track to the most recently mounted matching view. All view
// changes are on main. An old session's late close cannot detach a new one.
internal class CallVideoDisplays(
  private val main: Handler = Handler(android.os.Looper.getMainLooper()),
) : VideoDisplay {
  private data class Slot(val id: String, val local: Boolean, val cameraInset: Boolean)
  private val views = mutableMapOf<(VideoTrack?) -> Unit, Slot>()
  private val tracks = mutableMapOf<Pair<Boolean, Int>, VideoTrack>()

  override fun replace(previous: VideoTrack?, next: VideoTrack?) {
    previous?.sink = null
    main.post {
      val track = next ?: previous ?: return@post
      val key = track.local to track.kind
      if (next != null) tracks[key] = next
      else if (tracks[key] === previous) tracks.remove(key)
      update()
    }
  }

  private var floating: ((VideoTrack?) -> Unit)? = null

  fun bind(id: String, local: Boolean, render: (VideoTrack?) -> Unit,
           pip: Boolean = false, cameraInset: Boolean = false) {
    if (pip) floating = render.takeIf { id.isNotEmpty() }
    else if (render === floating) floating = null
    val slot = Slot(id, local, !local && !pip && cameraInset)
    if (views[render] == slot) return
    views.remove(render)
    if (id.isNotEmpty()) views[render] = slot else render(null)
    update()
  }

  private fun update() {
    val selected = views.entries.associate { (render, key) -> key to render }.toMutableMap()
    floating?.let { render -> views[render]?.let { selected[it] = render } }
    for ((render, key) in views) {
      val screen = tracks[false to 2]?.takeIf { it.id == key.id && !key.local }
      // The main view owns camera again the instant sharing stops, even
      // if React has not unmounted the secondary view yet.
      val candidate = when {
        selected[key] !== render -> null
        key.cameraInset && (screen == null || floating != null) -> null
        !key.cameraInset && screen != null -> screen
        else -> tracks[key.local to 1]?.takeIf { it.id == key.id }
      }
      render(candidate)
    }
  }
}

internal data class VideoState(
  val generation: Long, val local: Int, val epoch: Long, val remote: Int,
  val remoteEpoch: Long, val keyframe: Boolean,
  val remoteWidth: Int = 0, val remoteHeight: Int = 0,
  val dual: Boolean = false, val cameraEpoch: Long = 0, val remoteCameraEpoch: Long = 0,
  val cameraKeyframe: Boolean = false,
) {
  fun matches(track: VideoTrack) = generation == track.generation && track.epoch > 0 && when {
    track.kind == 1 -> (if (track.local) cameraEpoch else remoteCameraEpoch) == track.epoch
    track.local -> local == track.kind && epoch == track.epoch
    else -> remote == track.kind && remoteEpoch == track.epoch
  }

  fun map() = mapOf("ready" to (generation > 0), "generation" to generation,
    "local" to label(local), "remote" to label(remote), "dual" to dual,
    "localCamera" to (cameraEpoch > 0), "remoteCamera" to (remoteCameraEpoch > 0),
    "remoteWidth" to remoteWidth, "remoteHeight" to remoteHeight)

  companion object {
    val OFF = VideoState(0, 0, 0, 0, 0, false)
    fun kind(value: String) = when (value) { "camera" -> 1; "screen" -> 2; else -> 0 }
    fun label(value: Int) = when (value) { 1 -> "camera"; 2 -> "screen"; else -> "off" }
  }
}

internal interface VideoTransport {
  fun control(handle: Long, json: String): JSONObject?
  fun read(handle: Long, fields: LongArray, target: ByteBuffer): Int
  fun send(handle: Long, track: VideoTrack, frame: AndroidVideoEncoder.Frame): Boolean
}

internal object VideoBridge : VideoTransport {
  override fun control(handle: Long, json: String) =
    VoiceNative.video(handle, json.encodeToByteArray())?.let { JSONObject(it.decodeToString()) }
  override fun read(handle: Long, fields: LongArray, target: ByteBuffer) =
    VoiceNative.videoRead(handle, fields, target)
  override fun send(handle: Long, track: VideoTrack, frame: AndroidVideoEncoder.Frame) =
    VoiceNative.videoSend(handle, track.generation, track.epoch, frame.ptsUs,
      frame.width, frame.height, track.kind, frame.idr, frame.bytes)
}

// One worker for camera callbacks and receiver polling. The Rust visual guard
// exists only on an accepted, healthy direct path. A new generation starts dark.
internal class CallVideoSession(
  private val id: String,
  private val handle: Long,
  private val display: VideoDisplay,
  private val cameraAllowed: () -> Boolean,
  private val capture: (Handler) -> CallCamera,
  private val transport: VideoTransport = VideoBridge,
  private val quality: CameraQuality? = null,
  private val screenQuality: ScreenQuality? = null,
) : VoiceVisual {
  private val thread = HandlerThread("Pepper visual")
  private lateinit var worker: Handler
  private val closed = AtomicBoolean()
  // A boolean alone cannot distinguish a rapid pause/resume while the
  // visual worker is opening a camera or waiting for source authorization.
  @Volatile private var foreground: Any? = Any()
  private val paused get() = foreground == null
  // A private OS picture keeps only the remote decoder alive. The camera
  // still requires an independent foreground token on every frame.
  @Volatile var pipActive = false
  @Volatile var pipVisible = false
  val restorePicture = AtomicBoolean()
  private val receiving get() = !paused || pipActive
  private val fields = LongArray(7)
  private val buffer by lazy { ByteBuffer.allocateDirect(VideoAnnexB.LIMIT) }
  @Volatile private var camera: CallCamera? = null
  private var screen: ScreenInput? = null
  @Volatile private var localCamera: VideoTrack? = null
  @Volatile private var localScreen: VideoTrack? = null
  private data class Presented(val track: VideoTrack, val width: Int, val height: Int)
  private val remoteCamera = Receiver(1)
  private val remoteScreen = Receiver(2)
  private var front = true

  override fun enable() = control("""{"op":"enable"}""")?.optBoolean("ok") == true

  private var adopted = false

  // Capability is negotiated on the existing direct path. No camera or
  // screen source is selected until a later, explicit foreground action.
  fun adopt(): Boolean {
    if (control("""{"op":"upgrade"}""")?.optBoolean("ok") != true) return false
    adopted = true
    try {
      start()
      return true
    } catch (_: Exception) {
      close()
      return false
    }
  }

  override fun start() {
    thread.start()
    worker = Handler(thread.looper)
    worker.post(::poll)
  }

  fun pauseVisual() {
    foreground = null
    worker.postAtFrontOfQueue { stopCamera() }
  }

  fun resumeVisual() { if (paused) foreground = Any() }

  private fun control(json: String) = if (closed.get()) null else transport.control(handle, json)

  fun status(): VideoState {
    val s = control("""{"op":"status"}""") ?: return VideoState.OFF
    val generation = s.optLong("generation")
    if (generation <= 0 || !s.optBoolean("ready") || closed.get()) return VideoState.OFF
    val local = VideoState.kind(s.optString("local"))
    val remote = VideoState.kind(s.optString("remote"))
    val dual = s.optBoolean("dual")
    // The default snapshot always describes the preferred track. A
    // concurrent camera has its own epoch and repair requests.
    val cam = if (dual && (local == 2 || remote == 2)) {
      control("""{"op":"status","track":"camera"}""")?.takeIf {
        it.optLong("generation") == generation && it.optBoolean("ready")
      } ?: return VideoState.OFF
    } else s
    val state = VideoState(generation, local, s.optLong("epoch"), remote,
      s.optLong("remoteEpoch"), s.optBoolean("keyframe"), dual = dual,
      cameraEpoch = if (cam.optString("local") == "camera") cam.optLong("epoch") else 0,
      remoteCameraEpoch = if (cam.optString("remote") == "camera") cam.optLong("remoteEpoch") else 0,
      cameraKeyframe = cam.optBoolean("keyframe"))
    val receiver = if (remote == 2) remoteScreen else remoteCamera
    val frame = receiver.presented
    return if (frame != null && receiving && receiver.track === frame.track && state.matches(frame.track))
      state.copy(remoteWidth = frame.width, remoteHeight = frame.height) else state
  }

  private fun source(generation: Long, kind: String, on: Boolean) =
    control("""{"op":"source","generation":$generation,"track":"$kind","source":"${if (on) kind else "off"}"}""")
      ?.optLong("epoch") ?: 0L

  fun setCamera(generation: Long, enable: Boolean, flip: Boolean, result: (Boolean) -> Unit) {
    val request = foreground
    fun current() = request != null && request === foreground && !closed.get()
    if (closed.get() || !worker.post {
        val state = if (enable) status() else VideoState.OFF
        if (!enable) {
          stopCamera()
          result(true)
        } else if (!current() || (screen != null && !state.dual) || generation <= 0 || !cameraAllowed() ||
          state.generation != generation || (flip && camera == null)) result(false)
        else {
          if (flip) front = !front
          stopCamera()
          val epoch = source(generation, "camera", true)
          if (epoch <= 0 || !current() || !cameraAllowed()) {
            if (epoch > 0) source(generation, "camera", false)
            result(false)
          } else {
            val track = VideoTrack(id, true, generation, epoch, 1)
            localCamera = track
            display.replace(null, track)
            val input = capture(worker)
            camera = input
            input.start(track, front,
              valid = { localCamera === track && current() && cameraAllowed() && status().matches(track) },
              send = { frame -> localCamera === track && current() && transport.send(handle, track, frame) },
              interrupted = { if (localCamera === track) stopCamera() },
              started = result)
          }
        }
      }) result(!enable)
  }

  fun share(generation: Long, create: (Handler) -> ScreenInput, result: (Boolean) -> Unit) {
    if (closed.get() || !worker.post {
        val state = status()
        if (closed.get() || generation <= 0 || screen != null || (camera != null && !state.dual) ||
            state.generation != generation || state.remote == 2) {
          result(false)
          return@post
        }
        val input = runCatching { create(worker) }.getOrNull()
        if (input == null) {
          result(false)
          return@post
        }
        val epoch = if (input.authorized()) source(generation, "screen", true) else 0
        if (epoch <= 0 || closed.get()) {
          input.close()
          result(false)
          return@post
        }
        val track = VideoTrack(id, true, generation, epoch, 2)
        screen = input
        localScreen = track
        input.start(
          valid = { localScreen === track && status().matches(track) },
          send = { frame -> localScreen === track && !closed.get() && transport.send(handle, track, frame) },
          interrupted = { if (localScreen === track) stopScreen() },
          started = result)
      }) result(false)
  }

  fun unshare() {
    if (!closed.get()) worker.post { stopScreen() }
  }

  private fun stopScreen() {
    val track = localScreen ?: return
    localScreen = null
    screen?.close()
    screen = null
    source(track.generation, "screen", false)
  }

  private fun stopCamera() {
    val track = localCamera ?: return
    localCamera = null
    display.replace(track, null)
    camera?.close()
    camera = null
    source(track.generation, "camera", false)
  }

  private fun poll() {
    if (closed.get()) return
    val state = if (!receiving && screen == null) VideoState.OFF else status()
    localScreen?.let {
      if (!state.matches(it) || screen?.authorized() != true) stopScreen()
      else if (state.keyframe) screen?.requestIDR()
    }
    localCamera?.let {
      if (paused || !state.matches(it) || !cameraAllowed()) stopCamera()
      else if (state.cameraKeyframe) camera?.requestIDR()
    }

    remoteScreen.update(state, if (state.remote == 2) state.remoteEpoch else 0)
    remoteCamera.update(state, state.remoteCameraEpoch)
    val rendering = remoteCamera.active || remoteScreen.active
    if (rendering) {
      // Only one reader. Frames from a hidden camera cannot starve a
      // visible screen, and bursts cannot monopolize the camera worker.
      for (i in 0 until 4) {
        buffer.clear()
        val n = transport.read(handle, fields, buffer)
        if (n <= 0) break
        when (fields[5]) {
          1L -> remoteCamera.receive(n)
          2L -> remoteScreen.receive(n)
        }
      }
    }
    val now = System.nanoTime() / 1_000_000L
    quality?.update(now, state.generation, camera, remoteCamera.track, ::control)
    screenQuality?.update(now, state.generation, screen, remoteScreen.track, ::control)
    if (!closed.get()) worker.postDelayed(::poll, when {
      rendering -> 10L
      state.local != 0 || state.remote != 0 -> 32L
      else -> 100L
    })
  }

  // PTS, epoch, surface ownership and decoder repair are scoped to one
  // track. In particular the two senders may use identical timestamps.
  private inner class Receiver(private val kind: Int) {
    @Volatile var track: VideoTrack? = null
      private set
    @Volatile var presented: Presented? = null
      private set
    private var receiver: AndroidVideoDecoder? = null
    private var target: VideoSink? = null
    private var lastPts = -1L
    val active get() = target != null

    private fun repair(current: VideoTrack) {
      if (track === current) control(
        """{"op":"keyframe","generation":${current.generation},"track":"${VideoState.label(kind)}"}""")
    }

    private fun detachDecoder() {
      target = null
      presented = null
      lastPts = -1
      receiver?.close()
      receiver = null
    }

    fun update(state: VideoState, epoch: Long) {
      val old = track
      if (!receiving || old == null || !state.matches(old)) {
        val next = if (!receiving || epoch <= 0) null else VideoTrack(id, false, state.generation, epoch, kind)
        if (old !== next) {
          track = next
          detachDecoder()
          display.replace(old, next)
        }
      }
      val current = track ?: return
      val sink = current.sink
      if (sink === target) return
      detachDecoder()
      if (sink == null) return
      target = sink
      receiver = AndroidVideoDecoder(sink.surface,
        output = { _, width, height, _ ->
          // Never infer geometry from wire metadata alone.
          if (track === current && current.sink === sink && !closed.get()) {
            val last = presented
            if (last?.track !== current || last.width != width || last.height != height)
              presented = Presented(current, width, height)
            sink.frame(width, height, false)
          }
        },
        needsIDR = { if (current.sink === sink) repair(current) })
      repair(current)
    }

    fun receive(n: Int) {
      val decoder = receiver ?: return
      val current = track ?: return
      val sink = target ?: return
      val pts = fields[2]
      val width = fields[3].toInt()
      val height = fields[4].toInt()
      val key = fields[6] == 1L
      if (fields[0] != current.generation || fields[1] != current.epoch) return
      if (n > VideoAnnexB.LIMIT || !VideoAnnexB.validSize(width, height) ||
          pts <= lastPts || (lastPts < 0 && !key)) {
        lastPts = -1
        repair(current)
        return
      }
      val bytes = ByteArray(n)
      buffer.get(bytes)
      val admitted = decoder.submit(bytes, pts, discontinuity = lastPts < 0,
        expectedWidth = width, expectedHeight = height, expectedIDR = key) {
        !closed.get() && receiving && track === current && current.sink === sink && status().matches(current)
      }
      if (!admitted) current.overloaded.set(true)
      lastPts = if (admitted) pts else -1
    }
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    if (adopted) runCatching { transport.control(handle, """{"op":"detach"}""") }
    if (!::worker.isInitialized) return
    worker.postAtFrontOfQueue {
      stopCamera()
      stopScreen()
      remoteCamera.update(VideoState.OFF, 0)
      remoteScreen.update(VideoState.OFF, 0)
      thread.quitSafely()
    }
  }
}
