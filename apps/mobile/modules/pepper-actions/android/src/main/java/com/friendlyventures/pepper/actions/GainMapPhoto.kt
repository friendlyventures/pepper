package com.friendlyventures.pepper.actions

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Gainmap
import android.graphics.Matrix
import android.graphics.RectF
import android.os.Build
import java.io.ByteArrayOutputStream

/** Recompress the oriented base and its gain map, never the picker's file. */
internal object GainMapPhoto {
  fun encode(source: Bitmap, width: Int, height: Int, quality: Int, maxBytes: Int, matrix: Matrix): ByteArray? {
    if (Build.VERSION.SDK_INT < 34 || source.hasAlpha() ||
        width !in 1..2560 || height !in 1..2560 ||
        quality !in 0..100 || maxBytes <= 0) return null
    return try {
      if (!hasSdrBase(source)) return null
      val bounds = RectF(0f, 0f, source.width.toFloat(), source.height.toFloat())
      if (!matrix.mapRect(bounds) || width > bounds.width() || height > bounds.height()) return null
      val transform = Matrix(matrix).apply {
        postScale(width / bounds.width(), height / bounds.height())
      }
      // Canvas.drawBitmap alone would discard the gain map. The platform
      // transforms it with the base, or drops it when the result is too small.
      val scaled = Bitmap.createBitmap(source, 0, 0, source.width, source.height, transform, true)
      val output = ByteArrayOutputStream()
      try {
        if (!hasSdrBase(scaled) || !scaled.compress(Bitmap.CompressFormat.JPEG, quality, output) ||
            output.size() > maxBytes) return null
      } finally {
        if (scaled !== source) scaled.recycle()
      }
      val bytes = output.toByteArray()
      // Some codecs return a perfectly valid SDR JPEG with no gain map.
      // Require a fresh decode before reporting success to the composer.
      val check = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
      try {
        bytes.takeIf { check.width == width && check.height == height && hasSdrBase(check) }
      } finally {
        check.recycle()
      }
    } catch (_: RuntimeException) {
      null
    }
  }

  @android.annotation.TargetApi(34)
  private fun hasSdrBase(image: Bitmap): Boolean {
    val map = image.gainmap ?: return false
    if (Build.VERSION.SDK_INT >= 36 && map.gainmapDirection != Gainmap.GAINMAP_DIRECTION_SDR_TO_HDR) return false
    return map.displayRatioForFullHdr.isFinite() && map.displayRatioForFullHdr > 1f &&
      map.ratioMax.any { it.isFinite() && it > 1f }
  }
}
