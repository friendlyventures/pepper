package com.friendlyventures.pepper.iroh

import org.json.JSONObject

// Order is part of the voice transport's camera quality contract. Screen
// sharing has its own limits and never uses this ladder.
internal enum class CameraTier(val width: Int, val height: Int, val fps: Int, val bitrate: Int) {
  VGA(640, 480, 15, 500_000),
  HD(1280, 720, 30, 1_800_000),
  HD_FAST(1280, 720, 60, 3_200_000),
  FULL(1920, 1080, 30, 3_600_000),
  FULL_FAST(1920, 1080, 60, 6_000_000);

  val bit get() = 1 shl ordinal

  fun outputHeight(w: Int, h: Int) = if (this == VGA && w * 9 == h * 16) 360 else height

  companion object {
    // Keep one Camera2 target for the lens lifetime. Downscale only, with
    // matching aspect and real-time AVC support in both orientations.
    fun sendMask(w: Int, h: Int, durationNs: Long, normalRates: Set<Int>,
                 encode: (Int, Int, Int, Int) -> Boolean) = mask { tier ->
      val height = tier.outputHeight(w, h)
      tier.width <= w && height <= h && tier.width * h == height * w &&
        durationNs in 1..(1_000_000_000L + tier.fps - 1) / tier.fps &&
        (tier.fps in normalRates || (tier == VGA && 30 in normalRates)) &&
        encode(tier.width, height, tier.fps, tier.bitrate)
    }

    fun mask(allowed: (CameraTier) -> Boolean): Int =
      entries.fold(0) { bits, tier -> if (allowed(tier)) bits or tier.bit else bits }

    fun selected(reply: JSONObject?, mask: Int): CameraTier? {
      if (reply == null) return null
      val tier = entries.getOrNull(reply.optInt("tier", -1)) ?: return null
      return tier.takeIf {
        mask and tier.bit != 0 && reply.optInt("fps") == tier.fps &&
          reply.optInt("bitrate") == tier.bitrate
      }
    }
  }
}

// Updated on the visual worker. Feed back actual TextureView presentations,
// never decoder submissions, preview frames or a previous track's counters.
internal class CameraQuality(
  private val mode: () -> String,
  private val thermal: () -> Boolean,
  private val decode: () -> Int,
) {
  private var next = 0L
  private var sender: CallCamera? = null
  private var viewer: VideoTrack? = null
  private var generation = 0L

  fun update(now: Long, current: Long, camera: CallCamera?, remote: VideoTrack?,
             control: (String) -> JSONObject?) {
    val track = remote?.takeIf { !it.local && it.kind == 1 }
    if (sender === camera && viewer === track && generation == current && now < next) return
    sender = camera
    viewer = track
    generation = current
    if (current <= 0 || (camera == null && track == null)) return
    next = now + 500L
    val send = camera?.tiers ?: 0
    val sink = track?.sink
    val rate = sink?.refreshRate ?: 0f
    val receive = if (rate <= 0f) 0 else decode() and CameraTier.mask { rate + 1 >= it.fps }
    val busy = camera?.pressure() == true || track?.overloaded?.getAndSet(false) == true
    val request = JSONObject().put("op", "quality").put("generation", current)
      .put("mode", mode()).put("send", send).put("receive", receive)
      .put("pressure", busy || thermal()).put("presented", track?.presented ?: 0L)
    val reply = control(request.toString())
    camera?.quality(CameraTier.selected(reply, send))
  }
}
