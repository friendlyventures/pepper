package com.friendlyventures.pepper.iroh

import org.json.JSONObject
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

// Synthetic visual lifetime. No CameraManager, microphone or network.
fun main() {
  val events = LinkedBlockingQueue<String>()
  val generation = AtomicLong(0)
  val allowed = AtomicBoolean(false)
  val activating = CountDownLatch(1)
  val resumeActivation = CountDownLatch(1)
  val hold = AtomicBoolean(false)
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
          if (local == "camera" && hold.compareAndSet(true, false)) {
            activating.countDown()
            check(resumeActivation.await(2, TimeUnit.SECONDS))
          }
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
    // A pause can complete before an already queued camera request returns.
    // Neither the request in flight nor a second queued one may start capture.
    val results = LinkedBlockingQueue<Boolean>()
    hold.set(true)
    session.setCamera(2, true, false) { results.offer(it) }
    check(activating.await(2, TimeUnit.SECONDS))
    session.setCamera(2, true, false) { results.offer(it) }
    session.pauseVisual()
    session.resumeVisual()
    resumeActivation.countDown()
    repeat(2) { check(results.poll(2, TimeUnit.SECONDS) == false) { "stale camera request survived pause" } }
    check(events.isEmpty() && session.status().local == 0)
    check(camera(2))
    expect("back")
  } finally {
    resumeActivation.countDown()
    session.close()
  }
  expect("hidden", "closed")
  check(!camera(2) && session.status() == VideoState.OFF)
  // Returning to a call answered on the lock screen negotiates visual
  // capability without selecting a camera, a screen, or a second mic.
  val upgrades = LinkedBlockingQueue<String>()
  val adopted = CallVideoSession("id", 7, display, { true }, { error("unexpected camera") },
    object : VideoTransport by control {
      override fun control(handle: Long, json: String): JSONObject? {
        check(handle == 7L)
        val op = JSONObject(json).getString("op")
        if (op == "status") return JSONObject().put("ready", false)
        upgrades.offer(op)
        return JSONObject().put("ok", true)
      }
    })
  check(adopted.adopt())
  check(adopted.status() == VideoState.OFF)
  adopted.close()
  adopted.close()
  check(upgrades.toList() == listOf("upgrade", "detach"))
  println("Visual authorization, flip, path loss, fresh intent, pause and teardown passed")
}
