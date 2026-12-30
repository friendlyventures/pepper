package com.friendlyventures.pepper.iroh

import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean

internal class VideoSink(val surface: Surface, val frame: (width: Int, height: Int, mirror: Boolean) -> Unit)
internal class VideoTrack(val id: String, val local: Boolean, val generation: Long, val epoch: Long, val kind: Int) {
  @Volatile var sink: VideoSink? = null
}

// A sink is attached only for a live epoch. Rendering is optional; hiding a
// preview never hands its surface to the next stream or account.
internal interface VideoDisplay {
  fun replace(previous: VideoTrack?, next: VideoTrack?)
}

// Bind each live track to the most recently mounted matching view. All view
// changes are on main. An old session's late close cannot detach a new one.
internal class CallVideoDisplays : VideoDisplay {
  private val main = Handler(android.os.Looper.getMainLooper())
  private val views = mutableMapOf<(VideoTrack?) -> Unit, Pair<String, Boolean>>()
  private val tracks = mutableMapOf<Boolean, VideoTrack>()

  override fun replace(previous: VideoTrack?, next: VideoTrack?) {
    previous?.sink = null
    main.post {
      val local = (next ?: previous)?.local ?: return@post
      if (next != null) tracks[local] = next
      else if (tracks[local] === previous) tracks.remove(local)
      update()
    }
  }

  fun bind(id: String, local: Boolean, render: (VideoTrack?) -> Unit) {
    if (views[render] == (id to local)) return
    views.remove(render)
    if (id.isNotEmpty()) views[render] = id to local else render(null)
    update()
  }

  private fun update() {
    val selected = views.entries.associate { (render, key) -> key to render }
    for ((render, key) in views) {
      render(tracks[key.second]?.takeIf { it.id == key.first && selected[key] === render })
    }
  }
}

