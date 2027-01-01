import AppKit
import SwiftUI

extension AppDelegate {
    func makeMessageAnchor() -> NSView { MessageAnchor() }
}

// A non-interactive child of each bubble. AppKit has the actions at mouse
// down, even during a React render. Only the chosen action crosses the bridge.
private final class MessageAnchor: NSView {
    static weak var showingTimes: MessageAnchor?
    @objc var menuOptions: [String: Any]? {
        didSet {
            if (menuOptions?["menuId"] as? String)?.hasPrefix("transcript:") == true,
               menuOptions?["showingTimes"] as? Bool == true {
                Self.showingTimes = self
            } else if Self.showingTimes === self {
                Self.showingTimes = nil
            }
        }
    }
    @objc var onMessageAction: (([String: Any]) -> Void)?
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil, let id = menuOptions?["menuId"] as? String { MessageMenu.detach(id) }
    }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    // A layout correction or a new message also moves the scroll view.
    // Only a deliberate vertical gesture in this transcript dismisses times.
    static func hideTimes(on event: NSEvent, in window: NSWindow) {
        guard let anchor = showingTimes, anchor.window === window, event.window === window,
              let id = anchor.menuOptions?["menuId"] as? String, let root = window.contentView else { return }
        var view = root.hitTest(root.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow)
        if event.type == .leftMouseDown && !(view is NSScroller) { return }
        while let current = view {
            if current.accessibilityIdentifier() == id {
                showingTimes = nil
                anchor.onMessageAction?(["action": "hideTimes"])
                return
            }
            view = current.superview
        }
    }

    // Fabric wraps a legacy native view in an interop container. Search only
    // the clicked bubble and stop at its own anchor, never a neighboring row.
    static func find(in view: NSView) -> MessageAnchor? {
        if let anchor = view as? MessageAnchor { return anchor }
        for child in view.subviews {
            if let anchor = find(in: child) { return anchor }
        }
        return nil
    }
}

// Sample only the sidebar's mounted rows, just before and after React commits
// a pin. The avatar changes parents, so match by peer instead of view identity.
@MainActor
private enum PinMotion {
    private static func animate(_ layer: CALayer, _ key: String, from: CGFloat, to: CGFloat) {
        let spring = CASpringAnimation(keyPath: key)
        spring.fromValue = from
        spring.toValue = to
        spring.mass = 1
        spring.stiffness = 400
        spring.damping = 40
        spring.duration = 0.417
        layer.add(spring, forKey: "pin." + key)
    }

    // Keep preview text clear of the adjacent moving row.
    private static func clipRow(_ layer: CALayer, entering: Bool) {
        guard layer.mask == nil else { return }
        let mask = CALayer()
        mask.backgroundColor = NSColor.black.cgColor
        mask.anchorPoint = .zero
        mask.bounds = layer.bounds
        let height = layer.bounds.height
        if !entering { mask.bounds.size.height = 0 }
        CATransaction.begin()
        CATransaction.setCompletionBlock {
            if layer.mask === mask { layer.mask = nil }
        }
        layer.mask = mask
        animate(mask, "bounds.size.height", from: entering ? 0 : height, to: entering ? height : 0)
        CATransaction.commit()
    }

    private static func visit(_ view: NSView, _ body: (NSView, String, Bool) -> Void) {
        if view.accessibilityIdentifier().hasPrefix("chat-menu:"),
           let options = MessageAnchor.find(in: view)?.menuOptions,
           let peer = options["peer"] as? String, let pinned = options["pinned"] as? Bool {
            body(view, peer, pinned)
        } else {
            for child in view.subviews { visit(child, body) }
        }
    }

