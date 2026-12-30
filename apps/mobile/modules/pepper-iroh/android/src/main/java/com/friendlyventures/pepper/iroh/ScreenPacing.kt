package com.friendlyventures.pepper.iroh

// Preserve the selected app's aspect, including portrait screens. Prefer
// text detail, then step down to a smaller hardware format if necessary.
internal data class ScreenSize(val width: Int, val height: Int) {
  companion object {
    fun choose(w: Int, h: Int, compact: Boolean = false, supported: (Int, Int) -> Boolean): ScreenSize? {
      if (minOf(w, h) < 16) return null
      val short = if (compact) 720.0 else 1080.0
      for (edge in if (compact) listOf(1280, 960) else listOf(1920, 1600, 1280, 960)) {
        val ratio = minOf(1.0, edge.toDouble() / maxOf(w, h), short / minOf(w, h))
        for (alignment in listOf(2, 8, 16)) {
          val x = (w * ratio).toInt() / alignment * alignment
          val y = (h * ratio).toInt() / alignment * alignment
          if (minOf(x, y) >= 16 && supported(x, y)) return ScreenSize(x, y)
        }
      }
      return null
    }
  }
}

// The virtual display keeps its native size up to the wire limit. Lower
// tiers sample the same texture, so a static last image can be repaired
// after a change without restarting projection or requesting a new grant.
internal enum class ScreenTier(val fps: Int, val bitrate: Int) {
  COMPACT(15, 1_500_000),
  STANDARD(30, 5_000_000),
  FAST(60, 9_000_000);

  val bit get() = 1 shl ordinal

  fun output(source: ScreenSize, supported: (Int, Int, Int, Int) -> Boolean): ScreenSize? =
    if (this == COMPACT) ScreenSize.choose(source.width, source.height, compact = true) { w, h ->
      supported(w, h, fps, bitrate)
    } else source.takeIf { supported(it.width, it.height, fps, bitrate) }

  companion object {
    fun mask(hz: Float, supported: (ScreenTier) -> Boolean) =
      entries.fold(0) { bits, tier -> if (hz + 1 >= tier.fps && supported(tier)) bits or tier.bit else bits }
  }
}

// One picture in flight. Keep the last change in a burst even when the app
// becomes static. A receiver can request a fresh keyframe while nothing moves.
internal class ScreenPacing {
  private var busy = false
  private var dirty = false
  private var key = true
  // A resize invalidates even a picture already on the codec thread.
  // Only begin() after that job releases can claim the new geometry.
  @Volatile var hasFrame = false
    private set
  private var next = 0L

  fun change() { dirty = true }
  fun idr() { key = true }
  fun resized() {
    hasFrame = false
    dirty = false
    key = true
  }

  fun delay(now: Long): Long? {
    if (busy || (!dirty && (!key || !hasFrame))) return null
    return (next - now).coerceAtLeast(0)
  }

  fun begin(now: Long, fps: Int = 30): Boolean {
    check(delay(now) == 0L)
    next = now + 1_000_000L / fps
    busy = true
    dirty = false
    hasFrame = true
    return key.also { key = false }
  }

  fun finish(sent: Boolean) {
    busy = false
    if (!sent) key = true
  }
}
