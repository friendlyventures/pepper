import AppKit
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

struct PhotoMotion {
    let source: ClipSource
    let hasAudio: Bool

    static func read(_ uri: String?) async -> Self? {
        guard let uri, uri.hasPrefix("data:video/mp4;base64,"), let source = ClipSource.decode(uri) else { return nil }
        let asset = source.asset()
        guard let duration = try? await asset.load(.duration), duration.seconds > 0, duration.seconds <= 4,
              let tracks = try? await asset.load(.tracks), tracks.contains(where: { $0.mediaType == .video }) else { return nil }
        return Self(source: source, hasAudio: tracks.contains { $0.mediaType == .audio })
    }
}

enum LightboxItem {
    // The still URI is the only exportable representation, even during playback.
    case photo(CGImage, String, motion: PhotoMotion? = nil)
    case clip(ClipSource, CGSize, loop: Bool, hdrSize: Int)
}

// Both surfaces copy the full attachment, even while showing a thumbnail.
enum MediaClipboard {
    case photo(Data, CGImage)
    case clip(ClipSource, loop: Bool)

    static let clipKind = NSPasteboard.PasteboardType("org.friendlyventures.pepper.clip-kind")

    init?(_ uri: String, kind: String) {
        switch kind {
        case "photo":
            guard let data = PhotoLightbox.photoData(uri), let original = PhotoLightbox.decode(data) else { return nil }
            self = .photo(data, original)
        case "video", "gif":
            guard let source = ClipSource.decode(uri) else { return nil }
            self = .clip(source, loop: kind == "gif")
        default: return nil
        }
    }

    @MainActor func write(to board: NSPasteboard) -> Bool {
        let item = NSPasteboardItem()
        switch self {
        case let .photo(bytes, image):
            let type: UTType = bytes.first == 0x89 ? .png : .jpeg
            guard item.setData(bytes, forType: .init(type.identifier)) else { return false }
            if let tiff = NSImage(cgImage: image, size: .zero).tiffRepresentation {
                item.setData(tiff, forType: .tiff)
            }
        case let .clip(source, loop):
            if let url = source.fileURL {
                return withExtendedLifetime(source) { Self.copyMovie(url, to: board) }
            }
            guard let bytes = source.bytes, item.setData(bytes, forType: .init(UTType.mpeg4Movie.identifier)),
                  item.setString(loop ? "gif" : "video", forType: Self.clipKind) else { return false }
        }
        board.clearContents()
        return board.writeObjects([item])
    }

    // Hand other apps a separate, quarantined copy, never the player's file.
    // On volumes without instant clones, Save As remains available.
    @MainActor private static func copyMovie(_ url: URL, to board: NSPasteboard) -> Bool {
        guard let folder = try? MacDraftMedia.privateFolder() else { return false }
        let temp = folder.appendingPathComponent("attachment")
        let copy = folder.appendingPathComponent("Video.mp4")
        guard clonefile(url.path, temp.path, UInt32(CLONE_NOFOLLOW)) == 0,
              (try? AttachmentData.publish(temp, to: copy)) != nil else {
            try? FileManager.default.removeItem(at: folder)
            return false
        }
        board.clearContents()
        guard board.writeObjects([copy as NSURL]) else {
            try? FileManager.default.removeItem(at: folder)
            return false
        }
        let count = board.changeCount
        Task {
            while board.changeCount == count { try? await Task.sleep(for: .seconds(2)) }
            try? FileManager.default.removeItem(at: folder)
        }
        return true
    }
}

@MainActor protocol LightboxSurface: AnyObject {
    var gallery: String? { get }
    var photoKey: String? { get }
    @discardableResult
    func open() -> Bool
}

extension AppDelegate {
    func makePhotoDeck() -> NSView { PhotoDeck() }
    func makePhotoSurface() -> NSView { PhotoSurface() }
    func makeFlightPhoto() -> NSView { FlightPhoto() }

    // Keyboard and accessibility activation use the same decoded pixels as
    // a pointer click. Match only a mounted photo in this conversation.
    func showPhoto(_ gallery: String, key: String) {
        guard let root = chats.contentView else { return }
        PhotoSurface.find(in: root, gallery: gallery, key: key)?.open()
    }

    // The original card may be offscreen or showing a different album item.
    func showQuotedPhoto(_ gallery: String, key: String) {
        _ = showPhoto(nil, gallery: gallery, key: key)
    }

    var lightbox: PhotoLightbox? { chats.childWindows?.compactMap { $0 as? PhotoLightbox }.first }

    func viewerCall(_ call: [String: Any], action: @escaping (String, String) -> Void) {
        CallWindowHost.shared.update(call) { [weak self] id, command in
            action(id, command)
            if command == "return", self?.chats.attachedSheet == nil {
                self?.chats.makeKeyAndOrderFront(nil)
            }
        }
        lightbox?.canvas?.showCall(call, action: action)
    }

    func showPhoto(_ item: LightboxItem?, gallery: String, key: String) -> Bool {
        guard chats.isKeyWindow, !gallery.isEmpty, lightbox == nil, let screen = chats.screen else { return false }
        let viewer = PhotoLightbox(display: screen, item: item, gallery: gallery, key: key)
        chats.addChildWindow(viewer, ordered: .above)
        NotificationCenter.default.addObserver(viewer, selector: #selector(PhotoLightbox.parentMoved),
            name: NSWindow.didMoveNotification, object: chats)
        // The source thumbnail is only reachable after attaching to its window.
        if item == nil { viewer.refreshPreview(key) }
        viewer.makeKeyAndOrderFront(nil)
        if case let .photo(image, uri, _)? = item,
           max(image.width, image.height) < PhotoLightbox.maxEdge || viewer.canDisplayHDR {
            viewer.load(uri, key: key)
        }
        viewer.send(["open": key, "deferred": item == nil])
        return true
    }

    func refreshVideoPreview(_ gallery: String, key: String) {
        if lightbox?.gallery == gallery { lightbox?.refreshPreview(key) }
    }

    func galleryWindow(_ viewer: String, keys: [String]) {
        galleryWindowWithReply(viewer, keys: keys, canReply: false)
    }

    func galleryWindowWithReply(_ viewer: String, keys: [String], canReply: Bool) {
        galleryWindowWithActions(viewer, keys: keys, canReply: canReply, canShow: false)
    }

    func galleryWindowWithActions(_ viewer: String, keys: [String], canReply: Bool, canShow: Bool) {
        guard let panel = lightbox, panel.token == viewer else { return }
        panel.select(keys, canReply: canReply, canShow: canShow)
    }

    func galleryProgress(_ viewer: String, key: String, label: String, fraction: Double) {
        guard let panel = lightbox, panel.token == viewer else { return }
        panel.progress(key, label: label, fraction: fraction)
    }

    func galleryImage(_ viewer: String, key: String, uri: String, kind: String, width: Double, height: Double, hdrSize: Int) {
        guard let panel = lightbox, panel.token == viewer else { return }
        panel.load(uri, key: key, kind: kind, size: CGSize(width: width, height: height), hdrSize: hdrSize)
    }

    func galleryMotion(_ viewer: String, key: String, still: String, motion: String) {
        guard let panel = lightbox, panel.token == viewer else { return }
        panel.load(still, key: key, motion: motion)
    }

    func dismissPhoto(_ gallery: String) {
        if lightbox?.gallery == gallery { lightbox?.close() }
    }

    func dismissPhoto() { lightbox?.close() }
}

// The thumbnail belongs to the rendered message, with no process-wide cache.
// Keep its full aspect ratio for the lightbox, cropping only in the bubble.
@MainActor private final class PhotoBitmap {
    private var requested = CGSize.zero
    private var image: CGImage?
    private(set) var previewFrame: CGImage?
    private var decoding: Task<Void, Never>?
    let layer = CALayer()
    weak var host: NSView?
    var onDecodeError: (() -> Void)?
    private var key: String?
    private var uri: String?
    private var thumbnail: String?

    // Only the full decode sets image (and can open a lightbox). An encrypted
    // push's validated, tiny JPEG is a temporary backing for this one key.
    func setSource(key: String?, uri: String?, thumbnail: String?) {
        guard key != self.key || uri != self.uri || thumbnail != self.thumbnail else { return }
        let switching = key != self.key || uri != self.uri
        let promoting = key != nil && key == self.key && self.uri == nil && uri != nil
            && thumbnail != nil && thumbnail == self.thumbnail
        if switching {
            decoding?.cancel()
            requested = .zero
            image = nil
        }
        self.key = key
        self.uri = uri
        self.thumbnail = thumbnail
        if image == nil && !promoting {
            let placeholder = thumbnail.flatMap { encoded -> CGImage? in
                guard key != nil, encoded.utf8.count <= 1024 else { return nil }
                return PhotoLightbox.decode("data:image/jpeg;base64," + encoded)
            }
            display(placeholder)
        }
        updateResolution()
    }

    init(host: NSView) {
        self.host = host
        layer.contentsGravity = .resizeAspectFill
        layer.masksToBounds = true
    }
    deinit { decoding?.cancel() }

    func updateResolution() {
        guard let uri, !uri.isEmpty, let host, host.window != nil, !host.bounds.isEmpty else { return }
        let pixels = host.convertToBacking(host.bounds).size
        guard pixels.width > requested.width || pixels.height > requested.height else { return }
        // Grow in steps during live resizing. Never replace sharp pixels with
        // a smaller rendition or blank the previous image during an upgrade.
        let target = CGSize(width: max(requested.width, ceil(pixels.width / 64) * 64),
                            height: max(requested.height, ceil(pixels.height / 64) * 64))
        requested = target
        decoding?.cancel()
        decoding = Task.detached(priority: .userInitiated) { [weak self] in
            guard !Task.isCancelled else { return }
            let image = PhotoLightbox.decode(uri, filling: target)
            await self?.finish(image)
        }
    }