    static func capture(_ source: NSView, peer: String, pinned: Bool, gridShift: CGFloat) {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
              let scroll = source.enclosingScrollView, let document = scroll.documentView,
              let stage = document.layer else { return }
        let viewport = document.visibleRect.insetBy(dx: 0, dy: -150)
        var frames = [String: CGRect]()
        visit(document) { row, id, _ in
            let frame = row.convert(row.bounds, to: document)
            if frame.intersects(viewport) { frames[id] = frame }
        }
        guard let origin = frames[peer] else { return }
        let image = source.bitmapImageRepForCachingDisplay(in: source.bounds)
        if let image { source.cacheDisplay(in: source.bounds, to: image) }
        // As with message deletion, observe layout before the frame is presented.
        let deadline = CACurrentMediaTime() + 0.6
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) {
            [weak source, weak document, weak stage] observer, _ in
            MainActor.assumeIsolated {
                guard let document, document.window != nil, let stage, CACurrentMediaTime() < deadline,
                      !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else {
                    CFRunLoopObserverInvalidate(observer)
                    return
                }
                if let source, source.isDescendant(of: document),
                   let options = MessageAnchor.find(in: source)?.menuOptions,
                   options["peer"] as? String == peer, options["pinned"] as? Bool == pinned { return }
                CFRunLoopObserverInvalidate(observer)
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                defer { CATransaction.commit() }
                visit(document) { row, id, _ in
                    guard let layer = row.layer else { return }
                    if id == peer {
                        if pinned || gridShift > 0 { clipRow(layer, entering: true) }
                        if pinned && gridShift > 0 {
                            animate(layer, "transform.translation.y", from: gridShift, to: 0)
                        }
                        animate(layer, "opacity", from: 0, to: 1)
                    } else if let start = frames[id] {
                        let end = row.convert(row.bounds, to: document)
                        let dx = start.midX - end.midX, dy = start.midY - end.midY
                        if abs(dx) > 0.5 { animate(layer, "transform.translation.x", from: dx, to: 0) }
                        if abs(dy) > 0.5 { animate(layer, "transform.translation.y", from: dy, to: 0) }
                    }
                }
                if let bitmap = image?.cgImage {
                    let outgoing = CALayer()
                    outgoing.frame = origin
                    outgoing.contents = bitmap
                    outgoing.zPosition = 1
                    outgoing.opacity = 0
                    CATransaction.setCompletionBlock { outgoing.removeFromSuperlayer() }
                    stage.addSublayer(outgoing)
                    // When a whole row of pins appears, the departing chat
                    // follows the preceding row down while its gap closes.
                    if !pinned || gridShift > 0 { clipRow(outgoing, entering: false) }
                    if !pinned && gridShift > 0 {
                        animate(outgoing, "transform.translation.y", from: 0, to: gridShift)
                    }
                    animate(outgoing, "opacity", from: 1, to: 0)
                }
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
    }
}

// AppKit keeps focus on the chat row while tracking the menu and its submenu.
@MainActor
private final class ChatMenu: NSObject {
    private var choice: String?

    @objc private func choose(_ item: NSMenuItem) {
        choice = item.representedObject as? String
    }

    func show(_ options: [String: Any], at point: NSPoint) -> String? {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.allowsContextMenuPlugIns = false
        @discardableResult
        func add(_ title: String, action: String, to parent: NSMenu) -> NSMenuItem {
            let item = parent.addItem(withTitle: title, action: #selector(choose(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = action
            return item
        }
        if let pinned = options["pinned"] as? Bool {
            let pin = add(pinned ? "Unpin Chat" : "Pin Chat", action: pinned ? "unpin" : "pin", to: menu)
            pin.image = NSImage(systemSymbolName: pinned ? "pin.slash" : "pin", accessibilityDescription: nil)
        }
        if let choices = options["muteChoices"] as? [String], let first = choices.first {
            if choices.count == 1 {
                let unmute = add(first, action: first, to: menu)
                unmute.image = NSImage(systemSymbolName: "bell", accessibilityDescription: nil)
                if #available(macOS 14.4, *) { unmute.subtitle = options["muteStatus"] as? String }
            } else {
                let mute = menu.addItem(withTitle: "Mute", action: nil, keyEquivalent: "")
                mute.image = NSImage(systemSymbolName: "bell.slash", accessibilityDescription: nil)
                let periods = NSMenu()
                periods.autoenablesItems = false
                periods.allowsContextMenuPlugIns = false
                for title in choices { add(title, action: title, to: periods) }
                mute.submenu = periods
            }
        }
        menu.popUp(positioning: nil, at: point, in: nil)
        return choice
    }
}

// A child panel leaves the transcript's layout, first responder and scroll position alone.
@objc(MessageMenu)
final class MessageMenu: NSObject {
    @objc static func requiresMainQueueSetup() -> Bool { false }

    @MainActor private static var panel: ActionPanel?
    @MainActor private static var completion: RCTPromiseResolveBlock?
    @MainActor private static var account: String?
    @MainActor private static var recent: [String] = []

    private struct InlinePress {
        weak var target: NSView?
        weak var anchor: MessageAnchor?
        let locationInWindow: NSPoint
    }

    // Selectable React text is one NSTextView on Mac. Use its actual glyph
    // layout so wrapped links and code stay clickable without overlay views.
    @MainActor private static func textHit(in paragraph: NSView, at point: NSPoint) -> (offset: Int, range: NSRange)? {
        guard let text = paragraph as? NSTextView ?? paragraph.subviews.compactMap({ $0 as? NSTextView }).first,
              text.isSelectable, let container = text.textContainer, let layout = text.layoutManager else { return nil }
        let local = text.convert(point, from: nil)
        let position = NSPoint(x: local.x - text.textContainerOrigin.x, y: local.y - text.textContainerOrigin.y)
        let glyph = layout.glyphIndex(for: position, in: container)
        // TextKit returns the nearest glyph even in the empty end of a line.
        guard glyph < layout.numberOfGlyphs,
              layout.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).contains(position)
        else { return nil }
        return (layout.characterIndexForGlyph(at: glyph), text.selectedRange())
    }

