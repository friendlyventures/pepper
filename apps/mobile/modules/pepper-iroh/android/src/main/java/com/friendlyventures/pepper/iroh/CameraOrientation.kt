package com.friendlyventures.pepper.iroh

internal object CameraOrientation {
  // OrientationEventListener reports clockwise angles, opposite to Display.
  // Keep the last stable quadrant when flat or near a diagonal.
  fun device(angle: Int, previous: Int?): Int? {
    if (angle !in 0..359) return previous
    val nearest = (angle + 45) / 90 * 90
    return if (kotlin.math.abs(angle - nearest) <= 30) (360 - nearest) % 360 else previous
  }

  fun encoded(sensor: Int, front: Boolean, device: Int) =
    (sensor + (if (front) device else -device) + 360) % 360

  // Camera2's SurfaceTexture already includes the sensor rotation and a
  // front-lens mirror. As in WebRTC Camera2Session, remove the mirror and
  // apply only the difference between encoded and sensor angles. Preserve
  // the producer's crop and GL vertical flip.
  fun adjust(matrix: FloatArray, front: Boolean, device: Int) {
    if (!front && device == 0) return
    val delta = encoded(0, front, device)
    // Postmultiply by mirror then rotation about (0.5, 0.5). Each row of
    // the column-major texture matrix is independent.
    for (row in 0..3) {
      val x = matrix[row]
      val y = matrix[row + 4]
      val u = if (front) -x else x
      val a = when (delta) { 90 -> y; 180 -> -u; 270 -> -y; else -> u }
      val b = when (delta) { 90 -> -u; 180 -> -y; 270 -> u; else -> y }
      matrix[row] = a
      matrix[row + 4] = b
      matrix[row + 12] += (x + y - a - b) * .5f
    }
  }
}
