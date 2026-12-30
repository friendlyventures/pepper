import ImageIO
import ReplayKit

@available(iOS, deprecated: 27)
final class SampleHandler: RPBroadcastSampleHandler {
  private var sender: BroadcastSender?
  private let lock = NSLock()
  private var finished = false

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    guard #unavailable(iOS 27), let directory = BroadcastPipe.directory else { stop(); return }
    guard let channel = BroadcastSender(in: directory, stopped: { [weak self] in self?.stop() }),
          channel.waitForGrant() else { stop(); return }
    sender = channel
  }

  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
    guard sampleBufferType == .video, sampleBuffer.isValid, let image = sampleBuffer.imageBuffer else { return }
    let raw = CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString,
                              attachmentModeOut: nil) as? UInt32
    guard let orientation = CGImagePropertyOrientation(rawValue: raw ?? CGImagePropertyOrientation.up.rawValue)
    else { broadcastPaused(); return }
    sender?.accept(image, orientation: orientation)
  }

  override func broadcastFinished() {
    lock.withLock { finished = true }
    sender?.close()
    sender = nil
  }

  // A pause or lock invalidates this grant. Never silently restart capture.
  override func broadcastPaused() {
    sender?.close()
    sender = nil
    stop()
  }

  private func stop() {
    let first = lock.withLock {
      defer { finished = true }
      return !finished
    }
    guard first else { return }
    finishBroadcastWithError(NSError(domain: BroadcastPipe.bundleID, code: 1,
                                     userInfo: [NSLocalizedDescriptionKey: "Screen sharing ended."]))
  }
}
