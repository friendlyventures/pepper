package com.friendlyventures.pepper.iroh

// Standalone JVM test. Sample six labelled pixels through the same column-
// major UV transform as CameraGl, with GL's top row at y = 1.
private fun pixels(front: Boolean, device: Int, mirrorPreview: Boolean = false): String {
  // Camera2 textures include a vertical flip, sensor orientation (rear 90,
  // front 270), and the front camera's automatic horizontal reflection.
  val matrix = floatArrayOf(
    0f, -1f, 0f, 0f,
    if (front) 1f else -1f, 0f, 0f, 0f,
    0f, 0f, 1f, 0f,
    if (front) 0f else 1f, 1f, 0f, 1f,
  )
  CameraOrientation.adjust(matrix, front, device)
  val rotation = CameraOrientation.encoded(if (front) 270 else 90, front, device)
  val w = if (rotation % 180 == 0) 3 else 2
  val h = 6 / w
  return (0 until h).joinToString("/") { row ->
    buildString {
      for (col in 0 until w) {
        val x = ((if (mirrorPreview && front) w - col - 1 else col) + .5f) / w
        val y = 1 - (row + .5f) / h
        val u = matrix[0] * x + matrix[4] * y + matrix[12]
        val v = matrix[1] * x + matrix[5] * y + matrix[13]
        append("ABCDEF"[(v * 2).toInt() * 3 + (u * 3).toInt()])
      }
    }
  }
}

fun main() {
  check(pixels(false, 0) == "DA/EB/FC")
  check(pixels(true, 0) == "CF/BE/AD")
  check(pixels(false, 180) == "CF/BE/AD")
  check(pixels(true, 180) == "DA/EB/FC")
  for (front in listOf(false, true)) {
    check(pixels(front, 90) == "ABC/DEF")
    check(pixels(front, 270) == "FED/CBA")
  }
  // The outgoing video turns while the preview follows a portrait activity.
  check(CameraOrientation.device(271, 0) == 90)
  check(CameraOrientation.device(92, 0) == 270)
  check(CameraOrientation.device(-1, null) == null)
  check(CameraOrientation.device(315, 90) == 90)
  check(CameraOrientation.device(359, 90) == 0)
  check(pixels(true, 0, mirrorPreview = true) == "FC/EB/DA")
  check(pixels(false, 0, mirrorPreview = true) == "DA/EB/FC")
}
