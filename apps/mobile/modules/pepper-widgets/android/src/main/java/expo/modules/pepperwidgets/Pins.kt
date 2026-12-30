package expo.modules.pepperwidgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File

internal data class Pin(val key: String, val name: String, val initials: String, val color: Int, val photo: Bitmap?)

internal object Pins {
  private val token = Regex("[a-f0-9]{64}")
  private const val edge = 144

  private fun store(context: Context) = AtomicFile(File(context.noBackupFilesDir, "widget-pins"))

  // Do not retain the original photo. Bound decode work even for a malformed, highly
  // compressed image and deliver only the circular thumbnail through RemoteViews.
  private fun thumbnail(encoded: String): String? {
    if (encoded.isEmpty() || encoded.length > 1024 * 1024) return null
    val bytes = try {
      Base64.decode(encoded, Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      return null
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    val longest = maxOf(options.outWidth, options.outHeight)
    if (longest !in 1..8192) return null
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    while (longest / options.inSampleSize > 2 * edge) {
      options.inSampleSize *= 2
    }
    val source = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    val result = Bitmap.createBitmap(edge, edge, Bitmap.Config.ARGB_8888)
    val scale = edge.toFloat() / minOf(source.width, source.height)
    val brush = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
      shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
        setLocalMatrix(Matrix().apply {
          setScale(scale, scale)
          postTranslate((edge - scale * source.width) / 2, (edge - scale * source.height) / 2)
        })
      }
    }
    Canvas(result).drawCircle(edge / 2f, edge / 2f, edge / 2f, brush)
    val output = ByteArrayOutputStream()
    if (!result.compress(Bitmap.CompressFormat.PNG, 100, output)) return null
    return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
  }

  private fun compact(snapshot: String): ByteArray {
    val pins = JSONObject(snapshot).getJSONArray("pins")
    val result = JSONArray()
    for (i in 0 until minOf(pins.length(), 4)) {
      val pin = pins.getJSONObject(i)
      val key = pin.getString("key")
      if (!token.matches(key)) continue
      result.put(JSONObject()
        .put("key", key)
        .put("name", pin.getString("name").take(80))
        .put("initials", pin.getString("initials").take(12))
        .put("color", pin.getInt("color").coerceIn(0, 3))
        .put("photo", thumbnail(pin.optString("photo"))))
    }
    return result.toString().toByteArray()
  }

  // AtomicFile.delete() does not signal failure. Do not republish the previous
  // roster if a write or cleanup fails, even on a subsequent resize.
  private var blocked = false

  private fun clear(file: AtomicFile) {
    file.delete()
    check(listOf("", ".bak", ".new").none { File(file.baseFile.path + it).exists() }) {
      "Unable to remove the widget snapshot"
    }
  }

  // A launcher resize can race a roster change or logout. Hold the same lock
  // through publication so old views cannot replace the newly cleared state.
  @Synchronized
  fun replace(context: Context, snapshot: String) {
    val file = store(context)
    blocked = true
    try {
      if (snapshot.isEmpty()) {
        clear(file)
      } else {
        val data = compact(snapshot)
        val output = file.startWrite()
        try {
          output.write(data)
          file.finishWrite(output)
        } catch (error: Exception) {
          file.failWrite(output)
          throw error
        }
        check(file.readFully().contentEquals(data)) { "Unable to update the widget snapshot" }
        blocked = false
      }
    } catch (error: Exception) {
      clear(file)
      throw error
    } finally {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, PinnedWidget::class.java))
      if (ids.isNotEmpty()) PinnedWidget().onUpdate(context, manager, ids)
    }
  }

  @Synchronized
  fun display(context: Context, render: (List<Pin>) -> Unit) {
    if (blocked) return render(emptyList())
    val pins = try {
      val data = JSONArray(store(context).readFully().decodeToString())
      List(data.length()) { i ->
        val item = data.getJSONObject(i)
        val photo = item.optString("photo").takeIf { it.isNotEmpty() }?.let {
          val bytes = Base64.decode(it, Base64.NO_WRAP)
          BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }
        Pin(item.getString("key"), item.getString("name"), item.getString("initials"), item.getInt("color"), photo)
      }
    } catch (_: Exception) {
      emptyList()
    }
    render(pins)
  }
}
