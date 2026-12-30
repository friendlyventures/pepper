package expo.modules.pepperwidgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

class PinnedWidget : PepperWidget() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    Pins.display(context) { pins ->
      // Also cover hosts that identify as keyguard on releases before the
      // not_keyguard category was introduced.
      val (locked, home) = ids.partition { id ->
        val host = manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY)
        host and AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD != 0
      }
      if (locked.isNotEmpty()) publish(context, manager, locked.toIntArray(), emptyList())
      if (home.isNotEmpty()) publish(context, manager, home.toIntArray(), pins)
    }
  }
}

class ShortcutsWidget : PepperWidget() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    publish(context, manager, ids, null)
  }
}

private data class Shortcut(val route: String, val text: Int, val icon: Int)

private val shortcuts = listOf(
  Shortcut("compose", R.string.pepper_widget_new, R.drawable.pepper_widget_compose),
  Shortcut("saved", R.string.pepper_widget_saved, R.drawable.pepper_widget_saved),
  Shortcut("chats", R.string.pepper_widget_chats, R.drawable.pepper_widget_chats),
  Shortcut("contacts", R.string.pepper_widget_contacts, R.drawable.pepper_widget_contacts),
)

private val swatches = intArrayOf(
  R.drawable.pepper_widget_avatarblue, R.drawable.pepper_widget_avatarpeach,
  R.drawable.pepper_widget_avatarviolet, R.drawable.pepper_widget_avatarsky,
)

private fun open(context: Context, target: String): PendingIntent {
  // Explicit, immutable, and unique per destination. A removed or reordered
  // pin must never silently open a different conversation at the same index.
  val intent = Intent(Intent.ACTION_VIEW, Uri.parse("pepper://widget/$target"))
    .setClassName(context, context.packageName + ".MainActivity")
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
  return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
}

private fun item(context: Context, label: String, target: String) =
  RemoteViews(context.packageName, R.layout.pepper_widget_item).apply {
    setTextViewText(R.id.pepper_widget_label, label)
    setOnClickPendingIntent(R.id.pepper_widget_item, open(context, target))
  }

private fun card(context: Context, pins: List<Pin>?, capacity: Int) =
  RemoteViews(context.packageName, R.layout.pepper_widget).apply {
    val title = if (pins != null) R.string.pepper_widget_pinned else R.string.pepper_widget_shortcuts
    val icon = if (pins != null) R.drawable.pepper_widget_pin else R.drawable.pepper_widget_bolt
    setTextViewText(R.id.pepper_widget_title, context.getString(title))
    setTextViewCompoundDrawablesRelative(R.id.pepper_widget_title, icon, 0, 0, 0)
    setOnClickPendingIntent(android.R.id.background, open(context, "chats"))
    val row = R.id.pepper_widget_row
    removeAllViews(row)
    if (pins == null) {
      for (shortcut in shortcuts.take(capacity)) {
        addView(row, item(context, context.getString(shortcut.text), shortcut.route).apply {
          setImageViewResource(R.id.pepper_widget_image, shortcut.icon)
          if (shortcut.route == "compose") {
            setContentDescription(R.id.pepper_widget_label, context.getString(R.string.pepper_widget_compose))
          }
        })
      }
    } else if (pins.isEmpty()) {
      addView(row, RemoteViews(context.packageName, R.layout.pepper_widget_empty))
    } else {
      for (pin in pins.take(capacity)) {
        addView(row, item(context, pin.name, pin.key).apply {
          if (pin.photo != null) {
            setImageViewBitmap(R.id.pepper_widget_image, pin.photo)
            setInt(R.id.pepper_widget_image, "setBackgroundResource", 0)
          } else {
            setViewVisibility(R.id.pepper_widget_image, View.GONE)
            setViewVisibility(R.id.pepper_widget_initials, View.VISIBLE)
            setTextViewText(R.id.pepper_widget_initials, pin.initials)
            setInt(R.id.pepper_widget_initials, "setBackgroundResource", swatches[pin.color])
          }
        })
      }
    }
  }

abstract class PepperWidget : AppWidgetProvider() {
  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    onUpdate(context, manager, intArrayOf(id))
  }

  internal fun publish(context: Context, manager: AppWidgetManager, ids: IntArray, pins: List<Pin>?) {
    val compact = card(context, pins, 2)
    val wide = card(context, pins, 4)
    if (Build.VERSION.SDK_INT >= 31) {
      manager.updateAppWidget(ids, RemoteViews(mapOf(SizeF(120f, 100f) to compact, SizeF(240f, 100f) to wide)))
    } else {
      for (id in ids) {
        val options = manager.getAppWidgetOptions(id)
        val views = when {
          options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) >= 240 -> wide
          options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH) >= 240 -> RemoteViews(wide, compact)
          else -> compact
        }
        manager.updateAppWidget(id, views)
      }
    }
  }
}
