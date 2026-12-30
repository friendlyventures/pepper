import Foundation
import Network

// Only the app owns the Rust publication token. Claim a single connection
// for this picker, then unlink its name even while the call continues.
@MainActor final class BroadcastReceiver {
  typealias Output = (AppleVideoEncoder.Frame) -> Bool
  private let listener: NWListener
  private var socket: URL?
  private var connection: NWConnection?
  private var heartbeat: DispatchSourceTimer?
  private var ended: (() -> Void)?
  private let queue = DispatchQueue(label: "com.pepper.broadcast.receive", qos: .userInitiated)

  init?(in directory: URL, selected: @escaping () -> Output?, stopped: @escaping () -> Void) {
    let file = directory.appendingPathComponent("pb-" + UUID().uuidString.prefix(12))
    guard let endpoint = BroadcastPipe.endpoint(file) else { return nil }
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = endpoint
    guard let listener = try? NWListener(using: parameters) else { return nil }
    // A killed app may leave a stale socket in this private directory.
    guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
    else { return nil }
    for old in files where old.lastPathComponent.hasPrefix("pb-") {
      unlink(old.path)
    }
    self.listener = listener
    socket = file
    ended = stopped
    listener.stateUpdateHandler = { [weak self] state in
      if case .failed = state { DispatchQueue.main.async { self?.fail() } }
    }
    listener.newConnectionHandler = { [weak self] stream in
      DispatchQueue.main.async { [stream] in
        guard let self, self.ended != nil, self.connection == nil else { stream.cancel(); return }
        self.stopListening()
        self.connection = stream
        guard let output = selected(), self.ended != nil else { self.fail(); return }
        stream.stateUpdateHandler = { [weak self] state in
          switch state {
          case .failed, .waiting, .cancelled: DispatchQueue.main.async { self?.fail() }
          default: break
          }
        }
        stream.start(queue: self.queue)
        Self.signal(BroadcastPipe.start, on: stream)
        let timer = DispatchSource.makeTimerSource(queue: .main)
        self.heartbeat = timer
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak stream] in
          if let stream { Self.signal(BroadcastPipe.heartbeat, on: stream) }
        }
        timer.resume()
        Self.receive(stream, output: output)
      }
    }
    listener.start(queue: .main)
  }

  private nonisolated static func signal(_ byte: UInt8, on stream: NWConnection) {
    stream.send(content: Data([byte]), completion: .contentProcessed { error in
      if error != nil { stream.cancel() }
    })
  }

  private nonisolated static func receive(_ stream: NWConnection, output: @escaping Output) {
    let size = BroadcastPipe.headerSize
    stream.receive(minimumIncompleteLength: size, maximumLength: size) { data, _, done, error in
      guard error == nil, !done, let data, let header = BroadcastPipe.Header(data)
      else { stream.cancel(); return }
      stream.receive(minimumIncompleteLength: header.length, maximumLength: header.length) { data, _, done, error in
        guard error == nil, !done, let data, data.count == header.length else { stream.cancel(); return }
        if !output(header.frame(data)) { signal(BroadcastPipe.refresh, on: stream) }
        receive(stream, output: output)
      }
    }
  }

  func requestIDR() {
    if let connection { Self.signal(BroadcastPipe.refresh, on: connection) }
  }

  private func stopListening() {
    listener.cancel()
    if let socket { unlink(socket.path) }
    socket = nil
  }

  private func fail() {
    let callback = ended
    close()
    callback?()
  }

  func close() {
    ended = nil
    stopListening()
    heartbeat?.cancel()
    heartbeat = nil
    connection?.forceCancel()
    connection = nil
  }
}
