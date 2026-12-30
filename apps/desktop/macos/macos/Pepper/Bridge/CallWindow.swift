import AppKit

// A second window is a presentation of the existing call, never a second
// connection. Only a new, explicit request may open it. The photo viewer can
// replay setViewerCall, including after a close or lock.
@MainActor final class CallWindowHost {
    static let shared = CallWindowHost()
    private var lastRequest: String?
    private var mainCallExpanded = false
    private(set) var viewer: CallWindow?

    // Escape in the main window is normally forwarded to the chat. Consume
    // it here first so leaving a Space doesn't also collapse the call.
    func exitFullScreenForCall(in window: NSWindow) -> Bool {
        guard mainCallExpanded, window.styleMask.contains(.fullScreen) else { return false }
        window.toggleFullScreen(nil)
        return true
    }

    func update(_ call: [String: Any], action: @escaping (String, String) -> Void) {
        mainCallExpanded = call["expanded"] as? Bool == true
        guard let id = call["id"] as? String, !id.isEmpty,
              let ticket = call["windowRequest"] as? Int, ticket > 0,
              let source = call["remote"] as? String,
              ["camera", "screen", "off"].contains(source) else {
            viewer?.retire()
            return
        }
        let request = "\(id)/\(ticket)"
        if request != lastRequest {
            viewer?.retire()
            lastRequest = request
            guard source != "off" else { action(id, "return"); return }
            let window = CallWindow(id: id, call: call)
            viewer = window
            window.action = { [weak self, weak window] command in
                guard let window, self?.viewer === window else { return }
                if command == "return" || command == "retire" { self?.viewer = nil }
                if command != "retire" { action(id, command) }
            }
            window.refresh(call, source: source)
            window.makeKeyAndOrderFront(nil)
            window.makeFirstResponder(window.stage)
            if call["fullScreen"] as? Bool == true {
                DispatchQueue.main.async { [weak window] in
                    guard let window, window.isVisible, window.action != nil else { return }
                    window.toggleFullScreen(nil)
                }
            }
        } else {
            viewer?.refresh(call, source: source)
        }
    }
}

@MainActor final class CallWindow: NSWindow, NSWindowDelegate, NSToolbarDelegate {
    let stage = CallStage()
    fileprivate var action: ((String) -> Void)?
    private let callID: String
    private var remote = ""
    private var grace: Timer?
    private var pinned = false
    private var pin: NSToolbarItem?

    init(id: String, call: [String: Any]) {
        callID = id
        let size = call["windowSize"] as? [String: NSNumber]
        let available = NSScreen.main?.visibleFrame.size ?? NSSize(width: 960, height: 640)
        let width = min(size?["width"]?.doubleValue ?? 820, available.width)
        let height = min(size?["height"]?.doubleValue ?? 540, available.height - 100)
        super.init(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
                   styleMask: [.titled, .resizable, .closable, .miniaturizable], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isRestorable = false
        tabbingMode = .disallowed
        collectionBehavior = [.fullScreenPrimary]
        pinned = call["fullScreen"] as? Bool != true
        level = pinned ? .floating : .normal
        contentMinSize = NSSize(width: size?["minWidth"]?.doubleValue ?? 320, height: size?["minHeight"]?.doubleValue ?? 200)
        backgroundColor = .black
        contentView = stage
        delegate = self
        let tools = NSToolbar(identifier: "Pepper.CallWindow")
        tools.delegate = self
        tools.displayMode = .iconOnly
        toolbarStyle = .unifiedCompact
        titleVisibility = width < 560 ? .hidden : .visible
        toolbar = tools
        center()
        for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(lock), name: name, object: nil)
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(lock),
            name: Notification.Name("com.apple.screenIsLocked"), object: nil, suspensionBehavior: .deliverImmediately)
    }

    @objc private func lock(_ notification: Notification) { retire() }

    fileprivate func refresh(_ call: [String: Any], source: String) {
        let isScreen = source == "screen"
        let name = call["name"] as? String ?? "Pepper"
        title = source == "off" ? "Waiting for video…" : "\(name) · \(isScreen ? "Shared screen" : "Video")"
        if source != remote {
            stage.reset()
            remote = source
        }
        if source == "off" {
            if grace == nil {
                let ms = call["windowGrace"] as? Double ?? 2000
                grace = Timer.scheduledTimer(withTimeInterval: ms / 1000, repeats: false) { [weak self] _ in
                    MainActor.assumeIsolated { self?.retire() }
                }
            }
            return
        }
        grace?.invalidate()
        grace = nil
        stage.bind(callID, pixels: NSSize(width: call["width"] as? Double ?? 0, height: call["height"] as? Double ?? 0))
    }

    func retire() {
        finish("retire")
        close()
    }

    private func finish(_ reason: String) {
        guard let callback = action else { return }
        action = nil
        grace?.invalidate()
        grace = nil
        stage.reset()
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        DistributedNotificationCenter.default().removeObserver(self)
        callback(reason)
    }

    func windowWillClose(_ notification: Notification) { finish("return") }
    func windowDidResize(_ notification: Notification) {
        titleVisibility = frame.width < 560 ? .hidden : .visible
    }
    func windowDidChangeBackingProperties(_ notification: Notification) { stage.needsLayout = true }
    func windowWillEnterFullScreen(_ notification: Notification) { level = .normal }
    func windowDidExitFullScreen(_ notification: Notification) { level = pinned ? .floating : .normal }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.init("back"), .flexibleSpace, .init("minus"), .init("fit"), .init("native"), .init("plus"),
         .flexibleSpace, .init("pin")]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    private func configure(_ item: NSToolbarItem?, _ label: String, _ symbol: String) {
        item?.label = label
        item?.toolTip = label
        item?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
    }

    private func updatePin() {
        configure(pin, pinned ? "Stop keeping on top" : "Keep on top", pinned ? "pin.fill" : "pin")
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier ident: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: ident)
        item.target = self
        item.action = #selector(performTool)
        switch ident.rawValue {
        case "back": configure(item, "Return to call", "rectangle.portrait.and.arrow.right")
        case "minus": configure(item, "Zoom out (−)", "minus.magnifyingglass")
        case "plus": configure(item, "Zoom in (+)", "plus.magnifyingglass")
        case "fit": configure(item, "Fit to window (0)", "arrow.down.right.and.arrow.up.left")
        case "native": configure(item, "Actual pixels (1)", "1.square")
        case "pin": item.visibilityPriority = .high; pin = item; updatePin()
        default: return nil
        }
        return item
    }

    @objc private func performTool(_ item: NSToolbarItem) {
        switch item.itemIdentifier.rawValue {
        case "back": performClose(nil)
        case "pin":
            pinned.toggle()
            if !styleMask.contains(.fullScreen) { level = pinned ? .floating : .normal }
            updatePin()
        default: stage.adjust(item.itemIdentifier.rawValue)
        }
    }

    override func cancelOperation(_ sender: Any?) {
        if styleMask.contains(.fullScreen) { toggleFullScreen(nil) } else { performClose(nil) }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.intersection([.command, .option, .control]) == .command,
           stage.shortcut(event) { return true }
        return super.performKeyEquivalent(with: event)
    }
}

