package com.friendlyventures.pepper.location

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import expo.modules.kotlin.Promise
import java.util.UUID

// The service and the Expo module share a process and main looper. No
// coordinates, chat IDs or permission to restart go into the launch intent.
class LocationService : Service() {
  private class Session(
    val owner: Any,
    val id: String,
    val end: Long,
    var starting: Promise?,
    val emit: (String, Map<String, Any>) -> Unit
  ) {
    val key = UUID.randomUUID().toString()
    val deadline = SystemClock.elapsedRealtime() + (end - System.currentTimeMillis())
    fun remaining() = minOf(end - System.currentTimeMillis(), deadline - SystemClock.elapsedRealtime())
    var feed: LocationFeed? = null
    val expire = Runnable { finish(this) }
    val launchTimeout = Runnable { if (starting != null) finish(this) }
    var service: LocationService? = null
  }

  companion object {
    private const val CHANNEL = "live-location"
    private const val NOTICE = 17984
    private val main = Handler(Looper.getMainLooper())
    private var current: Session? = null

    fun start(context: Context, owner: Any, id: String, end: Long, promise: Promise,
              emit: (String, Map<String, Any>) -> Unit) {
      checkExpiry()
      if (current != null) {
        return promise.reject("ERR_LOCATION_ACTIVE", "Stop your current live location first.", null)
      }
      if (!context.canLocate()) {
        return promise.reject("ERR_LOCATION_PERMISSION", "Allow location access in Settings to share.", null)
      }
      if (id.isEmpty() || end - System.currentTimeMillis() !in 1L..28_800_000L) {
        return promise.reject("ERR_LOCATION_EXPIRED", "Choose a valid sharing duration.", null)
      }
      val session = Session(owner, id, end, promise, emit)
      current = session
      main.postDelayed(session.expire, session.remaining())
      main.postDelayed(session.launchTimeout, 10_000)
      val intent = Intent(context, LocationService::class.java).setAction(session.key)
      try {
        val result = if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
          else context.startService(intent)
        if (result == null) finish(session)
      } catch (_: RuntimeException) {
        // Foreground permission can be lost between the tap and service launch.
        finish(session)
      }
    }

    fun checkExpiry() {
      current?.let { if (it.remaining() <= 0) finish(it) }
    }

    fun stop(owner: Any, id: String?) {
      current?.let { if (it.owner === owner && (id == null || id == it.id)) finish(it, id != null) }
    }

    private fun finish(session: Session, notify: Boolean = true) {
      if (current !== session) return
      current = null
      main.removeCallbacks(session.expire)
      main.removeCallbacks(session.launchTimeout)
      session.feed?.close()
      session.service?.apply {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
      }
      val pending = session.starting
      if (pending != null) {
        pending.reject("ERR_LOCATION_UNAVAILABLE", "Couldn’t start live sharing. Check Location Services.", null)
      } else if (notify) {
        session.emit("onStop", mapOf("sessionId" to session.id))
      }
    }
  }

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val session = current
    when {
      session == null -> stopSelf(startId)
      intent?.action == "stop:" + session.key -> finish(session)
      intent?.action == session.key && session.starting != null -> begin(session)
    }
    return START_NOT_STICKY
  }

  private fun begin(session: Session) {
    session.service = this
    try {
      startForeground(NOTICE, notification(session))
      val duration = session.remaining()
      if (duration <= 0) return finish(session)
      val feed = LocationFeed(this, { fix ->
        if (current === session) {
          if (session.remaining() <= 0) finish(session)
          else session.emit("onFix", mapOf("sessionId" to session.id, "fix" to fix))
        }
      }, { finish(session) })
      session.feed = feed
      if (!feed.start(true, duration)) return finish(session)
      main.removeCallbacks(session.launchTimeout)
      session.starting?.resolve(null)
      session.starting = null
    } catch (_: RuntimeException) {
      finish(session)
    }
  }

  override fun onDestroy() {
    current?.let { if (it.service === this) finish(it) }
    super.onDestroy()
  }

  private fun notification(session: Session): Notification {
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      val channel = NotificationChannel(CHANNEL, "Live location", NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      getSystemService(NotificationManager::class.java)!!.createNotificationChannel(channel)
      Notification.Builder(this, CHANNEL).setTimeoutAfter(session.remaining().coerceAtLeast(1))
    } else Notification.Builder(this)
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, NOTICE, it, PendingIntent.FLAG_IMMUTABLE))
    }
    val intent = Intent(this, LocationService::class.java).setAction("stop:" + session.key)
    val stop = PendingIntent.getService(this, NOTICE, intent, PendingIntent.FLAG_IMMUTABLE)
    val until = android.text.format.DateFormat.getTimeFormat(this).format(java.util.Date(session.end))
    return builder.setSmallIcon(R.drawable.ic_stat_location)
      .setContentTitle("Sharing live location")
      .setContentText("Until $until")
      .addAction(Notification.Action.Builder(null, "Stop sharing", stop).build())
      .setCategory(Notification.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()
  }
}
