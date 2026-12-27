package com.friendlyventures.pepper.push

import android.app.KeyguardManager
import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Build
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import java.util.concurrent.ConcurrentHashMap

class ReplyService : HeadlessJsTaskService() {
  companion object {
    private const val TEXT = "pepper.reply.text"
    private val route = Regex("messages:([a-f0-9]{32}):([a-f0-9]{32}):([a-f0-9]{64})")
    private val pending = ConcurrentHashMap<String, String>()

    fun action(context: Context, tag: String, target: String): Notification.Action {
      // RemoteInput needs a mutable intent to insert the text. Bind the
      // destination in the fixed action, never in fill-in extras. Each
      // notification gets a distinct, one-shot, private service intent.
      val intent = Intent(context, ReplyService::class.java).setAction("$tag:$target")
      val flags = PendingIntent.FLAG_ONE_SHOT or
        (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
      val send = PendingIntent.getService(context, 0, intent, flags)
      return Notification.Action.Builder(null, "Reply", send)
        .addRemoteInput(RemoteInput.Builder(TEXT).setLabel("Message").build())
        .apply {
          if (Build.VERSION.SDK_INT >= 28) setSemanticAction(Notification.Action.SEMANTIC_ACTION_REPLY)
          if (Build.VERSION.SDK_INT >= 31) setAuthenticationRequired(true)
        }.build()
    }

    fun finish(context: Context, id: String, accepted: Boolean) {
      val scope = pending.remove(id) ?: return
      MessagePreview.finishReply(context, scope, id, accepted)
    }
  }

  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val match = route.matchEntire(intent?.action ?: return null) ?: return null
    val (scope, id, target) = match.destructured
    if (!MessagePreview.canReply(this, scope, id) || pending.putIfAbsent(id, scope) != null) return null
    val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(TEXT)?.toString()?.trim()
    if (text.isNullOrEmpty() || text.toByteArray().size > 4000 ||
        getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false) {
      finish(this, id, false)
      return null
    }
    return HeadlessJsTaskConfig("PepperReply", Arguments.createMap().apply {
      putString("id", id)
      putString("target", target)
      putString("text", text)
    }, 30_000L, true)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val result = super.onStartCommand(intent, flags, startId)
    if (result == START_NOT_STICKY && pending.isEmpty()) stopSelf(startId)
    return result
  }

  override fun onDestroy() {
    // A timed-out JS task must not leave a perpetual spinner in the tray.
    pending.keys.forEach { finish(this, it, false) }
    super.onDestroy()
  }
}
