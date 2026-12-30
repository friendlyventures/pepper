package com.friendlyventures.pepper.iroh

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal object RingNative {
  init { System.loadLibrary("pepper_iroh") }
  external fun open(home: ByteArray, credential: ByteArray, event: ByteArray, expires: Long): Long
  external fun status(handle: Long): ByteArray?
  external fun answer(handle: Long): Boolean
  external fun decline(handle: Long): Boolean
  external fun audio(handle: Long, active: Boolean, muted: Boolean): Long
  external fun close(handle: Long)
}

// All state and storage operations run on one serial worker, including
// JS, push, service, notification callbacks and delayed status checks.
internal object IncomingCalls {
  val worker = ScheduledThreadPoolExecutor(1)
  @Volatile var listener = WeakReference<PepperIrohModule>(null)
  private class Session(val app: Context, val inbox: RingInbox, val ticket: Invitation, val handle: Long) {
    val progress = RingProgress(ticket)
    val alerts = RingAlerts(app)
    val lease = CallLease(ticket.event, SystemClock::elapsedRealtime)
    var service: RingService? = null
    var system: SystemCall? = null
    var audio: VoiceAudioIO? = null
    var posted = false
    var releaseJob: (() -> Unit)? = null
    var visibleAfter = Long.MAX_VALUE
    var renewAt = 0L
    var muted = false
  }

  @Volatile private var session: Session? = null
  val ownsAlert get() = session != null
  private fun now() = System.currentTimeMillis()
  private fun preferences(app: Context) = app.getSharedPreferences("pepper-ring-installation", Context.MODE_PRIVATE)
  private fun wake(app: Context, value: String) = preferences(app).edit().putString("lastWake", value).apply()
  private fun changed(token: Boolean = false) {
    runCatching { listener.get()?.ringChanged(token) }
  }

  fun configure(app: Context, input: String): Boolean {
    val config = RingConfig.parse(input, now()) ?: return false
    if (!supportsRinging || !RingAlerts(app).allowed(create = true)) return false
    val store = RingStore(app)
    val previous = session?.inbox ?: store.read(now())
    val next = RingInbox(config, preferences(app).getString("fid", null))
    if (previous != null && previous.config.same(config)) {
      next.pending = previous.pending
      next.stopped.putAll(previous.stopped)
      if (previous.config.expires == config.expires && previous.installation == next.installation) return true
    } else {
      clear(app)
    }
    store.write(next)
    session?.inbox?.config = config
    changed()
    return true
  }

  fun clear(app: Context, invalidated: Boolean = false) {
    try {
      session?.let { finish(it, forget = true) }
      RingAlerts(app).cancel()
    } finally {
      RingStore(app).erase()
      preferences(app).edit().remove("lastWake").apply()
      changed(invalidated)
    }
  }

  fun directory(app: Context, pairing: String, json: String): Boolean {
    if (!supportsRinging) return false
    val store = RingStore(app)
    val s = session
    val config = s?.inbox?.config ?: store.read(now())?.config ?: return false
    if (pairing != config.pairing) return false
    val ok = store.replaceDirectory(pairing, json)
    if (s != null && s.posted && !s.progress.answered) {
      // Remove an old name immediately if previews were disabled or the
      // contact was removed. Never replay the ringtone during an update.
      if (s.alerts.allowed() && s.alerts.visible(false)) {
        s.alerts.incoming(s.ticket, pairing, s.progress.peer, update = true)
      } else if (!s.alerts.allowed()) finish(s)
    }
    return ok
  }

  fun status(app: Context): String {
    val available = supportsRinging && runCatching { RingAlerts(app).allowed() }.getOrDefault(false)
    // Turning off future rings does not revoke an answered call. Its own
    // channel and microphone permission remain mandatory.
    if (!available) session?.let { active ->
      val ongoing = active.service != null &&
        runCatching { active.alerts.allowed(answered = true) }.getOrDefault(false)
      if (!ongoing) finish(active)
    }
    val s = session
    val config = s?.inbox?.config ?: RingStore(app).read(now())?.config
    return JSONObject().put("active", s != null).put("available", available)
      .put("lastWake", preferences(app).getString("lastWake", null))
      .put("pairing", config?.pairing).put("expiresAt", config?.expires)
      .put("callId", s?.progress?.callId ?: JSONObject.NULL)
      .put("state", s?.progress?.state ?: "idle")
      .put("muted", s?.muted ?: false).toString()
  }

