package com.friendlyventures.pepper.actions

import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import expo.modules.kotlin.AppContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun savePhoto(context: AppContext, jpeg: String) = withContext(Dispatchers.IO) {
  val bytes = Base64.decode(jpeg, Base64.NO_WRAP)
  val resolver = checkNotNull(context.reactContext).contentResolver
  val png = jpeg.startsWith("iVBORw0KGgo")
  val mime = if (png) "image/png" else "image/jpeg"
  val name = "Pepper-${System.currentTimeMillis()}." + if (png) "png" else "jpg"
  fun write(uri: Uri) = checkNotNull(resolver.openOutputStream(uri)).use { it.write(bytes) }

  // Older Android versions require broad storage access for MediaStore writes.
  // Let the user grant access to just the destination file instead.
  if (Build.VERSION.SDK_INT < 29) {
    val uri = withContext(Dispatchers.Main) {
      val activity = context.currentActivity as ComponentActivity
      val result = CompletableDeferred<Uri?>()
      val launcher = activity.activityResultRegistry.register(name, CreateDocument(mime)) {
        result.complete(it)
      }
      try {
        launcher.launch(name)
        result.await()
      } finally {
        launcher.unregister()
      }
    } ?: return@withContext "cancelled"
    write(uri)
    return@withContext "saved"
  }

  val values = ContentValues().apply {
    put(MediaStore.Images.Media.DISPLAY_NAME, name)
    put(MediaStore.Images.Media.MIME_TYPE, mime)
    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Pepper")
    put(MediaStore.Images.Media.IS_PENDING, 1)
  }
  val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
  try {
    write(uri)
    values.clear()
    values.put(MediaStore.Images.Media.IS_PENDING, 0)
    check(resolver.update(uri, values, null, null) == 1)
    "saved"
  } catch (error: Exception) {
    resolver.delete(uri, null, null)
    throw error
  }
}