    private func finish(_ image: CGImage?) {
        guard !Task.isCancelled else { return }
        guard let image else {
            if self.image == nil {
                display(nil)
                onDecodeError?()
            }
            return
        }
        self.image = image
        display(image)
    }

    private func display(_ image: CGImage?) {
        previewFrame = image
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.contents = image
        CATransaction.commit()
    }

    func open(gallery: String?, key: String?) -> Bool {
        guard let image, let uri, let gallery, let key,
              let app = host?.window?.delegate as? AppDelegate else { return false }
        return app.showPhoto(.photo(image, uri), gallery: gallery, key: key)
    }
}

// The flight changes size every frame. Keep one decoded photo at its full
// resolution and let Core Animation crop it as the shared clip moves.
private final class FlightPhoto: NSView {
    @objc var uri: String? {
        didSet {
            guard uri != oldValue else { return }
            layer?.contents = uri.flatMap { PhotoLightbox.decode($0) }
        }
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        let bitmap = CALayer()
        bitmap.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
        bitmap.contentsGravity = .resizeAspectFill
        clipsToBounds = true
        layer = bitmap
        wantsLayer = true
    }
    required init?(coder: NSCoder) { fatalError() }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

final class PhotoSurface: NSView, LightboxSurface {
    private lazy var bitmap = PhotoBitmap(host: self)
    @objc var gallery: String?
    var photoKey: String? { source?["key"] }
    @objc var onDecodeError: (([String: Any]) -> Void)?
    // Apply identity and both representations atomically on view reuse.
    @objc var source: [String: String]? {
        didSet { bitmap.setSource(key: photoKey, uri: source?["uri"], thumbnail: source?["thumbnail"]) }
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        layer = bitmap.layer
        wantsLayer = true
        bitmap.onDecodeError = { [weak self] in self?.onDecodeError?([:]) }
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        bitmap.updateResolution()
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        bitmap.updateResolution()
    }
    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        bitmap.updateResolution()
    }

    static func find(in view: NSView, gallery: String? = nil, key: String? = nil) -> LightboxSurface? {
        first(in: view) { surface in
            gallery == nil || (gallery == surface.gallery && key == surface.photoKey) ? surface : nil
        }
    }

    static func first<T>(in view: NSView, matching match: (LightboxSurface) -> T?) -> T? {
        guard !view.isHidden else { return nil }
        if let surface = view as? LightboxSurface, let result = match(surface) { return result }
        for child in view.subviews {
            if let result = first(in: child, matching: match) { return result }
        }
        return nil
    }

    var previewFrame: CGImage? { bitmap.previewFrame }
    func open() -> Bool { bitmap.open(gallery: gallery, key: photoKey) }
}

// The front card owns lightbox activation. Neighbors stay decoded while
// changing depth, so the handoff does not wait for a new image or JS frame.
final class PhotoDeck: NSView, LightboxSurface, MacPhotoDeck {
    private struct Pose: Decodable {
        let x, y, scale, rotation, opacity, reactionOpacity, zIndex: CGFloat

        func toward(_ b: Pose, by t: CGFloat, depth: CGFloat) -> Pose {
            func mix(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * t }
            return Pose(x: mix(x, b.x), y: mix(y, b.y), scale: mix(scale, b.scale),
                        rotation: mix(rotation, b.rotation), opacity: mix(opacity, b.opacity),
                        reactionOpacity: mix(reactionOpacity, b.reactionOpacity), zIndex: depth)
        }
    }
    private struct Motion: Decodable {
        let frames: [[Pose]]
        let joinRadius: CGFloat
        let drag: [CGFloat]
        let duration: Double

        // Use the same depth threshold as the sampled motion, even when
        // the gesture begins partway through a turn.
        var handoff: CGFloat {
            let middle = frames.count / 2
            let side = frames[middle].count / 2
            let swap = frames[middle...].firstIndex { $0[side].zIndex < 4 } ?? middle
            return CGFloat(swap - middle) / CGFloat(middle)
        }

        func pose(_ slot: Int, _ progress: CGFloat) -> Pose? {
            let middle = frames.count / 2
            let sample = (1 + max(-1, min(progress, 1))) * CGFloat(middle)
            // Promote the chosen neighbor from the first fraction of a drag.
            let depth = progress == 0 ? middle :
                progress > 0 ? max(middle + 1, Int(sample)) : min(middle - 1, Int(ceil(sample)))
            let i = frames[depth].count / 2 + slot
            guard frames[depth].indices.contains(i) else { return nil }
            return frames[Int(sample)][i].toward(frames[Int(ceil(sample))][i],
                by: sample - floor(sample), depth: frames[depth][i].zIndex)
        }
    }
    private static var cached: (source: String, table: Motion)?
    private var table: Motion?
    @objc var motion: String? {
        didSet {
            guard let motion else { return }
            if Self.cached?.source != motion,
               let decoded = try? JSONDecoder().decode(Motion.self, from: Data(motion.utf8)) {
                Self.cached = (motion, decoded)
            }
            table = Self.cached?.table
            drawCards()
        }
    }

    private var keys: [String] = []
    private var cards: [String: (frame: CALayer, bitmap: PhotoBitmap)] = [:]
    private weak var movingTray: CALayer?
    private var index = 0
    private var origin = 0
    private var progress: CGFloat = 0
    private var clock: CADisplayLink?
    private var start: CFTimeInterval = 0
    private var from: CGFloat = 0
    private var to: CGFloat = 0
    private var dragging = false
    private struct Tail {
        let origin: Int, target: Int
        let from: CGFloat
        let start: CFTimeInterval
        var duration: CFTimeInterval {
            let distance = abs(CGFloat(target - origin) - from)
            return max(0.08, min(0.16, 0.26 * distance))
        }
        var fraction: CGFloat = 0
    }
    private var tails: [Tail] = []

    private(set) var gallery: String?
    var photoKey: String? { keys.indices.contains(index) ? keys[index] : nil }
    func previewFrame(for key: String) -> CGImage? { cards[key]?.bitmap.previewFrame }
    func open() -> Bool {
        guard !dragging, let photoKey else { return false }
        return cards[photoKey]?.bitmap.open(gallery: gallery, key: photoKey) == true
    }

