package com.friendlyventures.pepper.actions

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.Build
import android.text.SpannableString
import android.text.style.MetricAffectingSpan
import android.text.style.ParagraphStyle
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.TextView
import kotlin.math.abs

// Only the rendered paragraph is selectable. The raw body may contain
// markup, and the same bubble can also contain a quote, author and clock.
internal fun View.findMessageBody(): TextView? {
  if (this is TextView && getTag(com.facebook.react.R.id.view_tag_native_id) == "pepper-message-body" &&
    width > 0 && height > 0 && text.isNotBlank()) return this
  if (this is ViewGroup) {
    for (i in 0 until childCount) getChildAt(i).findMessageBody()?.let { return it }
  }
  return null
}

// Overlay the existing drawing with a native, non-editable selection layer.
// Reuse the paragraph's metrics without activating transcript links or code.
internal class PreviewText(context: Context, source: TextView, accent: Int) : TextView(context) {
  private val highlight = Paint().apply { color = (accent and 0xffffff) or 0x55000000 }
  private val path = Path()
  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  private var startX = 0f
  private var startY = 0f
  private var tap = false

  init {
    setTextIsSelectable(true)
    background = null
    paint.set(source.paint)
    textDirection = source.textDirection
    layoutDirection = source.layoutDirection
    textAlignment = source.textAlignment
    gravity = source.gravity
    includeFontPadding = source.includeFontPadding
    setPadding(source.paddingLeft, source.paddingTop, source.paddingRight, source.paddingBottom)
    setLineSpacing(source.lineSpacingExtra, source.lineSpacingMultiplier)
    breakStrategy = source.breakStrategy
    hyphenationFrequency = source.hyphenationFrequency
    if (Build.VERSION.SDK_INT >= 35) setUseBoundsForWidth(false)
    val paragraph = SpannableString(source.text)
    for (span in paragraph.getSpans(0, paragraph.length, Any::class.java)) {
      if (span !is MetricAffectingSpan && span !is ParagraphStyle) paragraph.removeSpan(span)
    }
    text = paragraph
  }

  override fun onDraw(canvas: Canvas) {
    if (!hasSelection()) return
    val paragraph = layout ?: return
    path.reset()
    paragraph.getSelectionPath(selectionStart, selectionEnd, path)
    canvas.translate(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat())
    canvas.drawPath(path, highlight)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        startX = event.x
        startY = event.y
        tap = !hasSelection()
      }
      MotionEvent.ACTION_MOVE -> if (abs(event.x - startX) > slop || abs(event.y - startY) > slop) tap = false
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> tap = false
      // The editor has the original down coordinates. Enter its normal
      // word-selection gesture before it processes the matching release.
      MotionEvent.ACTION_UP -> if (tap && !hasSelection()) performLongClick()
    }
    return super.onTouchEvent(event)
  }
}
