package com.friendlyventures.pepper.iroh

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Synthetic feedback is local-only. Never mix it into the outgoing PCM
// stream or change the user's communication device or volume.
internal object CallTones {
  private const val RATE = 16000
  private const val HEADER = 44
  private val loops = setOf("incoming", "connecting", "ringback", "reconnecting")
  private val singles = setOf("connected", "busy", "disconnected")
  private val main = Handler(Looper.getMainLooper())
  private var current: Cue? = null

  @Synchronized fun change(source: Any, app: Context?, id: String, name: String,
                           expiresAt: Double? = null, foreground: () -> Boolean): Boolean {
    if (name == "stop") {
      current?.takeIf { it.source === source && it.id == id }?.stop()
      return true
    }
    if (app == null || id.isBlank() || id.length > 128 || name !in loops && name !in singles) return false
    val lifetime = if (name == "incoming" && expiresAt != null) {
      val now = System.currentTimeMillis()
      if (!expiresAt.isFinite() || expiresAt <= now) return false
      (expiresAt.toLong() - now).coerceAtMost(30_000L)
    } else 30_000L
    if (lifetime <= 0) return false
    val owner = VoiceAudioIO.ownerId
    if (owner != null && owner != id) return false
    val previous = current
    if (previous?.source === source && previous.id == id && previous.name == name) return true
    previous?.stop()
    val cue = runCatching { Cue(source, app, id, name, lifetime, foreground) }.getOrNull() ?: return false
    current = cue
    cue.run()
    return current === cue
  }

  @Synchronized fun dismiss(source: Any) { current?.takeIf { it.source === source }?.stop() }
  @Synchronized fun systemRing() { current?.takeIf { it.name == "incoming" }?.stop() }
  @Synchronized fun takingFocus() { current?.stop() }
  @Synchronized fun closing(id: String) {
    current?.takeIf { it.id == id && !it.terminal }?.stop()
  }

  private class Cue(
    val source: Any, val app: Context, val id: String, val name: String, lifetime: Long,
    val foreground: () -> Boolean,
  ) : Runnable {
    private val manager = checkNotNull(app.getSystemService(AudioManager::class.java))
    private val notices = checkNotNull(app.getSystemService(NotificationManager::class.java))
    private val incoming = name == "incoming"
    val terminal = name == "disconnected" || name == "busy"
    private val inCall = name == "connected" || name == "reconnecting"
    private val created = SystemClock.elapsedRealtime()
    private var expires = created + lifetime
    private var output: AudioTrack? = null
    private var focus: AudioFocusRequest? = null
    private var focused = false
    private val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (change < 0) synchronized(CallTones) { stop() }
    }

    private fun audible(): Boolean {
      if (!foreground() || manager.ringerMode != AudioManager.RINGER_MODE_NORMAL ||
        notices.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return false
      val stream = if (incoming) AudioManager.STREAM_RING else AudioManager.STREAM_VOICE_CALL
      if (manager.isStreamMute(stream) || manager.getStreamVolume(stream) == 0) return false
      if (incoming) {
        if (IncomingCalls.ownsAlert || !notices.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= 26) notices.getNotificationChannel(INCOMING)?.let {
          if (it.importance < NotificationManager.IMPORTANCE_DEFAULT || it.sound == null) return false
        }
      }
      return true
    }

    private fun available(): Boolean {
      // A connected call already owns focus. Acquiring a second focus
      // request here could cause that very call to tear down its microphone.
      return if (inCall) VoiceAudioIO.routes(id) != null
      else VoiceAudioIO.ownerId == null && manager.mode == AudioManager.MODE_NORMAL
    }

    override fun run() = synchronized(CallTones) {
      if (current !== this) return@synchronized
      try {
        val now = SystemClock.elapsedRealtime()
        if (now >= expires || !audible()) return@synchronized stop()
        // Telecom may still be releasing communication mode after the
        // last PCM worker releases ownership. Never request competing focus.
        val owner = VoiceAudioIO.ownerId
        if (terminal && output == null && (owner == id ||
            owner == null && manager.mode == AudioManager.MODE_IN_COMMUNICATION)) {
          if (now - created >= 1000) return@synchronized stop()
          main.postDelayed(this, 50)
          return@synchronized
        }
        if (!available()) return@synchronized stop()
        if (output == null) start()
        if (current === this) main.postDelayed(this, (expires - SystemClock.elapsedRealtime()).coerceIn(1, 250))
      } catch (_: Exception) {
        stop()
      }
    }

    @Suppress("DEPRECATION")
    private fun start() {
      // Only the seven reviewed assets can reach this path. They contain
      // canonical 16 kHz mono PCM16, including the silence between repeats.
      val bytes = app.assets.open("pepper-call-tones/$name.wav").use { it.readBytes() }
      val size = bytes.size - HEADER
      val wav = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
      check(size in 2..128000 && size % 2 == 0 && wav.getInt(0) == 0x46464952 &&
        wav.getInt(8) == 0x45564157 && wav.getShort(20).toInt() == 1 && wav.getShort(22).toInt() == 1 &&
        wav.getInt(24) == RATE && wav.getShort(34).toInt() == 16 && wav.getInt(40) == size)
      val attributes = AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .setUsage(if (incoming) AudioAttributes.USAGE_NOTIFICATION_RINGTONE else AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .build()
      val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
      val track = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
        .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(size).build()
      output = track
      check(track.write(bytes, HEADER, size) == size)
      if (name in loops) check(track.setLoopPoints(0, size / 2, -1) == AudioTrack.SUCCESS)
      if (!inCall) {
        val result = if (Build.VERSION.SDK_INT >= 26) {
          val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(attributes).setOnAudioFocusChangeListener(listener, main)
            .setWillPauseWhenDucked(true).build()
          focus = request
          manager.requestAudioFocus(request)
        } else manager.requestAudioFocus(listener, if (incoming) AudioManager.STREAM_RING else AudioManager.STREAM_VOICE_CALL,
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        focused = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        check(focused)
      }
      check(current === this && audible() && available() && SystemClock.elapsedRealtime() < expires)
      track.play()
      if (name in singles) expires = SystemClock.elapsedRealtime() + size * 500L / RATE + 100
    }

    @Suppress("DEPRECATION")
    fun stop() {
      if (current !== this) return
      current = null
      main.removeCallbacks(this)
      output?.let {
        runCatching { it.stop() }
        runCatching { it.release() }
      }
      if (focused) runCatching {
        if (Build.VERSION.SDK_INT >= 26) manager.abandonAudioFocusRequest(checkNotNull(focus))
        else manager.abandonAudioFocus(listener)
      }
    }
  }
}
