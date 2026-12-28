package com.friendlyventures.pepper.actions

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.MimeTypes
import androidx.media3.effect.Presentation
import androidx.media3.transformer.EncoderUtil
import com.friendlyventures.pepper.actions.MovieTracks.Box
import com.friendlyventures.pepper.actions.MovieTracks.boxes
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

// Optional companion to a completed SDR export. The caller owns the primary
// and truncates any interrupted write before it can enter the outbox.
internal object HdrVideo {
  private val id = UUID.fromString("7b49453e-797b-4704-8918-4562ac3e31f0")
  private const val HEADER = 24
  private const val MAX_DURATION_US = 600_000_000L
  private const val TOLERANCE_US = 100_000L

  suspend fun append(context: Context, source: DraftSource, plan: ExportPlan, output: File): Int? {
    if (Build.VERSION.SDK_INT < 33 || !plan.includeHDR) return null
    val duration = source.durationMs ?: return null
    if (duration !in 1..MAX_DURATION_US / 1000) return null
    // An HDR pair still has the original, smaller wire limit. Never spend
    // a second encode on a base movie which already fills that budget.
    val limit = minOf(plan.maxBytes, 64L * 1024 * 1024)
    val remaining = limit - output.length() - HEADER
    if (remaining <= 0) return null
    val silent = source.audio != MovieTracks.Audio.AUDIBLE
    val bitrate = minOf(plan.videoBitrate, 4_000_000)
    val estimate = duration * (bitrate + if (silent) 0 else plan.audioBitrate) / 8000
    if (estimate > remaining || output.usableSpace < 2 * remaining + 32L * 1024 * 1024) return null

    // KEEP_HDR may silently tone map when an encoder doesn't support editing.
    // Skip the extra pass on such devices and on PQ/Dolby-only sources.
    val color = ColorInfo.Builder().setColorSpace(C.COLOR_SPACE_BT2020)
      .setColorTransfer(C.COLOR_TRANSFER_HLG).setColorRange(C.COLOR_RANGE_LIMITED).build()
    if (EncoderUtil.getSupportedEncodersForHdrEditing(MimeTypes.VIDEO_H265, color).isEmpty()) return null
    if (!tracks(source.file).single { it.isVideo() }.isHlg()) return null
    val primary = inspect(output, plan, silent, hdr = false)
    val candidate = File.createTempFile("hdr-", ".mp4", output.parentFile)
    try {
      val effect = Presentation.createForWidthAndHeight(plan.width, plan.height, Presentation.LAYOUT_SCALE_TO_FIT)
      if (!MovieAttachment.transform(context, Uri.fromFile(source.file), candidate, effect, bitrate,
          plan.audioBitrate, remaining, (duration * 4).coerceIn(90_000L, 900_000L), silent,
          keepHdr = true)) return null
      if (candidate.length() !in 1..remaining) return null
      MovieTracks.clearContainerMetadata(candidate)
      val companion = inspect(candidate, plan, silent, hdr = true)
      if (abs(primary - companion) > TOLERANCE_US) return null
      return writeCompanion(output, candidate, limit.toInt())
    } finally {
      candidate.delete()
    }
  }

  private fun tracks(file: File): List<MediaFormat> {
    val extractor = MediaExtractor()
    return try {
      extractor.setDataSource(file.path)
      (0 until extractor.trackCount).map { extractor.getTrackFormat(it) }
    } finally { extractor.release() }
  }

  private fun MediaFormat.isVideo() = getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true

  private fun MediaFormat.isHlg() =
    getInteger(MediaFormat.KEY_COLOR_TRANSFER, -1) == MediaFormat.COLOR_TRANSFER_HLG &&
      getInteger(MediaFormat.KEY_COLOR_STANDARD, -1) == MediaFormat.COLOR_STANDARD_BT2020

