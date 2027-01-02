import AppKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, MacPhotoPicking, NSMenuItemValidation {
    private let reactDelegate = ReactDelegate()
    private var factory: RCTReactNativeFactory?
    let foregroundAlerts = ForegroundAlerts()
    let photoDrop = PhotoDrop()
    private var settingsAvailable = false
    private enum Editor: String {
        case switcher = "quick-switcher"
        case find = "inbox-search"
    }
    private var pendingEditor: Editor?
    private var pendingKeys: [NSEvent] = []
    private var editorDeadline: Timer?
    let chats = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 930, height: 630),
        styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
        backing: .buffered, defer: false
    )

    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        Task.detached(priority: .utility) { MacDraftMedia.cleanAbandonedDrafts() }
        installPushNotifications()
        installMenus()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willSendMenuAction), name: NSMenu.willSendActionNotification, object: nil)
        center.addObserver(self, selector: #selector(didSendMenuAction), name: NSMenu.didSendActionNotification, object: nil)
    }

    func applicationWillTerminate(_ notification: Notification) {
        MacDraftMedia.close()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        reactDelegate.dependencyProvider = RCTAppDependencyProvider()
        let factory = RCTReactNativeFactory(delegate: reactDelegate)
        self.factory = factory
        chats.title = "Pepper"
        chats.delegate = self
        // Links and ordinary text share one selectable paragraph. Receive movement
        // within it as well as AppKit’s cursor updates on entry and focus changes.
        chats.acceptsMouseMovedEvents = true
        chats.contentMinSize = NSSize(width: 320, height: 360)
        chats.titleVisibility = .hidden
        chats.titlebarAppearsTransparent = true
        chats.titlebarSeparatorStyle = .none
        chats.backgroundColor = Self.canvasColor
        chats.tabbingMode = .disallowed
        // React mounts controls after launch, including the expandable theme picker.
        chats.autorecalculatesKeyViewLoop = true
        chats.center()
        chats.setFrameAutosaveName("Chats")
        MacWindow.trackWindow(chats)
        MessageMenu.attach(to: chats)
        chats.contentView = factory.rootViewFactory.view(withModuleName: "Pepper")
        PepperUpdater.shared.start(in: chats)
        chats.registerForDraggedTypes(PhotoPaste.dragTypes + [.string])
        // For notification launches, let the response delegate open Chats
        // only on a normal click. Inline replies can run in the background.
        if notification.userInfo?[NSApplication.launchUserNotificationUserInfoKey] == nil {
            Self.showConversationWindow()
        }
        // AppKit handles clicks inside an already-focused text view without
        // a React focus or responder change, even after scrolling the sidebar.
        NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            if let self, event.window === self.chats,
               let hit = self.chats.contentView?.hitTest(event.locationInWindow), self.isComposer(hit) {
                MacWindow.command("composerFocus")
            }
            return event
        }
        var searchKey: UInt16?
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            // Ignore repeats of the shortcut after focus moves into Search.
            // A fresh slash typed in any editor is still ordinary text.
            if !event.isARepeat { searchKey = nil }
            if let self, event.window === self.chats, self.chats.isKeyWindow,
               event.characters == "/", event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift, .function]) {
                if searchKey == event.keyCode { return nil }
                if self.settingsAvailable, self.pendingEditor == nil, self.chats.attachedSheet == nil,
                   !event.isARepeat, !self.isComposing, !self.isEditingText {
                    searchKey = event.keyCode
                    if !MessageMenu.dismiss() { self.requestFind("searchShortcut") }
                    return nil
                }
            }
            // The menu fires synchronously, but React mounts its search field
            // on a later turn. Don't deliver fast typing or Return to a draft.
            if let self, event.window === self.chats, self.pendingEditor != nil,
               event.modifierFlags.isDisjoint(with: [.command, .control]) {
                if self.pendingKeys.count < 64 { self.pendingKeys.append(event) }
                return nil
            }
            // A field editor's default Tab walks the window's key view loop,
            // including the covered composer. Cycle results here instead.
            if let self, event.window === self.chats, event.keyCode == 48,
               event.modifierFlags.isDisjoint(with: [.command, .option, .control]),
               !self.isComposing {
                let backward = event.modifierFlags.contains(.shift)
                if self.editing(.switcher) {
                    MacWindow.command(backward ? "switchPrevious" : "switchNext")
                    return nil
                }
                if self.sheetTab(backward: backward) { return nil }
            }
            // Holding Return to accept a suggestion must never send the draft
            // on repeat. React Native's key event omits AppKit's repeat bit.
            if let self, event.window === self.chats, event.isARepeat,
               event.keyCode == 36 || event.keyCode == 76,
               event.modifierFlags.isDisjoint(with: [.command, .option, .control, .shift]),
               let editor = self.chats.firstResponder as? NSTextView, !editor.hasMarkedText(),
               self.isComposer(editor) {
                return nil
            }
            // AppKit owns Escape during composition. Otherwise consume it here so
            // the React text field doesn't also resign focus via cancelOperation:.
            guard let self, event.window === self.chats, self.chats.isKeyWindow,
                  event.charactersIgnoringModifiers == "\u{1b}",
                  event.modifierFlags.isDisjoint(with: [.command, .option, .control, .shift]),
                  !self.isComposing
            else { return event }
            if !event.isARepeat && !MessageMenu.dismiss() &&
               !CallWindowHost.shared.exitFullScreenForCall(in: self.chats) {
                MacWindow.command("escape")
            }
            return nil
        }
    }

    // Match React during startup and live resize, before it has painted every pixel.
    private static let canvasColor: NSColor = {
        guard let url = Bundle.main.url(forResource: "pepper", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let palette = try? JSONDecoder().decode([String: [String: String]].self, from: data) else { return .windowBackgroundColor }
        return NSColor(name: nil) { appearance in
            let mode = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "ember" : "cayenne"
            guard let hex = palette[mode]?["background"], let rgb = UInt32(hex.dropFirst(), radix: 16)
            else { return .windowBackgroundColor }
            return NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        }
    }()

    private var isComposing: Bool {
        (chats.firstResponder as? NSTextInputClient)?.hasMarkedText() == true
    }

    private var isEditingText: Bool {
        // Field editors and the multiline composer both own printable keys.
        // A selected paragraph in the transcript is a read-only text view.
        if let text = chats.firstResponder as? NSText { return text.isEditable }
        return chats.firstResponder is NSTextInputClient
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        switch menuItem.action {
        case #selector(pasteInEditor(_:)):
            return NSApp.target(forAction: #selector(NSText.paste(_:))) != nil
        case #selector(showSettings):
            return settingsAvailable && !isComposing && chats.attachedSheet == nil
        case #selector(switchChat):
            return settingsAvailable && chats.isKeyWindow && !isComposing && chats.attachedSheet == nil && pendingEditor == nil
        case #selector(toggleSidebar), #selector(previousChat), #selector(nextChat):
            return chats.isKeyWindow && !isComposing
        default:
            return true
        }
    }

    // Closing the last window keeps the mailbox and its in-progress draft alive.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        dismissPhoto()
        sender.orderOut(nil)
        return false
    }

    @objc static func showConversationWindow() {
        guard let delegate = NSApp.delegate as? AppDelegate else { return }
        delegate.dismissPhoto()
        if NSApp.isHidden { NSApp.unhide(nil) }
        if delegate.chats.isMiniaturized { delegate.chats.deminiaturize(nil) }
        NSApp.activate()
        delegate.chats.makeKeyAndOrderFront(nil)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        // The Dock should bring the current viewer or its save sheet forward.
        if let lightbox {
            (lightbox.attachedSheet ?? lightbox).makeKeyAndOrderFront(nil)
            return false
        }
        Self.showConversationWindow()
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard !urls.isEmpty else { return }
        Self.showConversationWindow()
        for url in urls.prefix(8) { MacWindow.openLink(url) }
    }

    func application(_ application: NSApplication, continue userActivity: NSUserActivity,
                     restorationHandler: @escaping ([any NSUserActivityRestoring]) -> Void) -> Bool {
        guard userActivity.activityType == NSUserActivityTypeBrowsingWeb,
              let url = userActivity.webpageURL else { return false }
        self.application(application, open: [url])
        return true
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            let item = NSMenuItem()
            item.submenu = menu
            bar.addItem(item)
            return menu
        }
        let app = menu("Pepper")
        app.addItem(withTitle: "About Pepper", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        PepperUpdater.shared.addMenuItem(to: app)
        app.addItem(.separator())
        app.addItem(withTitle: "Settings…", action: #selector(showSettings), keyEquivalent: ",").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Pepper", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Pepper", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")
        let file = menu("File")
        file.addItem(withTitle: "New Message", action: #selector(newChat), keyEquivalent: "n")
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(pasteInEditor(_:)), keyEquivalent: "v").target = self
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(withTitle: "Find", action: #selector(findChat), keyEquivalent: "f")
        edit.addItem(withTitle: "Search All Chats", action: #selector(findAllChats), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.shift, .command]
        let view = menu("View")
        view.addItem(withTitle: "Switch Chat…", action: #selector(switchChat), keyEquivalent: "k").target = self
        view.addItem(withTitle: "Toggle Sidebar", action: #selector(toggleSidebar), keyEquivalent: "s")
            .keyEquivalentModifierMask = [.control, .command]
        view.addItem(.separator())
        view.addItem(withTitle: "Previous Chat", action: #selector(previousChat),
                     keyEquivalent: String(NSEvent.SpecialKey.upArrow.unicodeScalar))
            .keyEquivalentModifierMask = [.option, .command]
        view.addItem(withTitle: "Next Chat", action: #selector(nextChat),
                     keyEquivalent: String(NSEvent.SpecialKey.downArrow.unicodeScalar))
            .keyEquivalentModifierMask = [.option, .command]
        let window = menu("Window")
        window.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = window
        NSApp.mainMenu = bar
    }

    // AppKit routes Edit > Paste and the text view's context menu through different
    // selectors. Read only the committed insertion, never the general pasteboard.
    private var finishPaste: (() -> Void)?

    @objc private func willSendMenuAction(_ notification: Notification) {
        finishPaste = nil
        guard let item = notification.userInfo?["MenuItem"] as? NSMenuItem,
              item.action == #selector(pasteInEditor(_:)) || item.action == #selector(NSText.paste(_:)),
              chats.isKeyWindow, let editor = chats.firstResponder as? NSTextView,
              editor.isEditable, !editor.hasMarkedText() else { return }
        var parent = editor.superview
        while let view = parent {
            let id = view.accessibilityIdentifier()
            if id.hasPrefix("text-composer:") || (id.hasPrefix("photo-composer:") && !id.hasPrefix("photo-composer:still:")) {
                let selection = editor.selectedRange()
                let length = editor.textStorage?.length ?? 0
                guard selection.location != NSNotFound, NSMaxRange(selection) <= length else { return }
                finishPaste = { [weak editor] in
                    guard let editor, editor.window?.firstResponder === editor,
                          let storage = editor.textStorage else { return }
                    let count = storage.length - length + selection.length
                    guard (1...4000).contains(count), editor.selectedRange() == NSRange(location: selection.location + count, length: 0)
                    else { return }
                    let range = NSRange(location: selection.location, length: count)
                    MacWindow.textPaste(["composer": id, "insertedText": storage.attributedSubstring(from: range).string])
                }
                return
            }
            parent = view.superview
        }
    }

    @objc private func didSendMenuAction(_ notification: Notification) {
        let finish = finishPaste
        finishPaste = nil
        finish?()
    }

    @objc private func pasteInEditor(_ sender: NSMenuItem) {
        if chats.isKeyWindow, let editor = chats.firstResponder as? NSTextView,
           editor.isEditable, !editor.hasMarkedText() {
            // Multiline TextInput replaces its backing editor. Tag its stable
            // container so only the current composer accepts image data.
            var parent = editor.superview
            while let view = parent {
                let id = view.accessibilityIdentifier()
                if id.hasPrefix("photo-composer:") {
                    if PhotoPaste.handle(.general, composer: id, emit: MacWindow.photoPaste) { return }
                    break
                }
                parent = view.superview
            }
        }
        NSApp.sendAction(#selector(NSText.paste(_:)), to: nil, from: sender)
    }

    private func requestFind(_ command: String) {
        guard pendingEditor == nil else { return }
        if settingsAvailable, chats.attachedSheet == nil, !editing(.find) {
            waitForEditor(.find)
        }
        MacWindow.command(command)
    }

    @objc private func findChat() { Self.showConversationWindow(); requestFind("find") }
    @objc private func findAllChats() { Self.showConversationWindow(); requestFind("findAll") }
    @objc private func newChat() { Self.showConversationWindow(); MacWindow.command("newChat") }
    @objc private func showSettings() { Self.showConversationWindow(); MacWindow.command("settings") }
    func setSettingsAvailable(_ available: Bool) {
        settingsAvailable = available
        if !available { cancelPendingKeys() }
    }

    @objc private func switchChat() {
        waitForEditor(.switcher)
        MacWindow.command("switchChat")
    }

    private func waitForEditor(_ editor: Editor) {
        // A stalled JS bridge or unsuccessful focus must never trap input.
        pendingEditor = editor
        editorDeadline = Timer.scheduledTimer(timeInterval: 1, target: self, selector: #selector(cancelPendingKeys),
                                             userInfo: nil, repeats: false)
    }

    func windowDidResignKey(_ notification: Notification) {
        cancelPendingKeys()
    }

    @objc private func cancelPendingKeys() {
        editorDeadline?.invalidate()
        editorDeadline = nil
        pendingEditor = nil
        pendingKeys.removeAll()
    }

    // A page-sized sheet retains its inbox. Keep AppKit's native focus order
    // and field editors, but wrap inside the sheet instead of entering the draft.
    private func sheetTab(backward: Bool) -> Bool {
        guard chats.isKeyWindow, chats.attachedSheet == nil else { return false }
        var field = chats.firstResponder as? NSView
        if let editor = field as? NSTextView, editor.isFieldEditor {
            field = editor.delegate as? NSView
        }
        guard let field else { return false }
        var parent: NSView? = field
        while let view = parent, view.accessibilityIdentifier() != "compose-sheet",
              view.accessibilityIdentifier() != "location-sheet" {
            parent = view.superview
        }
        guard let sheet = parent else { return false }
        // The field can receive autofocus before AppKit has built the new loop.
        if field.nextValidKeyView == nil { chats.recalculateKeyViewLoop() }
        var cursor = field
        var visited = Set<ObjectIdentifier>()
        while let next = backward ? cursor.previousValidKeyView : cursor.nextValidKeyView,
              next !== field, visited.insert(ObjectIdentifier(next)).inserted {
            if next.isDescendant(of: sheet), !(next is NSScroller), chats.makeFirstResponder(next) {
                next.scrollToVisible(next.bounds)
                break
            }
            cursor = next
        }
        return true
    }

    private func isComposer(_ view: NSView) -> Bool {
        var parent: NSView? = view
        while let current = parent {
            if current.accessibilityIdentifier() == "composer" { return true }
            parent = current.superview
        }
        return false
    }

    private func editing(_ field: Editor) -> Bool {
        guard chats.isKeyWindow, chats.attachedSheet == nil,
              let editor = chats.firstResponder as? NSTextView, editor.isFieldEditor else { return false }
        var view = editor.delegate as? NSView
        while let current = view {
            if current.accessibilityIdentifier() == field.rawValue { return true }
            view = current.superview
        }
        return false
    }

    func finishQuickSwitch(_ ready: Bool) { finishEditor(.switcher, ready: ready) }
    func finishFind(_ ready: Bool) { finishEditor(.find, ready: ready) }

    private func finishEditor(_ editor: Editor, ready: Bool) {
        guard pendingEditor == editor else { return }
        let queued = pendingKeys
        cancelPendingKeys()
        guard ready else { return }
        for event in queued {
            guard editing(editor) else { break }
            NSApp.sendEvent(event)
            if event.keyCode == 53 || event.keyCode == 36 || event.keyCode == 76 { break }
        }
    }
    @objc private func toggleSidebar() { MacWindow.command("toggleSidebar") }
    @objc private func previousChat() { MacWindow.command("previousChat") }
    @objc private func nextChat() { MacWindow.command("nextChat") }

    func setNodeUpdate(_ title: String, ordering: Bool, error: String) {
        PepperUpdater.shared.setNodeUpdate(title, ordering: ordering, error: error)
    }

    func finishNodeUpdate(_ token: String) {
        PepperUpdater.shared.finishNodeUpdate(token)
    }

    func setUpdateBlocked(_ blocked: Bool) {
        PepperUpdater.shared.blocked = blocked
    }
}

private final class ReactDelegate: RCTDefaultReactNativeFactoryDelegate {
    override func sourceURL(for bridge: RCTBridge) -> URL? { bundleURL() }

    override func bundleURL() -> URL? {
        #if DEBUG
        let settings = RCTBundleURLProvider.sharedSettings()
        settings.jsLocation = "localhost:8082"
        return settings.jsBundleURL(forBundleRoot: "index")
        #else
        return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
        #endif
    }
}
