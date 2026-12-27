package com.friendlyventures.pepper.actions

import java.io.File
import java.io.RandomAccessFile

// MediaExtractor and Media3 can expose the samples of a muted, disabled or
// alternate audio track. Only pass through a single audible track. Read the
// ISO BMFF headers from the same private snapshot we'll send, never mdat.
internal object MovieTracks {
  enum class Audio { ABSENT, AUDIBLE, HIDDEN }
  data class Box(val type: String, val start: Long, val end: Long, val typePosition: Long = 0)

  fun RandomAccessFile.boxes(parent: Box): List<Box> = buildList {
    var pos = parent.start
    while (pos < parent.end) {
      require(parent.end - pos >= 8 && size < 4096)
      seek(pos)
      val size32 = readInt().toLong() and 0xffffffffL
      val type = String(ByteArray(4).also { readFully(it) }, Charsets.US_ASCII)
      val length = when (size32) {
        0L -> parent.end - pos
        1L -> readLong()
        else -> size32
      }
      require(length in (filePointer - pos)..(parent.end - pos))
      add(Box(type, filePointer, pos + length, pos + 4))
      pos += length
    }
  }

  // The platform muxer adds OS version and wall-clock times even for a
  // newly encoded movie. Redact only generated files, retaining byte offsets.
  fun clearContainerMetadata(file: File) {
    RandomAccessFile(file, "rw").use { data ->
      fun clear(parent: Box, level: Int) {
        for (box in data.boxes(parent)) {
          when (box.type) {
            "meta", "udta" -> {
              require(box.end - box.start <= 65536)
              data.seek(box.typePosition)
              data.writeBytes("free")
              data.seek(box.start)
              data.write(ByteArray((box.end - box.start).toInt()))
            }
            "mvhd", "tkhd", "mdhd" -> {
              data.seek(box.start)
              val version = data.readUnsignedByte()
              require(version in 0..1)
              val count = if (version == 0) 8 else 16
              require(box.end - box.start >= 4 + count)
              data.seek(box.start + 4)
              data.write(ByteArray(count))
            }
            "trak", "mdia" -> if (level < 2) clear(box, level + 1)
          }
        }
      }
      clear(data.boxes(Box("file", 0, data.length())).single { it.type == "moov" }, 0)
    }
  }

  private fun RandomAccessFile.audible(header: Box): Boolean {
    require(header.end - header.start >= 4)
    seek(header.start)
    val offset = when (readUnsignedByte()) {
      0 -> 24
      1 -> 36
      else -> error("Unknown movie header version")
    } + if (header.type == "tkhd") 12 else 0
    require(header.end - header.start >= offset + 2)
    seek(header.start + offset)
    // Do not turn a quiet edit back up to full volume.
    return when (readUnsignedShort()) {
      0 -> false
      0x0100 -> true
      else -> error("Unsupported movie volume")
    }
  }

  fun audio(file: File, hasAudio: Boolean, offset: Long = 0): Audio = RandomAccessFile(file, "r").use { input ->
    input.seek(offset)
    // Matroska / WebM don't use QuickTime track headers.
    if (input.readInt() == 0x1a45dfa3) return if (hasAudio) Audio.AUDIBLE else Audio.ABSENT
    val movie = input.boxes(Box("file", offset, input.length())).single { it.type == "moov" }
    val children = input.boxes(movie)
    val movieHeader = children.single { it.type == "mvhd" }
    val tracks = children.filter { it.type == "trak" }
    require(tracks.size in 1..64)
    var videoCount = 0
    var audioCount = 0
    var audible = false
    for (track in tracks) {
      val boxes = input.boxes(track)
      val media = boxes.single { it.type == "mdia" }
      val handler = input.boxes(media).single { it.type == "hdlr" }
      require(handler.end - handler.start >= 12)
      input.seek(handler.start + 8)
      val kind = input.readInt()
      if (kind != 0x76696465 && kind != 0x736f756e) continue // vide / soun
      val header = boxes.single { it.type == "tkhd" }
      require(header.end - header.start >= 4)
      input.seek(header.start)
      val flags = input.readInt()
      val enabled = flags and 3 == 3 // enabled and presented in the movie
      if (kind == 0x76696465) {
        require(enabled && ++videoCount == 1)
      } else {
        require(++audioCount == 1)
        audible = enabled && input.audible(movieHeader) && input.audible(header)
      }
    }
    require(videoCount == 1 && (!hasAudio || audioCount == 1))
    when {
      audioCount == 0 -> Audio.ABSENT
      hasAudio && audible -> Audio.AUDIBLE
      else -> Audio.HIDDEN
    }
  }
}
