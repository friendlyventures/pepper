package com.friendlyventures.pepper.actions

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.util.Base64
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.security.MessageDigest

class ShareTarget : Record {
  @Field val id: String = ""
  @Field val name: String = ""
  @Field val photo: String? = null
  @Field val group: Boolean = false
  @Field val recent: Boolean = false
  @Field val saved: Boolean = false
}

internal object ShareShortcuts {
  const val OPEN = "com.friendlyventures.pepper.OPEN_CONVERSATION"
  private const val CATEGORY = "com.friendlyventures.pepper.CONVERSATION"
  private const val ACCOUNT = "account"
  private const val PREFIX = "chat-"
  private fun prefs(context: Context) = context.getSharedPreferences("share-targets", Context.MODE_PRIVATE)

  // Keep node/account and peer identifiers private. Only the opaque, stable
  // shortcut ID crosses the Sharesheet boundary, including for launcher taps.
  private fun key(account: String, peer: String): String {
    val bytes = MessageDigest.getInstance("SHA-256").digest("$account\u0000$peer".toByteArray())
    return PREFIX + Base64.encodeToString(bytes, Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING)
  }

  fun account(context: Context) = prefs(context).getString(ACCOUNT, null)
  fun resolve(context: Context, account: String, id: String): String? =
    if (id.startsWith(PREFIX)) prefs(context).getString(id, null)?.takeIf { key(account, it) == id } else null

  @Synchronized fun sync(context: Context, account: String?, targets: List<ShareTarget>) {
    val saved = prefs(context)
    val chats = targets.asSequence().filter { (it.saved || it.recent) && it.id.isNotBlank() && it.name.isNotBlank() }
      .distinctBy { it.id }.take(minOf(8, ShortcutManagerCompat.getMaxShortcutCountPerActivity(context)))
      .associateBy { key(requireNotNull(account), it.id) }
    val stale = saved.all.keys.filter { it.startsWith(PREFIX) && !chats.containsKey(it) }
    // Expire our local lookup first so a cached choice can never address a
    // different account, even if the system is rate limiting publications.
    val edit = saved.edit().clear().putString(ACCOUNT, account)
    chats.forEach { (id, t) -> edit.putString(id, t.id) }
    edit.apply()
    if (stale.isNotEmpty()) {
      ShortcutManagerCompat.disableShortcuts(context, stale, "Chat unavailable")
      ShortcutManagerCompat.removeLongLivedShortcuts(context, stale)
    }
    if (chats.isEmpty()) return
    val shortcuts = chats.entries.mapIndexed { index, (id, target) ->
      // Sharing shortcuts also appear on launcher long-press. Excluding the
      // launcher prevents Android from publishing them to the Sharesheet.
      val launch = Intent(OPEN).setClassName(context, "${context.packageName}.MainActivity")
        .putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, id)
      val builder = ShortcutInfoCompat.Builder(context, id)
        .setShortLabel(target.name).setLongLabel(target.name)
        .setIntent(launch).setRank(index).setIsConversation()
        .setIcon(if (target.saved) IconCompat.createWithResource(context, R.drawable.pepper_saved) else icon(target))
        .setCategories(setOf(CATEGORY))
      if (!target.group && !target.saved) builder.setPerson(Person.Builder().setKey(id).setName(target.name).build())
      builder.build()
    }
    check(ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts))
  }

  fun used(context: Context, account: String, peer: String) {
    val id = key(account, peer)
    if (resolve(context, account, id) != null) ShortcutManagerCompat.reportShortcutUsed(context, id)
  }

  private fun icon(target: ShareTarget): IconCompat {
    val bitmap = Bitmap.createBitmap(144, 144, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val photo = runCatching {
      val bytes = Base64.decode(target.photo ?: return@runCatching null, Base64.DEFAULT)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024) BitmapFactory.decodeByteArray(bytes, 0, bytes.size) else null
    }.getOrNull()
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    if (photo != null) {
      canvas.drawBitmap(photo, null, Rect(0, 0, 144, 144), paint)
      photo.recycle()
    } else {
      canvas.drawColor(Color.HSVToColor(floatArrayOf((target.id.hashCode() and 0xffff) % 360f, .58f, .68f)))
      val initials = target.name.trim().split(Regex("\\s+")).take(2)
        .joinToString("") { it.substring(0, it.offsetByCodePoints(0, 1)) }.uppercase()
      paint.textAlign = Paint.Align.CENTER
      paint.textSize = 45f
      paint.color = Color.WHITE
      canvas.drawText(initials, 72f, 72f - (paint.ascent() + paint.descent()) / 2, paint)
    }
    return IconCompat.createWithAdaptiveBitmap(bitmap)
  }
}
