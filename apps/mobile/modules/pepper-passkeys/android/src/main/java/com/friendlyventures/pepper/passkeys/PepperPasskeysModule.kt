package com.friendlyventures.pepper.passkeys

import android.util.Base64
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private const val RP = "peppermessenger.com"
private const val FLAGS = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

private fun bytes(value: String): ByteArray? {
  val data = try { Base64.decode(value, FLAGS) } catch (_: IllegalArgumentException) { return null }
  return data.takeIf { Base64.encodeToString(it, FLAGS) == value }
}

// The first 32 bytes authenticate which node the discoverable account belongs
// to. Never give a node a signature or account ID meant for another node.
private fun accountId(node: String, handle: String): String? {
  if (handle.length != 86 || node.length != 64) return null
  val data = bytes(handle) ?: return null
  if (data.size != 64) return null
  val hex = data.joinToString("") { "%02x".format(it) }
  return hex.substring(64).takeIf { hex.startsWith(node) }
}

private fun invalid(): Nothing =
  throw CodedException("ERR_PASSKEY_INVALID", "Invalid passkey request.", null)

// Rebuild trusted request options. Never pass arbitrary extensions, origins,
// credential allowlists or attestation preferences supplied by a node.
private fun options(node: String, raw: String, create: Boolean): String {
  if (!node.matches(Regex("[0-9a-f]{64}")) || raw.toByteArray().size > 32768) invalid()
  val supplied = JSONObject(raw)
  val challenge = supplied.getString("challenge")
  if ((bytes(challenge)?.size ?: 0) < 16) invalid()
  val request = JSONObject().put("challenge", challenge).put("timeout", 180000)
  if (!create) {
    if (supplied.getString("rpId") != RP || (supplied.optJSONArray("allowCredentials")?.length() ?: 0) != 0) invalid()
    return request.put("rpId", RP).put("userVerification", "required").toString()
  }
  val user = supplied.getJSONObject("user")
  val algorithms = supplied.getJSONArray("pubKeyCredParams")
  if (supplied.getJSONObject("rp").getString("id") != RP ||
      (supplied.optJSONArray("excludeCredentials")?.length() ?: 0) != 0 ||
      accountId(node, user.getString("id")) == null ||
      user.getString("name").isBlank() ||
      (0 until algorithms.length()).none {
        val algorithm = algorithms.getJSONObject(it)
        algorithm.optString("type") == "public-key" && algorithm.optInt("alg") == -7
      }) invalid()
  return request
    .put("rp", JSONObject().put("id", RP).put("name", "Pepper"))
    .put("user", JSONObject(user, arrayOf("id", "name", "displayName")))
    .put("pubKeyCredParams", org.json.JSONArray().put(JSONObject().put("type", "public-key").put("alg", -7)))
    .put("authenticatorSelection", JSONObject()
      .put("residentKey", "required").put("requireResidentKey", true).put("userVerification", "required"))
    .put("attestation", "none").toString()
}

class PepperPasskeysModule : Module() {
  private val busy = AtomicBoolean()

  override fun definition() = ModuleDefinition {
    Name("PepperPasskeys")
    Function("accountId") { node: String, handle: String -> accountId(node, handle) }
    AsyncFunction("create") Coroutine { node: String, raw: String -> perform(node, raw, true) }
    AsyncFunction("get") Coroutine { node: String, raw: String -> perform(node, raw, false) }
  }

  private suspend fun perform(node: String, raw: String, create: Boolean) = withContext(Dispatchers.Main) {
    if (!busy.compareAndSet(false, true)) {
      throw CodedException("ERR_PASSKEY_BUSY", "A request is in progress.", null)
    }
    try {
      val activity = appContext.currentActivity ?: error("No active window")
      val manager = CredentialManager.create(activity)
      val request = options(node, raw, create)
      val result = if (create) {
        val created = manager.createCredential(activity, CreatePublicKeyCredentialRequest(request))
        JSONObject((created as CreatePublicKeyCredentialResponse).registrationResponseJson)
      } else {
        val get = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(request)))
        val credential = manager.getCredential(activity, get).credential as PublicKeyCredential
        JSONObject(credential.authenticationResponseJson)
      }
      val response = result.getJSONObject("response")
      val fields = if (create) listOf("attestationObject", "clientDataJSON") else {
        if (accountId(node, response.getString("userHandle")) == null) {
          throw CodedException("ERR_PASSKEY_NODE", "Choose a passkey for this node.", null)
        }
        listOf("authenticatorData", "clientDataJSON", "signature", "userHandle")
      }
      mapOf("id" to result.getString("id"), "rawId" to result.getString("rawId"),
        "type" to "public-key", "clientExtensionResults" to emptyMap<String, String>(),
        "response" to fields.associateWith { response.getString(it) })
    } catch (error: Exception) {
      when (error) {
        is CancellationException, is CodedException -> throw error
        is CreateCredentialCancellationException, is GetCredentialCancellationException ->
          throw CodedException("ERR_PASSKEY_CANCELLED", "Canceled.", null)
        is org.json.JSONException -> invalid()
        else -> throw CodedException("ERR_PASSKEY_UNAVAILABLE", "Unable to complete passkey request.", null)
      }
    } finally {
      busy.set(false)
    }
  }
}