    @objc var onDecodeError: (([String: Any]) -> Void)?
    @objc var sources: [String: [String: String]]? { didSet { syncCards() } }
    @objc var joinColor: NSColor? { didSet { drawCards() } }
    @objc var cardColor: NSColor? { didSet { drawCards() } }
    @objc var selection: NSDictionary? {
        didSet {
            guard let keys = selection?["keys"] as? [String],
                  let index = selection?["index"] as? Int, keys.indices.contains(index) else { return }
            gallery = selection?["gallery"] as? String
            let step = index - self.index
            let changed = self.keys != keys
            self.keys = keys
            self.index = index
            syncCards()
            guard changed || step != 0 else { return }
            if !changed, abs(step) == 1, step == selection?["direction"] as? Int,
               !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                // Reversing an arrow before handoff just undoes the peel.
                // There is no reason to force two extra depth exchanges.
                if origin == index, table?.pose(0, progress)?.zIndex == 4 {
                    settle(at: 0)
                    return
                }
                if origin != index - step || progress * CGFloat(step) < 0 { takeOver(at: index - step) }
                settle(at: CGFloat(step))
            } else {
                reset()
            }
        }
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        layer = CALayer()
        wantsLayer = true
        clipsToBounds = false
        layer?.masksToBounds = false
    }
    required init?(coder: NSCoder) { fatalError() }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { reset() } else { syncCards() }
    }

    private func syncCards() {
        for (key, card) in cards where !keys.contains(key) {
            card.frame.removeFromSuperlayer()
            cards[key] = nil
        }
        for key in keys where cards[key] == nil {
            let card = PhotoBitmap(host: self)
            // The card owns the outer silhouette. Its bitmap rounds only
            // the inner joins, so they reveal the bubble, not the next card.
            let frame = CALayer()
            frame.masksToBounds = true
            frame.cornerRadius = 15
            frame.cornerCurve = .continuous
            frame.borderWidth = 0.5
            frame.borderColor = NSColor(white: 0, alpha: 0.12).cgColor
            card.onDecodeError = { [weak self] in self?.onDecodeError?(["key": key]) }
            frame.addSublayer(card.layer)
            layer?.addSublayer(frame)
            cards[key] = (frame, card)
        }
        for (key, card) in cards {
            let source = sources?[key]
            card.bitmap.setSource(key: key, uri: source?["uri"], thumbnail: source?["thumbnail"])
            card.bitmap.updateResolution()
        }
        drawCards()
    }

    override func layout() {
        super.layout()
        drawCards()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        for card in cards.values { card.bitmap.updateResolution() }
    }

    func dragAlbum(_ distance: CGFloat) {
        guard let table, bounds.width > 0, distance != 0 || dragging,
              !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        if !dragging {
            takeOver(at: index)
            dragging = true
        }
        let step = distance > 0 ? 1 : -1
        let sample = min(1, abs(distance) / bounds.width) * CGFloat(table.drag.count - 1)
        let a = table.drag[Int(sample)], b = table.drag[Int(ceil(sample))]
        let scrub = a + (b - a) * (sample - floor(sample))
        progress = keys.indices.contains(index + step) ? CGFloat(step) * scrub : 0
        drawCards()
    }

    func endAlbumDrag(_ commit: Bool) {
        guard dragging else { return }
        dragging = false
        // Selection commits on the React side, same as an arrow key.
        if !commit && progress != 0 { settle(at: 0) }
    }

    // Keep the previous turn on the display clock while a new drag or
    // arrow press takes over, rather than snapping every card to rest.
    private func takeOver(at index: Int) {
        if progress != CGFloat(index - origin) {
            // Consecutive forward key presses can queue another turn while
            // the first is still crossing. Never run two swaps at once.
            let ready = tails.last.map { $0.start + $0.duration } ?? 0
            tails.append(Tail(origin: origin, target: index, from: progress,
                              start: max(CACurrentMediaTime(), ready)))
        }
        progress = 0
        origin = index
        from = 0
        to = 0
    }

    private func reset() {
        tails.removeAll()
        clock?.invalidate()
        clock = nil
        progress = 0
        origin = index
        dragging = false
        drawCards()
    }

    private func settle(at target: CGFloat) {
        guard let table, window != nil else { reset(); return }
        from = progress
        to = target
        start = CACurrentMediaTime()
        if let prior = tails.last, target != 0 {
            // A quick second flick may already be close to its own swap.
            // Let the old turn clear before the new one changes depth.
            let lead = max(0, table.handoff - abs(from)) * table.duration
            start = max(start, prior.start + prior.duration - lead)
        }
        if clock == nil {
            // Use the screen clock so scrolling the row offscreen cannot
            // suspend a cancelled gesture halfway through the return.
            guard let screen = window?.screen ?? NSScreen.main else { reset(); return }
            clock = screen.displayLink(target: self, selector: #selector(tick(_:)))
            clock?.add(to: .main, forMode: .common)
        }
        drawCards()
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let table else { reset(); return }
        for i in tails.indices {
            let old = tails[i]
            tails[i].fraction = max(0, (link.targetTimestamp - old.start) / old.duration)
        }
        tails.removeAll { $0.fraction >= 1 }
        if from == to {
            if tails.isEmpty {
                clock?.invalidate()
                clock = nil
            }
            drawCards()
            return
        }
        let duration = to == 0 ? 0.2 : table.duration * (1 - abs(from))
        let t = max(0, (link.targetTimestamp - start) / duration)
        guard t < 1 else { reset(); return }
        let fraction = to == 0 ? 1 - pow(1 - t, 3) : t
        progress = from + (to - from) * fraction
        drawCards()
    }

    // The pills are live React controls beside the native deck. Scrub them
    // on the same display clock as their card, including cancelled drags.
    // Only the front card exposes its controls, even during a depth change.
    private func positionReactions(_ opacity: CGFloat) {
        // A sync can remove the row mid-gesture. Clear the previous pose
        // before Fabric reuses the control for another message.
        movingTray?.sublayerTransform = CATransform3DIdentity
        movingTray = nil
        var stack = superview
        while let view = stack, !view.accessibilityIdentifier().hasPrefix("photo-stack:") {
            stack = view.superview
        }
        guard let stack else { return }
        let prefix = "photo-reactions:"
        for view in stack.subviews {
            let id = view.accessibilityIdentifier()
            guard id.hasPrefix(prefix), let card = cards[String(id.dropFirst(prefix.count))]?.frame,
                  let layer = view.layer else { continue }
            let front = card.zPosition >= 4 && card.opacity > 0
            layer.opacity = front ? Float(opacity) : 0
            guard front && (progress != 0 || !tails.isEmpty) else { continue }
            movingTray = layer
            // AppKit's card is y-up. React uses a flipped coordinate system
            // and a different layer anchor. Rotate around the card center.
            let x = (0.5 - layer.anchorPoint.x) * bounds.width
            let y = (0.5 - layer.anchorPoint.y) * bounds.height
            var pose = card.affineTransform()
            if view.isFlipped != isFlipped {
                pose.b = -pose.b
                pose.c = -pose.c
                pose.ty = -pose.ty
            }
            let transform = CGAffineTransform(translationX: x, y: y)
            layer.sublayerTransform = CATransform3DMakeAffineTransform(
                pose.translatedBy(x: -x, y: -y).concatenating(transform))
        }
    }

    private func drawCards() {
        guard let table, !bounds.isEmpty else { return }
        var trayOpacity: CGFloat = 0
        // Several arrow presses or flicks can overlap. Resolve the newest
        // first, so re-grabbing never discards a still-visible older turn.
        func pose(_ i: Int) -> Pose? {
            var result = table.pose(i - origin, progress)
            for tail in tails.reversed() {
                let t = tail.fraction
                let step = tail.target - tail.origin
                let phase = tail.from + (CGFloat(step) - tail.from) * t
                guard let old = table.pose(i - tail.origin, phase) else { continue }
                // Delay blending until the old swap has cleared. Reuse the
                // cover's fade-in, which starts at zero at the depth change.
                guard let current = result, let cover = table.pose(step, phase), cover.zIndex == 4 else {
                    result = old
                    continue
                }
                let blend = min(cover.reactionOpacity, t * t * (3 - 2 * t))
                result = old.toward(current, by: blend, depth: current.zIndex)
            }
            return result
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        for (i, key) in keys.enumerated() {
            guard let card = cards[key] else { continue }
            let layer = card.frame
            if layer.bounds.size != bounds.size {
                layer.bounds = bounds
                layer.position = CGPoint(x: bounds.midX, y: bounds.midY)
                card.bitmap.layer.frame = bounds
                card.bitmap.updateResolution()
            }
            guard let p = pose(i) else { layer.opacity = 0; continue }
            layer.setAffineTransform(CGAffineTransform(translationX: p.x * bounds.width, y: -p.y * bounds.height)
                .rotated(by: -p.rotation * .pi / 180)
                .scaledBy(x: p.scale, y: p.scale))
            layer.opacity = Float(p.opacity)
            layer.zPosition = p.zIndex
            if p.zIndex == 4 { trayOpacity = p.reactionOpacity }
            let top: CACornerMask = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
            let bottom: CACornerMask = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
            var joins: CACornerMask = []
            let detached = min(1, max(0, (1 - p.scale) / 0.1))
            if detached < 1 {
                if selection?["header"] as? Bool == true { joins.formUnion(top) }
                if selection?["caption"] as? Bool == true { joins.formUnion(bottom) }
            }
            layer.maskedCorners = top.union(bottom).subtracting(joins)
            card.bitmap.layer.maskedCorners = joins
            // Round the outer silhouette toward the free corners as the
            // photo leaves its caption, keeping the inner bitmap clipped.
            if !joins.isEmpty && detached > 0 {
                let mask = layer.mask ?? CALayer()
                mask.frame = layer.bounds
                mask.backgroundColor = NSColor.black.cgColor
                mask.cornerCurve = layer.cornerCurve
                mask.maskedCorners = joins
                mask.cornerRadius = layer.cornerRadius * detached
                if layer.mask == nil { layer.mask = mask }
            } else {
                layer.mask = nil
            }
            card.bitmap.layer.cornerRadius = joins.isEmpty ? 0 :
                table.joinRadius + detached * (layer.cornerRadius - table.joinRadius)
            // Transparent cards should show the chat surface, never the next photo.
            layer.backgroundColor = (joins.isEmpty ? cardColor : joinColor)?.cgColor
        }
        positionReactions(trayOpacity)
        // Keep capture and context-menu snapshots in the same depth order
        // as the onscreen compositor, including the instant of handoff.
        if let layers = layer?.sublayers, zip(layers, layers.dropFirst()).contains(where: { $0.zPosition > $1.zPosition }) {
            layer?.sublayers = layers.sorted { $0.zPosition < $1.zPosition }
        }
    }
}

// A borderless child stays in the chat's Space, even in native full screen.
// Never resize the chat or transfer its editor's first responder.
final class PhotoLightbox: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    let token = UUID().uuidString
    let gallery: String
    private var keys: [String]
    // Save the original attachment even when displaying a downsampled image.
    private var items: [String: LightboxItem] = [:]
    // Keep cheap pixels for reversals beyond the three full attachments. This
    // cache lives and dies with one viewer, never across chats or accounts.
    private let previews = NSCache<NSString, CGImage>()
    private var failed = Set<String>()
    private var decoding: [String: Task<Void, Never>] = [:]
    private var posters: [String: Task<Void, Never>] = [:]
    fileprivate var canvas: PhotoCanvas? { contentView as? PhotoCanvas }
    fileprivate let canDisplayHDR: Bool

    init(display: NSScreen, item: LightboxItem?, gallery: String, key: String) {
        canDisplayHDR = display.maximumPotentialExtendedDynamicRangeColorComponentValue > 1
        self.gallery = gallery
        keys = [key]
        super.init(contentRect: display.frame, styleMask: [.borderless, .closable],
                   backing: .buffered, defer: false)
        title = "Photo"
        identifier = .init("photo-viewer")
        isReleasedWhenClosed = false
        isRestorable = false
        isExcludedFromWindowsMenu = true
        collectionBehavior = [.fullScreenAuxiliary, .transient, .ignoresCycle]
        level = .popUpMenu
        hidesOnDeactivate = true
        acceptsMouseMovedEvents = true
        hasShadow = false
        backgroundColor = .black
        animationBehavior = .none
        let canvas = PhotoCanvas(frame: NSRect(origin: .zero, size: display.frame.size))
        contentView = canvas
        initialFirstResponder = canvas
        previews.countLimit = 16
        previews.totalCostLimit = 8 * 1024 * 1024
        items[key] = item
        preparePreview(key)
        refresh(key, reset: true)
        NotificationCenter.default.addObserver(self, selector: #selector(fitScreen),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    // Display changes and automatic repositioning of the parent can move
    // a child window. Keep its Space and the running player intact.
    @objc fileprivate func parentMoved(_ notification: Notification) {
        // AppKit offsets its child windows after notifying the parent.
        DispatchQueue.main.async { [weak self] in self?.fitScreen() }
    }

    @objc private func fitScreen(_ notification: Notification? = nil) {
        guard let parent, let screen = parent.screen ?? self.screen ?? NSScreen.main else { return }
        if frame != screen.frame { setFrame(screen.frame, display: true) }
        canvas?.needsLayout = true
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    func send(_ event: [String: Any]) {
        MacWindow.photoGallery(event.merging(["viewer": token, "gallery": gallery]) { _, value in value })
    }

    private var allowsReply = false
    private var canReply: Bool {
        guard allowsReply, let key = keys.first, case .photo? = items[key] else { return false }
        return true
    }

    fileprivate func showInChat(_ key: String) {
        guard canvas?.actionableChatKey == key, keys.first == key, attachedSheet == nil, parent != nil else { return }
        send(["showInChat": key])
        close()
    }

    fileprivate func replyToPhoto() {
        guard canReply, attachedSheet == nil, parent != nil, let key = keys.first else { return }
        send(["reply": key])
        close()
    }

    // The first key is the cursor. Only keep that image and its two
    // neighbors, even through key repeat and in-flight full-size upgrades.
    func select(_ next: [String], canReply: Bool, canShow: Bool) {
        guard let key = next.first, next.count <= 3 else { return }
        allowsReply = canReply
        canvas?.chatKey = canShow ? key : nil
        let moved = key != keys.first
        let previous = keys.first.flatMap { next.contains($0) ? items[$0] : nil }
        keys = next
        for (id, task) in decoding where !keys.contains(id) {
            task.cancel()
            decoding[id] = nil
        }
        for (id, task) in posters where !keys.contains(id) {
            task.cancel()
            posters[id] = nil
        }
        items = items.filter { keys.contains($0.key) }
        failed.formIntersection(keys)
        if moved {
            refresh(key, reset: true, previous: previous)
            canvas?.showControls()
        } else {
            canvas?.canReply = self.canReply
        }
    }

    func progress(_ key: String, label: String, fraction: Double) {
        guard keys.first == key, items[key] == nil, !failed.contains(key) else { return }
        canvas?.progress(label, fraction: fraction)
    }

    func load(_ uri: String, key: String, kind: String = "photo", size: CGSize = .zero, motion: String? = nil, hdrSize: Int = 0) {
        guard keys.contains(key) else { return }
        decoding[key]?.cancel()
        let preferHDR = canDisplayHDR
        decoding[key] = Task.detached(priority: .userInitiated) { [weak self] in
            guard !Task.isCancelled else { return }
            // Preload adjacent bytes, but only build a player for the visible item.
            let item: LightboxItem?
            if kind == "photo" {
                let live = await PhotoMotion.read(motion)
                guard !Task.isCancelled else { return }
                item = Self.photoData(uri).flatMap { Self.decode($0, preferHDR: preferHDR) }.map { .photo($0, uri, motion: live) }
            } else if (kind == "gif" || kind == "video"), (1...1920).contains(size.width), (1...1920).contains(size.height) {
                item = ClipSource.decode(uri).map { .clip($0, size, loop: kind == "gif", hdrSize: hdrSize) }
            } else {
                item = nil
            }
            await self?.finish(item, key: key)
        }
    }

    nonisolated private static func smallPreview(_ image: CGImage) -> CGImage? {
        let scale = min(1, 384 / CGFloat(max(image.width, image.height)))
        let w = max(1, Int(CGFloat(image.width) * scale))
        let h = max(1, Int(CGFloat(image.height) * scale))
        guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .low
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return context.makeImage()
    }

    private func remember(_ image: CGImage, key: String) {
        let cost = image.bytesPerRow * image.height
        guard !Task.isCancelled, cost <= 1024 * 1024 else { return }
        previews.setObject(image, forKey: key as NSString, cost: cost)
    }

    private func finish(_ item: LightboxItem?, key: String) {
        guard !Task.isCancelled, keys.contains(key) else { return }
        decoding[key] = nil
        if let item {
            items[key] = item
            preparePreview(key)
            failed.remove(key)
        } else if items[key] == nil {
            failed.insert(key)
        }
        if key == keys.first { refresh(key, reset: false) }
    }

    func refreshPreview(_ key: String) {
        guard keys.first == key, items[key] == nil, !failed.contains(key), let frame = preview(key) else { return }
        remember(frame, key: key)
        canvas?.placeholder(failed: false, preview: frame, previous: nil)
    }

    private func preview(_ key: String) -> CGImage? {
        if let image = previews.object(forKey: key as NSString) { return image }
        // A mounted album can already have decoded the next card, even
        // though keyboard activation belongs exclusively to its front card.
        guard let root = parent?.contentView else { return nil }
        return PhotoSurface.first(in: root) { surface in
            guard surface.gallery == gallery else { return nil }
            if let deck = surface as? PhotoDeck { return deck.previewFrame(for: key) }
            guard surface.photoKey == key else { return nil }
            return (surface as? PhotoSurface)?.previewFrame ?? (surface as? ClipSurface)?.previewFrame
        }
    }

    private func preparePreview(_ key: String) {
        posters[key]?.cancel()
        if case let .photo(image, _, _) = items[key] {
            // Never make first paint wait for a smaller backup. Avoid a
            // second decode, and cancel resampling when the page leaves.
            if image.bytesPerRow * image.height <= 512 * 1024 {
                remember(image, key: key)
            } else if previews.object(forKey: key as NSString) == nil {
                posters[key] = Task.detached(priority: .utility) { [weak self] in
                    guard !Task.isCancelled, let frame = Self.smallPreview(image) else { return }
                    await self?.remember(frame, key: key)
                }
            }
            return
        }
        guard case let .clip(source, _, _, _) = items[key] else { return }
        if let frame = source.galleryPoster ?? preview(key) {
            source.galleryPoster = frame
            remember(frame, key: key)
            return
        }
        posters[key] = Task(priority: .utility) { [weak self] in
            await source.prepareGalleryPoster()
            guard let self, !Task.isCancelled, let frame = source.galleryPoster else { return }
            remember(frame, key: key)
            if keys.first == key { canvas?.installPoster(for: source) }
            if let root = parent?.contentView,
               let cell = PhotoSurface.find(in: root, gallery: gallery, key: key) as? ClipSurface {
                cell.showDeferredPoster(frame)
            }
        }
    }

    private func refresh(_ key: String, reset: Bool, previous: LightboxItem? = nil) {
        canvas?.canReply = canReply
        switch items[key] {
        case let .photo(image, _, motion):
            title = motion == nil ? "Photo" : "Live Photo"
            canvas?.show(NSImage(cgImage: image, size: .zero), reset: reset, motion: motion)
        case let .clip(source, size, loop, hdrSize):
            title = loop ? "GIF" : "Video"
            canvas?.show(source, size: size, loop: loop, hdrSize: hdrSize, reset: reset, previous: previous) { [weak self] in
                guard let self, keys.first == key else { return }
                items[key] = nil
                failed.insert(key)
                canvas?.placeholder(failed: true)
            }
        case nil:
            title = "Media"
            canvas?.placeholder(failed: failed.contains(key), preview: preview(key), previous: previous)
        }
    }

    nonisolated private static let pngPrefix = "data:image/png;base64,"

    nonisolated fileprivate static func photoData(_ uri: String) -> Data? {
        let limit = 8 * 1024 * 1024
        let png = uri.hasPrefix(pngPrefix)
        let prefix = png ? pngPrefix : "data:image/jpeg;base64,"
        guard png || uri.hasPrefix(prefix + "/9j/"),
              uri.utf8.count <= prefix.utf8.count + ((limit + 2) / 3) * 4,
              let data = Data(base64Encoded: String(uri.dropFirst(prefix.count))), data.count <= limit,
              !png || data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) else { return nil }
        return data
    }

    nonisolated fileprivate static let maxEdge = 2560

    nonisolated fileprivate static func decode(_ uri: String, filling target: CGSize? = nil) -> CGImage? {
        photoData(uri).flatMap { decode($0, filling: target) }
    }

    nonisolated fileprivate static func decode(_ bytes: Data, filling target: CGSize? = nil, preferHDR: Bool = false) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
        if CGImageSourceGetType(source) as String? == UTType.png.identifier {
            guard CGImageSourceGetCount(source) == 1,
                  let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = info[kCGImagePropertyPixelWidth] as? Int, (1...maxEdge).contains(width),
                  let height = info[kCGImagePropertyPixelHeight] as? Int, (1...maxEdge).contains(height) else { return nil }
        } else if CGImageSourceGetType(source) as String? != UTType.jpeg.identifier { return nil }
        // ImageIO limits the longest side. Aspect-fill must have enough
        // pixels on the cropped axis too, especially for tall screenshots.
        var edge = maxEdge
        if let target, let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           var width = info[kCGImagePropertyPixelWidth] as? CGFloat,
           var height = info[kCGImagePropertyPixelHeight] as? CGFloat, width > 0, height > 0 {
            if (5...8).contains(info[kCGImagePropertyOrientation] as? Int ?? 1) { swap(&width, &height) }
            let scale = max(target.width / width, target.height / height)
            edge = min(maxEdge, Int(ceil(max(width, height) * min(1, scale))))
        }
        var options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
        ]
        // Only the gallery requests extended pixels. The transcript, transition,
        // and pasteboard stay on the standard JPEG base.
        if #available(macOS 15, *), preferHDR, CGImageSourceGetType(source) as String? == UTType.jpeg.identifier {
            options[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToHDR
            options[kCGImageSourceShouldAllowFloat] = true
            if let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) { return image }
            options.removeValue(forKey: kCGImageSourceShouldAllowFloat)
        }
        if #available(macOS 14, *) { options[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToSDR }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    fileprivate func copyMedia(to board: NSPasteboard = .general) {
        guard attachedSheet == nil, canvas?.mediaReady == true,
              let key = keys.first, let item = items[key] else { return }
        let media: MediaClipboard?
        switch item {
        case let .photo(_, uri, _): media = MediaClipboard(uri, kind: "photo")
        case let .clip(source, _, loop, _): media = .clip(source, loop: loop)
        }
        if media?.write(to: board) != true { NSSound.beep() }
    }

    fileprivate func savePhoto() {
        guard attachedSheet == nil, canvas?.mediaReady == true,
              let key = keys.first, let item = items[key] else { return }
        let panel = NSSavePanel()
        switch item {
        case let .photo(_, uri, _):
            let png = uri.hasPrefix(Self.pngPrefix)
            panel.allowedContentTypes = [png ? .png : .jpeg]
            panel.nameFieldStringValue = png ? "Photo.png" : "Photo.jpg"
        case let .clip(_, _, loop, _):
            panel.allowedContentTypes = [.mpeg4Movie]
            panel.nameFieldStringValue = loop ? "Animation.mp4" : "Video.mp4"
        }
        panel.beginSheetModal(for: self) { [weak self] response in
            guard let self, self.parent != nil else { return }
            self.canvas?.showControls()
            guard response == .OK, let url = panel.url else { return }
            Task { [weak self] in
                do {
                    try await Task.detached(priority: .userInitiated) {
                        switch item {
                        case let .photo(_, uri, _):
                            guard let data = Self.photoData(uri) else { throw CocoaError(.fileReadCorruptFile) }
                            try data.write(to: url, options: .atomic)
                        case let .clip(source, _, _, _): try source.save(to: url)
                        }
                    }.value
                } catch {
                    guard let self, self.parent != nil else { return }
                    let alert = NSAlert(error: error)
                    alert.messageText = "Couldn’t save attachment"
                    await alert.beginSheetModal(for: self)
                }
            }
        }
    }

    override func keyDown(with event: NSEvent) {
        guard event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift]) else {
            return super.keyDown(with: event)
        }
        switch event.keyCode {
        case 53: close()
        case 49: if !event.isARepeat { canvas?.togglePlayback() }
        case 46: if !event.isARepeat { canvas?.toggleSound() }
        case 123, 124: send(["step": event.keyCode == 123 ? -1 : 1])
        case 36, 76:
            if let key = keys.first, failed.remove(key) != nil {
                canvas?.placeholder(failed: false)
                send(["step": 0])
            }
        default: super.keyDown(with: event)
        }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.keyCode == 48, event.modifierFlags.isDisjoint(with: [.command, .option, .control]) {
            canvas?.showControls() // Tab must have visible destinations even after idle.
        }
        if event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command {
            switch event.charactersIgnoringModifiers {
            case "w": close(); return true
            case "r" where canReply:
                if !event.isARepeat { replyToPhoto() }
                return true
            case "c":
                if !event.isARepeat { copyMedia() }
                return true
            case "s":
                if !event.isARepeat { savePhoto() }
                return true
            default: break
            }
        }
        return super.performKeyEquivalent(with: event)
    }

    override func cancelOperation(_ sender: Any?) { close() }
    override func performClose(_ sender: Any?) { close() }

    override func close() {
        guard let chat = parent else { return }
        NotificationCenter.default.removeObserver(self, name: NSWindow.didMoveNotification, object: chat)
        NotificationCenter.default.removeObserver(self, name: NSApplication.didChangeScreenParametersNotification, object: nil)
        let restoreFocus = isKeyWindow && NSApp.isActive
        send(["closed": true])
        if let sheet = attachedSheet { endSheet(sheet, returnCode: .cancel) }
        for task in decoding.values { task.cancel() }
        for task in posters.values { task.cancel() }
        keys.removeAll()
        canvas?.stopViewing()
        items.removeAll()
        previews.removeAllObjects()
        chat.removeChildWindow(self)
        super.close()
        contentView = nil
        if restoreFocus { chat.makeKey() }
    }
}

