package com.friendlyventures.pepper.iroh

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PepperIrohModule : Module() {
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
    OnActivityEntersForeground { if (observer != null) networkChange() }
    OnDestroy {
      stopMonitoring()
      SendService.end(sender)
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