    // Match TextKit's UTF-16 offset against the rendered runs, not the
    // original Markdown. A preview can refer to a later link in the body.
    private static func clickedLink(in options: [String: Any], offset: Int?, preview: Bool) -> String? {
        if preview { return options["previewHref"] as? String }
        guard let offset, let links = options["copyLinkRanges"] as? [[String: Any]] else { return nil }
        for link in links {
            if let start = link["start"] as? Int, let length = link["length"] as? Int,
               NSLocationInRange(offset, NSRange(location: start, length: length)) {
                return link["href"] as? String
            }
        }
        return nil
    }

    @MainActor static func attach(to window: NSWindow) {
        // Mouse movement can go to the first responder (often the composer).
        // Ask the paragraph under the pointer for its cursor without taking focus.
        NSEvent.addLocalMonitorForEvents(matching: .mouseMoved) { [weak window] event in
            guard let window, window.isKeyWindow, event.window === window,
                  let root = window.contentView, let parent = root.superview,
                  let text = root.hitTest(parent.convert(event.locationInWindow, from: nil)) as? NSTextView,
                  !text.isEditable, text.isSelectable else { return event }
            var ancestor = text.superview
            while let view = ancestor {
                if view.accessibilityIdentifier().hasPrefix("message-menu:") {
                    text.cursorUpdate(with: event)
                    break
                }
                ancestor = view.superview
            }
            return event
        }
        var inlinePress: InlinePress?
        NSEvent.addLocalMonitorForEvents(matching: [.rightMouseDown, .leftMouseDown, .leftMouseUp, .scrollWheel, .keyDown]) { event in
            let press = inlinePress
            inlinePress = nil
            if event.type == .leftMouseUp {
                let point = event.locationInWindow
                if let press, let paragraph = press.target, paragraph.window === window, event.window === window,
                   hypot(point.x - press.locationInWindow.x, point.y - press.locationInWindow.y) < 3,
                   let hit = textHit(in: paragraph, at: press.locationInWindow), hit.range.length == 0 {
                    press.anchor?.onMessageAction?(["offset": hit.offset])
                }
                return event
            }
            if event.type == .scrollWheel {
                if event.momentumPhase.isEmpty && abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX) {
                    MessageAnchor.hideTimes(on: event, in: window)
                }
                // A two-finger click can emit phase-only events and the tail
                // of a previous scroll. Only a new scroll dismisses the menu.
                guard panel != nil, event.window === window, event.momentumPhase.isEmpty,
                      event.phase.isEmpty || event.phase.contains(.began),
                      event.scrollingDeltaX != 0 || event.scrollingDeltaY != 0
                else { return event }
                dismiss()
                return event
            }
            if let panel {
                if event.window === panel {
                    if event.type == .keyDown && event.keyCode == 53 &&
                        (panel.firstResponder as? NSTextInputClient)?.hasMarkedText() != true {
                        dismiss()
                        return nil
                    }
                    return event
                }
                // Let AppDelegate dismiss the menu without also opening search.
                if event.type == .keyDown && (event.keyCode == 53 || event.characters == "/") { return event }
                dismiss()
                if event.type == .leftMouseDown && !event.modifierFlags.contains(.control) {
                    // Pass the first drag or double-click on this message's own
                    // text to AppKit. Other backdrop clicks dismiss only.
                    guard event.window === window, let root = window.contentView,
                          let source = panel.message, source.accessibilityIdentifier() == panel.messageID,
                          let view = root.hitTest(root.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow),
                          view.isDescendant(of: source), textHit(in: view, at: event.locationInWindow) != nil
                    else { return nil }
                    return event
                }
            }
            guard event.window === window, let root = window.contentView,
                  event.type == .rightMouseDown || event.type == .leftMouseDown
            else { return event }
            let secondary = event.type == .rightMouseDown || event.modifierFlags.contains(.control)
            if !secondary { MessageAnchor.hideTimes(on: event, in: window) }
            guard secondary || event.modifierFlags.isDisjoint(with: [.command, .shift, .option]) else { return event }
            let target = root.hitTest(root.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow)
            var view = target
            var paragraph: NSView?
            var preview = false
            while let current = view {
                let id = current.accessibilityIdentifier()
                if secondary, id.hasPrefix("profile-preview:"), let anchor = MessageAnchor.find(in: current),
                   anchor.menuOptions?["menuId"] as? String == id {
                    anchor.onMessageAction?(["action": "preview"])
                    return nil
                }
                if id == "message-inline" { paragraph = current }
                if id == "link-preview" { preview = true }
                // Photos open on mouse down. Consume the event so React
                // doesn't also press the bubble or move the text cursor.
                if !secondary && id == "message-photo" {
                    return PhotoSurface.find(in: current)?.open() == true ? nil : event
                }
                if id.hasPrefix("message-menu:") || (secondary && (id.hasPrefix("chat-menu:") || id.hasPrefix("transcript:") || id.hasPrefix("shared-media:"))),
                   let anchor = MessageAnchor.find(in: current),
                   let options = anchor.menuOptions, options["menuId"] as? String == id {
                    if secondary {
                        // The RN paragraph forwards secondary clicks to NSTextView.
                        // Preserve the native menu for selected words and captions.
                        let hit = (paragraph ?? target).flatMap { textHit(in: $0, at: event.locationInWindow) }
                        if id.hasPrefix("message-menu:"), let hit, NSLocationInRange(hit.offset, hit.range) { return event }
                        let href = clickedLink(in: options, offset: paragraph == nil ? nil : hit?.offset, preview: preview)
                        var menuOptions = options
                        if href != nil { menuOptions["copyLink"] = true }
                        let origin = window.convertPoint(toScreen: event.locationInWindow)
                        present(menuOptions, in: window, at: origin, source: current) { [weak anchor] action in
                            guard let action = action as? String, let anchor, anchor.window === window,
                                  anchor.menuOptions?["menuId"] as? String == options["menuId"] as? String else { return }
                            var result = ["action": action]
                            if action == "copyLink" { result["href"] = href }
                            anchor.onMessageAction?(result)
                        }
                        return nil
                    }
                    if let paragraph, event.clickCount == 1 {
                        inlinePress = InlinePress(target: paragraph, anchor: anchor, locationInWindow: event.locationInWindow)
                    }
                    break
                }
                view = current.superview
            }
            return event
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didResignActiveNotification,
                                               object: NSApp, queue: .main) { _ in
            MainActor.assumeIsolated { _ = dismiss() }
        }
        for name in [NSWindow.didResignMainNotification, NSWindow.willStartLiveResizeNotification, NSWindow.didResizeNotification,
                     NSWindow.willMoveNotification, NSWindow.willMiniaturizeNotification] {
            NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { _ in
                MainActor.assumeIsolated { _ = dismiss() }
            }
        }
    }

