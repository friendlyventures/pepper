package com.friendlyventures.pepper.actions

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt
import kotlin.math.sqrt

// Decode only the selected content URI and re-encode oriented pixels without
// source metadata. Preserve transparency in PNG, keep opaque photos JPEG.
internal object PhotoJPEG {
  private const val maxBytes = 384 * 1024

  private fun hasTransparency(image: Bitmap): Boolean {
    val pixels = IntArray(image.width)
    for (y in 0 until image.height) {
      image.getPixels(pixels, 0, image.width, 0, y, image.width, 1)
      if (pixels.any { it ushr 24 != 255 }) return true
    }
    return false
  }

  private fun orientation(exif: ExifInterface) = Matrix().apply {
    if (exif.isFlipped) postScale(-1f, 1f)
    postRotate(exif.rotationDegrees.toFloat())
  }

  private fun decode(file: File, longest: Int, target: Int): Bitmap {
    val options = BitmapFactory.Options().apply {
      inSampleSize = Integer.highestOneBit((longest / target).coerceAtLeast(1))
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    return checkNotNull(BitmapFactory.decodeFile(file.path, options))
  }

  fun preview(file: File, library: Boolean, allowClips: Boolean): Pair<DraftSource, Map<String, Any>>? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val exif = ExifInterface(file)
    val swap = exif.rotationDegrees % 180 != 0
    val width = if (swap) bounds.outHeight else bounds.outWidth
    val height = if (swap) bounds.outWidth else bounds.outHeight
    val extension = when (bounds.outMimeType) {
      "image/jpeg" -> "jpg"
      "image/png" -> "png"
      "image/webp" -> "webp"
      "image/heif", "image/heic" -> "heic"
      "image/avif" -> "avif"
      else -> null
    }
    val xmp = if (extension == "jpg") exif.getAttributeBytes(ExifInterface.TAG_XMP)
      ?.takeIf { it.size <= 65535 }?.toString(Charsets.UTF_8)?.takeIf { "MotionPhoto" in it || "MicroVideo" in it } else null
    val motion = if (allowClips && xmp != null) MotionPhoto.read(file, xmp) else null
    // Only a sanitized, explicitly requested motion export can include this clip.
    val filename = if (library && extension != null && xmp == null) "Photo.$extension" else null
    val bitmap = decode(file, maxOf(width, height), 640)
    try {
      val preview = checkNotNull(compress(bitmap, orientation(exif)))
      val hdr = Build.VERSION.SDK_INT >= 34 && bitmap.hasGainmap()
      val alpha = (preview["jpeg"] as String).startsWith("iVBORw0KGgo")
      return DraftSource(file, width, height, filename, hdr = hdr, alpha = alpha, motion = motion) to preview
    } finally { bitmap.recycle() }
  }

  fun export(source: DraftSource, plan: ExportPlan, output: File): Map<String, Any> {
    val matrix = orientation(ExifInterface(source.file))
    val width = plan.width
    val height = plan.height
    val bitmap = decode(source.file, maxOf(source.width, source.height), maxOf(width, height))
    try {
      val fields = mapOf("width" to width, "height" to height)
      // Motion uses a single SDR primary. A gain map would need another
      // directory entry and updated MPF offsets after inserting the APP1.
      if (plan.quality == "high" && !source.alpha && !plan.includeMotion) {
        GainMapPhoto.encode(bitmap, width, height, plan.jpegQuality, plan.maxBytes.toInt(), matrix)?.let {
          output.writeBytes(it)
          return fields
        }
      }
      val rect = android.graphics.RectF(0f, 0f, bitmap.width.toFloat(), bitmap.height.toFloat())
      matrix.mapRect(rect)
      matrix.postTranslate(-rect.left, -rect.top)
      val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      try {
        Canvas(image).apply {
          scale(width / rect.width(), height / rect.height())
          drawBitmap(bitmap, matrix, Paint(Paint.FILTER_BITMAP_FLAG))
        }
        val png = source.alpha || (bitmap.hasAlpha() && hasTransparency(image))
        val format = if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
        output.outputStream().buffered().use {
          check(image.compress(format, if (png) 100 else plan.jpegQuality, it))
        }
        // Never substitute a smaller rendition for a confirmed quality choice.
        require(output.length() in 1L..plan.maxBytes)
        return fields
      } finally { image.recycle() }
    } finally { bitmap.recycle() }
  }

  fun encode(context: Context, uri: Uri): Map<String, Any>? {
    if (uri.scheme != "content") return null
    return try {
      val resolver = context.contentResolver
      val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
      val longest = maxOf(options.outWidth, options.outHeight)
      if (options.outWidth <= 0 || options.outHeight <= 0) return null
      options.inSampleSize = Integer.highestOneBit((longest / 1600).coerceAtLeast(1))
      options.inJustDecodeBounds = false
      val orientation = resolver.openInputStream(uri)?.use {
        orientation(ExifInterface(it))
      } ?: return null
      val bitmap = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        ?: return null
      try { compress(bitmap, orientation) } finally { bitmap.recycle() }
    } catch (_: Exception) {
      // Temporary grants can expire while cloud-backed items download.
      null
    }
  }

  private fun compress(source: Bitmap, orientation: Matrix): Map<String, Any>? {
    val rect = android.graphics.RectF(0f, 0f, source.width.toFloat(), source.height.toFloat())
    orientation.mapRect(rect)
    orientation.postTranslate(-rect.left, -rect.top)
    val output = ByteArrayOutputStream()
    var edge = minOf(1600, maxOf(source.width, source.height))
    var png = false
    while (edge > 0) {
      val scale = minOf(1f, edge / maxOf(rect.width(), rect.height()))
      val width = (rect.width() * scale).roundToInt().coerceAtLeast(1)
      val height = (rect.height() * scale).roundToInt().coerceAtLeast(1)
      val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      try {
        Canvas(image).apply {
          scale(width / rect.width(), height / rect.height())
          drawBitmap(source, orientation, Paint(Paint.FILTER_BITMAP_FLAG))
        }
        png = png || (source.hasAlpha() && hasTransparency(image))
        val format = if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
        for (quality in if (png) intArrayOf(100) else intArrayOf(84, 65)) {
          output.reset()
          if (!image.compress(format, quality, output)) return null
          if (output.size() <= maxBytes) {
            return mapOf("width" to width, "height" to height,
              "jpeg" to Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP))
          }
        }
        edge = when {
          png -> (edge * sqrt(maxBytes.toDouble() / output.size()) * 0.95).toInt()
          edge > 1024 -> 1024
          edge > 640 -> 640
          else -> 0
        }
      } finally { image.recycle() }
    }
    return null
  }
}
