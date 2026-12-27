package com.friendlyventures.pepper.actions

import android.app.Dialog
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Typeface
import android.os.Build
import android.os.ParcelFileDescriptor
import android.text.TextUtils
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.AppContext
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext

private const val previewLimit = 16 * 1024 * 1024
private const val readerLifetime = 60 * 60 * 1000L
private val presenting = Mutex()

private val readers = mapOf(
  "epub" to "application/epub+zip",
  "doc" to "application/msword",
  "xls" to "application/vnd.ms-excel",
  "ppt" to "application/vnd.ms-powerpoint",
  "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
)

private fun ComponentActivity.ready() =
  !isFinishing && !isDestroyed && lifecycle.currentState == Lifecycle.State.RESUMED

internal suspend fun previewDocument(context: AppContext, name: String, data: String): Boolean {
  val ext = name.substringAfterLast('.', "").lowercase()
  val isText = ext in listOf("txt", "md", "markdown")
  val limit = if (isText) 1024 * 1024 else previewLimit
  if (data.length !in 1..((limit + 2) / 3 * 4) || !presenting.tryLock()) return false
  try {
    val activity = withContext(Dispatchers.Main) { context.currentActivity as? ComponentActivity } ?: return false
    return withContext(Dispatchers.IO) {
      val bytes = Base64.decode(data, Base64.NO_WRAP)
      require(bytes.size in 1..limit)
      when {
        isText -> {
          val text = bytes.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF")
          require('\u0000' !in text)
          val sections = textSections(text)
          withContext(Dispatchers.Main) {
            activity.ready() && DocumentViewer(activity, name).show(sections)
          }
        }
        // Before API 28 there is no app component factory to keep React Native
        // out of the isolated renderer. Use the system PDF chooser instead.
        ext == "pdf" && Build.VERSION.SDK_INT < 28 ->
          openReader(context, activity, ext, "application/pdf", bytes)
        ext == "pdf" -> {
          val file = File.createTempFile("page-", ".pdf", activity.cacheDir)
          val fd = try {
            file.writeBytes(bytes)
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
          } finally {
            // Only the descriptor survives. No preview file to clean up after a crash.
            file.delete()
          }
          fd.use {
            withContext(Dispatchers.Main) {
              activity.ready() && DocumentViewer(activity, name).show(source = fd)
            }
          }
        }
        else -> {
          val mime = readers[ext] ?: return@withContext false
          openReader(context, activity, ext, mime, bytes)
        }
      }
    }
  } catch (e: CancellationException) {
    throw e
  } catch (_: Exception) {
    return false
  } finally {
    presenting.unlock()
  }
}

// Avoid measuring a megabyte in one TextView. Prefer a natural line break,
// and never split a surrogate pair when a single line fills the whole chunk.
private fun textSections(text: String) = buildList {
  var start = 0
  while (start < text.length) {
    var end = minOf(start + 4096, text.length)
    if (end < text.length) {
      for (i in end downTo start + 2048) {
        if (text[i] == '\n') {
          end = i
          break
        }
      }
      if (text[end].isLowSurrogate()) end--
    }
    add(text.substring(start, end))
    start = if (text.getOrNull(end) == '\n') end + 1 else end
  }
}

private suspend fun openReader(context: AppContext, activity: ComponentActivity, ext: String,
  mime: String, bytes: ByteArray): Boolean {
  val cache = File(activity.cacheDir, "clipboard-photos/readers")
  check(cache.isDirectory || cache.mkdirs())
  val cutoff = System.currentTimeMillis() - readerLifetime
  cache.listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
  // Never interpolate a sender's filename into a path or intent.
  val file = File.createTempFile("document-", "." + ext, cache)
  var handedOff = false
  try {
    val uri = FileProvider.getUriForFile(activity, activity.packageName + ".pepper.clipboard", file)
    val view = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, mime)
      clipData = ClipData.newRawUri("Pepper", uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    if (view.resolveActivity(activity.packageManager) == null) return false
    file.writeBytes(bytes)
    withContext(Dispatchers.Main) {
      if (activity.ready()) {
        activity.startActivity(Intent.createChooser(view, "Open with"))
        handedOff = true
      }
    }
    return handedOff
  } finally {
    // Readers can continue opening the file after the chooser returns.
    if (handedOff) context.backgroundCoroutineScope.launch(Dispatchers.IO) {
      delay(readerLifetime)
      file.delete()
    } else file.delete()
  }
}

