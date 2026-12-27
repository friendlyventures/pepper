package com.friendlyventures.pepper.push

import android.app.Notification
import android.app.Notification.MessagingStyle
import android.app.Notification.MessagingStyle.Message
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle

// The tray is the only source of preview history. A swipe discards it, and
// a process restart can still reconcile an existing card without a text cache.
internal object ConversationAlerts {
  private const val PREFIX = "pepper.chat."
  private const val IDS = "pepper.ids"
  private const val REACTIONS = "pepper.reactions"

  fun latest(alert: Notification): String? = alert.extras.getStringArray(IDS)?.lastOrNull()

  fun bind(builder: Notification.Builder, ids: List<String>) {
    builder.addExtras(Bundle().apply { putStringArray(IDS, ids.toTypedArray()) })
  }

  fun reconcile(context: Context, manager: NotificationManager, tag: String, alert: Notification, inbox: AlertInbox) {
    if (!tag.startsWith(PREFIX)) return
    val ids = alert.extras.getStringArray(IDS).orEmpty()
    if (!tag.startsWith("$PREFIX${inbox.scope}.") || ids.none { it in inbox.active }) {
      manager.cancel(tag, 0)
    } else if (ids.any { it !in inbox.active }) {
      // A read on another device may leave earlier or later messages unread.
      // Never re-alert or carry a consumed inline reply into the new card.
      if (alert.actions.isNullOrEmpty()) return manager.cancel(tag, 0)
      post(context, manager, inbox, tag.substringAfterLast('.'), alert, null, null, null)
    }
  }

  @Suppress("DEPRECATION")
  fun incoming(sender: String, key: String, body: String, avatar: Bitmap): Message {
    val now = System.currentTimeMillis()
    if (Build.VERSION.SDK_INT < 28) return Message(body, now, sender)
    // Each of the 16 inbox slots can have its own avatar. Keep the entire
    // transaction well below the Binder size limit, even for busy groups.
    val icon = Icon.createWithBitmap(Bitmap.createScaledBitmap(avatar, 72, 72, true))
    val person = Person.Builder().setName(sender).setKey(key).setIcon(icon).build()
    return Message(body, now, person)
  }

  fun deliver(context: Context, manager: NotificationManager, inbox: AlertInbox, target: String,
              id: String, message: Message, groupName: String?, avatar: Bitmap, reaction: Boolean) {
    val tag = "$PREFIX${inbox.scope}.$target"
    val existing = manager.activeNotifications.firstOrNull { it.tag == tag && it.id == 0 }?.notification
    post(context, manager, inbox, target, existing, id to message, groupName, avatar, reaction)
  }

  @Suppress("DEPRECATION")
  private fun history(context: Context, alert: Notification): List<Message> {
    if (alert.actions.isNullOrEmpty()) return emptyList()
    if (Build.VERSION.SDK_INT >= 28) {
      return (Notification.Builder.recoverBuilder(context, alert).style as? MessagingStyle)?.messages.orEmpty()
    }
    // API 24–27 expose MessagingStyle messages as Bundles only.
    return alert.extras.getParcelableArray(Notification.EXTRA_MESSAGES).orEmpty().map {
      val entry = it as Bundle
      Message(entry.getCharSequence("text"), entry.getLong("time"), entry.getCharSequence("sender"))
        .apply {
          if (entry.getString("type") == "image/jpeg") {
            entry.getParcelable<Uri>("uri")?.let { setData("image/jpeg", it) }
          }
        }
    }
  }

  @Suppress("DEPRECATION")
  private fun post(context: Context, manager: NotificationManager, inbox: AlertInbox, target: String,
                   previous: Notification?, incoming: Pair<String, Message>?, groupName: String?, avatar: Bitmap?,
                   reaction: Boolean = false) {
    val tag = "$PREFIX${inbox.scope}.$target"
    val messages = mutableMapOf<String, Message>()
    if (previous != null) {
      val ids = previous.extras.getStringArray(IDS).orEmpty()
      val old = runCatching { history(context, previous) }.getOrDefault(emptyList())
      if (old.size == ids.size) ids.forEachIndexed { i, id -> messages[id] = old[i] }
    }
    if (incoming != null) messages[incoming.first] = incoming.second
    val ids = inbox.conversation(messages.keys)
    val newest = ids.lastOrNull() ?: return manager.cancel(tag, 0)
    val last = messages.getValue(newest)
    val title = if (newest == incoming?.first) groupName
      else previous?.extras?.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)
    val style = if (Build.VERSION.SDK_INT >= 28) {
      MessagingStyle(Person.Builder().setName("You").build()).setGroupConversation(title != null)
    } else MessagingStyle("You")
    if (title != null) style.setConversationTitle(title)
    ids.forEach { style.addMessage(messages.getValue(it)) }

    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    launch.action = "pepper.openChat.$target"
    launch.putExtra("pepper.openMessages", true)
    launch.putExtra("pepper.groupTag", target)
    val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    fun builder() = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context))
      .setSmallIcon(R.drawable.ic_stat_message).setCategory(Notification.CATEGORY_MESSAGE)
      .setAutoCancel(true).setContentIntent(tap)
    val generic = builder().setContentTitle("Pepper").setContentText("New message").build()
    // Keep reactions in the card and its reply history, but exclude them
    // from the launcher count even after a partial read or process restart.
    val oldReactions = previous?.extras?.getStringArray(REACTIONS).orEmpty()
    val reactions = ids.filter { it in oldReactions || (reaction && it == incoming?.first) }
    val card = builder().setStyle(style).setWhen(last.timestamp).setNumber(ids.size - reactions.size)
      .setOnlyAlertOnce(newest != incoming?.first)
      .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(generic)
      .addAction(ReplyService.action(context, inbox.tag(newest), target))
    bind(card, ids)
    if (reactions.isNotEmpty()) card.addExtras(Bundle().apply { putStringArray(REACTIONS, reactions.toTypedArray()) })
    if (Build.VERSION.SDK_INT < 28) {
      if (avatar != null) card.setLargeIcon(avatar) else if (title == null) card.setLargeIcon(previous?.getLargeIcon())
    }
    manager.notify(tag, 0, card.build())
  }
}
