package com.friendlyventures.pepper.iroh

import android.Manifest.permission.RECORD_AUDIO
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import java.util.UUID

internal const val CHANNEL = "ongoing-calls"
private const val NOTICE = 1703

// Exactly one existing microphone service hosts a picker grant. A locked
// answer retains its original service, audio lease and Stop action.
internal interface ProjectionOwner {
  val context: Context
  val lease: CallLease
  val id: String
  fun retained(): Boolean
  fun visible(): Boolean
  fun projection(stop: (() -> Unit)?): Boolean
}

// Holds only an already-answered session. No dialing, background starts,
// persisted credentials, process restoration or audio data in intents.
internal class OngoingCall(
  override val context: Context,
  override val lease: CallLease,
  val foreground: () -> Boolean,
  val end: () -> Unit,
  val mute: (Boolean) -> Unit,
) : ProjectionOwner {
  override val id get() = lease.id
  override fun retained() = lease.retained()
  override fun projection(stop: (() -> Unit)?) = service?.projection(this, stop) == true
  val token = UUID.randomUUID().toString()
  var service: CallService? = null
  var stopScreen: (() -> Unit)? = null
  val notifications = checkNotNull(context.getSystemService(NotificationManager::class.java))

  override fun visible(): Boolean {
    if (context.checkSelfPermission(RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
        !notifications.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= 26) {
      val channel = notifications.getNotificationChannel(CHANNEL) ?: return false
      if (channel.importance == NotificationManager.IMPORTANCE_NONE) return false
    }
    return true
  }

  fun begin() {
    if (!BuildConfig.CALL_CONTINUATION || !foreground() || !lease.running ||
        !lease.valid() || !lease.armed || current != null) return
    try {
      if (Build.VERSION.SDK_INT >= 26) {
        notifications.createNotificationChannel(
          NotificationChannel(CHANNEL, "Ongoing calls", NotificationManager.IMPORTANCE_LOW).apply {
            setShowBadge(false)
          }
        )
      }
      if (!visible()) return
      current = this
      val intent = Intent(context, CallService::class.java).putExtra("session", token)
      val started = if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
                    else context.startService(intent)
      if (started == null) dismiss()
    } catch (_: RuntimeException) {
      dismiss()
    }
  }

  fun dismiss() {
    lease.notified = false
    stopScreen?.invoke()
    if (current === this) current = null
    service?.finish(this)
  }

  companion object {
    // All access on main. Only the lease's volatile fields cross threads.
    var current: OngoingCall? = null
      private set
  }
}

class CallAction : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    OngoingCall.current?.service?.action(intent)
  }
}

class CallService : Service() {
  private var owner: OngoingCall? = null
  private var wake: PowerManager.WakeLock? = null
  private var revision = ""
  private val main = Handler(Looper.getMainLooper())
  private var launched = 0L
  private val watch = object : Runnable {
    override fun run() {
      val call = owner ?: return
      val live = runCatching {
        call.visible() && (SystemClock.elapsedRealtime() - launched < 3000 ||
          call.notifications.activeNotifications.any { it.id == NOTICE && it.tag == null })
      }.getOrDefault(false)
      if (!live || !call.lease.retained()) {
        abandon(call)
        return
      }
      main.postDelayed(this, 1000)
    }
  }

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val call = OngoingCall.current?.takeIf { it.token == intent?.getStringExtra("session") }
    if (call == null) {
      if (owner == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    owner = call
    call.service = this
    try {
      check(call.lease.running && call.lease.valid() && call.foreground() && call.visible())
      val notification = notification(call)
      if (Build.VERSION.SDK_INT >= 30) {
        startForeground(NOTICE, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else startForeground(NOTICE, notification)
      wake = getSystemService(PowerManager::class.java)!!.newWakeLock(
        PowerManager.PARTIAL_WAKE_LOCK, "Pepper:Call"
      ).apply { setReferenceCounted(false) }
      launched = SystemClock.elapsedRealtime()
      call.lease.notified = true
      renew(call)
      main.postDelayed(watch, 1000)
    } catch (_: RuntimeException) {
      abandon(call)
    }
    return START_NOT_STICKY
  }

  internal fun renew(call: OngoingCall) {
    if (owner !== call) return
    // Even a stalled JS executor cannot hold the wake lock past its lease.
    try { wake?.acquire(call.lease.remaining().coerceIn(1L, 45_000L)) }
    catch (_: RuntimeException) { abandon(call) }
  }

  // Add the projection type only after the system picker grants this
  // session. Never replace the microphone bit on an established voice call.
  internal fun projection(call: OngoingCall, stop: (() -> Unit)?): Boolean {
    if (owner !== call || !BuildConfig.CALL_PROJECTION || Build.VERSION.SDK_INT < 34) return false
    call.stopScreen = stop
    return try {
      check(call.lease.retained() && call.visible())
      val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
        (if (stop == null) 0 else ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
      startForeground(NOTICE, notification(call), types)
      true
    } catch (_: RuntimeException) {
      call.stopScreen = null
      if (stop == null) abandon(call) else refresh(call)
      false
    }
  }

  internal fun refresh(call: OngoingCall) {
    if (owner !== call || !call.lease.retained()) return
    try { call.notifications.notify(NOTICE, notification(call)) }
    catch (_: RuntimeException) { abandon(call) }
  }

  internal fun action(intent: Intent) {
    val call = owner ?: return
    if (!call.lease.retained() || intent.getStringExtra("revision") != revision) return
    when (intent.action) {
      "end" -> call.end()
      "stopScreen" -> call.stopScreen?.invoke()
      "mute" -> call.mute(true)
      "unmute" -> call.mute(false)
    }
  }

  private fun abandon(call: OngoingCall) {
    call.dismiss()
    if (!call.foreground()) call.end()
  }

  internal fun finish(call: OngoingCall) {
    if (owner !== call) return
    owner = null
    call.service = null
    main.removeCallbacks(watch)
    wake?.takeIf { it.isHeld }?.release()
    wake = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onTaskRemoved(rootIntent: Intent?) { owner?.end?.invoke() }

  override fun onDestroy() {
    owner?.let { abandon(it) }
    super.onDestroy()
  }

  @Suppress("DEPRECATION")
  private fun notification(call: OngoingCall): Notification {
    revision = UUID.randomUUID().toString()
    fun action(name: String) = PendingIntent.getBroadcast(this, NOTICE,
      Intent(this, CallAction::class.java).setAction(name).putExtra("revision", revision),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
                  else Notification.Builder(this)
    builder.setSmallIcon(R.drawable.ic_stat_call)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setCategory(Notification.CATEGORY_CALL)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
      .setContentTitle(if (call.stopScreen != null) "Sharing your screen" else "Pepper call")
      .setContentText(if (call.lease.muted) "Microphone muted" else "Call in progress")
    val muted = call.lease.muted
    builder.addAction(Notification.Action.Builder(null, if (muted) "Unmute" else "Mute",
      action(if (muted) "unmute" else "mute")).build())
    if (call.stopScreen != null) {
      builder.addAction(Notification.Action.Builder(null, "Stop sharing", action("stopScreen")).build())
    }
    if (Build.VERSION.SDK_INT >= 31) {
      val person = Person.Builder().setName(if (call.stopScreen != null) "Sharing your screen" else "Pepper call").build()
      builder.setStyle(Notification.CallStyle.forOngoingCall(person, action("end")))
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    } else builder.addAction(Notification.Action.Builder(null, "End", action("end")).build())
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, NOTICE, it, PendingIntent.FLAG_IMMUTABLE))
    }
    return builder.build()
  }
}
