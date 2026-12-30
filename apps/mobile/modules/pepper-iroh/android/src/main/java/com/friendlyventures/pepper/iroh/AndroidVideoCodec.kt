package com.friendlyventures.pepper.iroh

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Bundle
import android.view.Surface
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

// Serialize codec operations. Keep capture shallow and allow a short burst
// of ordered, compressed pictures to reach the decoder. A lost
// compressed frame invalidates prediction before the next accepted packet.
private class VideoWorker(name: String, private val capacity: Int = 2) {
  private val executor = Executors.newSingleThreadScheduledExecutor { Thread(it, name) }
  private var count = 0
  private var lastWasLoss = false
  @Volatile var active = true
    private set

  @Synchronized
  fun submit(loss: (() -> Unit)? = null, release: () -> Unit = {}, work: () -> Unit): Boolean {
    if (!active) return false
    if (count >= capacity) {
      if (loss != null) lost(loss)
      return false
    }
    val submitted = System.nanoTime()
    lastWasLoss = false
    count++
    executor.execute {
      try {
        if (active) {
          if (System.nanoTime() - submitted > 150_000_000L) loss?.invoke()
          else work()
        }
      } finally {
        try { release() } finally { synchronized(this) { count-- } }
      }
    }
    return true
  }

  @Synchronized
  fun lost(report: () -> Unit) {
    // Coalesce adjacent losses only. An admitted IDR between two drops
    // may have already recovered prediction when the second loss is due.
    if (!active || lastWasLoss) return
    lastWasLoss = true
    executor.execute {
      if (active) report()
    }
  }

  @Synchronized
  fun poll(work: () -> Unit) {
    if (active) executor.schedule({ if (active) work() }, 5, TimeUnit.MILLISECONDS)
  }

  @Synchronized
  fun close(release: () -> Unit) {
    if (!active) return
    active = false
    executor.execute(release)
    executor.shutdown()
  }
}

private const val AVC = MediaFormat.MIMETYPE_VIDEO_AVC

// The wire format has no per-peer size negotiation. Both orientations must
// decode at the sender's ceiling. openCodec caps unverified codecs at VGA,
// so only claim HD support on devices reporting hardware acceleration.
internal object CallVideoCodecs {
  private val codecs by lazy {
    val available = runCatching { MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos }
      .getOrDefault(emptyArray())
    available.mapNotNull { info ->
      runCatching {
        if (Build.VERSION.SDK_INT < 29 || !info.isHardwareAccelerated || AVC !in info.supportedTypes)
          return@runCatching null
        val caps = info.getCapabilitiesForType(AVC)
        if (info.isEncoder && MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface !in caps.colorFormats)
          return@runCatching null
        caps.videoCapabilities?.let { info.isEncoder to it }
      }.getOrNull()
    }
  }

  private val encoders by lazy { codecs.filter { it.first }.map { it.second } }
  private fun decode(w: Int, h: Int) = codecs.any { (encode, sizes) ->
    !encode && sizes.isSizeSupported(w, h) && sizes.isSizeSupported(h, w)
  }
  private fun supports(caps: MediaCodecInfo.VideoCapabilities, w: Int, h: Int, fps: Int) =
    runCatching {
      caps.areSizeAndRateSupported(w, h, fps.toDouble()) &&
        caps.areSizeAndRateSupported(h, w, fps.toDouble())
    }.getOrDefault(false)

  fun canEncode(w: Int, h: Int, fps: Int, rate: Int) =
    encoders.any { supports(it, w, h, fps) && it.bitrateRange.contains(rate) }

  val cameraReceive by lazy {
    CameraTier.mask { tier ->
      codecs.any { (encode, sizes) -> !encode && supports(sizes, tier.width, tier.height, tier.fps) }
    }
  }
  val cameraHD by lazy { encoders.any { it.isSizeSupported(1280, 720) && it.isSizeSupported(720, 1280) } }
  val camera by lazy {
    decode(1280, 720) && (cameraHD || encoders.any { it.isSizeSupported(640, 480) && it.isSizeSupported(480, 640) })
  }
  val receiveScreen by lazy { decode(1920, 1080) }
  val screenReceive by lazy {
    ScreenTier.mask(60f) { tier ->
      val small = tier == ScreenTier.COMPACT
      codecs.any { (encode, sizes) ->
        !encode && supports(sizes, if (small) 1280 else 1920, if (small) 720 else 1080, tier.fps)
      }
    }
  }
  fun screenSize(width: Int, height: Int) = ScreenSize.choose(width, height) { w, h ->
    encoders.any { it.areSizeAndRateSupported(w, h, 30.0) }
  }
  val sendScreen by lazy { screenSize(1920, 1080) != null && screenSize(1080, 1920) != null }
}

