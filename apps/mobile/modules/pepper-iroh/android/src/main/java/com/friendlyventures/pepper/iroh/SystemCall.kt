package com.friendlyventures.pepper.iroh

import android.Manifest.permission.MANAGE_OWN_CALLS
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.OutcomeReceiver
import android.telecom.*
import androidx.annotation.RequiresApi
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.function.Consumer

// Android binds this service briefly when an external calling surface answers.
// It does not receive calls, intents, microphone grants or Pepper credentials.
class CallBinding : ConnectionService()

internal data class CallOutput(val id: String, val kind: String, val name: String)

// Keep API 34 types out of the legacy audio and ringing paths.
internal interface SystemCall : AutoCloseable {
  val ended: Boolean
  val muted: Boolean
  val current: CallOutput?
  val outputs: List<CallOutput>
  var changed: (() -> Unit)?
  fun select(output: CallOutput, automatic: Boolean = false, done: (Boolean) -> Unit)
  fun answered()
  fun activate(): Boolean?

  companion object {
    fun add(context: Context, outgoing: Boolean, answer: (() -> Boolean)? = null,
            disconnected: (rejected: Boolean) -> Unit): SystemCall? {
      if (!BuildConfig.CALL_CONTINUATION || Build.VERSION.SDK_INT < 34 ||
        !context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELECOM) ||
        context.checkSelfPermission(MANAGE_OWN_CALLS) != PackageManager.PERMISSION_GRANTED) return null
      // Only integrate calls that can post their own CallStyle notification.
      // Never use self-managed call privileges to bypass notification settings.
      return try {
        val notices = context.getSystemService(NotificationManager::class.java) ?: return null
        if (!notices.areNotificationsEnabled() || answer == null &&
          notices.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return null
        Transaction(context, outgoing, answer, disconnected).also { it.add() }
      } catch (_: RuntimeException) { null }
    }
  }
}