  fun present(app: Context, event: String, expires: Long, cold: Boolean = false): Boolean {
    fun refuse(reason: String): Boolean {
      if (cold) wake(app, reason)
      return false
    }
    session?.let { return it.ticket.matches(event, expires) }
    if (!supportsRinging) return false
    if (cold) wake(app, "received")
    val store = RingStore(app)
    val inbox = store.read(now()) ?: return refuse("unregistered")
    if (!RingAlerts(app).allowed(create = true)) return refuse("unavailable")
    val ticket = inbox.present(event, expires, now()) ?: return refuse("expired")
    if (!VoiceAudioIO.available(app)) return refuse("busy")
    val s = open(app, inbox, ticket) ?: return refuse("failed")
    if (cold) {
      wake(app, "resolving")
      store.write(inbox)
      RingResolution.schedule(app)
    }
    poll(s)
    return session === s
  }

  private fun open(app: Context, inbox: RingInbox, ticket: Invitation): Session? {
    if (session != null || !ticket.valid(now()) || !RingAlerts(app).allowed() ||
      !VoiceAudioIO.available(app)) return null
    val config = inbox.config
    val handle = RingNative.open(config.owner.encodeToByteArray(), config.credential.encodeToByteArray(),
      ticket.event.encodeToByteArray(), ticket.expires)
    if (handle == 0L) return null
    return Session(app, inbox, ticket, handle).also {
      session = it
      CallTones.systemRing()
      changed()
    }
  }

  // The scheduled job carries no payload. A cold start after process death
  // must still have its original, unexpired encrypted ticket and pass the
  // same owner authentication. Never restore a previously answered call.
  fun retainRing(app: Context, done: () -> Unit) {
    if (session == null) {
      val pending = RingStore(app).read(now())?.pending
      if (pending != null) present(app, pending.event, pending.expires)
    }
    val s = session
    if (s == null || s.progress.answered || !s.ticket.valid(now())) return done()
    s.releaseJob?.invoke()
    s.releaseJob = done
  }

  // A notification can outlive its process. Re-resolve from scratch using
  // the stored one-time invitation, never an account or an old media grant.
  private fun fromButton(app: Context, nonce: String): Session? {
    session?.let { return it.takeIf { it.ticket.nonce == nonce } }
    val inbox = RingStore(app).read(now()) ?: return null
    val ticket = inbox.pending?.takeIf { it.nonce == nonce } ?: return null
    return open(app, inbox, ticket)
  }

  fun answer(service: RingService, nonce: String, transaction: String?): Boolean {
    if (service.stopped) return false
    // Unlike a notification, an external transaction must not survive its
    // original process, authenticated invitation or callback deadline.
    val s = (if (transaction != null) session?.takeIf {
      it.system?.ended == false && it.progress.systemAnswerAllowed(nonce, transaction, now())
    } else fromButton(service.applicationContext, nonce)) ?: return false
    if (s.service != null) return false
    if (s.system?.ended == true || !s.alerts.allowed() || !VoiceAudioIO.available(s.app, s.system != null) ||
      !s.progress.answer(now()) || !RingNative.answer(s.handle)) {
      finish(s)
      return false
    }
    s.service = service
    s.releaseJob?.invoke()
    s.releaseJob = null
    wake(s.app, "answered")
    s.system?.answered()
    s.visibleAfter = SystemClock.elapsedRealtime() + 2000
    s.inbox.retire(s.ticket.event, s.ticket.expires, now())
    RingStore(s.app).write(s.inbox)
    s.alerts.cancel()
    if (!s.posted) poll(s)
    return true
  }

  fun receive(app: Context, intent: Intent): Boolean {
    when (intent.action) {
      "invalidate" -> {
        val bound = session?.inbox ?: RingStore(app).read(now())
        if (bound?.invalidatedBy(intent.getStringExtra("previous")) != false) clear(app, invalidated = true)
      }
      "ring", "stop" -> {
        val event = intent.getStringExtra("event") ?: return false
        val expires = intent.getStringExtra("expires")?.toLongOrNull() ?: return false
        if (intent.action == "ring") return present(app, event, expires, cold = true)
        val s = session
        if (s != null && s.ticket.matches(event, expires)) {
          // Stop may mean another device answered, or that our own answer
          // won the race. Only the authenticated worker may end a winner.
          if (!s.progress.answered) {
            finish(s)
            wake(app, "stopped")
          }
        } else {
          val inbox = s?.inbox ?: RingStore(app).read(now()) ?: return false
          if (s == null && event !in inbox.stopped) wake(app, "stopped")
          if (inbox.retire(event, expires, now())) RingAlerts(app).cancel()
          RingStore(app).write(inbox)
        }
      }
      "decline" -> {
        val s = fromButton(app, intent.getStringExtra("nonce") ?: return false) ?: return false
        if (!s.progress.answered) {
          RingNative.decline(s.handle)
          finish(s)
          return true
        }
      }
      "end", "mute", "unmute" -> {
        val s = session ?: return false
        if (s.ticket.nonce != intent.getStringExtra("nonce") || s.service == null) return false
        if (intent.action == "end") finish(s)
        else if (s.service?.revision == intent.getStringExtra("revision"))
          action(s.progress.callId.orEmpty(), intent.action.orEmpty())
      }
    }
    return false
  }

