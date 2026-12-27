package com.friendlyventures.pepper.push

import org.json.JSONObject

internal data class SealedPreview(val ciphertext: String, val expiresAt: Long) {
  fun live(now: Long) = expiresAt - now in 1..LIFETIME

  fun encode(): JSONObject = JSONObject().put("ciphertext", ciphertext).put("expiresAt", expiresAt)

  // The FCM envelope is only routing metadata. Bind the scope and tag inside
  // the authenticated preview before storing it and again when reading it.
  fun message(opened: JSONObject, scope: String, tag: String): Map<String, Any>? = runCatching {
    val hint = opened.getJSONObject("message")
    require(!opened.has("reaction") || opened.get("reaction") == false)
    require(hint.get("scope") == scope && hint.get("tag") == tag)
    val sender = opened.get("senderId") as String
    val id = hint.get("id") as String
    val body = (if (hint.has("body")) hint.get("body") else opened.get("body")) as String
    require(senderId.matches(sender) && uuid.matches(id) && body.isNotBlank())
    buildMap<String, Any> {
      put("scope", scope)
      put("tag", tag)
      put("senderId", sender)
      put("id", id)
      put("body", body)
      put("entry", positive(hint.get("entry")))
      put("createdAt", positive(hint.get("createdAt")))
      put("expiresAt", expiresAt)
      hint.optJSONObject("photo")?.let { photo(it) }?.let { put("photo", it) }
      if (opened.has("groupId")) {
        val group = opened.get("groupId") as String
        require(groupId.matches(group))
        put("groupId", group)
      }
    }
  }.getOrNull()

  companion object {
    const val LIFETIME = 60 * 60 * 1000L
    private val senderId = Regex("[0-9a-f]{64}")
    private val uuid = Regex("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
    private val groupId = Regex("group:$senderId:$uuid")

    // The frame and caption are still useful if the thumbnail was omitted
    // for payload size or can't be decoded. Never forward arbitrary fields.
    private fun photo(value: JSONObject): Map<String, Any>? {
      val width = value.opt("width") as? Int ?: return null
      val height = value.opt("height") as? Int ?: return null
      if (width !in 1..65535 || height !in 1..65535) return null
      return buildMap {
        put("width", width)
        put("height", height)
        if (value.opt("captioned") == true) put("captioned", true)
        val encoded = value.opt("thumbnail") as? String
        if (encoded != null && NotificationPhotoProvider.valid(encoded)) put("thumbnail", encoded)
      }
    }

    // Legacy nodes include a second copy of the location in the multiline
    // hint. Drop it before either MessagingStyle or the inbox sees it.
    fun redactLocation(opened: JSONObject) {
      if (opened.optString("body").trimStart().startsWith("📍 Location") ||
          opened.optJSONObject("message")?.optString("body")?.trimStart()?.startsWith("📍 Location") == true) {
        opened.put("body", "Location")
        opened.remove("message")
      }
    }

    private fun positive(value: Any): Long {
      require(value is Int || value is Long)
      return (value as Number).toLong().also { require(it in 1..9007199254740991L) }
    }

    fun restore(value: JSONObject?): SealedPreview? = runCatching {
      if (value == null) return null
      val ciphertext = value.get("ciphertext") as String
      require(ciphertext.length in 38..2048)
      SealedPreview(ciphertext, positive(value.get("expiresAt")))
    }.getOrNull()
  }
}
