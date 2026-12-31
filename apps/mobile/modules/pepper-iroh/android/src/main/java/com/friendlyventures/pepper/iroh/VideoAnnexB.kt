package com.friendlyventures.pepper.iroh

import java.nio.ByteBuffer

// AppleVideoEncoder and the transport use one Annex B picture per packet.
// MediaCodec may supply SPS/PPS separately as csd-0/csd-1 or in-band.
internal object VideoAnnexB {
  const val LIMIT = 512 * 1024

  fun validSize(width: Int, height: Int) =
    minOf(width, height) in 16..1080 && maxOf(width, height) <= 1920 &&
      width % 2 == 0 && height % 2 == 0

  class Format(val sps: ByteArray, val pps: ByteArray, val width: Int, val height: Int) {
    fun matches(other: Format) = sps.contentEquals(other.sps) && pps.contentEquals(other.pps)
  }

  class Picture(val slices: ByteArray, val format: Format?) {
    val idr get() = format != null
    fun packet(): ByteArray = if (format == null) slices else
      ByteBuffer.allocate(format.sps.size + format.pps.size + slices.size)
        .put(format.sps).put(format.pps).put(slices).array()
  }

  class Config {
    private var sps: ByteArray? = null
    private var pps: ByteArray? = null

    fun add(bytes: ByteArray) {
      scan(bytes) { type, start, count ->
        val unit = ByteBuffer.allocate(4 + count).putInt(1).put(bytes, start, count).array()
        when (type) {
          7 -> sps = unit
          8 -> pps = unit
          else -> require(type == 6 || type == 9 || type == 12)
        }
      }
    }

    fun format(): Format = dimensions(requireNotNull(sps), requireNotNull(pps))
  }

  // Reject unexpected format changes on delta frames. Never reuse a previous
  // picture's parameter sets for a received IDR. Only local encoding has CSD.
  fun picture(bytes: ByteArray, local: Config? = null): Picture {
    val payload = ByteBuffer.allocate(minOf(LIMIT, bytes.size + 256))
    var idr: Boolean? = null
    var sps: ByteArray? = null
    var pps: ByteArray? = null
    var slices = 0
    scan(bytes) { type, start, count ->
      when (type) {
        7, 8 -> {
          require(idr == null)
          val unit = ByteBuffer.allocate(count + 4).putInt(1).put(bytes, start, count).array()
          if (type == 7) {
            require(sps == null || unit.contentEquals(sps))
            sps = unit
          } else {
            require(pps == null || unit.contentEquals(pps))
            pps = unit
          }
        }
        1, 5 -> {
          require(idr == null || idr == (type == 5))
          idr = type == 5
          require(count > 1 && payload.remaining() >= count + 4)
          payload.putInt(1).put(bytes, start, count)
          slices++
        }
        6, 9, 12 -> Unit // SEI, access unit delimiter and filler
        else -> error("Unsupported video unit")
      }
    }
    val format = if (requireNotNull(idr)) {
      val params = if (sps == null && pps == null) requireNotNull(local).format()
        else dimensions(requireNotNull(sps), requireNotNull(pps), receiving = local == null)
      require(slices <= 254 && payload.position() + params.sps.size + params.pps.size <= LIMIT)
      if (local != null && sps != null) {
        local.add(params.sps)
        local.add(params.pps)
      }
      params
    } else {
      require(sps == null && pps == null)
      null
    }
    return Picture(payload.array().copyOf(payload.position()), format)
  }

  // Accept both three- and four-byte start codes and trailing zero padding.
  private inline fun scan(bytes: ByteArray, unit: (Int, Int, Int) -> Unit) {
    require(bytes.size in 1..LIMIT)
    var start = -1
    var zeros = 0
    var count = 0
    for (i in 0..bytes.size) {
      if (i < bytes.size && bytes[i] == 0.toByte()) {
        zeros++
        continue
      }
      if (i == bytes.size || (bytes[i] == 1.toByte() && zeros >= 2)) {
        val end = i - zeros
        if (start == -1) require(end == 0 && i < bytes.size)
        else {
          require(start < end && ++count <= 256 && bytes[start] >= 0)
          unit(bytes[start].toInt() and 31, start, end - start)
        }
        start = i + 1
      }
      zeros = 0
    }
  }

  // VideoToolbox's Baseline fallback omits constraint_set1_flag. Accept its
  // progressive 4:2:0 pictures on receive only. Keep constrained output for
  // older peers, and check the coded and cropped sizes before opening AVC.
  private fun dimensions(sps: ByteArray, pps: ByteArray, receiving: Boolean = false): Format {
    require(sps.size >= 9 && pps.size >= 6 && sps[5].toInt() == 66)
    val bits = Bits(sps, 8)
    with(bits) {
      val spsId = ue()
      require(spsId <= 31 && ue() <= 12) // log2_max_frame_num_minus4
      if (sps[6].toInt() and 64 == 0) {
        require(receiving && sps[6].toInt() and 3 == 0)
        with(Bits(pps, 5)) {
          require(ue() <= 255 && ue() == spsId)
          require(bit() == 0) // No CABAC.
          bit() // bottom_field_pic_order_in_frame_present_flag
          require(ue() == 0) // Single slice group.
        }
      }
      when (ue()) {
        0 -> require(ue() <= 12)
        1 -> {
          bit()
          ue()
          ue()
          repeat(ue().also { require(it <= 255) }) { ue() }
        }
        2 -> Unit
        else -> error("Invalid picture order")
      }
      require(ue() <= 16)
      bit()
      val w = (ue() + 1) * 16
      val h = (ue() + 1) * 16
      require(minOf(w, h) <= 1088 && maxOf(w, h) <= 1920 && bit() == 1)
      bit()
      val crop = bit() == 1
      val width = if (crop) w - 2 * (ue() + ue()) else w
      val height = if (crop) h - 2 * (ue() + ue()) else h
      require(validSize(width, height))
      return Format(sps, pps, width, height)
    }
  }

  private class Bits(private val bytes: ByteArray, private var index: Int) {
    private var remaining = 0
    private var value = 0
    fun bit(): Int {
      if (remaining == 0) {
        if (index < bytes.size && bytes[index] == 3.toByte() &&
            bytes[index - 1] == 0.toByte() && bytes[index - 2] == 0.toByte()) index++
        require(index < bytes.size)
        value = bytes[index++].toInt()
        remaining = 8
      }
      return (value shr --remaining) and 1
    }

    fun ue(): Int {
      var zeros = 0
      while (bit() == 0) require(++zeros <= 16)
      var value = 1
      repeat(zeros) { value = (value shl 1) or bit() }
      return value - 1
    }
  }
}
