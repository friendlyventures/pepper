package com.friendlyventures.pepper.push

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Base64
import java.io.FileNotFoundException
import kotlin.math.roundToInt

// MessagingStyle grants notification listeners access to the specific URI.
// Only opaque routing IDs go in the tray. The tiny JPEG is piped from the
// sealed inbox rather than written to a shared file or the media library.
class NotificationPhotoProvider : ContentProvider() {
  internal companion object {
    fun uri(context: Context, scope: String, id: String): Uri =
      Uri.parse("content://${context.packageName}.notification-photo/$scope/$id")

    fun valid(encoded: String): Boolean = runCatching {
      if (encoded.length !in 4..1024 || encoded.length % 4 != 0) return false
      val bytes = Base64.decode(encoded, Base64.NO_WRAP)
      if (bytes.size < 4 || Base64.encodeToString(bytes, Base64.NO_WRAP) != encoded ||
          bytes[bytes.size - 2] != 0xff.toByte() || bytes.last() != 0xd9.toByte()) return false
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outMimeType != "image/jpeg" || bounds.outWidth !in 1..96 || bounds.outHeight !in 1..96) return false
      val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return false
      bitmap.recycle()
      true
    }.getOrDefault(false)
  }

  override fun onCreate() = true
  override fun getType(uri: Uri) = "image/jpeg"
  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val app = context ?: throw FileNotFoundException()
    val parts = uri.pathSegments
    if (mode != "r" || parts.size != 2 || uri != uri(app, parts[0], parts[1])) throw FileNotFoundException()
    val bytes = MessagePreview.thumbnail(app, parts[0], parts[1]) ?: throw FileNotFoundException()
    // Expanded Android cards draw at intrinsic pixel size. A 16–48 px
    // transport thumbnail would otherwise shrink to a dot on dense screens.
    val edge = (64 * app.resources.displayMetrics.density).roundToInt().coerceIn(64, 192)
    return openPipeHelper<Unit>(uri, getType(uri), null, null) { output, _, _, _, _ ->
      runCatching {
        ParcelFileDescriptor.AutoCloseOutputStream(output).use { stream ->
          val source = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@use
          val scale = edge.toFloat() / maxOf(source.width, source.height)
          fun scaled(size: Int) = (size * scale).roundToInt().coerceAtLeast(1)
          val image = Bitmap.createScaledBitmap(source, scaled(source.width), scaled(source.height), true)
          image.compress(Bitmap.CompressFormat.JPEG, 90, stream)
          image.recycle()
          if (image !== source) source.recycle()
        }
      }
    }
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
                     selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