    @MainActor static func detach(_ id: String) {
        if panel?.messageID == id { dismiss() }
    }

    @discardableResult
    @MainActor static func dismiss(_ action: String? = nil) -> Bool {
        guard let current = panel else { return false }
        panel = nil
        current.focusBackdrop?.retire()
        let parent = current.parent
        parent?.removeChildWindow(current)
        current.orderOut(nil)
        if NSApp.isActive && parent?.isMainWindow == true { parent?.makeKey() }
        completion?(action)
        completion = nil
        return true
    }

    @objc(show:resolve:reject:)
    func show(_ options: [String: Any], resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            // Keyboard and accessibility invocation have no pointer location.
            guard let window = NSApp.keyWindow else { resolve(nil); return }
            var point = NSEvent.mouseLocation
            if let focus = window.firstResponder as? NSView {
                let clipped = focus.bounds.intersection(focus.visibleRect)
                let rect = window.convertToScreen(focus.convert(clipped.isEmpty ? focus.bounds : clipped, to: nil))
                point = NSPoint(x: rect.midX, y: rect.midY)
            }
            Self.present(options, in: window, at: point, source: window.firstResponder as? NSView, resolve: resolve)
            // Route keyboard navigation to the SwiftUI controls without
            // moving focus into the editor behind the popover.
            if Self.panel?.messageID == options["menuId"] as? String { Self.panel?.makeKey() }
        }
    }

    @objc(confirmSelection:resolve:reject:)
    func confirmSelection(_ options: [String: Any], resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        DispatchQueue.main.async {
            guard let window = NSApp.keyWindow, window.attachedSheet == nil,
                  let count = options["count"] as? Int, count > 0,
                  let choices = options["choices"] as? [[String: String]], !choices.isEmpty
            else { resolve(nil); return }
            let alert = NSAlert()
            alert.window.appearance = window.effectiveAppearance
            alert.messageText = count == 1 ? "Delete message?" : "Delete \(count) messages?"
            alert.informativeText = options["explanation"] as? String ?? "This can’t be undone."
            for choice in choices {
                guard let label = choice["label"], choice["scope"] != nil else { resolve(nil); return }
                let button = alert.addButton(withTitle: label)
                button.hasDestructiveAction = true
                button.keyEquivalent = ""
            }
            alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            alert.beginSheetModal(for: window) { response in
                let index = response.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
                resolve(choices.indices.contains(index) ? choices[index]["scope"] : nil)
            }
        }
    }

    @MainActor private static func present(_ options: [String: Any], in window: NSWindow, at anchor: NSPoint,
                                           source: NSView?, resolve: @escaping RCTPromiseResolveBlock) {
        guard let screen = window.screen, window.isVisible, window.attachedSheet == nil else { resolve(nil); return }
        Self.dismiss()
        let id = options["menuId"] as? String ?? ""
        let shared = id.hasPrefix("shared-media:")
        if shared || id.hasPrefix("transcript:") {
            let showing = options["showingTimes"] as? Bool == true
            let menu = NSMenu()
            menu.autoenablesItems = false
            menu.allowsContextMenuPlugIns = false
            let title = shared ? "Show in Chat" : (showing ? "Hide Times" : "Show Times")
            let item = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
            item.image = NSImage(systemSymbolName: shared ? "bubble.left" : "clock", accessibilityDescription: nil)
            guard menu.popUp(positioning: nil, at: anchor, in: nil) else { resolve(nil); return }
            resolve(shared ? "showInChat" : (showing ? "hideTimes" : "showTimes"))
            return
        }
        if options["pinned"] != nil || options["muteChoices"] != nil {
            let menu = ChatMenu()
            let choice = menu.show(options, at: anchor)
            if choice == "pin" || choice == "unpin", let pinned = options["pinned"] as? Bool,
               let source, let peer = options["peer"] as? String {
                PinMotion.capture(source, peer: peer, pinned: pinned, gridShift: options["gridShift"] as? CGFloat ?? 0)
            }
            resolve(choice)
            return
        }
        if Self.account != options["accountId"] as? String {
            Self.account = options["accountId"] as? String
            Self.recent.removeAll()
        }
        let lift = options["messageLift"] as? [String: CGFloat] ?? [:]
        let menu = Actions(options: options, recent: Self.recent, wave: lift["wave"] ?? 0) { action in
            if action.count == 1 && !selectedReactions(options).contains(action) {
                Self.recent = [action] + Self.recent.filter { $0 != action }.prefix(23)
            }
            Self.dismiss(action)
        }
        let content = NSHostingView(rootView: menu)
        // Bound the glass backdrop itself. Otherwise the expanded panel
        // can leave a square shadow outside the rounded corners.
        content.wantsLayer = true
        content.layer?.cornerCurve = .continuous
        content.layer?.cornerRadius = options["react"] as? Bool == true ? 22 : 16
        content.layer?.masksToBounds = true
        let size = content.fittingSize
        let visible = screen.visibleFrame.insetBy(dx: 4, dy: 4)
        let intersection = visible.intersection(window.frame.insetBy(dx: 4, dy: 4))
        // Reserve enough room for the grid before opening so the chevron
        // stays under the pointer even at the bottom of a compact window.
        let height = max(size.height, menu.expandedHeight)
        let bounds = intersection.width >= size.width && intersection.height >= height ? intersection : visible
        let x = min(max(bounds.minX, anchor.x - size.width / 2), bounds.maxX - size.width)
        let y = anchor.y - size.height >= bounds.minY ? anchor.y - size.height : anchor.y
        var origin = NSPoint(x: x, y: min(max(bounds.minY + height - size.height, y), bounds.maxY - size.height))
        // Keep the clicked message visible. A native child panel can extend
        // beyond a compact window if neither edge has room for the picker.
        var message = source
        while let view = message, view.accessibilityIdentifier() != id { message = view.superview }
        if let message, let gap = lift["gap"], message.window === window, message.bounds.intersects(message.visibleRect) {
            // Unclipped AppKit views can report the *parent's* visible rect.
            let box = window.convertToScreen(message.convert(message.bounds.intersection(message.visibleRect), to: nil))
            if box.minY - gap - height >= bounds.minY {
                origin.y = box.minY - gap - size.height
            } else if box.maxY + gap + height <= bounds.maxY {
                origin.y = box.maxY + gap + height - size.height
            } else if box.maxX + gap + size.width <= bounds.maxX {
                origin.x = box.maxX + gap
            } else if box.minX - gap - size.width >= bounds.minX {
                origin.x = box.minX - gap - size.width
            } else {
                let below = box.minY - gap - height >= visible.minY
                let above = box.maxY + gap + size.height <= visible.maxY
                if above && (!below || bounds.maxY - box.maxY > box.minY - bounds.minY) {
                    origin.y = box.maxY + gap
                } else if below {
                    origin.y = box.minY - gap - size.height
                }
            }
        }
        let panel = ActionPanel(contentRect: NSRect(origin: origin, size: size),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.anchor = (origin.y + size.height, visible.minY)
        panel.message = message
        panel.messageID = options["menuId"] as? String
        panel.backgroundColor = .clear
        panel.becomesKeyOnlyIfNeeded = true
        panel.isOpaque = false
        panel.hasShadow = true
        panel.contentView = content
        panel.isReleasedWhenClosed = false
        let wasKey = window.isKeyWindow
        Self.completion = { [weak window] action in
            guard action as? String == "delete" else { resolve(action); return }
            guard let window, window.isVisible, !window.isMiniaturized, window.attachedSheet == nil,
                  let scope = options["deleteScope"] as? String else { resolve(nil); return }
            // A secondary click can open this nonactivating panel on a background
            // chat. Bring it forward only for the explicit confirmation request.
            if !window.isKeyWindow {
                guard !wasKey else { resolve(nil); return }
                NSApp.activate()
                window.makeKeyAndOrderFront(nil)
            }
            Self.confirmDelete(in: window, scope: scope, name: options["peerName"] as? String ?? "", resolve: resolve)
        }
        Self.panel = panel
        if let message, let host = window.contentView, message.window === window {
            panel.lift(in: host, from: message, anchor: anchor, settings: lift)
        }
        window.addChildWindow(panel, ordered: .above)
        panel.orderFront(nil)
    }

    @MainActor private static func confirmDelete(in window: NSWindow, scope: String, name: String,
                                                 resolve: @escaping RCTPromiseResolveBlock) {
        let alert = NSAlert()
        alert.window.appearance = window.effectiveAppearance
        alert.messageText = "Delete message?"
        var checkbox: NSButton?
        switch scope {
        case "unsent":
            alert.messageText = "Delete unsent message?"
            alert.informativeText = "This removes it from this device."
        case "saved":
            alert.informativeText = "This removes the message from Saved Messages on all your devices. This can’t be undone."
        case "direct":
            alert.informativeText = "This removes the message from all your devices. This can’t be undone."
            let button = NSButton(checkboxWithTitle: "Also delete for " + name, target: nil, action: nil)
            button.state = .on
            button.sizeToFit()
            button.lineBreakMode = .byTruncatingTail
            button.frame.size.width = min(button.frame.width, 246)
            button.toolTip = button.title
            alert.accessoryView = button
            checkbox = button
        case "everyone":
            alert.messageText = "Delete message for everyone?"
            alert.informativeText = "This removes the message for everyone in \(name). This can’t be undone."
        case "me":
            alert.messageText = "Delete message for yourself?"
            alert.informativeText = "This removes the message from all your devices. Other members will still see it."
        default:
            resolve(nil)
            return
        }
        let confirm = alert.addButton(withTitle: scope == "everyone" ? "Delete for Everyone" : "Delete")
        confirm.hasDestructiveAction = true
        confirm.keyEquivalent = ""
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        alert.beginSheetModal(for: window) { response in
            guard response == .alertFirstButtonReturn else { resolve(nil); return }
            resolve(scope == "everyone" || checkbox?.state == .on ? "deleteEveryone" : "deleteMe")
        }
    }

    @MainActor static func focusSearch(_ active: Bool) {
        if active { panel?.makeKey() } else { panel?.parent?.makeKey() }
    }
}