internal data class VideoState(
  val generation: Long, val local: Int, val epoch: Long, val remote: Int,
  val remoteEpoch: Long, val keyframe: Boolean,
  val remoteWidth: Int = 0, val remoteHeight: Int = 0,
) {
  fun matches(track: VideoTrack) = generation == track.generation && if (track.local)
    local == track.kind && epoch == track.epoch else remote == track.kind && remoteEpoch == track.epoch

  fun map() = mapOf("ready" to (generation > 0), "generation" to generation,
    "local" to label(local), "remote" to label(remote),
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
) : VoiceVisual {
  private val thread = HandlerThread("Pepper visual")
  private lateinit var worker: Handler
  private val closed = AtomicBoolean()
  // A boolean alone cannot distinguish a rapid pause/resume while the
  // visual worker is opening a camera or waiting for source authorization.
  @Volatile private var foreground: Any? = Any()
  private val paused get() = foreground == null
  private val fields = LongArray(7)
  private val buffer by lazy { ByteBuffer.allocateDirect(VideoAnnexB.LIMIT) }
  @Volatile private var camera: CallCamera? = null
  private var screen: CallScreen? = null
  @Volatile private var local: VideoTrack? = null
  @Volatile private var remote: VideoTrack? = null
  private data class Presented(val track: VideoTrack, val width: Int, val height: Int)
  @Volatile private var presented: Presented? = null
  private var receiver: AndroidVideoDecoder? = null
  private var target: VideoSink? = null
  private var lastPts = -1L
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
    val state = VideoState(generation, VideoState.kind(s.optString("local")), s.optLong("epoch"),
      VideoState.kind(s.optString("remote")), s.optLong("remoteEpoch"), s.optBoolean("keyframe"))
    val frame = presented
    return if (frame != null && !paused && remote === frame.track && state.matches(frame.track))
      state.copy(remoteWidth = frame.width, remoteHeight = frame.height) else state
  }

  private fun source(generation: Long, value: String) =
    control("""{"op":"source","generation":$generation,"source":"$value"}""")?.optLong("epoch") ?: 0L

  fun setCamera(generation: Long, enable: Boolean, flip: Boolean, result: (Boolean) -> Unit) {
    val request = foreground
    fun current() = request != null && request === foreground && !closed.get()
    if (closed.get() || !worker.post {
        if (!enable) {
          stopCamera()
          result(true)
        } else if (!current() || screen != null || generation <= 0 || !cameraAllowed() ||
          status().generation != generation || (flip && camera == null)) result(false)
        else {
          if (flip) front = !front
          stopCamera()
          val epoch = source(generation, "camera")
          if (epoch <= 0 || !current() || !cameraAllowed()) {
            if (epoch > 0) source(generation, "off")
            result(false)
          } else {
            val track = VideoTrack(id, true, generation, epoch, 1)
            local = track
            display.replace(null, track)
            val input = capture(worker)
            camera = input
            input.start(track, front,
              valid = { local === track && current() && cameraAllowed() && status().matches(track) },
              send = { frame -> local === track && current() && transport.send(handle, track, frame) },
              interrupted = { if (local === track) stopCamera() },
              started = result)
          }
        }
      }) result(!enable)
  }

  fun share(generation: Long, create: (Handler) -> CallScreen, result: (Boolean) -> Unit) {
    if (closed.get() || !worker.post {
        if (closed.get() || generation <= 0 || local != null || status().generation != generation) {
          result(false)
          return@post
        }
        val input = runCatching { create(worker) }.getOrNull()
        if (input == null) {
          result(false)
          return@post
        }
        val epoch = if (input.authorized()) source(generation, "screen") else 0
        if (epoch <= 0 || closed.get()) {
          input.close()
          result(false)
          return@post
        }
        val track = VideoTrack(id, true, generation, epoch, 2)
        screen = input
        local = track
        input.start(
          valid = { local === track && status().matches(track) },
          send = { frame -> local === track && !closed.get() && transport.send(handle, track, frame) },
          interrupted = { if (local === track) stopScreen() },
          started = result)
      }) result(false)
  }

  fun unshare() {
    if (!closed.get()) worker.post { stopScreen() }
  }

  private fun stopScreen() {
    val track = local?.takeIf { it.kind == 2 } ?: return
    local = null
    screen?.close()
    screen = null
    source(track.generation, "off")
  }

  private fun stopCamera() {
    val track = local?.takeIf { it.kind == 1 } ?: return
    local = null
    display.replace(track, null)
    camera?.close()
    camera = null
    source(track.generation, "off")
  }

  private fun requestIDR(track: VideoTrack) {
    if (remote === track) control("""{"op":"keyframe","generation":${track.generation}}""")
  }

  private fun detachDecoder() {
    receiver?.close()
    receiver = null
    target = null
    lastPts = -1
  }

  private fun poll() {
    if (closed.get()) return
    val state = if (paused && screen == null) VideoState.OFF else status()
    local?.let {
      if (it.kind == 2) {
        if (!state.matches(it) || screen?.authorized() != true) stopScreen()
        else if (state.keyframe) screen?.requestIDR()
      } else if (paused || !state.matches(it) || !cameraAllowed()) stopCamera()
      else if (state.keyframe) camera?.requestIDR()
    }
    val current = remote
    if (paused || current == null || !state.matches(current)) {
      val next = if (paused || state.remote == 0) null else
        VideoTrack(id, false, state.generation, state.remoteEpoch, state.remote)
      if (current !== next) {
        detachDecoder()
        presented = null
        remote = next
        display.replace(current, next)
      }
    }
    remote?.let(::receive)
    if (!closed.get()) worker.postDelayed(::poll, when {
      target != null -> 10L
      local != null || remote != null -> 32L
      else -> 100L
    })
  }

  private fun receive(track: VideoTrack) {
    val sink = track.sink
    if (sink !== target) {
      detachDecoder()
      if (sink != null) {
        target = sink
        receiver = AndroidVideoDecoder(sink.surface,
          output = { _, width, height, _ ->
            // Codec output is reported only after a checked frame was handed
            // to this surface. Never infer geometry from wire metadata alone.
            if (remote === track && track.sink === sink && !closed.get()) {
              val last = presented
              if (last?.track !== track || last.width != width || last.height != height)
                presented = Presented(track, width, height)
              sink.frame(width, height, false)
            }
          },
          needsIDR = { if (track.sink === sink) requestIDR(track) })
        requestIDR(track)
      }
    }
    val decoder = receiver ?: return
    buffer.clear()
    val n = transport.read(handle, fields, buffer)
    if (n == 0) return
    val pts = fields[2]
    val width = fields[3].toInt()
    val height = fields[4].toInt()
    val key = fields[6] == 1L
    if (n !in 1..VideoAnnexB.LIMIT || fields[0] != track.generation || fields[1] != track.epoch ||
        fields[5] != track.kind.toLong() || !VideoAnnexB.validSize(width, height) ||
        pts <= lastPts || (lastPts < 0 && !key)) {
      lastPts = -1
      requestIDR(track)
      return
    }
    val bytes = ByteArray(n)
    buffer.get(bytes)
    val admitted = decoder.submit(bytes, pts, discontinuity = lastPts < 0,
      expectedWidth = width, expectedHeight = height, expectedIDR = key) {
      !closed.get() && !paused && remote === track && track.sink === sink && status().matches(track)
    }
    lastPts = if (admitted) pts else -1
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    if (adopted) runCatching { transport.control(handle, """{"op":"detach"}""") }
    if (!::worker.isInitialized) return
    worker.postAtFrontOfQueue {
      stopCamera()
      stopScreen()
      detachDecoder()
      remote?.let { display.replace(it, null) }
      remote = null
      presented = null
      thread.quitSafely()
    }
  }
}
