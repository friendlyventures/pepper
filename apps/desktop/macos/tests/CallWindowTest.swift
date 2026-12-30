// Run in an interactive Mac login. Uses an isolated call ID and synthetic pixels.
// xcrun swiftc -j 2 ../../mobile/modules/pepper-iroh/ios/CallVideoView.swift macos/Pepper/Bridge/CallWindow.swift tests/CallWindowTest.swift -o /tmp/pepper-call-window
import AppKit
import AVFoundation

@main struct CallWindowTest {
    @MainActor static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        NSApp.finishLaunching()
        let host = CallWindowHost()
        let id = UUID().uuidString
        var returns = 0
        func send(_ request: Int, _ remote: String) {
            host.update(["id": id, "windowRequest": request, "windowGrace": 50.0, "remote": remote,
                         "width": 1280.0, "height": 720.0]) { call, command in
                precondition(call == id && command == "return")
                returns += 1
            }
        }

        send(1, "camera")
        let window = host.viewer!
        precondition(window.level == .floating)
        let stage = window.stage
        stage.layoutSubtreeIfNeeded()
        var pixels: CVPixelBuffer?
        precondition(CVPixelBufferCreate(nil, 1280, 720, kCVPixelFormatType_32BGRA,
            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pixels) == kCVReturnSuccess)
        precondition(!PepperCallVideo.show(pixels, id: id, local: true))
        precondition(PepperCallVideo.show(pixels, id: id, local: false))

        // A handoff clears pixels immediately, while preserving the same window.
        send(1, "off")
        precondition(stage.video.callId.isEmpty && !PepperCallVideo.show(pixels, id: id, local: false))
        send(1, "screen")
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
        precondition(host.viewer === window && PepperCallVideo.needsPresentation(id))
        stage.adjust("native")
        stage.layoutSubtreeIfNeeded()
        precondition(abs(stage.video.frame.width * window.backingScaleFactor - 1280) < 1)

        window.performClose(nil)
        send(1, "screen")
        precondition(host.viewer == nil && returns == 1)
        send(2, "camera")
        precondition(host.viewer != nil)
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.screensDidSleepNotification, object: nil)
        send(2, "camera")
        precondition(host.viewer == nil && returns == 1)
        send(3, "camera")
        send(3, "off")
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
        precondition(host.viewer == nil && returns == 1)
        send(4, "screen")
        host.update([:]) { _, _ in preconditionFailure() }
        precondition(host.viewer == nil && returns == 1 && !PepperCallVideo.show(pixels, id: id, local: false))
        print("Call window handoff and revocation passed")
    }
}
