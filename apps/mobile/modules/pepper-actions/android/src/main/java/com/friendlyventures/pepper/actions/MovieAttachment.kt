package com.friendlyventures.pepper.actions

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.effect.Presentation
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.common.MimeTypes
import androidx.media3.effect.ScaleAndRotateTransformation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.InAppMp4Muxer
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

// Rebuild the MP4 with only the video and optional audio track. Do not
// forward location, camera metadata, subtitles or other auxiliary tracks.
internal object MovieAttachment {
  private const val LIMIT = 4 * 1024 * 1024

  suspend fun prepare(context: Context, file: File, loop: Boolean): Map<String, Any>? {
    // A copied loop must stay silent even if its source MP4 has an audio track.
    val silent = inspect(file).second != MovieTracks.Audio.AUDIBLE || loop
    remux(context, silent = silent) { it.setDataSource(file.path) }?.let { return it }

    // Only transcode short, locally readable movies that cannot be sent as-is.
    val reader = MediaMetadataRetriever()
    val seconds: Int
    val scale: Float
    try {
      reader.setDataSource(file.path)
      fun field(key: Int) = reader.extractMetadata(key)?.toIntOrNull() ?: 0
      val ms = field(MediaMetadataRetriever.METADATA_KEY_DURATION)
      if (ms !in 1..60_000) return null
      seconds = (ms + 999) / 1000
      val edge = maxOf(field(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH),
        field(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT))
      if (edge !in 1..4096) return null
      scale = minOf(1f, (if (seconds > 25) 640f else 960f) / edge)
    } finally { reader.release() }

    val output = File.createTempFile("compressed-", ".mp4", context.cacheDir)
    try {
      val effect = ScaleAndRotateTransformation.Builder().setScale(scale, scale).build()
      val success = transform(context, Uri.fromFile(file), output, effect,
        minOf(3_000_000, 28_000_000 / seconds - 160_000), 128_000, LIMIT.toLong(), 90_000, silent)
      if (!success) return null
      return remux(context, silent = silent) { it.setDataSource(output.path) }
    } finally { output.delete() }
  }

