package com.friendlyventures.pepper.actions

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.SystemClock
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.random.Random

// Both bitmaps stay inside the active transcript. A single canvas redraw
// replaces thousands of independent animations or per-grain draw calls.
class MessageDustView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var cloud: DustCloud? = null
  private var started = 0L

  init { setWillNotDraw(false) }

  private fun enabled() = isAttachedToWindow && isShown &&
    (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())

  fun capture(tag: Int): Float {
    clear()
    if (!enabled()) return 0f
    val bubble = appContext.findView<View>(tag) ?: return 0f
    if (!bubble.isShown || bubble.rootView !== rootView || bubble.alpha < 0.1f) return 0f
    val crop = Rect()
    val bounds = Rect()
    if (!bubble.getGlobalVisibleRect(crop) || !getGlobalVisibleRect(bounds) || !crop.intersect(bounds)) return 0f
    val source = IntArray(2)
    val dest = IntArray(2)
    bubble.getLocationInWindow(source)
    getLocationInWindow(dest)
    crop.offset(-dest[0], -dest[1])
    val density = resources.displayMetrics.density
    val scale = min(1f, 2f / density)
    val w = (crop.width() * scale).toInt()
    val h = (crop.height() * scale).toInt()
    if (w < 2 || h < 2) return 0f
    // Hardware-only bitmaps may not support software snapshots. Failure
    // here is a plain deletion and never blocks the mailbox operation.
    cloud = try {
      val image = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(image)
      canvas.scale(scale, scale)
      canvas.translate((source[0] - dest[0] - crop.left).toFloat(), (source[1] - dest[1] - crop.top).toFloat())
      bubble.draw(canvas)
      DustCloud(image, crop, density)
    } catch (_: RuntimeException) { null }
    return if (cloud == null) 0f else bubble.height / density
  }

  fun finish(success: Boolean) {
    if (!success || cloud == null || !enabled()) return clear()
    started = SystemClock.uptimeMillis()
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (started == 0L) return
    val elapsed = (SystemClock.uptimeMillis() - started) / 1000f
    if (elapsed >= 1.25f || !enabled()) return clear()
    cloud?.render(canvas, elapsed)
    postInvalidateOnAnimation()
  }

  private fun clear() {
    cloud = null
    started = 0L
    invalidate()
  }

  override fun onDetachedFromWindow() {
    clear()
    super.onDetachedFromWindow()
  }
}

private class DustCloud(private val image: Bitmap, private val rect: Rect, density: Float) {
  private val scale = min(1.5f / density, sqrt(44000f / (rect.width().toFloat() * rect.height())))
  private val columns = (rect.width() * scale).toInt().coerceAtLeast(1)
  private val rows = (rect.height() * scale).toInt().coerceAtLeast(1)
  private val pad = (80 * density * scale).toInt()
  private val width = columns + 2 * pad
  private val height = rows + 2 * pad
  private val frame = RectF(rect).apply { inset(-pad / scale, -pad / scale) }
  private val plane = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
  private val pixels = IntArray(width * height)
  private val colors = IntArray(columns * rows)
  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val release = FloatArray(colors.size)
  private val life = FloatArray(colors.size)
  private val vx = FloatArray(colors.size)
  private val vy = FloatArray(colors.size)

  init {
    Bitmap.createScaledBitmap(image, columns, rows, true).getPixels(colors, 0, columns, 0, 0, columns, rows)
    val random = Random(41)
    val s = density * scale
    for (i in colors.indices) {
      release[i] = (i % columns) * 0.46f / columns + random.nextFloat() * 0.13f
      life[i] = 0.37f + random.nextFloat() * 0.29f
      vx[i] = (random.nextFloat() * 95 - 30) * s
      vy[i] = (random.nextFloat() * 110 - 78) * s
    }
  }

  fun render(canvas: Canvas, elapsed: Float) {
    val edge = min(1f, elapsed / 0.46f)
    if (edge < 1) {
      canvas.save()
      canvas.clipRect(rect.left + edge * rect.width(), rect.top.toFloat(), rect.right.toFloat(), rect.bottom.toFloat())
      canvas.drawBitmap(image, null, rect, paint)
      canvas.restore()
    }
    pixels.fill(0)
    val limit = columns * edge
    for (i in colors.indices) {
      val color = colors[i]
      if (color == 0 || i % columns >= limit) continue
      val t = ((elapsed - release[i]) / life[i]).coerceAtLeast(0f)
      if (t >= 1) continue
      val x = (pad + i % columns + t * vx[i] + 0.5f).toInt()
      val y = (pad + i / columns + t * vy[i] + 0.5f).toInt()
      if (x !in 0 until width || y !in 0 until height) continue
      val alpha = ((color ushr 24) * (1 - t * t)).toInt()
      pixels[y * width + x] = (color and 0xffffff) or (alpha shl 24)
    }
    plane.setPixels(pixels, 0, width, 0, 0, width, height)
    canvas.drawBitmap(plane, null, frame, null)
  }
}
