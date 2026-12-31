package com.friendlyventures.pepper.push

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.security.keystore.KeyProperties
import android.security.keystore.KeyProtection
import android.util.Base64
import com.friendlyventures.pepper.push.AlertInbox.Companion.SUMMARY
import com.friendlyventures.pepper.push.AlertInbox.Companion.THREAD
import java.security.Key
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject

// Serialize decryption and display with opt-out, including cancellation of
// an alert already in the tray. The key is never exported from Android Keystore.
internal object MessagePreview {
  private const val ALIAS = "pepper-preview-v1"
  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  @Synchronized fun setKey(context: Context, hex: String?) {
    val keys = store()
    if (hex == null) {
      keys.deleteEntry(ALIAS)
    } else {
      require(hex.matches(Regex("[a-f0-9]{64}")))
      val raw = ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
      try {
        val protection = KeyProtection.Builder(KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build()
        keys.setEntry(ALIAS, KeyStore.SecretKeyEntry(SecretKeySpec(raw, "AES")), protection)
      } finally {
        raw.fill(0)
      }
    }
    // The previous key's bytes can no longer be opened, including on rotation.
    inbox(context)?.let { save(context, it, it.copy(pending = emptyMap())) }
    if (hex == null) {
      NotificationAvatar.clear(context)
      cancelMessages(context)
    }
  }

  private data class Preview(
    val sender: String, val body: String, val senderId: String?,
    val groupId: String?, val groupName: String?, val reaction: Boolean, val opened: JSONObject,
  ) {
    val title get() = groupName?.let { "$sender in $it" } ?: sender

    fun target(scope: String): String? = (groupId ?: senderId?.takeIf { it.matches(Regex("[a-f0-9]{64}")) })
      ?.let { scoped(scope, it) }

    fun personKey(scope: String) = scoped(scope, senderId ?: sender)

    private fun scoped(scope: String, id: String) =
      MessageDigest.getInstance("SHA-256").digest((scope + id).toByteArray())
        .joinToString("") { byte -> "%02x".format(byte) }
  }

  private fun decode(value: String, key: Key? = null): Preview? = runCatching {
    require(value.length in 38..2048)
    val bytes = Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key ?: store().getKey(ALIAS, null), GCMParameterSpec(128, bytes, 0, 12))
    cipher.updateAAD(ALIAS.toByteArray())
    val json = JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
    SealedPreview.redactLocation(json)
    val sender = json.getString("sender").lineSequence().first().trim()
    val body = json.getString("body").trim()
    require(sender.isNotEmpty() && body.isNotEmpty())
    val groupId = if (json.has("groupId")) json.get("groupId") as String else null
    val groupName = if (json.has("groupName")) (json.get("groupName") as String).lineSequence().first().trim() else null
    require((groupId == null && groupName == null) || (groupId?.startsWith("group:") == true && !groupName.isNullOrEmpty()))
    Preview(sender, body, json.opt("senderId") as? String, groupId, groupName, json.opt("reaction") == true, json)
  }.getOrNull()

  private fun state(context: Context) = context.getSharedPreferences("notification-inbox", Context.MODE_PRIVATE)
  private fun inbox(context: Context) = AlertInbox.restore(state(context).getString("snapshot", null))

  private fun save(context: Context, previous: AlertInbox?, next: AlertInbox, fromPush: Boolean = false) {
    if (previous == next) return
    state(context).edit().putString("snapshot", next.encode()).commit()
    if (next.wakesMailbox(previous, fromPush)) MessageService.messagesChanged()
  }

  // FCM dropped queued packets. A mounted foreground client can catch up
  // through its authenticated mailbox. Cold clients already sync on open.
  @Synchronized fun dropped(context: Context) {
    if (MessageService.foreground && inbox(context) != null) MessageService.messagesChanged()
  }

  @Synchronized fun pendingMessages(context: Context, scope: String): List<Map<String, Any>> {
    val previous = inbox(context)?.takeIf { it.scope == scope } ?: return emptyList()
    val current = previous.prune(System.currentTimeMillis())
    save(context, previous, current)
    if (current.pending.isEmpty()) return emptyList()
    val key = runCatching { store().getKey(ALIAS, null) }.getOrNull() ?: return emptyList()
    return current.pending.mapNotNull { (tag, preview) ->
      val opened = decode(preview.ciphertext, key)?.opened ?: return@mapNotNull null
      preview.message(opened, scope, tag)
    }
  }

