package com.friendlyventures.pepper.actions

import android.content.ContentResolver
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import java.lang.ref.WeakReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// AppCompatEditText delivers both explicit paste and keyboard image commits.
internal class ImagePaste(
  input: EditText,
  scope: CoroutineScope,
  pastedText: (String) -> Unit,
  emit: (List<Map<String, Any>>, Boolean) -> Unit,
) {
  private val editor = WeakReference(input)
  private var last: Job? = null
  private var attached = true

  init {
    val media = arrayOf("image/*", "video/*")
    ViewCompat.setOnReceiveContentListener(input, media) { view, content ->
      if (media.none { content.clip.description.hasMimeType(it) }) {
        // Only inspect text delivered to this editor by Paste. Do not read the
        // system clipboard or resolve URIs. Return it unchanged for EditText.
        if (attached && content.source == ContentInfoCompat.SOURCE_CLIPBOARD && content.clip.itemCount == 1) {
          val text = content.clip.getItemAt(0).text
          if (text != null && text.length in 1..4000) pastedText(text.toString())
        }
        return@setOnReceiveContentListener content
      }
      val split = content.partition { it.uri?.scheme == ContentResolver.SCHEME_CONTENT }
      val photos = split.first ?: return@setOnReceiveContentListener content
      val context = view.context.applicationContext
      val previous = last
      last = scope.launch {
        // Retain the content grant while decoding and preserve repeated paste order.
        previous?.join()
        if (!attached) return@launch
        val images = mutableListOf<Map<String, Any>>()
        var delivered = false
        try {
          withContext(Dispatchers.IO) {
            for (index in 0 until minOf(6, photos.clip.itemCount)) {
              val uri = photos.clip.getItemAt(index).uri ?: continue
              val item = MediaAttachment.prepare(context, uri, draft = true) ?: continue
              images.add(if (item["kind"] == "video" && isCopiedLoop(context.packageName, uri)) item + ("kind" to "gif") else item)
            }
          }
          if (attached) {
            emit(images, images.size < photos.clip.itemCount)
            delivered = true
          }
        } finally {
          if (!delivered) withContext(NonCancellable + Dispatchers.IO) {
            images.forEach(DraftExports::discard)
          }
        }
      }
      split.second // Let the editor paste the remaining text as usual.
    }
    if (input.isFocused) input.context.getSystemService(InputMethodManager::class.java)?.restartInput(input)
  }

  fun detach() {
    attached = false
    editor.get()?.let { ViewCompat.setOnReceiveContentListener(it, null, null) }
  }
}
