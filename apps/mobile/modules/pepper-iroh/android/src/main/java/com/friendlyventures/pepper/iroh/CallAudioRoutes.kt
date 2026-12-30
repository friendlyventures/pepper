package com.friendlyventures.pepper.iroh

import android.app.Activity
import android.app.AlertDialog
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.widget.ArrayAdapter

// The ID exposed to React is the call ID, not the one-use invitation nonce.
// Keep platform device names and IDs in this process and scope every request
// to the audio owner which displayed the picker.
@Suppress("DEPRECATION")
internal class CallAudioRoutes(
  private val manager: AudioManager,
  private val playing: () -> AudioDeviceInfo?,
  private val system: () -> SystemCall?,
  private val active: () -> Boolean,
) {
  private val main = Handler(Looper.getMainLooper())
  private var dialog: AlertDialog? = null
  private var videoRouteConsidered = false
  private var manualRoute = false
  private var automatic: AudioDeviceCallback? = null
  private var selected = false
  private var sco = false
  private var oldSpeaker = false

  private fun kind(type: Int) = when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "receiver"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER_SAFE -> "speaker"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER,
    AudioDeviceInfo.TYPE_HEARING_AID -> "bluetooth"
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "wired"
    else -> "other"
  }

  private fun current() =
    if (Build.VERSION.SDK_INT >= 31) manager.communicationDevice ?: playing() else playing()

  fun route(): String = runCatching {
    if (!active()) return "other"
    system()?.current?.kind ?: current()?.let { kind(it.type) }
  }.getOrNull() ?: "other"

  private fun label(device: AudioDeviceInfo): String = when (kind(device.type)) {
    "receiver" -> "Phone"
    "speaker" -> "Speaker"
    "wired" -> "Wired headphones"
    "bluetooth" -> if (Build.VERSION.SDK_INT < 31) "Bluetooth"
      else device.productName.toString().ifBlank { "Bluetooth" }
    else -> device.productName.toString().ifBlank { "Audio device" }
  }

  private fun devices(): List<AudioDeviceInfo> {
    if (Build.VERSION.SDK_INT >= 31) return manager.availableCommunicationDevices
    // Legacy SCO selects a profile, not a particular Bluetooth headset.
    // Wired takes precedence over the earpiece when speakerphone is off.
    val outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    return listOfNotNull(
      outputs.firstOrNull { kind(it.type) == "wired" }
        ?: outputs.firstOrNull { kind(it.type) == "receiver" },
      outputs.firstOrNull { kind(it.type) == "speaker" },
      outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO && manager.isBluetoothScoAvailableOffCall },
    )
  }

  @Synchronized private fun select(device: AudioDeviceInfo): Boolean {
    if (!active()) return false
    val target = devices().firstOrNull { it.id == device.id && it.type == device.type } ?: return false
    if (!active()) return false
    if (Build.VERSION.SDK_INT >= 31) {
      val accepted = manager.setCommunicationDevice(target)
      if (accepted) selected = true
      return accepted
    }
    if (!selected) oldSpeaker = manager.isSpeakerphoneOn
    selected = true
    val bluetooth = kind(target.type) == "bluetooth"
    if (!bluetooth && sco) stopSco()
    manager.isSpeakerphoneOn = kind(target.type) == "speaker"
    if (bluetooth && !sco) {
      manager.startBluetoothSco()
      sco = true
      manager.isBluetoothScoOn = true
    }
    return true
  }

  // setCommunicationDevice can pin a speaker even after a headset arrives.
  // Release only our default in that case and let Android route the headset.
  @Synchronized private fun defaultSpeaker(speaker: AudioDeviceInfo): Boolean {
    fun accessory(device: AudioDeviceInfo) = when (kind(device.type)) {
      "wired", "bluetooth" -> true
      else -> false
    }
    if (!active() || manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any(::accessory)) return false
    val observer = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) {
        synchronized(this@CallAudioRoutes) {
          if (automatic === this && added.any(::accessory)) {
            stopWatching()
            if (!manualRoute && active()) releaseSelection()
          }
        }
      }
    }
    manager.registerAudioDeviceCallback(observer, main)
    automatic = observer
    var accepted = false
    try {
      accepted = select(speaker)
      return accepted
    } finally {
      if (!accepted) stopWatching()
    }
  }

  @Synchronized private fun stopWatching() {
    val observer = automatic ?: return
    automatic = null
    runCatching { manager.unregisterAudioDeviceCallback(observer) }
  }

  // Once per live audio owner. Telecom may still be publishing its initial
  // endpoints. Wait briefly for them without taking control from Telecom.
  fun videoSpeaker(foreground: () -> Boolean, complete: (Boolean) -> Unit) {
    if (videoRouteConsidered) return complete(false)
    videoRouteConsidered = true
    var retries = 10
    fun attempt() {
      if (!active() || !foreground() || dialog != null || manualRoute) return complete(false)
      fun retry() {
        if (retries-- <= 0) complete(false) else main.postDelayed({ attempt() }, 80)
      }
      try {
        val call = system()
        if (call != null) {
          val options = call.outputs
          if (options.any { it.kind != "receiver" && it.kind != "speaker" }) return complete(false)
          val current = call.current ?: return retry()
          if (current.kind != "receiver") return complete(false)
          val speaker = options.firstOrNull { it.kind == "speaker" } ?: return retry()
          call.select(speaker, automatic = true) { ok -> complete(ok && active()) }
        } else {
          val device = current() ?: return retry()
          if (kind(device.type) != "receiver" || playing()?.let { kind(it.type) != "receiver" } == true)
            return complete(false)
          val options = devices()
          if (options.any { kind(it.type) != "receiver" && kind(it.type) != "speaker" }) return complete(false)
          val speaker = options.firstOrNull { kind(it.type) == "speaker" } ?: return retry()
          complete(defaultSpeaker(speaker))
        }
      } catch (_: RuntimeException) { complete(false) }
    }
    attempt()
  }

  // Called on main. Resolve only when dismissed so the caller can refresh
  // the route without racing the user's choice. Query the actual output
  // separately because Android may still be negotiating a Bluetooth link.
  fun choose(activity: Activity, complete: (Boolean) -> Unit) {
    if (!active() || dialog != null || activity.isFinishing || activity.isDestroyed) return complete(false)
    val call = system()
    // Use the actual audio owner and re-read its current endpoint on each
    // tap. An external or ambiguous endpoint always gets the full picker.
    val target = runCatching {
      val options = call?.outputs ?: devices().map { CallOutput(it.id.toString(), kind(it.type), label(it)) }
      val current = if (call != null) call.current?.id else current()?.id?.toString()
      if (options.size == 2 && options.map { it.kind }.toSet() == setOf("receiver", "speaker"))
        options.singleOrNull { it.id != current } else null
    }.getOrNull()
    if (target != null && active()) {
      manualRoute = true
      stopWatching()
      if (call != null) {
        call.select(target) { ok -> main.post { complete(ok && active()) } }
        return
      }
      if (runCatching {
          devices().firstOrNull { it.id.toString() == target.id && kind(it.type) == target.kind }
            ?.let(::select) == true
        }.getOrDefault(false)) return complete(true)
    }
    val adapter = ArrayAdapter<String>(activity, android.R.layout.select_dialog_singlechoice)
    var options = emptyList<CallOutput>()
    var accepted = false
    var pending = false
    val sheet = AlertDialog.Builder(activity).setTitle("Audio output")
      .setSingleChoiceItems(adapter, -1) { view, index ->
        val option = options.getOrNull(index)
        if (option != null && active()) {
          manualRoute = true
          stopWatching()
          if (call != null) {
            pending = true
            call.select(option) { ok -> main.post { complete(ok && active()) } }
          } else accepted = runCatching {
            devices().firstOrNull { it.id.toString() == option.id && kind(it.type) == option.kind }
              ?.let(::select) == true
          }.getOrDefault(false)
        }
        view.dismiss()
      }
      .setNegativeButton(android.R.string.cancel, null).create()
    dialog = sheet
    fun update() {
      if (dialog !== sheet) return
      if (!active()) return sheet.dismiss()
      runCatching {
        options = call?.outputs ?: devices().map { CallOutput(it.id.toString(), kind(it.type), label(it)) }
        if (options.isEmpty()) return sheet.dismiss()
        val id = if (call == null) current()?.id?.toString() else call.current?.id
        adapter.clear()
        adapter.addAll(options.map { it.name })
        sheet.listView.clearChoices()
        val index = options.indexOfFirst { it.id == id }
        if (index >= 0) sheet.listView.setItemChecked(index, true)
      }.onFailure { sheet.dismiss() }
    }
    val observer = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) = update()
      override fun onAudioDevicesRemoved(removed: Array<AudioDeviceInfo>) = update()
    }
    sheet.setOnDismissListener {
      if (dialog === sheet) {
        dialog = null
        if (call != null) call.changed = null else runCatching { manager.unregisterAudioDeviceCallback(observer) }
        if (!pending) complete(accepted)
      }
    }
    try {
      sheet.show()
      if (call != null) call.changed = { main.post { update() } }
      else manager.registerAudioDeviceCallback(observer, main)
      update()
    } catch (_: RuntimeException) {
      dialog = null
      if (call != null) call.changed = null else runCatching { manager.unregisterAudioDeviceCallback(observer) }
      runCatching { sheet.dismiss() }
      complete(false)
    }
  }

  fun dismiss() { main.post { dialog?.dismiss() } }

  private fun stopSco() {
    runCatching { manager.isBluetoothScoOn = false }
    runCatching { manager.stopBluetoothSco() }
    sco = false
  }

  @Synchronized fun close() {
    dismiss()
    stopWatching()
    releaseSelection()
  }

  private fun releaseSelection() {
    if (!selected) return
    selected = false
    if (Build.VERSION.SDK_INT >= 31) runCatching { manager.clearCommunicationDevice() }
    else {
      if (sco) stopSco()
      runCatching { manager.isSpeakerphoneOn = oldSpeaker }
    }
  }
}
