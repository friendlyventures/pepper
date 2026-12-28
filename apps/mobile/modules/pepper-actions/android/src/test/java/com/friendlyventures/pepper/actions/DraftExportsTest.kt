package com.friendlyventures.pepper.actions

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DraftExportsTest {
  private val source = DraftSource(File("unused"), 1920, 1080, null, durationMs = 60_000)
  private val options = mapOf("quality" to "high", "width" to 1920, "height" to 1080,
    "jpegQuality" to 0.9, "videoBitrate" to 6_000_000, "audioBitrate" to 128_000)

  @Test fun keepsTheExactBridgeBudgetForFileBackedMovies() {
    for (size in listOf(162_837_003L, 1L shl 31, 1L shl 32)) {
      val plan = ExportPlan(source, options + ("maxBytes" to size.toDouble()))
      assertEquals(size, plan.maxBytes)
    }
    for (size in listOf(0.0, 1.5, 4_294_967_297.0, Double.NaN, Double.POSITIVE_INFINITY)) {
      assertThrows(IllegalArgumentException::class.java) {
        ExportPlan(source, options + ("maxBytes" to size))
      }
    }
    assertThrows(IllegalArgumentException::class.java) {
      ExportPlan(source.copy(durationMs = null), options + ("maxBytes" to 8_388_609.0))
    }
  }
}
