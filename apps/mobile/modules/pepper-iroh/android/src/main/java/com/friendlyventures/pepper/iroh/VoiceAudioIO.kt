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
) : VoiceAudio {
  private val manager = checkNotNull(context.getSystemService(AudioManager::class.java))
  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val main = Handler(Looper.getMainLooper())
  private val listener = AudioManager.OnAudioFocusChangeListener { change ->
    if (change < 0) interrupted()
  }
  private var focus: AudioFocusRequest? = null
  private var focused = false
  private var previousMode: Int? = null
  private var mic: AudioRecord? = null
  private var output: AudioTrack? = null
  private var echo: AcousticEchoCanceler? = null
  @Volatile private var closed = false
  @Volatile private var captured = 0L
  @Volatile private var played = 0L

  private val watchdog = object : Runnable {
    override fun run() {
      if (closed) return
      if (SystemClock.elapsedRealtime() - minOf(captured, played) > 2000) interrupted()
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

  // The bridge checks permission before consent, open and connect. A failure
  // at any point (including revocation during startup) releases partial I/O.
  @SuppressLint("MissingPermission")
  @Synchronized
  override fun start(): Boolean {
    if (closed || !lease.valid() || !takeFocus()) return false
    // A cold answer borrows the winner's pump only after Android grants
    // communication focus. Denial never activates the native microphone.
    val handle = activate?.invoke() ?: providedHandle
    if (handle == 0L || closed || !lease.valid()) return false
    previousMode = manager.mode
    manager.mode = AudioManager.MODE_IN_COMMUNICATION

    val inputMin = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, PCM)
    val outputMin = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, PCM)
    if (inputMin <= 0 || outputMin <= 0) return false
    val input = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE,
      AudioFormat.CHANNEL_IN_MONO, PCM, maxOf(inputMin, 4 * SAMPLES))
    mic = input
    if (input.state != AudioRecord.STATE_INITIALIZED) return false
    // Some devices apply echo control implicitly for VOICE_COMMUNICATION.
    // Explicitly enable the session effect where the platform exposes it.
    if (AcousticEchoCanceler.isAvailable()) {
      echo = AcousticEchoCanceler.create(input.audioSessionId)
      echo?.let { if (!it.enabled) it.enabled = true }
    }
    val format = AudioFormat.Builder().setEncoding(PCM).setSampleRate(RATE)
      .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
    val track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
      .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(maxOf(outputMin, 4 * SAMPLES)).build()
    output = track
    if (closed || !lease.valid() || track.state != AudioTrack.STATE_INITIALIZED) return false
    input.startRecording()
    if (closed || input.recordingState != AudioRecord.RECORDSTATE_RECORDING) return false
    track.play()
    if (closed || track.playState != AudioTrack.PLAYSTATE_PLAYING) return false
    captured = SystemClock.elapsedRealtime()
    played = captured
    main.postDelayed(watchdog, 1000)
    worker("Pepper voice input") { samples ->
      var at = 0
      while (!closed && lease.valid() && at < SAMPLES) {
        val read = input.read(samples, at, SAMPLES - at, AudioRecord.READ_BLOCKING)
        check(read > 0)
        at += read
      }
      if (!closed && lease.valid()) {
        if (group) GroupNative.capture(handle, samples) else VoiceNative.capture(handle, samples)
      }
      captured = SystemClock.elapsedRealtime()
    }
    worker("Pepper voice output") { samples ->
      if (group) GroupNative.playout(handle, samples) else VoiceNative.playout(handle, samples)
      var at = 0
      while (!closed && lease.valid() && at < SAMPLES) {
        val written = track.write(samples, at, SAMPLES - at, AudioTrack.WRITE_BLOCKING)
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
        while (!closed && lease.valid()) pump(samples)
        if (!closed) interrupted()
      } catch (_: RuntimeException) {
        if (!closed) interrupted()
      }
    }
  }

  override fun close() {
    // Signal cancellation even while a platform constructor blocks in start().
    closed = true
    release()
  }

  @Suppress("DEPRECATION")
  @Synchronized
  private fun release() {
    main.removeCallbacks(watchdog)
    runCatching { mic?.stop() }
    runCatching { output?.pause() }
    runCatching { output?.flush() }
    runCatching { echo?.release() }
    runCatching { mic?.release() }
    runCatching { output?.release() }
    runCatching {
      previousMode?.let { if (manager.mode == AudioManager.MODE_IN_COMMUNICATION) manager.mode = it }
    }
    if (focused) runCatching {
      if (Build.VERSION.SDK_INT >= 26) manager.abandonAudioFocusRequest(checkNotNull(focus))
      else manager.abandonAudioFocus(listener)
    }
  }
}
