// Run from apps/desktop/macos in a logged-in macOS session.
// xcrun swiftc -j 2 macos/Pepper/Bridge/{MessageMenu,ReactionPicker}.swift \
//   ../../mobile/modules/pepper-actions/ios/ReactionCatalog.swift tests/MessageDeleteTest.swift -o /tmp/pepper-delete
import AppKit

// Use the production window monitor, menu and sheet without React or a live account.
typealias RCTPromiseResolveBlock = (Any?) -> Void
typealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void
@MainActor final class AppDelegate: NSObject {}
final class PhotoSurface {
    static func find(in view: NSView) -> PhotoSurface? { nil }
    func open() -> Bool { false }
}

@MainActor @main struct MessageDeleteTest {
    static func wait(_ state: String, until ready: () -> Bool) {
        let deadline = Date(timeIntervalSinceNow: 3)
        while !ready() {
            if deadline.timeIntervalSinceNow < 0 {
                print("Timed out waiting for \(state)")
                exit(1)
            }
            if let event = NSApp.nextEvent(matching: .any, until: Date(timeIntervalSinceNow: 0.01),
                                           inMode: .default, dequeue: true) { NSApp.sendEvent(event) }
            NSApp.updateWindows()
        }
    }

    static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        NSApp.finishLaunching()
        let window = NSWindow(contentRect: NSMakeRect(0, 0, 375, 480), styleMask: .titled, backing: .buffered, defer: false)
        let bubble = NSView(frame: NSMakeRect(20, 80, 330, 350))
        let id = "message-menu:sample"
        bubble.setAccessibilityIdentifier(id)
        let anchor = AppDelegate().makeMessageAnchor()
        anchor.setValue(["menuId": id, "deleteScope": "saved"], forKey: "menuOptions")
        var actions: [String] = []
        let callback: @convention(block) ([String: Any]) -> Void = { event in
            if let action = event["action"] as? String { actions.append(action) }
        }
        anchor.setValue(callback, forKey: "onMessageAction")
        bubble.addSubview(anchor)
        window.contentView!.addSubview(bubble)
        MessageMenu.attach(to: window)
        window.orderFront(nil)
        func openMenu() {
            let click = NSEvent.mouseEvent(with: .rightMouseDown, location: NSPoint(x: 130, y: 200),
                modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
            NSApp.postEvent(click, atStart: false)
            wait("message menu") { window.childWindows?.contains(where: { $0 is NSPanel }) == true }
        }
        openMenu()
        precondition(!window.isKeyWindow)
        precondition(MessageMenu.dismiss("delete"))
        wait("confirmation on a non-key chat") { window.attachedSheet?.isVisible == true }
        precondition(actions.isEmpty)
        // Posted events do not grant this command-line host activation.
        NSApp.activate(ignoringOtherApps: true)
        wait("sheet focus") { window.attachedSheet?.isKeyWindow == true }
        let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.attachedSheet!.windowNumber,
            context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53)!
        NSApp.postEvent(escape, atStart: false)
        wait("cancellation") { window.attachedSheet == nil }
        precondition(actions.isEmpty)
        window.makeKey()
        openMenu()
        precondition(MessageMenu.dismiss("delete"))
        wait("second confirmation") { window.attachedSheet?.isVisible == true }
        window.endSheet(window.attachedSheet!, returnCode: .alertFirstButtonReturn)
        wait("confirmed action") { !actions.isEmpty }
        precondition(actions == ["deleteMe"])
        openMenu()
        anchor.removeFromSuperview()
        precondition(!MessageMenu.dismiss("delete") && window.attachedSheet == nil)
        print("Saved Messages delete confirmation passed")
    }
}
