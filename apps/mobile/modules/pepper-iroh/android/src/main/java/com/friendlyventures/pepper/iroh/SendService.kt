package com.friendlyventures.pepper.iroh

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

// Keep the existing outbox and Iroh connection runnable while finishing a
// user-initiated send. No credentials, message content or second writer here.
class SendService : Service() {
  private class Window(val owner: Any, val id: Long) {
    val done = CompletableDeferred<Unit>()
    private val deadline = SystemClock.elapsedRealtime() + 150_000L
    fun remaining() = deadline - SystemClock.elapsedRealtime()
  }

  companion object {
    private const val CHANNEL = "sending"
    private const val NOTIFICATION = 1702
    private var next = 0L
    @Volatile private var active: Window? = null

    // Start before returning to JS, while Android still allows service
    // launches. Repeated checks never extend a background window.
    @Synchronized fun begin(owner: Any, context: ReactContext?): Boolean {
      val current = active
      if (current?.owner === owner && current.remaining() > 0) return true
      if (context == null || context.lifecycleState != LifecycleState.RESUMED) return false
      val window = Window(owner, ++next)
      val intent = Intent(context, SendService::class.java).putExtra("window", window.id)
      current?.done?.complete(Unit)
      active = window
      return try {
        val started = if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
          else context.startService(intent)
        if (started == null) end(owner)
        started != null
      } catch (_: IllegalStateException) {
        // Android may have backgrounded us just before the call.
        end(owner)
        false
      } catch (_: SecurityException) {
        end(owner)
        false
      }
    }

    @Synchronized fun end(owner: Any) {
      val window = active ?: return
      if (window.owner === owner) expire(window)
    }

    @Synchronized private fun expire(window: Window) {
      if (active === window) active = null
      window.done.complete(Unit)
    }

    // React Native's JS timers pause with the Activity. A native wait wakes
    // for backoff, cancellation or expiration, even without a rendered frame.
    suspend fun waitToRetry(owner: Any, delayMs: Long): Boolean {
      val window = active ?: return false
      if (window.owner !== owner) return false
      withTimeoutOrNull(minOf(delayMs.coerceAtLeast(1L), window.remaining())) { window.done.await() }
      return window === active && window.remaining() > 0
    }
  }

  private val scope = CoroutineScope(Dispatchers.Main)
  private var running: Window? = null
  private var wake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val window = active?.takeIf { it.id == intent?.getLongExtra("window", -1L) }
    try {
      // Fulfil startForegroundService even if a very fast send completed
      // before Android delivered its start command.
      startForeground(NOTIFICATION, notification())
      if (window == null || window.remaining() <= 0) {
        window?.let { expire(it) }
        stopSelf(startId)
        return START_NOT_STICKY
      }
      running = window
      val lock = wake ?: getSystemService(PowerManager::class.java)!!.newWakeLock(
        PowerManager.PARTIAL_WAKE_LOCK, "Pepper:Send"
      ).also { it.setReferenceCounted(false); wake = it }
      lock.acquire(window.remaining().coerceAtLeast(1L))
      scope.launch {
        withTimeoutOrNull(window.remaining()) { window.done.await() }
        expire(window)
        stopSelf(startId)
      }
    } catch (_: RuntimeException) {
      // Permission or platform restrictions must leave the durable draft
      // available to the ordinary foreground sender.
      window?.let { expire(it) }
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int) = stopSelf(startId)
  override fun onTimeout(startId: Int, fgsType: Int) = stopSelf(startId)

  override fun onDestroy() {
    running?.let { expire(it) }
    scope.cancel()
    wake?.takeIf { it.isHeld }?.release()
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private fun notification(): Notification {
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      val channel = NotificationChannel(CHANNEL, "Sending", NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      getSystemService(NotificationManager::class.java)!!.createNotificationChannel(channel)
      Notification.Builder(this, CHANNEL)
    } else Notification.Builder(this)
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_DEFERRED)
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(this, NOTIFICATION, it, PendingIntent.FLAG_IMMUTABLE))
    }
    return builder.setSmallIcon(R.drawable.ic_stat_sending)
      .setContentTitle("Sending…")
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setProgress(0, 0, true)
      .setPriority(Notification.PRIORITY_LOW)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()
  }
}