// The selected message stays live in its scroll view. Mask the native
// material around it so no second player or selectable paragraph is needed.
private final class MessageFocus: NSVisualEffectView {
    weak var source: NSView?
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func reveal(_ view: NSView, duration: CGFloat) {
        source = view
        blendingMode = .withinWindow
        material = .popover
        state = .active
        wantsLayer = true
        alphaValue = 0
        if let clip = view.enclosingScrollView?.contentView {
            NotificationCenter.default.addObserver(self, selector: #selector(updateMask),
                name: NSView.boundsDidChangeNotification, object: clip)
        }
        updateMask()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = duration
            animator().alphaValue = 0.76
        }
    }

    @objc private func updateMask() {
        guard let source, source.window === window, source.bounds.intersects(source.visibleRect) else {
            layer?.mask = nil
            return
        }
        let box = convert(source.bounds.intersection(source.visibleRect), from: source).insetBy(dx: -1, dy: -1)
        let path = CGMutablePath()
        path.addRect(bounds)
        path.addRoundedRect(in: box, cornerWidth: 15, cornerHeight: 15)
        let mask = CAShapeLayer()
        mask.fillRule = .evenOdd
        mask.path = path
        mask.frame = bounds
        layer?.mask = mask
    }

    func retire() {
        guard source?.window != nil, NSApp.isActive else {
            removeFromSuperview()
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.16
            animator().alphaValue = 0
        } completionHandler: { [weak self] in
            self?.removeFromSuperview()
        }
    }
}