@RequiresApi(34)
private class Transaction(
  private val app: Context,
  private val outgoing: Boolean,
  private val answer: (() -> Boolean)?,
  private val disconnected: (Boolean) -> Unit,
) : SystemCall, CallControlCallback, CallEventCallback, OutcomeReceiver<CallControl, CallException> {
  companion object {
    // Binder callbacks must not wait behind the ringing worker, audio setup or UI.
    private val events = Executors.newSingleThreadScheduledExecutor()
  }
  private val stopped = AtomicBoolean()
  override val ended get() = stopped.get()
  @Volatile override var muted = false
    private set
  @Volatile override var current: CallOutput? = null
    private set
  @Volatile override var outputs = emptyList<CallOutput>()
    private set
  @Volatile override var changed: (() -> Unit)? = null
  private var endpoints = emptyList<CallEndpoint>()
  private var control: CallControl? = null
  private var external: Consumer<Boolean>? = null
  private var accepted = false
  private var active = false
  private var unsupported = false
  private val ready = CountDownLatch(1)

  @Suppress("DEPRECATION") // Explicit call-log opt-out on API 34 through 36.0.
  fun add() {
    val telecom = checkNotNull(app.getSystemService(TelecomManager::class.java))
    val account = PhoneAccountHandle(ComponentName(app.packageName, app.packageName + ".Voice"), "pepper")
    telecom.registerPhoneAccount(PhoneAccount.builder(account, "Pepper")
      .setCapabilities(PhoneAccount.CAPABILITY_SUPPORTS_TRANSACTIONAL_OPERATIONS)
      .setSupportedUriSchemes(listOf("pepper"))
      .setExtras(Bundle().apply { putBoolean(PhoneAccount.EXTRA_LOG_SELF_MANAGED_CALLS, false) }).build())
    // No contact name, stable peer address, call ID, or transfer capability.
    val direction = if (outgoing) CallAttributes.DIRECTION_OUTGOING else CallAttributes.DIRECTION_INCOMING
    val attributes = CallAttributes.Builder(account, direction, "Pepper voice call",
      Uri.fromParts("pepper", UUID.randomUUID().toString(), null))
      .setCallType(CallAttributes.AUDIO_CALL).setCallCapabilities(0)
    if (Build.VERSION.SDK_INT >= 36 && Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1)
      attributes.setLogExcluded(true)
    telecom.addCall(attributes.build(), events, this, this, this)
  }

  override fun onResult(result: CallControl) {
    control = result
    if (ended) disconnect() else if (accepted) requestActive()
  }

  override fun onError(error: CallException) {
    // Some OEMs expose the API but cannot add a transactional account.
    // Keep the existing notification on unsupported devices. Never bypass
    // an explicit refusal due to an existing call or system policy.
    if (error.code == CallException.CODE_ERROR_UNKNOWN && control == null && external == null) {
      unsupported = true
      ready.countDown()
    } else terminate()
  }

  private fun completion(done: (Boolean) -> Unit) = object : OutcomeReceiver<Void, CallException> {
    override fun onResult(result: Void?) = done(!ended)
    override fun onError(error: CallException) = done(false)
  }

  private fun requestActive() {
    val call = control ?: return
    val callback = completion { ok ->
      if (ok) markActive() else terminate()
    }
    try {
      if (outgoing) call.setActive(events, callback)
      else call.answer(CallAttributes.AUDIO_CALL, events, callback)
    } catch (_: RuntimeException) { terminate() }
  }

  private fun markActive() {
    active = true
    ready.countDown()
  }

  override fun answered() {
    events.execute {
      if (!ended && !accepted) {
        accepted = true
        val system = external
        external = null
        if (system != null) {
          system.accept(true)
          markActive()
        } else requestActive()
      }
    }
  }

  // Called on the setup worker before the mic opens, never on either PCM pump.
  override fun activate(): Boolean? {
    answered()
    if (!ready.await(3, TimeUnit.SECONDS) || ended) return false
    return if (unsupported) null else active
  }

  override fun onAnswer(videoState: Int, done: Consumer<Boolean>) {
    if (ended || unsupported || accepted || external != null || videoState != CallAttributes.AUDIO_CALL ||
        !runCatching { answer?.invoke() == true }.getOrDefault(false)) {
      done.accept(false)
      return
    }
    // Only the nonce-checked RingService can acknowledge an answer. Expire
    // before Telecom's five-second callback deadline if Android denies start.
    external = done
    events.schedule({ if (external === done) terminate() }, 4, TimeUnit.SECONDS)
  }

  override fun onSetActive(done: Consumer<Boolean>) = done.accept(!ended && active)
  override fun onSetInactive(done: Consumer<Boolean>) = done.accept(false)
  override fun onCallStreamingStarted(done: Consumer<Boolean>) = done.accept(false)
  override fun onDisconnect(cause: DisconnectCause, done: Consumer<Boolean>) {
    control = null
    terminate(cause.code == DisconnectCause.REJECTED)
    done.accept(true)
  }

  private fun terminate(rejected: Boolean = false) {
    if (stopped.compareAndSet(false, true)) {
      ready.countDown()
      disconnect()
      disconnected(rejected)
    }
  }

  private fun disconnect() {
    external?.accept(false)
    external = null
    val call = control ?: return
    control = null
    runCatching { call.disconnect(DisconnectCause(DisconnectCause.LOCAL), events, completion {}) }
  }

  override fun close() {
    if (stopped.compareAndSet(false, true)) {
      ready.countDown()
      events.execute(::disconnect)
    }
  }

  private fun CallEndpoint.output(): CallOutput {
    val kind = when (endpointType) {
      CallEndpoint.TYPE_EARPIECE -> "receiver"
      CallEndpoint.TYPE_SPEAKER -> "speaker"
      CallEndpoint.TYPE_BLUETOOTH -> "bluetooth"
      CallEndpoint.TYPE_WIRED_HEADSET -> "wired"
      else -> "other"
    }
    return CallOutput(identifier.toString(), kind, endpointName.toString())
  }

  override fun select(output: CallOutput, automatic: Boolean, done: (Boolean) -> Unit) {
    events.execute {
      val call = control
      val endpoint = endpoints.firstOrNull { it.output() == output }
      if (ended || !active || call == null || endpoint == null) done(false)
      else if (automatic && (current?.kind != "receiver" ||
        outputs.any { it.kind != "receiver" && it.kind != "speaker" })) done(false)
      else try { call.requestCallEndpointChange(endpoint, events, completion(done)) }
      catch (_: RuntimeException) { done(false) }
    }
  }

  override fun onAvailableCallEndpointsChanged(available: List<CallEndpoint>) {
    endpoints = available.filter { it.endpointType != CallEndpoint.TYPE_STREAMING }
    outputs = endpoints.map { it.output() }
    changed?.invoke()
  }
  override fun onCallEndpointChanged(endpoint: CallEndpoint) {
    current = endpoint.output()
    changed?.invoke()
  }
  override fun onMuteStateChanged(isMuted: Boolean) { muted = isMuted }
  override fun onCallStreamingFailed(reason: Int) {}
  override fun onEvent(event: String, extras: Bundle) {}
}
