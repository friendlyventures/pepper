package com.friendlyventures.pepper.actions

import android.animation.ValueAnimator
import android.app.Dialog
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.TextView
import android.window.SurfaceSyncGroup
import androidx.core.view.doOnPreDraw
import kotlin.math.exp
import kotlin.math.sin

internal const val reactionDimAlpha = 138

// The source row and its preview occupy separate windows. Join their next
// frames so the compositor can't remove one before presenting the other.
internal inline fun syncReactionFrames(host: View, menu: View, change: () -> Unit): Boolean {
  if (Build.VERSION.SDK_INT < 34) return false
  val source = host.rootSurfaceControl ?: return false
  val destination = menu.rootSurfaceControl ?: return false
  val sync = SurfaceSyncGroup("PepperReaction")
  try {
    if (!sync.add(source, null) || !sync.add(destination, null)) return false
    change()
    return true
  } finally {
    sync.markSyncReady()
  }
}

// Compose the whole return on the transcript's surface. The dialog has its
// own render queue and can otherwise present a stale preview over the row.
internal class ReactionFlight(
  private val host: ViewGroup,
  private val bubble: MessageActionsView,
  private val bubbleAlpha: Float,
  private val popup: Dialog,
  source: TextView,
  private val emoji: String,
  preview: View,
  private val crop: Int,
  private val menu: View,
  private val dimAlpha: Int,
) : View(bubble.context), View.OnAttachStateChangeListener, ViewTreeObserver.OnPreDrawListener {
  private val origin = IntArray(2)
  private val point = IntArray(2)
  private val bubbleOrigin = IntArray(2)
  private val visible = Rect()
  private val menuStart = IntArray(2).also(menu::getLocationOnScreen)
  private val start = IntArray(2).also(preview::getLocationOnScreen)
  private val startScale = preview.scaleX
  private val startHeight = preview.height
  private val density = resources.displayMetrics.density
  private val paint = Paint(source.paint).apply {
    textAlign = Paint.Align.CENTER
    textSize = 20f * density
  }
  private val initialScale = source.textSize / paint.textSize
  private var glyphScale = initialScale
  private val marker = "reaction-emoji-$emoji"
  private val curve = PathInterpolator(.28f, .1f, .2f, 1f)
  private val clock = ValueAnimator.ofFloat(0f, 1f)
  private var destination: View? = null
  private var destinationAlpha = 1f
  private var xCenter = 0f
  private var yCenter = 0f
  private var progress = 0f
  private var settle = 0f
  private var elapsed = 0f
  private var landingStart = -1f
  private var approach = 0f

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    source.getLocationOnScreen(point)
    xCenter = point[0] + source.width * source.scaleX / 2f
    yCenter = point[1] + source.height * source.scaleY / 2f
  }

  fun start(hideMenu: () -> Unit) {
    layout(0, 0, host.width, host.height)
    clock.duration = 1120
    clock.interpolator = LinearInterpolator()
    clock.addUpdateListener { invalidate() }
    val takeOver = Runnable {
      if (popup.isShowing && bubble.isAttachedToWindow) {
        hideMenu()
        host.viewTreeObserver.addOnPreDrawListener(this)
        clock.start()
      }
    }
    // Swap the two surfaces in a single compositor transaction. Without
    // this the dialog can clear a frame before the host draws its overlay.
    val synced = syncReactionFrames(host, menu) {
      host.overlay.add(this)
      takeOver.run()
    }
    if (synced) return
    // Earlier Android versions retain the menu until an identical first
    // frame has been submitted by the host.
    host.overlay.add(this)
    if (Build.VERSION.SDK_INT >= 29 && host.isHardwareAccelerated) {
      host.viewTreeObserver.registerFrameCommitCallback(takeOver)
    } else {
      host.doOnPreDraw { host.postOnAnimation(takeOver) }
    }
  }

  // Sample after layout, when the inverted transcript has already moved to
  // accommodate this frame's footer. Mounting a label alone isn't enough:
  // the first measurement can put it outside the still-collapsed bubble.
  override fun onPreDraw(): Boolean {
    elapsed = clock.animatedFraction * clock.duration
    if (!bubble.isAttachedToWindow || !popup.isShowing || elapsed >= clock.duration) {
      finish()
      return true
    }
    settle = curve.getInterpolation((elapsed / 256f).coerceAtMost(1f))
    if (settle == 1f) bubble.alpha = bubbleAlpha
    // Look only under the pressed bubble. The selected card in a stack
    // and its caption have independent reactions, even for the same emoji.
    val target = bubble.findViewWithTag<View>(marker)?.takeIf { emoji in bubble.selectedReactions }
    if (target !== destination) {
      reveal()
      if (target != null) {
        destination = target
        destinationAlpha = target.alpha
        target.addOnAttachStateChangeListener(this)
        target.alpha = 0f
      }
    }
    // The menu wrapper permits overflow for fanned cards, so also check
    // the bubble bounds explicitly even if Android reports the label visible.
    bubble.getLocationOnScreen(bubbleOrigin)
    val anchor = target?.takeIf {
      it.getLocationOnScreen(point)
      it.getLocalVisibleRect(visible) && visible.contains(it.width / 2, it.height / 2) &&
        point[1] + it.height / 2 in bubbleOrigin[1] until bubbleOrigin[1] + bubble.height
    }
    // A fast commit gets the normal 320ms motion. On a cold commit keep
    // approaching the bubble, reserving the last 120ms for a visible pill.
    if (landingStart < 0) {
      val travel = elapsed / 320f
      approach = if (travel < .5f) travel else .5f + .25f * (1f - exp(-4f * (travel - .5f)))
      if (anchor != null) landingStart = elapsed
    }
    val t = if (landingStart < 0) approach else approach +
      (1f - approach) * (elapsed - landingStart) / maxOf(120f, 320f - landingStart)
    if (t >= 1f || (landingStart >= 0 && target == null)) {
      finish()
      return true
    }
    val next = t * t * (3f - 2f * t)
    // Aim at the footer while React commits. Consume only the remaining
    // distance so a newly measured endpoint never restarts the movement.
    val x = if (anchor != null) point[0] + anchor.width / 2f else
      bubbleOrigin[0] + minOf(26f * density, bubble.width / 2f)
    val y = if (anchor != null) point[1] + anchor.height / 2f else bubbleOrigin[1] + bubble.height - 23f * density
    val fraction = if (progress >= 1f) 1f else (next - progress) / (1f - progress)
    xCenter += (x - xCenter) * fraction
    yCenter += (y - yCenter) * fraction
    progress = next
    glyphScale = 1f + (initialScale - 1f) * (1f - progress) + .2f * sin(Math.PI * t).toFloat()
    return true
  }

  override fun onDraw(canvas: Canvas) {
    if (!bubble.isAttachedToWindow) return
    host.getLocationOnScreen(origin)
    if (!clock.isStarted) {
      canvas.translate((menuStart[0] - origin[0]).toFloat(), (menuStart[1] - origin[1]).toFloat())
      menu.draw(canvas)
      return
    }
    if (elapsed < 208f) canvas.drawARGB((dimAlpha * (1f - elapsed / 208f)).toInt(), 0, 0, 0)
    if (elapsed < 105f) {
      val save = canvas.saveLayerAlpha(null, (255 * (1f - elapsed / 105f)).toInt())
      canvas.translate((menuStart[0] - origin[0]).toFloat(), (menuStart[1] - origin[1]).toFloat())
      menu.draw(canvas)
      canvas.restoreToCount(save)
    }
    if (settle < 1f) drawPreview(canvas)
    canvas.translate(xCenter - origin[0], yCenter - origin[1])
    canvas.scale(glyphScale, glyphScale)
    // Use the exact native text layout once mounted. Emoji fallback fonts
    // can have different baselines from the source button's default font.
    val label = destination as? TextView
    val layout = label?.layout
    if (layout != null) {
      canvas.translate(label.totalPaddingLeft - label.width / 2f, label.totalPaddingTop - label.height / 2f)
      layout.draw(canvas)
    } else {
      paint.alpha = (255 * ((clock.duration - elapsed) / 120f).coerceAtMost(1f)).toInt()
      canvas.drawText(emoji, 0f, -(paint.ascent() + paint.descent()) / 2f, paint)
    }
  }

  private fun drawPreview(canvas: Canvas) {
    bubble.getLocationOnScreen(point)
    val remaining = 1f - settle
    val left = (start[0] - point[0]) * remaining + point[0] - origin[0]
    val top = (start[1] - crop - point[1]) * remaining + point[1] - origin[1]
    val scale = 1f + (startScale - 1f) * remaining
    val save = canvas.save()
    canvas.translate(left, top)
    canvas.scale(scale, scale)
    if (crop != 0 || startHeight < bubble.height) {
      canvas.clipRect(0f, crop * remaining, bubble.width.toFloat(),
        (startHeight + crop) * remaining + bubble.height * settle)
    }
    bubble.draw(canvas)
    canvas.restoreToCount(save)
  }

  private fun reveal() {
    destination?.let {
      it.removeOnAttachStateChangeListener(this)
      it.alpha = destinationAlpha
    }
    destination = null
  }

  override fun onViewAttachedToWindow(view: View) {}
  override fun onViewDetachedFromWindow(view: View) = reveal()

  private fun finish() {
    stop()
    if (popup.isShowing) popup.dismiss()
  }

  fun stop() {
    if (host.viewTreeObserver.isAlive) host.viewTreeObserver.removeOnPreDrawListener(this)
    clock.cancel()
    reveal()
    bubble.alpha = bubbleAlpha
    host.overlay.remove(this)
  }
}
