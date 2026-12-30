package com.friendlyventures.pepper.iroh

import org.json.JSONObject
import org.json.JSONArray
import java.util.UUID

private val hex = Regex("[0-9a-f]{64}")
private val inboxScope = Regex("[0-9a-f]{32}")

internal data class RingContact(val name: String, val scope: String?) {
  companion object {
    // The push packet never supplies a peer, display name or photo path.
    fun directory(json: String): Map<String, RingContact> {
      require(json.length <= 2_100_000)
      val rows = JSONArray(json)
      require(rows.length() <= 4096)
      return buildMap {
        repeat(rows.length()) { i ->
          val row = rows.getJSONObject(i)
          val peer = row.get("peer") as String
          val name = (row.get("name") as String).trim()
          val scope = if (row.isNull("scope")) null else row.get("scope") as String
          require(hex.matches(peer) && peer !in this && (scope == null || inboxScope.matches(scope)))
          require(name.isNotBlank() && name.encodeToByteArray().size <= 256)
          require(name.none { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' })
          put(peer, RingContact(name, scope))
        }
      }
    }
  }
}
private val uuid = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")

// Only the dedicated, device-bound ring capability survives process death.
// Never persist the paired device token or turn a push into a call decision.
internal class RingConfig(val pairing: String, val owner: String, val credential: String, val expires: Long) {
  fun json(): JSONObject = JSONObject().put("pairing", pairing).put("owner", owner)
    .put("credential", credential).put("expiresAt", expires)

  fun same(other: RingConfig) =
    pairing == other.pairing && owner == other.owner && credential == other.credential

  companion object {
    fun parse(json: String, now: Long): RingConfig? = runCatching {
      require(json.length <= 512)
      val value = JSONObject(json)
      val identity = value.get("pairing") as String
      val home = value.get("owner") as String
      val token = value.get("credential") as String
      val until = value.get("expiresAt") as Long
      require(value.length() == 4 && hex.matches(identity) && hex.matches(home) &&
        token.startsWith("ring1.") && hex.matches(token.drop(6)) &&
        until > now && until <= now + 30L * 86400000)
      RingConfig(identity, home, token, until)
    }.getOrNull()
  }
}

internal class Invitation(val event: String, val expires: Long, val nonce: String = UUID.randomUUID().toString()) {
  // Federation permits five seconds of clock skew. Keep the exact sender
  // deadline for authentication. Rust caps its local ringing lease at 30s.
  fun valid(now: Long) = uuid.matches(event) && uuid.matches(nonce) && expires > now && expires <= now + 35000
  fun matches(id: String, deadline: Long) = event == id && expires == deadline
}

// Persist just one actionable invitation and recent terminal events. OS
// notification actions are bound to a fresh nonce, never to the last caller.
internal class RingInbox(var config: RingConfig, var installation: String? = null) {
  fun invalidatedBy(previous: String?) = installation == null || previous == null || previous == installation
  var pending: Invitation? = null
  // A redial may overtake its predecessor's stop. It cannot be answered
  // until the old session closes and the node confirms the new event.
  var waiting: Invitation? = null
  val stopped = mutableMapOf<String, Long>()

  fun present(event: String, expires: Long, now: Long, active: Boolean = false): Invitation? {
    prune(now)
    val incoming = Invitation(event, expires)
    if (!incoming.valid(now) || now >= config.expires || event in stopped) return null
    val old = pending
    val queued = waiting
    if (old?.event == event) return old.takeIf { it.expires == expires && (active || queued == null) }
    if (old != null && expires <= old.expires) return null
    if (queued != null && !queued.matches(event, expires) &&
      (queued.event == event || expires <= queued.expires)) return null
    val selected = queued?.takeIf { it.matches(event, expires) } ?: incoming
    if (active) {
      waiting = selected
    } else {
      // After process death no session owns the persisted notification.
      if (old != null) retire(old.event, old.expires, now)
      pending = selected
      waiting = null
    }
    return selected
  }

  fun retire(event: String, expires: Long, now: Long): Boolean {
    prune(now)
    if (!Invitation(event, expires).valid(now)) return false
    val match = pending?.matches(event, expires) == true
    if (match) pending = null
    if (waiting?.matches(event, expires) == true) waiting = null
    if (stopped.size < 64) stopped[event] = maxOf(stopped[event] ?: 0, expires)
    return match
  }

  fun prune(now: Long) {
    if (pending?.valid(now) == false) pending = null
    if (waiting?.valid(now) == false) waiting = null
    stopped.entries.removeAll { it.value <= now }
  }
}

// A cold answer can restore an invitation, never an earlier media session.
// A status transition alone cannot authorize capture without the user's tap.
internal class RingProgress(val invitation: Invitation) {
  // The notification nonce can survive process death. Telecom callbacks
  // belong exclusively to this in-memory instance of the ring.
  val transaction = UUID.randomUUID().toString()
  var state = "resolving"
    private set
  var callId: String? = null
    private set
  var peer: String? = null
    private set
  private var deadline = invitation.expires
  val ringDeadline get() = deadline
  var answered = false
    private set
  val connected get() = state == "connected" || state == "reconnecting"
  val won get() = connected || state == "connecting"
  fun systemAnswerAllowed(nonce: String, token: String, now: Long) = !answered && state == "ringing" &&
    token == transaction && nonce == invitation.nonce && now < deadline && invitation.valid(now)
  fun answer(now: Long): Boolean {
    if (answered || now >= deadline || !invitation.valid(now) || won) return false
    answered = true
    return true
  }

  // Never extend the initial 30s with duplicate deliveries. After acceptance,
  // only the authenticated worker's live, bounded lease can retain the mic.
  fun update(json: String, now: Long): Long {
    if (now >= deadline) return 0
    val value = JSONObject(json)
    val next = value.get("state") as String
    if (next == "ended") return 0
    val id = value.opt("callId") as? String
    if (callId != null && id != callId || id != null && !uuid.matches(id)) return 0
    if (next != "resolving" && next != "answering" && id == null) return 0
    if (id != null) {
      val authenticated = value.opt("peer") as? String
      if (authenticated != null && hex.matches(authenticated)) {
        if (peer != null && peer != authenticated) return 0
        peer = authenticated
      }
    }
    val expires = value.get("expiresAt") as Long
    when (next) {
      "resolving", "ringing", "answering" -> {
        if (won || next == "answering" && !answered) return 0
        deadline = minOf(deadline, expires)
      }
      "connecting", "connected", "reconnecting" -> {
        if (!answered || expires > now + 45000) return 0
        deadline = expires
      }
      else -> return 0
    }
    callId = id
    state = next
    return (deadline - now).coerceIn(0, 45000)
  }
}
