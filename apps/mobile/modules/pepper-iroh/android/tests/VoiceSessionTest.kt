package com.friendlyventures.pepper.iroh

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

// Standalone JVM regression. Compile alongside VoiceSession.kt and run main.
// No microphone, Android runtime, Rust or network access.
private class Fake : VoiceTransport {
  val dialing = CountDownLatch(1)
  val probing = CountDownLatch(1)
  val finishProbe = CountDownLatch(1)
  val release = CountDownLatch(1)
  var observed = false
  var onHome: (String) -> String? = { null }
  var opened = 0L
  var closed = 0
  var muted = false
  var alive = true
  override fun create(id: ByteArray, caller: Boolean) = ++opened
  override fun offer(handle: Long) = "offer".encodeToByteArray()
  override fun home(handle: Long, json: ByteArray): ByteArray? {
    check(handle == opened)
    return onHome(json.decodeToString())?.encodeToByteArray()
  }
  override fun probe(handle: Long, paired: ByteArray, home: ByteArray): Boolean {
    check(handle == opened)
    probing.countDown()
    return finishProbe.await(3, TimeUnit.SECONDS) && home.decodeToString() == "home"
  }
  override fun confirm(handle: Long, paired: ByteArray, report: ByteArray): ByteArray? {
    check(handle == opened)
    return if (report.decodeToString() == "valid") "revised".encodeToByteArray() else null
  }
  override fun connect(handle: Long, remote: ByteArray, observed: Boolean): Boolean {
    check(handle == opened)
    this.observed = observed
    dialing.countDown()
    return release.await(3, TimeUnit.SECONDS)
  }
  override fun alive(handle: Long) = alive
  override fun mute(handle: Long, muted: Boolean): Boolean {
    this.muted = muted
    return true
  }
  override fun close(handle: Long) {
    closed++
    finishProbe.countDown()
    release.countDown()
  }
}

private fun checkVisual(id: String) {
  val transport = Fake()
  val voice = VoiceSession(transport, { true }, { 0L }) { _, _, _ ->
    object : VoiceAudio {
      override fun start() = true
      override fun close() {}
    }
  }
  var enabled = false
  var started = 0
  var closed = 0
  val visual = object : VoiceVisual {
    override fun enable() = enabled
    override fun start() { started++ }
    override fun close() { closed++ }
  }
  check(voice.consent() && runCatching { voice.open(id, true) { visual } }.isFailure)
  check(transport.closed == 1 && started == 0 && closed == 1)
  enabled = true
  check(voice.consent() && voice.open(id, true) { visual } == "offer")
  check(started == 0 && voice.visual(id) == null)
  check(voice.connect(id, "remote", false))
  check(started == 1 && voice.visual(id) === visual && voice.visual("stale") == null)
  check(voice.detachVisual(id) == null && voice.visual(id) === visual)
  voice.close(id)
  check(closed == 2 && voice.visual(id) == null)
  for (caller in listOf(false, true)) {
    check(voice.consent() && voice.open(id, caller) == "offer")
    check(!voice.adoptVisual(id) { error("not connected") })
    check(voice.connect(id, "remote", true))
    check(!voice.adoptVisual("wrong") { error("another call") })
    if (caller) {
      check(!voice.adoptVisual(id) { null } && voice.alive(id))
      check(voice.adoptVisual(id) { check(it == transport.opened); visual })
      check(voice.adoptVisual(id) { error("duplicate attachment") })
      check(voice.visual(id) === visual && transport.muted)
      check(voice.detachVisual("old") == null && voice.visual(id) === visual)
      check(voice.detachVisual(id) === visual && voice.detachVisual(id) == null)
      check(voice.alive(id) && transport.muted && voice.visual(id) == null)
    } else check(!voice.adoptVisual(id) { error("missing winner event") })
    voice.close(id)
    check(!voice.adoptVisual(id) { error("ended") })
  }
  check(closed == 3)
}

private fun checkDiscovery(id: String) {
  val transport = Fake()
  val paired = "a".repeat(64)
  var starts = 0
  val voice = VoiceSession(transport, { true }, { 0L }) { _, _, _ ->
    object : VoiceAudio {
      override fun start(): Boolean { starts++; return true }
      override fun close() {}
    }
  }
  fun offer() {
    check(voice.consent())
    check(voice.open(id, true) == "offer")
  }
  check(!voice.probe(id, paired, "home"))
  offer()
  var success = true
  val probe = thread { success = voice.probe(id, paired, "home") }
  check(transport.probing.await(2, TimeUnit.SECONDS))
  check(!voice.connect(id, "remote", false))
  voice.close(id)
  probe.join()
  check(!success && transport.closed == 1 && starts == 0)

  offer()
  check(voice.confirm(id, paired, "valid").isEmpty())
  check(!voice.probe("stale", paired, "home"))
  check(voice.probe(id, paired, "home"))
  check(!voice.connect(id, "remote", false, observed = true))
  check(voice.confirm(id, "b".repeat(64), "valid").isEmpty())
  check(voice.confirm("stale", paired, "valid").isEmpty())
  check(voice.confirm(id, paired, "valid") == "revised")
  check(voice.confirm(id, paired, "valid").isEmpty() && starts == 0)
  check(voice.connect(id, "remote", true, observed = true))
  check(transport.observed && transport.muted && starts == 1)
  voice.close(id)

  for (home in listOf("unreachable", "home")) {
    offer()
    check(voice.probe(id, paired, home) == (home == "home"))
    check(voice.confirm(id, paired, "invalid").isEmpty())
    check(voice.confirm(id, paired, "valid").isEmpty())
    check(!voice.connect(id, "remote", false, observed = true))
    check(voice.connect(id, "remote", false) && !transport.observed)
    voice.close(id)
  }
}

