package com.friendlyventures.pepper.actions

import android.app.Activity
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent

internal fun isBrowserLink(raw: String): Boolean {
  if (raw.length > 8192 || raw.any { it == '\\' || it == '"' || it.isWhitespace() || it.isISOControl() ||
      it.category == CharCategory.FORMAT }) return false
  val uri = Uri.parse(raw)
  return (uri.scheme.equals("https", true) || uri.scheme.equals("http", true)) &&
    !uri.host.isNullOrEmpty() && uri.userInfo == null && '%' !in uri.encodedAuthority.orEmpty()
}

internal fun openBrowserTab(activity: Activity, url: String): PendingIntent? {
  // Resolve only the default browser's Custom Tabs service, never an app
  // registered for the article domain. Don't prefetch or attach a referrer.
  val provider = CustomTabsClient.getPackageName(activity, null) ?: return null
  // Some providers omit their own Open button. The browser must fill in the
  // *current* URL, so pin the mutable callback to our private activity and
  // revoke it on return. Never store the original link in the PendingIntent.
  val callback = Intent(activity, OpenInBrowserActivity::class.java)
    .setPackage(activity.packageName)
    .setAction(provider)
  val flags = PendingIntent.FLAG_CANCEL_CURRENT or
    (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
  val menu = PendingIntent.getActivity(activity, 0, callback, flags)
  val tab = CustomTabsIntent.Builder()
    .setOpenInBrowserButtonState(CustomTabsIntent.OPEN_IN_BROWSER_STATE_OFF)
    .addMenuItem("Open in browser", menu)
    .setSendToExternalDefaultHandlerEnabled(false)
    .build()
  tab.intent.setPackage(provider)
  try {
    tab.launchUrl(activity, Uri.parse(url).normalizeScheme())
    return menu
  } catch (_: ActivityNotFoundException) {
    menu.cancel()
  } catch (_: SecurityException) {
    menu.cancel()
  }
  return null
}

class OpenInBrowserActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      if (savedInstanceState == null && !openPage()) {
        Toast.makeText(this, "Can’t open this page in the browser.", Toast.LENGTH_SHORT).show()
      }
    } finally {
      finish()
    }
  }

  private fun openPage(): Boolean {
    val provider = CustomTabsClient.getPackageName(this, null) ?: return false
    val page = intent.dataString ?: return false
    if (intent.action != provider || !isBrowserLink(page)) return false
    // Never forward supplied extras, selectors, URI grants or intent flags.
    val view = Intent(Intent.ACTION_VIEW, Uri.parse(page).normalizeScheme())
      .addCategory(Intent.CATEGORY_BROWSABLE)
      .setPackage(provider)
    return try {
      startActivity(CustomTabsIntent.setAlwaysUseBrowserUI(view))
      true
    } catch (_: ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }
}
