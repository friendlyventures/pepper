package com.friendlyventures.pepper.iroh

internal interface GroupTransport {
  fun create(): Long
  fun offer(handle: Long, slot: Int, edge: ByteArray, caller: Boolean): ByteArray?
  fun connect(handle: Long, slot: Int, edge: ByteArray, remote: ByteArray): Boolean
  fun admit(handle: Long, first: ByteArray?, second: ByteArray?): Boolean
  fun alive(handle: Long, slot: Int, edge: ByteArray): Boolean
  fun revoke(handle: Long, slot: Int, edge: ByteArray): Boolean
  fun mute(handle: Long, muted: Boolean): Boolean
  fun close(handle: Long)
}

internal object GroupNative : GroupTransport {
  external override fun create(): Long
  external override fun offer(handle: Long, slot: Int, edge: ByteArray, caller: Boolean): ByteArray?
  external override fun connect(handle: Long, slot: Int, edge: ByteArray, remote: ByteArray): Boolean
  external override fun admit(handle: Long, first: ByteArray?, second: ByteArray?): Boolean
  external override fun alive(handle: Long, slot: Int, edge: ByteArray): Boolean
  external override fun revoke(handle: Long, slot: Int, edge: ByteArray): Boolean
  external override fun mute(handle: Long, muted: Boolean): Boolean
  external override fun close(handle: Long)
  external fun capture(handle: Long, input: ShortArray)
  external fun playout(handle: Long, output: ShortArray): Boolean
}

private val uuid4 = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")

