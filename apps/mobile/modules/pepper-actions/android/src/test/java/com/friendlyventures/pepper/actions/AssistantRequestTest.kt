package com.friendlyventures.pepper.actions

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AssistantRequestTest {
  private fun request(action: String, vararg values: Pair<String, String>) =
    AssistantRequest.parse("owner", 100, "com.friendlyventures.pepper.assistant.$action", mapOf(*values)::get)

  @Test fun inputMaySuggestTextAndANameButNeverConsentOrAnAccount() {
    val hint = request("MESSAGE", "recipient" to " Sam ", "text" to "Meet outside?",
      "confirmed" to "true", "peer" to "someone", "account" to "other")
    assertEquals(mapOf("action" to "message", "recipient" to "Sam", "text" to "Meet outside?"),
      hint?.review("owner", true, 101))
    assertNull(hint?.review("other", true, 101))
    assertNull(hint?.review("owner", false, 101))
    assertNull(hint?.review("owner", true, 60_100))
    assertNull(request("MESSAGE", "text" to "🌳".repeat(1001)))
  }

  @Test fun searchAndCallingNeverGuessUnsupportedRecipientsOrModes() {
    assertEquals(mapOf("action" to "open", "recipient" to "Kay"),
      request("SEARCH", "recipient" to "Kay")?.review("owner", true, 102))
    assertEquals(mapOf("action" to "video", "recipient" to ""),
      request("CALL", "format" to "Video", "recipient" to "Sam\u202e")?.review("owner", true, 102))
    assertEquals("voice", request("CALL")?.review("owner", true, 101)?.get("action"))
    assertNull(request("CALL", "format" to "Unsupported"))
  }
}