// Native sliders dim the played portion to gray in an inactive panel.
private final class MovieSliderCell: NSSliderCell {
    override func drawBar(inside rect: NSRect, flipped: Bool) {
        var track = NSRect(x: rect.minX, y: rect.midY - 2, width: rect.width, height: 4)
        NSColor(white: 1, alpha: 0.32).setFill()
        NSBezierPath(roundedRect: track, xRadius: 2, yRadius: 2).fill()
        guard isEnabled else { return }
        track.size.width = max(0, knobRect(flipped: flipped).midX - track.minX)
        NSColor.white.setFill()
        NSBezierPath(roundedRect: track, xRadius: 2, yRadius: 2).fill()
    }
}

// Keep native tracking and accessibility. The player must not race the thumb
// while dragging, and releasing a paused movie must not start it.
private final class MovieSlider: NSSlider {
    weak var clip: ClipSurface?
    private(set) var scrubbing = false

    // Match the other viewers' 5-second steps only when the scrubber has focus.
    override func keyDown(with event: NSEvent) {
        guard isEnabled, event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift]),
              event.keyCode == 123 || event.keyCode == 124 else { return super.keyDown(with: event) }
        doubleValue = min(maxValue, max(0, doubleValue + (event.keyCode == 124 ? 5 : -5)))
        sendAction(action, to: target)
    }

    override func mouseDown(with event: NSEvent) {
        guard let clip, isEnabled else { return }
        let resume = clip.playing
        let audible = !clip.muted
        scrubbing = true
        clip.playing = false
        super.mouseDown(with: event)
        scrubbing = false
        if self.clip === clip { clip.playing = resume && !(audible && ClipSurface.inCall) }
    }
}