private final class ActionPanel: NSPanel {
    var focusBackdrop: MessageFocus?
    func lift(in host: NSView, from source: NSView, anchor: CGPoint, settings: [String: CGFloat]) {
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
            let focus = MessageFocus(frame: host.bounds)
            host.addSubview(focus)
            focus.reveal(source, duration: reduced ? 0 : settings["backdrop"] ?? 0.2)
            focusBackdrop = focus
        }
        guard !reduced, let contentView, let layer = contentView.layer else { return }
        let scale = settings["scale"] ?? 0.82
        let duration = settings["spring"] ?? 0.42
        func spring(_ layer: CALayer?, _ key: String, from: CGFloat, to: CGFloat) {
            let motion = CASpringAnimation(keyPath: key)
            motion.stiffness = 400
            motion.damping = 30
            motion.duration = duration
            motion.fromValue = from
            motion.toValue = to
            layer?.add(motion, forKey: "messageLift." + key)
        }
        let point = contentView.convert(convertPoint(fromScreen: anchor), from: nil)
        let x = min(max(0, point.x), layer.bounds.width)
        let y = min(max(0, point.y), layer.bounds.height)
        spring(layer, "transform.translation.x", from: (x - layer.bounds.midX) * (1 - scale), to: 0)
        spring(layer, "transform.translation.y", from: (y - layer.bounds.midY) * (1 - scale), to: 0)
        spring(layer, "transform.scale", from: scale, to: 1)
        spring(source.layer, "transform.scale", from: 0.965, to: 1)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.duration = 0.06
        fade.fromValue = 0
        fade.toValue = 1
        layer.add(fade, forKey: "messageLift.fade")
    }

    weak var message: NSView?
    var messageID: String?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    // NSHostingView automatically resizes the panel for the larger emoji grid.
    // Grow down from the capsule until the window's bottom edge gets in the way.
    var anchor: (top: CGFloat, bottomLimit: CGFloat)?

    override func setFrame(_ frameRect: NSRect, display flag: Bool) {
        var frame = frameRect
        if let anchor { frame.origin.y = max(anchor.bottomLimit, anchor.top - frame.height) }
        super.setFrame(frame, display: flag)
        if isVisible { invalidateShadow() }
    }
}

