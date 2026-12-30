package com.friendlyventures.pepper.iroh

internal interface VoiceTransport {
  fun create(id: ByteArray, caller: Boolean): Long
  fun offer(handle: Long): ByteArray?
  fun home(handle: Long, json: ByteArray): ByteArray?
  fun probe(handle: Long, paired: ByteArray, home: ByteArray): Boolean
  fun confirm(handle: Long, paired: ByteArray, report: ByteArray): ByteArray?
  fun connect(handle: Long, remote: ByteArray, observed: Boolean): Boolean
  fun alive(handle: Long): Boolean
  fun mute(handle: Long, muted: Boolean): Boolean
  fun close(handle: Long)
}

internal object VoiceNative : VoiceTransport {
  external fun video(handle: Long, json: ByteArray): ByteArray?
  external fun videoSend(handle: Long, generation: Long, epoch: Long, pts: Long, width: Int,
                         height: Int, kind: Int, idr: Boolean, bytes: ByteArray): Boolean
  external fun videoRead(handle: Long, fields: LongArray, target: java.nio.ByteBuffer): Int
  external override fun create(id: ByteArray, caller: Boolean): Long
  external override fun offer(handle: Long): ByteArray?
  external override fun home(handle: Long, json: ByteArray): ByteArray?
  external override fun probe(handle: Long, paired: ByteArray, home: ByteArray): Boolean
  external override fun confirm(handle: Long, paired: ByteArray, report: ByteArray): ByteArray?
  external override fun connect(handle: Long, remote: ByteArray, observed: Boolean): Boolean
  external override fun alive(handle: Long): Boolean
  external override fun mute(handle: Long, muted: Boolean): Boolean
  external override fun close(handle: Long)
  external fun capture(handle: Long, input: ShortArray)
  external fun playout(handle: Long, output: ShortArray): Boolean
}

internal interface VoiceAudio {
  fun start(): Boolean
  fun close()
}

internal interface VoiceVisual : AutoCloseable {
  fun enable(): Boolean
  fun start()
}

// A lease belongs to one immutable native call. It is never persisted.
// Legacy foreground-only calls have no deadline until the first renewal.
internal class CallLease(val id: String, private val now: () -> Long, val outgoing: Boolean = false) {
  @Volatile private var until = Long.MAX_VALUE
  @Volatile var muted = true
  @Volatile var running = false
  @Volatile var notified = false
  val armed get() = until != Long.MAX_VALUE
  fun valid() = now() < until
  fun remaining() = (until - now()).coerceAtLeast(0L)
  fun retained() = running && notified && armed && valid()

  // Serialized under VoiceSession's state lock.
  fun renew(ms: Double): Boolean {
    val at = now()
    if (at >= until || !ms.isFinite() || ms < 1) return false
    until = at + ms.toLong().coerceAtMost(45_000L)
    return true
  }

  fun finish() { until = 0; running = false; notified = false }
}

