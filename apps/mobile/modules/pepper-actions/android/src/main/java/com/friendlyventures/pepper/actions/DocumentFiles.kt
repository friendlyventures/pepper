package com.friendlyventures.pepper.actions

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.system.Os
import android.system.OsConstants
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import expo.modules.kotlin.AppContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.concurrent.ConcurrentHashMap
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val LIMIT = 4 * 1024 * 1024

private suspend fun <I> document(context: AppContext, contract: ActivityResultContract<I, Uri?>, input: I) =
  withContext(Dispatchers.Main) {
    val activity = context.currentActivity as ComponentActivity
    val result = CompletableDeferred<Uri?>()
    val launcher = activity.activityResultRegistry.register(UUID.randomUUID().toString(), contract) { result.complete(it) }
    try {
      launcher.launch(input)
      result.await()?.also { require(it.scheme == ContentResolver.SCHEME_CONTENT) }
    } finally {
      launcher.unregister()
    }
  }

internal suspend fun pickFile(context: AppContext, originals: Boolean = false) = withContext(Dispatchers.IO) {
  val uri = document(context, OpenDocument(), arrayOf("*/*")) ?: return@withContext null
  grantedFileType(checkNotNull(context.reactContext), uri)
  readDocument(context, uri, originals)
}

// Treat the grant as an opaque stream. Never resolve the URI or provider name
// to a local path, even when the provider is backed by the filesystem.
internal fun grantedFileType(context: Context, uri: Uri): String? {
  require(uri.scheme == ContentResolver.SCHEME_CONTENT && !uri.authority.isNullOrBlank())
  require(context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
    Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED)
  val type = context.contentResolver.getType(uri)
  when (shareMime(type)) {
    android.provider.DocumentsContract.Document.MIME_TYPE_DIR, "inode/directory", "inode/symlink" ->
      throw IllegalArgumentException("Choose a file.")
  }
  return type
}

// Called on IO with a picker URI or an explicitly granted share stream.
internal fun readDocument(context: AppContext, uri: Uri, originals: Boolean, active: () -> Boolean = { true }): Map<String, Any> {
  val resolver = checkNotNull(context.reactContext).contentResolver
  val cols = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
  val name = resolver.query(uri, cols, null, null, null)?.use {
    if (!it.moveToFirst()) return@use null
    val size = it.getColumnIndex(OpenableColumns.SIZE)
    if (size >= 0 && !it.isNull(size)) require(it.getLong(size) <= if (originals) MAX_ORIGINAL else LIMIT.toLong())
    val column = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
    if (column >= 0) it.getString(column)?.substringAfterLast('/')?.substringAfterLast('\\') else null
  } ?: "File"
  val source = checkNotNull(resolver.openInputStream(uri))
  return copyDocument(source, name, originals, active) { newUpload(context) }
}

// Provider sizes can be missing or stale. Enforce limits while reading and
// keep ownership of the private copy until both streams close successfully.
internal fun copyDocument(
  source: InputStream, name: String, originals: Boolean, active: () -> Boolean, newFile: () -> File
): Map<String, Any> {
  var staged: File? = null
  try {
    source.use {
      val small = ByteArrayOutputStream()
      val buffer = ByteArray(64 * 1024)
      while (true) {
        check(active())
        val count = source.read(buffer)
        if (count < 0) break
        require(count > 0)
        if (small.size() + count <= LIMIT) {
          small.write(buffer, 0, count)
          continue
        }
        require(originals)
        val file = newFile()
        check(file.createNewFile())
        staged = file
        var total = (small.size() + count).toLong()
        file.outputStream().buffered().use { sink ->
          small.writeTo(sink)
          sink.write(buffer, 0, count)
          while (true) {
            check(active())
            val length = source.read(buffer)
            if (length < 0) break
            total += length
            require(length > 0 && total <= MAX_ORIGINAL)
            sink.write(buffer, 0, length)
          }
        }
        return mapOf("name" to name, "size" to total, "jpeg" to "", "localFileId" to file.name)
      }
      require(small.size() > 0)
      return mapOf("name" to name, "size" to small.size(), "jpeg" to Base64.encodeToString(small.toByteArray(), Base64.NO_WRAP))
    }
  } catch (error: Throwable) {
    staged?.delete()
    throw error
  }
}

internal suspend fun saveAttachment(context: AppContext, name: String, jpeg: String) = withContext(Dispatchers.IO) {
  val data = Base64.decode(jpeg, Base64.NO_WRAP)
  require(data.size in 1..LIMIT)
  val uri = document(context, CreateDocument("application/octet-stream"), name) ?: return@withContext
  val resolver = checkNotNull(context.reactContext).contentResolver
  checkNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(data) }
}

