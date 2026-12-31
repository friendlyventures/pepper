package com.friendlyventures.pepper.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import com.google.firebase.FirebaseApp
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

internal const val CHANNEL = "messages"

// Scoped alerts (including generic ones) are always data-only. Legacy
// generic notifications are displayed by FCM in the background.
class MessageService : FirebaseMessagingService() {
  companion object {
    @Volatile var listener = WeakReference<PepperPushModule>(null)
    // The service can outlive React. Only a live, resumed bridge should
    // suppress banners, checked at display time after processing the push.
    val foreground get() = listener.get()?.foreground == true

    // A closing React instance can miss the wake. The next activation pulls
    // the same snapshot without passing private content through a launch intent.
    fun messagesChanged() {
      runCatching { listener.get()?.sendEvent("messages", emptyMap<String, Any>()) }
    }
  }

  override fun onDeletedMessages() = MessagePreview.dropped(this)

  override fun onMessageReceived(message: RemoteMessage) {
    val badge = message.data["badge"]?.toIntOrNull()?.takeIf { it >= 0 }
    when (message.data["kind"]) {
      "call" -> {
        val action = message.data["action"]
        if (action == "stop" || action == "ring") {
          ringIntent(action)?.let { sendBroadcast(it.putExtra("event", message.data["event"])
            .putExtra("expires", message.data["expires"])) }
        }
      }
      "message", "request" -> MessagePreview.display(this, message.data["preview"], message.data["inbox"],
        badge, request = message.data["kind"] == "request")
      "badge" -> {
        val inbox = message.data["inbox"]
        if (inbox != null) MessagePreview.reconcile(this, inbox, authenticated = false)
        else if (badge != null) MessagePreview.setBadge(this, badge)
      }
      else -> message.data["challenge"]?.let { listener.get()?.sendEvent("challenge", mapOf("value" to it)) }
    }
  }

  private fun installationKey(fid: String): String {
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(fid.encodeToByteArray())
    return android.util.Base64.encodeToString(digest, android.util.Base64.NO_WRAP)
  }

  override fun onRegistered(fid: String) {
    if (BuildConfig.CALL_RINGING) {
      val installation = getSharedPreferences("pepper-ring-installation", MODE_PRIVATE)
      val key = installationKey(fid)
      val previous = installation.getString("fid", null)
      if (previous != key) {
        installation.edit().putString("fid", key).commit()
        // After an app upgrade the first callback may be for the existing
        // installation. Only a known rotation revokes the previous binding.
        if (previous != null) ringIntent("invalidate")?.let { sendBroadcast(it.putExtra("previous", previous)) }
      }
    }
    listener.get()?.sendEvent("registered", mapOf("value" to fid))
  }

  override fun onUnregistered(fid: String) {
    ringIntent("invalidate")?.let { sendBroadcast(it.putExtra("previous", installationKey(fid))) }
  }

  // The explicit, non-exported receiver also runs on cold delivery. No
  // credentials, mailbox, or React startup required by the push module.
  private fun ringIntent(action: String): Intent? =
    if (BuildConfig.CALL_RINGING && Build.VERSION.SDK_INT >= 31)
      Intent(action).setClassName(this, "com.friendlyventures.pepper.iroh.RingReceiver")
        .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    else null
}

class PepperPushModule : Module() {
  @Volatile internal var foreground = false
    private set

  private val context get() = requireNotNull(appContext.reactContext)
  private val manager get() = requireNotNull(context.getSystemService(NotificationManager::class.java))

  // A second tap may arrive while React is restoring the session. The event
  // only wakes the listener. Startup and warm callbacks drain the same slot.
  private var pendingOpen: Map<String, String?>? = null

  private fun takeOpen(intent: Intent?): Map<String, String?>? {
    if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    if (!intent.getBooleanExtra("pepper.openMessages", false) &&
        !(intent.getStringExtra("kind") == "message" && intent.hasExtra("google.message_id"))) return null
    val scope = intent.getStringExtra("pepper.requestScope")
    intent.removeExtra("pepper.requestScope")
    val tag = intent.getStringExtra("pepper.groupTag")
    intent.removeExtra("pepper.openMessages")
    intent.removeExtra("pepper.groupTag")
    intent.removeExtra("google.message_id")
    if (scope != null) return mapOf("kind" to "request", "scope" to scope)
    return mapOf("groupTag" to tag?.takeIf { it.matches(Regex("[a-f0-9]{64}")) })
  }

  @Synchronized private fun capture(intent: Intent?, launch: Boolean = false): Boolean {
    val tap = takeOpen(intent) ?: return false
    if (!launch || pendingOpen == null) pendingOpen = tap
    return true
  }

  @Synchronized private fun drainOpen(): Map<String, String?>? {
    val launch = takeOpen(appContext.currentActivity?.intent)
    val latest = pendingOpen ?: launch
    pendingOpen = null
    return latest
  }

  override fun definition() = ModuleDefinition {
    Name("PepperPush")
    Events("challenge", "registered", "opened", "messages")
    Constant("configured") { FirebaseApp.getApps(context).any { it.name == FirebaseApp.DEFAULT_APP_NAME } }

    OnCreate { MessageService.listener = WeakReference(this@PepperPushModule) }
    OnDestroy {
      val current = MessageService.listener
      if (current.get() === this@PepperPushModule) current.clear()
    }
    OnActivityEntersForeground {
      foreground = true
      // A headless reply can start the bridge before an Activity exists.
      if (capture(appContext.currentActivity?.intent, launch = true)) sendEvent("opened", emptyMap<String, Any>())
    }
    OnActivityEntersBackground { foreground = false }
    OnActivityDestroys { foreground = false }
    OnNewIntent { intent ->
      if (capture(intent)) sendEvent("opened", emptyMap<String, Any>())
    }

    Function("takeNotificationOpen") { drainOpen() }
    AsyncFunction("finishReply") { id: String, accepted: Boolean -> ReplyService.finish(context, id, accepted) }
    AsyncFunction("setKey") { hex: String? -> MessagePreview.setKey(context, hex) }
    AsyncFunction("reconcileInbox") { json: String -> MessagePreview.reconcile(context, json, authenticated = true) }
    AsyncFunction("pendingMessages") { scope: String -> MessagePreview.pendingMessages(context, scope) }
    AsyncFunction("setAvatars") { json: String -> MessagePreview.setAvatars(context, json) }
    AsyncFunction("createChannel") {
      if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH))
      }
    }
    AsyncFunction("allowed") {
      manager.areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < 26 || (manager.getNotificationChannel(CHANNEL)?.importance ?: 0) > 0)
    }
    AsyncFunction("badgeAllowed") {
      Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL)?.canShowBadge() == true
    }
    AsyncFunction("setBadge") { count: Int -> MessagePreview.setBadge(context, count) }
    AsyncFunction("register") { promise: Promise ->
      FirebaseMessaging.getInstance().register().onSuccessTask { FirebaseInstallations.getInstance().id }
        .addOnCompleteListener {
          if (it.isSuccessful) promise.resolve(it.result)
          else promise.reject("REGISTER", "Could not register notifications", it.exception)
        }
    }
    AsyncFunction("unregister") { promise: Promise ->
      MessagePreview.clear(context)
      FirebaseMessaging.getInstance().unregister().addOnCompleteListener {
        if (it.isSuccessful) promise.resolve()
        else promise.reject("UNREGISTER", "Could not unregister notifications", it.exception)
      }
    }
  }
}
