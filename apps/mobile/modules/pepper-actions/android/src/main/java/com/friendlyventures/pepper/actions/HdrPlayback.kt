package com.friendlyventures.pepper.actions

import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.view.Display

// An HDR10 display or an 8-bit HEVC decoder alone cannot play the HLG rendition.
// Pick SDR on older systems where hardware decoder support isn't reported.
@Suppress("DEPRECATION")
internal fun canPlayHdrVideo(display: Display?, width: Int, height: Int): Boolean {
  if (Build.VERSION.SDK_INT < 29 || display == null || !display.isHdr) return false
  val types = if (Build.VERSION.SDK_INT >= 34) display.mode.supportedHdrTypes
    else display.hdrCapabilities?.supportedHdrTypes ?: return false
  if (Display.HdrCapabilities.HDR_TYPE_HLG !in types) return false
  return MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { codec ->
    if (codec.isEncoder || !codec.isHardwareAccelerated ||
        MediaFormat.MIMETYPE_VIDEO_HEVC !in codec.supportedTypes) return@any false
    val caps = codec.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_HEVC)
    val video = caps.videoCapabilities ?: return@any false
    caps.profileLevels.any { it.profile == CodecProfileLevel.HEVCProfileMain10 } &&
      (video.isSizeSupported(width, height) || video.isSizeSupported(height, width))
  }
}
