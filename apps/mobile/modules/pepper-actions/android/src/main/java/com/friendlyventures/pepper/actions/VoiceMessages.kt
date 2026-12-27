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

  fun cancel() { stopped = true }

  fun finish(): Map<String, Any> {
    cancel()
    reader.join(1000)
    check(!reader.isAlive && length >= 32)
    header(length).copyInto(bytes)
    return mapOf("durationMs" to (length + 16) / 32, "size" to HEADER + length,
      "jpeg" to Base64.encodeToString(bytes, 0, HEADER + length, Base64.NO_WRAP))
  }
}

internal class VoiceMessages {
  private var recording: Recording? = null
  private var player: AudioTrack? = null
  private var onEnd: (() -> Unit)? = null

  @Synchronized fun start() {
    check(recording == null)
    stopPlayback()
    recording = Recording()
  }

  @Synchronized fun cancel() {
    recording?.cancel()
    recording = null
  }

  fun finish() = synchronized(this) {
    checkNotNull(recording).also { recording = null }
  }.finish()

  @Synchronized fun play(jpeg: String, onEnd: () -> Unit) {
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
        override fun onMarkerReached(source: AudioTrack) = synchronized(this@VoiceMessages) {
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

  @Synchronized fun pause() { player?.pause() }
  @Synchronized fun resume() { checkNotNull(player).play() }

  @Synchronized fun stopPlayback() {
    player?.release()
    player = null
    onEnd?.invoke()
    onEnd = null
  }
}
