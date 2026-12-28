package com.friendlyventures.pepper.actions

import android.content.Context
import java.io.File
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal object MotionPhoto {
  data class Clip(val offset: Long, val width: Int, val height: Int, val audio: MovieTracks.Audio)

  fun read(file: File, xmp: String): Clip? = try {
    MovieAttachment.motionClip(file, MotionContainer.offset(file, xmp))
  } catch (_: Exception) {
    // Editors can retain the camera XMP after removing the movie. Such
    // photos stay usable as stills, without an unusable motion toggle.
    null
  }

  private suspend inline fun <T> temporary(directory: File, extension: String, block: (File) -> T): T {
    currentCoroutineContext().ensureActive()
    val file = File.createTempFile("motion-", extension, directory)
    return try { block(file) } finally { file.delete() }
  }

  suspend fun export(context: Context, source: DraftSource, plan: ExportPlan, output: File): Map<String, Any> {
    val clip = checkNotNull(source.motion)
    val directory = checkNotNull(output.parentFile)
    return temporary(directory, ".jpg") { still ->
      val fields = PhotoJPEG.export(source, plan, still)
      temporary(directory, ".mp4") { encoded ->
        // Media3 must see just this private file, never the provider URI or
        // any independently selected video. Always transcode before wrapping.
        temporary(directory, ".mp4") { input ->
          val size = source.file.length() - clip.offset
          check(input.usableSpace > size + 48L * 1024 * 1024)
          source.file.inputStream().use { original ->
            original.channel.position(clip.offset)
            input.outputStream().use { check(original.copyTo(it) == size) }
          }
          MovieAttachment.exportMotion(context, input, clip, plan, encoded)
        }
        currentCoroutineContext().ensureActive()
        MotionContainer.write(still, encoded, output, plan.maxBytes.toInt())
        fields + mapOf("motionSize" to encoded.length(), "size" to output.length())
      }
    }
  }
}
