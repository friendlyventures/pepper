package com.friendlyventures.pepper.iroh

import android.Manifest.permission.RECORD_AUDIO
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import java.io.File
import org.json.JSONObject
import android.media.AudioAttributes
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import java.util.UUID
import java.util.concurrent.TimeUnit
import android.os.Handler
import android.os.Looper

internal const val INCOMING = "incoming-voice"
private const val ACTIVE = "answered-voice"
private const val NOTICE = 1704
private const val PRESENTATION = "pepper.call.presentation"
internal const val RING_TAG = "pepper.native.voice"

internal val supportsRinging get() = BuildConfig.CALL_RINGING && Build.VERSION.SDK_INT >= 31

@SuppressLint("NewApi", "MissingPermission")
internal class RingAlerts(private val context: Context) {
  private val manager = checkNotNull(context.getSystemService(NotificationManager::class.java))
  // Notification IDs are reused across calls. This local marker identifies
  // the current post without exposing a call ID, event or action nonce.
  private val presentation by lazy { UUID.randomUUID().toString() }

  fun allowed(create: Boolean = false, answered: Boolean = false): Boolean {
    if (!supportsRinging || !manager.areNotificationsEnabled() ||
      context.checkSelfPermission(RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
      !context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return false
    if (create) {
      manager.createNotificationChannels(listOf(
        NotificationChannel(INCOMING, "Incoming calls", NotificationManager.IMPORTANCE_HIGH).apply {
          setShowBadge(false)
          setSound(Settings.System.DEFAULT_RINGTONE_URI, AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
        },
        NotificationChannel(ACTIVE, "Answered calls", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
      ))
    }
    fun enabled(channel: String) = (manager.getNotificationChannel(channel)?.importance ?: 0) > 0
    return enabled(ACTIVE) && (answered || enabled(INCOMING))
  }

  fun cancel() = manager.cancel(RING_TAG, NOTICE)
  fun allowsForeground() = foregroundAllowed() && !visible(false)

  fun foregroundAllowed() = allowed() &&
    manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL &&
    manager.getNotificationChannel(INCOMING)?.let {
      it.importance >= NotificationManager.IMPORTANCE_DEFAULT && it.sound != null
    } == true

  fun visible(ongoing: Boolean) = manager.activeNotifications.any {
    it.id == NOTICE && it.tag == (if (ongoing) null else RING_TAG)
  }

  fun presented() = manager.activeNotifications.any {
    it.id == NOTICE && it.tag == RING_TAG && it.notification.channelId == INCOMING &&
      it.notification.extras?.getString(PRESENTATION) == presentation
  }

  private fun base(channel: String): Notification.Builder {
    val builder = Notification.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_stat_call)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setCategory(Notification.CATEGORY_CALL)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(context, NOTICE, it, PendingIntent.FLAG_IMMUTABLE))
    }
    return builder
  }

  private fun person(label: String) = Person.Builder().setName(label).build()

  private fun button(action: String, nonce: String, revision: String = nonce): PendingIntent {
    val intent = Intent(context, RingReceiver::class.java).setAction(action)
      .putExtra("nonce", nonce).putExtra("revision", revision)
    return PendingIntent.getBroadcast(context, NOTICE, intent,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
  }

  // Same bounded, app-private thumbnail cache as MessagePreview. A stale
  // account scope or a cache miss never triggers a contact or network read.
  private fun caller(pairing: String, peer: String): Person? {
    val contact = RingStore(context).contact(pairing, peer) ?: return null
    val caller = Person.Builder().setName(contact.name)
    val scope = contact.scope ?: return caller.build()
    runCatching {
      val snapshot = context.getSharedPreferences("notification-inbox", Context.MODE_PRIVATE)
        .getString("snapshot", null) ?: return@runCatching
      if (JSONObject(snapshot).optString("scope") != scope) return@runCatching
      val image = File(context.cacheDir, "notification-avatars/$scope/$peer")
      if (image.length() !in 1L..24576L) return@runCatching
      val bytes = image.readBytes()
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth in 1..512 && bounds.outHeight in 1..512) {
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { caller.setIcon(Icon.createWithBitmap(it)) }
      }
    }
    return caller.build()
  }

  fun incoming(ticket: Invitation, pairing: String, progress: RingProgress, update: Boolean = false): Boolean {
    val who = progress.peer?.let { caller(pairing, it) }
    val remaining = progress.ringDeadline - System.currentTimeMillis()
    if (remaining !in 1..30000) return false
    // Direct notification interaction is the user's explicit microphone
    // service start. FCM cannot reach this path or request permissions.
    val answer = PendingIntent.getForegroundService(context, NOTICE,
      Intent(context, RingService::class.java).setAction("answer").putExtra("nonce", ticket.nonce),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)
    val decline = button("decline", ticket.nonce)
    // Before Answer there is no foreground service, user-initiated job
    // or full-screen intent. Android rejects a standalone CallStyle here.
    // Keep the call channel, private identity and explicit native actions.
    fun alert(caller: Person) = base(INCOMING).setOnlyAlertOnce(update).setTimeoutAfter(remaining)
      .addExtras(Bundle().apply { putString(PRESENTATION, presentation) })
      .setContentTitle(caller.name)
      .setContentText("Incoming voice call")
      .setLargeIcon(caller.icon)
      .addAction(Notification.Action.Builder(null, "Decline", decline).build())
      .addAction(Notification.Action.Builder(null, "Answer", answer).build())
    val generic = alert(person("Pepper voice call")).build()
    val notification = if (who == null) generic else alert(who).setPublicVersion(generic).build()
    manager.notify(RING_TAG, NOTICE, notification)
    return true
  }

  fun ongoing(nonce: String, revision: String, label: String, muted: Boolean, connected: Boolean,
              sharing: Boolean): Notification {
    val builder = base(ACTIVE).setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      .setStyle(Notification.CallStyle.forOngoingCall(person(label), button("end", nonce)))
    if (connected) {
      val name = if (muted) "unmute" else "mute"
      builder.addAction(Notification.Action.Builder(null, if (muted) "Unmute" else "Mute",
        button(name, nonce, revision)).build())
    }
    if (sharing) builder.addAction(Notification.Action.Builder(null, "Stop sharing",
      button("stopScreen", nonce, revision)).build())
    return builder.build()
  }
}

// The owner may need several direct/relay attempts to authenticate the
// invitation. Keep that work eligible after Firebase and goAsync return.
// No FGS, mic, credentials, call IDs, persisted work or retry on expiry.
class RingResolution : JobService() {
  companion object {
    fun schedule(app: Context) {
      if (Build.VERSION.SDK_INT < 31) return
      // Quota or OEM refusal must not cancel the already running resolver.
      runCatching {
        val job = JobInfo.Builder(0x50455052, ComponentName(app, RingResolution::class.java))
          .setExpedited(true).build()
        app.getSystemService(JobScheduler::class.java)?.schedule(job)
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  @Volatile private var current: JobParameters? = null

  override fun onStartJob(params: JobParameters): Boolean {
    if (!supportsRinging) return false
    current = params
    val finish: () -> Unit = {
      main.post {
        if (current === params) {
          current = null
          jobFinished(params, false)
        }
      }
    }
    main.postDelayed({ finish() }, 30_000)
    IncomingCalls.worker.execute {
      if (current === params) try {
        IncomingCalls.retainRing(applicationContext, finish)
      } catch (_: Exception) { finish() }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    if (current === params) current = null
    return false
  }
}

class RingReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (!supportsRinging) return
    val pending = goAsync()
    val app = context.applicationContext
    // Audio setup and teardown can block on vendor drivers. Bound the
    // broadcast lifetime independently from that worker.
    val main = Handler(Looper.getMainLooper())
    val timeout = Runnable { pending.finish() }
    main.postDelayed(timeout, if (intent.action == "ring") 8000L else 5000L)
    fun finish() {
      main.post { if (main.hasCallbacks(timeout)) { main.removeCallbacks(timeout); pending.finish() } }
    }
    fun waitForHandoff() {
      if (!main.hasCallbacks(timeout)) return
      if (!IncomingCalls.needsReceiver(intent.getStringExtra("event"))) return finish()
      IncomingCalls.worker.schedule({ waitForHandoff() }, 100, TimeUnit.MILLISECONDS)
    }
    IncomingCalls.worker.execute {
      try {
        if (IncomingCalls.receive(app, intent)) {
          // Let a stop, decline or redial through promptly. Terminal
          // requests retain their existing bounded cleanup window.
          if (intent.action == "ring") waitForHandoff()
          return@execute
        }
      } catch (_: Exception) {
        IncomingCalls.abort()
      }
      finish()
    }
  }
}

// Started only by an explicit notification, foreground or Telecom answer.
// No automatic restarts, microphone activation, or JS runtime dependency.
@SuppressLint("NewApi")
class RingService : Service() {
  @Volatile internal var revision = ""
    private set
  private var nonce: String? = null
  private var wake: PowerManager.WakeLock? = null
  @Volatile internal var stopped = false
    private set

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (nonce != null) return START_NOT_STICKY
    val key = intent?.getStringExtra("nonce")
    if (!supportsRinging || intent?.action != "answer" || key.isNullOrEmpty()) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    nonce = key
    try {
      check(RingAlerts(this).allowed())
      refresh("Answering…", false, false)
      wake = getSystemService(PowerManager::class.java)!!.newWakeLock(
        PowerManager.PARTIAL_WAKE_LOCK, "Pepper:IncomingCall"
      ).apply { setReferenceCounted(false); acquire(30000L) }
      IncomingCalls.worker.execute {
        try {
          if (!IncomingCalls.answer(this, key, intent.getStringExtra("telecom"), intent.getStringExtra("mirror"))) finish()
        } catch (_: Exception) {
          IncomingCalls.abort()
          finish()
        }
      }
    } catch (_: RuntimeException) {
      // A revoked permission or a denied foreground start cannot grant
      // answer consent. The original notification can still open Pepper.
      finish()
    }
    return START_NOT_STICKY
  }

  private var label = ""
  private var muted = false
  private var connected = false
  private var stopScreen: (() -> Unit)? = null

  @Synchronized internal fun refresh(label: String, muted: Boolean, connected: Boolean) {
    check(!stopped)
    this.label = label
    this.muted = muted
    this.connected = connected
    revision = UUID.randomUUID().toString()
    val sharing = stopScreen != null
    val notice = RingAlerts(this).ongoing(checkNotNull(nonce), revision,
      if (sharing) "Sharing your screen" else label, muted, connected, sharing)
    val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
      (if (sharing) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
    startForeground(NOTICE, notice, types)
  }

  @Synchronized internal fun projection(stop: (() -> Unit)?): Boolean {
    if (stopped || !connected || !BuildConfig.CALL_PROJECTION || Build.VERSION.SDK_INT < 34) return false
    if (stop != null && stopScreen != null) return false
    stopScreen = stop
    return try {
      if (stop != null) check(RingAlerts(this).run { allowed(answered = true) && visible(true) })
      refresh(label, muted, connected)
      true
    } catch (_: RuntimeException) {
      stopScreen = null
      try { refresh(label, muted, connected) } catch (_: RuntimeException) { finish() }
      false
    }
  }

  @Synchronized internal fun stopSharing(expected: String? = revision) {
    if (expected == revision) stopScreen?.let { stop -> Handler(Looper.getMainLooper()).post { stop() } }
  }

  internal fun renew(ms: Long) {
    if (!stopped) wake?.acquire(ms.coerceIn(1L, 45000L))
  }

  @Synchronized internal fun finish() {
    stopped = true
    stopSharing()
    stopScreen = null
    runCatching { wake?.takeIf { it.isHeld }?.release() }
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    stopped = true
    stopSharing()
    runCatching { wake?.takeIf { it.isHeld }?.release() }
    IncomingCalls.worker.execute { IncomingCalls.destroyed(this) }
    super.onDestroy()
  }
}
