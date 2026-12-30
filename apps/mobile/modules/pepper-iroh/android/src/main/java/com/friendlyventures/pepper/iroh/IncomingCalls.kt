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
  external fun presented(handle: Long): Boolean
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
    var pump = 0L
    @Volatile var visual: RingVisual? = null
    val openedAt = SystemClock.elapsedRealtime()
    var fresh = false
    var posted = false
    var acknowledged = false
    var visibleAfter = Long.MAX_VALUE
    var renewAt = 0L
    var muted = false
  }

  @Volatile private var session: Session? = null
  class RingVisual(
    val owner: PepperIrohModule, override val id: String, val session: CallVideoSession,
    override val lease: CallLease, private val service: RingService,
  ) : ProjectionOwner {
    override val context get() = service.applicationContext
    override fun retained() = lease.valid() && lease.running && !service.stopped &&
      visual(owner) === this
    override fun visible() = retained() && RingAlerts(context).run { allowed(answered = true) && visible(true) }
    override fun projection(stop: (() -> Unit)?) = (stop == null || retained()) && service.projection(stop)
  }

  fun visual(owner: PepperIrohModule) = session?.visual?.takeIf { it.owner === owner }

  // On the serial ringing worker only. Keep all authority, audio and the
  // deadline with the authenticated system winner. Never activate a handle
  // just because the app came to the foreground or received a wake.
  fun adoptVisual(owner: PepperIrohModule, id: String, event: String,
                  open: (Long) -> CallVideoSession?): Boolean {
    val s = session ?: return false
    if (s.ticket.event != event || s.progress.callId != id || !s.progress.answered ||
        s.progress.state != "connected" || s.pump == 0L || !s.lease.running ||
        !s.lease.valid() || s.service?.stopped != false || VoiceAudioIO.routes(id) == null ||
        listener.get() !== owner) return false
    s.visual?.let { return it.owner === owner }
    val video = open(s.pump) ?: return false
    s.visual = RingVisual(owner, id, video, s.lease, checkNotNull(s.service))
    return true
  }

  // The module teardown path has no JS arguments. All explicit withdrawals
  // must match both authenticated identifiers, even if a new call has begun.
  fun detachVisual(owner: PepperIrohModule, id: String? = null, event: String? = null): CallVideoSession? {
    val s = session ?: return null
    val video = s.visual?.takeIf { it.owner === owner } ?: return null
    if ((id != null || event != null) && (video.id != id || s.ticket.event != event)) return null
    s.visual = null
    video.session.close()
    return video.session
  }

  // A retiring Telecom call can own audio briefly after Pepper has closed
  // it. Recheck on the serial worker without blocking stops or answers.
  private class Opening(val inbox: RingInbox, val ticket: Invitation, val fresh: Boolean)
  private var opening: Opening? = null
  private var fallback: Invitation? = null
  private var protectedEvent: String? = null
  private var releaseJob: (() -> Unit)? = null
  // Android serializes later broadcasts while this one is pending. Keep
  // fallback process protection only until the scheduled job takes over,
  // this alert is confirmed, or the event has left the worker.
  fun needsReceiver(event: String?) = event != null && event == protectedEvent && releaseJob == null &&
    session?.let { it.ticket.event == event && it.acknowledged } != true

  private fun release() {
    protectedEvent = null
    releaseJob?.invoke()
    releaseJob = null
  }
  private fun protect(app: Context, event: String) {
    if (protectedEvent == event) return
    protectedEvent = event
    RingResolution.schedule(app)
  }
  private fun inbox(app: Context) = session?.inbox ?: opening?.inbox ?: RingStore(app).read(now())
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
    val previous = inbox(app)
    val next = RingInbox(config, preferences(app).getString("fid", null))
    if (previous != null && previous.config.same(config)) {
      next.pending = previous.pending
      next.waiting = previous.waiting
      next.stopped.putAll(previous.stopped)
      if (previous.config.expires == config.expires && previous.installation == next.installation) return true
    } else {
      clear(app)
    }
    store.write(next)
    if (previous != null && previous.config.same(config)) {
      previous.config = config
      previous.installation = next.installation
    }
    changed()
    return true
  }

  fun clear(app: Context, invalidated: Boolean = false) {
    try {
      opening = null
      fallback = null
      release()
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
        s.alerts.incoming(s.ticket, pairing, s.progress, update = true)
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
    val inbox = inbox(app)
    val config = inbox?.config
    val released = fallback?.takeIf { s == null && opening == null && it.valid(now()) &&
      inbox?.stopped?.get(it.event) == it.expires && RingAlerts(app).allowsForeground() && VoiceAudioIO.available(app) }
    return JSONObject().put("active", s != null || opening != null).put("available", available)
      .put("fallbackEvent", released?.event)
      .put("resolvingEvent", s?.takeIf { stalled(it) }?.ticket?.event)
      .put("ringingEvent", s?.takeIf { mirrorable(it) }?.ticket?.event)
      .put("lastWake", preferences(app).getString("lastWake", null))
      .put("pairing", config?.pairing).put("expiresAt", config?.expires)
      .put("callId", s?.progress?.callId ?: JSONObject.NULL)
      .put("state", s?.progress?.state ?: if (opening != null) "resolving" else "idle")
      .put("muted", s?.muted ?: false).toString()
  }

  fun present(app: Context, event: String, expires: Long, cold: Boolean = false): Boolean {
    fun refuse(reason: String): Boolean {
      if (cold) wake(app, reason)
      return false
    }
    if (!supportsRinging) return false
    val s = session
    if (s?.ticket?.matches(event, expires) == true || opening?.ticket?.matches(event, expires) == true) {
      // Foreground sync can beat FCM. The later push still needs to
      // protect this resolver if the user is leaving the app.
      if (cold && s?.progress?.answered != true) protect(app, event)
      return true
    }
    if (s?.ticket?.event == event) return refuse("expired")
    if (cold) wake(app, "received")
    val inbox = inbox(app) ?: return refuse("unregistered")
    if (!RingAlerts(app).allowed(create = true)) return refuse("unavailable")
    val old = inbox.pending
    val active = s != null || opening != null
    if (inbox.present(event, expires, now(), active) == null) return refuse("expired")
    fallback = null
    RingStore(app).write(inbox)
    if (cold) protect(app, event)
    if (active) return true
    val ticket = inbox.pending ?: return false
    if (cold) wake(app, "resolving")
    val request = Opening(inbox, ticket, fresh = ticket !== old)
    opening = request
    start(app, request)
    return session != null || opening != null
  }

  // Read the just-persisted inbox again so a successor can never inherit
  // the previous request's handle, answer grant or Telecom transaction.
  private fun resumeWaiting(app: Context, inbox: RingInbox): Boolean {
    val next = inbox.waiting ?: return false
    return runCatching { present(app, next.event, next.expires) }.getOrDefault(false)
  }

  private fun start(app: Context, request: Opening, attempt: Int = 0) {
    if (opening !== request) return
    try {
      tryOpen(app, request, attempt)
    } catch (_: Exception) {
      // A failed Android service lookup or a disk error must not leave
      // the event permanently resolving, nor hand out a fallback.
      if (opening === request) opening = null
      release()
      wake(app, "failed")
      changed()
    }
  }

  private fun tryOpen(app: Context, request: Opening, attempt: Int) {
    val inbox = request.inbox
    val ticket = request.ticket
    val alerts = RingAlerts(app)
    if (!ticket.valid(now()) || now() >= inbox.config.expires || !alerts.allowed()) {
      opening = null
      inbox.retire(ticket.event, ticket.expires, now())
      RingStore(app).write(inbox)
      if (resumeWaiting(app, inbox)) return
      release()
      changed()
      return
    }
    val s = open(app, inbox, ticket)
    if (s != null) {
      s.fresh = request.fresh
      opening = null
      poll(s)
    } else if (attempt < 4) {
      worker.schedule({ start(app, request, attempt + 1) }, 100L shl attempt, TimeUnit.MILLISECONDS)
    } else {
      opening = null
      // Only a fresh ticket that never obtained a native handle may
      // fall back. Persist its tombstone before notifying the foreground.
      inbox.retire(ticket.event, ticket.expires, now())
      RingStore(app).write(inbox)
      if (resumeWaiting(app, inbox)) return
      release()
      val available = VoiceAudioIO.available(app)
      if (request.fresh && available && alerts.allowsForeground()) fallback = ticket
      wake(app, if (available) "failed" else "busy")
      changed()
    }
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
    if (session == null && opening == null) {
      val inbox = inbox(app)
      val pending = inbox?.pending ?: inbox?.waiting
      if (pending != null) present(app, pending.event, pending.expires)
    }
    val s = session
    if (opening == null && (s == null || s.inbox.waiting == null &&
        (s.progress.answered || !s.ticket.valid(now())))) return done()
    releaseJob?.invoke()
    releaseJob = done
  }

  // A notification can outlive its process. Re-resolve from scratch using
  // the stored one-time invitation, never an account or an old media grant.
  private fun fromButton(app: Context, nonce: String): Session? {
    session?.let { return it.takeIf { it.ticket.nonce == nonce } }
    if (opening != null) return null
    val inbox = RingStore(app).read(now()) ?: return null
    val ticket = inbox.pending?.takeIf { it.nonce == nonce } ?: return null
    return open(app, inbox, ticket)
  }

  // Allow one complete scoped exchange (4s) plus retry overhead. Never
  // transfer a restored ticket, a pending successor, a posted alert or
  // a user decision. The foreground must see the same authenticated event.
  private fun stalled(s: Session) = s.fresh && !s.posted && !s.progress.answered &&
    s.service == null && s.system == null && s.progress.state == "resolving" &&
    s.inbox.waiting == null && s.inbox.pending === s.ticket &&
    SystemClock.elapsedRealtime() - s.openedAt >= 4500 && s.ticket.valid(now()) &&
    now() < s.progress.ringDeadline && now() < s.inbox.config.expires

  fun releasePending(event: String, expires: Long): Boolean {
    val s = session ?: return false
    if (!s.ticket.matches(event, expires) || !stalled(s) || !s.alerts.allowsForeground() ||
        !VoiceAudioIO.available(s.app)) return false
    // Read the worker again on the serial queue: a positive resolution,
    // a denial or an expiry since the last poll all veto the handoff.
    val raw = RingNative.status(s.handle)?.decodeToString() ?: return false
    val status = JSONObject(raw)
    if (status.optString("state") != "resolving" || !status.isNull("callId") ||
        status.optLong("expiresAt") <= now()) return false
    finish(s)
    val saved = RingStore(s.app).read(now()) ?: return false
    if (!saved.config.same(s.inbox.config) || saved.pending != null || saved.stopped[event] != expires) return false
    fallback = s.ticket
    return true
  }

  // The foreground controls mirror the current system alert. A retained
  // button must never answer a redial or revive an alert after process death.
  private fun mirrorable(s: Session) = s.posted && s.service == null && s.system?.ended != true &&
    !s.progress.answered && s.progress.state == "ringing" && s.ticket.valid(now()) &&
    now() < s.progress.ringDeadline && now() < s.inbox.config.expires &&
    s.alerts.foregroundAllowed() && s.alerts.presented()

  fun decide(id: String, event: String, answer: Boolean): Boolean {
    val s = session ?: return false
    if (s.progress.callId != id || s.ticket.event != event || !mirrorable(s)) return false
    if (!answer) {
      RingNative.decline(s.handle)
      finish(s)
      return true
    }
    return s.app.startForegroundService(Intent(s.app, RingService::class.java).setAction("answer")
      .putExtra("nonce", s.ticket.nonce).putExtra("mirror", s.progress.transaction)) != null
  }

  fun answer(service: RingService, nonce: String, transaction: String?, mirror: String? = null): Boolean {
    if (service.stopped) return false
    // Unlike a notification, an external transaction must not survive its
    // original process, authenticated invitation or callback deadline.
    val s = (if (mirror != null) session?.takeIf {
      it.progress.systemAnswerAllowed(nonce, mirror, now()) && mirrorable(it)
    } else if (transaction != null) session?.takeIf {
      it.system?.ended == false && it.progress.systemAnswerAllowed(nonce, transaction, now())
    } else fromButton(service.applicationContext, nonce)) ?: return false
    if (s.service != null) return false
    if (s.system?.ended == true || !s.alerts.allowed() || !VoiceAudioIO.available(s.app, s.system != null) ||
      !s.progress.answer(now()) || !RingNative.answer(s.handle)) {
      finish(s)
      return false
    }
    s.service = service
    release()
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
        val bound = inbox(app)
        if (bound?.invalidatedBy(intent.getStringExtra("previous")) != false) clear(app, invalidated = true)
      }
      "ring", "stop" -> {
        val event = intent.getStringExtra("event") ?: return false
        val expires = intent.getStringExtra("expires")?.toLongOrNull() ?: return false
        if (intent.action == "ring") return present(app, event, expires, cold = true)
        if (fallback?.matches(event, expires) == true) fallback = null
        val s = session
        if (s != null && s.ticket.matches(event, expires)) {
          // Stop may mean another device answered, or that our own answer
          // won the race. Only the authenticated worker may end a winner.
          if (!s.progress.answered) {
            finish(s)
            wake(app, "stopped")
          }
        } else {
          val inbox = inbox(app) ?: return false
          if (s == null && event !in inbox.stopped) wake(app, "stopped")
          val cancelStart = opening?.ticket?.matches(event, expires) == true
          if (cancelStart) opening = null
          val retired = inbox.retire(event, expires, now())
          if (retired) RingAlerts(app).cancel()
          RingStore(app).write(inbox)
          if (s == null && (cancelStart || retired) && !resumeWaiting(app, inbox)) release()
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
      "end", "mute", "unmute", "stopScreen" -> {
        val s = session ?: return false
        if (s.ticket.nonce != intent.getStringExtra("nonce") || s.service == null) return false
        if (intent.action == "end") finish(s)
        else if (intent.action == "stopScreen") s.service?.stopSharing(intent.getStringExtra("revision"))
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
      if (!s.alerts.incoming(s.ticket, s.inbox.config.pairing, s.progress)) return false
      s.posted = true
      wake(s.app, "posted")
      s.visibleAfter = elapsed + 2000
      // Never add a raw wake or a resolving ticket to Telecom. The user's
      // existing call notification remains the primary ring surface.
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
    } else if (service == null && s.posted && !s.acknowledged && s.progress.state == "ringing" &&
               !s.progress.answered && s.system?.ended != true && session === s) {
      // notify() only submits a request. Wait for a later poll to find this
      // session's own notification. A missing receipt never ends a call.
      s.acknowledged = runCatching { s.alerts.presented() && RingNative.presented(s.handle) }.getOrDefault(false)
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
        }, activate = {
          if (service.stopped) 0L else RingNative.audio(s.handle, true, s.muted).also { s.pump = it }
        },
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
    if (!s.posted && !s.progress.answered) wake(s.app, "failed")
    s.system?.close()
    s.lease.finish()
    s.visual?.session?.close()
    RingNative.audio(s.handle, false, true)
    RingNative.close(s.handle)
    runCatching { s.audio?.close() }
    runCatching { s.alerts.cancel() }
    runCatching { s.service?.finish() }
    if (!forget) {
      s.inbox.retire(s.ticket.event, s.ticket.expires, now())
      val saved = runCatching { RingStore(s.app).write(s.inbox) }.isSuccess
      if (saved && resumeWaiting(s.app, s.inbox)) return
    }
    release()
    changed()
  }
}
