package com.friendlyventures.pepper.actions

import java.io.DataOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.io.StringReader
import javax.xml.parsers.SAXParserFactory
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler

/** Android Motion Photo 1.0. Never search arbitrary JPEG bytes for an MP4 signature. */
internal object MotionContainer {
  const val MAX_CLIP = 4 * 1024 * 1024
  private const val CAMERA = "http://ns.google.com/photos/1.0/camera/"
  private const val CONTAINER = "http://ns.google.com/photos/1.0/container/"
  private const val ITEM = "http://ns.google.com/photos/1.0/container/item/"
  private const val RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"

  // Camera writers use different namespace prefixes. Only accept one directory
  // with a primary, an optional gain map, and a final tightly packed movie.
  private class Directory : DefaultHandler() {
    var enabled = false
    var version: String? = null
    var padding = 0L
    var gainMap = 0L
    var length = 0L
    private var seen = false
    private var primary = false
    private var depth = 0
    private var directory = 0

    override fun startElement(uri: String, name: String, qName: String, attrs: Attributes) {
      require(++depth <= 32)
      if (uri == RDF && name == "Description") {
        attrs.getValue(CAMERA, "MotionPhoto")?.let {
          require(it == "1" && !enabled)
          enabled = true
        }
        attrs.getValue(CAMERA, "MotionPhotoVersion")?.let {
          require(version == null)
          version = it
        }
      }
      if (uri == CONTAINER && name == "Directory") {
        require(!seen)
        seen = true
        directory = depth
      } else if (directory != 0) {
        when (depth - directory) {
          1 -> require(uri == RDF && name == "Seq")
          2 -> require(uri == RDF && name == "li")
          3 -> {
            require(uri == CONTAINER && name == "Item" && length == 0L)
            val mime = attrs.getValue(ITEM, "Mime")
            val size = attrs.getValue(ITEM, "Length")?.toLong() ?: 0
            when (attrs.getValue(ITEM, "Semantic")) {
              "Primary" -> {
                require(!primary && mime == "image/jpeg" && size == 0L)
                primary = true
                padding = attrs.getValue(ITEM, "Padding")?.toLong() ?: 0
                require(padding in 0..65535)
              }
              "GainMap" -> {
                require(primary && gainMap == 0L && mime == "image/jpeg" && size > 0)
                gainMap = size
              }
              "MotionPhoto" -> {
                require(primary && mime == "video/mp4" && size in 12..64L * 1024 * 1024)
                length = size
              }
              else -> error("Unknown container item")
            }
          }
          else -> error("Unexpected motion directory")
        }
      }
    }

    override fun endElement(uri: String, name: String, qName: String) {
      if (depth == directory) directory = 0
      depth--
    }
  }

  fun offset(file: File, xmp: String): Long {
    // Parse one bounded UTF-8 APP1 packet. No DTDs, entities or external data.
    require(xmp.length in 1..65535 && "<!" !in xmp)
    val info = Directory()
    val parser = SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser()
    parser.parse(InputSource(StringReader(xmp)), info)
    require(info.enabled && info.version == "1" && info.length > 0)
    val offset = file.length() - info.length
    require(info.gainMap < offset)
    val end = offset - info.gainMap - info.padding
    require(end >= 4)
    RandomAccessFile(file, "r").use { bytes ->
      require(bytes.readUnsignedShort() == 0xffd8)
      bytes.seek(end - 2)
      require(bytes.readUnsignedShort() == 0xffd9)
      if (info.gainMap > 0) {
        bytes.seek(end + info.padding)
        require(bytes.readUnsignedShort() == 0xffd8)
        bytes.seek(offset - 2)
        require(bytes.readUnsignedShort() == 0xffd9)
      }
      bytes.seek(offset + 4)
      require(bytes.readInt() == 0x66747970) // ftyp
    }
    return offset
  }

  // Always rebuild XMP. The camera's packet can contain location, device
  // identifiers and offsets into auxiliary images that no longer exist.
  private fun packet(length: Long) = ("http://ns.adobe.com/xap/1.0/\u0000" +
    """<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="$RDF">""" +
    """<rdf:Description xmlns:Camera="$CAMERA" xmlns:Container="$CONTAINER" xmlns:Item="$ITEM" """ +
    """Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="-1">""" +
    """<Container:Directory><rdf:Seq><rdf:li rdf:parseType="Resource">""" +
    """<Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Padding="0"/></rdf:li>""" +
    """<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" """ +
    """Item:Semantic="MotionPhoto" Item:Length="$length"/></rdf:li></rdf:Seq></Container:Directory>""" +
    """</rdf:Description></rdf:RDF></x:xmpmeta>""").toByteArray(Charsets.US_ASCII)

  fun write(still: File, clip: File, output: File, limit: Int) {
    val length = clip.length()
    require(length in 1..MAX_CLIP.toLong())
    val xmp = packet(length)
    val total = still.length() + xmp.size + 4 + length
    require(total <= minOf(limit, 8 * 1024 * 1024))
    DataOutputStream(output.outputStream().buffered()).use { out ->
      still.inputStream().buffered().use { image ->
        require(image.read() == 0xff && image.read() == 0xd8)
        out.writeShort(0xffd8)
        out.writeShort(0xffe1)
        out.writeShort(xmp.size + 2)
        out.write(xmp)
        image.copyTo(out)
      }
      clip.inputStream().use { it.copyTo(out) }
    }
    check(output.length() == total)
  }
}
