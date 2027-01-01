package com.friendlyventures.pepper.actions

import android.animation.ValueAnimator
import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Path
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.Region
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.facebook.react.uimanager.util.ReactFindViewUtil
import kotlin.math.abs
import kotlin.math.roundToInt

// The popup lives outside the inverted transcript. All measurements are in
// screen coordinates, including the currently visible part of a tall message.
internal class MessageMenu(private val bubble: MessageActionsView, private val press: PointF? = null) {
  private val context = bubble.context
  lateinit var react: (String, TextView?) -> Unit
    private set
  // Read the transcript palette when opening the menu. Only older JS bundles
  // without menuColors need the built-in light/dark resources.
  private fun color(role: String, light: Int, dark: Int): Int {
    bubble.menuColors[role]?.let { return Color.parseColor(it) }
    val mode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return context.getColor(if (mode == Configuration.UI_MODE_NIGHT_YES) dark else light)
  }

  private val surface = color("background", R.color.pepper_menu_background_light, R.color.pepper_menu_background_dark)
  val text = color("text", R.color.pepper_menu_text_light, R.color.pepper_menu_text_dark)
  val accent = color("primary", R.color.pepper_menu_primary_light, R.color.pepper_menu_primary_dark)
  private val selected = color("selection", R.color.pepper_menu_selection_light, R.color.pepper_menu_selection_dark)
  val muted = bubble.menuColors["muted"]?.let(Color::parseColor) ?: text
  fun searchField() = shape(bubble.menuColors["surface"]?.let(Color::parseColor) ?: selected, 20)
  fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()

