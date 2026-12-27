package com.friendlyventures.pepper.actions

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// Retain the grants only for the current request. Never accept an account,
// recipient or send confirmation from the exporting app.
internal class IncomingShare {
  private class Request(val account: String?, val intent: Intent) {
    val id = UUID.randomUUID().toString()
    var result: Map<String, Any>? = null
  }
  private val preparing = Mutex()
  @Volatile private var current: Request? = null

  // Called on the main thread for cold launches and singleTask deliveries.
  fun receive(context: Context, intent: Intent?): Boolean {
    if (intent == null || (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE &&
        intent.action != ShareShortcuts.OPEN)) return false
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
    current = Request(ShareShortcuts.account(context), Intent(intent))
    intent.action = Intent.ACTION_MAIN
    intent.clipData = null
    intent.replaceExtras(null as android.os.Bundle?)
    return true
  }

  fun finish(id: String?) {
    if (id == null || current?.id == id) current = null
  }

  suspend fun pending(context: Context): Map<String, Any>? = preparing.withLock {
    val request = current ?: return null
    request.result?.let { return it }
    val item = try {
      withContext(Dispatchers.IO) { prepare(context, request) }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      mapOf("id" to request.id, "error" to "Couldn’t open this share. Please try again.")
    }
    if (request !== current) return null
    request.result = item
    item
  }

  private suspend fun prepare(context: Context, request: Request): Map<String, Any> {
    val intent = request.intent
    val result = mutableMapOf<String, Any>("id" to request.id)
    val account = request.account
    if (account != null) result["accountId"] = account
    val shortcut = intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
    if (shortcut != null || intent.action == ShareShortcuts.OPEN) {
      val peer = if (account != null && shortcut != null) ShareShortcuts.resolve(context, account, shortcut) else null
      if (peer == null) return result + ("error" to "This chat is no longer available.")
      result["peer"] = peer
      if (intent.action == ShareShortcuts.OPEN) return result
    }

    val clip = intent.clipData
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT) ?: clip?.getItemAt(0)?.text
    if (!text.isNullOrBlank()) result["text"] = text.toString()
    val uris = if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { listOf(it) }
    } ?: if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    if (uris.size > 6) return result + ("error" to "Choose up to six photos or videos.")
    if (uris.isNotEmpty()) {
      val media = mutableListOf<Map<String, Any>>()
      for (uri in uris) {
        // A hostile sender can point EXTRA_STREAM at a path only we can read.
        // Require an explicit URI grant and never send filesystem paths to JS.
        require(uri.scheme == "content" && context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
          Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED)
        val item = MediaAttachment.prepare(context, uri)
          ?: return result + ("error" to "Couldn’t prepare the shared media. Try a smaller photo or video.")
        media.add(if (item["kind"] == "video" && isCopiedLoop(context.packageName, uri)) item + ("kind" to "gif") else item)
      }
      result["media"] = media
    } else if (text.isNullOrBlank() || intent.type?.startsWith("text/") == false) {
      return result + ("error" to "Choose text, a link, a photo, a GIF or a video to share.")
    }
    return result
  }
}
