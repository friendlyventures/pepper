package com.friendlyventures.pepper.iroh

import org.json.JSONObject

// A screen and the other participant's camera can be active together.
// Keep their presentation counters and backpressure independent.
internal class ScreenQuality(
  private val thermal: () -> Boolean,
  private val decode: () -> Int,
) {
  private var next = 0L
  private var sender: ScreenInput? = null
  private var viewer: VideoTrack? = null
  private var generation = 0L

  fun update(now: Long, current: Long, screen: ScreenInput?, remote: VideoTrack?,
             control: (String) -> JSONObject?) {
    val track = remote?.takeIf { !it.local && it.kind == 2 }
    if (sender === screen && viewer === track && generation == current && now < next) return
    sender = screen
    viewer = track
    generation = current
    if (current <= 0 || (screen == null && track == null)) return
    next = now + 500L
    val send = screen?.tiers() ?: 0
    val hz = track?.sink?.refreshRate ?: 0f
    val receive = if (hz <= 0f) 0 else decode() and ScreenTier.mask(hz) { true }
    val busy = screen?.pressure() == true || track?.overloaded?.getAndSet(false) == true
    val request = JSONObject().put("op", "screenQuality").put("generation", current)
      .put("send", send).put("receive", receive).put("pressure", busy || thermal())
      .put("presented", track?.presented ?: 0L)
    val reply = control(request.toString())
    val selection = reply?.let { result ->
      ScreenTier.entries.getOrNull(result.optInt("tier", -1))?.takeIf {
        send and it.bit != 0 && it.fps == result.optInt("fps") && it.bitrate == result.optInt("bitrate")
      }
    }
    screen?.quality(selection)
  }
}
