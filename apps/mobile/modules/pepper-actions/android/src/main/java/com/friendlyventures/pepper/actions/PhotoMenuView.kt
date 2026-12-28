package com.friendlyventures.pepper.actions

import android.content.Context
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import androidx.appcompat.widget.PopupMenu
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class PhotoMenuView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPhotoMenu by EventDispatcher()
  private var popup: PopupMenu? = null
  private val pressPoint = View(context)
  var saved = false
  var showInChat = false
  var photoActions = true
  var menuButton = false
    set(value) {
      field = value
      isLongClickable = !value
      isClickable = value
      if (value) {
        val attrs = context.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground))
        foreground = attrs.getDrawable(0)
        attrs.recycle()
      }
    }

  init {
    addView(pressPoint)
    setOnClickListener { open(this) }
    setOnLongClickListener { open(pressPoint); true }
    menuButton = false
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!menuButton && event.actionMasked == MotionEvent.ACTION_DOWN) {
      val x = event.x.toInt()
      val y = event.y.toInt()
      pressPoint.layout(x, y, x + 1, y + 1)
    }
    return super.onTouchEvent(event)
  }

  private fun emit(action: String) = onPhotoMenu(mapOf("action" to action))

  private fun open(anchor: View) {
    if (!isEnabled || popup != null || !isAttachedToWindow) return
    val options = PopupMenu(context, anchor, Gravity.END)
    if (showInChat) {
      options.menu.add("Show in Chat").setIcon(R.drawable.pepper_chat).setOnMenuItemClickListener {
        emit("showInChat")
        true
      }
    }
    if (photoActions) {
      options.menu.add("Copy").setIcon(R.drawable.pepper_copy).setOnMenuItemClickListener {
        emit("copy")
        true
      }
      options.menu.add("Save").setIcon(R.drawable.pepper_save).setEnabled(!saved).setOnMenuItemClickListener {
        emit("save")
        true
      }
    }
    options.setForceShowIcon(true)
    options.setOnDismissListener {
      popup = null
      emit("dismiss")
    }
    popup = options
    emit("open")
    options.show()
  }

  override fun onDetachedFromWindow() {
    popup?.dismiss()
    super.onDetachedFromWindow()
  }
}
