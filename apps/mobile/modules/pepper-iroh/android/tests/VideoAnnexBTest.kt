package com.friendlyventures.pepper.iroh

// JVM regression. Use the SPS and PPS from synthetic VideoToolbox Baseline
// captures. The small IDR marker is for the parser only, never a decoder.
fun main() {
  fun unit(hex: String) = ("00000001" + hex).chunked(2).map { it.toInt(16).toByte() }.toByteArray()
  val camera = "2742001fab405a050c80"
  val screen = "27420028ab4070078f3680"
  fun packet(sps: String, pps: String = "28ce3c80") = unit(sps) + unit(pps) + unit("6580")
  fun reject(sps: String, pps: String = "28ce3c80") {
    check(runCatching { VideoAnnexB.picture(packet(sps, pps)) }.isFailure)
  }

  with(checkNotNull(VideoAnnexB.picture(packet(camera)).format)) {
    check(width == 720 && height == 1280)
  }
  with(checkNotNull(VideoAnnexB.picture(packet(screen)).format)) {
    check(width == 886 && height == 1920)
  }
  val config = VideoAnnexB.Config()
  check(runCatching { VideoAnnexB.picture(packet(camera), config) }.isFailure)
  check(VideoAnnexB.picture(packet(camera.replace("4200", "42c0")), config).idr)
  reject(camera.replace("4200", "6400")) // High profile
  reject(camera.replace("4200", "4201")) // Reserved bit
  reject(screen.replace("8f36", "9f36")) // Coded height exceeds 1920
  reject(screen.replace("8f36", "8736")) // Interlaced
  reject(screen.dropLast(4)) // Missing crop offsets
  reject(camera, "28ae3c80") // Different SPS
  reject(camera, "28ee3c80") // CABAC
  reject(camera, "28c43c80") // Multiple slice groups
}
