package com.friendlyventures.pepper.iroh

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

// Single-writer on the incoming-call worker. Android Keystore remains
// usable after first unlock. No direct-boot or cloud backup enrollment.
internal class RingStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "pepper-ring-v1"))
  private val alias = "pepper-ring-v1"
  private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  fun erase() {
    file.delete()
    keys().deleteEntry(alias)
  }

  fun read(now: Long): RingInbox? {
    if (!file.baseFile.exists()) return null
    return runCatching {
      val bytes = file.readFully()
      require(bytes.size in 29..8192)
      val key = keys().getKey(alias, null) as SecretKey
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
      val decoded = JSONObject(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
      val config = checkNotNull(RingConfig.parse(decoded.getJSONObject("binding").toString(), now))
      RingInbox(config, decoded.opt("installation") as? String).apply {
        decoded.optJSONObject("pending")?.let {
          pending = Invitation(it.getString("event"), it.getLong("expires"), it.getString("nonce"))
        }
        val retired = decoded.getJSONObject("retired")
        for (event in retired.keys()) stopped[event] = retired.getLong(event)
        prune(now)
      }
    }.getOrNull()
  }

  fun write(inbox: RingInbox) {
    val json = JSONObject().put("binding", inbox.config.json()).put("retired", JSONObject(inbox.stopped))
      .put("installation", inbox.installation)
    inbox.pending?.let {
      json.put("pending", JSONObject().put("event", it.event).put("expires", it.expires).put("nonce", it.nonce))
    }
    val key = keys().getKey(alias, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      generateKey()
    }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    check(cipher.iv.size == 12)
    val payload = cipher.iv + cipher.doFinal(json.toString().encodeToByteArray())
    val out = file.startWrite()
    try {
      out.write(payload)
      file.finishWrite(out)
    } catch (error: Exception) {
      file.failWrite(out)
      throw error
    }
  }
}
