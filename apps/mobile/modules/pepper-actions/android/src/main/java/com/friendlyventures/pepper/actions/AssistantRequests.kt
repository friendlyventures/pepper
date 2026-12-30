package com.friendlyventures.pepper.actions

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock

private const val PREFIX = "com.friendlyventures.pepper.assistant."
private const val LIFETIME_MS = 60_000L

// An exported activity cannot authenticate the origin of an App Action.
// Carry untrusted suggestions to the picker, never recipient IDs or consent.
internal class AssistantRequest private constructor(
  val account: String,
  private val received: Long,
  private val suggestion: Map<String, String>,
) {
  fun review(current: String?, unlocked: Boolean, now: Long): Map<String, String>? =
    suggestion.takeIf { unlocked && account == current && now - received in 0 until LIFETIME_MS }

  companion object {
    fun parse(
      account: String?, now: Long, action: String, extra: (String) -> String?,
    ): AssistantRequest? {
      if (account.isNullOrEmpty()) return null
      val kind = when (action) {
        PREFIX + "SEARCH" -> "open"
        PREFIX + "MESSAGE" -> "message"
        PREFIX + "CALL" -> when (extra("format")) {
          null, "Audio" -> "voice"
          "Video" -> "video"
          else -> return null
        }
        else -> return null
      }
      val recipient = extra("recipient").orEmpty().takeIf { name ->
        name.length <= 256 && name.none {
          it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069'
        }
      }?.trim().orEmpty()
      val suggestion = mutableMapOf("action" to kind, "recipient" to recipient)
      if (kind == "message") extra("text")?.let { text ->
        if (text.toByteArray().size > 4000 || '\u0000' in text) return null
        suggestion["text"] = text
      }
      return AssistantRequest(account, now, suggestion)
    }
  }
}

// Main thread only. The app's startup drain covers a cold launch before
// React loads. Warm requests use the same slot and send a payload-free event.
object AssistantRequests {
  private val handler = Handler(Looper.getMainLooper())
  private var pending: AssistantRequest? = null
  private val expire = Runnable { pending = null }

  fun receive(context: Context, intent: Intent?, restored: Boolean) {
    val action = intent?.action?.takeIf { it.startsWith(PREFIX) } ?: return
    try {
      if (restored || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
      handler.removeCallbacks(expire)
      pending = if (intent.data != null || intent.clipData != null) null else try {
        AssistantRequest.parse(ShareShortcuts.account(context), SystemClock.elapsedRealtime(), action, intent::getStringExtra)
      } catch (_: RuntimeException) {
        null // Bad extras from another app.
      }
      if (pending != null) handler.postDelayed(expire, LIFETIME_MS)
    } finally {
      intent.action = Intent.ACTION_MAIN
      intent.setDataAndType(null, null)
      intent.clipData = null
      intent.replaceExtras(null as android.os.Bundle?)
    }
  }

  internal fun hasPending() = pending != null

  internal fun bind(account: String?) {
    if (pending?.account != account) pending = null
  }

  internal fun take(context: Context): Map<String, String>? {
    val request = pending ?: return null
    pending = null
    handler.removeCallbacks(expire)
    val lock = context.getSystemService(KeyguardManager::class.java)
    val unlocked = lock != null && !lock.isKeyguardLocked && !lock.isDeviceLocked
    return request.review(ShareShortcuts.account(context), unlocked, SystemClock.elapsedRealtime())
  }
}
