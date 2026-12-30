import AppKit
import AVFoundation

// A synthetic direct publication echoed back into a one-slot receive queue.
// Neither the camera nor microphone is ever opened.
private let lock = NSLock()
private var route: UInt64 = 0
private var camera = false
private var presentation = false
private var repairs = 0
private var packet: (PepperVideoMetadata, Data)?

private func move(_ generation: UInt64) {
  lock.withLock {
    route = generation
    camera = false
    presentation = false
    packet = nil
  }
}

@_cdecl("pepper_voice_video")
func fakeControl(_ handle: UInt64, _ json: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  let text = String(cString: json)
  return lock.withLock {
    if text == #"{"op":"upgrade"}"# || text == #"{"op":"detach"}"# {
      return strdup(#"{"ok":true}"#)
    }
    if text.contains("\"enable\"") { return strdup(#"{"ok":true}"#) }
    if text.contains("\"keyframe\"") {
      repairs += 1
      return strdup(#"{"ok":true}"#)
    }
    if text.contains("\"source\"") {
      camera = text.contains("\"camera\"")
      return strdup(#"{"epoch":1}"#)
    }
    let source = presentation ? "screen" : camera ? "camera" : "off"
    return strdup(#"{"generation":\#(route),"ready":\#(route != 0),"local":"\#(source)","remote":"\#(source)","epoch":1,"remoteEpoch":1,"keyframe":false}"#)
  }
}

@_cdecl("pepper_voice_video_send")
func fakeSend(_ handle: UInt64, _ info: UnsafePointer<PepperVideoMetadata>,
              _ data: UnsafePointer<UInt8>, _ length: Int) -> Bool {
  precondition(!Thread.isMainThread)
  return lock.withLock {
    guard camera, info.pointee.generation == route else { return false }
    packet = (info.pointee, Data(bytes: data, count: length))
    return true
  }
}

@_cdecl("pepper_voice_video_read")
func fakeRead(_ handle: UInt64, _ info: UnsafeMutablePointer<PepperVideoMetadata>,
              _ data: UnsafeMutablePointer<UInt8>, _ capacity: Int) -> Int {
  precondition(!Thread.isMainThread && capacity >= 524288)
  return lock.withLock {
    guard let (meta, bytes) = packet else { return 0 }
    info.pointee = meta
    bytes.copyBytes(to: data, count: bytes.count)
    packet = nil
    return bytes.count
  }
}

private final class Source: AppleCameraSource {
  var emit: (() -> Void)?
  let stopped = DispatchSemaphore(value: 0)
  func start(position: AVCaptureDevice.Position, queue: DispatchQueue,
             active: @escaping () -> Bool, interrupted: @escaping () -> Void,
             frame: @escaping (CVPixelBuffer, CMTime, Int, Bool) -> Void) -> Bool {
    emit = {
      var image: CVPixelBuffer?
      precondition(CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &image) == kCVReturnSuccess)
      frame(image!, .zero, 0, true)
    }
    return true
  }
  func stop() { stopped.signal() }
}

@MainActor func testVisualSession(_ id: String) {
  let source = Source()
  var permission = AVAuthorizationStatus.notDetermined
  var grant: ((Bool) -> Void)?
  var results = [Bool]()
  let events = NotificationCenter()
  let session = AppleVisualSession(id: id, handle: 10,
    permission: .init(present: { _ in true }, status: { permission }, request: { grant = $0 }),
    notifications: events, makeSource: { source })
  func start() { session.setCamera(true) { results.append($0 as! Bool) } }
  func until(_ ok: () -> Bool) {
    let end = Date().addingTimeInterval(3)
    while !ok() {
      precondition(Date() < end)
      RunLoop.main.run(until: Date().addingTimeInterval(0.01))
    }
  }

  start()
  precondition(results == [false] && grant == nil)
  move(1)
  start()
  session.setCamera(false) { precondition($0 as? Bool == true) }
  precondition(results == [false, false])
  permission = .authorized
  grant!(true)
  RunLoop.main.run(until: Date().addingTimeInterval(0.03))
  precondition(source.emit == nil)

  _ = NSApplication.shared
  let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 320, height: 240),
                     styleMask: .borderless, backing: .buffered, defer: true)
  func view(_ local: Bool) -> PepperCallVideo {
    let video = PepperCallVideo(frame: win.contentView!.bounds)
    video.callId = id
    video.local = local
    win.contentView!.addSubview(video)
    return video
  }
  let near = view(true), far = view(false)
  far.setFrameSize(NSSize(width: 120, height: 220))
  func hasPixels(_ view: PepperCallVideo) -> Bool {
    view.layer?.sublayers?.contains { $0 is AVSampleBufferDisplayLayer } == true
  }
  start()
  until { results.last == true }
  precondition(session.status()["remoteWidth"] == nil)
  source.emit!()
  until { hasPixels(near) && hasPixels(far) }
  let status = session.status()
  precondition(status["remoteWidth"] as? Int == 320 && status["remoteHeight"] as? Int == 240)
  far.callId = "other"
  precondition(!hasPixels(far))
  lock.withLock { presentation = true }
  let changed = session.status()
  precondition(changed["remote"] as? String == "screen" && changed["remoteWidth"] == nil)
  lock.withLock { presentation = false }
  move(2)
  until { !hasPixels(near) }
  precondition(session.status()["remoteHeight"] == nil)
  precondition(source.stopped.wait(timeout: .now() + 1) == .success)
  source.emit!()
  precondition(session.status()["local"] as? String == "off")
  permission = .notDetermined
  start()
  move(0)
  permission = .authorized
  grant!(true)
  until { results.count == 4 }
  precondition(results.last == false && !hasPixels(near))
  move(3)
  lock.withLock { presentation = true }
  until { session.status()["remote"] as? String == "screen" }
  let previous = lock.withLock { repairs }
  far.callId = id
  until { lock.withLock { repairs > previous } }
  // An empty view left on screen must not flood a stalled sender.
  RunLoop.main.run(until: Date().addingTimeInterval(0.25))
  precondition(lock.withLock { repairs } == previous + 1)
  // If a layout transition hides the view during the final update, a
  // previously rendered image must not suppress a new keyframe request.
  var still: CVPixelBuffer?
  precondition(CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &still) == kCVReturnSuccess)
  precondition(PepperCallVideo.show(still, id: id, local: false))
  precondition(!PepperCallVideo.needsPresentation(id))
  far.setFrameSize(.zero)
  precondition(!PepperCallVideo.show(still, id: id, local: false))
  precondition(!PepperCallVideo.needsPresentation(id))
  far.setFrameSize(NSSize(width: 120, height: 220))
  precondition(!hasPixels(far) && PepperCallVideo.needsPresentation(id))
  until { lock.withLock { repairs > previous + 1 } }
  until { PepperCallVideo.show(still, id: id, local: false) }
  precondition(!PepperCallVideo.needsPresentation(id))
  lock.withLock { presentation = false }
  start()
  until { results.last == true }
  session.setForeground(false)
  precondition(source.stopped.wait(timeout: .now() + 1) == .success)
  start()
  precondition(results.last == false)
  session.setForeground(true)
  precondition(session.status()["local"] as? String == "off")
  permission = .notDetermined
  start()
  session.setForeground(false)
  session.setForeground(true)
  permission = .authorized
  grant!(true)
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  precondition(results.last == false && session.status()["local"] as? String == "off")
  func post(_ name: Notification.Name) { events.post(name: name, object: nil) }
  let locked = Notification.Name("com.apple.screenIsLocked")
  for (interrupt, resume) in [(locked, NSApplication.didBecomeActiveNotification),
                              (NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification),
                              (NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification)] {
    results.removeAll()
    start()
    until { results == [true] }
    post(NSWindow.didMiniaturizeNotification)
    post(NSApplication.didResignActiveNotification)
    precondition(session.status()["local"] as? String == "camera")
    post(interrupt)
    precondition(source.stopped.wait(timeout: .now() + 1) == .success)
    start()
    precondition(results == [true, false])
    post(resume)
    precondition(!lock.withLock { camera } && session.status()["local"] as? String == "off")
  }
  permission = .notDetermined
  results.removeAll()
  start()
  post(locked)
  post(NSWorkspace.sessionDidResignActiveNotification)
  post(NSApplication.didBecomeActiveNotification)
  permission = .authorized
  grant!(true)
  start()
  post(NSWorkspace.sessionDidBecomeActiveNotification)
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  precondition(results == [false, false] && !lock.withLock { camera })
  session.close()
  print("Video consent cancellation, native encode → decode, view rebinding and route retirement passed")
}