private fun checkHome(id: String) {
  val status = """{"op":"status"}"""
  val route = """{"route":1}"""
  val transport = Fake()
  val voice = VoiceSession(transport, { true }, { 0L }) { _, _, _ -> error("unexpected audio") }
  transport.onHome = { error("unexpected request") }
  check(voice.home(id, status).isEmpty())
  check(voice.consent())
  voice.open(id, true)
  check(voice.home("stale", status).isEmpty())
  check(voice.home(id, "$status\u0000").isEmpty())
  check(voice.home(id, "é".repeat(2049)).isEmpty())
  transport.onHome = { if (it == status) route else null }
  check(voice.home(id, "bad").isEmpty())
  check(voice.home(id, status) == route)
  var dialed = true
  val direct = thread { dialed = voice.connect(id, "remote", false) }
  check(transport.dialing.await(2, TimeUnit.SECONDS))
  check(voice.home(id, status) == route)

  // A reply delayed beyond hangup must not be delivered to a new handle,
  // even when that handle uses the same call ID.
  val pending = CountDownLatch(1)
  val finish = CountDownLatch(1)
  transport.onHome = {
    pending.countDown()
    check(finish.await(3, TimeUnit.SECONDS))
    route
  }
  var late = "unexpected"
  val request = thread { late = voice.home(id, status) }
  check(pending.await(2, TimeUnit.SECONDS))
  voice.close(id)
  direct.join()
  check(!dialed && voice.consent())
  voice.open(id, false)
  finish.countDown()
  request.join()
  check(late.isEmpty())
  voice.close(id)
  check(transport.closed == 2)
}

private fun checkLease(id: String) {
  val transport = Fake()
  transport.release.countDown()
  var time = 1000L
  var foreground = true
  var stops = 0
  val voice = VoiceSession(transport, { foreground }, { time }) { _, _, _ ->
    object : VoiceAudio {
      override fun start() = true
      override fun close() { stops++ }
    }
  }
  check(voice.renew(id, 45000.0) == null && voice.consent())
  voice.open(id, true)
  check(voice.renew("wrong", 45000.0) == null)
  val lease = checkNotNull(voice.renew(id, 60000.0))
  check(!lease.retained() && lease.remaining() == 45_000L)
  check(voice.connect(id, "peer", true))
  check(!lease.retained() && lease.muted)
  check(voice.mute(id, false) && !lease.muted)
  foreground = false
  transport.onHome = { "route" }
  check(voice.home(id, "status").isEmpty())
  lease.notified = true
  check(lease.retained() && voice.home(id, "status") == "route")
  time += 40_000
  check(voice.renew(id, 10000.0) === lease)
  time += 9999
  check(lease.retained())
  time++
  check(!lease.retained() && !voice.mute(id, true))
  check(voice.renew(id, 45000.0) == null && stops == 1)
  foreground = true
  check(voice.consent())
  voice.open(id, false)
  val later = checkNotNull(voice.renew(id, 1000.0))
  voice.interrupt(lease)
  check(voice.lease() === later && later.valid())
  check(voice.renew(id, 0.0) == null && !later.valid() && voice.lease() == null)
}

fun main() {
  val id = "3e9df949-76f5-4eab-bd34-2384cd08b9c4"
  checkDiscovery(id)
  checkVisual(id)
  checkHome(id)
  checkLease(id)
  val remote = "answer"
  val transport = Fake()
  var permitted = false
  var time = 0L
  var starts = 0
  var stops = 0
  var interrupt = {}
  lateinit var voice: VoiceSession
  voice = VoiceSession(transport, { permitted }, { time }) { _, _, interrupted ->
    interrupt = interrupted
    object : VoiceAudio {
      override fun start(): Boolean { starts++; return true }
      override fun close() { check(!voice.consent()); stops++ }
    }
  }

  check(!voice.consent())
  permitted = true
  check(runCatching { voice.open(id, true) }.isFailure)
  check(voice.consent())
  time += 60_001
  check(runCatching { voice.open(id, true) }.isFailure)
  check(voice.consent())
  voice.close(id)
  check(runCatching { voice.open(id, true) }.isFailure)
  check(transport.opened == 0L)

  check(voice.consent())
  check(voice.open(id, true) == "offer")
  var accepted = true
  val connecting = thread { accepted = voice.connect(id, remote, false) }
  check(transport.dialing.await(2, TimeUnit.SECONDS))
  voice.close(id)
  connecting.join()
  check(!accepted && starts == 0 && transport.closed == 1)
  check(runCatching { voice.open(id, true) }.isFailure)

  check(voice.consent())
  voice.open(id, false)
  permitted = false
  check(!voice.connect(id, remote, false) && starts == 0)
  permitted = true
  check(voice.consent())
  voice.open(id, false)
  check(voice.connect(id, remote, true))
  check(transport.muted && starts == 1)
  check(voice.mute(id, false) && !transport.muted)
  check(!voice.mute("stale", true) && !transport.muted)
  check(!voice.connect(id, remote, false))
  transport.alive = false
  check(!voice.alive(id) && stops == 0)
  transport.alive = true
  check(voice.alive(id))
  val stale = interrupt
  interrupt()
  check(runCatching { voice.alive(id) }.isFailure)
  check(stops == 1)

  check(voice.consent())
  voice.open(id, true)
  check(voice.connect(id, remote, false))
  stale()
  check(voice.alive(id))
  voice.suspendAudio(destroy = true)
  voice.close(id)
  check(!voice.consent() && starts == stops && transport.closed.toLong() == transport.opened)
}