private class Codec(val media: MediaCodec, val hardware: Boolean?, val input: Surface?)

// On older Android, hardware status is unknown. Never assume acceleration
// from the codec name. Keep software and unverified devices at VGA or less.
private fun openCodec(width: Int, height: Int, target: Surface?,
                      configure: (MediaFormat, MediaCodecInfo.CodecCapabilities) -> Unit): Codec {
  val encode = target == null
  val choices = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
    .filter { it.isEncoder == encode && it.supportedTypes.contains(AVC) }
    .sortedByDescending { Build.VERSION.SDK_INT >= 29 && it.isHardwareAccelerated }
  for (info in choices) {
    val hardware = if (Build.VERSION.SDK_INT >= 29) info.isHardwareAccelerated else null
    if (hardware != true && (maxOf(width, height) > 640 || minOf(width, height) > 480)) continue
    var codec: MediaCodec? = null
    var input: Surface? = null
    try {
      val caps = info.getCapabilitiesForType(AVC)
      if (caps.videoCapabilities?.isSizeSupported(width, height) != true) continue
      if (encode && MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface !in caps.colorFormats) continue
      val format = MediaFormat.createVideoFormat(AVC, width, height)
      format.setInteger(MediaFormat.KEY_PRIORITY, 0)
      configure(format, caps)
      codec = MediaCodec.createByCodecName(info.name)
      codec.configure(format, target, null, if (encode) MediaCodec.CONFIGURE_FLAG_ENCODE else 0)
      if (encode) input = codec.createInputSurface()
      codec.start()
      return Codec(codec, hardware, input)
    } catch (_: Exception) {
      input?.release()
      runCatching { codec?.release() }
    }
  }
  error("Unsupported AVC configuration")
}

private fun ByteBuffer.bytes(): ByteArray {
  require(remaining() in 1..VideoAnnexB.LIMIT)
  return ByteArray(remaining()).also { get(it) }
}

// Encoder input is synchronous. A decoder may need more input before the
// next output becomes available, so it must also support nonblocking pulls.
private fun MediaCodec.drain(
  format: (MediaFormat) -> Unit,
  config: (ByteArray) -> Unit,
  nonblocking: Boolean = false,
  frame: (Int, MediaCodec.BufferInfo) -> Boolean,
): Boolean {
  val info = MediaCodec.BufferInfo()
  val until = System.nanoTime() + 300_000_000L
  while (true) {
    val waitUs = (until - System.nanoTime()) / 1000L
    check(waitUs > 0)
    val index = dequeueOutputBuffer(info, if (nonblocking) 0L else waitUs)
    when {
      index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> format(outputFormat)
      index == MediaCodec.INFO_TRY_AGAIN_LATER && nonblocking -> return false
      index == MediaCodec.INFO_TRY_AGAIN_LATER -> error("AVC timed out")
      index >= 0 -> {
        var render = false
        try {
          check(info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM == 0)
          if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
            config(checkNotNull(getOutputBuffer(index)).bytes())
          } else {
            check(info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_PARTIAL_FRAME == 0)
            render = frame(index, info)
            return true
          }
        } finally {
          releaseOutputBuffer(index, render)
        }
      }
    }
  }
}

