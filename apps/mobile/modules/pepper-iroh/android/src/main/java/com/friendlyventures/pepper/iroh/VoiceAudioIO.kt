package com.friendlyventures.pepper.iroh

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

private const val RATE = 48_000
private const val SAMPLES = 960
private const val PCM = AudioFormat.ENCODING_PCM_16BIT

// One pair of audio-priority workers per accepted call. Blocking reads and
// writes follow the hardware clocks. No allocations or JS calls per frame.
internal class VoiceAudioIO(
  context: Context,
  private val providedHandle: Long,
  private val lease: CallLease,
  private val interrupted: () -> Unit,
  private val group: Boolean = false,
  private val activate: (() -> Long)? = null,
  private val retained: (() -> Boolean)? = null,
  private val callId: String = lease.id,
) : VoiceAudio {
  companion object {
    // Focus is granted to the app. One session within the app must own it.
    private val owner = AtomicReference<VoiceAudioIO?>()
    val ownerId get() = owner.get()?.callId
    fun routes(id: String) = owner.get()?.takeIf { it.callId == id && it.live() && it.lease.running }?.routes
    fun dismissPicker() { owner.get()?.routes?.dismiss() }
    fun available(context: Context) = owner.get() == null && runCatching {
      context.getSystemService(AudioManager::class.java)?.mode == AudioManager.MODE_NORMAL
    }.getOrDefault(false)
  }

  private val manager = checkNotNull(context.getSystemService(AudioManager::class.java))
  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val main = Handler(Looper.getMainLooper())
  private val listener = AudioManager.OnAudioFocusChangeListener { change ->
    if (change < 0) interrupt()
  }
  private var focus: AudioFocusRequest? = null
  private var focused = false
  private var communication = false
  private var noteClaim: Runnable? = null
  private var mic: AudioRecord? = null
  @Volatile private var output: AudioTrack? = null
  private val routes = CallAudioRoutes(manager, { output?.routedDevice }) {
    owner.get() === this && lease.running && live()
  }
  private var echo: AcousticEchoCanceler? = null
  private val stopped = AtomicBoolean()
  @Volatile private var captured = 0L
  @Volatile private var played = 0L

  private fun live() = !stopped.get() && lease.valid() && retained?.invoke() != false
  private fun interrupt() {
    // The locked-answer owner may still be blocked in setup. Fence both
    // pumps immediately, before its serial worker can service teardown.
    if (stopped.compareAndSet(false, true)) main.post { interrupted() }
  }

  private fun modeAvailable() = when (manager.mode) {
    AudioManager.MODE_NORMAL, AudioManager.MODE_IN_COMMUNICATION -> true
    else -> false
  }

  private val watchdog = object : Runnable {
    override fun run() {
      if (stopped.get()) return
      if (!live() || !runCatching { modeAvailable() }.getOrDefault(false) ||
        SystemClock.elapsedRealtime() - minOf(captured, played) > 2000) interrupt()
      else main.postDelayed(this, 1000)
    }
  }

  @Suppress("DEPRECATION")
  private fun takeFocus(): Boolean {
    val result = if (Build.VERSION.SDK_INT >= 26) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes).setOnAudioFocusChangeListener(listener, main)
        .setWillPauseWhenDucked(true).build()
      focus = request
      manager.requestAudioFocus(request)
    } else manager.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    focused = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    return focused
  }

  @SuppressLint("MissingPermission")
  private fun startInput(): AudioRecord {
    val inputMin = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, PCM)
    check(inputMin > 0)
    val input = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE,
      AudioFormat.CHANNEL_IN_MONO, PCM, maxOf(inputMin, 4 * SAMPLES))
    mic = input
    check(input.state == AudioRecord.STATE_INITIALIZED)
    // Some devices apply echo control implicitly for VOICE_COMMUNICATION.
    // Explicitly enable the session effect where the platform exposes it.
    if (AcousticEchoCanceler.isAvailable()) {
      echo = AcousticEchoCanceler.create(input.audioSessionId)
      echo?.let { if (!it.enabled) it.enabled = true }
    }
    check(live() && modeAvailable())
    input.startRecording()
    check(live() && input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
    return input
  }

  private fun startOutput(): AudioTrack {
    val outputMin = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, PCM)
    check(outputMin > 0)
    val format = AudioFormat.Builder().setEncoding(PCM).setSampleRate(RATE)
      .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
    val track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
      .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(maxOf(outputMin, 4 * SAMPLES)).build()
    output = track
    check(live() && modeAvailable() && track.state == AudioTrack.STATE_INITIALIZED)
    track.play()
    check(live() && track.playState == AudioTrack.PLAYSTATE_PLAYING)
    return track
  }

  @Synchronized
  fun reserve(): Boolean {
    if (owner.get() === this) return live() && noteClaim != null
    if (!live() || !owner.compareAndSet(null, this)) return false
    CallTones.takingFocus()
    if (manager.mode != AudioManager.MODE_NORMAL || !takeFocus() || !live()) return false
    // Both Expo modules are bundled independently. A missing or busy note
    // owner fails closed. No note is interrupted before a deliberate answer.
    noteClaim = runCatching {
      Class.forName("com.friendlyventures.pepper.actions.VoiceMessages")
        .getMethod("claimForCall").invoke(null) as Runnable
    }.getOrNull() ?: return false
    return live() && manager.mode == AudioManager.MODE_NORMAL
  }

  @Synchronized
  override fun start(): Boolean {
    if (communication || !reserve() || manager.mode != AudioManager.MODE_NORMAL) return false
    val handle = activate?.invoke() ?: providedHandle
    if (handle == 0L || !live() || manager.mode != AudioManager.MODE_NORMAL) return false
    manager.mode = AudioManager.MODE_IN_COMMUNICATION
    communication = true
    var input = startInput()
    var track = startOutput()
    // Let Android select the communication route. A device switch can
    // invalidate one stream. Recreate that direction once per 2 s window,
    // discarding partial frames and preserving the authenticated call.
    var nextInputReset = 0L
    var nextOutputReset = 0L
    captured = SystemClock.elapsedRealtime()
    played = captured
    main.postDelayed(watchdog, 1000)
    worker("Pepper voice input") { samples ->
      var at = 0
      while (live() && at < SAMPLES) {
        val read = input.read(samples, at, SAMPLES - at, AudioRecord.READ_BLOCKING)
        if (read == AudioRecord.ERROR_DEAD_OBJECT) {
          synchronized(this) {
            check(live() && modeAvailable() && SystemClock.elapsedRealtime() >= nextInputReset)
            stopInput()
            input = startInput()
            nextInputReset = SystemClock.elapsedRealtime() + 2000
          }
          return@worker
        }
        check(read > 0)
        at += read
      }
      if (live()) {
        if (group) GroupNative.capture(handle, samples) else VoiceNative.capture(handle, samples)
      }
      captured = SystemClock.elapsedRealtime()
    }
    worker("Pepper voice output") { samples ->
      if (group) GroupNative.playout(handle, samples) else VoiceNative.playout(handle, samples)
      var at = 0
      while (live() && at < SAMPLES) {
        val written = track.write(samples, at, SAMPLES - at, AudioTrack.WRITE_BLOCKING)
        if (written == AudioTrack.ERROR_DEAD_OBJECT) {
          synchronized(this) {
            check(live() && modeAvailable() && SystemClock.elapsedRealtime() >= nextOutputReset)
            stopOutput()
            track = startOutput()
            nextOutputReset = SystemClock.elapsedRealtime() + 2000
          }
          return@worker
        }
        check(written > 0)
        at += written
      }
      played = SystemClock.elapsedRealtime()
    }
    return true
  }

  private fun worker(name: String, pump: (ShortArray) -> Unit) {
    thread(name = name, isDaemon = true) {
      try {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
        val samples = ShortArray(SAMPLES)
        while (live()) pump(samples)
      } catch (_: RuntimeException) {
        // A released or unusable stream shares the lease-loss exit below.
      }
      interrupt()
    }
  }

  override fun close() {
    // Signal cancellation even while a platform constructor blocks in start().
    stopped.set(true)
    release()
  }

  private fun stopInput() {
    runCatching { mic?.stop() }
    runCatching { echo?.release() }
    runCatching { mic?.release() }
    echo = null
    mic = null
  }

  private fun stopOutput() {
    runCatching { output?.pause() }
    runCatching { output?.flush() }
    runCatching { output?.release() }
    output = null
  }

  @Suppress("DEPRECATION")
  @Synchronized
  private fun release() {
    if (owner.get() !== this) return
    main.removeCallbacks(watchdog)
    CallTones.closing(callId)
    routes.close()
    stopInput()
    stopOutput()
    runCatching {
      if (communication && manager.mode == AudioManager.MODE_IN_COMMUNICATION)
        manager.mode = AudioManager.MODE_NORMAL
    }
    if (focused) runCatching {
      if (Build.VERSION.SDK_INT >= 26) manager.abandonAudioFocusRequest(checkNotNull(focus))
      else manager.abandonAudioFocus(listener)
    }
    noteClaim?.run()
    noteClaim = null
    owner.compareAndSet(this, null)
  }
}
