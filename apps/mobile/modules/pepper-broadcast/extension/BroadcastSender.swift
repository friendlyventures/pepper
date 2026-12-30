import ImageIO
import Foundation
import Network
import VideoToolbox

// A broadcast launched from Control Center without a live, authorized
// picker has nowhere to send. Never retry against a later call.
final class BroadcastSender {
  private let queue = DispatchQueue(label: "com.pepper.broadcast.send", qos: .userInitiated)
  private let stream: NWConnection
  private let grant = DispatchSemaphore(value: 0)
  private let watchdog: DispatchSourceTimer
  private let stopped: () -> Void
  private let converter = ScreenRotation()
  private var frames: ScreenFrames?
  private var closed = false
  private var sending = false

  init?(in directory: URL, stopped: @escaping () -> Void) {
    guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil),
          let first = files.first(where: { $0.lastPathComponent.hasPrefix("pb-") }),
          let endpoint = BroadcastPipe.endpoint(first) else { return nil }
    self.stopped = stopped
    stream = NWConnection(to: endpoint, using: .tcp)
    watchdog = DispatchSource.makeTimerSource(queue: queue)
    watchdog.setEventHandler { [weak self] in self?.end(failed: true) }
    watchdog.schedule(deadline: .now() + 4)
    watchdog.resume()
    stream.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .waiting, .cancelled: self?.end(failed: true)
      default: break
      }
    }
    stream.start(queue: queue)
    receive()
  }

  // ReplayKit may deliver only one frame for an idle screen. Wait for
  // consent on its startup callback, never in the host or a video callback.
  func waitForGrant() -> Bool {
    guard grant.wait(timeout: .now() + 2) == .success else { close(); return false }
    return queue.sync { !closed && frames != nil }
  }

  private func receive() {
    stream.receive(minimumIncompleteLength: 1, maximumLength: 1) { [weak self] data, _, done, error in
      guard let self, !self.closed else { return }
      guard let byte = data?.first, !done, error == nil else { self.end(failed: true); return }
      switch byte {
      case BroadcastPipe.start where self.frames == nil:
        self.frames = ScreenFrames(output: { [weak self] in self?.send($0) ?? false }, stopped: { [weak self] in
          self?.queue.async { [weak self] in self?.end(failed: true) }
        })
        self.grant.signal()
      case BroadcastPipe.refresh where self.frames != nil: self.frames?.requestIDR()
      case BroadcastPipe.heartbeat where self.frames != nil: break
      case BroadcastPipe.qualityBase... where self.frames != nil:
        let index = Int(byte - BroadcastPipe.qualityBase)
        guard ScreenQuality.profiles.indices.contains(index) else { self.end(failed: true); return }
        self.frames?.adapt(ScreenQuality.profiles[index])
      default: self.end(failed: true); return
      }
      self.watchdog.schedule(deadline: .now() + 4)
      self.receive()
    }
  }

  // ReplayKit owns the incoming buffer. Finish a bounded copy before its
  // callback returns, even for an already correctly sized NV12 input.
  func accept(_ pixels: CVPixelBuffer, orientation: CGImagePropertyOrientation) {
    queue.sync {
      guard !closed, let frames else { return }
      guard let copy = converter.apply(pixels, .up, copy: true) else { end(failed: true); return }
      frames.queue.sync { frames.accept(copy, orientation: orientation) }
    }
  }

  private func send(_ frame: AppleVideoEncoder.Frame) -> Bool {
    queue.sync {
      guard !closed, !sending, let frames else { return false }
      sending = true
      let data = BroadcastPipe.encode(frame, fast: frames.tiers == 7, overloaded: frames.overloaded)
      stream.send(content: data, completion: .contentProcessed { [weak self] error in
        self?.sending = false
        if error != nil { self?.end(failed: true) }
      })
      return true
    }
  }

  func close() { queue.sync { end(failed: false) } }

  private func end(failed: Bool) {
    guard !closed else { return }
    closed = true
    watchdog.cancel()
    stream.forceCancel()
    guard let frames else {
      // The waiting startup callback reports a missing call itself.
      grant.signal()
      return
    }
    frames.close()
    self.frames = nil
    if failed { DispatchQueue.main.async(execute: stopped) }
  }
}