private func selectedReactions(_ options: [String: Any]) -> [String] {
    if let all = options["mineAll"] as? [String] { return all }
    guard let legacy = options["reaction"] as? String, !legacy.isEmpty else { return [] }
    return [legacy]
}

private struct Actions: View {
    let options: [String: Any]
    let recent: [String]
    let wave: Double
    let choose: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var showing = false
    @State private var hover: String?
    @State private var expanded = false

    private var selected: [String] { selectedReactions(options) }
    private var quick: [String] { options["quickReactions"] as? [String] ?? [] }
    private var reactions: [String] {
        let extras = selected.filter { !quick.contains($0) }
        let remaining = max(0, quick.count - selected.count)
        let unselected = quick.filter { !selected.contains($0) }.prefix(remaining)
        return Array((extras + quick.filter { selected.contains($0) || unselected.contains($0) }).prefix(quick.count))
    }

    var expandedHeight: CGFloat {
        guard options["react"] as? Bool == true else { return 0 }
        return 43 + 4 + ReactionCatalog.pickerHeight
    }

    private var timestamp: String {
        let date = Date(timeIntervalSince1970: (options["createdAt"] as? Double ?? 0) / 1000)
        let calendar = Calendar.current
        let day: String
        if calendar.isDateInToday(date) { day = "Today" }
        else if calendar.isDateInYesterday(date) { day = "Yesterday" }
        else if calendar.isDate(date, equalTo: Date(), toGranularity: .year) {
            day = date.formatted(.dateTime.month(.abbreviated).day())
        } else { day = date.formatted(date: .abbreviated, time: .omitted) }
        return day + " " + date.formatted(date: .omitted, time: .shortened)
    }

    private func color(_ key: String, fallback: Color) -> Color {
        guard let hex = options[key] as? String, let rgb = UInt32(hex.dropFirst(), radix: 16)
        else { return fallback }
        return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }

    private var footer: some View {
        let status = options["status"] as? String ?? "received"
        return HStack(spacing: 12) {
            Group {
                switch status {
                case "saved": Image(systemName: "bookmark.fill")
                case "failed": Image(systemName: "exclamationmark.circle.fill")
                case "queued", "received": Image(systemName: "clock")
                default:
                    HStack(spacing: -7) {
                        Image(systemName: "checkmark")
                        if status == "delivered" || status == "read" { Image(systemName: "checkmark") }
                    }
                }
            }
            .font(.system(size: 13, weight: .semibold)).foregroundStyle(color("receiptColor", fallback: .secondary))
            .frame(width: 18).accessibilityLabel(options["receiptLabel"] as? String ?? "Received")
            Text(timestamp).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).frame(minHeight: 30)
    }

