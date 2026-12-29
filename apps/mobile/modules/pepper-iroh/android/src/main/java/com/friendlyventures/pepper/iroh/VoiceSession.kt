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
  external fun playout(handle: Long, output: ShortArray)
}

internal interface VoiceAudio {
  fun start(): Boolean
  fun close()
}

// Permission is a one-shot intent. A ringing invite or a snapshot restored
// after process death cannot authorize a microphone or even create an offer.
internal class VoiceSession(
  private val transport: VoiceTransport,
  private val authorized: () -> Boolean,
  private val now: () -> Long,
  private val audio: (Long, () -> Unit) -> VoiceAudio,
) {
  private enum class Phase { OPENING, OFFERED, PROBING, PENDING, DIRECT, OBSERVED, CONNECTING, RUNNING }

  private class Call(val id: String, val handle: Long) {
    var phase = Phase.OPENING
    var home: String? = null
    var io: VoiceAudio? = null
  }

  private var current: Call? = null
  private var consentUntil = 0L
  private var closing = false
  private var destroyed = false

  @Synchronized
  fun consent(): Boolean {
    if (destroyed || closing || current != null || !authorized()) return false
    consentUntil = now() + 60_000
    return true
  }

  // Network operations run on IO workers, outside the state lock. Closing
  // removes the Rust handle immediately and cancels any pending operation.
  fun open(id: String, caller: Boolean): String {
    val call = synchronized(this) {
      check(!destroyed && current == null && now() < consentUntil && authorized())
      consentUntil = 0
      require(id.length == 36 && '\u0000' !in id)
      val handle = transport.create(id.encodeToByteArray(), caller)
      check(handle != 0L)
      Call(id, handle).also { current = it }
    }
    try {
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

  // Home leases share the accepted call handle even while direct setup is pending.
  // Rust owns route selection. Only connect() may start audio.
  fun home(id: String, json: String): String {
    if (json.length !in 1..4096 || '\u0000' in json) return ""
    val payload = json.encodeToByteArray()
    if (payload.size > 4096) return ""
    val call = synchronized(this) {
      val c = current ?: return ""
      if (c.id != id || c.phase == Phase.OPENING || !authorized()) return ""
      c
    }
    val reply = transport.home(call.handle, payload) ?: return ""
    return synchronized(this) {
      if (current === call && authorized()) reply.decodeToString() else ""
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
      if (!authorized() || !validOffer(remote) ||
          !transport.connect(call.handle, remote.encodeToByteArray(), observed)) return false
      val io = synchronized(this) {
        if (current !== call || !authorized() || !transport.mute(call.handle, muted)) return false
        audio(call.handle) { stop(call) }.also { call.io = it }
      }
      if (!io.start()) return false
      synchronized(this) {
        if (current !== call || !authorized()) return false
        call.phase = Phase.RUNNING
      }
      return true
    } finally {
      if (synchronized(this) { call.phase != Phase.RUNNING }) stop(call)
    }
  }

  @Synchronized
  fun mute(id: String, muted: Boolean): Boolean {
    val call = current ?: return false
    return call.id == id && call.phase == Phase.RUNNING && transport.mute(call.handle, muted)
  }

  @Synchronized
  fun alive(id: String): Boolean {
    val call = checkNotNull(current)
    check(call.id == id && call.phase == Phase.RUNNING)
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
      transport.close(call.handle)
    }
    // Release focus and restore the old audio mode before a new call can
    // acquire them. Keep the session lock free while waiting on the device.
    try {
      call.io?.close()
    } finally {
      synchronized(this) { closing = false }
    }
  }
}