internal class AndroidVideoEncoder(
  private val output: (Frame) -> Unit,
  private val failure: () -> Unit,
  private val detach: (Surface) -> Unit = {},
) : AutoCloseable {
  class Frame(
    val bytes: ByteArray, val ptsUs: Long, val width: Int, val height: Int,
    val idr: Boolean, val hardwareAccelerated: Boolean?,
  )

  private val worker = VideoWorker("Pepper video encode")
  private var session: Codec? = null
  private var config = VideoAnnexB.Config()
  private var width = 0
  private var height = 0
  private var rotation = 0
  private var bitrate = 0
  private var frameRate = 30
  private var previous = -1L

  // Draw once on the encoder worker into the borrowed input Surface, set the
  // given EGL presentation time (ns), then swap. Submit upright pixels; rotation
  // tracks camera/display orientation changes, including 180 degrees. Keep local
  // preview separate. Accepted submissions always invoke release, even on close.
  // If false, the caller still owns the frame. Keep requesting IDR until emitted.
  fun submit(width: Int, height: Int, ptsUs: Long, bitrate: Int, rotation: Int = 0,
             forceIDR: Boolean = false, release: () -> Unit = {}, fps: Int = 30,
             draw: (Surface, Long) -> Boolean): Boolean {
    if (!VideoAnnexB.validSize(width, height) || ptsUs !in 0L..Long.MAX_VALUE / 1000 ||
        bitrate <= 0 || fps !in 15..60 || rotation !in 0..270 || rotation % 90 != 0) return false
    return worker.submit(release = release) {
      val result = try {
        if (width != this.width || height != this.height || rotation != this.rotation ||
            fps != frameRate || ptsUs <= previous) reset()
        frameRate = fps
        this.width = width
        this.height = height
        this.rotation = rotation
        val fresh = session == null
        val codec = session ?: create(bitrate).also { session = it }
        if (!fresh && (forceIDR || bitrate != this.bitrate)) {
          codec.media.setParameters(Bundle().apply {
            if (forceIDR) putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
            if (bitrate != this@AndroidVideoEncoder.bitrate) putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitrate)
          })
        }
        this.bitrate = bitrate
        if (!worker.active) return@submit
        check(draw(checkNotNull(codec.input), ptsUs * 1000))
        val picture = encode(codec.media)
        check(picture.idr || (!fresh && !forceIDR))
        picture.format?.let { check(it.width == width && it.height == height) }
        previous = ptsUs
        Frame(picture.packet(), ptsUs, width, height, picture.idr, codec.hardware)
      } catch (_: Exception) {
        reset()
        if (worker.active) failure()
        return@submit
      }
      if (worker.active) output(result)
    }
  }

  private fun create(rate: Int) = openCodec(width, height, null) { format, caps ->
    if (frameRate > 30) {
      check(caps.videoCapabilities?.areSizeAndRateSupported(width, height, frameRate.toDouble()) == true)
    }
    val profile = MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline
    format.setInteger(MediaFormat.KEY_PROFILE, if (caps.profileLevels.any { it.profile == profile })
      profile else MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
    format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
    format.setInteger(MediaFormat.KEY_BIT_RATE, rate)
    format.setInteger(MediaFormat.KEY_FRAME_RATE, frameRate)
    format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 4)
    if (Build.VERSION.SDK_INT >= 26) format.setInteger(MediaFormat.KEY_LATENCY, 0)
    if (Build.VERSION.SDK_INT >= 29) format.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
  }

  private fun encode(codec: MediaCodec): VideoAnnexB.Picture {
    var picture: VideoAnnexB.Picture? = null
    codec.drain(format = { format ->
      for (key in listOf("csd-0", "csd-1")) {
        format.getByteBuffer(key)?.let { config.add(it.duplicate().bytes()) }
      }
    }, config = config::add) { index, _ ->
      picture = VideoAnnexB.picture(checkNotNull(codec.getOutputBuffer(index)).bytes(), config)
      false
    }
    return checkNotNull(picture)
  }

  private fun reset() {
    val codec = session ?: return
    session = null
    config = VideoAnnexB.Config()
    previous = -1L
    codec.input?.let {
      runCatching { detach(it) }
      it.release()
    }
    runCatching { codec.media.release() }
  }

  // The first close owns cleanup. Run afterRelease on the codec worker
  // after all frame releases and the final EGL detach.
  fun close(afterRelease: () -> Unit) = worker.close {
    reset()
    afterRelease()
  }

  override fun close() = close {}
}

