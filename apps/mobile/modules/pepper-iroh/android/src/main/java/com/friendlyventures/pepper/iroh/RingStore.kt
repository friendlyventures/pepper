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
  private val directory = AtomicFile(File(context.noBackupFilesDir, "pepper-ring-names-v1"))
  private val alias = "pepper-ring-v1"
  private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  fun erase() {
    file.delete()
    directory.delete()
    keys().deleteEntry(alias)
  }

  fun replaceDirectory(pairing: String, json: String): Boolean = try {
    if (RingContact.directory(json).isEmpty()) directory.delete()
    else {
      val bytes = json.encodeToByteArray()
      require(bytes.size <= 2_100_000)
      store(directory, bytes, pairing)
    }
    true
  } catch (_: Exception) {
    directory.delete()
    false
  }

  fun contact(pairing: String, peer: String): RingContact? = runCatching {
    if (directory.baseFile.length() !in 29L..2_100_028L || !keys().containsAlias("pepper-preview-v1"))
      return null
    val bytes = directory.readFully()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, keys().getKey(alias, null) as SecretKey, GCMParameterSpec(128, bytes, 0, 12))
    cipher.updateAAD(pairing.encodeToByteArray())
    RingContact.directory(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())[peer]
  }.getOrNull()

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
        fun ticket(name: String) = decoded.optJSONObject(name)?.let {
          Invitation(it.getString("event"), it.getLong("expires"), it.getString("nonce"))
        }
        pending = ticket("pending")
        waiting = ticket("waiting")
        val retired = decoded.getJSONObject("retired")
        for (event in retired.keys()) stopped[event] = retired.getLong(event)
        prune(now)
      }
    }.getOrNull()
  }

  fun write(inbox: RingInbox) {
    val json = JSONObject().put("binding", inbox.config.json()).put("retired", JSONObject(inbox.stopped))
      .put("installation", inbox.installation)
    fun ticket(it: Invitation) = JSONObject().put("event", it.event).put("expires", it.expires).put("nonce", it.nonce)
    inbox.pending?.let { json.put("pending", ticket(it)) }
    inbox.waiting?.let { json.put("waiting", ticket(it)) }
    store(file, json.toString().encodeToByteArray())
  }

  private fun store(target: AtomicFile, bytes: ByteArray, pairing: String? = null) {
    val key = keys().getKey(alias, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
      generateKey()
    }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    check(cipher.iv.size == 12)
    if (pairing != null) cipher.updateAAD(pairing.encodeToByteArray())
    val payload = cipher.iv + cipher.doFinal(bytes)
    val out = target.startWrite()
    try {
      out.write(payload)
      target.finishWrite(out)
    } catch (error: Exception) {
      target.failWrite(out)
      throw error
    }
  }
}
