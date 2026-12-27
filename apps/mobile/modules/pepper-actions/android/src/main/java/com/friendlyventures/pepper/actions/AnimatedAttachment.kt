package com.friendlyventures.pepper.actions

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Base64
import com.facebook.imagepipeline.animated.base.AnimatedDrawableFrameInfo.BlendOperation.NO_BLEND
import com.facebook.imagepipeline.animated.base.AnimatedDrawableFrameInfo.DisposalMethod.DISPOSE_TO_BACKGROUND
import com.facebook.imagepipeline.animated.base.AnimatedDrawableFrameInfo.DisposalMethod.DISPOSE_TO_PREVIOUS
import com.facebook.imagepipeline.animated.base.AnimatedImage
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.roundToInt

// Encode one cycle. The normal GIF player loops the resulting silent AVC
// attachment on every platform. Never build a list of full decoded frames.
internal object AnimatedAttachment {
  private const val LIMIT = 4 * 1024 * 1024

  fun encode(context: Context, source: AnimatedImage): Map<String, Any> {
    require(source.frameCount in 2..600 && source.width in 1..1920 && source.height in 1..1920)
    require(source.frameCount.toLong() * source.width * source.height <= 160_000_000)
    val delays = source.frameDurations.map { if (it < 20) 100 else it }
    val duration = delays.sumOf { it.toLong() }
    require(duration in 1..30000)
    val scale = minOf(1f, 512f / maxOf(source.width, source.height))
    fun align(size: Int) = (size * scale / 16).roundToInt().coerceAtLeast(4) * 16
    val w = align(source.width)
    val h = align(source.height)
    val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
      setInteger(MediaFormat.KEY_FRAME_RATE, (source.frameCount * 1000 / duration).toInt().coerceIn(1, 50))
      setInteger(MediaFormat.KEY_BIT_RATE, minOf(2_000_000, (LIMIT * 6500L / duration).toInt()))
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
    }
    val file = File.createTempFile("animated-", ".mp4", context.cacheDir)
    val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    try {
      val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
      val poster = ByteArrayOutputStream()
      try {
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
        val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
          val writer = Writer(codec, muxer, w, h)
          var time = 0L
          drawFrames(source, bitmap) { index ->
            if (index == 0) bitmap.compress(Bitmap.CompressFormat.JPEG, 80, poster)
            writer.queue(bitmap, time)
            time += delays[index] * 1000L
          }
          writer.queue(null, time)
          muxer.stop()
        } finally { muxer.release() }
      } finally { codec.release() }
      require(file.length() in 1..LIMIT.toLong())
      return mapOf("kind" to "gif", "jpeg" to Base64.encodeToString(file.readBytes(), Base64.NO_WRAP),
        "width" to w, "height" to h, "poster" to Base64.encodeToString(poster.toByteArray(), Base64.NO_WRAP))
    } finally {
      file.delete()
      bitmap.recycle()
    }
  }

  // A frame may update just a small patch and then restore what was there.
  private fun drawFrames(source: AnimatedImage, output: Bitmap, consume: (Int) -> Unit) {
    val canvas = Canvas(output)
    val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    val restore = IntArray(output.width * output.height)
    fun x(n: Int) = (n * output.width.toFloat() / source.width).roundToInt()
    fun y(n: Int) = (n * output.height.toFloat() / source.height).roundToInt()
    output.eraseColor(Color.WHITE)
    var patch: Bitmap? = null
    try {
      for (i in 0 until source.frameCount) {
        val f = source.getFrameInfo(i)
        require(f.width in 1..source.width && f.height in 1..source.height)
        val dst = Rect(x(f.xOffset), y(f.yOffset), x(f.xOffset + f.width), y(f.yOffset + f.height))
        if (f.disposalMethod == DISPOSE_TO_PREVIOUS) {
          output.getPixels(restore, 0, output.width, 0, 0, output.width, output.height)
        }
        paint.color = Color.WHITE
        if (f.blendOperation == NO_BLEND) canvas.drawRect(dst, paint)
        if (patch == null || patch.width != f.width || patch.height != f.height) {
          patch?.recycle()
          patch = Bitmap.createBitmap(f.width, f.height, Bitmap.Config.ARGB_8888)
        }
        patch.eraseColor(Color.TRANSPARENT)
        val frame = source.getFrame(i)
        try { frame.renderFrame(f.width, f.height, patch) } finally { frame.dispose() }
        canvas.drawBitmap(patch, null, dst, paint)
        consume(i)
        when (f.disposalMethod) {
          DISPOSE_TO_PREVIOUS -> output.setPixels(restore, 0, output.width, 0, 0, output.width, output.height)
          DISPOSE_TO_BACKGROUND -> canvas.drawRect(dst, paint)
          else -> Unit
        }
      }
    } finally { patch?.recycle() }
  }

  private class Writer(val codec: MediaCodec, val muxer: MediaMuxer, val w: Int, val h: Int) {
    private val info = MediaCodec.BufferInfo()
    private val pixels = IntArray(w * h)
    private var track = -1
    private var bytes = 0

    fun queue(frame: Bitmap?, time: Long) {
      // Some codecs return TRY_AGAIN at startup before they have any output.
      var index = codec.dequeueInputBuffer(1000)
      val deadline = System.nanoTime() + 2_000_000_000L
      while (index < 0) {
        check(System.nanoTime() < deadline)
        drain(0)
        index = codec.dequeueInputBuffer(1000)
      }
      if (frame != null) {
        frame.getPixels(pixels, 0, w, 0, 0, w, h)
        fill(requireNotNull(codec.getInputImage(index)))
        codec.queueInputBuffer(index, 0, w * h * 3 / 2, time, 0)
      } else {
        codec.queueInputBuffer(index, 0, 0, time, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        while (!drain(2_000_000)) { /* flush all pending output */ }
        // Explicit duration for the last frame, which may be a long pause.
        info.set(0, 0, time, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        muxer.writeSampleData(track, ByteBuffer.allocate(0), info)
      }
    }

    private fun drain(timeout: Long): Boolean {
      val index = codec.dequeueOutputBuffer(info, timeout)
      if (index == MediaCodec.INFO_TRY_AGAIN_LATER && timeout == 0L) return false
      if (index == MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED) return false
      if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        track = muxer.addTrack(codec.outputFormat)
        muxer.start()
        return false
      }
      check(index >= 0)
      try {
        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
          bytes += info.size
          require(bytes <= LIMIT)
          muxer.writeSampleData(track, requireNotNull(codec.getOutputBuffer(index)), info)
        }
        return info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
      } finally { codec.releaseOutputBuffer(index, false) }
    }

    // BT.601 limited range. Flexible YUV may be planar or interleaved.
    private fun fill(image: Image) {
      val (y, u, v) = image.planes
      val luma = y.buffer
      val cb = u.buffer
      val cr = v.buffer
      for (row in 0 until h) {
        var yi = row * y.rowStride
        var ui = row / 2 * u.rowStride
        var vi = row / 2 * v.rowStride
        for (col in 0 until w) {
          val pixel = pixels[row * w + col]
          val r = Color.red(pixel)
          val g = Color.green(pixel)
          val b = Color.blue(pixel)
          luma.put(yi, (((66*r + 129*g + 25*b + 128) shr 8) + 16).toByte())
          yi += y.pixelStride
          if ((row or col) and 1 == 0) {
            cb.put(ui, (((-38*r - 74*g + 112*b + 128) shr 8) + 128).toByte())
            cr.put(vi, (((112*r - 94*g - 18*b + 128) shr 8) + 128).toByte())
            ui += u.pixelStride
            vi += v.pixelStride
          }
        }
      }
    }
  }
}
