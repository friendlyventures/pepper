import AppKit
import UniformTypeIdentifiers

@MainActor final class PhotoDrop {
    private static let prefix = "photo-drop:"
    private let editors = NSHashTable<NSTextView>.weakObjects()
    private var editorObserver: CFRunLoopObserver?
    private var hovering: String?
    private var sequence: Int?
    private var recipient: String?
    private var textRecipient: String?
    private weak var textTarget: NSTextView?

    private func route(for view: NSView?) -> String? {
        var current = view
        while let node = current {
            let id = node.accessibilityIdentifier()
            if id.hasPrefix(Self.prefix) { return String(id.dropFirst(Self.prefix.count)) }
            current = node.superview
        }
        return nil
    }

    private func find(in view: NSView, matching: (NSView) -> Bool) -> NSView? {
        guard !view.isHidden else { return nil }
        if matching(view) { return view }
        for child in view.subviews.reversed() {
            if let result = find(in: child, matching: matching) { return result }
        }
        return nil
    }

    // AppKit gives an editable NSTextView priority over its window. Let the
    // chat own file drops even while the composer is editing a caption.
    // React can replace this backing view when the user starts an edit.
    func locateEditors(in root: NSView) {
        if let editor = root as? NSTextView, editor.isEditable, route(for: editor) != nil {
            editors.add(editor)
            if editorObserver == nil {
                let observer = CFRunLoopObserverCreateWithHandler(
                    nil, CFRunLoopActivity.beforeWaiting.rawValue, true, CFIndex.max
                ) { [weak self] observer, _ in
                    MainActor.assumeIsolated {
                        guard let self, self.editors.anyObject != nil else {
                            CFRunLoopObserverInvalidate(observer)
                            self?.editorObserver = nil
                            return
                        }
                        self.updateEditors()
                    }
                }
                editorObserver = observer
                CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
            }
        }
        for child in root.subviews { locateEditors(in: child) }
    }

    // AppKit re-registers asynchronously even in inactive windows where
    // windowDidUpdate doesn't run. Only check editors found at layout.
    func updateEditors() {
        for editor in editors.allObjects where editor.window != nil && !editor.registeredDraggedTypes.isEmpty {
            if route(for: editor) != nil { editor.unregisterDraggedTypes() }
        }
    }

    func pick(in window: NSWindow, composer: String) {
        guard window.attachedSheet == nil, let root = window.contentView,
              let pane = find(in: root, matching: { $0.accessibilityIdentifier() == Self.prefix + composer })
        else { return }
        let panel = NSOpenPanel()
        let stillOnly = PhotoPaste.stillOnly(composer)
        panel.allowedContentTypes = stillOnly ? [.jpeg, .png, .heic, .tiff, .bmp, .webP] : [.image, .movie]
        panel.allowsMultipleSelection = !stillOnly
        panel.canChooseDirectories = false
        panel.prompt = "Add"
        panel.beginSheetModal(for: window) { [weak pane] response in
            guard response == .OK, pane?.window === window,
                  pane?.accessibilityIdentifier() == Self.prefix + composer else { return }
            PhotoPaste.pick(panel.urls, composer: composer, emit: MacWindow.photoPaste)
        }
    }

    func exit() {
        if let hovering { MacWindow.photoPaste(["composer": hovering, "hover": false]) }
        hovering = nil
    }

    func update(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard let window = sender.draggingDestinationWindow, window.attachedSheet == nil,
              let root = window.contentView,
              sender.draggingSourceOperationMask.contains(.copy),
              let hit = root.hitTest(root.superview?.convert(sender.draggingLocation, from: nil)
                                     ?? sender.draggingLocation),
              let composer = route(for: hit) else { exit(); return [] }
        // Bind to the first eligible conversation for this drag. Changing
        // conversations while hovering must never retarget the same drop.
        if sequence != sender.draggingSequenceNumber {
            exit()
            sequence = sender.draggingSequenceNumber
            let board = sender.draggingPasteboard
            recipient = composer.hasPrefix("photo-composer:") && PhotoPaste.accepts(board) ? composer : nil
            // Finder can also advertise a string containing the path. Never
            // use that representation of a file, URL or promise as text.
            textRecipient = board.availableType(from: PhotoPaste.dragTypes + [.URL]) == nil &&
                board.availableType(from: [.string]) != nil ? composer : nil
        }
        textTarget = nil
        if textRecipient == composer, let editor = hit as? NSTextView, editor.isEditable {
            textTarget = editor
            return .copy
        }
        guard recipient == composer else { exit(); return [] }
        if hovering != composer {
            hovering = composer
            MacWindow.photoPaste(["composer": composer, "hover": true])
        }
        return .copy
    }

    func perform(_ sender: NSDraggingInfo) -> Bool {
        defer { exit() }
        guard update(sender) == .copy else { return false }
        if let editor = textTarget, let text = sender.draggingPasteboard.string(forType: .string) {
            let point = editor.convert(sender.draggingLocation, from: nil)
            let index = editor.characterIndexForInsertion(at: point)
            editor.insertText(text, replacementRange: NSRange(location: index, length: 0))
            return true
        }
        guard let hovering else { return false }
        return PhotoPaste.handle(sender.draggingPasteboard, composer: hovering, drop: true, emit: MacWindow.photoPaste)
    }
}

extension AppDelegate: NSDraggingDestination {
    func preparePhotoEditor() {
        if let root = chats.contentView { photoDrop.locateEditors(in: root) }
        photoDrop.updateEditors()
    }

    func pickPhotos(_ composer: String) { photoDrop.pick(in: chats, composer: composer) }
    func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { photoDrop.update(sender) }
    func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { photoDrop.update(sender) }
    func draggingExited(_ sender: NSDraggingInfo?) { photoDrop.exit() }
    func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { photoDrop.update(sender) == .copy }
    func performDragOperation(_ sender: NSDraggingInfo) -> Bool { photoDrop.perform(sender) }
}
