package com.friendlyventures.pepper.push

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AlertInboxTest {
  private val scope = "1".repeat(32)
  private val first = "a".repeat(32)
  private val second = "b".repeat(32)
  private fun payload(revision: Long, active: List<String>, id: String? = null, device: String = scope) =
    JSONObject().put("scope", device).put("revision", revision).put("active", JSONArray(active)).put("id", id).toString()

  private val sender = "a".repeat(64)
  private val message = "b2be5950-54e1-49f9-8c01-1d99d96ba1ab"
  private val sealed = "A".repeat(120)
  private val now = 1700000000000L

  @Test fun genericDeliveryAndReadsWakeTheMailboxOnceWithoutAStoredPreview() {
    // A push may be the first sign of a change, or sync may have learned
    // the same active set first. Two real alerts can share one revision.
    val active = listOf(second, first)
    val pinned = AlertInbox(scope, 1, emptySet())
    val firstPush = AlertInbox.update(pinned, payload(2, active, first), false, true)!!.inbox
    assertTrue(firstPush.pending.isEmpty())
    assertTrue(firstPush.wakesMailbox(pinned, fromPush = true))
    val secondPush = AlertInbox.update(firstPush, payload(2, active, second), false, true)!!.inbox
    assertTrue(secondPush.wakesMailbox(firstPush, fromPush = true))
    val restored = AlertInbox.restore(secondPush.encode())!!
    val duplicate = AlertInbox.update(restored, payload(2, active, first), false, true)!!.inbox
    assertFalse(duplicate.wakesMailbox(restored, fromPush = true))
    val read = AlertInbox.update(restored, payload(3, listOf(second)), false, false)!!.inbox
    assertTrue(read.wakesMailbox(restored, fromPush = true))
    assertFalse(read.wakesMailbox(restored, fromPush = false))
    val late = AlertInbox.update(read, payload(2, active, first), false, true)!!.inbox
    assertFalse(late.wakesMailbox(read, fromPush = true))
    assertNull(AlertInbox.update(null, payload(2, active, first), false, true))
    assertNull(AlertInbox.update(read, payload(4, active, first, "2".repeat(32)), false, true))
  }

  private fun opened(tag: String = first, device: String = scope) =
    JSONObject().put("senderId", sender).put("body", "Hello world").put("message",
      JSONObject().put("scope", device).put("tag", tag).put("entry", 99)
        .put("id", message).put("createdAt", now - 7))

  @Test fun photoFrameSurvivesColdOpenWithoutTrustingOptionalData() {
    val photo = JSONObject().put("width", 1200).put("height", 1600).put("captioned", true)
      .put("thumbnail", "not a jpeg").put("url", "https://example.invalid/")
    val push = opened()
    push.getJSONObject("message").put("photo", photo)
    val update = AlertInbox.update(AlertInbox(scope, 0, emptySet()), payload(1, listOf(first), first),
      false, true, now)!!.remember(sealed, push, now)
    assertFalse(update.hasThumbnail)
    val saved = update.inbox.encode()
    assertFalse(saved.contains("photo"))
    val preview = AlertInbox.restore(saved)!!.pending.getValue(first)
    assertEquals(mapOf("width" to 1200, "height" to 1600, "captioned" to true),
      preview.message(push, scope, first)!!["photo"])
    assertNull(preview.message(push, scope, second))
    photo.remove("captioned")
    photo.remove("thumbnail")
    assertEquals(mapOf("width" to 1200, "height" to 1600), preview.message(push, scope, first)!!["photo"])
    for (invalid in listOf(0, 65536, 1.5, "1200")) {
      photo.put("width", invalid)
      val hint = preview.message(push, scope, first)!!
      assertNull(hint["photo"])
      assertEquals("Hello world", hint["body"])
    }
  }

  @Test fun pendingPreviewSurvivesRestartOnlyWhileActiveAndNeverRenewsOnRetry() {
    val delivery = payload(1, listOf(first), first)
    val old = AlertInbox(scope, 0, emptySet())
    val next = AlertInbox.update(old, delivery, false, true, now)!!.remember(sealed, opened(), now).inbox
    val json = next.encode()
    assertFalse(json.contains("Hello"))
    assertFalse(json.contains(message))
    val restored = AlertInbox.restore(json)!!
    val preview = restored.pending.getValue(first)
    assertEquals(sealed, preview.ciphertext)
    assertEquals("Hello world", preview.message(opened(), scope, first)!!["body"])
    val group = "group:$sender:$message"
    val multiline = opened().put("groupId", group)
    multiline.getJSONObject("message").put("body", "Hello\nworld")
    val result = preview.message(multiline, scope, first)!!
    assertEquals(group, result["groupId"])
    assertEquals("Hello\nworld", result["body"])
    assertEquals(now + 3600000L, result["expiresAt"])
    val retry = AlertInbox.update(restored, delivery, false, true, now + 5000)!!
      .remember(sealed, opened(), now + 5000).inbox
    assertEquals(restored, retry)
    val expired = retry.prune(now + 3600000L)
    assertTrue(expired.pending.isEmpty())
    assertNull(AlertInbox.update(expired, delivery, false, true, now + 3600001L)!!.alertTag)
    assertTrue(AlertInbox.update(restored, payload(2, emptyList()), true, false, now)!!.inbox.pending.isEmpty())
    val other = payload(2, listOf(first), device = second)
    assertTrue(AlertInbox.update(restored, other, true, false, now)!!.inbox.pending.isEmpty())
  }

  @Test fun legacyLocationIsRedactedBeforeDisplayAndCaching() {
    val body = "📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000"
    val legacy = opened().put("body", body.replace('\n', ' '))
    legacy.getJSONObject("message").put("body", body)
    SealedPreview.redactLocation(legacy)
    assertEquals("Location", legacy.getString("body"))
    val old = AlertInbox(scope, 0, emptySet())
    val update = AlertInbox.update(old, payload(1, listOf(first), first), false, true, now)!!
    assertTrue(update.remember(sealed, legacy, now).inbox.pending.isEmpty())
  }

  @Test fun onlyMatchingEncryptedMessageHintsQualify() {
    val delivery = payload(1, listOf(first), first)
    val update = AlertInbox.update(AlertInbox(scope, 0, emptySet()), delivery, false, true, now)!!
    for (invalid in listOf(opened(second), opened(device = second), opened().put("reaction", true),
                           opened().put("message", JSONObject.NULL), opened().put("senderId", "unknown"))) {
      assertTrue(update.remember(sealed, invalid, now).inbox.pending.isEmpty())
    }
    val forged = JSONObject(delivery).put("pending", JSONObject().put(first,
      SealedPreview(sealed, now + 60000L).encode()))
    assertTrue(AlertInbox.update(AlertInbox(scope, 0, emptySet()), forged.toString(), false, true, now)!!
      .inbox.pending.isEmpty())
  }

  @Test fun conversationKeepsNewestReplyTargetAcrossLateDeliveryPartialReadsAndDismissal() {
    val other = "c".repeat(32)
    val active = listOf(second, other, first)
    val newer = AlertInbox.update(AlertInbox(scope, 0, emptySet()), payload(3, active, second), false, true)!!
    val late = AlertInbox.update(newer.inbox, payload(1, listOf(first), first), false, true)!!
    val posted = setOf(second, first)
    val restored = AlertInbox.restore(late.inbox.encode())!!
    assertEquals(listOf(first, second), restored.conversation(posted))
    // Swiping a conversation does not pull its unread lines back into the next notification.
    assertEquals(listOf(second), restored.conversation(setOf(second)))
    assertNull(AlertInbox.update(restored, payload(3, active, first), false, true)!!.alertTag)
    val partial = AlertInbox.update(restored, payload(4, listOf(other, first)), false, false)!!
    assertEquals(listOf(first), partial.inbox.conversation(posted))
    val cleared = AlertInbox.update(partial.inbox, payload(5, listOf(other)), true, false)!!
    assertTrue(cleared.inbox.conversation(posted).isEmpty())
    assertEquals(listOf(other), cleared.inbox.conversation(setOf(other)))
  }

  @Test fun independentAlertsSurvivePartialReadAndRestart() {
    val pin = AlertInbox(scope, 0, emptySet())
    val active = listOf(first, second)
    val a = AlertInbox.update(pin, payload(2, active, first), false, true)!!
    val b = AlertInbox.update(a.inbox, payload(2, active, second), false, true)!!
    assertNotNull(a.alertTag)
    assertNotNull(b.alertTag)
    assertNotEquals(a.alertTag, b.alertTag)
    val restored = AlertInbox.restore(b.inbox.encode())!!
    val partial = AlertInbox.update(restored, payload(3, listOf(second)), false, false)!!
    assertEquals(listOf(a.alertTag), restored.removedBy(partial.inbox))
    for (id in active) {
      val late = AlertInbox.update(partial.inbox, payload(2, active, id), false, true)!!
      assertNull(late.alertTag)
      assertEquals(partial.inbox, late.inbox)
    }
    val cleared = AlertInbox.update(partial.inbox, payload(4, emptyList()), true, false)!!
    assertEquals(listOf(b.alertTag), partial.inbox.removedBy(cleared.inbox))
  }

  @Test fun staleOrUntrustedPushCannotClearANewerAlert() {
    val pin = AlertInbox(scope, 5, setOf(second))
    val staleRead = AlertInbox.update(pin, payload(4, emptyList()), false, false)!!
    assertEquals(pin, staleRead.inbox)
    val different = payload(6, emptyList(), device = "2".repeat(32))
    assertNull(AlertInbox.update(pin, different, false, false))
    assertNull(AlertInbox.update(null, different, false, false))
    assertNull(AlertInbox.update(pin, payload(6, listOf(first), second), false, true))
    assertNull(AlertInbox.update(pin, payload(6, listOf(first, first)), false, false))
    val changed = AlertInbox.update(pin, different, true, false)!!
    assertEquals(listOf(pin.tag(second)), pin.removedBy(changed.inbox))
  }

  @Test fun equalSyncRepairsOrphansWithoutCancellingAnUnreadSiblingOrOtherNotifications() {
    val pin = AlertInbox(scope, 5, setOf(second))
    val thread = AlertInbox.THREAD + "a".repeat(64)
    val summary = AlertInbox.Posted(thread, AlertInbox.SUMMARY)
    val orphan = AlertInbox.Posted(AlertInbox.THREAD + "b".repeat(64), AlertInbox.SUMMARY)
    val stale = AlertInbox.Posted(pin.tag(first), 0)
    val live = AlertInbox.Posted(pin.tag(second), 0, thread)
    val tray = listOf(stale.copy(group = thread), live, summary, orphan,
      AlertInbox.Posted("other", 0), AlertInbox.Posted(pin.tag(first), 2))
    val retry = AlertInbox.update(pin, payload(5, listOf(second)), true, false)!!
    assertEquals(setOf(stale, orphan), retry.inbox.retired(pin, tray))
    val empty = AlertInbox(scope, 6, emptySet())
    assertEquals(setOf(stale, live.copy(group = null), summary, orphan), empty.retired(empty, tray))
  }
}
