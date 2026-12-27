package com.friendlyventures.pepper.push

import android.content.Context
import android.graphics.*
import android.icu.text.BreakIterator
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.util.Locale

internal object NotificationAvatar {
  // Same theme-independent Cayenne artwork as iOS CommunicationAvatar.
  private val colors = intArrayOf(0xffcbdff7.toInt(), 0xffffd3af.toInt(), 0xffe6d8f7.toInt(), 0xffbdebdd.toInt())
  private val senderId = Regex("[a-f0-9]{64}")
  private fun cache(context: Context) = File(context.cacheDir, "notification-avatars")

  fun clear(context: Context) { cache(context).deleteRecursively() }

  // App-private, evictable cache. An alert can always fall back to initials.
  fun replace(context: Context, scope: String, photos: JSONObject) {
    val directory = File(cache(context), scope)
    val keep = mutableSetOf<String>()
    for (id in photos.keys()) {
      if (!senderId.matches(id)) continue
      val value = photos.opt(id) as? String ?: continue
      if (value.length !in 1..24576) continue
      runCatching {
        val bytes = Base64.decode(value, Base64.DEFAULT)
        directory.mkdirs()
        val file = File(directory, id)
        if (!file.exists() || !file.readBytes().contentEquals(bytes)) file.writeBytes(bytes)
        keep.add(id)
      }
    }
    directory.listFiles()?.filter { it.name !in keep }?.forEach { it.delete() }
  }

  private fun photo(context: Context, scope: String?, id: String?): Bitmap? {
    if (scope == null || id == null || !senderId.matches(id)) return null
    val file = File(File(cache(context), scope), id)
    if (!file.exists()) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth !in 1..512 || bounds.outHeight !in 1..512) return null
    return BitmapFactory.decodeFile(file.path)
  }

  private fun initials(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (words.isEmpty()) return "?"
    val iterator = BreakIterator.getCharacterInstance(Locale.ROOT)
    return listOf(0, words.lastIndex).distinct().joinToString("") { i ->
      iterator.setText(words[i])
      words[i].substring(0, iterator.next())
    }.uppercase(Locale.ROOT)
  }

  fun icon(context: Context, scope: String?, id: String?, name: String): Bitmap {
    val image = photo(context, scope, id)
    val result = Bitmap.createBitmap(160, 160, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(result)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    canvas.clipPath(Path().apply { addCircle(80f, 80f, 80f, Path.Direction.CW) })
    if (image != null) {
      canvas.drawBitmap(image, null, Rect(0, 0, 160, 160), paint)
    } else {
      val swatch = (id?.take(2)?.toUByteOrNull(16)?.toInt() ?: 0) % colors.size
      paint.color = colors[swatch]
      canvas.drawPaint(paint)
      paint.color = 0xff291f23.toInt()
      paint.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
      paint.textAlign = Paint.Align.CENTER
      val text = initials(name)
      paint.textSize = 72f
      paint.textSize *= minOf(1f, 132f / paint.measureText(text))
      canvas.drawText(text, 80f, 80f - (paint.descent() + paint.ascent()) / 2, paint)
    }
    return result
  }
}