// Permission is a one-shot intent. A ringing invite or a snapshot restored
// after process death cannot authorize a microphone or even create an offer.
internal class VoiceSession(
  private val transport: VoiceTransport,
  private val authorized: () -> Boolean,
  private val now: () -> Long,
  private val retired: (CallLease) -> Unit = {},
  private val audio: (Long, CallLease, () -> Unit) -> VoiceAudio,
) {
  private enum class Phase { OPENING, OFFERED, PROBING, PENDING, DIRECT, OBSERVED, CONNECTING, RUNNING }

  private class Call(val id: String, val handle: Long, val lease: CallLease) {
    var phase = Phase.OPENING
    var home: String? = null
    var io: VoiceAudio? = null
    var visual: VoiceVisual? = null
    var adopted = false
  }

  private var current: Call? = null
  private var group: CallLease? = null
  private var consentUntil = 0L
  private var closing = false
  private var destroyed = false

  @Synchronized
  fun consent(): Boolean {
    if (destroyed || closing || current != null || group != null || !authorized()) return false
    consentUntil = now() + 60_000
    return true
  }

  // A group occupies the same one-shot permission and audio device as
  // a 1:1 call, but it cannot acquire a background service or home route.
  @Synchronized
  fun claimGroup(id: String): CallLease? {
    if (destroyed || closing || current != null || group != null ||
        now() >= consentUntil || !authorized()) return null
    consentUntil = 0
    return CallLease(id, now).also { group = it }
  }

  @Synchronized
  fun groupAuthorized(lease: CallLease) =
    group === lease && !destroyed && lease.valid() && authorized()

  @Synchronized
  fun releaseGroup(lease: CallLease) {
    if (group === lease) group = null
  }

  // Network operations run on IO workers, outside the state lock. Closing
  // removes the Rust handle immediately and cancels any pending operation.
  fun open(id: String, caller: Boolean, visual: ((Long) -> VoiceVisual)? = null): String {
    val call = synchronized(this) {
      check(!destroyed && current == null && group == null && now() < consentUntil && authorized())
      consentUntil = 0
      require(id.length == 36 && '\u0000' !in id)
      val handle = transport.create(id.encodeToByteArray(), caller)
      check(handle != 0L)
      Call(id, handle, CallLease(id, now, caller)).also { current = it }
    }
    try {
      if (visual != null) synchronized(this) {
        check(current === call)
        val media = visual(call.handle)
        call.visual = media
        check(media.enable())
      }
      val offer = checkNotNull(transport.offer(call.handle)).decodeToString()
      synchronized(this) {
        check(current === call && authorized())
        call.phase = Phase.OFFERED
      }
      return offer
    } catch (e: Exception) {
      stop(call)
      throw e
    }
  }

  @Synchronized
  fun lease(id: String? = null): CallLease? =
    current?.takeIf { (id == null || it.id == id) && it.phase != Phase.OPENING }?.lease

  fun renew(id: String, ms: Double): CallLease? {
    val call = synchronized(this) {
      val call = current ?: return null
      if (call.id != id || call.phase == Phase.OPENING) return null
      if (call.lease.renew(ms)) return call.lease
      call
    }
    stop(call)
    return null
  }

  fun interrupt(lease: CallLease) {
    synchronized(this) { current?.takeIf { it.lease === lease } }?.let(::stop)
  }

  private fun permitted(call: Call) =
    call.lease.valid() && (authorized() || call.lease.retained())

  // Home leases share the accepted call handle even while direct setup is pending.
  // Rust owns route selection. Only connect() may start audio.
  fun home(id: String, json: String): String {
    if (json.length !in 1..4096 || '\u0000' in json) return ""
    val payload = json.encodeToByteArray()
    if (payload.size > 4096) return ""
    val call = synchronized(this) {
      val c = current ?: return ""
      if (c.id != id || c.phase == Phase.OPENING || !permitted(c)) return ""
      c
    }
    val reply = transport.home(call.handle, payload) ?: return ""
    return synchronized(this) {
      if (current === call && permitted(call)) reply.decodeToString() else ""
    }
  }

  private fun validOffer(value: String) = value.length in 1..1024 && '\u0000' !in value

  // The paired ID comes from the local account, independently of the
  // authenticated home offer. Rust checks both and probes on this call's socket.
  fun probe(id: String, paired: String, homeOffer: String): Boolean {
    if (paired.length != 64 || paired.any { it !in '0'..'9' && it !in 'a'..'f' } ||
        !validOffer(homeOffer)) return false
    val call = synchronized(this) {
      val c = current ?: return false
      if (c.id != id || c.phase != Phase.OFFERED || !authorized()) return false
      c.home = paired
      c.phase = Phase.PROBING
      c
    }
    val ok = transport.probe(call.handle, paired.encodeToByteArray(), homeOffer.encodeToByteArray())
    return synchronized(this) {
      if (current !== call) return false
      call.phase = if (ok && authorized()) Phase.PENDING else Phase.DIRECT
      call.phase == Phase.PENDING
    }
  }

  // A report is single-use. Missing or rejected proof leaves ordinary
  // direct dialing available, without granting observed dialing or audio.
  @Synchronized
  fun confirm(id: String, paired: String, report: String): String {
    val call = current ?: return ""
    if (call.id != id || call.phase != Phase.PENDING || call.home != paired || !authorized()) return ""
    call.phase = Phase.DIRECT
    if (!validOffer(report)) return ""
    val revised = transport.confirm(call.handle, paired.encodeToByteArray(), report.encodeToByteArray())
      ?.decodeToString() ?: return ""
    if (!validOffer(revised)) return ""
    call.phase = Phase.OBSERVED
    return revised
  }

  fun connect(id: String, remote: String, muted: Boolean, observed: Boolean = false): Boolean {
    val call = synchronized(this) {
      val c = current ?: return false
      if (c.id != id) return false
      when (c.phase) {
        Phase.OBSERVED -> Unit
        Phase.DIRECT, Phase.OFFERED, Phase.PENDING -> if (observed) return false
        else -> return false
      }
      c.phase = Phase.CONNECTING
      c
    }
    try {
      if (!authorized() || !call.lease.valid() || !validOffer(remote) ||
          !transport.connect(call.handle, remote.encodeToByteArray(), observed)) return false
      val io = synchronized(this) {
        if (current !== call || !authorized() || !call.lease.valid() ||
            !transport.mute(call.handle, muted)) return false
        call.lease.muted = muted
        audio(call.handle, call.lease) { stop(call) }.also { call.io = it }
      }
      if (!io.start()) return false
      synchronized(this) {
        if (current !== call || !authorized() || !call.lease.valid()) return false
        call.visual?.start()
        call.lease.running = true
        call.phase = Phase.RUNNING
      }
      return true
    } finally {
      if (synchronized(this) { call.phase != Phase.RUNNING }) stop(call)
    }
  }

  @Synchronized
  fun visual(id: String): VoiceVisual? =
    current?.takeIf { it.id == id && it.phase == Phase.RUNNING }?.visual

  // Attach to this exact caller's existing transport, without consuming
  // another permission grant or reopening either audio stream.
  @Synchronized
  fun adoptVisual(id: String, open: (Long) -> VoiceVisual?): Boolean {
    val call = current ?: return false
    if (call.id != id || !call.lease.outgoing || !call.lease.valid() ||
        call.phase != Phase.RUNNING || !authorized()) return false
    if (call.visual != null) return true
    call.visual = open(call.handle) ?: return false
    call.adopted = true
    return true
  }

  @Synchronized
  fun detachVisual(id: String): VoiceVisual? {
    val call = current?.takeIf { it.id == id && it.adopted } ?: return null
    val video = call.visual ?: return null
    call.visual = null
    call.adopted = false
    video.close()
    return video
  }

  @Synchronized
  fun mute(id: String, muted: Boolean): Boolean {
    val call = current ?: return false
    if (call.id != id || call.phase != Phase.RUNNING || !call.lease.valid() ||
        !transport.mute(call.handle, muted)) return false
    call.lease.muted = muted
    return true
  }

  @Synchronized
  fun alive(id: String): Boolean {
    val call = checkNotNull(current)
    check(call.id == id && call.phase == Phase.RUNNING && call.lease.valid())
    // A local interruption rejects the promise. Only a transport gap
    // resolves false, so JS can wait for a direct path to recover.
    return transport.alive(call.handle)
  }

  fun close(id: String) {
    synchronized(this) {
      // The close worker can run before a queued open gets a handle.
      if (current == null) consentUntil = 0
      current?.takeIf { it.id == id }
    }?.let(::stop)
  }

  fun suspendAudio(destroy: Boolean = false) {
    synchronized(this) {
      if (destroy) destroyed = true
      consentUntil = 0
      current
    }?.let(::stop)
  }

  private fun stop(call: Call) {
    synchronized(this) {
      if (current !== call) return
      current = null
      closing = true
      call.lease.finish()
      call.visual?.close()
      transport.close(call.handle)
    }
    // Release focus and restore the old audio mode before a new call can
    // acquire them. Keep the session lock free while waiting on the device.
    try {
      retired(call.lease)
      call.io?.close()
    } finally {
      synchronized(this) { closing = false }
    }
  }
}