internal class AndroidVideoDecoder(
  private val surface: Surface,
  private val output: (ptsUs: Long, width: Int, height: Int, hardware: Boolean?) -> Unit,
  private val needsIDR: () -> Unit,
) : AutoCloseable {
  private class Pending(val ptsUs: Long, val canRender: () -> Boolean) {
    val submitted = System.nanoTime()
  }

  private val worker = VideoWorker("Pepper video decode", capacity = 4)
  private val pending = ArrayDeque<Pending>()
  private var polling = false
  private var session: Codec? = null
  private var format: VideoAnnexB.Format? = null
  private var waiting = false

  // Submit immutable packets. The caller owns the display Surface and creates
  // a new decoder on replacement.
  // The callback means handed to that surface, not a display-vsync observation.
  fun submit(bytes: ByteArray, ptsUs: Long, discontinuity: Boolean = false,
             expectedWidth: Int? = null, expectedHeight: Int? = null, expectedIDR: Boolean? = null,
             canRender: () -> Boolean = { true }): Boolean {
    if (bytes.size !in 1..VideoAnnexB.LIMIT || ptsUs < 0) {
      worker.lost(::lost)
      return false
    }
    // Transport stops its repair timer on receipt of each IDR. If that
    // replacement is unusable too, a still screen may never send again.
    // Rearm even when the IDR expires in the queue. Coalesce failed deltas.
    val replacement = expectedIDR == true
    return worker.submit(loss = {
      if (replacement) waiting = false
      lost()
    }) {
      try {
        if (replacement) waiting = false
        if (discontinuity) reset()
        val picture = VideoAnnexB.picture(bytes)
        val next = picture.format
        val size = checkNotNull(next ?: format)
        check((expectedWidth == null || size.width == expectedWidth) &&
          (expectedHeight == null || size.height == expectedHeight) &&
          (expectedIDR == null || picture.idr == expectedIDR))
        if (!canRender()) return@submit
        if (next != null && format?.matches(next) != true) {
          reset()
          session = create(next)
          format = next
        }
        val active = checkNotNull(session)
        check(surface.isValid)
        val decoder = active.media
        drain()
        check(pending.size < 4)
        val index = decoder.dequeueInputBuffer(15_000)
        check(index >= 0)
        checkNotNull(decoder.getInputBuffer(index)).put(picture.slices)
        decoder.queueInputBuffer(index, 0, picture.slices.size, ptsUs, 0)
        pending.addLast(Pending(ptsUs, canRender))
        drain()
      } catch (_: Exception) {
        lost()
      }
    }
  }

  // Some hardware buffers predictive pictures until the next input. Waiting
  // for the current PTS before submitting that input deadlocks prediction.
  // Match each output to its own authorization, including across sink churn.
  private fun drain() {
    while (pending.isNotEmpty() && worker.active) {
      val codec = checkNotNull(session)
      val size = checkNotNull(format)
      val next = pending.first()
      check(System.nanoTime() - next.submitted <= 300_000_000L)
      var render = false
      val delivered = codec.media.drain(format = {}, config = {}, nonblocking = true) { _, info ->
        check(info.presentationTimeUs == next.ptsUs)
        render = worker.active && surface.isValid && next.canRender()
        render
      }
      if (!delivered) {
        // Also pull when the last picture is a static screen or the camera
        // stops moving. At most one delayed poll exists across codec resets.
        if (!polling) {
          polling = true
          worker.poll {
            polling = false
            try { drain() } catch (_: Exception) { lost() }
          }
        }
        return
      }
      pending.removeFirst()
      waiting = false
      if (render && worker.active && next.canRender()) {
        output(next.ptsUs, size.width, size.height, codec.hardware)
      }
    }
  }

  private fun create(size: VideoAnnexB.Format): Codec {
    check(surface.isValid)
    return openCodec(size.width, size.height, surface) { format, caps ->
      format.setByteBuffer("csd-0", ByteBuffer.wrap(size.sps))
      format.setByteBuffer("csd-1", ByteBuffer.wrap(size.pps))
      format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, VideoAnnexB.LIMIT)
      if (Build.VERSION.SDK_INT >= 30 &&
          caps.isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)) {
        format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
      }
    }
  }

  private fun lost() {
    reset()
    if (!waiting && worker.active) {
      waiting = true
      needsIDR()
    }
  }

  private fun reset() {
    pending.clear()
    runCatching { session?.media?.release() }
    session = null
    format = null
  }

  // Release a caller-owned Surface only when the worker is done with it.
  fun close(afterRelease: () -> Unit) = worker.close {
    reset()
    afterRelease()
  }

  override fun close() = close {}
}