  private fun shape(color: Int, radius: Int) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
  }

  fun ripple(radius: Int = 16): RippleDrawable {
    val fill = StateListDrawable().apply {
      addState(intArrayOf(android.R.attr.state_selected), shape(selected, radius))
      addState(intArrayOf(android.R.attr.state_activated), shape(selected, radius))
      addState(intArrayOf(android.R.attr.state_focused), shape(selected, radius))
    }
    return RippleDrawable(ColorStateList.valueOf((accent and 0xffffff) or 0x33000000), fill, shape(Color.WHITE, radius))
  }

  fun card(radius: Int) = LinearLayout(context).apply {
    orientation = LinearLayout.VERTICAL
    background = shape(surface, radius)
    setPadding(dp(4), dp(4), dp(4), dp(4))
    elevation = dp(6).toFloat()
  }

  private fun pressedHref(): String? {
    val links = bubble.copyLinks
    if (links.size <= 1) return links.singleOrNull()?.href
    val point = press ?: return null
    fun frame(view: View) = Rect(0, 0, view.width, view.height).also {
      bubble.offsetDescendantRectToMyCoords(view, it)
    }
    val card = ReactFindViewUtil.findView(bubble, "pepper-link-preview")
    if (card != null && frame(card).contains(point.x.toInt(), point.y.toInt())) {
      return links.firstOrNull { it.preview }?.href
    }
    // Use the rendered paragraph's selection path so wrapped and RTL
    // ranges match the glyphs, including UTF-16 offsets after emoji.
    val body = bubble.findMessageBody() ?: return null
    val layout = body.layout ?: return null
    val bounds = frame(body)
    val x = point.x - bounds.left - body.totalPaddingLeft
    val y = point.y - bounds.top - body.totalPaddingTop
    if (y < 0 || y >= layout.height) return null
    val line = layout.getLineForVertical(y.toInt())
    if (x < layout.getLineLeft(line) || x >= layout.getLineRight(line)) return null
    val path = Path()
    val region = Region()
    val clip = Region(0, 0, layout.width, layout.height)
    return links.firstOrNull { link ->
      val end = link.start + link.length
      if (end > layout.text.length || end <= layout.getLineStart(line) || link.start >= layout.getLineEnd(line)) false
      else {
        layout.getSelectionPath(link.start, end, path)
        region.setPath(path, clip)
        region.contains(x.toInt(), y.toInt())
      }
    }?.href
  }

  private fun actions() = card(20).apply {
    fun action(label: String, icon: Int, key: String, href: String? = null) {
      val ink = if (key == "delete") bubble.menuColors["error"]?.let(Color::parseColor) ?: text else text
      addView(TextView(context).apply {
        text = label
        setTextColor(ink)
        textSize = 16f
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        setPaddingRelative(dp(16), dp(6), dp(20), dp(6))
        setCompoundDrawablesRelativeWithIntrinsicBounds(icon, 0, 0, 0)
        compoundDrawableTintList = ColorStateList.valueOf(ink)
        compoundDrawablePadding = dp(14)
        background = ripple()
        setOnClickListener { bubble.select(key, href) }
      }, MATCH_PARENT, WRAP_CONTENT)
    }
    if (bubble.canRetry) action("Retry", R.drawable.pepper_retry, "retry")
    if (bubble.canReply) action("Reply", R.drawable.pepper_reply, "reply")
    if (bubble.canForward) action("Forward", R.drawable.pepper_forward, "forward")
    if (bubble.canEdit) action("Edit", R.drawable.pepper_edit, "edit")
    if (bubble.mediaCopyLabel.isNotEmpty()) action(bubble.mediaCopyLabel, R.drawable.pepper_copy, "copyMedia")
    pressedHref()?.let { action("Copy link", R.drawable.pepper_link, "copyLink", it) }
    if (bubble.body.isNotEmpty() && bubble.canCopyText) {
      val plain = bubble.mediaCopyLabel.isEmpty() && bubble.copyLinks.isEmpty()
      action(if (plain) "Copy" else "Copy text", R.drawable.pepper_copy, "copy")
    }
    if (bubble.copyOnly) return@apply
    if (bubble.body.isNotEmpty()) action("Share", R.drawable.pepper_share, "share")
    if (bubble.canRemovePreview) action("Remove preview", R.drawable.pepper_remove_preview, "removePreview")
    action("Details", R.drawable.pepper_details, "details")
    if (bubble.canSelect) {
      action("Select", R.drawable.pepper_select, "select")
      if (bubble.selectAlbumCount > 1) {
        action("Select All ${bubble.selectAlbumCount} Items", R.drawable.pepper_select_album, "selectAlbum")
      }
    }
    if (bubble.canDelete) action("Delete", R.drawable.pepper_delete, "delete")
  }

  private fun View.containsVideo(): Boolean {
    if (this is TextureView) return true
    if (this is ViewGroup) {
      for (i in 0 until childCount) if (getChildAt(i).containsVideo()) return true
    }
    return false
  }

  // Drawing the existing subtree keeps the same spans, quotes and wrapping
  // without allocating a potentially unbounded full-message bitmap.
  private fun preview(top: Int) = object : FrameLayout(context) {
    init { setWillNotDraw(false) }
    // The inline TextureView invalidates the transcript window when a
    // frame arrives. Forward that redraw to the popup's separate window.
    private val frames = ViewTreeObserver.OnDrawListener { postInvalidateOnAnimation() }
    private var transcript: ViewTreeObserver? = null

    override fun onAttachedToWindow() {
      super.onAttachedToWindow()
      if (bubble.containsVideo()) {
        transcript = bubble.viewTreeObserver
        transcript?.addOnDrawListener(frames)
      }
    }

    override fun onDetachedFromWindow() {
      transcript?.takeIf { it.isAlive }?.removeOnDrawListener(frames)
      transcript = null
      super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
      val saved = canvas.save()
      canvas.translate(0f, -top.toFloat())
      bubble.draw(canvas)
      canvas.restoreToCount(saved)
    }
  }

  // Android may report a status bar smaller than the camera cutout.
  // The visible frame also excludes an open keyboard.
  fun safeFrame(): Rect {
    val frame = Rect().also { bubble.getWindowVisibleDisplayFrame(it) }
    if (Build.VERSION.SDK_INT >= 28) {
      bubble.rootWindowInsets?.displayCutout?.let { cutout ->
        val root = bubble.rootView
        val origin = IntArray(2).also(root::getLocationOnScreen)
        frame.intersect(origin[0] + cutout.safeInsetLeft, origin[1] + cutout.safeInsetTop,
          origin[0] + root.width - cutout.safeInsetRight, origin[1] + root.height - cutout.safeInsetBottom)
      }
    }
    return frame
  }

  fun show(activity: Activity, pressedScale: Float, onDismiss: () -> Unit): Dialog {
    // Android disables selection handles in subwindows such as PopupWindow.
    // Use an application dialog so the editor can own its floating toolbar.
    val theme = if (Color.luminance(surface) > .5f) android.R.style.Theme_DeviceDefault_Light_Dialog_NoActionBar
      else android.R.style.Theme_DeviceDefault_Dialog_NoActionBar
    var interactive = false
    var closing = false
    var close: (() -> Unit)? = null
    val popup = object : Dialog(activity, theme) {
      override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (closing) return true
        // A quick second tap before the actions appear is a dismissal.
        if (!interactive && event.actionMasked == MotionEvent.ACTION_DOWN) {
          cancel()
          return true
        }
        return super.dispatchTouchEvent(event)
      }

      override fun cancel() {
        // Back and the backdrop return to the source. Commands and transcript
        // changes still dismiss immediately, as the row may no longer exist.
        close?.invoke() ?: super.cancel()
      }
    }.apply {
      window!!.apply {
        setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        addFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
        // Zero lets the framework supply its dialog zoom. An explicit empty
        // style leaves the pressed bubble under our control at the handoff.
        setWindowAnimations(android.R.style.Animation)
      }
    }
    val frame = safeFrame()
    val point = IntArray(2)
    bubble.getLocationOnScreen(point)
    val gap = dp(8)
    val available = (frame.width() - 2 * gap).coerceAtLeast(1)
    // Round each edge independently, matching card padding on fractional densities.
    val width = minOf(available, 2 * dp(4) + dp(48) * (bubble.choices.size + 1).coerceAtLeast(7))
    val right = bubble.outgoing
    val tray = if (bubble.choices.isEmpty()) null else ReactionPicker(this, bubble).strip(width)
    val menu = actions()
    menu.measure(View.MeasureSpec.makeMeasureSpec(minOf(width, dp(218)), View.MeasureSpec.EXACTLY), 0)
    val before = if (tray != null) dp(56) + gap else 0
    val room = frame.height() - before - menu.measuredHeight - 3 * gap
    val body = bubble.findMessageBody()
    val visible = Rect().also { bubble.getLocalVisibleRect(it) }
    val bounds = body?.let { source ->
      Rect(0, 0, source.width, source.height).also { bubble.offsetDescendantRectToMyCoords(source, it) }
    }
    // Trim tall media, never the paragraph. Long text can scroll with the
    // actions without hiding a handle behind the preview's clip boundary.
    val height = minOf(bubble.height, maxOf(dp(52), room, (bounds?.height() ?: 0) + 2 * gap))
    val centered = visible.centerY() - height / 2
    val crop = when {
      height == bubble.height -> 0
      bounds == null -> centered.coerceIn(0, bubble.height - height)
      else -> centered.coerceIn(bounds.bottom + gap - height, bounds.top - gap).coerceIn(0, bubble.height - height)
    }
    val anchor = point[1] + crop
    val trimmed = height < bubble.height
    val cropBottom = bubble.height - height - crop
    var expansion = 0f
    val lifted = preview(crop).apply {
      if (body != null && bounds != null) {
        addView(PreviewText(popup.context, body, accent), FrameLayout.LayoutParams(bounds.width(), bounds.height()).apply {
          gravity = Gravity.TOP or Gravity.LEFT
          leftMargin = bounds.left
          topMargin = bounds.top - crop
        })
      }
      if (trimmed) {
        // Keep the held image's center of scale even for an off-center crop.
        pivotX = bubble.width / 2f
        pivotY = bubble.height / 2f - crop
        outlineProvider = object : ViewOutlineProvider() {
          override fun getOutline(view: View, outline: Outline) {
            outline.setRoundRect(0, -(crop * expansion).roundToInt(), view.width,
              view.height + (cropBottom * expansion).roundToInt(), dp(18).toFloat())
          }
        }
        clipToOutline = true
      }
    }
    val stack = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = if (right) Gravity.RIGHT else Gravity.LEFT
      if (tray != null) addView(tray, width, dp(56))
      addView(lifted, LinearLayout.LayoutParams(minOf(available, bubble.width), height).apply {
        if (tray != null) topMargin = gap
      })
      addView(menu, LinearLayout.LayoutParams(menu.measuredWidth, WRAP_CONTENT).apply { topMargin = gap })
    }
    val scroll = ScrollView(context).apply {
      isVerticalScrollBarEnabled = false
      clipToPadding = false
      setPadding(gap, gap, gap, gap)
      addView(stack)
      if (Build.VERSION.SDK_INT >= 28) accessibilityPaneTitle = "Message actions"
    }
    val backdrop = FrameLayout(context).apply {
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      addView(scroll, WRAP_CONTENT, minOf(frame.height(), height + before + menu.measuredHeight + 3 * gap))
    }
    popup.setContentView(backdrop)
    popup.window!!.setLayout(MATCH_PARENT, MATCH_PARENT)
    backdrop.setOnClickListener {
      val editor = popup.currentFocus as? PreviewText
      if (editor?.hasSelection() == true) editor.clearFocus() else popup.cancel()
    }
    var entering = true
    val host = bubble.rootView
    // The stack uses the captured row and safe frame. Retire both on
    // rotation or split-screen resize rather than reusing stale coordinates.
    val resize = View.OnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
      if (r - l != oldR - oldL || b - t != oldB - oldT) popup.dismiss()
    }
    // Blur Pepper's content, leaving the dialog, system bars and the decor
    // overlay used by ReactionFlight sharp. Respect system blur restrictions.
    val underlay = if (Build.VERSION.SDK_INT >= 31 && host.isHardwareAccelerated &&
      activity.windowManager.isCrossWindowBlurEnabled) host.findViewById<View>(android.R.id.content) else null
    val maxDim = if (underlay != null) 58 else reactionDimAlpha
    val dim = ColorDrawable(Color.BLACK).apply {
      setBounds(0, 0, host.width, host.height)
      alpha = 0
    }
    val originalAlpha = bubble.alpha
    val motion = ValueAnimator.ofFloat(0f, 1f).apply { interpolator = LinearInterpolator() }
    var lastRadius = 0
    fun shade(fraction: Float) {
      dim.alpha = (maxDim * fraction).roundToInt()
      if (Build.VERSION.SDK_INT >= 31 && underlay != null) {
        val radius = (dp(10) * fraction).roundToInt()
        if (radius == lastRadius) return
        lastRadius = radius
        val r = radius.toFloat()
        underlay.setRenderEffect(if (radius == 0) null else RenderEffect.createBlurEffect(r, r, Shader.TileMode.CLAMP))
      }
    }
    fun View.scale(factor: Float) {
      scaleX = factor
      scaleY = factor
    }
    // Only reserve the settled height in the layout. At handoff the preview
    // still shows the entire pressed image, then both cards follow its edges.
    fun expandPreview(fraction: Float) {
      if (!trimmed || fraction == expansion) return
      // Restore the scroll viewport once settled, especially above the IME.
      stack.clipChildren = fraction == 0f
      scroll.clipChildren = fraction == 0f
      expansion = fraction
      lifted.invalidateOutline()
      tray?.translationY = -crop * fraction
      menu.translationY = cropBottom * fraction
    }

    // The two windows have independent render queues. Transfer the row only
    // once its replacement has had a chance to reach the compositor.
    fun afterDraw(view: View, transfer: () -> Unit) {
      var pending = true
      val finish = Runnable {
        if (pending && popup.isShowing) {
          pending = false
          transfer()
        }
      }
      // A window going into the background may never submit that frame.
      view.postDelayed(finish, 160)
      val commit = Runnable { if (pending) view.postOnAnimation(finish) }
      if (Build.VERSION.SDK_INT >= 29 && view.isHardwareAccelerated) {
        view.viewTreeObserver.registerFrameCommitCallback(commit)
        view.invalidate()
      } else {
        view.postOnAnimation(commit)
      }
    }

    scroll.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      val origin = IntArray(2)
      backdrop.getLocationOnScreen(origin)
      val x = if (right) point[0] + bubble.width + gap - scroll.width else point[0] - gap
      val left = x.coerceIn(frame.left, maxOf(frame.left, frame.right - scroll.width))
      val top = (anchor - gap - before).coerceIn(frame.top, maxOf(frame.top, frame.bottom - scroll.height))
      scroll.x = (left - origin[0]).toFloat()
      scroll.y = (top - origin[1]).toFloat()
      if (entering) {
        entering = false
        if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) {
          interactive = true
          bubble.alpha = 0f
          shade(1f)
          return@addOnLayoutChangeListener
        }
        // Grow the two cards from the edges of the lifted message. The
        // whole stack moves together so no part clips against its viewport.
        val startY = (anchor - before - gap - origin[1]).toFloat()
        val endY = scroll.y
        val startX = (point[0] - lifted.left - gap - origin[0]).toFloat()
        val endX = scroll.x
        val spring = PathInterpolator(.24f, .84f, .22f, 1.09f)
        menu.pivotX = if (right) menu.width.toFloat() else 0f
        menu.pivotY = 0f
        // Begin the reaction wave at the inner edge of the message even
        // for short bubbles, where that point is in the middle of the strip.
        tray?.apply {
          val tip = if (right) lifted.left else lifted.right
          pivotX = (tip - this.left).coerceIn(0, this.width).toFloat()
          pivotY = this.height.toFloat()
        }
        motion.duration = 480
        var transferred = false
        motion.addUpdateListener {
          val ms = it.animatedFraction * 480
          // The dialog can submit its first frame before WindowManager
          // makes it visible. Keep the pressed row until the lift moves.
          if (!transferred && ms > 0f) {
            transferred = true
            fun hideSource() {
              bubble.alpha = 0f
              bubble.scale(1f)
            }
            if (!syncReactionFrames(host, backdrop, ::hideSource)) hideSource()
          }
          val progress = spring.getInterpolation((ms / 340).coerceAtMost(1f))
          scroll.y = startY + (endY - startY) * progress
          scroll.x = startX + (endX - startX) * progress
          expandPreview((1f - progress).coerceAtLeast(0f))
          lifted.scale(pressedScale + (1f - pressedScale) * progress)
          menu.scale(.1f + .9f * progress)
          menu.alpha = (ms / 50).coerceAtMost(1f)
          interactive = ms >= 50
          shade((ms / 200).coerceAtMost(1f))
          tray?.apply {
            scale(.65f + .35f * progress)
            alpha = (ms / 150).coerceAtMost(1f)
            for (i in 0 until childCount) {
              val cell = getChildAt(i)
              val distance = abs((cell.left + cell.right) / 2f - pivotX)
              val delay = 10f + 230f * distance / this.width.coerceAtLeast(1)
              val phase = ((ms - delay) / 240f).coerceIn(0f, 1f)
              cell.scale(spring.getInterpolation(phase))
              cell.alpha = (phase * 4f).coerceAtMost(1f)
              cell.isEnabled = cell.alpha == 1f
            }
          }
        }
        scroll.y = startY
        scroll.x = startX
        expandPreview(1f)
        lifted.scale(pressedScale)
        menu.alpha = 0f
        tray?.alpha = 0f
        afterDraw(backdrop) {
          if (!closing) motion.start()
        }
      }
    }
    close = {
      if (!closing) {
        closing = true
        motion.cancel()
        motion.removeAllUpdateListeners()
        if (entering || bubble.alpha != 0f || !bubble.isAttachedToWindow || !popup.isShowing ||
          (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled())) {
          popup.dismiss()
        } else {
          val from = IntArray(2).also(lifted::getLocationOnScreen)
          bubble.getLocationOnScreen(point)
          val x = scroll.x
          val y = scroll.y
          val start = dim.alpha.toFloat() / maxDim
          val menuAlpha = menu.alpha
          val trayAlpha = tray?.alpha ?: 0f
          val initialExpansion = expansion
          motion.interpolator = PathInterpolator(.25f, .1f, .25f, 1f)
          motion.duration = 200
          motion.addUpdateListener {
            val t = it.animatedFraction
            scroll.x = x + (point[0] - from[0]) * t
            scroll.y = y + (point[1] + crop - from[1]) * t
            expandPreview(initialExpansion + (1f - initialExpansion) * t)
            val fade = (1f - 1.5f * t).coerceAtLeast(0f)
            menu.alpha = menuAlpha * fade
            tray?.alpha = trayAlpha * fade
            shade(start * (1f - t))
            if (t == 1f) {
              bubble.alpha = originalAlpha
              afterDraw(host) { popup.dismiss() }
            }
          }
          motion.start()
        }
      }
    }
    var flight: ReactionFlight? = null
    react = react@ { emoji, source ->
      if (closing || !popup.isShowing) return@react
      closing = true
      val animate = emoji !in bubble.selectedReactions &&
        (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())
      // Start the local update now. The actual pill lays out while the
      // preview is travelling back, even with no network connection.
      bubble.react(emoji)
      if (!animate || source == null || !source.isAttachedToWindow || host !is ViewGroup) {
        popup.dismiss()
        return@react
      }
      motion.cancel()
      bubble.alpha = 0f
      bubble.scaleX = 1f
      bubble.scaleY = 1f
      flight = ReactionFlight(host, bubble, originalAlpha, popup, source, emoji, lifted, crop, scroll, dim.alpha)
      flight?.start {
        lifted.visibility = View.INVISIBLE
        source.alpha = 0f
        // Keep the dialog as an input shield only. It must not composite a
        // second preview while the transcript is reclaiming its bubble.
        scroll.visibility = View.INVISIBLE
        host.overlay.remove(dim)
        val start = dim.alpha.toFloat() / maxDim
        motion.removeAllUpdateListeners()
        motion.duration = 208
        motion.addUpdateListener { shade(start * (1f - it.animatedFraction)) }
        motion.start()
      }
    }
    popup.setOnDismissListener {
      host.removeOnLayoutChangeListener(resize)
      motion.cancel()
      close = null
      shade(0f)
      host.overlay.remove(dim)
      flight?.stop()
      bubble.alpha = originalAlpha
      bubble.scaleX = 1f
      bubble.scaleY = 1f
      onDismiss()
    }
    bubble.scaleX = pressedScale
    bubble.scaleY = pressedScale
    popup.show()
    host.addOnLayoutChangeListener(resize)
    host.overlay.add(dim)
    return popup
  }
}
