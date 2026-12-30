package com.friendlyventures.pepper.iroh

import android.app.Activity
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Rational
import android.view.View
import android.view.WindowManager

// Never pin MainActivity. It may contain a private conversation behind the
// call dialog. This window holds only a remote sink, never a call grant.
class CallPictureActivity : Activity() {
  private class Request(
    val session: CallVideoSession,
    val retained: () -> Boolean,
    val render: (Activity) -> View,
    val generation: Long,
    val token: Long = SystemClock.elapsedRealtimeNanos(),
  ) {
    var viewer: CallPictureActivity? = null
    fun valid(context: Context) = current === this && retained() &&
      context.getSystemService(PowerManager::class.java)?.isInteractive == true &&
      context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false

    fun release() {
      if (current !== this) return
      current = null
      session.pipVisible = false
      session.pipActive = false
    }
  }

  companion object {
    private var current: Request? = null
    private val main = Handler(Looper.getMainLooper())

    internal fun supported(context: Context) = Build.VERSION.SDK_INT >= 26 &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    internal fun stop(session: CallVideoSession): Boolean {
      val request = current?.takeIf { it.session === session } ?: return false
      request.viewer?.close() ?: request.release()
      return true
    }

    private fun params(aspect: Rational) =
      PictureInPictureParams.Builder().setAspectRatio(aspect).build()

    private fun ratio(state: VideoState) = Rational(
      (1000.0 * state.remoteWidth / state.remoteHeight).toInt().coerceIn(420, 2380), 1000)

    @Suppress("DEPRECATION")
    internal fun open(
      activity: Activity, session: CallVideoSession,
      retained: () -> Boolean, render: (Activity) -> View,
    ): Boolean {
      if (current != null || !supported(activity) || activity.isFinishing || activity.isDestroyed) return false
      val state = session.status()
      if (state.remoteWidth <= 0 || state.remoteHeight <= 0 || state.generation <= 0) return false
      val request = Request(session, retained, render, state.generation)
      current = request
      try {
        val allowed = activity.getSystemService(AppOpsManager::class.java)?.checkOpNoThrow(
          AppOpsManager.OPSTR_PICTURE_IN_PICTURE, activity.applicationInfo.uid, activity.packageName)
        if (allowed != AppOpsManager.MODE_ALLOWED || !request.valid(activity)) {
          request.release()
          return false
        }
        session.restorePicture.set(false)
        session.pipActive = true
        // Enter from the viewer itself. Android 15's launch-into-PiP
        // path finishes the viewer identically on expand and dismiss.
        activity.startActivity(Intent(activity, CallPictureActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NO_USER_ACTION)
          .putExtra("request", request.token))
        main.postDelayed({ if (current === request && request.viewer == null) request.release() }, 2000)
        return true
      } catch (_: RuntimeException) {
        request.release()
        return false
      }
    }
  }

  private var request: Request? = null
  private var pinned = false
  private var aspect: Rational? = null
  private var absentSince = 0L
  private val check = Runnable { refresh() }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    val next = current
    if (next == null || next.viewer != null || intent.getLongExtra("request", 0) != next.token ||
        !next.valid(this)) return finish()
    request = next
    next.viewer = this
    setContentView(next.render(this))
    pinned = isInPictureInPictureMode
    next.session.pipVisible = pinned
    refresh()
  }

  override fun onPostResume() {
    super.onPostResume()
    val active = request ?: return
    if (isInPictureInPictureMode) return
    if (!active.valid(this)) return close()
    if (pinned) {
      // A swipe dismissal stops the activity without resuming full screen.
      active.session.restorePicture.set(true)
      return close()
    }
    if (!runCatching { enterPictureInPictureMode(params(aspect ?: Rational(1, 1))) }.getOrDefault(false))
      close()
  }

  override fun onPictureInPictureModeChanged(inPip: Boolean, config: Configuration) {
    super.onPictureInPictureModeChanged(inPip, config)
    if (inPip) {
      pinned = true
      request?.session?.pipVisible = true
    }
  }

  private fun refresh() {
    val active = request ?: return
    if (!active.valid(this)) return close()
    val state = active.session.status()
    if (state.generation != active.generation) return close()
    if (state.remote == 0) {
      // The hub already removed the previous surface. Allow a brief
      // source handoff without displaying that surface again.
      val now = SystemClock.elapsedRealtime()
      if (absentSince == 0L) absentSince = now
      if (now - absentSince >= 1500) return close()
    } else {
      absentSince = 0
      if (state.remoteWidth > 0 && state.remoteHeight > 0) {
        val ratio = ratio(state)
        if (ratio != aspect) {
          aspect = ratio
          runCatching { setPictureInPictureParams(params(ratio)) }
        }
      }
    }
    main.postDelayed(check, 150)
  }

  private fun close() {
    main.removeCallbacks(check)
    window.decorView.visibility = View.INVISIBLE
    request?.release()
    request = null
    if (!isFinishing && !isDestroyed) finish()
  }

  override fun onStop() {
    close()
    super.onStop()
  }

  override fun onDestroy() {
    close()
    super.onDestroy()
  }
}
