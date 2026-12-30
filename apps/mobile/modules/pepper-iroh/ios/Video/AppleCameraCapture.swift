import AVFoundation
#if os(iOS)
import UIKit
#endif

struct CameraQuality: Decodable, Equatable {
  let tier, fps, bitrate: Int

  var valid: Bool {
    (0...4).contains(tier) && fps == [15, 30, 60, 30, 60][tier] && (1...6_000_000).contains(bitrate)
  }
  var width: Int { tier == 0 ? 640 : tier <= 2 ? 1280 : 1920 }
  var height: Int { tier == 0 ? 480 : tier <= 2 ? 720 : 1080 }
  var preset: AVCaptureSession.Preset { tier == 0 ? .vga640x480 : tier <= 2 ? .hd1280x720 : .hd1920x1080 }
}

// Start and stop run on the supplied serial queue, also the sample delegate
// queue. Deliver only upright, unmirrored NV12. Front is for local preview.
protocol AppleCameraSource: AnyObject {
  func start(position: AVCaptureDevice.Position, queue: DispatchQueue,
             active: @escaping () -> Bool, interrupted: @escaping () -> Void,
             frame: @escaping (CVPixelBuffer, CMTime, Int, Bool) -> Void) -> Bool
  var tiers: UInt8 { get }
  func configure(_ quality: CameraQuality) -> Bool
  func stop()
}

extension AppleCameraSource {
  var tiers: UInt8 { 0 }
  func configure(_ quality: CameraQuality) -> Bool { false }
}

final class AppleCameraCapture: NSObject, AppleCameraSource, AVCaptureVideoDataOutputSampleBufferDelegate {
  private var session: AVCaptureSession?
  private var device: AVCaptureDevice?
  private(set) var tiers: UInt8 = 0
  private var blocked: UInt8 = 0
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
    self.device = device
    updateTiers(session, device)
    return session.isRunning
  }

  // Only inspect the selected lens after permission. A preset alone does
  // not imply 60 fps. Negotiate that step once the active format proves it.
  private func updateTiers(_ session: AVCaptureSession, _ device: AVCaptureDevice) {
    var mask: UInt8 = 0
    if session.canSetSessionPreset(.vga640x480) { mask |= 1 }
    if session.canSetSessionPreset(.hd1280x720) { mask |= 2 }
    if session.canSetSessionPreset(.hd1920x1080) { mask |= 8 }
    if device.activeFormat.videoSupportedFrameRateRanges.contains(where: { $0.minFrameRate <= 60 && $0.maxFrameRate >= 60 }) {
      if session.sessionPreset == .hd1280x720 { mask |= 4 }
      if session.sessionPreset == .hd1920x1080 { mask |= 16 }
    }
    tiers = mask & ~blocked
  }

  func configure(_ quality: CameraQuality) -> Bool {
    guard let session, let device, device.isConnected, session.isRunning,
          quality.valid, tiers & (1 << quality.tier) != 0 else { return false }
    if session.sessionPreset != quality.preset {
      guard session.canSetSessionPreset(quality.preset) else { return false }
      session.beginConfiguration()
      session.sessionPreset = quality.preset
      session.commitConfiguration()
    }
    defer { updateTiers(session, device) }
    // An external webcam can be fixed-rate. Software pacing still caps
    // low tiers, but never claim a high rate that cannot be selected.
    let fps = Double(quality.fps)
    if device.activeFormat.videoSupportedFrameRateRanges.contains(where: { $0.minFrameRate <= fps && fps <= $0.maxFrameRate }),
       (try? device.lockForConfiguration()) != nil {
      defer { device.unlockForConfiguration() }
      let duration = CMTime(value: 1, timescale: Int32(quality.fps))
      if device.activeVideoMaxFrameDuration < duration {
        device.activeVideoMaxFrameDuration = duration
      }
      device.activeVideoMinFrameDuration = duration
      device.activeVideoMaxFrameDuration = duration
    } else if quality.fps == 60 {
      blocked |= 1 << quality.tier
      return false
    }
    return true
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
    device = nil
    tiers = 0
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
