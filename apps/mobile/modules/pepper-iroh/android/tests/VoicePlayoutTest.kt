package com.friendlyventures.pepper.iroh

// Standalone JVM test. Compile with VoicePlayout.kt, no Android device needed.
private class Time : VoicePlayout.Clock {
  var ns = 0L
  override fun now() = ns
  override fun pause(ns: Long) { check(ns > 0); this.ns += ns }
}

fun main() {
  val time = Time()
  val output = VoicePlayout(time)
  val pcm = ShortArray(960)
  val active = { true }
  // Track accepts the first several writes immediately. Decoder is offset
  // by 7 ms. No blank blocks, no skipped speech, no duplicated suffix.
  var consumed = 0
  var attempts = 0
  repeat(50) { frame ->
    check(output.next(pcm, active) { samples ->
      if (time.ns < (frame * 20 + 7) * 1_000_000L) false else {
        for (i in samples.indices) samples[i] = (frame * samples.size + i).toShort()
        true
      }
    })
    check(time.ns in (frame * 20 + 7) * 1_000_000L..(frame * 20 + 19) * 1_000_000L)
    check(output.write(pcm, active) { at, remaining ->
      if (frame >= 4 && attempts++ % 3 == 0) 0 else {
        val count = if (frame < 4) remaining else minOf(173, remaining)
        for (i in at until at + count) check(pcm[i] == (consumed++).toShort())
        count
      }
    } == pcm.size)
  }
  check(consumed == 50 * pcm.size)
  check(!output.next(pcm, active) { false } && pcm.all { it == 0.toShort() })
  var polls = 0
  check(output.next(pcm, active) { polls++; true } && polls == 1)

  // Backpressure, teardown and hardware reset all retire the old suffix.
  var writes = 0
  check(output.write(pcm, { writes < 2 }) { _, _ -> if (writes++ == 0) 10 else 0 } == 10)
  check(writes == 2)
  check(output.write(pcm, active) { _, _ -> -6 } == -6)
  val stalled = time.ns
  check(output.write(pcm, active) { _, _ -> 0 } == 0)
  check(time.ns - stalled == 60_000_000L)
  check(output.next(pcm, active) { true })
  val resumed = time.ns
  check(output.next(pcm, active) { true } && time.ns - resumed == 20_000_000L)
  println("Paced speech, empty and silent frames, partial writes, stall recovery and lease stop passed")
}
