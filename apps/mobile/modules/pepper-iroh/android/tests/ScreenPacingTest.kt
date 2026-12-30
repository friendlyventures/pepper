package com.friendlyventures.pepper.iroh

fun main() {
  val pacing = ScreenPacing()
  check(pacing.delay(0) == null)
  pacing.change()
  check(pacing.begin(0))
  repeat(50) { pacing.change() }
  check(pacing.delay(33_333) == null)
  pacing.finish(true)
  check(pacing.delay(30_000) == 3333L && !pacing.begin(33_333))
  pacing.finish(true)
  check(pacing.delay(500_000) == null)
  pacing.idr()
  check(pacing.begin(500_000))
  pacing.finish(false)
  check(pacing.begin(540_000))
  pacing.resized()
  pacing.finish(true)
  check(pacing.delay(560_000) == null)
  pacing.change()
  check(pacing.begin(580_000))
  // A rotated display can already have a new buffer before the encoder
  // releases the old one. Only a fresh keyframe can start the new size.
  pacing.resized()
  pacing.change()
  check(!pacing.hasFrame && pacing.delay(620_000) == null)
  pacing.finish(true)
  check(!pacing.hasFrame && pacing.begin(620_000) && pacing.hasFrame)
  pacing.finish(true)
  check(pacing.delay(660_000) == null)
  check(ScreenSize.choose(3840, 2160) { _, _ -> true } == ScreenSize(1920, 1080))
  check(ScreenSize.choose(1080, 2400) { w, h -> w <= 720 && h <= 1280 } == ScreenSize(576, 1280))
  check(ScreenSize.choose(1920, 1080) { _, _ -> false } == null)
}