private const val CHUNK = 1024 * 1024
internal const val MAX_ORIGINAL = 1L shl 32

// Only an opaque UUID crosses the bridge. Upload snapshots survive relaunch
// and must never be evicted as cache or included in an Android backup.
private val uploadId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")

private fun original(context: AppContext, id: String): File {
  require(uploadId.matches(id))
  val directory = File(checkNotNull(context.reactContext).noBackupFilesDir, "outgoing")
  check(directory.isDirectory || directory.mkdir())
  return File(directory, id)
}

// A reload can replace a JS mailbox without restarting the Android process.
// Close the startup reconciliation window before the first new file is staged.
private var canPrune = true

@Synchronized
internal fun newUpload(context: AppContext): File {
  canPrune = false
  return original(context, UUID.randomUUID().toString())
}

@Synchronized
internal fun pruneLarge(context: AppContext, keep: List<String>) {
  if (!canPrune) return
  canPrune = false
  if (!keep.all(uploadId::matches)) return
  val referenced = keep.toHashSet()
  val directory = File(checkNotNull(context.reactContext).noBackupFilesDir, "outgoing")
  if (!directory.exists() || !OsConstants.S_ISDIR(Os.lstat(directory.path).st_mode)) return
  directory.listFiles()?.forEach { file ->
    if (file.name !in referenced && uploadId.matches(file.name) &&
        OsConstants.S_ISREG(Os.lstat(file.path).st_mode)) check(file.delete() || !file.exists())
  }
}

private fun Double.exact(): Long = toLong().also { require(this == it.toDouble()) }

internal fun readLarge(context: AppContext, id: String, offset: Double, length: Double): String {
  val start = offset.exact()
  val count = length.exact()
  require(start in 0 until MAX_ORIGINAL && start % CHUNK == 0L && count in 1..CHUNK.toLong())
  val file = original(context, id)
  require(file.isFile)
  val bytes = ByteArray(count.toInt())
  RandomAccessFile(file, "r").use {
    require(it.length() <= MAX_ORIGINAL && count == minOf(CHUNK.toLong(), it.length() - start))
    it.seek(start)
    it.readFully(bytes)
  }
  return Base64.encodeToString(bytes, Base64.NO_WRAP)
}

internal fun releaseLarge(context: AppContext, id: String) {
  val file = original(context, id)
  check(!file.exists() || file.delete())
}

// Download into private storage. A canceled or truncated transfer must not
// appear as a finished document in the user's chosen provider.
internal class DocumentDownloads {
  private data class Download(val name: String, val file: File, val size: Long)
  private val pending = ConcurrentHashMap<String, Download>()

  fun begin(context: AppContext, name: String, size: Double): String {
    val length = size.exact()
    require(length in (LIMIT + 1L)..MAX_ORIGINAL)
    require(name.isNotBlank() && name != "." && name != ".." && name.none { it == '/' || it == '\\' || it.isISOControl() })
    val id = UUID.randomUUID().toString()
    val file = File(checkNotNull(context.reactContext).cacheDir, "download-$id")
    check(file.createNewFile())
    pending[id] = Download(name, file, length)
    return id
  }

  fun write(id: String, offset: Double, data: String) {
    val item = checkNotNull(pending[id])
    val start = offset.exact()
    require(start in 0 until item.size && start % CHUNK == 0L && data.length in 1..((CHUNK + 2) / 3 * 4))
    val bytes = Base64.decode(data, Base64.NO_WRAP)
    require(bytes.size.toLong() == minOf(CHUNK.toLong(), item.size - start))
    synchronized(item) {
      check(pending[id] === item && item.file.isFile && item.file.length() == start)
      item.file.appendBytes(bytes)
    }
  }

  fun abort(id: String) {
    pending.remove(id)?.let { synchronized(it) { it.file.delete() } }
  }

  suspend fun finish(context: AppContext, id: String) = withContext(Dispatchers.IO) {
    val item = checkNotNull(pending.remove(id))
    try {
      synchronized(item) { check(item.file.length() == item.size) }
      val uri = document(context, CreateDocument("application/octet-stream"), item.name) ?: return@withContext
      val resolver = checkNotNull(context.reactContext).contentResolver
      try {
        checkNotNull(resolver.openOutputStream(uri, "wt")).use { sink ->
          item.file.inputStream().use { check(it.copyTo(sink, 64 * 1024) == item.size) }
        }
      } catch (error: Throwable) {
        runCatching { android.provider.DocumentsContract.deleteDocument(resolver, uri) }
        throw error
      }
    } finally {
      item.file.delete()
    }
  }

  fun clear() {
    pending.keys.toList().forEach(::abort)
  }
}
