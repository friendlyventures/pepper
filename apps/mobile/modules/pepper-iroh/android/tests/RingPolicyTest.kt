package com.friendlyventures.pepper.iroh

import org.json.JSONObject

// JVM, synthetic clock, opaque notification events and worker responses.
// No FCM, microphone, network, or account credentials.
fun main() {
  val start = 1_800_000_000_000L
  val expires = start + 30_000
  val event = "87ec3c19-67f2-4a70-97dd-a6945f1475a3"
  val call = "723c4023-dfc6-48e4-bb02-bb0ba2523f27"
  val registration = RingConfig("1".repeat(64), "2".repeat(64), "ring1." + "3".repeat(64), start + 86_400_000)
  fun parse(value: JSONObject) = RingConfig.parse(value.toString(), start)
  check(parse(registration.json())?.same(registration) == true)
  check(parse(registration.json().put("credential", "3".repeat(64))) == null)
  check(parse(registration.json().put("token", "extra")) == null)
  check(parse(registration.json().put("expiresAt", start)) == null)

  val inbox = RingInbox(registration)
  val peer = "a".repeat(64)
  val scope = "b".repeat(32)
  val person = JSONObject().put("peer", peer).put("scope", scope).put("name", "Jordan Lee")
  check(RingContact.directory("[$person]")[peer] == RingContact("Jordan Lee", scope))
  check(RingContact.directory("[]").isEmpty())
  check(runCatching { RingContact.directory("[$person,$person]") }.isFailure)
  person.put("scope", "../")
  check(runCatching { RingContact.directory("[$person]") }.isFailure)
  person.remove("scope")
  check(RingContact.directory("[$person]")[peer]?.name == "Jordan Lee")
  person.put("name", "é".repeat(129))
  check(runCatching { RingContact.directory("[$person]") }.isFailure)
  // A delayed invalidation for the prior installation cannot touch a
  // replacement grant. Legacy records still honor a known rotation.
  check(inbox.invalidatedBy("old"))
  val replacement = RingInbox(registration, "new")
  check(!replacement.invalidatedBy("old") && replacement.invalidatedBy("new"))
  check(inbox.present(event, expires + 1, start) == null)
  check(inbox.present(event, expires, expires) == null)
  check(inbox.present(event.uppercase(), expires, start) == null)
  val first = checkNotNull(inbox.present(event, expires, start))
  check(inbox.present(event, expires, start + 2000) === first)
  check(inbox.present(event, expires + 15, start + 2000) == null)
  check(!inbox.retire(call, expires, start) && inbox.pending === first)
  check(inbox.retire(event, expires, start))
  check(inbox.present(event, expires, start) == null)
  check(inbox.present(call, expires, start) == null) // cancellation beat the push

  fun status(state: String, id: String? = call, end: Long = expires) =
    JSONObject().put("state", state).put("callId", id ?: JSONObject.NULL).put("expiresAt", end).toString()
  val pending = RingProgress(first)
  val identified = RingProgress(first)
  check(identified.update(JSONObject(status("resolving", null)).put("peer", peer).toString(), start) > 0)
  check(identified.peer == null)
  check(identified.update(JSONObject(status("ringing")).put("peer", peer).toString(), start) > 0)
  check(identified.peer == peer)
  check(identified.update(JSONObject(status("ringing")).put("peer", "b".repeat(64)).toString(), start) == 0L)
  check(!pending.systemAnswerAllowed(first.nonce, pending.transaction, start))
  check(pending.update(status("ringing"), start + 2000) == 28_000L)
  check(pending.systemAnswerAllowed(first.nonce, pending.transaction, start + 2000))
  check(!pending.systemAnswerAllowed(call, pending.transaction, start + 2000))
  val shortened = RingProgress(first)
  shortened.update(status("ringing", end = start + 2500), start + 2000)
  check(!shortened.systemAnswerAllowed(first.nonce, pending.transaction, start + 2100))
  check(!shortened.systemAnswerAllowed(first.nonce, shortened.transaction, start + 2500))
  check(!shortened.answer(start + 2500))
  check(pending.update(status("ringing", end = expires + 2000), start + 3000) == 27_000L)
  check(pending.update(status("connected"), start + 4000) == 0L)
  check(!pending.answer(expires))
  val cold = RingProgress(first)
  check(cold.answer(start + 10))
  check(!cold.answer(start + 11))
  check(cold.update(status("answering", null), start + 20) > 0 && !cold.connected)
  check(cold.update(status("ended", null), start + 200) == 0L && !cold.connected)
  val winner = RingProgress(first)
  winner.update(status("ringing"), start)
  check(winner.answer(start))
  check(!winner.systemAnswerAllowed(first.nonce, winner.transaction, start + 1))
  check(winner.update(status("connecting", end = start + 45001), start + 1) == 45000L)
  check(winner.won && !winner.connected)
  check(winner.update(status("connected", end = start + 45001), start + 1000) > 0 && winner.connected)
  check(winner.update(status("reconnecting", end = start + 60000), start + 20000) == 40000L)
  check(winner.update(status("connected", id = event), start + 20001) == 0L)
  check(winner.update(status("connected", end = start + 90000), start + 60000) == 0L)
  println("Scoped enrollment, replay, expiry, stale answer, cold answer, sibling win and active lease passed")
}
