package com.friendlyventures.pepper.actions

import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.InsetDrawable
import android.os.Build
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.GridView
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged
import java.util.concurrent.CompletableFuture

internal class ReactionPicker(private val menu: MessageMenu, private val bubble: MessageActionsView) {
  private val context = bubble.context
  private var picker: PopupWindow? = null

  companion object {
    // Session only, no reaction history on disk.
    private val recent = mutableListOf<String>()
    private var lastAccount = ""
    private var catalog: CompletableFuture<ReactionCatalog>? = null
  }

  // Start indexing once, while the quick row opens. Font support checks
  // for the whole catalog never run on the UI thread.
  private val index = catalog ?: CompletableFuture.supplyAsync {
    val data = context.assets.open("reactions.json").bufferedReader().use { it.readText() }
    ReactionCatalog(data, Paint()::hasGlyph)
  }.also { catalog = it }

  init {
    if (lastAccount != bubble.accountId) {
      recent.clear()
      lastAccount = bubble.accountId
    }
  }

  private fun choose(emoji: String, source: TextView? = null) {
    if (emoji !in bubble.selectedReactions) {
      recent.remove(emoji)
      recent.add(0, emoji)
      if (recent.size > 21) recent.removeAt(recent.lastIndex)
    }
    picker?.dismiss()
    menu.react(emoji, source)
  }

  private fun cell() = TextView(context).apply {
    gravity = Gravity.CENTER
    textSize = 24f
    setTextColor(menu.text)
    isSingleLine = true
    background = menu.ripple(24)
  }

  private fun TextView.bind(emoji: String) {
    text = emoji
    isSelected = emoji in bubble.selectedReactions
    isActivated = isSelected
    contentDescription = if (isSelected) "Remove reaction $emoji" else "React with $emoji"
  }

  private fun button(label: String, icon: Int) = ImageButton(context).apply {
    contentDescription = label
    setImageResource(icon)
    setColorFilter(menu.muted)
    background = menu.ripple(24)
  }

