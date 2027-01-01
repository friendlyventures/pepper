package com.friendlyventures.pepper.actions

import android.app.Activity
import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent

internal fun isBrowserLink(raw: String): Boolean {
  if (raw.any { it == '\\' || it.isWhitespace() || it.isISOControl() || it.category == CharCategory.FORMAT }) return false
  val uri = Uri.parse(raw)
  return (uri.scheme.equals("https", true) || uri.scheme.equals("http", true)) &&
    !uri.host.isNullOrEmpty() && uri.userInfo == null
}

internal fun openBrowserTab(activity: Activity, url: String): Boolean {
  // Resolve only the default browser's Custom Tabs service, never an app
  // registered for the article domain. Don't prefetch or attach a referrer.
  val provider = CustomTabsClient.getPackageName(activity, null) ?: return false
  val tab = CustomTabsIntent.Builder()
    .setOpenInBrowserButtonState(CustomTabsIntent.OPEN_IN_BROWSER_STATE_ON)
    .setSendToExternalDefaultHandlerEnabled(false)
    .build()
  tab.intent.setPackage(provider)
  return try {
    tab.launchUrl(activity, Uri.parse(url).normalizeScheme())
    true
  } catch (_: ActivityNotFoundException) {
    false
  } catch (_: SecurityException) {
    false
  }
}
