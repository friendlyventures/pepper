package com.friendlyventures.pepper.actions

import android.app.Application
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import androidx.activity.ComponentActivity
import androidx.annotation.RequiresApi
import androidx.core.app.AppComponentFactory
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.roundToInt

// The isolated process must not boot React Native, Expo Updates, or the
// account database. All normal application components retain AndroidX behavior.
@RequiresApi(28)
class DocumentComponentFactory : AppComponentFactory() {
  override fun instantiateApplicationCompat(cl: ClassLoader, className: String): Application =
    if (Application.getProcessName().endsWith(":pdf")) Application()
    else super.instantiateApplicationCompat(cl, className)
}

// The renderer runs under an isolated UID without access to Pepper's storage
// or network. It receives one read-only descriptor, never a filename or URI.
class DocumentRenderer : Service() {
  private val thread = HandlerThread("PDF preview")
  private lateinit var request: Handler
  private var pdf: PdfRenderer? = null

  override fun onCreate() {
    super.onCreate()
    thread.start()
    request = Handler(thread.looper) { message ->
      val reply = Message.obtain()
      try {
        (message.obj as? ParcelFileDescriptor)?.let { source ->
          try {
            pdf?.close()
            pdf = PdfRenderer(source) // Takes ownership on success.
          } catch (e: Exception) {
            source.close()
            throw e
          }
        }
        val renderer = checkNotNull(pdf)
        reply.obj = renderer.openPage(message.arg1).use { page ->
          val scale = 1920.0 / maxOf(page.width, page.height)
          require(page.width > 0 && page.height > 0)
          val image = Bitmap.createBitmap(
            (page.width * scale).roundToInt().coerceAtLeast(1),
            (page.height * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
          image.eraseColor(Color.WHITE)
          page.render(image, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          image
        }
        reply.arg1 = renderer.pageCount
      } catch (_: Exception) {
        // Password protected or malformed. Return an empty result for Save.
      }
      try {
        message.replyTo.send(reply)
      } catch (_: RemoteException) {
        // The viewer has already been closed.
      } finally {
        (reply.obj as? Bitmap)?.recycle()
      }
      true
    }
  }

  override fun onBind(intent: Intent): IBinder = Messenger(request).binder

  override fun onDestroy() {
    request.post { pdf?.close() }
    thread.quitSafely()
    super.onDestroy()
  }
}

// One outstanding page at a time. A crash or timeout only closes this preview.
internal class PdfConnection : ServiceConnection {
  private val service = CompletableDeferred<Messenger>()
  private var pending: CompletableDeferred<Message?>? = null
  private val callback = Messenger(Handler(Looper.getMainLooper()) { result ->
    pending?.complete(Message.obtain(result))
    true
  })

  override fun onServiceConnected(name: ComponentName, binder: IBinder) {
    service.complete(Messenger(binder))
  }

  override fun onServiceDisconnected(name: ComponentName) {
    pending?.complete(null)
  }

  suspend fun render(page: Int, source: ParcelFileDescriptor?): Message? = withTimeoutOrNull(12_000) {
    val result = CompletableDeferred<Message?>()
    pending = result
    try {
      service.await().send(Message.obtain().apply {
        arg1 = page
        obj = source
        replyTo = this@PdfConnection.callback
      })
      result.await()
    } finally {
      pending = null
    }
  }

  suspend fun show(activity: ComponentActivity, viewer: suspend () -> Boolean): Boolean {
    val intent = Intent(activity, DocumentRenderer::class.java)
    try {
      if (!activity.bindService(intent, this, Context.BIND_AUTO_CREATE)) return false
      return viewer()
    } finally {
      activity.unbindService(this)
    }
  }
}