  fun strip(width: Int) = menu.card(28).apply {
    orientation = LinearLayout.HORIZONTAL
    val capacity = ((width - paddingLeft - paddingRight) / menu.dp(48) - 1).coerceAtLeast(0)
    val choices = (bubble.choices + bubble.selectedReactions).distinct()
    val (selected, others) = choices.partition { it in bubble.selectedReactions }
    val priority = (selected + others).take(capacity)
    val visible = choices.filter { it in priority }
    val slot = { LinearLayout.LayoutParams(0, MATCH_PARENT, 1f) }
    for (emoji in visible) {
      addView(cell().apply {
        bind(emoji)
        setOnClickListener { choose(emoji, this) }
      }, slot())
    }
    val strip = this
    addView(button("More reactions", R.drawable.pepper_more).apply {
      setOnClickListener {
        index.thenAccept { data ->
          strip.post {
            if (strip.isAttachedToWindow && picker == null) {
              expand(strip, data, choices - visible.toSet())
            }
          }
        }
      }
    }, slot())
    addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(view: View) {}
      override fun onViewDetachedFromWindow(view: View) { picker?.dismiss() }
    })
  }

  private fun categoryIcon(name: String) = when (name) {
    "Recent" -> R.drawable.pepper_emoji_recent
    "People" -> R.drawable.pepper_emoji_people
    "Nature" -> R.drawable.pepper_emoji_nature
    "Food" -> R.drawable.pepper_emoji_food
    "Travel" -> R.drawable.pepper_emoji_travel
    "Activities" -> R.drawable.pepper_emoji_activities
    "Objects" -> R.drawable.pepper_emoji_objects
    "Symbols" -> R.drawable.pepper_emoji_symbols
    "Flags" -> R.drawable.pepper_emoji_flags
    else -> R.drawable.pepper_emoji_smileys
  }

  private inner class EmojiAdapter : BaseAdapter() {
    var items = emptyList<String>()
    override fun getCount() = items.size
    override fun getItem(position: Int) = items[position]
    override fun getItemId(position: Int) = position.toLong()
    override fun getView(position: Int, recycled: View?, parent: ViewGroup) =
      (recycled as? TextView ?: cell().apply { height = menu.dp(48) }).apply { bind(getItem(position)) }
  }

  private fun expand(strip: View, catalog: ReactionCatalog, overflow: List<String>) {
    val groups = linkedMapOf<String, List<String>>()
    if (recent.isNotEmpty()) groups["Recent"] = recent.toList()
    groups.putAll(catalog.groups)
    // Retain access to trimmed shortcuts without shrinking tap targets.
    val smileys = catalog.groups.keys.first()
    groups[smileys] = (overflow + groups.getValue(smileys)).distinct()
    var category = groups.keys.first()
    val size = menu.dp(48)
    val cells = EmojiAdapter()
    val grid = GridView(context).apply {
      isVerticalScrollBarEnabled = false
      numColumns = ((strip.width - strip.paddingLeft - strip.paddingRight) / size).coerceAtLeast(1)
      selector = menu.ripple(24)
      adapter = cells
      setOnItemClickListener { _, _, position, _ -> choose(cells.getItem(position)) }
    }
    val empty = TextView(context).apply {
      text = "No emoji found"
      gravity = Gravity.CENTER
      setTextColor(menu.muted)
      accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    val results = FrameLayout(context).apply {
      addView(grid, MATCH_PARENT, MATCH_PARENT)
      addView(empty, MATCH_PARENT, MATCH_PARENT)
      grid.emptyView = empty
    }

    val clear = button("Clear search", R.drawable.pepper_emoji_clear)
    val search = EditText(context).apply {
      hint = "Search"
      setHintTextColor(menu.muted)
      setTextColor(menu.text)
      highlightColor = (menu.accent and 0xffffff) or 0x44000000
      if (Build.VERSION.SDK_INT >= 29) {
        textCursorDrawable = textCursorDrawable?.mutate()?.apply { setTint(menu.accent) }
      }
      textSize = 16f
      background = null
      isSingleLine = true
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
      imeOptions = EditorInfo.IME_ACTION_SEARCH or EditorInfo.IME_FLAG_NO_EXTRACT_UI or
        EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
      setPaddingRelative(menu.dp(12), 0, 0, 0)
      compoundDrawablePadding = menu.dp(8)
      setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.pepper_emoji_search, 0, 0, 0)
      compoundDrawablesRelative[0].mutate().setTint(menu.muted)
      setOnEditorActionListener { _, _, _ ->
        context.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(windowToken, 0)
        true
      }
    }
    clear.setOnClickListener { search.text.clear() }
    val field = LinearLayout(context).apply {
      val inset = menu.dp(4)
      background = InsetDrawable(menu.searchField(), inset)
      // Inset only the fill. Search and Clear retain the full 48dp hit area.
      setPadding(0, 0, 0, 0)
      addView(search, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
      addView(clear, size, MATCH_PARENT)
    }

    val categories = LinearLayout(context)
    val tabs = HorizontalScrollView(context).apply {
      isHorizontalScrollBarEnabled = false
      addView(categories)
    }
    fun update() {
      val query = search.text.toString()
      val matches = catalog.search(query, bubble.choices)
      clear.visibility = if (query.isEmpty()) View.GONE else View.VISIBLE
      for (i in 0 until categories.childCount) {
        val tab = categories.getChildAt(i) as ImageButton
        tab.isSelected = matches == null && tab.contentDescription == category
        tab.setColorFilter(if (tab.isSelected) menu.accent else menu.muted)
      }
      cells.items = matches ?: groups.getValue(category)
      cells.notifyDataSetChanged()
      grid.setSelection(0)
    }
    for (name in groups.keys) {
      categories.addView(button(name, categoryIcon(name)).apply {
        setOnClickListener {
          category = name
          if (search.text.isEmpty()) update() else search.text.clear()
          tabs.smoothScrollTo(left - (tabs.width - width) / 2, 0)
        }
      }, size, MATCH_PARENT)
    }
    search.doAfterTextChanged { update() }
    update()
    val toolbar = LinearLayout(context).apply {
      addView(tabs, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
      addView(button("Collapse reactions", R.drawable.pepper_collapse).apply {
        setOnClickListener { picker?.dismiss() }
      }, size, MATCH_PARENT)
    }
    val panel = menu.card(24).apply {
      isClickable = true
      if (Build.VERSION.SDK_INT >= 28) accessibilityPaneTitle = "More reactions"
      addView(toolbar, MATCH_PARENT, size)
      addView(field, MATCH_PARENT, size)
      addView(results, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
    }
    showPanel(strip, panel, toolbar)
  }

  // Use a focusable, resizable window so the IME targets Search, not the
  // composer. Keep the panel anchored to the strip until the keyboard moves it.
  private fun showPanel(strip: View, panel: View, toolbar: View) {
    val point = IntArray(2).also(strip::getLocationOnScreen)
    val underlay = strip.parent as View
    val host = FrameLayout(context).apply {
      isFocusableInTouchMode = true
      addView(panel, strip.width, menu.dp(344))
    }
    val expanded = PopupWindow(host, MATCH_PARENT, MATCH_PARENT, true).apply {
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      inputMethodMode = PopupWindow.INPUT_METHOD_NEEDED
      softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or
        WindowManager.LayoutParams.SOFT_INPUT_STATE_UNCHANGED
      setOnDismissListener {
        underlay.visibility = View.VISIBLE
        if (strip.isAttachedToWindow) bubble.alpha = 0f
        picker = null
      }
    }
    host.setOnClickListener { expanded.dismiss() }
    val origin = IntArray(2)
    val frame = Rect()
    val gap = menu.dp(8)
    host.viewTreeObserver.addOnGlobalLayoutListener {
      host.getLocationOnScreen(origin)
      host.getWindowVisibleDisplayFrame(frame)
      if (!frame.intersect(origin[0], origin[1], origin[0] + host.width, origin[1] + host.height)) {
        return@addOnGlobalLayoutListener
      }
      val height = (frame.height() - 2 * gap).coerceIn(1, menu.dp(344))
      val top = (point[1] + strip.height - height).coerceIn(frame.top + gap,
        maxOf(frame.top + gap, frame.bottom - height - gap))
      toolbar.visibility = if (height >= menu.dp(152)) View.VISIBLE else View.GONE
      if (panel.layoutParams.height != height) {
        panel.layoutParams = panel.layoutParams.apply { this.height = height }
      }
      panel.x = (point[0] - origin[0]).toFloat()
      panel.y = (top - origin[1]).toFloat()
      panel.pivotY = (point[1] + strip.height / 2 - top).coerceIn(0, height).toFloat()
    }
    picker = expanded
    // Attach above the same dialog that hosts the reaction strip.
    expanded.showAtLocation(strip, Gravity.NO_GRAVITY, 0, 0)
    bubble.alpha = 1f
    underlay.visibility = View.INVISIBLE
    panel.scaleY = 0.85f
    panel.alpha = 0f
    panel.animate().alpha(1f).scaleY(1f).setDuration(150)
  }
}
