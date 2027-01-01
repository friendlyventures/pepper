package com.friendlyventures.pepper.actions

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.PlaybackParams
import android.util.Base64
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.WeakHashMap
import kotlin.concurrent.thread
import kotlin.math.abs
import kotlin.math.sqrt

private const val SAMPLE_RATE = 16_000
private const val BYTE_RATE = SAMPLE_RATE * 2
private const val MAX_PCM = 120 * BYTE_RATE
private const val HEADER = 44

private fun header(size: Int) = ByteBuffer.allocate(HEADER).order(ByteOrder.LITTLE_ENDIAN).apply {
  put("RIFF".toByteArray()).putInt(size + 36).put("WAVEfmt ".toByteArray())
  putInt(16).putShort(1).putShort(1).putInt(SAMPLE_RATE).putInt(BYTE_RATE).putShort(2).putShort(16)
  put("data".toByteArray()).putInt(size)
}.array()

internal val voiceRates = listOf(1.0, 1.25, 1.5, 2.0)

// Only the reader owns and releases the microphone after capture starts.
// A short read interval bounds shutdown even if the UI never calls stop.
private class Recording {
  private val bytes = ByteArray(HEADER + MAX_PCM)
  private var length = 0
  @Volatile private var stopped = false
  @Volatile var level = 0.0
    private set
  private lateinit var reader: Thread
  private var paused = false

  init { capture() }

  @SuppressLint("MissingPermission") // Explicit runtime request in attachmentIO.ts
  private fun capture() {
    // A new recorder for each segment releases the mic while paused. All
    // segments append to the same bounded PCM buffer, with no silence added.
    check(length < MAX_PCM)
    val channel = AudioFormat.CHANNEL_IN_MONO
    val format = AudioFormat.ENCODING_PCM_16BIT
    val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
    require(minimum > 0)
    val mic = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, channel, format, maxOf(minimum * 2, 8192))
    try {
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      stopped = false
      reader = thread(name = "PepperVoice") {
        try {
          while (!stopped && length < MAX_PCM) {
            val n = mic.read(bytes, HEADER + length, minOf(1024, MAX_PCM - length))
            if (n <= 0) break
            var peak = 0
            for (i in HEADER + length until HEADER + length + n step 2) {
              val sample = (bytes[i].toInt() and 255) or (bytes[i + 1].toInt() shl 8)
              peak = maxOf(peak, abs(sample))
            }
            level = sqrt(peak / 32768.0)
            length += n
          }
        } finally {
          level = 0.0
          mic.release()
        }
      }
    } catch (e: Exception) {
      mic.release()
      throw e
    }
  }

  fun requestStop(): Thread {
    stopped = true
    paused = false
    return reader
  }

  fun stop() {
    requestStop().awaitRelease()
  }

  fun pause() {
    if (paused) return
    check(!stopped) // Never resume a recording ended by an interruption.
    stop()
    paused = true
  }

  fun resume() {
    check(paused)
    capture()
    paused = false
  }

  fun finish(): Map<String, Any> {
    check(length >= 32)
    header(length).copyInto(bytes)
    return mapOf("durationMs" to (length + 16) / 32, "size" to HEADER + length,
      "jpeg" to Base64.encodeToString(bytes, 0, HEADER + length, Base64.NO_WRAP))
  }
}

private fun Thread.awaitRelease() {
  join(1000)
  check(!isAlive)
}

internal class VoiceMessages(private val isForeground: () -> Boolean) {
  // Notification answers can bypass the JS composer, even with an active
  // React context. Serialize takeover and delayed note starts across reloads.
  companion object {
    private val clients = WeakHashMap<VoiceMessages, Unit>()
    private val retiring = WeakHashMap<Thread, Unit>()
    private var call: Runnable? = null

    private fun awaitCancellations() {
      for (reader in retiring.keys.toList()) reader.awaitRelease()
      retiring.clear()
    }

    @JvmStatic fun claimForCall(): Runnable = synchronized(this) {
      check(call == null)
      val token = object : Runnable {
        override fun run() = synchronized(Companion) {
          if (call === this) call = null
        }
      }
      call = token
      try {
        awaitCancellations()
        for (client in clients.keys.toList()) {
          // Stop capture but leave the bytes for the composer's finish().
          client.recording?.stop()
          client.stopPlayback()
        }
      } catch (e: Exception) {
        token.run()
        throw e
      }
      token
    }
  }

