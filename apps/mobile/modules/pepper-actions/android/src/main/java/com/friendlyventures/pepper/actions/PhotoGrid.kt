package com.friendlyventures.pepper.actions

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.ext.SdkExtensions
import android.util.Base64
import android.util.Size
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.ViewConfiguration
import android.widget.photopicker.EmbeddedPhotoPickerClient
import android.widget.photopicker.EmbeddedPhotoPickerFeatureInfo
import android.widget.photopicker.EmbeddedPhotoPickerProviderFactory
import android.widget.photopicker.EmbeddedPhotoPickerSession
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.annotation.RequiresApi
import androidx.annotation.RequiresExtension
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

class PhotoGrid(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPhoto by EventDispatcher()
  private var single: ActivityResultLauncher<PickVisualMediaRequest>? = null
  private var multiple: ActivityResultLauncher<PickVisualMediaRequest>? = null
  private class Pick(val inline: Boolean) {
    val id = UUID.randomUUID().toString()
    var job: Job? = null
  }
  private val selections = mutableMapOf<Uri, Pick>()
  private val revoking = mutableMapOf<Uri, String>()
  private val decoders = Semaphore(2)
  private var revoke: ((List<Uri>) -> Unit)? = null
  private var resizeGrid: ((Boolean) -> Unit)? = null
  var gridExpanded = false
    set(value) {
      field = value
      resizeGrid?.invoke(value)
    }
  var capacity = 6
  var closing = false
    set(value) {
      field = value
      // Hand input back to the editor without tearing down the live grid
      // while the keyboard animates over it.
      if (value) clearFocus()
    }
  var videos = false
  override val shouldUseAndroidLayout = true
  var expand = 0
    set(value) {
      if (value != field && value > 0) openLibrary()
      field = value
    }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val activity = appContext.currentActivity as? ComponentActivity ?: return
    val registry = activity.activityResultRegistry
    single = registry.register("photo-$id", PickVisualMedia()) { uri ->
      if (uri != null) picked(listOf(uri))
      onPhoto(mapOf("state" to "libraryClosed"))
    }
    multiple = registry.register("photos-$id", PickMultipleVisualMedia(6)) { uris ->
      if (uris.isNotEmpty()) picked(uris)
      onPhoto(mapOf("state" to "libraryClosed"))
    }
    if (Build.VERSION.SDK_INT >= 34 && SdkExtensions.getExtensionVersion(34) >= 15) {
      val grid = InlinePicker(activity, { videos }, { capacity }, ::grant, ::deselect,
        { onPhoto(mapOf("state" to "done")) },
        { onPhoto(mapOf("state" to if (it) "expandGrid" else "collapseGrid")) }, ::showActions)
      revoke = grid::revoke
      resizeGrid = grid::setExpanded
      grid.setExpanded(gridExpanded)
      addView(grid, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
    } else {
      showActions()
    }
  }

  // Keep the launcher mounted for the Photos action. Opening the system
  // picker here would cover File and Voice, including after an inline error.
  private fun showActions() {
    post {
      if (!isAttachedToWindow) return@post
      revoke = null
      resizeGrid = null
      removeAllViews()
      onPhoto(mapOf("state" to "standalone"))
    }
  }

  private fun openLibrary() {
    val remaining = capacity - selections.size
    if (closing || remaining <= 0 || single == null || multiple == null) {
      onPhoto(mapOf("state" to "libraryClosed"))
      return
    }
    try {
      val request = PickVisualMediaRequest.Builder()
        .setMediaType(if (videos) PickVisualMedia.ImageAndVideo else PickVisualMedia.ImageOnly)
      if (remaining == 1) single?.launch(request.build())
      else multiple?.launch(request.setMaxItems(remaining).setOrderedSelection(true).build())
    } catch (_: android.content.ActivityNotFoundException) {
      onPhoto(mapOf("state" to "libraryClosed"))
      onPhoto(mapOf("state" to "error"))
    }
  }

  private fun picked(uris: List<Uri>) {
    // ACTION_OPEN_DOCUMENT on older devices can ignore the requested limit.
    val added = uris.distinct().filterNot(selections::containsKey)
    if (added.size > capacity - selections.size) {
      onPhoto(mapOf("state" to "error"))
      return
    }
    added.forEach { select(it, false) }
    onPhoto(mapOf("state" to "done"))
  }

  private fun grant(uri: Uri) {
    revoking.remove(uri)
    // Android can deliver new grants just before revocations for the
    // same batch. Let those removals free their slots first when full.
    if (selections.size < capacity) select(uri, true)
    else postOnAnimation { if (hasGrant(uri)) select(uri, true) }
  }

  private fun hasGrant(uri: Uri) = context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
    Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED

  private fun select(uri: Uri, inline: Boolean) {
    if (!isAttachedToWindow || closing || uri in selections) return
    if (selections.size >= capacity) {
      if (inline) revoke?.invoke(listOf(uri))
      return
    }
    val pick = Pick(inline)
    selections[uri] = pick
    onPhoto(mapOf("state" to "picking", "id" to pick.id))
    val allowVideo = videos
    pick.job = appContext.mainQueue.launch {
      // A provider thumbnail can be ready long before the full image or
      // transcode. Never wait for it before starting the real attachment.
      val preview = launch {
        val thumbnail = withContext(Dispatchers.IO) { thumbnail(uri) }
        if (thumbnail != null && selections[uri] === pick) {
          onPhoto(mapOf("state" to "thumbnail", "id" to pick.id, "uri" to thumbnail))
        }
      }
      var prepared: Map<String, Any>? = null
      try {
        val error = decoders.withPermit {
          withContext(Dispatchers.IO) {
            prepared = MediaAttachment.prepare(context, uri, allowVideo, draft = true, library = true)
            val type = if (prepared == null) runCatching { context.contentResolver.getType(uri) }.getOrNull() else null
            if (type?.startsWith("video/") == true || type == "image/gif") "videoError" else "error"
          }
        }
        preview.cancel()
        if (selections[uri] !== pick) return@launch
        val photo = prepared
        if (photo == null) {
          selections.remove(uri)
          if (inline) revoke?.invoke(listOf(uri))
          onPhoto(mapOf("state" to error, "id" to pick.id))
        } else {
          onPhoto(mapOf("state" to "selected", "id" to pick.id, "photo" to photo))
          prepared = null // the composer owns the private source
        }
      } finally {
        prepared?.let(DraftExports::discard)
      }
    }
  }

  private fun thumbnail(uri: Uri): String? {
    if (Build.VERSION.SDK_INT < 29 || uri.authority != "media") return null
    return try {
      val bitmap = context.contentResolver.loadThumbnail(uri, Size(240, 240), null)
      val bytes = ByteArrayOutputStream()
      try {
        val format = if (bitmap.hasAlpha()) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
        if (!bitmap.compress(format, 80, bytes)) return null
        val prefix = if (bitmap.hasAlpha()) "data:image/png;base64," else "data:image/jpeg;base64,"
        prefix + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
      } finally { bitmap.recycle() }
    } catch (_: Exception) { null }
  }

  private fun deselect(uri: Uri) {
    revoking.remove(uri)
    val pick = selections.remove(uri) ?: return
    pick.job?.cancel()
    onPhoto(mapOf("state" to "removed", "id" to pick.id))
  }

  // Only explicit removals are authoritative. React can still be rendering
  // a previous selection when another tap reaches the native picker.
  fun removePicks(ids: List<String>) {
    val removed = selections.filterValues { it.id in ids }
    removed.forEach { (uri, pick) ->
      selections.remove(uri)
      pick.job?.cancel()
    }
    val inline = removed.filterValues { it.inline }.mapValues { it.value.id }
    if (inline.isEmpty() || closing) return
    revoking.putAll(inline)
    revoke?.invoke(inline.keys.toList())
    // Android 16's picker debounces changes for 400 ms. An immediate
    // re-tap can cancel the revocation without generating either callback,
    // leaving a checkmark for a photo the user removed from the composer.
    // Retry that removal once, never across a fresh grant or another pick.
    postDelayed({
      val stale = inline.filter { (uri, id) ->
        revoking.remove(uri, id) && uri !in selections && hasGrant(uri)
      }
      if (!closing && stale.isNotEmpty()) revoke?.invoke(stale.keys.toList())
    }, 800)
  }

  override fun onDetachedFromWindow() {
    single?.unregister()
    multiple?.unregister()
    single = null
    multiple = null
    revoke = null
    resizeGrid = null
    revoking.clear()
    selections.values.forEach { it.job?.cancel() }
    selections.clear()
    removeAllViews()
    super.onDetachedFromWindow()
  }
}

