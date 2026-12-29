package com.friendlyventures.pepper.actions

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.util.Base64
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.WeakHashMap
import kotlin.concurrent.thread

private const val SAMPLE_RATE = 16_000
private const val BYTE_RATE = SAMPLE_RATE * 2
private const val MAX_PCM = 120 * BYTE_RATE
private const val HEADER = 44

private fun header(size: Int) = ByteBuffer.allocate(HEADER).order(ByteOrder.LITTLE_ENDIAN).apply {
  put("RIFF".toByteArray()).putInt(size + 36).put("WAVEfmt ".toByteArray())
  putInt(16).putShort(1).putShort(1).putInt(SAMPLE_RATE).putInt(BYTE_RATE).putShort(2).putShort(16)
  put("data".toByteArray()).putInt(size)
}.array()

// Only the reader owns and releases the microphone after capture starts.
// A short read interval bounds shutdown even if the UI never calls stop.
private class Recording {
  private val bytes = ByteArray(HEADER + MAX_PCM)
  private var length = 0
  @Volatile private var stopped = false
  private val reader: Thread

  @SuppressLint("MissingPermission") // Explicit runtime request in attachmentIO.ts
  constructor() {
    val channel = AudioFormat.CHANNEL_IN_MONO
    val format = AudioFormat.ENCODING_PCM_16BIT
    val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, format)
    require(minimum > 0)
    val mic = AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, channel, format, maxOf(minimum * 2, 8192))
    try {
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      reader = thread(name = "PepperVoice") {
        try {
          while (!stopped && length < MAX_PCM) {
            val n = mic.read(bytes, HEADER + length, minOf(1024, MAX_PCM - length))
            if (n <= 0) break
            length += n
          }
        } finally {
          mic.release()
        }
      }
    } catch (e: Exception) {
      mic.release()
      throw e
    }
  }

  fun cancel(): Thread {
    stopped = true
    return reader
  }

  fun stop() {
    cancel()
    reader.awaitRelease()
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

internal class VoiceMessages {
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
  private var onEnd: (() -> Unit)? = null

  init { synchronized(Companion) { clients[this] = Unit } }

  fun start() = synchronized(Companion) {
    check(call == null && recording == null)
    awaitCancellations()
    stopPlayback()
    recording = Recording()
  }

  fun background() = synchronized(Companion) {
    // Only a winning call may have stopped this recording for a pending
    // draft handoff. Backgrounding a normal voice note still discards it.
    if (call == null) cancel()
    stopPlayback()
  }

  fun cancel() = synchronized(Companion) {
    // Cancelling from an activity callback must not block the UI. The next
    // microphone owner waits for any last blocking read to return.
    recording?.let { retiring[it.cancel()] = Unit }
    recording = null
  }

  fun finish() = synchronized(Companion) {
    checkNotNull(recording).also { it.stop(); recording = null }
  }.finish()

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
          if (player === source) stopPlayback()
        }
        override fun onPeriodicNotification(source: AudioTrack) {}
      })
      check(track.setNotificationMarkerPosition(size / 2) == AudioTrack.SUCCESS)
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

  fun stopPlayback() = synchronized(Companion) {
    player?.release()
    player = null
    val notify = onEnd
    onEnd = null
    notify?.invoke()
    Unit
  }
}
