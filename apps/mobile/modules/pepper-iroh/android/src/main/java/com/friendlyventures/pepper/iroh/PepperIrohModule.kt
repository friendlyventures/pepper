package com.friendlyventures.pepper.iroh

import android.Manifest.permission.RECORD_AUDIO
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

class PepperIrohModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val foreground get() = (appContext.reactContext as? ReactContext)?.lifecycleState == LifecycleState.RESUMED
  private val voice = VoiceSession(
    VoiceNative,
    authorized = {
      foreground && appContext.reactContext?.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    },
    now = SystemClock::elapsedRealtime,
    audio = { handle, interrupted ->
      VoiceAudioIO(checkNotNull(appContext.reactContext).applicationContext, handle, interrupted)
    },
  )
  private var permission: Promise? = null
  private var received = false
  private val deadline = Runnable { finishPermission(false) }

  private fun finishPermission(grant: Boolean) {
    val pending = permission ?: return
    permission = null
    main.removeCallbacks(deadline)
    pending.resolve(grant && voice.consent())
  }

  private fun requestVoice(promise: Promise) {
    val activity = appContext.currentActivity
    val permissions = appContext.permissions
    if (permission != null || activity == null || activity.isFinishing || activity.isDestroyed ||
        !foreground || permissions == null || !activity.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) {
      promise.resolve(false)
      return
    }
    if (activity.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
      promise.resolve(voice.consent())
      return
    }
    permission = promise
    received = false
    main.postDelayed(deadline, 60_000)
    // The microphone prompt itself can pause the Activity. Wait for both
    // the result and resume; permission alone never starts voice I/O.
    permissions.askForPermissions({
      main.post {
        if (permission === promise) {
          received = true
          if (foreground) finishPermission(true)
        }
      }
    }, RECORD_AUDIO)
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

  override fun definition() = ModuleDefinition {
    Name("PepperIroh")
    OnCreate { System.loadLibrary("pepper_iroh") }
    Constant("hasReconnectEvents") { true }
    Constant("hasNetworkCost") { true }
    Events("onReconnect", "onNetworkCost")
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
      main.post { if (received) finishPermission(true) }
    }
    OnActivityEntersBackground { voice.suspendAudio() }
    OnDestroy {
      voice.suspendAudio(destroy = true)
      main.post { finishPermission(false) }
      stopMonitoring()
      SendService.end(sender)
    }

    Constant("voiceSupported") {
      appContext.reactContext?.packageManager?.hasSystemFeature(PackageManager.FEATURE_MICROPHONE) == true
    }
    AsyncFunction("voicePermission") { promise: Promise -> requestVoice(promise) }.runOnQueue(Queues.MAIN)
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
      withContext(Dispatchers.IO) { voice.connect(id, remote, muted, observed = true) }
    }
    AsyncFunction("voiceConnect") Coroutine { id: String, remote: String, muted: Boolean ->
      withContext(Dispatchers.IO) { voice.connect(id, remote, muted) }
    }
    AsyncFunction("voiceAlive") { id: String -> voice.alive(id) }
    AsyncFunction("voiceMute") { id: String, muted: Boolean -> voice.mute(id, muted) }
    AsyncFunction("voiceClose") Coroutine { id: String ->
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
