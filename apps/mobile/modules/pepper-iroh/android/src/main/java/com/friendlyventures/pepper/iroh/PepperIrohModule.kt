package com.friendlyventures.pepper.iroh

import android.Manifest.permission.RECORD_AUDIO
import android.Manifest.permission.CAMERA
import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Build
import android.content.Intent
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import java.util.concurrent.atomic.AtomicInteger
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay

class PepperIrohModule : Module() {
  // Discover capabilities without opening the camera or asking for a grant.
  // A device without a front camera can still present or watch a screen.
  private val cameraEnabled get() = CallVideoCodecs.camera &&
    appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_CAMERA_FRONT) == true
  private val flipEnabled get() = cameraEnabled &&
    appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_CAMERA) == true
  private val projectionEnabled get() = BuildConfig.CALL_PROJECTION && Build.VERSION.SDK_INT >= 34 &&
    CallVideoCodecs.sendScreen &&
    appContext.reactContext?.getSystemService(MediaProjectionManager::class.java) != null
  private val groupEnabled = true
  private val displays = CallVideoDisplays()
  @Volatile private var cameraMode = "auto"
  private val main = Handler(Looper.getMainLooper())
  private val foreground get() = (appContext.reactContext as? ReactContext)?.lifecycleState == LifecycleState.RESUMED
  private val voice = VoiceSession(
    VoiceNative,
    authorized = {
      foreground && appContext.reactContext?.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    },
    now = SystemClock::elapsedRealtime,
    retired = { lease -> main.post { retire(lease) } },
    audio = { handle, lease, interrupted ->
      VoiceAudioIO(checkNotNull(appContext.reactContext).applicationContext, handle, lease, interrupted)
    },
  )
  // One main-thread owner. Neither a previous notification nor a delayed
  // service start can acquire a new call with a different lease.
  private var ongoing: OngoingCall? = null
  private val group = GroupSession(voice, GroupNative) { handle, lease, interrupted ->
    VoiceAudioIO(checkNotNull(appContext.reactContext).applicationContext, handle, lease, interrupted, group = true)
  }
  private val groupDeadline = object : Runnable {
    override fun run() {
      main.removeCallbacks(this)
      group.checkDeadline()?.let { main.postDelayed(this, it) }
    }
  }

  private fun groupSlot(value: Double) = when (value) {
    1.0 -> 1
    2.0 -> 2
    else -> 0
  }
  private var watched: CallLease? = null
  private var lost: Long? = null
  private val deadlineCheck = object : Runnable {
    override fun run() {
      val lease = watched ?: return
      if (voice.lease() !== lease) return
      val now = SystemClock.elapsedRealtime()
      val permission = appContext.reactContext?.checkSelfPermission(RECORD_AUDIO)
      if (lease.running && lease.valid()) {
        val healthy = runCatching { voice.alive(lease.id) }.getOrDefault(false)
        lost = if (healthy) null else lost ?: now
      }
      if (!lease.valid() || permission != PackageManager.PERMISSION_GRANTED ||
          lost?.let { now - it >= 30_000 } == true) {
        voice.interrupt(lease)
        return
      }
      main.postDelayed(this, lease.remaining().coerceIn(1L, 1000L))
    }
  }

  private fun action(lease: CallLease, name: String, id: String = lease.id) {
    val data = mutableMapOf<String, Any>("id" to id, "action" to name)
    if (name == "mute") data["muted"] = lease.muted
    // The native command is already applied even when React is tearing down.
    if ((appContext.reactContext as? ReactContext)?.hasActiveReactInstance() == true) sendEvent("onVoiceAction", data)
  }

  private fun retire(lease: CallLease) {
    sharing?.takeIf { it.call.lease === lease }?.finish()
    ongoing?.takeIf { it.lease === lease }?.let { it.dismiss(); ongoing = null }
    if (watched === lease) {
      main.removeCallbacks(deadlineCheck)
      watched = null
      lost = null
      action(lease, "end")
    }
  }

  private fun watch(lease: CallLease) {
    if (!lease.armed || !lease.valid() || voice.lease() !== lease) return
    if (watched !== lease) {
      watched?.let(::retire)
      watched = lease
    }
    main.removeCallbacks(deadlineCheck)
    main.postDelayed(deadlineCheck, lease.remaining().coerceIn(1L, 1000L))
    if (!lease.running) return
    ongoing?.let { it.service?.renew(it); return }
    val context = appContext.reactContext?.applicationContext ?: return
    val call = OngoingCall(context, lease, { foreground },
      end = { voice.interrupt(lease) },
      mute = { muted ->
        if (voice.lease() === lease && voice.mute(lease.id, muted)) {
          ongoing?.let { it.service?.refresh(it) }
          action(lease, "mute")
        }
      })
    ongoing = call
    call.begin()
  }

  private suspend fun connectVoice(id: String, remote: String, muted: Boolean, observed: Boolean): Boolean {
    val connected = withContext(Dispatchers.IO) { voice.connect(id, remote, muted, observed) }
    if (connected) main.post { voice.lease(id)?.let(::watch) }
    return connected
  }

  private var permission: Promise? = null
  private var mediaPermission = false
  private var incomingPermission = false
  private var received = false
  private val deadline = Runnable { finishPermission(false) }

  private fun finishPermission(grant: Boolean) {
    val pending = permission ?: return
    permission = null
    main.removeCallbacks(deadline)
    pending.resolve(grant && if (incomingPermission) incomingAllowed()
      else (!mediaPermission || hasCameraPermission()) && voice.consent())
  }

  private fun incomingAllowed() = supportsRinging && foreground && runCatching {
    RingAlerts(checkNotNull(appContext.reactContext)).allowed(create = true)
  }.getOrDefault(false)

  private fun requestVoice(promise: Promise, media: Boolean = false, incoming: Boolean = false) {
    val activity = appContext.currentActivity
    val permissions = appContext.permissions
    if ((incoming && !supportsRinging) || (media && !cameraEnabled) || upgrade != null || permission != null ||
        activity == null || activity.isFinishing || activity.isDestroyed ||
        !foreground || permissions == null || !activity.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) {
      promise.resolve(false)
      return
    }
    val required = when {
      media -> arrayOf(RECORD_AUDIO, CAMERA)
      incoming && Build.VERSION.SDK_INT >= 33 -> arrayOf(RECORD_AUDIO, android.Manifest.permission.POST_NOTIFICATIONS)
      else -> arrayOf(RECORD_AUDIO)
    }
    if (required.all { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) {
      promise.resolve(if (incoming) incomingAllowed() else voice.consent())
      return
    }
    permission = promise
    mediaPermission = media
    incomingPermission = incoming
    received = false
    main.postDelayed(deadline, 60_000)
    // The microphone prompt itself can pause the Activity. Wait for both
    // the result and resume; permission alone never starts voice I/O.
    try {
      permissions.askForPermissions({
        main.post {
          if (permission === promise) {
            received = true
            if (foreground) finishPermission(true)
          }
        }
      }, *required)
    } catch (_: Exception) {
      if (permission === promise) finishPermission(false)
    }
  }

  private fun hasCameraPermission() = foreground &&
    appContext.reactContext?.checkSelfPermission(CAMERA) == PackageManager.PERMISSION_GRANTED

  private fun visuals(id: String) = voice.visual(id) as? CallVideoSession
    ?: IncomingCalls.visual(this)?.takeIf { it.id == id }?.session

  private val callViews = java.util.WeakHashMap<PepperCallVideo, Unit>()

  private fun showPicture(activity: Activity, requested: String): Boolean {
    if (!foreground || activity !== appContext.currentActivity || upgrade != null || permission != null ||
        sharing?.started == false || !BuildConfig.CALL_CONTINUATION) return false
    val id = voice.lease()?.id ?: IncomingCalls.visual(this)?.id ?: return false
    if (requested != id || callViews.keys.none { it.showing(id) }) return false
    val session = visuals(id) ?: return false
    return CallPictureActivity.open(activity, session, {
      visuals(id) === session && (voice.lease(id)?.retained() == true ||
        IncomingCalls.visual(this)?.let { it.id == id && it.retained() } == true)
    }) { host ->
      PepperCallVideo(host, appContext).apply {
        callId = id
        contentFit = "contain"
        floating = true
        bind(displays)
      }
    }
  }

  private fun videoSession(id: String, handle: Long): CallVideoSession {
    val context = checkNotNull(appContext.reactContext).applicationContext
    val power = context.getSystemService(android.os.PowerManager::class.java)
    fun thermal() = Build.VERSION.SDK_INT >= 29 &&
      (power?.currentThermalStatus ?: 0) >= android.os.PowerManager.THERMAL_STATUS_MODERATE
    val quality = CameraQuality({ cameraMode }, ::thermal, { CallVideoCodecs.cameraReceive })
    val screenQuality = ScreenQuality(::thermal, { CallVideoCodecs.screenReceive })
    lateinit var session: CallVideoSession
    fun cameraAllowed() = hasCameraPermission() ||
      (picker?.retains(session) == true && context.checkSelfPermission(CAMERA) == PackageManager.PERMISSION_GRANTED)
    session = CallVideoSession(id, handle, displays, ::cameraAllowed, { handler ->
      CameraInput(context, handler) {
        @Suppress("DEPRECATION")
        (appContext.currentActivity?.windowManager?.defaultDisplay?.rotation ?: 0) * 90
      }
    }, quality = quality, screenQuality = screenQuality)
    return session
  }

  private fun adoptVisual(id: String, event: String): Boolean {
    val app = appContext.reactContext ?: return false
    fun allowed() = foreground && app.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED &&
      app.getSystemService(android.app.KeyguardManager::class.java)?.isDeviceLocked == false
    if (!allowed() || !(cameraEnabled || CallVideoCodecs.receiveScreen || projectionEnabled)) return false
    fun open(handle: Long): CallVideoSession? {
      val video = videoSession(id, handle)
      if (!video.adopt()) return null
      if (allowed()) return video
      video.close()
      return null
    }
    if (event.isEmpty()) return voice.adoptVisual(id, ::open)
    return supportsRinging && IncomingCalls.adoptVisual(this, id, event, ::open)
  }

  private fun detachVisual(id: String, event: String): Boolean {
    val video = if (event.isEmpty()) voice.detachVisual(id)
      else IncomingCalls.detachVisual(this, id, event)
    if (video == null) return false
    main.post {
      upgrade?.takeIf { it.session === video }?.finish(false)
      sharing?.takeIf { it.session === video }?.finish()
    }
    return true
  }

  // The OS dialog pauses the host. Only that specific prompt may preserve
  // an existing audio session, and only until stop, timeout, or a decision.
  @Volatile private var upgrade: Upgrade? = null
  private inner class Upgrade(
    val id: String, val session: CallVideoSession, val generation: Long,
    val activity: Activity, val promise: Promise,
  ) : Application.ActivityLifecycleCallbacks, Runnable {
    var returned = false
    var cancelled = false
    fun finish(allow: Boolean, interrupt: Boolean = false) {
      if (upgrade !== this) return
      upgrade = null
      main.removeCallbacks(this)
      activity.application.unregisterActivityLifecycleCallbacks(this)
      if (interrupt && visuals(id) === session) voice.close(id)
      if (!interrupt && foreground) session.resumeVisual()
      if (!cancelled && allow && activity === appContext.currentActivity && !activity.isFinishing && !activity.isDestroyed &&
          visuals(id) === session && hasCameraPermission() && session.status().generation == generation) {
        session.setCamera(generation, true, false) { promise.resolve(it) }
      } else promise.resolve(false)
    }
    override fun run() = finish(false, interrupt = true)
    override fun onActivityStopped(value: Activity) { if (value === activity) run() }
    override fun onActivityDestroyed(value: Activity) { if (value === activity) run() }
    override fun onActivityCreated(value: Activity, data: Bundle?) {}
    override fun onActivityStarted(value: Activity) {}
    override fun onActivityResumed(value: Activity) {}
    override fun onActivityPaused(value: Activity) {}
    override fun onActivitySaveInstanceState(value: Activity, data: Bundle) {}
  }

  private fun camera(id: String, enabled: Boolean, flip: Boolean, promise: Promise) {
    val session = visuals(id)
    if (!enabled) {
      upgrade?.takeIf { it.id == id }?.cancelled = true
      if (session == null) promise.resolve(true)
      else session.setCamera(0, false, false) { promise.resolve(it) }
      return
    }
    val activity = appContext.currentActivity
    val state = session?.status() ?: VideoState.OFF
    val generation = state.generation
    val share = sharing
    if ((share != null && (!state.dual || !share.started || share.session !== session)) ||
        !cameraEnabled || (flip && !flipEnabled) || session == null || generation <= 0 ||
        !foreground || upgrade != null || permission != null ||
        activity == null || activity.isDestroyed || activity.isFinishing) {
      promise.resolve(false)
      return
    }
    if (hasCameraPermission()) {
      session.setCamera(generation, true, flip) { promise.resolve(it) }
      return
    }
    val permissions = appContext.permissions
    if (flip || permissions == null || (state.local != 0 && !(state.dual && state.local == 2))) {
      promise.resolve(false)
      return
    }
    val request = Upgrade(id, session, generation, activity, promise)
    upgrade = request
    activity.application.registerActivityLifecycleCallbacks(request)
    main.postDelayed(request, 30_000)
    try {
      permissions.askForPermissions({
        main.post {
          request.returned = true
          if (foreground) request.finish(true)
        }
      }, CAMERA)
    } catch (_: Exception) { request.finish(false) }
  }

  // A picker result can outlive a hangup. Do not accept it into another
  // attempt, even for the same contact, activity or direct connection.
  private companion object {
    val pickerCodes = AtomicInteger(0x5800)
  }
  // The Android projection dialog pauses the host while it is still
  // visible. Keep an *existing* camera alive only through that dialog.
  // A real background, screen lock or expiry still revokes capture. No
  // picker result, including cancellation, ever starts a camera.
  @Volatile private var picker: Share? = null
  private fun pauseUnlessPicking(session: CallVideoSession?) {
    if (session != null && picker?.retains(session) != true) session.pauseVisual()
  }

  @Volatile private var sharing: Share? = null
  private inner class Share(
    val call: ProjectionOwner,
    val session: CallVideoSession,
    val generation: Long,
    val activity: Activity,
    val code: Int,
    var pending: Promise?,
  ) : Runnable, Application.ActivityLifecycleCallbacks {
    val lease get() = call.lease
    private val expires = SystemClock.elapsedRealtime() + 30_000L
    private var projection: MediaProjection? = null
    private var consumed = false
    private var promoted = false
    @Volatile var started = false

    private val power = activity.getSystemService(android.os.PowerManager::class.java)
    private val keyguard = activity.getSystemService(android.app.KeyguardManager::class.java)

    fun retains(current: CallVideoSession) = picker === this && current === session &&
      SystemClock.elapsedRealtime() < expires && call.retained() &&
      power?.isInteractive == true && keyguard?.isKeyguardLocked == false

    private val timeout = Runnable { releasePicker(stopped = true) }

    fun retainCamera() {
      picker = this
      activity.registerActivityLifecycleCallbacks(this)
      main.postDelayed(timeout, 30_000L)
    }

    fun releasePicker(stopped: Boolean) {
      if (picker !== this) return
      picker = null
      activity.unregisterActivityLifecycleCallbacks(this)
      main.removeCallbacks(timeout)
      if (stopped) session.pauseVisual()
    }

    override fun onActivityPreStopped(value: Activity) = releasePicker(stopped = true)
    override fun onActivityStopped(value: Activity) = releasePicker(stopped = true)
    override fun onActivityDestroyed(value: Activity) = releasePicker(stopped = true)
    // super.onResume() fires onActivityResumed before React marks the
    // host RESUMED. Keep the token through that interval as well.
    override fun onActivityResumed(value: Activity) {}
    override fun onActivityPostResumed(value: Activity) = releasePicker(stopped = false)
    override fun onActivityCreated(value: Activity, data: Bundle?) {}
    override fun onActivityStarted(value: Activity) {}
    override fun onActivityPaused(value: Activity) {}
    override fun onActivitySaveInstanceState(value: Activity, data: Bundle) {}

    fun allowed() = sharing === this && call.retained() && (started || SystemClock.elapsedRealtime() < expires)
    fun live() = allowed() && visuals(call.id) === session && session.status().let {
      it.generation == generation && it.remote != 2 && (started || it.dual || it.local != 1)
    }

    override fun run() {
      if (sharing !== this) return
      if (!live()) finish(notify = true)
      else if (!started) main.postDelayed(this, 250)
    }

    fun result(host: Activity, resultCode: Int, data: Intent?) {
      if (consumed || sharing !== this) return
      consumed = true
      if (Build.VERSION.SDK_INT < 34 || activity !== host || host.isDestroyed || host.isFinishing ||
          resultCode != Activity.RESULT_OK || data == null || !live() ||
          !call.projection { finish(notify = true) }) {
        finish()
        return
      }
      promoted = true
      try {
        val manager = checkNotNull(host.getSystemService(MediaProjectionManager::class.java))
        val token = checkNotNull(manager.getMediaProjection(resultCode, data))
        projection = token
        val bounds = host.windowManager.maximumWindowMetrics.bounds
        session.share(generation, { handler ->
          CallScreen(handler, call.context, token, bounds.width(), bounds.height(),
            allowed = ::allowed,
            stopped = { main.post { finish(notify = true) } })
        }) { sent ->
          main.post {
            if (sent && live()) {
              started = true
              main.removeCallbacks(this)
              pending?.resolve(true)
              pending = null
            } else finish()
          }
        }
      } catch (_: RuntimeException) { finish() }
    }

    fun finish(notify: Boolean = false) {
      if (sharing !== this) return
      sharing = null
      // Result delivery may precede onResume. Leave only the short-lived
      // visibility observer until the Activity resumes or stops.
      if (!consumed || foreground) releasePicker(stopped = !foreground)
      main.removeCallbacks(this)
      session.unshare()
      runCatching { projection?.stop() }
      projection = null
      if (promoted && lease.valid()) call.projection(null)
      pending?.resolve(false)
      pending = null
      if (notify && lease.valid()) action(lease, "stopScreen", call.id)
    }
  }

  @Suppress("DEPRECATION")
  private fun screen(id: String, enabled: Boolean, promise: Promise) {
    if (!enabled) {
      sharing?.takeIf { it.call.id == id }?.finish()
      promise.resolve(true)
      return
    }
    val call = ongoing?.takeIf { it.id == id } ?: IncomingCalls.visual(this)
    val host = appContext.currentActivity
    val session = visuals(id)
    val state = session?.status()
    if (!projectionEnabled || host == null || host.isFinishing || host.isDestroyed || !foreground ||
        call == null || call.id != id || !call.retained() ||
        sharing != null || upgrade != null || permission != null || session == null ||
        state == null || state.generation <= 0 || state.remote == 2 ||
        (state.local != 0 && !(state.dual && state.local == 1))) {
      promise.resolve(false)
      return
    }
    val code = pickerCodes.incrementAndGet()
    if (code >= 0x7000) {
      promise.resolve(false)
      return
    }
    val request = Share(call, session, state.generation, host, code, promise)
    sharing = request
    main.postDelayed(request, 250)
    try {
      check(call.visible())
      val bounds = host.windowManager.maximumWindowMetrics.bounds
      checkNotNull(CallVideoCodecs.screenSize(bounds.width(), bounds.height()))
      val manager = checkNotNull(host.getSystemService(MediaProjectionManager::class.java))
      if (state.local == 1) request.retainCamera()
      host.startActivityForResult(manager.createScreenCaptureIntent(), code)
    } catch (_: RuntimeException) { request.finish() }
  }

  private val sender = Any()
  private var connectivity: ConnectivityManager? = null
  @Volatile private var observer: ConnectivityManager.NetworkCallback? = null

  @Volatile private var unmetered = false

  private fun reportCost(caps: NetworkCapabilities?) {
    unmetered = caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    sendEvent("onNetworkCost", mapOf("unmetered" to unmetered))
  }

  @Synchronized private fun startMonitoring() {
    if (observer != null) return
    val manager = appContext.reactContext?.getSystemService(ConnectivityManager::class.java) ?: return
    try {
      // Seed the baseline before registration: onAvailable also reports
      // the initial route, but can be the first real wake if we started offline.
      val callback = object : ConnectivityManager.NetworkCallback() {
        var current = manager.activeNetwork
        var validated = manager.getNetworkCapabilities(current)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

        override fun onAvailable(network: Network) {
          if (network == current) return
          current = network
          validated = null
          if (observer === this) {
            reportCost(null)
            reconnect()
          }
        }

        override fun onLost(network: Network) {
          if (current == network) {
            if (observer === this) reportCost(null)
            current = null
            validated = null
          }
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
          if (network != current || observer !== this) return
          reportCost(caps)
          // A captive portal can clear without a change of default network.
          val ready = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
          if (ready && validated == false && observer === this) reconnect()
          validated = ready
        }
      }
      observer = callback
      manager.registerDefaultNetworkCallback(callback)
      connectivity = manager
    } catch (_: RuntimeException) {
      // Missing permission or exhausted callback quota. Timed retries remain.
      observer = null
    }
  }

  @Synchronized private fun stopMonitoring() {
    val callback = observer ?: return
    observer = null
    connectivity?.unregisterNetworkCallback(callback)
    connectivity = null
    unmetered = false
  }

  private fun reconnect() {
    networkChange()
    sendEvent("onReconnect")
  }

  private external fun networkChange()
  private external fun exchange(endpoint: ByteArray, payload: ByteArray, transferId: Long): ByteArray?
  private external fun progress(transferId: Long): Double
  private external fun route(transferId: Long): Double
  private external fun cancel(transferId: Long): Boolean
  private external fun linkEligible(href: ByteArray): Boolean
  private external fun linkPreview(href: ByteArray): ByteArray?

  private fun previewBytes(href: String): ByteArray? {
    if (href.length > 2048 || '\u0000' in href) return null
    return href.encodeToByteArray().takeIf { it.size <= 2048 }
  }

  internal fun ringChanged(token: Boolean) {
    sendEvent("onRingChange", if (token) mapOf("tokenChanged" to true) else emptyMap<String, Any>())
  }

  private fun ringWork(promise: Promise, block: (android.content.Context) -> Any?) {
    val app = checkNotNull(appContext.reactContext).applicationContext
    IncomingCalls.worker.execute {
      try {
        promise.resolve(block(app))
      } catch (_: Exception) {
        promise.reject("ERR_RING", "Incoming call unavailable", null)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PepperIroh")
    View(PepperCallVideo::class) {
      Prop("callId") { view: PepperCallVideo, id: String -> view.callId = id }
      Prop("local") { view: PepperCallVideo, local: Boolean -> view.local = local }
      Prop("cameraOnly") { view: PepperCallVideo, enabled: Boolean -> view.cameraOnly = enabled }
      Prop("contentFit") { view: PepperCallVideo, fit: String -> view.contentFit = fit }
      OnViewDidUpdateProps { view: PepperCallVideo ->
        callViews[view] = Unit
        view.bind(displays)
      }
      OnViewDestroys { view: PepperCallVideo ->
        callViews.remove(view)
        view.dispose()
      }
    }
    OnCreate {
      System.loadLibrary("pepper_iroh")
      if (supportsRinging) IncomingCalls.listener = java.lang.ref.WeakReference(this@PepperIrohModule)
    }
    Constant("hasReconnectEvents") { true }
    Constant("hasNetworkCost") { true }
    Events("onReconnect", "onNetworkCost", "onVoiceAction", "onRingChange")
    Constant("incomingCallsSupported") { supportsRinging }
    Constant("ringVideoSupported") { supportsRinging }
    AsyncFunction("ringPermission") { promise: Promise ->
      requestVoice(promise, incoming = true)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("ringConfigure") { json: String, promise: Promise ->
      ringWork(promise) { foreground && IncomingCalls.configure(it, json) }
    }
    AsyncFunction("ringDirectory") { pairing: String, json: String, promise: Promise ->
      ringWork(promise) { IncomingCalls.directory(it, pairing, json) }
    }
    AsyncFunction("ringClear") { promise: Promise ->
      ringWork(promise) { IncomingCalls.clear(it); null }
    }
    AsyncFunction("ringStatus") { promise: Promise ->
      ringWork(promise) { IncomingCalls.status(it) }
    }
    AsyncFunction("ringPresent") { event: String, expires: Double, promise: Promise ->
      ringWork(promise) { expires.toLong().toDouble() == expires && IncomingCalls.present(it, event, expires.toLong()) }
    }
    AsyncFunction("ringRelease") { event: String, expires: Double, promise: Promise ->
      ringWork(promise) {
        foreground && expires.toLong().toDouble() == expires && IncomingCalls.releasePending(event, expires.toLong())
      }
    }
    AsyncFunction("ringDecide") { id: String, event: String, answer: Boolean, promise: Promise ->
      ringWork(promise) { foreground && IncomingCalls.decide(id, event, answer) }
    }
    AsyncFunction("ringAction") { id: String, action: String, promise: Promise ->
      ringWork(promise) { IncomingCalls.action(id, action) }
    }
    OnStartObserving("onNetworkCost") {
      // Another subscriber may have already received the initial route.
      Handler(Looper.getMainLooper()).post {
        sendEvent("onNetworkCost", mapOf("unmetered" to unmetered))
      }
    }
    OnStartObserving("onReconnect") { startMonitoring() }
    OnStopObserving("onReconnect") { stopMonitoring() }
    OnActivityEntersForeground {
      if (observer != null) networkChange()
      main.post {
        if (received) finishPermission(true)
        voice.lease()?.let { visuals(it.id)?.resumeVisual() }
        IncomingCalls.visual(this@PepperIrohModule)?.session?.resumeVisual()
        upgrade?.takeIf { it.returned }?.finish(true)
      }
    }
    OnActivityEntersBackground {
      pauseUnlessPicking(IncomingCalls.visual(this@PepperIrohModule)?.session)
      CallTones.dismiss(this@PepperIrohModule)
      VoiceAudioIO.dismissPicker()
      group.close()
      val request = upgrade
      val lease = voice.lease()
      if (lease?.retained() == true) pauseUnlessPicking(visuals(lease.id))
      else if (request != null && visuals(request.id) === request.session) request.session.pauseVisual()
      else voice.suspendAudio()
    }
    OnActivityDestroys {
      IncomingCalls.visual(this@PepperIrohModule)?.session?.pauseVisual()
      CallTones.dismiss(this@PepperIrohModule)
      VoiceAudioIO.dismissPicker()
      group.close()
      voice.suspendAudio()
      main.post { upgrade?.finish(false) }
    }
    OnDestroy {
      picker?.let { main.post { it.releasePicker(stopped = true) } }
      sharing?.let { main.post { it.finish() } }
      CallTones.dismiss(this@PepperIrohModule)
      VoiceAudioIO.dismissPicker()
      if (IncomingCalls.listener.get() === this@PepperIrohModule) IncomingCalls.listener.clear()
      if (supportsRinging) IncomingCalls.worker.execute { IncomingCalls.detachVisual(this@PepperIrohModule) }
      group.close()
      voice.suspendAudio(destroy = true)
      main.post { finishPermission(false); upgrade?.finish(false) }
      stopMonitoring()
      SendService.end(sender)
    }

    // Foreground only. Reuse voicePermission for explicit Start/Join.
    // No audio starts when creating a handle, offering or connecting.
    Constant("groupVoiceSupported") { groupEnabled }
    AsyncFunction("groupOpen") { id: String ->
      groupEnabled && group.open(id).also { if (it) main.post(groupDeadline) }
    }
    AsyncFunction("groupLease") { id: String, remainingMs: Double ->
      group.renew(id, remainingMs).also { if (it) main.post(groupDeadline) }
    }
    AsyncFunction("groupOffer") Coroutine { id: String, slot: Double, edge: String, caller: Boolean ->
      withContext(Dispatchers.IO) { group.offer(id, groupSlot(slot), edge, caller) }
    }
    AsyncFunction("groupConnect") Coroutine { id: String, slot: Double, edge: String, remote: String ->
      withContext(Dispatchers.IO) { group.connect(id, groupSlot(slot), edge, remote) }
    }
    AsyncFunction("groupAdmit") Coroutine { id: String, first: String, second: String, muted: Boolean ->
      withContext(Dispatchers.IO) { group.admit(id, first, second, muted) }
    }
    AsyncFunction("groupRevoke") Coroutine { id: String, slot: Double, edge: String ->
      withContext(Dispatchers.IO) { group.revoke(id, groupSlot(slot), edge) }
    }
    AsyncFunction("groupAlive") { id: String, slot: Double, edge: String ->
      group.alive(id, groupSlot(slot), edge)
    }
    AsyncFunction("groupMute") { id: String, muted: Boolean -> group.mute(id, muted) }
    AsyncFunction("groupClose") Coroutine { id: String ->
      withContext(Dispatchers.IO) { group.close(id) }
    }
    Constant("voiceContinuationSupported") { BuildConfig.CALL_CONTINUATION }
    AsyncFunction("voiceLease") { id: String, remainingMs: Double ->
      if (!BuildConfig.CALL_CONTINUATION) false
      else voice.renew(id, remainingMs)?.let { lease ->
        main.post { watch(lease) }
        true
      } ?: false
    }
    Function("voiceBackgroundReady") { id: String ->
      voice.lease(id)?.retained() == true ||
        IncomingCalls.visual(this@PepperIrohModule)?.let { it.id == id && it.retained() } == true
    }
    AsyncFunction("voiceWait") Coroutine { id: String, ms: Double ->
      val lease = voice.lease(id)
      if (lease == null || !ms.isFinite() || ms < 0 || ms > 60_000) false
      else {
        val until = SystemClock.elapsedRealtime() + ms.toLong()
        // Do not use the Expo main queue or React timers while paused.
        withContext(Dispatchers.Default) {
          while (lease.valid()) {
            val left = until - SystemClock.elapsedRealtime()
            if (left <= 0) break
            delay(minOf(left, 500L))
          }
          lease.valid() && voice.lease() === lease
        }
      }
    }
    Constant("voiceSupported") {
      appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_MICROPHONE) == true
    }
    AsyncFunction("voicePermission") { promise: Promise -> requestVoice(promise) }.runOnQueue(Queues.MAIN)
    Constant("voicePictureInPictureSupported") {
      BuildConfig.CALL_CONTINUATION && appContext.reactContext?.let { CallPictureActivity.supported(it) } == true
    }
    AsyncFunction("voicePictureInPicture") { id: String ->
      appContext.currentActivity?.let { showPicture(it, id) } == true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceStopPictureInPicture") { id: String ->
      visuals(id)?.let { CallPictureActivity.stop(it) } == true
    }.runOnQueue(Queues.MAIN)
    Constant("videoSupported") { cameraEnabled }
    Constant("flipCameraSupported") { flipEnabled }
    Constant("screenReceiveSupported") { CallVideoCodecs.receiveScreen }
    Constant("screenSendSupported") { projectionEnabled }
    Function("voiceScreenPermissionPending") { id: String ->
      val share = sharing
      share != null && share.call.id == id && !share.started && share.allowed()
    }
    OnActivityResult { activity, result ->
      val share = sharing
      if (share != null && result.requestCode == share.code) {
        main.post { share.result(activity, result.resultCode, result.data) }
      }
    }
    AsyncFunction("voiceScreen") { id: String, enabled: Boolean, promise: Promise ->
      screen(id, enabled, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceMediaPermission") { promise: Promise ->
      requestVoice(promise, true)
    }.runOnQueue(Queues.MAIN)
    Function("voiceCameraPermissionPending") { id: String ->
      val request = upgrade
      request != null && request.id == id && visuals(id) === request.session
    }
    AsyncFunction("voiceAdoptVisual") { id: String, event: String, promise: Promise ->
      ringWork(promise) { adoptVisual(id, event) }
    }
    AsyncFunction("voiceDetachVisual") { id: String, event: String, promise: Promise ->
      ringWork(promise) { detachVisual(id, event) }
    }
    AsyncFunction("voiceOpenMedia") Coroutine { id: String, caller: Boolean ->
      check(cameraEnabled || CallVideoCodecs.receiveScreen || projectionEnabled)
      withContext(Dispatchers.IO) {
        voice.open(id, caller) { videoSession(id, it) }
      }
    }
    AsyncFunction("voiceCameraQuality") { mode: String ->
      val valid = mode == "auto" || mode == "save" || mode == "hd"
      if (valid) cameraMode = mode
      valid
    }
    AsyncFunction("voiceCamera") { id: String, enabled: Boolean, promise: Promise ->
      camera(id, enabled, false, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceFlipCamera") { id: String, promise: Promise ->
      camera(id, true, true, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceVisualStatus") { id: String ->
      val session = visuals(id)
      (session?.status() ?: VideoState.OFF).map() + mapOf(
        "pictureActive" to (session?.pipVisible == true),
        "restorePicture" to (session?.restorePicture?.getAndSet(false) == true))
    }
    AsyncFunction("voiceOpen") Coroutine { id: String, caller: Boolean ->
      withContext(Dispatchers.IO) { voice.open(id, caller) }
    }
    AsyncFunction("voiceHome") Coroutine { id: String, json: String ->
      withContext(Dispatchers.IO) { voice.home(id, json) }
    }
    AsyncFunction("voiceProbe") Coroutine { id: String, paired: String, homeOffer: String ->
      withContext(Dispatchers.IO) { voice.probe(id, paired, homeOffer) }
    }
    AsyncFunction("voiceConfirm") Coroutine { id: String, paired: String, report: String ->
      withContext(Dispatchers.IO) { voice.confirm(id, paired, report) }
    }
    AsyncFunction("voiceConnectObserved") Coroutine { id: String, remote: String, muted: Boolean ->
      connectVoice(id, remote, muted, observed = true)
    }
    AsyncFunction("voiceConnect") Coroutine { id: String, remote: String, muted: Boolean ->
      connectVoice(id, remote, muted, observed = false)
    }
    AsyncFunction("voiceAlive") { id: String -> voice.alive(id) }
    AsyncFunction("voiceRing") { id: String, expires: Double ->
      CallTones.change(this@PepperIrohModule, appContext.reactContext?.applicationContext, id, "incoming", expires) { foreground }
    }
    AsyncFunction("voiceTone") { id: String, cue: String ->
      CallTones.change(this@PepperIrohModule, appContext.reactContext?.applicationContext, id, cue) { foreground }
    }
    AsyncFunction("voiceAudioRoute") { id: String -> VoiceAudioIO.routes(id)?.route() ?: "other" }
    AsyncFunction("voiceVideoSpeaker") { id: String, promise: Promise ->
      val routes = VoiceAudioIO.routes(id)
      if (routes == null || !foreground) promise.resolve(false)
      else routes.videoSpeaker({ foreground }) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceChooseAudioRoute") { id: String, promise: Promise ->
      val activity = appContext.currentActivity
      val routes = VoiceAudioIO.routes(id)
      if (activity == null || routes == null || !foreground) promise.resolve(false)
      else routes.choose(activity) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("voiceMute") { id: String, muted: Boolean ->
      voice.mute(id, muted).also { ok ->
        if (ok) main.post { ongoing?.takeIf { it.lease.id == id }?.let { it.service?.refresh(it) } }
      }
    }
    AsyncFunction("voiceClose") Coroutine { id: String ->
      CallTones.closing(id)
      val prompt = upgrade?.takeIf { it.id == id }
      if (prompt != null) main.post { prompt.finish(false) }
      withContext(Dispatchers.IO) { voice.close(id) }
    }

    Function("setSending") { active: Boolean ->
      if (active) SendService.begin(sender, appContext.reactContext as? ReactContext)
      else {
        SendService.end(sender)
        false
      }
    }
    AsyncFunction("waitToRetrySend") Coroutine { delayMs: Double ->
      SendService.waitToRetry(sender, delayMs.toLong())
    }

    Function("canPreview") { href: String ->
      previewBytes(href)?.let(::linkEligible) ?: false
    }

    AsyncFunction("preview") Coroutine { href: String ->
      withContext(Dispatchers.IO) {
        previewBytes(href)?.let(::linkPreview)?.decodeToString()
      }
    }

    AsyncFunction("request") Coroutine { endpoint: String, json: String ->
      request(endpoint, json, 0L)
    }
    AsyncFunction("transfer") Coroutine { endpoint: String, json: String, transferId: Double ->
      request(endpoint, json, checkedId(transferId))
    }
    AsyncFunction("transferProgress") { transferId: Double -> progress(checkedId(transferId)) }
    AsyncFunction("transferRoute") { transferId: Double -> route(checkedId(transferId)) }
    AsyncFunction("cancelTransfer") { transferId: Double -> cancel(checkedId(transferId)) }
  }

  private fun checkedId(value: Double): Long {
    if (value !in 1.0..9007199254740991.0 || value.toLong().toDouble() != value) {
      throw CodedException("ERR_IROH_INPUT", "Invalid transfer ID.", null)
    }
    return value.toLong()
  }

  private suspend fun request(endpoint: String, json: String, transferId: Long): String {
    if ('\u0000' in endpoint || '\u0000' in json) {
      throw CodedException("ERR_IROH_INPUT", "Invalid endpoint or request.", null)
    }
    return withContext(Dispatchers.IO) {
      exchange(endpoint.toByteArray(), json.toByteArray(), transferId)?.decodeToString()
        ?: throw CodedException("ERR_IROH_REQUEST", "Unable to reach your node.", null)
    }
  }
}