  private fun inspect(file: File, plan: ExportPlan, silent: Boolean, hdr: Boolean): Long {
    val tracks = tracks(file)
    require(tracks.size == if (silent) 1 else 2)
    val video = tracks.single { it.isVideo() }
    val duration = video.getLong(MediaFormat.KEY_DURATION)
    require(duration in 1..MAX_DURATION_US)
    if (!silent) {
      val audio = tracks.single { it !== video }
      val audioDuration = audio.getLong(MediaFormat.KEY_DURATION)
      require(audio.getString(MediaFormat.KEY_MIME) == MimeTypes.AUDIO_AAC &&
        audioDuration in 1..MAX_DURATION_US && abs(audioDuration - duration) <= TOLERANCE_US)
    }
    require(MovieTracks.audio(file, !silent) == if (silent) MovieTracks.Audio.ABSENT else MovieTracks.Audio.AUDIBLE)
    if (hdr) require(video.getString(MediaFormat.KEY_MIME) == MimeTypes.VIDEO_H265 && video.isHlg())
    else require(video.getString(MediaFormat.KEY_MIME) == MimeTypes.VIDEO_H264)
    val rotation = video.getInteger(MediaFormat.KEY_ROTATION, 0)
    require(rotation in listOf(0, 90, 180, 270))
    val swapped = rotation == 90 || rotation == 270
    require(video.getInteger(MediaFormat.KEY_WIDTH) == if (swapped) plan.height else plan.width)
    require(video.getInteger(MediaFormat.KEY_HEIGHT) == if (swapped) plan.width else plan.height)
    return duration
  }

  // Android's MediaFormat may infer or omit color fields. Check the actual
  // MP4 sample entry, including Main 10, both component depths and nclx.
  private fun verifySampleEntry(file: File, hdr: Boolean) = RandomAccessFile(file, "r").use { reader ->
    val root = reader.boxes(Box("file", 0, reader.length()))
    require(root.none { it.type == "uuid" })
    // Extending a size-zero box would absorb the companion into the primary.
    reader.seek(root.last().typePosition - 4)
    require(reader.readInt() != 0)
    val tracks = reader.boxes(root.single { it.type == "moov" }).filter { it.type == "trak" }
    require(tracks.size in 1..2)
    val entry = tracks.map { track ->
      val table = listOf("mdia", "minf", "stbl", "stsd").fold(track) { parent, type ->
        reader.boxes(parent).single { it.type == type }
      }
      reader.boxes(table.copy(start = table.start + 8)).single()
    }.single { it.type == if (hdr) "hvc1" else "avc1" }
    val children = reader.boxes(entry.copy(start = entry.start + 78))
    if (!hdr && children.none { it.type == "colr" }) return@use
    val color = children.single { it.type == "colr" }
    require(color.end - color.start == 11L)
    reader.seek(color.start)
    val space = if (hdr) 9 else 1
    val transfer = if (hdr) 18 else 1
    require(reader.readInt() == 0x6e636c78 && reader.readUnsignedShort() == space &&
      reader.readUnsignedShort() == transfer && reader.readUnsignedShort() == space)
    if (!hdr) return@use
    val config = children.single { it.type == "hvcC" }
    require(config.end - config.start >= 23)
    reader.seek(config.start)
    require(reader.readUnsignedByte() == 1 && (reader.readUnsignedByte() and 31) == 2)
    reader.seek(config.start + 16)
    require((reader.readUnsignedByte() and 3) == 1)
    repeat(2) { require((reader.readUnsignedByte() and 7) == 2) }
  }

  internal suspend fun writeCompanion(primary: File, companion: File, limit: Int): Int {
    val size = companion.length()
    require(size > 0 && primary.length() + HEADER + size <= minOf(limit, 64 * 1024 * 1024))
    verifySampleEntry(primary, hdr = false)
    verifySampleEntry(companion, hdr = true)
    currentCoroutineContext().ensureActive()
    DataOutputStream(FileOutputStream(primary, true)).use { out ->
      out.writeInt(HEADER + size.toInt())
      out.writeBytes("uuid")
      out.writeLong(id.mostSignificantBits)
      out.writeLong(id.leastSignificantBits)
      companion.inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          currentCoroutineContext().ensureActive()
          val count = input.read(buffer)
          if (count < 0) break
          out.write(buffer, 0, count)
        }
      }
    }
    return size.toInt()
  }
}
