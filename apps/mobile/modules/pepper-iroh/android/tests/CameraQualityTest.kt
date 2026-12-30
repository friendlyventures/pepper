package com.friendlyventures.pepper.iroh

import android.graphics.SurfaceTexture
import android.view.Surface
import org.json.JSONObject

// Standalone synthetic Android test. No camera, call, audio or network.
fun main() {
  fun mask(w: Int, h: Int, ns: Long, rates: Set<Int> = setOf(30, 60), ceiling: Int = 6_000_000) =
    CameraTier.sendMask(w, h, ns, rates) { _, _, _, rate -> rate <= ceiling }
  check(mask(1920, 1080, 16_666_667) == 31)
  check(mask(1920, 1080, 16_666_667, setOf(30)) == 11)
  check(mask(1920, 1080, 33_333_334) == 11)
  check(mask(1920, 1080, 16_666_667, ceiling = 3_200_000) == 7)
  check(mask(1280, 720, 33_333_334) == 3)
  check(mask(640, 480, 33_333_334) == 1)
  check(mask(1920, 1080, 0) == 0)
  check(CameraTier.VGA.outputHeight(1280, 720) == 360)

  var mode = "auto"
  var hot = false
  val quality = CameraQuality({ mode }, { hot }, { 31 })
  var selected: CameraTier? = null
  var supported = 31
  val camera = object : CallCamera {
    override val tiers get() = supported
    override fun quality(tier: CameraTier?) { selected = tier }
    override fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
                       send: (AndroidVideoEncoder.Frame) -> Boolean, interrupted: () -> Unit,
                       started: (Boolean) -> Unit) = error("quality must not start a camera")
    override fun requestIDR() = error("unexpected IDR")
    override fun close() = error("unexpected close")
  }
  val input = SurfaceTexture(false)
  val surface = Surface(input)
  val sink = VideoSink(surface) { _, _, _ -> }
  val stale = VideoSink(surface) { _, _, _ -> }
  try {
    fun track(local: Boolean, kind: Int) = VideoTrack("call", local, 7, 1, kind).apply { this.sink = sink }
    val remote = track(false, 1)
    val output = VideoSink(surface) { _, _, _ -> }
    val screen = track(false, 2).also { it.sink = output }
    val preview = track(true, 1)
    val requests = mutableListOf<JSONObject>()
    var suggestion: CameraTier? = CameraTier.HD
    fun report(now: Long, sender: CallCamera?, target: VideoTrack?) {
      quality.update(now, 7, sender, target) { json ->
        requests.add(JSONObject(json))
        suggestion?.let {
          JSONObject().put("tier", it.ordinal).put("fps", it.fps).put("bitrate", it.bitrate)
        }
      }
    }
    report(0, null, screen)
    check(requests.isEmpty())
    report(10, camera, remote)
    check(selected == CameraTier.HD && requests.single().getInt("receive") == 0)
    preview.displayed(sink, 60f)
    screen.displayed(output, 60f)
    remote.displayed(stale, 60f)
    check(preview.presented == 0L && screen.presented == 1L && remote.presented == 0L)
    repeat(12) { remote.displayed(sink, 30f) }
    mode = "hd"
    report(450, camera, remote)
    check(requests.size == 1)
    suggestion = CameraTier.FULL_FAST
    report(510, camera, remote)
    check(selected == CameraTier.FULL_FAST)
    with(requests.last()) {
      check(getString("op") == "quality" && getString("mode") == "hd")
      check(getInt("generation") == 7 && getInt("send") == 31 && getInt("receive") == 11)
      check(getInt("presented") == 12 && !getBoolean("pressure"))
    }
    supported = 3
    report(1010, camera, remote)
    check(selected == null) // Unsupported tier on this lens.
    mode = "save"
    suggestion = CameraTier.VGA
    hot = true
    remote.sink = null
    report(1510, camera, remote)
    check(selected == CameraTier.VGA && requests.last().getBoolean("pressure"))
    check(requests.last().getInt("receive") == 0 && requests.last().getString("mode") == "save")
    suggestion = null
    report(2010, camera, remote)
    check(selected == null)
    report(2020, null, remote)
    check(requests.last().getInt("send") == 0)
    val sharing = ScreenQuality({ false }, { 7 })
    fun receive(now: Long, track: VideoTrack) {
      sharing.update(now, 7, null, track) { json ->
        requests.add(JSONObject(json))
        null
      }
    }
    requests.clear()
    receive(10, remote)
    check(requests.isEmpty())
    receive(11, screen)
    with(requests.single()) {
      check(getString("op") == "screenQuality" && !has("mode"))
      check(getInt("presented") == 1 && getInt("receive") == 7)
      check(!getBoolean("pressure"))
    }
    screen.displayed(output, 30f)
    receive(511, screen)
    check(requests.last().getInt("receive") == 3)
    screen.overloaded.set(true)
    receive(1011, screen)
    check(requests.last().getBoolean("pressure"))
    receive(1511, screen)
    check(!requests.last().getBoolean("pressure"))
    println("Camera and screen limits, feedback isolation, pressure, lens change and fallback passed")
  } finally {
    surface.release()
    input.release()
  }
}