@MainActor final class CallStage: NSView {
    let video = PepperCallVideo(frame: .zero)
    private var source = NSSize.zero
    private var zoom: CGFloat = 1
    private var actual = false
    private var offset = NSPoint.zero
    private let waiting = NSTextField(labelWithString: "Waiting for video…")

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.masksToBounds = true
        video.contentFit = "contain"
        waiting.textColor = .white
        addSubview(video)
        addSubview(waiting)
    }

    required init?(coder: NSCoder) { nil }
    override var acceptsFirstResponder: Bool { true }

    func bind(_ id: String, pixels: NSSize) {
        video.callId = id
        source = pixels
        waiting.isHidden = pixels.width > 0 && pixels.height > 0
        needsLayout = true
    }

    func reset() {
        video.callId = ""
        source = .zero
        waiting.isHidden = false
        adjust("fit")
    }

    private var nativeScale: CGFloat {
        guard source.width > 0, source.height > 0, !bounds.isEmpty else { return 1 }
        let fit = min(bounds.width / source.width, bounds.height / source.height)
        return 1 / (fit * (window?.backingScaleFactor ?? 1))
    }

    override func layout() {
        super.layout()
        guard !bounds.isEmpty else { return }
        let w = bounds.width, h = bounds.height
        let ratio = source.height > 0 && source.width > 0 ? source.width / source.height : w / h
        let scale = actual ? nativeScale : zoom
        let width = min(w, h * ratio) * scale, height = width / ratio
        let dx = max(0, (width - w) / 2), dy = max(0, (height - h) / 2)
        offset.x = min(dx, max(-dx, offset.x))
        offset.y = min(dy, max(-dy, offset.y))
        video.frame = NSRect(x: bounds.midX - width / 2 + offset.x, y: bounds.midY - height / 2 + offset.y,
                             width: width, height: height)
        waiting.sizeToFit()
        waiting.setFrameOrigin(NSPoint(x: bounds.midX - waiting.frame.width / 2, y: bounds.midY - waiting.frame.height / 2))
    }

    func adjust(_ command: String) {
        if actual { zoom = min(4, nativeScale) }
        actual = command == "native"
        switch command {
        case "minus": zoom = max(1, zoom - 0.5)
        case "plus": zoom = min(4, max(1, zoom + 0.5))
        default: offset = .zero; zoom = 1
        }
        needsLayout = true
    }

    func shortcut(_ event: NSEvent) -> Bool {
        switch event.charactersIgnoringModifiers {
        case "+", "=": adjust("plus")
        case "-": adjust("minus")
        case "0": adjust("fit")
        case "1": adjust("native")
        default: return false
        }
        return true
    }

    override func keyDown(with event: NSEvent) {
        if shortcut(event) { return }
        switch event.keyCode {
        case 123: offset.x += 48
        case 124: offset.x -= 48
        case 125: offset.y += 48
        case 126: offset.y -= 48
        case 53: window?.cancelOperation(nil)
        default: super.keyDown(with: event); return
        }
        needsLayout = true
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        if event.clickCount == 2 { window?.toggleFullScreen(nil) }
    }

    override func mouseDragged(with event: NSEvent) {
        offset.x += event.deltaX
        offset.y -= event.deltaY
        needsLayout = true
    }

    override func scrollWheel(with event: NSEvent) {
        offset.x += event.scrollingDeltaX
        offset.y -= event.scrollingDeltaY
        needsLayout = true
    }
}
