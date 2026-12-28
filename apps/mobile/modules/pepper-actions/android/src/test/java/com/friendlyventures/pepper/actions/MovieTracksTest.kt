package com.friendlyventures.pepper.actions

import java.io.RandomAccessFile
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MovieTracksTest {
  @get:Rule val folder = TemporaryFolder()

  private fun box(name: String, content: ByteArray): ByteArray =
    ByteBuffer.allocate(8 + content.size).putInt(8 + content.size)
      .put(name.toByteArray()).put(content).array()

  private fun movie(version: Int, flags: Int = 3, volume: Int = 256, master: Int = 256,
                    alternate: Boolean = false): ByteArray {
    val offset = if (version == 1) 36 else 24
    fun track(type: String, status: Int, level: Int): ByteArray {
      val header = ByteBuffer.allocate(96).putInt(version.shl(24) or status)
        .putShort(offset + 12, level.toShort()).array()
      val handler = box("hdlr", ByteArray(8) + type.toByteArray())
      return box("trak", box("tkhd", header) + box("mdia", handler))
    }
    val header = ByteBuffer.allocate(112).put(version.toByte()).putShort(offset, master.toShort()).array()
    val audio = track("soun", flags, volume)
    return box("mdat", ByteArray(12)) + box("moov", box("mvhd", header) +
      track("vide", 3, 0) + audio + if (alternate) audio else ByteArray(0))
  }

  private fun audio(bytes: ByteArray, hasAudio: Boolean = true) =
    MovieTracks.audio(folder.newFile().apply { writeBytes(bytes) }, hasAudio)

  @Test fun respectsMovieAndTrackMuteEvenWhenTheDecoderFindsAudio() {
    for (version in 0..1) {
      assertEquals(MovieTracks.Audio.AUDIBLE, audio(movie(version)))
      assertEquals(MovieTracks.Audio.HIDDEN, audio(movie(version, flags = 2)))
      assertEquals(MovieTracks.Audio.HIDDEN, audio(movie(version, flags = 1)))
      assertEquals(MovieTracks.Audio.HIDDEN, audio(movie(version, volume = 0)))
      assertEquals(MovieTracks.Audio.HIDDEN, audio(movie(version, master = 0)))
      assertEquals(MovieTracks.Audio.HIDDEN, audio(movie(version), hasAudio = false))
    }
  }

  @Test fun refusesAmbiguousOrTruncatedMovieHeaders() {
    assertThrows(IllegalArgumentException::class.java) { audio(movie(0, alternate = true)) }
    val movie = movie(1)
    assertThrows(IllegalArgumentException::class.java) { audio(movie.copyOf(movie.size - 1)) }
  }

  @Test fun readsAndSanitizesMovieHeadersBeyondSignedIntOffsets() {
    // Leave a sparse mdat so the test exercises a real 64-bit seek without
    // writing gigabytes. Keep the same moov as the small audible fixture.
    val sample = movie(1)
    val moov = sample.copyOfRange(20, sample.size)
    val start = (1L shl 32) - moov.size
    val file = folder.newFile()
    RandomAccessFile(file, "rw").use {
      it.writeInt(1)
      it.writeBytes("mdat")
      it.writeLong(start)
      it.seek(start)
      it.write(moov)
    }
    assertEquals(1L shl 32, file.length())
    MovieTracks.clearContainerMetadata(file)
    assertEquals(MovieTracks.Audio.AUDIBLE, MovieTracks.audio(file, true))
  }
}
