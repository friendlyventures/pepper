package com.friendlyventures.pepper.actions

internal enum class ShareContent { TEXT, FILE, MEDIA, MIXED, EMPTY }

internal fun shareMime(value: String?): String? =
  value?.substringBefore(';')?.trim()?.lowercase()?.ifBlank { null }

internal fun shareContent(
  declared: String?, types: List<String?>, explicit: Boolean, hasText: Boolean
): ShareContent {
  val intentType = shareMime(declared)
  val text = intentType?.startsWith("text/") == true
  if (types.isEmpty()) {
    return if (!explicit && hasText && (text || intentType == null)) ShareContent.TEXT else ShareContent.EMPTY
  }

  // Android lets senders include a ClipData thumbnail for a text/link preview.
  // A real EXTRA_STREAM (including a text document) always takes precedence.
  if (text && hasText && !explicit && shareMime(types.singleOrNull())?.startsWith("image/") == true) return ShareContent.TEXT
  val media = types.all { type ->
    val mime = shareMime(type)?.takeUnless { it == "*/*" || it == "application/octet-stream" } ?: intentType.orEmpty()
    mime.startsWith("video/") || (mime.startsWith("image/") && mime != "image/svg+xml")
  }
  return when {
    media -> ShareContent.MEDIA
    types.size == 1 -> ShareContent.FILE
    else -> ShareContent.MIXED
  }
}
