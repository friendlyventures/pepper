package com.friendlyventures.pepper.actions

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import expo.modules.kotlin.AppContext
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// Capture intents on the main thread, even before React is ready. The queue
// lives only in this process. Only the head may stage bytes for review.
object IncomingShare {
  private const val LIMIT = 4
  private class Request(val intent: Intent) {
    val id = UUID.randomUUID().toString()
    var result: Map<String, Any>? = null
  }
  private val preparing = Mutex()
  private val waiting = ArrayDeque<Request>()
  @Volatile private var current: Request? = null
  private var account: String? = null

  fun receive(context: Context, intent: Intent?, restored: Boolean) {
    if (intent == null || (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE &&
        intent.action != ShareShortcuts.OPEN)) return
    // Android can recreate a canceled/completed launch without the history
    // flag. A real repeat arrives separately through onNewIntent.
    if (!restored && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
      if (current == null) {
        if (account == null) account = ShareShortcuts.account(context)
        current = Request(Intent(intent))
      } else if (waiting.size < LIMIT - 1) {
        waiting.addLast(Request(Intent(intent)))
      } else {
        Toast.makeText(context, "Share queue full. Finish a share and try again.", Toast.LENGTH_LONG).show()
      }
    }
    intent.action = Intent.ACTION_MAIN
    intent.clipData = null
    intent.replaceExtras(null as android.os.Bundle?)
  }

  internal fun hasPending() = current != null

  internal fun bind(next: String?) {
    if (next == null || (account != null && account != next)) {
      current = null
      waiting.clear()
    }
    account = next
  }

  internal fun finish(id: String) {
    if (current?.id == id) current = waiting.removeFirstOrNull()
  }

  internal suspend fun pending(app: AppContext): Map<String, Any>? = preparing.withLock {
    val request = current ?: return null
    request.result?.let { return it }
    val scope = account
    var staged: String? = null
    try {
      val item = withContext(Dispatchers.IO) {
        prepare(app, request, scope).also { staged = (it["file"] as? Map<*, *>)?.get("localFileId") as? String }
      }
      if (request !== current) return null
      request.result = item
      staged = null // The review or the mailbox now owns the upload.
      item
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      if (request !== current) return null
      mapOf("id" to request.id, "error" to "Couldn’t open this share. Please try again.")
    } finally {
      // The request may have been displaced just as IO completed.
      staged?.let { id -> withContext(NonCancellable + Dispatchers.IO) { releaseLarge(app, id) } }
    }
  }

  private suspend fun prepare(app: AppContext, request: Request, account: String?): Map<String, Any> {
    val context = checkNotNull(app.reactContext)
    val intent = request.intent
    val result = mutableMapOf<String, Any>("id" to request.id)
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
    val explicit = intent.hasExtra(Intent.EXTRA_STREAM)
    val uris = if (!explicit) {
      if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    } else if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      requireNotNull(IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    } else {
      listOf(requireNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)))
    }
    require(!explicit || uris.isNotEmpty())
    if (uris.size > 6) return result + ("error" to "Choose up to six photos or videos.")
    val types = uris.map { uri -> grantedFileType(context, uri) }
    when (shareContent(intent.type, types, explicit, !text.isNullOrBlank())) {
      ShareContent.TEXT -> Unit
      ShareContent.FILE -> {
        val job = currentCoroutineContext()
        val file = readDocument(app, uris.single(), originals = true) { request === current && job.isActive }
        result["file"] = file + ("kind" to "file")
      }
      ShareContent.MEDIA -> result["media"] = uris.map { uri ->
        val item = MediaAttachment.prepare(context, uri)
          ?: return result + ("error" to if (uris.size == 1)
            "Couldn’t prepare this photo or video. To send the original, open the chat and choose +, then Attach file."
            else "Couldn’t prepare all the photos or videos. Try sharing them separately.")
        if (item["kind"] == "video" && isCopiedLoop(context.packageName, uri)) item + ("kind" to "gif") else item
      }
      ShareContent.MIXED -> return result + ("error" to "Share one file at a time, separately from photos and videos.")
      ShareContent.EMPTY -> return result + ("error" to "Choose text, a link, photos, videos or a file to share.")
    }
    return result
  }
}