private class DocumentViewer(private val activity: ComponentActivity, name: String) : DefaultLifecycleObserver {
  private val dark = activity.resources.configuration.uiMode and
    Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
  private val ink = activity.getColor(if (dark) R.color.pepper_menu_text_dark else R.color.pepper_menu_text_light)
  private val accent = activity.getColor(if (dark) R.color.pepper_menu_primary_dark else R.color.pepper_menu_primary_light)
  private val dialog = Dialog(activity, if (dark) android.R.style.Theme_Material_NoActionBar
    else android.R.style.Theme_Material_Light_NoActionBar)
  private val result = CompletableDeferred<Boolean>()
  private val column = LinearLayout(activity)
  private val dp = activity.resources.displayMetrics.density

  private fun button(title: String, click: () -> Unit) = Button(activity, null, android.R.attr.borderlessButtonStyle).apply {
    text = title
    isAllCaps = false
    setTextColor(accent)
    setOnClickListener { click() }
  }

  init {
    column.orientation = LinearLayout.VERTICAL
    column.setBackgroundColor(activity.getColor(if (dark) R.color.pepper_menu_background_dark
      else R.color.pepper_menu_background_light))
    ViewCompat.setOnApplyWindowInsetsListener(column) { v, insets ->
      val edge = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      v.setPadding(edge.left, edge.top, edge.right, edge.bottom)
      insets
    }
    column.addView(LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      addView(TextView(activity).apply {
        text = name
        textSize = 17f
        setTypeface(null, Typeface.BOLD)
        setTextColor(ink)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.MIDDLE
        setPaddingRelative((16 * dp).toInt(), 0, 0, 0)
      }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
      addView(button("Done") { dialog.dismiss() })
    }, MATCH_PARENT, WRAP_CONTENT)
    dialog.setContentView(column)
    dialog.setOnDismissListener { result.complete(true) }
  }

  override fun onDestroy(owner: LifecycleOwner) {
    dialog.dismiss()
    result.complete(true)
  }

  suspend fun show(sections: List<String>? = null, source: ParcelFileDescriptor? = null): Boolean {
    activity.lifecycle.addObserver(this)
    try {
      dialog.show()
      if (sections != null) {
        showText(sections)
        return result.await()
      }
      val renderer = PdfConnection()
      return renderer.show(activity) { showPdf(renderer, checkNotNull(source)) }
    } finally {
      dialog.dismiss()
      activity.lifecycle.removeObserver(this)
    }
  }

  private fun showText(sections: List<String>) {
    val padding = (16 * dp).toInt()
    column.addView(ListView(activity).apply {
      isVerticalScrollBarEnabled = false
      divider = null
      setPadding(padding, padding, padding, padding)
      adapter = object : ArrayAdapter<String>(activity, 0, sections) {
        override fun isEnabled(position: Int) = false
        override fun areAllItemsEnabled() = false
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
          (convertView as? TextView ?: TextView(activity).apply {
            setTextColor(ink)
            textSize = 17f
            setLineSpacing(0f, 1.22f)
            setTextIsSelectable(true)
            isVerticalScrollBarEnabled = false
          }).apply { text = sections[position] }
      }
    }, MATCH_PARENT, MATCH_PARENT)
  }

  private suspend fun showPdf(renderer: PdfConnection, source: ParcelFileDescriptor) = coroutineScope {
    val image = ImageView(activity)
    val loading = ProgressBar(activity)
    column.addView(FrameLayout(activity).apply {
      addView(image, MATCH_PARENT, MATCH_PARENT)
      addView(loading, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
    }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
    val pages = TextView(activity).apply {
      setTextColor(ink)
      gravity = Gravity.CENTER
      accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    var current = -1
    lateinit var next: Button
    lateinit var previous: Button
    fun load(page: Int) {
      previous.isEnabled = false
      next.isEnabled = false
      loading.visibility = View.VISIBLE
      launch {
        val reply = try {
          renderer.render(page, if (current == -1) source else null)
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          null
        }
        val bitmap = reply?.obj as? Bitmap
        if (reply == null || bitmap == null) {
          result.complete(false)
          return@launch
        }
        current = page
        loading.visibility = View.GONE
        image.setImageBitmap(bitmap)
        pages.text = (page + 1).toString() + " / " + reply.arg1
        image.contentDescription = "Page " + pages.text
        previous.isEnabled = page > 0
        next.isEnabled = page + 1 < reply.arg1
        previous.alpha = if (previous.isEnabled) 1f else 0.35f
        next.alpha = if (next.isEnabled) 1f else 0.35f
      }
    }
    previous = button("Previous") { load(current - 1) }
    next = button("Next") { load(current + 1) }
    column.addView(LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      addView(previous)
      addView(pages, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
      addView(next)
    }, MATCH_PARENT, WRAP_CONTENT)
    load(0)
    try {
      result.await()
    } finally {
      coroutineContext.job.cancelChildren()
      image.setImageDrawable(null)
    }
  }
}
