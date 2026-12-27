package com.friendlyventures.pepper.actions

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import androidx.core.content.FileProvider
import com.facebook.animated.gif.GifImage
import com.facebook.animated.webp.WebPImage
import com.facebook.imageformat.DefaultImageFormats
import com.facebook.imageformat.ImageFormat
import com.facebook.imageformat.ImageFormatChecker
import com.facebook.imagepipeline.common.ImageDecodeOptions
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import kotlinx.coroutines.CancellationException

// A keyboard's advertised MIME type can describe its whole sticker catalog.
// Identify the actual file before a static decoder can discard its animation.
internal object MediaAttachment {
  // Sweep abandoned draft sources and captures from
  // a previous process without racing a live camera or conversion.
  fun clearAbandonedCaptures(context: Context) {
    val started = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime())
    DraftExports.clearAbandoned(context, started)
    File(context.cacheDir, "Camera").listFiles()?.forEach {
      if (it.isFile && it.lastModified() < started) it.delete()
    }
  }

  // Re-use the existing non-exported Expo provider. No copy, gallery
  // permission or external read grant is needed for our own capture.
  suspend fun capture(context: Context, source: String, video: Boolean): Map<String, Any>? {
    val uri = Uri.parse(source)
    require(uri.scheme == "file")
    val file = File(requireNotNull(uri.path)).canonicalFile
    require(file.parentFile == File(context.cacheDir, "Camera").canonicalFile && file.isFile)
    try {
      val content = FileProvider.getUriForFile(context, "${context.packageName}.FileSystemFileProvider", file)
      return prepare(context, content, video, draft = true)
    } finally { file.delete() }
  }

  suspend fun prepare(context: Context, uri: Uri, allowClips: Boolean = true,
                      draft: Boolean = false, library: Boolean = false): Map<String, Any>? {
    if (uri.scheme != "content") return null
    return try {
      context.contentResolver.openInputStream(uri)?.buffered()?.use { stream ->
        val type = ImageFormatChecker.getImageFormat(stream)
        if (type == DefaultImageFormats.GIF || type == DefaultImageFormats.WEBP_ANIMATED) {
          // Read the original grant in one pass, including for pipe-backed IMEs.
          return animation(context, uri, allowClips, stream, type)
        }
        val loop = isCopiedLoop(context.packageName, uri)
        if (draft && !loop) {
          return DraftExports.select(context, stream, allowClips, library)
        }
        if (type == ImageFormat.UNKNOWN && allowClips) {
          return DraftExports.sharedMovie(context, stream, loop)
        }
      }
      PhotoJPEG.encode(context, uri)
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      // Never quietly send frame zero when an animation cannot be prepared.
      null
    }
  }

  private fun animation(context: Context, uri: Uri, allowClips: Boolean, stream: InputStream, type: ImageFormat): Map<String, Any>? {
    val data = ByteArrayOutputStream()
    val buffer = ByteArray(32 * 1024)
    while (true) {
      val n = stream.read(buffer)
      if (n < 0) break
      require(data.size() + n <= 12 * 1024 * 1024)
      data.write(buffer, 0, n)
    }
    val bytes = data.toByteArray()
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    require(bounds.outWidth in 1..1920 && bounds.outHeight in 1..1920)
    val image = if (type == DefaultImageFormats.GIF) GifImage.createFromByteArray(bytes)
      else WebPImage.createFromByteArray(bytes, ImageDecodeOptions.defaults())
    try {
      return when {
        image.frameCount == 1 -> PhotoJPEG.encode(context, uri)
        allowClips -> AnimatedAttachment.encode(context, image)
        else -> null
      }
    } finally { image.dispose() }
  }
}