  internal suspend fun transform(
    context: Context, uri: Uri, output: File, effect: Effect,
    bitrate: Int, audioBitrate: Int, limit: Long, timeout: Long, silent: Boolean, keepHdr: Boolean = false,
    codecToneMap: Boolean = false
  ): Boolean = withContext(Dispatchers.Main) {
    val done = CompletableDeferred<Boolean>()
    var retryWithCodec = false
    val settings = VideoEncoderSettings.Builder().setBitrate(bitrate).build()
    val encoder = DefaultEncoderFactory.Builder(context)
      .setRequestedVideoEncoderSettings(settings)
      .setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(audioBitrate).build())
      .setEnableFallback(false).build()
    val transformer = Transformer.Builder(context)
      .apply { if (keepHdr) setMuxerFactory(InAppMp4Muxer.Factory { entries -> entries.clear() }) }
      .setEncoderFactory(encoder)
      .setUsePlatformDiagnostics(false)
      .setVideoMimeType(if (keepHdr) MimeTypes.VIDEO_H265 else MimeTypes.VIDEO_H264)
      .setAudioMimeType(MimeTypes.AUDIO_AAC)
      .addListener(object : Transformer.Listener {
        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
          done.complete(true)
        }
        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
          retryWithCodec = !keepHdr && !codecToneMap && Build.VERSION.SDK_INT >= 31 &&
            exportException.errorCode == ExportException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED
          done.complete(false)
        }
      }).build()
    val item = EditedMediaItem.Builder(MediaItem.fromUri(uri))
      .setRemoveAudio(silent)
      .setEffects(Effects(emptyList(), listOf(effect))).build()
    val success = try {
      val sequence = if (silent) EditedMediaItemSequence.withVideoFrom(listOf(item))
        else EditedMediaItemSequence.withAudioAndVideoFrom(listOf(item))
      val mode = when {
        keepHdr -> Composition.HDR_MODE_KEEP_HDR
        codecToneMap -> Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_MEDIACODEC
        else -> Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL
      }
      val composition = Composition.Builder(sequence).setHdrMode(mode).build()
      transformer.start(composition, output.path)
      withTimeoutOrNull(timeout) {
        while (!done.isCompleted) {
          if (output.length() > limit) return@withTimeoutOrNull false
          delay(200)
        }
        done.await() && output.length() in 1L..limit
      } == true
    } finally { if (!done.isCompleted) transformer.cancel() }
    // Some GPUs lack GL_EXT_YUV_target. Ask the decoder for actual SDR
    // frames once. Never relabel HDR samples or send the source on failure.
    if (!success && retryWithCodec) {
      withContext(Dispatchers.IO) { check(!output.exists() || output.delete()) }
      transform(context, uri, output, effect, bitrate, audioBitrate, limit, timeout, silent, codecToneMap = true)
    } else success
  }

  private fun isHdr(format: MediaFormat): Boolean {
    if (!format.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) return false
    val transfer = format.getInteger(MediaFormat.KEY_COLOR_TRANSFER)
    return transfer == MediaFormat.COLOR_TRANSFER_HLG || transfer == MediaFormat.COLOR_TRANSFER_ST2084
  }

  private fun poster(reader: MediaMetadataRetriever): String {
    val frame = checkNotNull(if (Build.VERSION.SDK_INT >= 27) {
      reader.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 320, 320)
    } else {
      reader.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
    })
    val bytes = ByteArrayOutputStream()
    try {
      val scale = minOf(1f, 320f / maxOf(frame.width, frame.height))
      val small = Bitmap.createScaledBitmap(frame, maxOf(1, (frame.width * scale).toInt()),
        maxOf(1, (frame.height * scale).toInt()), true)
      try { check(small.compress(Bitmap.CompressFormat.JPEG, 80, bytes)) }
      finally { if (small !== frame) small.recycle() }
    } finally { frame.recycle() }
    return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
  }

  private fun inspect(file: File, offset: Long = 0, motion: Boolean = false): Pair<MediaFormat, MovieTracks.Audio> {
    val input = MediaExtractor()
    return try {
      file.inputStream().use { input.setDataSource(it.fd, offset, file.length() - offset) }
      val tracks = (0 until input.trackCount).map { input.getTrackFormat(it) }
      val audio = tracks.filter { it.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
      require(audio.size <= 1)
      val video = tracks.single { it.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true }
      if (motion) {
        for (track in audio + video) require(track.getLong(MediaFormat.KEY_DURATION) in 1..4_000_000L)
      }
      video to MovieTracks.audio(file, audio.isNotEmpty(), offset)
    } finally { input.release() }
  }

  fun motionClip(file: File, offset: Long): MotionPhoto.Clip {
    val (video, audio) = inspect(file, offset, motion = true)
    val width = video.getInteger(MediaFormat.KEY_WIDTH)
    val height = video.getInteger(MediaFormat.KEY_HEIGHT)
    require(width in 2..8192 && height in 2..8192)
    val rotation = if (video.containsKey(MediaFormat.KEY_ROTATION)) video.getInteger(MediaFormat.KEY_ROTATION) else 0
    require(rotation in listOf(0, 90, 180, 270))
    val swapped = rotation == 90 || rotation == 270
    return MotionPhoto.Clip(offset, if (swapped) height else width, if (swapped) width else height, audio)
  }

  fun preview(file: File, library: Boolean): Pair<DraftSource, Map<String, Any>> {
    val (format, audio) = inspect(file)
    val reader = MediaMetadataRetriever()
    try {
      reader.setDataSource(file.path)
      fun field(key: Int) = reader.extractMetadata(key)?.toIntOrNull() ?: 0
      val swapped = field(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0
      val width = field(if (swapped) MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT else MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
      val height = field(if (swapped) MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH else MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
      val duration = field(MediaMetadataRetriever.METADATA_KEY_DURATION).toLong()
      require(width in 2..8192 && height in 2..8192 && duration > 0)
      val bitrate = if (format.containsKey(MediaFormat.KEY_BIT_RATE))
        format.getInteger(MediaFormat.KEY_BIT_RATE).takeIf { it > 0 } else null
      // An unmodified original could expose muted samples on another player.
      val filename = if (!library || audio == MovieTracks.Audio.HIDDEN) null else when (reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)) {
        "video/mp4" -> "Video.mp4"
        "video/quicktime" -> "Video.mov"
        "video/webm" -> "Video.webm"
        "video/x-matroska" -> "Video.mkv"
        "video/3gpp" -> "Video.3gp"
        else -> null
      }
      return DraftSource(file, width, height, filename, duration, bitrate, isHdr(format), audio = audio) to
        mapOf("kind" to "video", "jpeg" to "", "poster" to poster(reader), "width" to width, "height" to height)
    } finally { reader.release() }
  }

  suspend fun export(context: Context, source: DraftSource, plan: ExportPlan, output: File): Map<String, Any> {
    val timeout = (checkNotNull(source.durationMs) * 4).coerceIn(90_000L, 900_000L)
    val base = transcode(context, source.file, source.audio, plan.width, plan.height, plan, plan.maxBytes, timeout, output)
    if (!plan.includeHDR) return base
    val baseSize = output.length()
    // The optional rendition must never leave a partial box on the ordinary
    // AVC movie. A failed append can fall back only to the complete base.
    val payload = try {
      HdrVideo.append(context, source, plan, output)
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
      throw cancelled
    } catch (_: Exception) { null }
    currentCoroutineContext().ensureActive()
    val total = output.length()
    if (payload != null && payload > 0 && total == baseSize + 24L + payload && total <= plan.maxBytes) {
      return base + mapOf("hdrSize" to payload, "size" to total)
    }
    check(total >= baseSize)
    if (total > baseSize) RandomAccessFile(output, "rw").use { it.setLength(baseSize) }
    return base
  }

  suspend fun exportMotion(context: Context, file: File, clip: MotionPhoto.Clip, plan: ExportPlan, output: File) {
    val (long, short) = when (plan.quality) {
      "dataSaver" -> 854 to 480
      "standard" -> 1280 to 720
      else -> 1920 to 1080
    }
    val scale = minOf(1.0, long.toDouble() / maxOf(clip.width, clip.height),
      short.toDouble() / minOf(clip.width, clip.height))
    fun fit(edge: Int) = maxOf(2, (edge * scale).toInt() / 2 * 2)
    transcode(context, file, clip.audio, fit(clip.width), fit(clip.height), plan,
      MotionContainer.MAX_CLIP.toLong(), 90_000L, output)
    // Validate the actual encoded tracks, including duration after AAC padding.
    val encoded = motionClip(output, 0)
    check((clip.audio == MovieTracks.Audio.AUDIBLE) == (encoded.audio == MovieTracks.Audio.AUDIBLE))
    check(encoded.width <= clip.width && encoded.height <= clip.height)
  }

  private suspend fun transcode(context: Context, file: File, audio: MovieTracks.Audio, width: Int, height: Int,
                                plan: ExportPlan, maxBytes: Long, timeout: Long, output: File): Map<String, Any> {
    // Even AVC originals are re-encoded. This applies the requested bitrate,
    // tone maps HDR frames and avoids forwarding camera-specific bitstream data.
    val effect = Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT)
    val temp = File.createTempFile("compressed-", ".mp4", output.parentFile)
    try {
      // The temporary encode and the sanitized remux coexist. Budget for
      // both without requiring 8 GiB free just to send a short clip.
      val limit = minOf(maxBytes, (temp.usableSpace - 32L * 1024 * 1024) / 2)
      check(limit > 0)
      val silent = audio != MovieTracks.Audio.AUDIBLE
      check(transform(context, Uri.fromFile(file), temp, effect, plan.videoBitrate,
        plan.audioBitrate, limit, timeout, silent))
      return checkNotNull(remux(context, output, limit, silent) { it.setDataSource(temp.path) })
    } finally { temp.delete() }
  }

  private suspend fun remux(context: Context, destination: File? = null, limit: Long = LIMIT.toLong(), silent: Boolean = false,
                             open: (MediaExtractor) -> Unit): Map<String, Any>? {
    return try {
      val file = destination ?: File.createTempFile("selected-", ".mp4", context.cacheDir)
      val input = MediaExtractor()
      try {
        open(input)
        val tracks = (0 until input.trackCount).map { input.getTrackFormat(it) }
        if (tracks.count { it.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true } != 1 ||
            (!silent && tracks.count { it.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true } > 1)) return null
        val video = tracks.indexOfFirst { it.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_VIDEO_AVC }
        val audio = if (silent) -1 else tracks.indexOfFirst { it.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
        if (video < 0 || (audio >= 0 && tracks[audio].getString(MediaFormat.KEY_MIME) != MediaFormat.MIMETYPE_AUDIO_AAC)) return null
        val format = tracks[video]
        if (isHdr(format)) return null
        val width = format.getInteger(MediaFormat.KEY_WIDTH)
        val height = format.getInteger(MediaFormat.KEY_HEIGHT)
        if (width !in 1..1920 || height !in 1..1920) return null
        val rotation = if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
        val swap = rotation == 90 || rotation == 270
        val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
          muxer.setOrientationHint(rotation)
          val mapped = listOf(video, audio).filter { it >= 0 }.associateWith {
            input.selectTrack(it)
            muxer.addTrack(tracks[it])
          }
          muxer.start()
          val buffer = ByteBuffer.allocateDirect(LIMIT)
          val info = MediaCodec.BufferInfo()
          var size = 0L
          while (input.sampleTrackIndex >= 0) {
            currentCoroutineContext().ensureActive()
            val length = input.readSampleData(buffer, 0)
            if (length <= 0 || length > limit - size) return null
            size += length
            val sync = input.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0
            info.set(0, length, input.sampleTime, if (sync) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
            muxer.writeSampleData(mapped.getValue(input.sampleTrackIndex), buffer, info)
            buffer.clear()
            if (!input.advance()) break
          }
          muxer.stop()
        } finally { muxer.release() }
        if (file.length() !in 1L..limit) return null
        MovieTracks.clearContainerMetadata(file)
        val fields = mapOf("kind" to "video",
          "width" to if (swap) height else width, "height" to if (swap) width else height)
        if (destination != null) return fields
        val retriever = MediaMetadataRetriever()
        try {
          retriever.setDataSource(file.path)
          fields + mapOf("jpeg" to Base64.encodeToString(file.readBytes(), Base64.NO_WRAP),
            "poster" to poster(retriever))
        } finally { retriever.release() }
      } finally {
        input.release()
        if (destination == null) file.delete()
      }
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
      throw cancelled
    } catch (_: Exception) { null }
  }
}