// Keep all optional SDK classes out of PhotoGrid on older Android releases.
@RequiresApi(34)
@RequiresExtension(extension = 34, version = 15)
private class InlinePicker(
  context: Context,
  private val videos: () -> Boolean,
  private val capacity: () -> Int,
  private val select: (Uri) -> Unit,
  private val deselect: (Uri) -> Unit,
  private val done: () -> Unit,
  private val onExpanded: (Boolean) -> Unit,
  private val fallback: () -> Unit,
) : SurfaceView(context), EmbeddedPhotoPickerClient {
  private var session: EmbeddedPhotoPickerSession? = null
  private var opening = false
  private var expanded = false
  private var startY: Float? = null
  private val slop = ViewConfiguration.get(context).scaledTouchSlop

  init {
    setZOrderOnTop(true)
  }

  // The OS owns taps and scrolling. A collapsed picker hands an upward
  // drag to its host, and an expanded picker hands back pull-down at top.
  @Suppress("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> startY = event.rawY
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> startY = null
      MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> {
        val distance = (startY ?: return true) - event.rawY
        if (event.actionMasked == MotionEvent.ACTION_UP) startY = null
        if (session != null && (if (expanded) -distance else distance) > slop) {
          startY = null
          onExpanded(!expanded)
        }
      }
    }
    return true
  }

  fun setExpanded(value: Boolean) {
    if (expanded == value) return
    expanded = value
    try {
      session?.notifyPhotoPickerExpanded(value)
    } catch (_: RuntimeException) {
      fallback()
    }
  }

  @Suppress("DEPRECATION")
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    if (width <= 0 || height <= 0 || opening) return
    if (session != null) {
      try {
        if (changed) session?.notifyResized(width, height)
      } catch (_: RuntimeException) {
        fallback()
      }
      return
    }
    opening = true
    val token = hostToken ?: return fallback()
    try {
      val types = if (videos()) listOf("image/*", "video/*") else listOf("image/*")
      val count = capacity().coerceAtLeast(1)
      val info = EmbeddedPhotoPickerFeatureInfo.Builder()
        .setMaxSelectionLimit(count).setOrderedSelection(count > 1).setMimeTypes(types).build()
      EmbeddedPhotoPickerProviderFactory.create(context).openSession(
        token, display.displayId, width, height, info, context.mainExecutor, this
      )
    } catch (_: RuntimeException) {
      fallback()
    }
  }

  override fun onSessionOpened(session: EmbeddedPhotoPickerSession) {
    if (!isAttachedToWindow) return session.close()
    this.session = session
    opening = false
    setChildSurfacePackage(session.surfacePackage)
    try {
      if (expanded) session.notifyPhotoPickerExpanded(true)
      if (width > 0 && height > 0) session.notifyResized(width, height)
    } catch (_: RuntimeException) {
      fallback()
    }
  }

  fun revoke(uris: List<Uri>) {
    try {
      session?.requestRevokeUriPermission(uris)
    } catch (_: RuntimeException) {
      fallback()
    }
  }

  override fun onSessionError(cause: Throwable) { if (isAttachedToWindow) fallback() }
  override fun onUriPermissionGranted(uris: List<Uri>) { if (isAttachedToWindow) uris.forEach(select) }
  override fun onUriPermissionRevoked(uris: List<Uri>) { if (isAttachedToWindow) uris.forEach(deselect) }
  override fun onSelectionComplete() { if (isAttachedToWindow) done() }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    session?.notifyConfigurationChanged(newConfig)
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    session?.notifyVisibilityChanged(visibility == VISIBLE)
  }

  override fun onDetachedFromWindow() {
    session?.close()
    session = null
    super.onDetachedFromWindow()
  }
}
