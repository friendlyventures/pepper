package com.friendlyventures.pepper.push

import org.json.JSONArray
import org.json.JSONObject

// Keep delivered IDs even after dismissal or preview expiry so retries stay
// quiet. The additional handoff contains only the original encrypted bytes.
internal data class AlertInbox(
  val scope: String,
  val revision: Long,
  val active: Set<String>,
  val delivered: Set<String> = emptySet(),
  val pending: Map<String, SealedPreview> = emptyMap(),
) {
  fun tag(id: String) = "messages:$scope:$id"

  // A generic alert or reaction has no cached transcript hint. Still wake
  // the open app on a new delivery or a remote read, never on a replay or
  // on the active set returned by that wake's own authenticated sync.
  fun wakesMailbox(previous: AlertInbox?, fromPush: Boolean): Boolean =
    previous?.pending.orEmpty() != pending ||
      (fromPush && previous?.scope == scope && (previous.active != active || previous.delivered != delivered))

  // Node snapshots are newest first. MessagingStyle wants oldest first and
  // uses the final message for the collapsed card and the reply action.
  fun conversation(ids: Set<String>) = active.filter { it in ids }.asReversed()

  fun encode(): String = JSONObject().put("scope", scope).put("revision", revision)
    .put("active", JSONArray(active)).put("delivered", JSONArray(delivered))
    .put("pending", JSONObject().apply {
      for ((id, preview) in pending) put(id, preview.encode())
    }).toString()

  fun prune(now: Long) = copy(pending = pending.filter { (id, preview) ->
    id in active && id in delivered && preview.live(now)
  })

  fun removedBy(next: AlertInbox): List<String> = active
    .filter { scope != next.scope || it !in next.active }.map(::tag)

  data class Posted(val tag: String, val id: Int, val group: String? = null)

  // Android owns the tray independently from SharedPreferences. A cancellation
  // can lag the saved revision, so even an equal sync must inspect actual alerts.
  fun retired(previous: AlertInbox?, posted: List<Posted>): Set<Posted> {
    val live = active.mapTo(mutableSetOf(), ::tag)
    val retired = mutableSetOf<Posted>()
    // Include enqueued children that may not yet appear in activeNotifications.
    previous?.removedBy(this)?.forEach { retired.add(Posted(it, 0)) }
    val groups = mutableSetOf<String>()
    for (alert in posted) {
      if (alert.id != 0 || !child.matches(alert.tag)) continue
      if (alert.tag !in live) retired.add(Posted(alert.tag, 0))
      else alert.group?.let { groups.add(it) }
    }
    // Cancelling a summary also cancels all its remaining children.
    for (alert in posted) {
      if (alert.id == SUMMARY && summary.matches(alert.tag) && alert.tag !in groups) retired.add(alert)
    }
    return retired
  }

  data class Update(val inbox: AlertInbox, val alertTag: String?, val hasThumbnail: Boolean = false) {
    fun remember(ciphertext: String, opened: JSONObject, now: Long): Update {
      val id = alertTag?.substringAfterLast(':') ?: return this
      val preview = SealedPreview(ciphertext, now + SealedPreview.LIFETIME)
      val hint = preview.message(opened, inbox.scope, id) ?: return this
      return copy(inbox = inbox.copy(pending = inbox.pending + (id to preview)),
        hasThumbnail = (hint["photo"] as? Map<*, *>)?.get("thumbnail") is String)
    }
  }

  companion object {
    const val SUMMARY = 1
    const val THREAD = "pepper.group."
    private val child = Regex("messages:[0-9a-f]{32}:[0-9a-f]{32}")
    private val summary = Regex(Regex.escape(THREAD) + "[0-9a-f]{64}")
    private val hex = Regex("[0-9a-f]{32}")

    private fun tags(items: JSONArray): Set<String> {
      require(items.length() <= 16)
      return (0 until items.length()).map { items.get(it) as String }.toSet().also {
        require(it.size == items.length() && it.all(hex::matches))
      }
    }

    private fun parse(json: JSONObject): AlertInbox {
      val scope = json.get("scope") as String
      require(hex.matches(scope))
      val revision = json.get("revision")
      require(revision is Int || revision is Long)
      val number = (revision as Number).toLong()
      require(number in 0..9007199254740991L)
      return AlertInbox(scope, number, tags(json.getJSONArray("active")))
    }

    fun restore(raw: String?): AlertInbox? = runCatching {
      val json = JSONObject(raw ?: return null)
      val inbox = parse(json)
      val delivered = tags(json.getJSONArray("delivered")).intersect(inbox.active)
      // Never import pending data from the network snapshot parser.
      val pending = json.optJSONObject("pending")
      inbox.copy(delivered = delivered, pending = delivered.mapNotNull { id ->
        SealedPreview.restore(pending?.optJSONObject(id))?.let { id to it }
      }.toMap())
    }.getOrNull()

    // Only authenticated node responses can bind a new scope. Late packets
    // may announce a still-unread message but never move the cursor back.
    fun update(previous: AlertInbox?, raw: String, authenticated: Boolean, message: Boolean,
               now: Long = System.currentTimeMillis()): Update? = runCatching {
      val json = JSONObject(raw)
      val incoming = parse(json)
      require(json.has("id") == message)
      val id = if (message) (json.get("id") as String).also { require(it in incoming.active) } else null
      val current = previous?.takeIf { it.scope == incoming.scope }
      val next = when {
        current == null -> incoming.also { require(authenticated) }
        incoming.revision > current.revision ->
          incoming.copy(delivered = current.delivered.intersect(incoming.active), pending = current.pending)
        else -> current
      }.prune(now)
      if (id != null && id in next.active && id !in next.delivered) {
        Update(next.copy(delivered = next.delivered + id), next.tag(id))
      } else Update(next, null)
    }.getOrNull()
  }
}
