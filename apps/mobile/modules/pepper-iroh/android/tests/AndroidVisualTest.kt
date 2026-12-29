package com.friendlyventures.pepper.iroh

import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

// Synthetic visual lifetime. No CameraManager, microphone or network.
fun main() {
  val events = LinkedBlockingQueue<String>()
  val generation = AtomicLong(0)
  val allowed = AtomicBoolean(false)
  val control = object : VideoTransport {
    var epoch = 0
    var local = "off"
    @Synchronized override fun control(handle: Long, json: String): JSONObject? {
      val cmd = JSONObject(json)
      val result = JSONObject()
      when (cmd.getString("op")) {
        "enable" -> result.put("ok", true)
        "source" -> {
          if (generation.get() != cmd.getLong("generation")) return null
          local = cmd.getString("source")
          result.put("epoch", ++epoch)
        }
        "status" -> result.put("generation", generation.get()).put("ready", generation.get() > 0)
          .put("local", local).put("epoch", epoch)
        else -> error(json)
      }
      return result
    }
    override fun read(handle: Long, fields: LongArray, target: ByteBuffer) = error("unexpected read")
    override fun send(handle: Long, track: VideoTrack, frame: AndroidVideoEncoder.Frame) = error("unexpected send")
  }
  val display = object : VideoDisplay {
    override fun replace(previous: VideoTrack?, next: VideoTrack?) {
      if (next == null) events.offer("hidden")
    }
  }
  val session = CallVideoSession("id", 1, display, allowed::get, {
    object : CallCamera {
      override fun start(track: VideoTrack, front: Boolean, valid: () -> Boolean,
                         send: (AndroidVideoEncoder.Frame) -> Boolean,
                         interrupted: () -> Unit, started: (Boolean) -> Unit) {
        check(valid())
        events.offer(if (front) "front" else "back")
        started(true)
      }
      override fun requestIDR() {}
      override fun close() { events.offer("closed") }
    }
  }, control)
  fun camera(gen: Long, flip: Boolean = false): Boolean {
    val ok = LinkedBlockingQueue<Boolean>()
    session.setCamera(gen, true, flip) { ok.offer(it) }
    return checkNotNull(ok.poll(2, TimeUnit.SECONDS))
  }
  fun expect(vararg names: String) {
    for (name in names) check(events.poll(2, TimeUnit.SECONDS) == name)
  }
  check(session.enable())
  session.start()
  try {
    check(!camera(1))
    generation.set(1)
    check(!camera(1))
    allowed.set(true)
    check(camera(1))
    expect("front")
    check(camera(1, true))
    expect("hidden", "closed", "back")
    generation.set(0)
    expect("hidden", "closed")
    generation.set(2)
    check(!camera(1) && !camera(2, true))
    check(events.poll(250, TimeUnit.MILLISECONDS) == null)
    check(camera(2))
    expect("back")
    session.pauseVisual()
    expect("hidden", "closed")
    check(!camera(2))
    session.resumeVisual()
    check(camera(2))
    expect("back")
  } finally {
    session.close()
  }
  expect("hidden", "closed")
  check(!camera(2) && session.status() == VideoState.OFF)
  println("Visual authorization, flip, path loss, fresh intent, pause and teardown passed")
}