// Each floating group has one material. Keep the native buttons and sliders
// in the glass content view so AppKit owns their drawing order and tracking.
private class ViewerBar: NSView {
    let content = NSView()

    init(frame: NSRect, radius: CGFloat) {
        super.init(frame: frame)
        appearance = NSAppearance(named: .darkAqua)
        content.frame = bounds
        content.autoresizingMask = [.width, .height]
        if #available(macOS 26, *) {
            let glass = NSGlassEffectView(frame: bounds)
            glass.autoresizingMask = [.width, .height]
            glass.cornerRadius = radius
            glass.contentView = content
            addSubview(glass)
        } else {
            wantsLayer = true
            layer?.cornerRadius = radius
            layer?.backgroundColor = NSColor(white: 0.13, alpha: 1).cgColor
            addSubview(content)
        }
    }

    required init?(coder: NSCoder) { fatalError() }
}

// Navigation stays at the top. Only ordinary movies get a transport bar;
// looping GIFs and the short motion paired with a Live Photo have no timeline.
private final class MovieBar: ViewerBar {
    let playback = NSButton()
    let sound = NSButton()
    let timeline = MovieSlider()
    let volume = NSSlider()
    private let elapsed = NSTextField(labelWithString: "")
    private let duration = NSTextField(labelWithString: "")

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 640, height: 52), radius: 26)
        for button in [playback, sound] {
            button.title = ""
            button.isBordered = false
            button.contentTintColor = .white
            button.symbolConfiguration = .init(pointSize: 16, weight: .semibold)
        }
        for slider in [timeline, volume] {
            slider.cell = MovieSliderCell()
            slider.isContinuous = true
        }
        volume.maxValue = 1
        volume.setAccessibilityLabel("Video volume")
        timeline.setAccessibilityLabel("Video position")
        for label in [elapsed, duration] {
            label.font = .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
            label.alignment = .center
            label.textColor = .white
            label.setAccessibilityElement(false)
        }
        for view in [playback, elapsed, timeline, duration, sound, volume] { content.addSubview(view) }
        isHidden = true
    }

    required init?(coder: NSCoder) { fatalError() }

    // Don't pass clicks in the bar's padding through to the backdrop.
    override func mouseDown(with event: NSEvent) {}

    private func clock(_ time: Double) -> String {
        guard let seconds = Int(exactly: time.rounded(.down)), seconds >= 0 else { return "–:––" }
        if seconds >= 3600 {
            return String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    func updateVolume(_ value: Float) {
        if volume.floatValue != value { volume.floatValue = value }
        volume.setAccessibilityValueDescription("\(Int((value * 100).rounded()))%")
    }

    func updateTime() {
        guard let time = timeline.clip?.playbackTime else {
            timeline.isEnabled = false
            timeline.doubleValue = 0
            elapsed.stringValue = "0:00"
            duration.stringValue = "–:––"
            timeline.setAccessibilityValueDescription(nil)
            return
        }
        timeline.isEnabled = true
        timeline.maxValue = time.duration
        if !timeline.scrubbing { timeline.doubleValue = time.position }
        let total = clock(time.duration)
        let changed = duration.stringValue != total
        if changed {
            duration.stringValue = total
            needsLayout = true
        }
        let current = clock(timeline.doubleValue)
        if changed || elapsed.stringValue != current {
            elapsed.stringValue = current
            timeline.setAccessibilityValueDescription("\(current) of \(total)")
        }
    }

    override func layout() {
        super.layout()
        let width = bounds.width
        playback.frame = NSRect(x: 6, y: 4, width: 44, height: 44)
        volume.isHidden = (superview?.bounds.width ?? width) < 520
        if volume.isHidden && window?.firstResponder === volume { window?.makeFirstResponder(sound) }
        volume.frame = NSRect(x: width - 90, y: 12, width: 72, height: 28)
        let trailing = volume.isHidden ? width - 6 : volume.frame.minX
        sound.frame = NSRect(x: trailing - 44, y: 4, width: 44, height: 44)
        // Reserve both clocks for the widest time, so crossing the hour
        // boundary never shortens the track under the pointer.
        let clockWidth = max(38, ceil(duration.intrinsicContentSize.width) + 4)
        let compact = width - 2 * (clockWidth + 56) < 72
        duration.isHidden = compact
        elapsed.isHidden = width - clockWidth - 106 < 48
        elapsed.frame = NSRect(x: playback.frame.maxX, y: 17, width: clockWidth, height: 18)
        duration.frame = NSRect(x: sound.frame.minX - clockWidth, y: 17, width: clockWidth, height: 18)
        let start = elapsed.isHidden ? playback.frame.maxX : elapsed.frame.maxX + 6
        let end = compact ? sound.frame.minX : duration.frame.minX - 6
        timeline.frame = NSRect(x: start, y: 12, width: max(0, end - start), height: 28)
    }
}

// This view is independent of the gallery HUD. A ringing call must stay
// actionable through idle fades and page changes without taking focus.
private final class ViewerCallBar: ViewerBar {
    private let name = NSTextField(labelWithString: "")
    private let status = NSTextField(labelWithString: "")
    private let id: String
    private let action: (String, String) -> Void
    private let commands: [String]
    private var buttons: [NSButton] = []

    static func commands(_ call: [String: Any]) -> [String] {
        if call["incoming"] as? Bool == true { return ["decline", "answer"] }
        var commands: [String] = []
        if call["canMute"] as? Bool == true {
            commands.append(call["muted"] as? Bool == true ? "unmute" : "mute")
        }
        // The viewer may stop capture, but must never start it.
        if call["sharing"] as? Bool == true { commands.append("stopSharing") }
        if call["cameraOn"] as? Bool == true { commands.append("cameraOff") }
        return commands + ["end"]
    }

    init(id: String, call: [String: Any], action: @escaping (String, String) -> Void) {
        self.id = id
        self.action = action
        commands = Self.commands(call)
        super.init(frame: .zero, radius: 18)
        for label in [name, status] {
            label.lineBreakMode = .byTruncatingTail
            label.maximumNumberOfLines = 1
            label.textColor = .white
            content.addSubview(label)
        }
        name.font = .systemFont(ofSize: 14, weight: .semibold)
        status.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        let green = NSColor(srgbRed: 0.08, green: 0.46, blue: 0.29, alpha: 1)
        let red = NSColor(srgbRed: 0.78, green: 0.20, blue: 0.16, alpha: 1)
        for command in commands {
            let (symbol, label, color): (String, String, NSColor)
            switch command {
            case "answer": (symbol, label, color) = ("phone.fill", "Answer with audio", green)
            case "decline": (symbol, label, color) = ("phone.down.fill", "Decline", red)
            case "mute": (symbol, label, color) = ("mic.fill", "Mute microphone", .darkGray)
            case "unmute": (symbol, label, color) = ("mic.slash.fill", "Unmute microphone", .white)
            case "cameraOff": (symbol, label, color) = ("video.slash.fill", "Turn off camera", .white)
            case "stopSharing": (symbol, label, color) = ("stop.fill", "Stop sharing", .systemOrange)
            default: (symbol, label, color) = ("phone.down.fill", "End call", red)
            }
            let button = NSButton(title: "", target: self, action: #selector(press(_:)))
            if command == "stopSharing" {
                button.attributedTitle = NSAttributedString(string: label, attributes: [
                    .foregroundColor: NSColor.black, .font: NSFont.systemFont(ofSize: 12, weight: .semibold)
                ])
            } else {
                button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
                button.imagePosition = .imageOnly
            }
            button.isBordered = false
            button.wantsLayer = true
            button.layer?.cornerRadius = 18
            button.layer?.backgroundColor = color.cgColor
            button.contentTintColor = ["unmute", "cameraOff", "stopSharing"].contains(command) ? .black : .white
            button.setAccessibilityLabel(label)
            button.toolTip = label
            content.addSubview(button)
            buttons.append(button)
        }
        updateLabels(call)
    }

    required init?(coder: NSCoder) { fatalError() }

    func matches(_ id: String, _ call: [String: Any]) -> Bool {
        self.id == id && commands == Self.commands(call)
    }

    func updateLabels(_ call: [String: Any]) {
        name.stringValue = call["name"] as? String ?? "Unknown contact"
        status.stringValue = call["status"] as? String ?? ""
    }

    @objc private func press(_ sender: NSButton) {
        guard window != nil, let index = buttons.firstIndex(of: sender) else { return }
        action(id, commands[index])
    }

    // Do not forward clicks on the label or background to the viewer.
    override func mouseDown(with event: NSEvent) {}
    override func mouseUp(with event: NSEvent) {}

    override func layout() {
        super.layout()
        var left = bounds.width - 12
        for (command, button) in zip(commands, buttons).reversed() {
            let width: CGFloat = command == "stopSharing" ? 96 : 36
            left -= width
            button.frame = NSRect(x: left, y: 10, width: width, height: 36)
            left -= 8
        }
        let width = max(0, left - 16)
        name.frame = NSRect(x: 16, y: 28, width: width, height: 18)
        status.frame = NSRect(x: 16, y: 10, width: width, height: 16)
    }
}

private final class PhotoCanvas: NSView, NSMenuDelegate {
    override var acceptsFirstResponder: Bool { true }
    private var callBar: ViewerCallBar?

    func showCall(_ call: [String: Any], action: @escaping (String, String) -> Void) {
        let id = call["id"] as? String ?? ""
        if let callBar, callBar.matches(id, call) {
            callBar.updateLabels(call)
            return
        }
        if let callBar, let focus = window?.firstResponder as? NSView, focus.isDescendant(of: callBar) {
            window?.makeFirstResponder(self)
        }
        callBar?.removeFromSuperview()
        callBar = nil
        guard !id.isEmpty else { return }
        let bar = ViewerCallBar(id: id, call: call, action: action)
        addSubview(bar)
        callBar = bar
        needsLayout = true
    }

    private let nodeRoute = MacWindow.makeViewerRoute()
    private let photo = NSImageView()
    private var clipSize: CGSize?
    private var clip: ClipSurface?
    private var motion: PhotoMotion?
    private var muted = true
    private let sound = NSButton()
    private let movie = MovieBar()
    private var progressTimer: Timer?
    private let playback = NSButton()
    private let replyButton = NSButton()
    var chatKey: String? {
        didSet { updateMore() }
    }
    var canReply = false {
        didSet {
            guard canReply != oldValue else { return }
            replyButton.isHidden = !canReply
            resizeControls()
        }
    }
    private let controls = ViewerBar(frame: NSRect(x: 0, y: 0, width: 88, height: 44), radius: 22)
    private let more = NSButton()
    // Visible pixels alone can be a thumbnail or the previous page.
    private(set) var mediaReady = false {
        didSet { updateMore() }
    }
    // An unavailable message can still be located, but a held frame belongs to a different page.
    var actionableChatKey: String? { mediaReady || photo.image == nil ? chatKey : nil }
    private func updateMore() {
        more.isEnabled = mediaReady || actionableChatKey != nil
    }
    private let dismiss = NSButton()
    private var idle: Timer?
    private var controlsVisible = true
    private var clickStart: CGPoint?
    private var controlsBeforeClick = true
    private let status = NSTextField(labelWithString: "")
    private let indicator = NSProgressIndicator()
    private var loadingDelay: Task<Void, Never>?
    private var pendingProgress: (String, Double)?
    private var swipe: CGFloat?
    private var zoom: CGFloat = 1
    private var offset = CGPoint.zero

    override init(frame: NSRect) {
        super.init(frame: frame)
        NotificationCenter.default.addObserver(self, selector: #selector(callChanged),
            name: ClipSurface.audioChanged, object: nil)
        photo.imageScaling = .scaleProportionallyUpOrDown
        if #available(macOS 14, *) { photo.preferredImageDynamicRange = .constrainedHigh }
        photo.setAccessibilityHelp("Use the left and right arrows to browse media. Press Space to play or stop a Live Photo or pause a video. Press M to toggle sound. Click to toggle controls. Double-click or pinch to zoom. Drag or scroll to pan. Press Command-S to save.")
        addSubview(photo)

        status.textColor = .white
        status.alignment = .center
        status.isHidden = true
        addSubview(status)

        indicator.style = .spinning
        indicator.appearance = NSAppearance(named: .darkAqua)
        indicator.maxValue = 1
        indicator.isHidden = true
        indicator.setAccessibilityLabel("Media download")
        addSubview(indicator)

        addControl(replyButton, x: 3, symbol: "arrowshape.turn.up.left.fill", label: "Reply", shortcut: "⌘R", action: #selector(replyToPhoto))
        replyButton.isHidden = true
        addControl(playback, x: 3, symbol: "pause.fill", label: "Pause", shortcut: "Space", action: #selector(togglePlayback))
        playback.isHidden = true
        addControl(sound, x: 45, symbol: "speaker.slash.fill", label: "Unmute", shortcut: "M", action: #selector(toggleSound))
        sound.isHidden = true
        movie.timeline.target = self
        movie.timeline.action = #selector(seek)
        movie.playback.target = self
        movie.playback.action = #selector(togglePlayback)
        movie.volume.target = self
        movie.volume.action = #selector(changeVolume)
        movie.sound.target = self
        movie.sound.action = #selector(toggleSound)
        addSubview(movie)
        addControl(more, x: 3, symbol: "ellipsis", label: "More actions", action: #selector(showMenu))
        addControl(dismiss, x: 45, symbol: "xmark", label: "Close viewer", shortcut: "Esc", action: #selector(closePhoto))
        addSubview(controls)
        addSubview(nodeRoute)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved], owner: self))
        showControls()
    }

    required init?(coder: NSCoder) { fatalError() }

    private func addControl(_ button: NSButton, x: CGFloat, symbol: String, label: String, shortcut: String? = nil, action: Selector) {
        button.frame = NSRect(x: x, y: 2, width: 40, height: 40)
        button.title = ""
        button.isBordered = false
        button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
        button.contentTintColor = .white
        button.setAccessibilityLabel(label)
        button.toolTip = shortcut.map { "\(label) (\($0))" } ?? label
        button.target = self
        button.action = action
        controls.content.addSubview(button)
    }

    private func resizeControls() {
        let buttons = [replyButton, playback, sound, more, dismiss].filter { !$0.isHidden }
        controls.setFrameSize(CGSize(width: CGFloat(buttons.count) * 42 + 4, height: 44))
        for (index, button) in buttons.enumerated() {
            button.setFrameOrigin(NSPoint(x: CGFloat(index) * 42 + 3, y: 2))
        }
        needsLayout = true
    }

    @objc private func replyToPhoto() { (window as? PhotoLightbox)?.replyToPhoto() }
    @objc private func closePhoto() { window?.close() }
    @objc private func copyMedia() { (window as? PhotoLightbox)?.copyMedia() }
    @objc private func savePhoto() { (window as? PhotoLightbox)?.savePhoto() }

    @objc func togglePlayback() {
        if let motion {
            if clip != nil { endMotion(); return }
            // Keep the still in place while AVFoundation prepares the first
            // frame. Closing, paging and playback completion all release it.
            let player = ClipSurface(frame: photo.bounds, gravity: .resizeAspectFill)
            player.autoresizingMask = [.width, .height]
            player.muted = muted
            player.onClipEnd = { [weak self, weak player] in
                if let player, self?.clip === player { self?.endMotion() }
            }
            player.onDecodeError = { [weak self, weak player] _ in
                if let player, self?.clip === player { self?.endMotion(); NSSound.beep() }
            }
            clip = player
            photo.addSubview(player)
            player.showClip(motion.source, loop: false)
            updatePlayback()
            return
        }
        guard let clip, !clip.loop else { return }
        clip.playing.toggle()
        updatePlayback()
    }

    private func endMotion() {
        clip?.playing = false
        clip?.removeFromSuperview()
        clip = nil
        updatePlayback()
    }

    @objc private func callChanged() {
        if ClipSurface.inCall {
            if motion != nil && !muted && clip != nil { endMotion() }
            muted = true
            if let video = movie.timeline.clip, !video.muted {
                video.playing = false
                video.muted = true
            }
        }
        updatePlayback()
    }

    @objc func toggleSound() {
        guard !ClipSurface.inCall else { return }
        if let video = movie.timeline.clip {
            video.muted.toggle()
            updatePlayback()
            return
        }
        guard motion?.hasAudio == true else { return }
        muted.toggle()
        clip?.muted = muted
        updatePlayback()
    }

    @objc private func changeVolume() {
        guard !ClipSurface.inCall, let video = movie.timeline.clip else { return }
        // Keep the last audible level so M can recover even from a drag to zero.
        if movie.volume.floatValue > 0 { video.volume = movie.volume.floatValue }
        let mute = movie.volume.floatValue == 0
        if video.muted != mute {
            video.muted = mute
            updatePlayback()
        } else {
            movie.updateVolume(movie.volume.floatValue)
            showControls()
        }
    }

    @objc private func seek() {
        movie.timeline.clip?.seek(to: movie.timeline.doubleValue)
        if movie.timeline.scrubbing { movie.updateTime() }
        showControls()
    }

    private func updatePlayback() {
        let action: String
        let symbol: String
        let playButton: NSButton
        let muteButton: NSButton
        let silent: Bool
        if let motion {
            action = clip == nil ? "Play Live Photo" : "Stop Live Photo"
            symbol = clip == nil ? "livephoto" : "stop.fill"
            playButton = playback
            muteButton = sound
            silent = muted
            sound.isHidden = !motion.hasAudio
            playback.isHidden = false
            resizeControls()
        } else {
            guard let clip = movie.timeline.clip else { return }
            action = clip.playing ? "Pause" : "Play"
            symbol = clip.playing ? "pause.fill" : "play.fill"
            playButton = movie.playback
            muteButton = movie.sound
            silent = clip.muted
            movie.updateVolume(silent ? 0 : clip.volume)
        }
        muteButton.isEnabled = !ClipSurface.inCall
        movie.volume.isEnabled = !ClipSurface.inCall
        let label = ClipSurface.inCall ? "Muted during call" : silent ? "Unmute" : "Mute"
        muteButton.image = NSImage(systemSymbolName: silent ? "speaker.slash.fill" : "speaker.wave.2.fill", accessibilityDescription: label)
        muteButton.setAccessibilityLabel(label)
        muteButton.toolTip = "\(label) (M)"
        playButton.image = NSImage(systemSymbolName: symbol, accessibilityDescription: action)
        playButton.setAccessibilityLabel(action)
        playButton.toolTip = "\(action) (Space)"
        showControls()
    }

    func showControls() {
        if !controlsVisible {
            setControlsVisible(true)
            if movie.timeline.clip != nil { movie.updateTime() }
        }
        let delay = movie.timeline.clip == nil ? 2.5 : 3.0
        let deadline = Date(timeIntervalSinceNow: delay)
        if let idle, idle.isValid {
            idle.fireDate = deadline
        } else {
            idle = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated { self?.fadeIfIdle() }
            }
        }
    }

    private func fadeIfIdle() {
        guard let window, window.attachedSheet == nil else { return }
        let pointer = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        for bar in [controls, movie] where !bar.isHidden {
            if bar.frame.contains(pointer) || (window.firstResponder as? NSView)?.isDescendant(of: bar) == true { return }
        }
        setControlsVisible(false)
    }

    private func setControlsVisible(_ visible: Bool) {
        guard visible != controlsVisible else { return }
        if !visible {
            guard !movie.timeline.scrubbing, movie.volume.cell?.isHighlighted != true, movie.timeline.clip?.playing != false,
                  !NSWorkspace.shared.isVoiceOverEnabled else { return }
            if let focus = window?.firstResponder as? NSView,
               focus.isDescendant(of: controls) || focus.isDescendant(of: movie) {
                window?.makeFirstResponder(self)
            }
        }
        controlsVisible = visible
        idle?.invalidate()
        if visible {
            controls.isHidden = false
            movie.isHidden = movie.timeline.clip == nil
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : (visible ? 0.1 : 0.2)
            controls.animator().alphaValue = visible ? 1 : 0
            movie.animator().alphaValue = visible ? 1 : 0
        } completionHandler: { [weak self] in
            guard let self, !self.controlsVisible else { return }
            self.controls.isHidden = true
            self.movie.isHidden = true
        }
    }

    override func mouseMoved(with event: NSEvent) { showControls() }

    func stopViewing() {
        idle?.invalidate()
        hideProgress()
        stopClip()
    }

    private func stopClip() {
        guard clip != nil || motion != nil else { return }
        progressTimer?.invalidate()
        progressTimer = nil
        if let focus = window?.firstResponder as? NSView, focus.isDescendant(of: movie) {
            window?.makeFirstResponder(self)
        }
        movie.isHidden = true
        movie.timeline.clip = nil
        motion = nil
        muted = true
        sound.isHidden = true
        clip?.playing = false
        clip?.removeFromSuperview()
        self.clip = nil
        clipSize = nil
        playback.isHidden = true
        resizeControls()
    }

    func progress(_ label: String, fraction: Double) {
        if loadingDelay != nil { pendingProgress = (label, fraction); return }
        status.stringValue = label
        indicator.setAccessibilityLabel(label)
        let spinning = fraction < 0
        if indicator.isHidden || indicator.isIndeterminate != spinning {
            indicator.stopAnimation(nil)
            indicator.isIndeterminate = spinning
            indicator.isHidden = false
            if spinning { indicator.startAnimation(nil) }
        }
        if !spinning { indicator.doubleValue = fraction }
    }

    private func hideProgress() {
        loadingDelay?.cancel()
        loadingDelay = nil
        pendingProgress = nil
        indicator.stopAnimation(nil)
        indicator.isHidden = true
        status.isHidden = true
    }

    func placeholder(failed: Bool, preview: CGImage? = nil, previous: LightboxItem? = nil) {
        hideProgress()
        stopClip()
        zoom = 1
        offset = .zero
        photo.setAccessibilityLabel(nil)
        mediaReady = false
        if failed {
            photo.image = nil
            updateMore()
            status.stringValue = "Media unavailable. Press Return to retry."
            status.isHidden = false
            return
        }
        // A cached read may still need a bridge round trip and an ImageIO decode.
        // Prefer the destination thumbnail. A previous still can bridge this
        // short gap only while it remains in the window and actions are disabled.
        if let preview {
            photo.image = NSImage(cgImage: preview, size: .zero)
            positionPhoto()
        } else if case let .clip(source, _, _, _) = previous, let poster = source.galleryPoster {
            photo.image = NSImage(cgImage: poster, size: .zero)
            positionPhoto()
        } else if previous == nil {
            photo.image = nil
        }
        updateMore()
        let hasPreview = preview != nil
        loadingDelay = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(hasPreview ? 500 : 160))
            guard !Task.isCancelled, let self else { return }
            loadingDelay = nil
            if !hasPreview { photo.image = nil; updateMore() }
            // A slow transfer with usable pixels needs only a small progress
            // bar along the bottom. Reserve the central label for empty pages.
            indicator.style = hasPreview ? .bar : .spinning
            needsLayout = true
            status.stringValue = "Loading…"
            status.isHidden = hasPreview
            if let (label, fraction) = pendingProgress { progress(label, fraction: fraction) }
            else if hasPreview { progress("Loading…", fraction: -1) }
        }
    }

    func show(_ image: NSImage, reset: Bool = false, motion: PhotoMotion? = nil) {
        stopClip()
        if reset { zoom = 1; offset = .zero }
        self.motion = motion
        if motion != nil { updatePlayback() }
        photo.setAccessibilityLabel(motion == nil ? "Message photo" : "Live Photo")
        hideProgress()
        photo.image = image
        mediaReady = true
        positionPhoto()
    }

    func installPoster(for source: ClipSource) {
        clip?.installGalleryPoster(for: source)
    }

    func show(_ source: ClipSource, size: CGSize, loop: Bool, hdrSize: Int,
              reset: Bool, previous: LightboxItem?, onFailure: @escaping () -> Void) {
        // Selecting an already-decoded clip can still race poster extraction.
        // Keep the same short, non-actionable handoff until either side wins.
        if source.galleryPoster == nil {
            if reset || mediaReady { placeholder(failed: false, previous: previous) }
        } else {
            stopClip()
            hideProgress()
            photo.image = nil
            mediaReady = true
        }
        zoom = 1
        offset = .zero
        clipSize = size
        photo.setAccessibilityLabel(loop ? "Message GIF" : "Message video")
        positionPhoto()
        let clip = ClipSurface(frame: photo.bounds, gravity: .resizeAspect)
        self.clip = clip
        clip.autoresizingMask = [.width, .height]
        clip.onDecodeError = { [weak self, weak clip] _ in
            if let clip, self?.clip === clip { onFailure() }
        }
        if !mediaReady {
            clip.onFirstFrame = { [weak self, weak clip] in
                guard let clip, let self, self.clip === clip else { return }
                hideProgress()
                photo.image = nil
                mediaReady = true
            }
        }
        photo.addSubview(clip)
        clip.showClip(source, loop: loop, hdrSize: hdrSize > 0 && clip.canPlayHDR ? hdrSize : 0)
        if !loop {
            movie.timeline.clip = clip
            movie.updateTime()
            movie.isHidden = false
            needsLayout = true
            clip.onClipEnd = { [weak self] in self?.updatePlayback() }
            progressTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] timer in
                MainActor.assumeIsolated {
                    guard let self else { timer.invalidate(); return }
                    if self.controlsVisible { self.movie.updateTime() }
                }
            }
            updatePlayback()
        }
    }

    override func layout() {
        super.layout()
        status.frame = NSRect(x: 0, y: bounds.midY - 12, width: bounds.width, height: 24)
        indicator.frame = indicator.style == .bar
            ? NSRect(x: bounds.midX - 60, y: 16, width: 120, height: 8)
            : NSRect(x: bounds.midX - 16, y: bounds.midY + 20, width: 32, height: 32)
        if movie.timeline.clip != nil {
            let width = min(640, max(0, bounds.width - 32))
            movie.frame = NSRect(x: bounds.midX - width / 2, y: 24 + (window?.screen?.safeAreaInsets.bottom ?? 0),
                                 width: width, height: 52)
        }
        controls.setFrameOrigin(NSPoint(x: bounds.maxX - 16 - controls.frame.width,
                                        y: bounds.maxY - 16 - controls.frame.height - (window?.screen?.safeAreaInsets.top ?? 0)))
        nodeRoute.setFrameOrigin(NSPoint(x: 16, y: controls.frame.midY - nodeRoute.bounds.midY))
        if let bar = callBar {
            let width = min(400, max(0, bounds.width - 32))
            let x = bounds.midX - width / 2
            let top = x + width + 12 <= controls.frame.minX ? controls.frame.maxY : controls.frame.minY - 10
            let height: CGFloat = 56
            bar.frame = NSRect(x: x, y: top - height, width: width, height: height)
        }
        positionPhoto()
    }

    private func positionPhoto() {
        guard let size = clipSize ?? photo.image?.size else { return }
        // The camera housing occupies the top edge on some Mac displays.
        var area = bounds
        area.size.height -= window?.screen?.safeAreaInsets.top ?? 0
        let scale = zoom * min(area.width / size.width, area.height / size.height)
        let w = size.width * scale, h = size.height * scale
        let dx = max(0, (w - area.width) / 2), dy = max(0, (h - area.height) / 2)
        offset.x = min(dx, max(-dx, offset.x))
        offset.y = min(dy, max(-dy, offset.y))
        photo.frame = NSRect(x: area.midX - w / 2 + offset.x, y: area.midY - h / 2 + offset.y,
                             width: w, height: h)
    }

    private func zoom(to value: CGFloat, at point: CGPoint) {
        guard mediaReady else { return }
        let next = max(1, min(8, value))
        let factor = 1 - next / zoom
        offset.x += (point.x - photo.frame.midX) * factor
        offset.y += (point.y - photo.frame.midY) * factor
        zoom = next
        positionPhoto()
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        // Transparent AppKit controls still intercept clicks during the fade.
        if !controlsVisible, hit?.isDescendant(of: controls) == true || hit?.isDescendant(of: movie) == true { return self }
        return hit === photo || hit === status || hit === indicator ? self : hit
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        guard mediaReady, photo.frame.contains(convert(event.locationInWindow, from: nil)) else { return nil }
        return mediaMenu()
    }

    @objc private func showMenu() {
        guard more.isEnabled else { return }
        let menu = mediaMenu()
        let x = controls.frame.maxX - (userInterfaceLayoutDirection == .rightToLeft ? 0 : menu.size.width)
        menu.popUp(positioning: nil, at: NSPoint(x: x, y: controls.frame.minY - 4), in: self)
    }

    @objc private func showInChat(_ item: NSMenuItem) {
        guard let key = item.representedObject as? String else { return }
        (window as? PhotoLightbox)?.showInChat(key)
    }

    private func mediaMenu() -> NSMenu {
        let menu = NSMenu()
        menu.delegate = self
        menu.allowsContextMenuPlugIns = false
        if canReply {
            let reply = menu.addItem(withTitle: "Reply", action: #selector(replyToPhoto), keyEquivalent: "r")
            reply.target = self
            reply.image = replyButton.image
        }
        if let chatKey = actionableChatKey {
            let show = menu.addItem(withTitle: "Show in Chat", action: #selector(showInChat(_:)), keyEquivalent: "")
            show.target = self
            show.representedObject = chatKey
            show.image = NSImage(systemSymbolName: "bubble.left", accessibilityDescription: nil)
        }
        guard mediaReady else { return menu }
        if !menu.items.isEmpty { menu.addItem(.separator()) }
        let copy = menu.addItem(withTitle: "Copy", action: #selector(copyMedia), keyEquivalent: "c")
        copy.target = self
        copy.image = NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil)
        let save = menu.addItem(withTitle: "Save As…", action: #selector(savePhoto), keyEquivalent: "s")
        save.target = self
        save.image = NSImage(systemSymbolName: "square.and.arrow.down", accessibilityDescription: nil)
        return menu
    }

    func menuWillOpen(_ menu: NSMenu) { idle?.invalidate() }
    func menuDidClose(_ menu: NSMenu) { if controlsVisible { showControls() } }

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        clickStart = nil
        if event.modifierFlags.contains(.control) {
            if let menu = menu(for: event) { NSMenu.popUpContextMenu(menu, with: event, for: self) }
            return
        }
        if mediaReady && !photo.frame.contains(point) { closePhoto(); return }
        if event.clickCount == 2, mediaReady {
            // The first click already toggled the HUD. Double-click only zooms.
            if controlsBeforeClick { showControls() } else { setControlsVisible(false) }
            zoom(to: zoom > 1 ? 1 : 2, at: point)
        } else if event.clickCount == 1 {
            clickStart = point
            controlsBeforeClick = controlsVisible
        }
    }

    override func mouseUp(with event: NSEvent) {
        guard clickStart != nil else { return }
        clickStart = nil
        if controlsBeforeClick { setControlsVisible(false) } else { showControls() }
    }

    override func magnify(with event: NSEvent) {
        zoom(to: zoom * (1 + event.magnification), at: convert(event.locationInWindow, from: nil))
    }

    override func scrollWheel(with event: NSEvent) {
        if zoom > 1 {
            swipe = nil
            let scale: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 14
            pan(event.scrollingDeltaX * scale, event.scrollingDeltaY * scale)
            return
        }
        // One deliberate horizontal trackpad stroke, never its momentum.
        guard event.hasPreciseScrollingDeltas, event.momentumPhase.isEmpty else { return }
        if event.phase.contains(.began) { swipe = 0 }
        guard let distance = swipe else { return }
        if !event.phase.isDisjoint(with: [.ended, .cancelled]) ||
            (distance == 0 && abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX)) {
            swipe = nil
            return
        }
        let dx = distance + event.scrollingDeltaX
        swipe = dx
        if abs(dx) >= 40 {
            swipe = nil
            (window as? PhotoLightbox)?.send(["step": dx < 0 ? 1 : -1])
        }
    }

    override func mouseDragged(with event: NSEvent) {
        if let start = clickStart {
            let point = convert(event.locationInWindow, from: nil)
            guard hypot(point.x - start.x, point.y - start.y) > 3 else { return }
            clickStart = nil
        }
        pan(event.deltaX, event.deltaY)
    }

    private func pan(_ dx: CGFloat, _ dy: CGFloat) {
        guard zoom > 1 else { return }
        offset.x += dx
        offset.y -= dy
        positionPhoto()
    }
}