  fun action(callId: String, action: String): Boolean {
    val s = session ?: return false
    if (callId != s.progress.callId || !s.progress.connected || s.audio == null) return false
    if (action == "end") {
      finish(s)
      return true
    }
    if (action != "mute" && action != "unmute") return false
    val mute = action == "mute"
    if (RingNative.audio(s.handle, true, mute) == 0L) {
      finish(s)
      return false
    }
    s.muted = mute
    refresh(s)
    changed()
    return true
  }

  private fun refresh(s: Session) {
    val label = when (s.progress.state) {
      "connected" -> if (s.muted) "Microphone muted" else "Pepper voice call"
      "reconnecting" -> "Reconnecting…"
      else -> "Answering…"
    }
    s.service?.refresh(label, s.muted, s.progress.connected)
  }

  private fun poll(s: Session) {
    if (session !== s) return
    try {
      if (!advance(s)) return finish(s)
    } catch (_: Exception) {
      return finish(s)
    }
    worker.schedule({ poll(s) }, 200L, TimeUnit.MILLISECONDS)
  }

  private fun advance(s: Session): Boolean {
    val before = s.progress.state
    val status = RingNative.status(s.handle)?.decodeToString() ?: return false
    val ms = s.progress.update(status, now())
    val service = s.service
    val elapsed = SystemClock.elapsedRealtime()
    if (ms <= 0 || !s.alerts.allowed(answered = service != null) || service?.stopped == true ||
        now() >= s.inbox.config.expires || elapsed >= s.visibleAfter && !s.alerts.visible(service != null)) return false
    if (service == null && s.progress.state == "ringing" && !s.posted) {
      RingStore(s.app).write(s.inbox)
      s.alerts.incoming(s.ticket, s.inbox.config.pairing, s.progress.peer)
      s.posted = true
      wake(s.app, "posted")
      s.visibleAfter = elapsed + 2000
      // Never add a raw wake or a resolving ticket to Telecom. The user's
      // existing CallStyle notification remains the primary ring surface.
      s.system = SystemCall.add(s.app, outgoing = false, answer = {
        session === s && s.ticket.valid(now()) && s.alerts.allowed() &&
          s.app.startForegroundService(Intent(s.app, RingService::class.java).setAction("answer")
            .putExtra("nonce", s.ticket.nonce).putExtra("telecom", s.progress.transaction)) != null
      }) { rejected ->
        worker.execute {
          if (session === s) {
            if (rejected && !s.progress.answered) RingNative.decline(s.handle)
            finish(s)
          }
        }
      }
    }
    if (s.progress.won) {
      if (service == null || !s.lease.renew(ms.toDouble())) return false
      if (elapsed >= s.renewAt) {
        service.renew(ms)
        s.renewAt = elapsed + minOf(10000L, ms / 2)
      }
      if (s.audio == null) {
        val io = VoiceAudioIO(s.app, 0L, s.lease, {
          worker.execute { if (session === s) finish(s) }
        }, activate = { if (service.stopped) 0L else RingNative.audio(s.handle, true, s.muted) },
          retained = { !service.stopped }, callId = checkNotNull(s.progress.callId), system = s.system)
        s.audio = io
        // The authenticated winner stops a voice note for handoff now.
        // Wait for media connectivity before opening the call microphone.
        if (!io.reserve()) return false
      }
      if (s.progress.connected && !s.lease.running) {
        if (s.audio?.start() != true) return false
        s.lease.running = true
      }
    }
    if (before != s.progress.state) {
      refresh(s)
      changed()
    }
    return true
  }

  fun destroyed(service: RingService) {
    session?.takeIf { it.service === service }?.let { finish(it) }
  }

  fun abort() { session?.let { finish(it) } }

  private fun finish(s: Session, forget: Boolean = false) {
    if (session !== s) return
    session = null
    s.releaseJob?.invoke()
    s.releaseJob = null
    if (!s.posted && !s.progress.answered) wake(s.app, "failed")
    s.system?.close()
    s.lease.finish()
    RingNative.audio(s.handle, false, true)
    RingNative.close(s.handle)
    runCatching { s.audio?.close() }
    runCatching { s.alerts.cancel() }
    runCatching { s.service?.finish() }
    if (!forget) {
      s.inbox.retire(s.ticket.event, s.ticket.expires, now())
      runCatching { RingStore(s.app).write(s.inbox) }
    }
    changed()
  }
}
