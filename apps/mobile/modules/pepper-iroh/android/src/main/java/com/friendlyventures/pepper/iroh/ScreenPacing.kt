package com.friendlyventures.pepper.iroh

// Preserve the selected app's aspect, including portrait screens. Prefer
// text detail, then step down to a smaller hardware format if necessary.
internal data class ScreenSize(val width: Int, val height: Int) {
  companion object {
    fun choose(w: Int, h: Int, supported: (Int, Int) -> Boolean): ScreenSize? {
      if (minOf(w, h) < 16) return null
      for (edge in listOf(1920, 1600, 1280, 960)) {
        val ratio = minOf(1.0, edge.toDouble() / maxOf(w, h), 1080.0 / minOf(w, h))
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

  fun begin(now: Long): Boolean {
    check(delay(now) == 0L)
    next = now + 33_333L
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
