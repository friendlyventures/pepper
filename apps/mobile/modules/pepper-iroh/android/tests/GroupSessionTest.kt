package com.friendlyventures.pepper.iroh

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit.SECONDS
import kotlin.concurrent.thread

// Standalone JVM. No Android, Rust, network or microphone. The fake will
// happily accept invalid admission lists, so Kotlin has to reject them.
private class Mesh : GroupTransport {
  private var next = 0L
  val legs = ConcurrentHashMap<Pair<Long, Int>, String>()
  var beforeOffer = {}
  var beforeConnect = {}
  var onClose = {}
  var muted = false
  override fun create() = ++next
  override fun offer(handle: Long, slot: Int, edge: ByteArray, caller: Boolean): ByteArray {
    beforeOffer()
    legs[handle to slot] = edge.decodeToString()
    return "local".encodeToByteArray()
  }
  override fun connect(handle: Long, slot: Int, edge: ByteArray, remote: ByteArray): Boolean {
    beforeConnect()
    return true
  }
  override fun admit(handle: Long, first: ByteArray?, second: ByteArray?) = true
  override fun alive(handle: Long, slot: Int, edge: ByteArray) = legs[handle to slot] == edge.decodeToString()
  override fun revoke(handle: Long, slot: Int, edge: ByteArray) = legs.remove(handle to slot, edge.decodeToString())
  override fun mute(handle: Long, muted: Boolean): Boolean {
    this.muted = muted
    return true
  }
  override fun close(handle: Long) {
    legs.keys.removeIf { it.first == handle }
    onClose()
  }
}

fun main() {
  val id = "2e9df949-76f5-4eab-bd34-2384cd08b9c4"
  val a = id.replaceFirst('2', 'a')
  val b = id.replaceFirst('2', 'b')
  val c = id.replaceFirst('2', 'c')
  var foreground = true
  var time = 10L
  val voice = VoiceSession(VoiceNative, { foreground }, { time }) { _, _, _ -> error("individual audio") }
  val mesh = Mesh()
  var starts = 0
  var stops = 0
  var interrupted = {}
  val group = GroupSession(voice, mesh) { _, _, interrupt ->
    interrupted = interrupt
    object : VoiceAudio {
      override fun start(): Boolean { starts++; return true }
      override fun close() { stops++ }
    }
  }
  fun open() {
    check(voice.consent())
    check(!group.open(id.uppercase()) && group.open(id))
    check(!voice.consent() && !group.open(id))
    check(runCatching { voice.open(a, true) }.exceptionOrNull() is IllegalStateException)
    check(group.mute(id, true) && mesh.muted)
    check(group.offer(id, 1, a, true).isEmpty())
    check(!group.renew(a, 1.0) && group.renew(id, 60000.0))
  }

  check(!group.open(id))
  open()
  check(group.offer(id, 3, a, true).isEmpty())
  check(group.offer(id, 1, id, true).isEmpty())
  check(group.offer(id, 1, a, true) == "local")
  check(group.offer(id, 2, a, false).isEmpty())
  check(group.offer(id, 2, b, false) == "local")
  check(!group.connect(id, 1, b, "remote"))
  check(!group.connect(id, 1, a, "x".repeat(1025)))
  val both = CountDownLatch(2)
  mesh.beforeConnect = { both.countDown(); check(both.await(2, SECONDS)) }
  var connected = false
  val first = thread { connected = group.connect(id, 1, a, "remote") }
  check(group.connect(id, 2, b, "remote"))
  first.join()
  check(connected && starts == 0)
  check(!group.admit(id, b, a, false) && !group.admit(id, a, "", false))
  // A pending admission can carry an old mute snapshot.
  check(group.admit(id, a, b, false) && mesh.muted && starts == 1)
  check(group.mute(id, false) && !mesh.muted)
  check(group.admit(id, a, b, true) && !mesh.muted && starts == 1)
  check(group.revoke(id, 1, a) && group.alive(id, 2, b) && stops == 0)
  check(group.admit(id, "", b, false) && starts == 1)
  check(group.offer(id, 1, a, true).isEmpty())
  check(group.offer(id, 1, c, true) == "local")
  check(!group.revoke(id, 1, a) && !group.close(c))
  check(group.connect(id, 1, c, "remote"))
  val stale = interrupted
  check(group.revoke(id, 2, b) && stops == 1)
  check(group.admit(id, c, "", false) && starts == 2)
  stale()
  check(group.alive(id, 1, c))
  time += 45_000L
  check(!group.renew(id, 1.0) && stops == 2 && mesh.legs.isEmpty())

  // Revocation can precede entry into the native offer function.
  open()
  check(group.revoke(id, 1, c) && group.offer(id, 1, c, true).isEmpty())
  val offering = CountDownLatch(1)
  val release = CountDownLatch(1)
  mesh.beforeOffer = { offering.countDown(); check(release.await(2, SECONDS)) }
  var late = "unexpected"
  val offer = thread { late = group.offer(id, 2, b, true) }
  check(offering.await(2, SECONDS) && group.revoke(id, 2, b))
  release.countDown()
  offer.join()
  check(late.isEmpty() && mesh.legs.isEmpty())

  // Closing a blocked connect must wake the worker. Its late success may
  // not admit a peer into a subsequent call, even with the same group ID.
  val dialing = CountDownLatch(1)
  val cancelled = CountDownLatch(1)
  mesh.beforeConnect = { dialing.countDown(); check(cancelled.await(2, SECONDS)) }
  mesh.onClose = { cancelled.countDown() }
  check(group.offer(id, 1, a, true) == "local")
  val dial = thread { connected = group.connect(id, 1, a, "remote") }
  check(dialing.await(2, SECONDS) && group.close(id))
  open()
  dial.join()
  check(!connected && !group.admit(id, a, "", false))
  check(group.offer(id, 2, b, false) == "local" && group.connect(id, 2, b, "remote"))
  check(group.admit(id, "", b, false))
  foreground = false
  check(group.checkDeadline() == null && starts == stops && mesh.legs.isEmpty())
  foreground = true
  open()
  check(group.renew(id, 1000.0))
  time += 1000
  check(group.checkDeadline() == null && group.close(id))
  println("Group consent, admission, parallel connect, revoke, mute, expiry and teardown passed")
}
