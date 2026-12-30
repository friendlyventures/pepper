import AVFoundation
#if os(iOS)
import UIKit
#endif

// Start and stop run on the supplied serial queue, also the sample delegate
// queue. Deliver only upright, unmirrored NV12. Front is for local preview.
protocol AppleCameraSource: AnyObject {
  func start(position: AVCaptureDevice.Position, queue: DispatchQueue,
             active: @escaping () -> Bool, interrupted: @escaping () -> Void,
             frame: @escaping (CVPixelBuffer, CMTime, Int, Bool) -> Void) -> Bool
  func stop()
}

final class AppleCameraCapture: NSObject, AppleCameraSource, AVCaptureVideoDataOutputSampleBufferDelegate {
  private var session: AVCaptureSession?
  private var video: AVCaptureVideoDataOutput?
  private var observers: [NSObjectProtocol] = []
  private var rotationCoordinator: AnyObject?
  private var rotationObserver: NSKeyValueObservation?
  private var rotation = 0
  private var front = false
  private var frame: ((CVPixelBuffer, CMTime, Int, Bool) -> Void)?

  func start(position: AVCaptureDevice.Position, queue: DispatchQueue,
             active: @escaping () -> Bool, interrupted: @escaping () -> Void,
             frame: @escaping (CVPixelBuffer, CMTime, Int, Bool) -> Void) -> Bool {
    guard active(), AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
          let device = Self.choose(position), let input = try? AVCaptureDeviceInput(device: device),
          active() else { return false }
    let session = AVCaptureSession()
    self.session = session
    #if os(iOS)
    // Only the voice engine owns the shared app audio session. Do not
    // configure it, select a microphone, or create a private audio session.
    session.automaticallyConfiguresApplicationAudioSession = false
    #endif
    guard session.canAddInput(input) else { return false }
    session.addInput(input)
    let presets: [AVCaptureSession.Preset] = [.hd1280x720, .vga640x480]
    guard let preset = presets.first(where: session.canSetSessionPreset) else { return false }
    session.sessionPreset = preset

    let video = AVCaptureVideoDataOutput()
    self.video = video
    video.alwaysDiscardsLateVideoFrames = true
    guard session.canAddOutput(video) else { return false }
    session.addOutput(video)
    let formats = [kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
    guard let format = formats.first(where: video.availableVideoPixelFormatTypes.contains),
          let connection = video.connection(with: .video) else { return false }
    video.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: format]
    front = device.position == .front
    if connection.isVideoMirroringSupported {
      connection.automaticallyAdjustsVideoMirroring = false
      connection.isVideoMirrored = false
    }
    if #available(iOS 17.0, *) {
      let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
      rotationCoordinator = coordinator
      guard rotate(coordinator.videoRotationAngleForHorizonLevelCapture, connection) else { return false }
      rotationObserver = coordinator.observe(\.videoRotationAngleForHorizonLevelCapture, options: .new) {
        [weak self, weak connection] _, change in
        guard let angle = change.newValue else { return }
        queue.async { [weak self, weak connection] in
          guard active(), let self, let connection else { return }
          if !self.rotate(angle, connection) { interrupted() }
        }
      }
    } else {
      #if os(iOS)
      guard connection.isVideoOrientationSupported else { return false }
      connection.videoOrientation = .portrait
      watchOrientation(connection, queue: queue, active: active)
      #endif
    }
    for name in [AVCaptureSession.wasInterruptedNotification, AVCaptureSession.runtimeErrorNotification,
                 AVCaptureSession.didStopRunningNotification] {
      observe(name, object: session, interrupted)
    }
    observe(AVCaptureDevice.wasDisconnectedNotification, object: device, interrupted)
    self.frame = frame
    video.setSampleBufferDelegate(self, queue: queue)
    guard active() else { return false }
    session.startRunning()
    #if os(iOS)
    if session.isInterrupted { return false }
    #endif
    return session.isRunning
  }

  // Discovery only. The separate start path is the only place that
  // constructs an input, after permission and the current call grant.
  static func choose(_ position: AVCaptureDevice.Position) -> AVCaptureDevice? {
    if let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position), device.isConnected {
      return device
    }
    #if os(macOS)
    // Desktop webcams can have unspecified position. Never substitute the
    // other side on a phone, or mirror an unknown camera.
    if position == .front, let device = AVCaptureDevice.default(for: .video), device.isConnected,
       device.position != .back, device.deviceType != .deskViewCamera { return device }
    #endif
    return nil
  }

  private func observe(_ name: Notification.Name, object: AnyObject, _ event: @escaping () -> Void) {
    observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: nil) { _ in event() })
  }

  @available(iOS 17.0, *)
  private func rotate(_ angle: CGFloat, _ connection: AVCaptureConnection) -> Bool {
    guard [0, 90, 180, 270].contains(angle) else { return false }
    if connection.videoRotationAngle != angle {
      guard connection.isVideoRotationAngleSupported(angle) else { return false }
      connection.videoRotationAngle = angle
    }
    rotation = Int(angle)
    return true
  }

  #if os(iOS)
  private var legacyRotation = false

  @available(iOS, obsoleted: 17.0)
  private func watchOrientation(_ connection: AVCaptureConnection, queue: DispatchQueue,
                                active: @escaping () -> Bool) {
    legacyRotation = true
    let update: @MainActor () -> Void = { [weak self, weak connection] in
      let orientation: AVCaptureVideoOrientation
      let degrees: Int
      switch UIDevice.current.orientation {
      case .portrait: (orientation, degrees) = (.portrait, 90)
      case .portraitUpsideDown: (orientation, degrees) = (.portraitUpsideDown, 270)
      case .landscapeLeft: (orientation, degrees) = (.landscapeRight, 0)
      case .landscapeRight: (orientation, degrees) = (.landscapeLeft, 180)
      default: return
      }
      queue.async { [weak self, weak connection] in
        guard active(), let self, let connection else { return }
        connection.videoOrientation = orientation
        self.rotation = degrees
      }
    }
    observers.append(NotificationCenter.default.addObserver(forName: UIDevice.orientationDidChangeNotification,
      object: nil, queue: .main) { _ in MainActor.assumeIsolated { update() } })
    DispatchQueue.main.async {
      UIDevice.current.beginGeneratingDeviceOrientationNotifications()
      update()
    }
  }
  #endif

  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer,
                     from connection: AVCaptureConnection) {
    guard let pixels = sample.imageBuffer, sample.presentationTimeStamp.isNumeric else { return }
    frame?(pixels, sample.presentationTimeStamp, rotation, front)
  }

  func stop() {
    frame = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    rotationObserver?.invalidate()
    rotationObserver = nil
    rotationCoordinator = nil
    #if os(iOS)
    if legacyRotation {
      legacyRotation = false
      DispatchQueue.main.async { UIDevice.current.endGeneratingDeviceOrientationNotifications() }
    }
    #endif
    video?.setSampleBufferDelegate(nil, queue: nil)
    session?.stopRunning()
    video = nil
    session = nil
  }
}
