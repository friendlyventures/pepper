package com.friendlyventures.pepper.iroh

import java.util.concurrent.locks.LockSupport

// AudioTrack can accept several writes immediately, then block longer than
// the two-frame decoder queue. Pull on the codec clock instead. Only one
// 20 ms block lives here, including any unwritten suffix.
internal class VoicePlayout(private val clock: Clock = SystemClock) {
  interface Clock {
    fun now(): Long
    fun pause(ns: Long)
  }

  private object SystemClock : Clock {
    override fun now() = System.nanoTime()
    override fun pause(ns: Long) = LockSupport.parkNanos(ns)
  }

  private var due = clock.now()
  private var initial = true

  private fun waitUntil(deadline: Long) {
    while (true) {
      val remaining = deadline - clock.now()
      if (remaining <= 0L) return
      clock.pause(remaining)
    }
  }

  // Both sides run at 48 kHz but their callbacks are not phase locked.
  // Align once on startup. After that, retry inside the current slot,
  // keeping the next deadline fixed so delays do not accumulate.
  // A decoded silent block is valid data and needs no retry.
  inline fun next(samples: ShortArray, live: () -> Boolean, poll: (ShortArray) -> Boolean): Boolean {
    waitUntil(due)
    val now = clock.now()
    // A delayed writer can still consume both queued blocks. Beyond
    // that, restart from now rather than chasing evicted speech.
    if (now - due >= 2 * PERIOD) due = now
    if (!live()) return false
    var ready = poll(samples)
    while (!ready) {
      val retry = clock.now()
      if (retry - due >= PERIOD) break
      waitUntil(minOf(retry + PERIOD / 4, due + PERIOD))
      if (!live()) return false
      ready = poll(samples)
    }
    if (initial) {
      due = clock.now()
      initial = false
    }
    due += PERIOD
    if (!ready) samples.fill(0)
    return ready
  }

  // A full track returns zero in nonblocking mode. Preserve the offset and
  // the lease check across each retry. Propagate device errors to the owner.
  inline fun write(samples: ShortArray, live: () -> Boolean, send: (Int, Int) -> Int): Int {
    val started = clock.now()
    var offset = 0
    while (offset < samples.size && live()) {
      // Use the decoder queue freshness limit for a stalled track, too.
      // Leave the hardware watchdog untouched until a whole write succeeds.
      if (clock.now() - started >= 3 * PERIOD) return 0
      val count = send(offset, samples.size - offset)
      if (count < 0) return count
      if (count == 0) clock.pause(2_000_000L)
      offset += count
    }
    return offset
  }

  companion object {
    private const val PERIOD = 20_000_000L
  }
}
