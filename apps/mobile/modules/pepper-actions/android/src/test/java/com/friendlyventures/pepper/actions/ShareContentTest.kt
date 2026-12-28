package com.friendlyventures.pepper.actions

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class ShareContentTest {
  @Test fun originalFilesKeepTheirCaptionsWithoutBecomingPhotosOrText() {
    for (type in listOf("application/pdf", "application/epub+zip", "application/zip", "audio/mpeg",
      "text/plain", "image/svg+xml", "application/octet-stream", "model/gltf-binary", "application/x-custom",
      "IMAGE/SVG+XML; charset=utf-8", "*/*", null)) {
      assertEquals(ShareContent.FILE, shareContent(type, listOf(type), explicit = true, hasText = true))
      assertEquals(ShareContent.FILE, shareContent(type, listOf(null), explicit = false, hasText = false))
    }
    assertEquals(ShareContent.EMPTY, shareContent("text/plain", emptyList(), explicit = true, hasText = true))
  }

  @Test fun aLinkPreviewIsNotAnAlbumOrAnExplicitImageShare() {
    val image = listOf("image/jpeg")
    assertEquals(ShareContent.TEXT, shareContent("text/plain", image, explicit = false, hasText = true))
    assertEquals(ShareContent.MEDIA, shareContent("image/jpeg", image, explicit = false, hasText = true))
    assertEquals(ShareContent.MEDIA, shareContent("text/plain", image, explicit = true, hasText = true))
    assertEquals(ShareContent.MEDIA, shareContent(null, image, explicit = false, hasText = true))
    assertEquals(ShareContent.MEDIA, shareContent("image/jpeg", listOf("  "), explicit = true, hasText = true))
    assertEquals(ShareContent.MEDIA, shareContent("*/*", listOf("Image/PNG"), explicit = true, hasText = true))
  }

  @Test fun mixedDocumentsAreRejectedBeforeStartingAnAlbum() {
    fun batch(vararg types: String) = shareContent("*/*", types.toList(), explicit = true, hasText = true)
    assertEquals(ShareContent.MEDIA, batch("image/png", "image/gif", "video/mp4"))
    assertEquals(ShareContent.MIXED, batch("application/pdf", "image/jpeg"))
    assertEquals(ShareContent.MIXED, batch("text/plain", "audio/mpeg"))
  }

  @Test fun onlyCompleteLargeOriginalsSurviveStaging() {
    val folder = Files.createTempDirectory("share-test").toFile()
    val output = File(folder, "opaque-id")
    val bytes = ByteArray(4 * 1024 * 1024 + 1) { it.toByte() }
    try {
      assertThrows(IllegalStateException::class.java) {
        copyDocument(bytes.inputStream(), "book.epub", true, { !output.exists() }) { output }
      }
      assertFalse(output.exists())
      val failed = object : ByteArrayInputStream(bytes) {
        override fun close() = throw IOException("Provider failed")
      }
      assertThrows(IOException::class.java) {
        copyDocument(failed, "book.epub", true, { true }) { output }
      }
      assertFalse(output.exists())
      val file = copyDocument(bytes.inputStream(), "README", true, { true }) { output }
      assertEquals("README", file["name"])
      assertEquals("opaque-id", file["localFileId"])
      assertEquals(bytes.size.toLong(), file["size"])
      assertEquals("", file["jpeg"])
      assertArrayEquals(bytes, output.readBytes())
    } finally {
      folder.deleteRecursively()
    }
  }
}
