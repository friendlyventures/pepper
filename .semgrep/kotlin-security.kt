import android.app.PendingIntent
import android.content.Context
import android.webkit.WebView
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.net.ssl.HostnameVerifier

fun tlsHostnames() {
  // ruleid: pepper.kotlin.trust-all-hostnames
  val unsafe = HostnameVerifier { _, _ -> true }
  // ok: pepper.kotlin.trust-all-hostnames
  val exact = HostnameVerifier { hostname, _ -> hostname == "example.org" }
}

fun webView(view: WebView, bridge: Any) {
  // ruleid: pepper.kotlin.webview-native-bridge
  view.addJavascriptInterface(bridge, "Pepper")
  // ok: pepper.kotlin.webview-native-bridge
  view.removeJavascriptInterface("Pepper")
  // ruleid: pepper.kotlin.webview-universal-file-access
  view.settings.allowUniversalAccessFromFileURLs = true
  // ok: pepper.kotlin.webview-universal-file-access
  view.settings.allowUniversalAccessFromFileURLs = false
}

fun crypto() {
  // ruleid: pepper.kotlin.weak-digest
  MessageDigest.getInstance("SHA-1")
  // ok: pepper.kotlin.weak-digest
  MessageDigest.getInstance("SHA-256")
  // ruleid: pepper.kotlin.ecb-cipher
  Cipher.getInstance("AES/ECB/PKCS5Padding")
  // ok: pepper.kotlin.ecb-cipher
  Cipher.getInstance("AES/GCM/NoPadding")
}

fun appStorage() {
  // ruleid: pepper.kotlin.world-readable-storage
  val unsafe = Context.MODE_WORLD_READABLE
  // ok: pepper.kotlin.world-readable-storage
  val safe = Context.MODE_PRIVATE
}

fun notification(context: Context, intent: android.content.Intent) {
  // ruleid: pepper.kotlin.unsafe-pending-intent
  PendingIntent.getActivity(context, 0, intent, 0)
  // ok: pepper.kotlin.unsafe-pending-intent
  PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
}
