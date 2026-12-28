package com.friendlyventures.pepper.actions

import android.content.ClipData
import android.content.ClipboardManager
import android.net.Uri
import android.util.Base64
import androidx.core.content.FileProvider
import expo.modules.kotlin.AppContext
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PhotoClipboardProvider : FileProvider()

// Preserve looping on paste back into Pepper while advertising a normal MP4.
private const val loopPrefix = "loop-"
internal fun isCopiedLoop(packageName: String, uri: Uri) =
  uri.authority == "$packageName.pepper.clipboard" && uri.lastPathSegment?.startsWith(loopPrefix) == true

internal suspend fun copyMedia(context: AppContext, base64: String, kind: String) = withContext(Dispatchers.IO) {
  val app = checkNotNull(context.reactContext)
  val directory = File(app.cacheDir, "clipboard-photos").apply { mkdirs() }
  // Use a fresh URI for each copy so a previous grant cannot read a later file.
  // FileProvider infers the clipboard MIME type from the extension.
  val video = kind != "photo"
  val extension = if (video) ".mp4" else if (base64.startsWith("iVBORw0KGgo")) ".png" else ".jpg"
  val file = File.createTempFile(if (kind == "gif") loopPrefix else "media-", extension, directory)
  try {
    if (kind == "video" && base64.startsWith("pepper-video:")) {
      val name = base64.removePrefix("pepper-video:")
      require(Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}[.]mp4").matches(name))
      val source = File(app.cacheDir.canonicalFile, "transcript-clips/$name")
      require(source.canonicalFile == source && source.isFile)
      val size = source.length()
      require(size in 4194305L..MAX_ORIGINAL)
      check(file.usableSpace > size + 64L * 1024 * 1024)
      source.inputStream().use { input -> DraftExports.copySnapshot(input, file, size) }
      check(file.length() == size)
    } else {
      val bytes = Base64.decode(base64, Base64.NO_WRAP)
      require(bytes.isNotEmpty())
      file.writeBytes(bytes)
    }
    val uri = FileProvider.getUriForFile(app, "${app.packageName}.pepper.clipboard", file)
    val clip = ClipData.newUri(app.contentResolver, if (video) "Video" else "Photo", uri)
    withContext(Dispatchers.Main) {
      app.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    }
  } catch (error: Exception) {
    file.delete()
    throw error
  }
  // Let an in-flight paste finish, but don't keep an archive of copied media.
  val cutoff = System.currentTimeMillis() - 60_000
  directory.listFiles()?.forEach { if (it != file && it.lastModified() < cutoff) it.delete() }
  Unit
}