    private func highlight(_ key: String, _ active: Bool) {
        if active { hover = key } else if hover == key { hover = nil }
    }

    private func emoji(_ value: String) -> some View {
        Button { choose(value) } label: {
            Text(value).font(.system(size: 23))
                .scaleEffect(hover == value ? 1.12 : 1)
                .animation(.easeOut(duration: 0.1), value: hover)
                .frame(width: 31, height: 31)
                .background(Color.accentColor.opacity(selected.contains(value) ? 0.25 : 0), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel((selected.contains(value) ? "Remove reaction " : "React with ") + value)
        .accessibilityAddTraits(selected.contains(value) ? .isSelected : [])
        .onHover { highlight(value, $0) }
    }

    private func row(_ id: String, _ title: String, _ icon: String) -> some View {
        Button { choose(id) } label: {
            HStack(spacing: 12) {
                Image(systemName: icon).frame(width: 18)
                Text(title).fixedSize()
                Spacer(minLength: 0)
            }
            .foregroundStyle(id == "delete" ? color("errorColor", fallback: .red) : Color.primary)
            .font(.system(size: 14)).padding(.horizontal, 10).frame(height: 34)
            .background(Color.primary.opacity(hover == id ? 0.09 : 0), in: RoundedRectangle(cornerRadius: 9))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { highlight(id, $0) }
    }

    var body: some View {
        VStack(spacing: 7) {
            if options["react"] as? Bool == true {
                VStack(spacing: 4) {
                    HStack(spacing: 2) {
                        ForEach(reactions, id: \.self) { value in
                            let index = reactions.firstIndex(of: value) ?? 0
                            let delay = wave * Double(index) / Double(max(1, reactions.count))
                            emoji(value)
                                .scaleEffect(showing || reduced ? 1 : 0.28)
                                .opacity(showing || reduced ? 1 : 0)
                                .animation(.spring(duration: 0.38, bounce: 0.24).delay(delay), value: showing)
                        }
                        Button {
                            expanded.toggle()
                            if !expanded { MessageMenu.focusSearch(false) }
                        } label: {
                            Image(systemName: expanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 12, weight: .semibold))
                                .frame(width: 25, height: 25)
                                .background(.secondary.opacity(hover == "more" ? 0.27 : 0.14), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(expanded ? "Fewer reactions" : "More reactions")
                        .help(expanded ? "Fewer reactions" : "More reactions")
                        .onHover { highlight("more", $0) }
                    }
                    if expanded {
                        ReactionPicker(quick: quick + selected.filter { !quick.contains($0) }, recent: recent, choose: choose, emoji: emoji)
                    }
                }
                .padding(.horizontal, 7).padding(.vertical, 6).surface(radius: 22)
            }
            if !expanded {
                VStack(spacing: 0) {
                    if options["reply"] as? Bool == true { row("reply", "Reply", "arrowshape.turn.up.left") }
                    if options["forward"] as? Bool == true { row("forward", "Forward", "arrowshape.turn.up.right") }
                    if options["edit"] as? Bool == true {
                        row("edit", options["caption"] as? Bool == true ? "Edit Caption" : "Edit", "pencil")
                    }
                    if let media = options["copyMedia"] as? String {
                        row("copyMedia", "Copy \(media)", media == "photo" ? "photo" : "video")
                    }
                    if options["copyLink"] as? Bool == true { row("copyLink", "Copy link", "link") }
                    if options["copy"] as? Bool == true { row("copy", "Copy text", "doc.on.doc") }
                    if options["remove"] as? Bool == true { row("remove", "Remove preview", "rectangle.slash") }
                    if options["deleteScope"] is String { row("delete", "Delete…", "trash") }
                    if options["select"] as? Bool == true {
                        row("select", "Select", "checkmark.circle")
                        if let count = options["albumCount"] as? Int, count > 1 {
                            row("selectAlbum", "Select All \(count) Items", "checkmark.circle.fill")
                        }
                    }
                    if options["searchResult"] as? Bool != true {
                        Divider().padding(.horizontal, 9).padding(.vertical, 4)
                        if options["inlineTimes"] as? Bool != true {
                            let showing = options["showingTimes"] as? Bool == true
                            row(showing ? "hideTimes" : "showTimes", showing ? "Hide Times" : "Show Times", "clock")
                        }
                        footer
                    }
                }
                .padding(6).frame(width: 210).surface(radius: 16)
            }
        }
        .fixedSize()
        .onAppear { showing = true }
    }
}

private extension View {
    @ViewBuilder func surface(radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if #available(macOS 26, *) {
            glassEffect(.regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
        }
    }
}