// Each slot is fixed for the life of its edge, independent of participant
// order. Only offer and connect block on the network. They hold no state
// locks, so two peers can connect in parallel and both can be cancelled.
internal class GroupSession(
  private val voice: VoiceSession,
  private val transport: GroupTransport,
  private val audio: (Long, CallLease, () -> Unit) -> VoiceAudio,
) {
  private enum class Phase { OPENING, OFFERED, CONNECTING, CONNECTED, ADMITTED }

  private class Edge(val id: String) {
    val bytes = id.encodeToByteArray()
    var phase = Phase.OPENING
  }

  private class Group(val lease: CallLease, val handle: Long) {
    val slots = arrayOfNulls<Edge>(2)
    val seen = mutableMapOf<String, Int>()
    var explicitMute: Boolean? = null
    var renewed = false
    var io: VoiceAudio? = null
    var starting = false
  }

  private var current: Group? = null

  @Synchronized
  fun open(id: String): Boolean {
    if (current != null || !uuid4.matches(id)) return false
    val lease = voice.claimGroup(id) ?: return false
    try {
      // Bound abandoned setup even before the first authenticated response.
      if (!lease.renew(45_000.0)) return false
      val handle = transport.create()
      if (handle == 0L) return false
      current = Group(lease, handle)
      return true
    } finally {
      if (current == null) voice.releaseGroup(lease)
    }
  }

  // An expiry ends the whole session, including unadmitted handshakes.
  // Renewing after expiry cannot bring the microphone back.
  @Synchronized
  fun checkDeadline(): Long? {
    val g = current ?: return null
    if (!voice.groupAuthorized(g.lease)) {
      stop(g)
      return null
    }
    return g.lease.remaining().coerceIn(1L, 1000L)
  }

  @Synchronized
  fun renew(id: String, ms: Double): Boolean {
    val g = current?.takeIf { it.lease.id == id } ?: return false
    if (!voice.groupAuthorized(g.lease) || !g.lease.renew(ms)) {
      stop(g)
      return false
    }
    g.renewed = true
    return true
  }

  private fun active(id: String) = current?.takeIf {
    it.lease.id == id && it.renewed && voice.groupAuthorized(it.lease)
  }

  fun offer(id: String, slot: Int, edge: String, caller: Boolean): String {
    if (slot !in 1..2 || !uuid4.matches(edge) || edge == id) return ""
    val leg = Edge(edge)
    val g = synchronized(this) {
      val group = active(id) ?: return ""
      if (group.slots[slot - 1] != null || group.seen.size >= 64 || edge in group.seen) return ""
      group.seen[edge] = slot
      group.slots[slot - 1] = leg
      group
    }
    val result = transport.offer(g.handle, slot, leg.bytes, caller)
    return synchronized(this) {
      if (active(id) !== g || g.slots[slot - 1] !== leg || result == null || result.size !in 1..1024) {
        // Revoke may have won before this worker even entered Rust.
        transport.revoke(g.handle, slot, leg.bytes)
        if (g.slots[slot - 1] === leg) g.slots[slot - 1] = null
        ""
      } else {
        leg.phase = Phase.OFFERED
        result.decodeToString()
      }
    }
  }

  fun connect(id: String, slot: Int, edge: String, remote: String): Boolean {
    if (slot !in 1..2 || remote.length !in 1..1024 || '\u0000' in remote) return false
    val bytes = remote.encodeToByteArray()
    if (bytes.size > 1024) return false
    val g: Group
    val leg: Edge
    synchronized(this) {
      g = active(id) ?: return false
      leg = g.slots[slot - 1] ?: return false
      if (leg.id != edge || leg.phase != Phase.OFFERED) return false
      leg.phase = Phase.CONNECTING
    }
    val ok = transport.connect(g.handle, slot, leg.bytes, bytes)
    return synchronized(this) {
      if (!ok || active(id) !== g || g.slots[slot - 1] !== leg) {
        transport.revoke(g.handle, slot, leg.bytes)
        if (g.slots[slot - 1] === leg) g.slots[slot - 1] = null
        false
      } else {
        leg.phase = Phase.CONNECTED
        true
      }
    }
  }

  fun admit(id: String, first: String, second: String, muted: Boolean): Boolean {
    val g: Group
    lateinit var io: VoiceAudio
    synchronized(this) {
      g = active(id) ?: return false
      if (g.starting || (first.isEmpty() && second.isEmpty())) return false
      val (a, b) = g.slots
      if (a?.id.orEmpty() != first || b?.id.orEmpty() != second ||
          g.slots.any { it != null && it.phase != Phase.CONNECTED && it.phase != Phase.ADMITTED }) return false
      // Admission runs on another worker. Once the user has toggled mute,
      // a delayed admission snapshot must never override that preference.
      val silent = g.explicitMute ?: muted
      if (silent && !transport.mute(g.handle, true)) return false
      if (!transport.admit(g.handle, a?.bytes, b?.bytes)) return false
      if (!silent && !transport.mute(g.handle, false)) {
        stop(g)
        return false
      }
      g.lease.muted = silent
      g.slots.forEach { it?.phase = Phase.ADMITTED }
      if (g.io != null) return true
      try {
        io = audio(g.handle, g.lease) { interrupted(g, io) }
      } catch (_: RuntimeException) {
        stop(g)
        return false
      }
      g.io = io
      g.starting = true
    }
    val started = try { io.start() } catch (_: RuntimeException) { false }
    return synchronized(this) {
      if (current !== g || g.io !== io) return false
      g.starting = false
      if (started && active(id) === g) true else {
        stop(g)
        false
      }
    }
  }

  @Synchronized
  fun alive(id: String, slot: Int, edge: String): Boolean {
    val g = active(id) ?: return false
    val leg = g.slots.getOrNull(slot - 1) ?: return false
    return leg.id == edge && transport.alive(g.handle, slot, leg.bytes)
  }

  @Synchronized
  fun mute(id: String, muted: Boolean): Boolean {
    val g = current?.takeIf { it.lease.id == id && voice.groupAuthorized(it.lease) } ?: return false
    if (!transport.mute(g.handle, muted)) return false
    g.explicitMute = muted
    g.lease.muted = muted
    return true
  }

  @Synchronized
  fun revoke(id: String, slot: Int, edge: String): Boolean {
    val g = current?.takeIf { it.lease.id == id } ?: return false
    if (slot !in 1..2 || !uuid4.matches(edge) || edge == id) return false
    val leg = g.slots[slot - 1]
    if (leg == null) {
      // Revoke can reach the worker before the corresponding offer.
      g.seen[edge]?.let { return it == slot }
      if (g.seen.size >= 64) return false
      g.seen[edge] = slot
      return true
    }
    if (leg.id != edge) return false
    g.slots[slot - 1] = null
    if (!transport.revoke(g.handle, slot, leg.bytes) && leg.phase == Phase.ADMITTED) {
      stop(g)
      return false
    }
    if (g.slots.none { it?.phase == Phase.ADMITTED }) {
      val io = g.io
      g.io = null
      g.starting = false
      io?.close()
    }
    return true
  }

  @Synchronized
  private fun interrupted(g: Group, io: VoiceAudio) {
    if (current === g && g.io === io) stop(g)
  }

  @Synchronized
  fun close(id: String? = null): Boolean {
    val g = current ?: return true
    if (id != null && id != g.lease.id) return false
    stop(g)
    return true
  }

  private fun stop(g: Group) {
    current = null
    g.lease.finish()
    try {
      transport.close(g.handle)
      g.io?.close()
    } finally {
      voice.releaseGroup(g.lease)
    }
  }
}