  // Recheck the live inbox and key on each read, including after process
  // death. Old notification URIs stop working on read, expiry or opt-out.
  @Synchronized fun thumbnail(context: Context, scope: String, id: String): ByteArray? {
    val current = inbox(context)?.takeIf { it.scope == scope } ?: return null
    val preview = current.prune(System.currentTimeMillis()).pending[id] ?: return null
    val opened = decode(preview.ciphertext)?.opened ?: return null
    val photo = preview.message(opened, scope, id)?.get("photo") as? Map<*, *> ?: return null
    return Base64.decode(photo["thumbnail"] as? String ?: return null, Base64.NO_WRAP)
  }

  @Synchronized fun canReply(context: Context, scope: String, id: String): Boolean {
    val current = inbox(context) ?: return false
    return current.scope == scope && id in current.delivered && store().containsAlias(ALIAS)
  }

  @Synchronized fun finishReply(context: Context, scope: String, id: String, accepted: Boolean) {
    if (!canReply(context, scope, id)) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val posted = manager.activeNotifications
    // A newer message may have replaced the card while JS was sending.
    val sent = posted.firstOrNull { it.id == 0 &&
      (it.tag == "messages:$scope:$id" || ConversationAlerts.latest(it.notification) == id)
    } ?: return
    val tag = sent.tag ?: return
    val alert = sent.notification
    // Android keeps RemoteInput alive in the shade after cancel() alone.
    // A same-tag update clears that state and retires the consumed action.
    if (accepted) {
      fun dismiss(key: String, number: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= 26) {
          val done = Notification.Builder.recoverBuilder(context, notification)
            .setOnlyAlertOnce(true).setTimeoutAfter(1500L).build()
          // recoverBuilder().setActions() retains the consumed one-shot
          // action on Android 15. Remove it from the built notification.
          done.actions = null
          manager.notify(key, number, done)
        } else manager.cancel(key, number)
      }
      dismiss(tag, 0, alert)
      // A summary cancellation also removes its children. Never retire a
      // sibling's alert just because another message got a reply.
      val group = alert.group ?: return
      if (group.startsWith(THREAD) && posted.none { it.id == 0 && it.tag != tag && it.notification.group == group }) {
        posted.firstOrNull { it.tag == group && it.id == SUMMARY }?.let { dismiss(group, SUMMARY, it.notification) }
      }
    } else {
      @Suppress("DEPRECATION")
      val failure = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context))
        .setSmallIcon(R.drawable.ic_stat_message).setOnlyAlertOnce(true).setAutoCancel(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(alert.publicVersion)
        .setContentIntent(alert.contentIntent).setGroup(alert.group)
        .setContentTitle("Reply not sent").setContentText("Open Pepper to try again.")
      ConversationAlerts.latest(alert)?.let { ConversationAlerts.bind(failure, listOf(it)) }
      manager.notify(tag, 0, failure.build())
    }
  }

  // Rotating message keys must not dismiss an independent incoming call.
  private fun cancelMessages(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    for (alert in manager.activeNotifications) {
      if (alert.id == 0 || alert.id == SUMMARY ||
          (Build.VERSION.SDK_INT >= 26 && alert.notification.channelId == CHANNEL))
        manager.cancel(alert.tag, alert.id)
    }
  }

  @Synchronized fun clear(context: Context) {
    val hadPending = !inbox(context)?.pending.isNullOrEmpty()
    state(context).edit().clear().commit()
    if (hadPending) MessageService.messagesChanged()
    NotificationAvatar.clear(context)
    cancelMessages(context)
  }

  @Synchronized fun setAvatars(context: Context, json: String) {
    val photos = JSONObject(json)
    val scope = inbox(context)?.scope
    if (scope == null || photos.length() == 0 || !store().containsAlias(ALIAS)) {
      NotificationAvatar.clear(context)
    } else NotificationAvatar.replace(context, scope, photos)
  }

  @Synchronized fun reconcile(context: Context, json: String, authenticated: Boolean) {
    if (authenticated && json == "{}") return clear(context)
    applySnapshot(context, json, authenticated, message = false)
  }

  private fun applySnapshot(context: Context, json: String, authenticated: Boolean, message: Boolean,
                            ciphertext: String? = null, preview: Preview? = null): AlertInbox.Update? {
    val previous = inbox(context)
    val now = System.currentTimeMillis()
    val snapshot = AlertInbox.update(previous, json, authenticated, message, now) ?: return null
    val update = if (ciphertext != null && preview != null) snapshot.remember(ciphertext, preview.opened, now) else snapshot
    if (authenticated || !message || previous?.scope != update.inbox.scope || previous.active != update.inbox.active) {
      val manager = context.getSystemService(NotificationManager::class.java) ?: return null
      if (previous?.scope != update.inbox.scope) NotificationAvatar.clear(context)
      val posted = manager.activeNotifications.mapNotNull { note ->
        val tag = note.tag ?: return@mapNotNull null
        if (note.id == 0) ConversationAlerts.reconcile(context, manager, tag, note.notification, update.inbox)
        AlertInbox.Posted(tag, note.id, note.notification.group)
      }
      if (previous?.scope != update.inbox.scope || posted.any { it.tag == CHANNEL && it.id == 0 }) manager.cancel(CHANNEL, 0)
      update.inbox.retired(previous, posted).forEach { manager.cancel(it.tag, it.id) }
    }
    save(context, previous, update.inbox, fromPush = !authenticated)
    return update
  }

  // A legacy count has no revision and cannot retire scoped notifications.
  @Synchronized fun setBadge(context: Context, count: Int) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val alert = manager.activeNotifications.firstOrNull { it.tag == CHANNEL && it.id == 0 }?.notification ?: return
    if (count == 0) {
      manager.cancel(CHANNEL, 0)
    } else if (count > 0 && count != alert.number && manager.areNotificationsEnabled()) {
      alert.number = count
      alert.flags = alert.flags or Notification.FLAG_ONLY_ALERT_ONCE
      manager.notify(CHANNEL, 0, alert)
    }
  }

  @Synchronized fun display(context: Context, value: String?, snapshot: String?, badge: Int?, request: Boolean) {
    // Save before suppressing foreground banners. When the app is offline,
    // the push may arrive before its connection to the node recovers.
    if (request && snapshot == null) return
    val preview = value?.let { decode(it) }?.takeIf {
      !request || (it.senderId == null && it.groupId == null && !it.reaction && !it.opened.has("message"))
    }
    val update = if (snapshot != null) {
      applySnapshot(context, snapshot, authenticated = false, message = true,
        ciphertext = if (request) null else value, preview = preview) ?: return
    } else {
      if (value == null || inbox(context) != null) return
      null
    }
    val tag = if (update == null) CHANNEL else update.alertTag ?: return
    if (MessageService.foreground && context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    if (!manager.areNotificationsEnabled()) return
    // Personal bot cards have no conversation shortcut or public Reply.
    val bot = preview?.opened?.has("botTag") == true
    val target = if (bot) null else update?.let { preview?.target(it.inbox.scope) }
    if (update != null && preview != null && target != null) {
      val avatar = NotificationAvatar.icon(context, update.inbox.scope, preview.senderId, preview.sender)
      val message = ConversationAlerts.incoming(preview.sender, preview.personKey(update.inbox.scope), preview.body, avatar)
      val id = tag.substringAfterLast(':')
      if (update.hasThumbnail) message.setData("image/jpeg", NotificationPhotoProvider.uri(context, update.inbox.scope, id))
      return ConversationAlerts.deliver(context, manager, update.inbox, target, id,
        message, preview.groupName, avatar, preview.reaction)
    }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    launch.putExtra("pepper.openMessages", true)
    if (request) {
      // PendingIntent identity ignores extras. Keep generic message taps
      // and requests from different subscriptions independent.
      val scope = requireNotNull(update).inbox.scope
      launch.action = "pepper.openRequests.$scope"
      launch.putExtra("pepper.requestScope", scope)
    } else if (bot && update != null && preview.senderId == null && preview.groupId == null) {
      val locator = update.inbox.scope + tag.substringAfterLast(':')
      if (preview.opened.opt("botTag") == locator) {
        launch.action = "pepper.openBot.$locator"
        launch.putExtra("pepper.groupTag", locator)
      }
    }
    val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    @Suppress("DEPRECATION")
    fun builder() = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context))
      .apply { if (badge != null && update == null) setNumber(badge) }
      .setSmallIcon(R.drawable.ic_stat_message)
      .setCategory(if (request) Notification.CATEGORY_SOCIAL else Notification.CATEGORY_MESSAGE)
      .setAutoCancel(true)
      .setContentIntent(tap)
    val generic = builder().setContentTitle("Pepper")
      .setContentText(if (request) "New request or invitation" else "New message").build()
    val alert = preview?.let {
      builder().setContentTitle(it.title).setContentText(it.body)
        .apply { if (!request) setLargeIcon(NotificationAvatar.icon(context, update?.inbox?.scope, it.senderId, it.sender)) }
        .setStyle(Notification.BigTextStyle().bigText(it.body))
        .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(generic).build()
    } ?: generic
    manager.notify(tag, 0, alert)
  }
}
