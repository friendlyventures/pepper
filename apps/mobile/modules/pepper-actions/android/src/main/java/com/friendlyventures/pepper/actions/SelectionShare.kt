package com.friendlyventures.pepper.actions

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.AppContext
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val retentionMs = 60 * 60 * 1000L
private const val chunkBytes = 1024 * 1024L
private val sharedName = Regex("[a-z]+-[0-9]+\\.[a-z0-9]+")

internal class SelectionShare {
  private data class Part(val file: File, val mime: String, val size: Long)
  private class Batch(val folder: File) {
    val files = mutableListOf<Part>()
  }
  private val pending = ConcurrentHashMap<String, Batch>()

  fun begin(context: Context): String {
    // Use the existing non-exported FileProvider. Grant read access only to
    // the exact files in this batch, never to the folder or future shares.
    val root = File(context.cacheDir, "clipboard-photos/shares")
    val cutoff = System.currentTimeMillis() - retentionMs
    root.listFiles()?.forEach { if (it.lastModified() < cutoff && !pending.containsKey(it.name)) it.deleteRecursively() }
    val id = UUID.randomUUID().toString()
    val folder = File(root, id)
    check(folder.mkdirs())
    pending[id] = Batch(folder)
    return id
  }

  fun write(id: String, name: String, mime: String, base64: String, offset: Double, size: Double) {
    val batch = checkNotNull(pending[id])
    require(sharedName.matches(name))
    val bytes = Base64.decode(base64, Base64.NO_WRAP)
    val start = offset.toLong()
    val length = if (size == 0.0) bytes.size.toLong() else size.toLong()
    require(start.toDouble() == offset && start in 0 until length)
    if (size == 0.0) {
      require(start == 0L && length <= 4 * chunkBytes)
    } else {
      require(length.toDouble() == size && length <= (1L shl 32) && start % chunkBytes == 0L)
      require(bytes.size.toLong() == minOf(chunkBytes, length - start))
    }
    val file = File(batch.folder, name)
    val part = Part(file, mime, length)
    if (start == 0L) {
      check(file.createNewFile())
      batch.files.add(part)
    } else check(batch.files.lastOrNull() == part && file.isFile)
    RandomAccessFile(file, "rw").use {
      check(it.length() == start)
      it.seek(start)
      it.write(bytes)
    }
  }

  fun abort(id: String) {
    pending.remove(id)?.folder?.deleteRecursively()
  }

  suspend fun present(context: AppContext, id: String, text: String) = withContext(Dispatchers.Main) {
    val app = checkNotNull(context.reactContext)
    val activity = context.currentActivity as ComponentActivity
    check(activity.lifecycle.currentState == Lifecycle.State.RESUMED && !activity.isFinishing)
    val batch = checkNotNull(pending[id])
    check(batch.files.isNotEmpty())
    val uris = batch.files.mapTo(ArrayList()) { (file, _, size) ->
      check(file.isFile && file.canRead() && file.length() == size)
      FileProvider.getUriForFile(app, "${app.packageName}.pepper.clipboard", file)
    }
    val types = batch.files.map { it.mime }.distinct()
    val category = types.first().substringBefore('/')
    val share = Intent(if (uris.size == 1) Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE).apply {
      type = when {
        types.size == 1 -> types.first()
        types.all { it.startsWith("$category/") } -> "$category/*"
        else -> "*/*"
      }
      if (uris.size == 1) putExtra(Intent.EXTRA_STREAM, uris.first())
      else putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
      if (text.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, text)
      clipData = ClipData("Pepper", types.toTypedArray(), ClipData.Item(uris.first())).also { clip ->
        for (index in 1 until uris.size) clip.addItem(ClipData.Item(uris[index]))
      }
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(Intent.createChooser(share, null))
    pending.remove(id)
    // Choosing a destination does not mean it has finished reading. Sweep
    // interrupted exports on the next share as well as after this grace period.
    context.backgroundCoroutineScope.launch(Dispatchers.IO) {
      delay(retentionMs)
      batch.folder.deleteRecursively()
    }
    Unit
  }
}
