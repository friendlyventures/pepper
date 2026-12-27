package com.friendlyventures.pepper.actions

import android.animation.ValueAnimator
import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.view.Gravity
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.roundToInt

// The popup lives outside the inverted transcript. All measurements are in
// screen coordinates, including the currently visible part of a tall message.
internal class MessageMenu(private val bubble: MessageActionsView) {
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

  private fun actions() = card(20).apply {
    fun action(label: String, icon: Int, key: String) {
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
        setOnClickListener { bubble.select(key) }
      }, MATCH_PARENT, WRAP_CONTENT)
    }
    if (bubble.canRetry) action("Retry", R.drawable.pepper_retry, "retry")
    if (bubble.canReply) action("Reply", R.drawable.pepper_reply, "reply")
    if (bubble.canForward) action("Forward", R.drawable.pepper_forward, "forward")
    if (bubble.canEdit) action("Edit", R.drawable.pepper_edit, "edit")
    if (bubble.mediaCopyLabel.isNotEmpty()) action(bubble.mediaCopyLabel, R.drawable.pepper_copy, "copyMedia")
    if (bubble.body.isNotEmpty()) {
      action(if (bubble.mediaCopyLabel.isEmpty()) "Copy" else "Copy text", R.drawable.pepper_copy, "copy")
      action("Share", R.drawable.pepper_share, "share")
    }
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
    val popup = Dialog(activity, theme).apply {
      window!!.apply {
        setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        addFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM)
        setWindowAnimations(0)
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
    val lifted = preview(crop).apply {
      if (body != null && bounds != null) {
        addView(PreviewText(popup.context, body, accent), FrameLayout.LayoutParams(bounds.width(), bounds.height()).apply {
          gravity = Gravity.TOP or Gravity.LEFT
          leftMargin = bounds.left
          topMargin = bounds.top - crop
        })
      }
      if (height < bubble.height) {
        background = shape(surface, 18)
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
      if (editor?.hasSelection() == true) editor.clearFocus() else popup.dismiss()
    }
    var entering = true
    var closing = false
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
        // The dialog draws in a separate window. Keep the pressed source
        // until that window has drawn its first frame, even under load.
        backdrop.postOnAnimation {
          if (popup.isShowing && !closing) {
            bubble.alpha = 0f
            bubble.scaleX = 1f
            bubble.scaleY = 1f
          }
        }
        // Lift the entire popup so the moving bubble neither clips at the
        // viewport edge nor passes behind the action card.
        scroll.translationY += (anchor - top - before - gap).toFloat()
        scroll.animate().translationY((top - origin[1]).toFloat())
          .setDuration(260).setInterpolator(OvershootInterpolator(0.9f))
        lifted.scaleX = pressedScale
        lifted.scaleY = pressedScale
        lifted.animate().scaleX(1f).scaleY(1f)
          .setDuration(260).setInterpolator(OvershootInterpolator(0.9f))
        for (card in listOfNotNull(tray, menu)) {
          card.scaleX = 0.86f
          card.scaleY = 0.86f
          card.alpha = 0f
          card.animate().alpha(1f).scaleX(1f).scaleY(1f)
            .setDuration(260).setInterpolator(OvershootInterpolator(0.9f))
        }
      }
    }
    // WindowManager's dim layer is independent of the two drawing surfaces.
    // Keep dimming with the transcript so it cannot flash as the menu moves.
    val host = bubble.rootView
    val dim = ColorDrawable(Color.argb(reactionDimAlpha, 0, 0, 0)).apply {
      setBounds(0, 0, host.width, host.height)
    }
    val alpha = bubble.alpha
    var flight: ReactionFlight? = null
    react = react@ { emoji, source ->
      if (closing || !popup.isShowing) return@react
      closing = true
      val animate = emoji != bubble.mine &&
        (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled())
      // Start the local update now. The actual pill lays out while the
      // preview is travelling back, even with no network connection.
      bubble.react(emoji)
      if (!animate || source == null || !source.isAttachedToWindow || host !is ViewGroup) {
        popup.dismiss()
        return@react
      }
      scroll.animate().cancel()
      lifted.animate().cancel()
      bubble.alpha = 0f
      bubble.scaleX = 1f
      bubble.scaleY = 1f
      flight = ReactionFlight(host, bubble, alpha, popup, source, emoji, lifted, crop, scroll)
      flight?.start {
        lifted.visibility = View.INVISIBLE
        source.alpha = 0f
        // Keep the dialog as an input shield only. It must not composite a
        // second preview while the transcript is reclaiming its bubble.
        scroll.visibility = View.INVISIBLE
        host.overlay.remove(dim)
      }
    }
    popup.setOnDismissListener {
      host.overlay.remove(dim)
      flight?.stop()
      bubble.alpha = alpha
      bubble.scaleX = 1f
      bubble.scaleY = 1f
      onDismiss()
    }
    bubble.scaleX = pressedScale
    bubble.scaleY = pressedScale
    popup.show()
    host.overlay.add(dim)
    return popup
  }
}
