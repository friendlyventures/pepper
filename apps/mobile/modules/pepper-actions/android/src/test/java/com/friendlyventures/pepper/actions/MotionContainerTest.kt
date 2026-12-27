package com.friendlyventures.pepper.actions

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MotionContainerTest {
  @get:Rule val folder = TemporaryFolder()
  private val primary = byteArrayOf(-1, -40, 1, 2, -1, -39)
  private val movie = "\u0000\u0000\u0000\u000cftypisom".toByteArray()

  private fun wrap(limit: Int = 8192): Pair<java.io.File, String> {
    val out = folder.newFile()
    val image = folder.newFile().apply { writeBytes(primary) }
    val clip = folder.newFile().apply { writeBytes(movie) }
    MotionContainer.write(image, clip, out, limit)
    val header = out.readBytes()
    assertArrayEquals(byteArrayOf(-1, -40, -1, -31), header.copyOfRange(0, 4))
    val end = 4 + (header[4].toInt() and 255) * 256 + (header[5].toInt() and 255)
    val packet = String(header, 6, end - 6, Charsets.US_ASCII)
    return out to packet.substringAfter('\u0000')
  }

  @Test fun wrapsOnePrimaryAndOneClipWithExactOffsets() {
    val (file, xmp) = wrap()
    val offset = MotionContainer.offset(file, xmp.replace("Camera:", "GCamera:").replace("xmlns:Camera=", "xmlns:GCamera="))
    assertEquals(movie.size.toLong(), file.length() - offset)
    assertArrayEquals(movie, file.readBytes().drop(offset.toInt()).toByteArray())
    assertArrayEquals(primary.drop(2).toByteArray(), file.readBytes().take(offset.toInt()).takeLast(4).toByteArray())
    assertThrows(IllegalArgumentException::class.java) { wrap(file.length().toInt() - 1) }
  }

  @Test fun refusesStaleDisabledOrAmbiguousXmp() {
    val (file, xmp) = wrap()
    for (invalid in listOf(
      xmp.replace("MotionPhoto=\"1\"", "MotionPhoto=\"0\""),
      xmp.replace("Length=\"12\"", "Length=\"13\""),
      xmp.replace("video/mp4", "image/jpeg"),
      xmp.replace("</rdf:Seq>", "<rdf:li><Container:Item/></rdf:li></rdf:Seq>"),
      "<!DOCTYPE x>" + xmp
    )) assertThrows(IllegalArgumentException::class.java) { MotionContainer.offset(file, invalid) }
    file.writeBytes(primary)
    assertThrows(IllegalArgumentException::class.java) { MotionContainer.offset(file, xmp) }
  }
}