  private var recording: Recording? = null
  private var player: AudioTrack? = null
  private var frames = 0
  private var startFrame = 0
  private var onEnd: (() -> Unit)? = null

  init { synchronized(Companion) { clients[this] = Unit } }

  fun start() = synchronized(Companion) {
    check(call == null && recording == null)
    awaitCancellations()
    // Keep this check under the same lock as background(), even if a
    // pending start had to wait for the previous microphone to release.
    check(isForeground())
    stopPlayback()
    recording = Recording()
  }

  fun background() = synchronized(Companion) {
    // Leave the captured bytes for manual review. Only finish() or the next
    // microphone owner should wait for the final read, never this UI callback.
    recording?.requestStop()
    stopPlayback()
  }

  fun cancel() = synchronized(Companion) {
    // Cancelling from an activity callback must not block the UI. The next
    // microphone owner waits for any last blocking read to return.
    recording?.let { retiring[it.requestStop()] = Unit }
    recording = null
  }

  fun finish() = synchronized(Companion) {
    checkNotNull(recording).also { it.stop(); recording = null }
  }.finish()

  fun pauseRecording() = synchronized(Companion) {
    check(call == null)
    checkNotNull(recording).pause()
  }

  fun resumeRecording() = synchronized(Companion) {
    check(call == null && isForeground())
    checkNotNull(recording).resume()
  }

  fun recordingLevel() = synchronized(Companion) { recording?.level ?: 0.0 }

  fun play(jpeg: String, onEnd: () -> Unit) = synchronized(Companion) {
    check(call == null)
    stopPlayback()
    check(recording == null)
    val bytes = Base64.decode(jpeg, Base64.NO_WRAP)
    val size = bytes.size - HEADER
    require(size in 16..MAX_PCM && size % 2 == 0 && header(size).contentEquals(bytes.copyOfRange(0, HEADER)))
    val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
      .setSampleRate(SAMPLE_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
    val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    val track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
      .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(size).build()
    try {
      check(track.write(bytes, HEADER, size) == size)
      track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
        override fun onMarkerReached(source: AudioTrack) = synchronized(Companion) {
          // A previous marker may already have been posted when we seek.
          if (player === source && startFrame + source.playbackHeadPosition >= frames) stopPlayback()
        }
        override fun onPeriodicNotification(source: AudioTrack) {}
      })
      frames = size / 2
      startFrame = 0
      check(track.setNotificationMarkerPosition(frames) == AudioTrack.SUCCESS)
      track.play()
      player = track
      this.onEnd = onEnd
    } catch (error: Exception) {
      track.release()
      throw error
    }
  }

  fun pause() { synchronized(Companion) { player?.pause() } }
  fun resume() = synchronized(Companion) { check(call == null); checkNotNull(player).play() }

  fun position() = synchronized(Companion) {
    val track = player ?: return@synchronized -1
    (startFrame + track.playbackHeadPosition).coerceAtMost(frames) / (SAMPLE_RATE / 1000)
  }

  fun seek(ms: Double) = synchronized(Companion) {
    require(ms.isFinite())
    val track = checkNotNull(player)
    val frame = (ms * SAMPLE_RATE / 1000).toInt().coerceIn(0, frames)
    if (frame == frames) return@synchronized stopPlayback()
    val playing = track.playState == AudioTrack.PLAYSTATE_PLAYING
    try {
      if (playing) track.pause()
      // The play head counts frames played, not the offset in the static
      // buffer. Reset that count and arm the marker for the remaining frames.
      check(track.reloadStaticData() == AudioTrack.SUCCESS)
      check(track.setPlaybackHeadPosition(frame) == AudioTrack.SUCCESS)
      startFrame = frame
      check(track.setNotificationMarkerPosition(frames - frame) == AudioTrack.SUCCESS)
      if (playing) track.play()
    } catch (error: Exception) {
      stopPlayback()
      throw error
    }
  }

  fun rate(speed: Double) = synchronized(Companion) {
    require(speed in voiceRates)
    checkNotNull(player).playbackParams = PlaybackParams().allowDefaults()
      .setSpeed(speed.toFloat()).setPitch(1f)
  }

  fun stopPlayback() = synchronized(Companion) {
    player?.release()
    player = null
    val notify = onEnd
    onEnd = null
    notify?.invoke()
    Unit
  }
}
