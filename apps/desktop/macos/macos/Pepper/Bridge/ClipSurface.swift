import AppKit
import AVFoundation
import CoreImage
import CryptoKit
import UniformTypeIdentifiers
import VideoToolbox

// The bridge accepts bytes and an opaque token only. Ownership of the private
// file moves from the download to a single viewer or explicit clipboard copy.
final class DownloadedClip {
    let url: URL
    let size: Int
    private var output: FileHandle?
    var complete: Bool { output == nil }

    fileprivate init(size: Int, replay: URL? = nil) throws {
        self.size = size
        let folder = try MacDraftMedia.privateFolder()
        url = folder.appendingPathComponent("Video.mp4")
        do {
            if let replay {
                // Give each reader a private lease. Evicting the cache name must
                // never interrupt AVFoundation, Save As or a clipboard copy.
                guard link(replay.path, url.path) == 0 else { throw CocoaError(.fileReadUnknown) }
                return
            }
            let free = try folder.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity
            if let free, free < size + 32 * 1024 * 1024 { throw CocoaError(.fileWriteOutOfSpace) }
            let fd = open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
            guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
            output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    fileprivate func write(offset: Double, data: String) throws {
        guard let output, let offset = Int(exactly: offset) else { throw CocoaError(.fileWriteUnknown) }
        try LargeFileStore.writeChunk(data, to: output, offset: offset, size: size, movie: true)
        if try output.offset() == UInt64(size) {
            try output.close()
            self.output = nil
        }
    }

    deinit {
        try? output?.close()
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

// Only complete validated downloads are linked into the application's private
// cache. An unsupported volume or an OS purge simply makes the next read cold.
private struct ClipReplay {
    let folder: URL
    let budget: Int
    private let lifetime: TimeInterval = 7 * 24 * 60 * 60

    static var directory: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(Bundle.main.bundleIdentifier ?? "PepperTests", isDirectory: true)
            .appendingPathComponent("VideoReplay", isDirectory: true)
    }

    private func valid(_ key: String) -> Bool {
        key.utf8.count == 64 && key.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private func metadata(_ url: URL, directory: Bool = false) -> (size: Int, modified: TimeInterval)? {
        var info = stat()
        guard lstat(url.path, &info) == 0, info.st_uid == geteuid(), info.st_mode & 0o077 == 0,
              info.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG) else { return nil }
        return (Int(info.st_size), Double(info.st_mtimespec.tv_sec) + Double(info.st_mtimespec.tv_nsec) / 1e9)
    }

    func get(_ key: String, size: Int, touch: Bool) -> DownloadedClip? {
        guard valid(key), metadata(folder, directory: true) != nil else { return nil }
        let url = folder.appendingPathComponent(key)
        guard let file = metadata(url), file.size == size,
              Date().timeIntervalSince1970 - file.modified < lifetime,
              let clip = try? DownloadedClip(size: size, replay: url) else { return nil }
        if touch { try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path) }
        return clip
    }

    func keep(_ clip: DownloadedClip, key: String) {
        guard clip.complete, valid(key) else { return }
        let files = FileManager.default
        try? files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard metadata(folder, directory: true) != nil else { return }
        let url = folder.appendingPathComponent(key)
        if metadata(url) != nil { try? files.removeItem(at: url) }
        guard link(clip.url.path, url.path) == 0 else { return }
        trim(newest: key)
    }

    func evict(_ key: String?) {
        guard metadata(folder, directory: true) != nil else { return }
        if let key {
            guard valid(key) else { return }
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(key))
        } else {
            try? FileManager.default.removeItem(at: folder)
        }
    }

    func trim(newest: String? = nil) {
        let files = FileManager.default
        guard metadata(folder, directory: true) != nil,
              let urls = try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return }
        let now = Date().timeIntervalSince1970
        var entries: [(url: URL, size: Int, modified: TimeInterval)] = []
        for url in urls where valid(url.lastPathComponent) {
            guard let file = metadata(url) else { continue }
            let age = now - file.modified
            if age >= lifetime {
                try? files.removeItem(at: url)
            } else {
                entries.append((url, file.size, url.lastPathComponent == newest ? .infinity : file.modified))
            }
        }
        // Keep the newest even if a single supported movie exceeds the budget.
        var total = 0
        for entry in entries.sorted(by: { $0.modified > $1.modified }) {
            if total > 0 && total + entry.size > budget {
                try? files.removeItem(at: entry.url)
            } else { total += entry.size }
        }
    }
}

final class ClipDownloads {
    private var pending: [String: DownloadedClip] = [:]
    private let lock = NSLock()

    private let replay: ClipReplay

    init(folder: URL = ClipReplay.directory, budget: Int = 2 * 1024 * 1024 * 1024) {
        replay = ClipReplay(folder: folder, budget: budget)
        replay.trim()
    }

    func cached(_ key: String, size: Double, touch: Bool) -> String? {
        lock.withLock {
            guard pending.count < 32, let size = Int(exactly: size),
                  size > AttachmentData.maxSize, size <= LargeFileStore.limit,
                  let clip = replay.get(key, size: size, touch: touch) else { return nil }
            let token = "pepper-video:" + UUID().uuidString
            pending[token] = clip
            return token
        }
    }

    func keep(_ token: String, key: String) {
        lock.withLock { if let clip = pending[token] { replay.keep(clip, key: key) } }
    }

    func evict(_ key: String?) { lock.withLock { replay.evict(key) } }

    func begin(_ size: Double) throws -> String {
        try lock.withLock {
            // Cached poster leases do not occupy the three network writer slots.
            guard pending.count < 32, pending.values.filter({ !$0.complete }).count < 3,
                  let size = Int(exactly: size),
                  size > AttachmentData.maxSize, size <= LargeFileStore.limit else {
                throw CocoaError(.fileWriteUnknown)
            }
            let token = "pepper-video:" + UUID().uuidString
            pending[token] = try DownloadedClip(size: size)
            return token
        }
    }

    func write(_ token: String, offset: Double, data: String) throws {
        try lock.withLock {
            guard let clip = pending[token] else { throw CocoaError(.fileWriteUnknown) }
            do { try clip.write(offset: offset, data: data) }
            catch {
                pending[token] = nil
                throw error
            }
        }
    }

    func take(_ token: String) -> DownloadedClip? {
        lock.withLock {
            guard let clip = pending.removeValue(forKey: token), clip.complete else { return nil }
            return clip
        }
    }

    func discard(_ token: String) { lock.withLock { pending[token] = nil } }
}

final class ClipSource: NSObject, AVAssetResourceLoaderDelegate {
    let bytes: Data?
    private let download: DownloadedClip?
    var fileURL: URL? { download?.url }
    private let hdr: Data?
    private static let hdrBoxID = UUID(uuidString: "7b49453e-797b-4704-8918-4562ac3e31f0")!.uuid
    private static let limit = 4 * 1024 * 1024
    private let url = URL(string: "pepper-clip://message/\(UUID().uuidString).mp4")!
    private static let queue = DispatchQueue(label: "Pepper.clipBytes", qos: .userInitiated)

    convenience init?(_ data: Data?) {
        self.init(data, maximum: Self.limit)
    }

    private init(_ file: DownloadedClip) {
        download = file
        bytes = nil
        hdr = nil
    }

    private init?(_ data: Data?, maximum: Int, allowPair: Bool = true) {
        download = nil
        guard let data, (12...maximum).contains(data.count),
              data.dropFirst(4).prefix(4).elementsEqual("ftyp".utf8) else { return nil }
        // Keep both renditions as slices. Posters, copy and save only ever see
        // the standalone AVC movie, including when opened outside the gallery.
        if allowPair, let box = Self.hdrBox(data) {
            bytes = data[..<box.start]
            hdr = box.complete ? data[(box.start + 24)...] : nil
        } else {
            bytes = data
            hdr = nil
        }
    }

    // Only a final top-level Pepper uuid box is a rendition. Never scan
    // compressed samples for a magic byte string or trust an offset alone.
    private static func hdrBox(_ data: Data) -> (start: Int, complete: Bool)? {
        var start = data.startIndex
        for _ in 0..<128 {
            let rest = data[start...]
            guard rest.count >= 8 else { return nil }
            var size = rest.prefix(4).reduce(0) { $0 << 8 | Int($1) }
            if size == 1 {
                guard rest.count >= 16, rest.dropFirst(8).prefix(4).allSatisfy({ $0 == 0 }) else { return nil }
                size = rest.dropFirst(12).prefix(4).reduce(0) { $0 << 8 | Int($1) }
                guard size >= 16 else { return nil }
            } else if rest.count >= 24, rest.dropFirst(4).prefix(4).elementsEqual("uuid".utf8),
                      withUnsafeBytes(of: hdrBoxID, { rest.dropFirst(8).prefix(16).elementsEqual($0) }) {
                guard start - data.startIndex >= 12 else { return nil }
                return (start, size == rest.count && size >= 36)
            }
            guard size >= 8, size <= rest.count else { return nil }
            start += size
        }
        return nil
    }

    func hdrSource(expectedSize: Int) -> ClipSource? {
        guard let hdr, hdr.count == expectedSize else { return nil }
        return ClipSource(hdr, maximum: DraftVideo.pairLimit, allowPair: false)
    }

    static func decode(_ uri: String) -> ClipSource? {
        if uri.hasPrefix("pepper-video:") {
            guard let file = PepperVideoBytes.take(uri) else { return nil }
            // Only the bounded legacy format can carry a second HDR movie.
            if file.size > DraftVideo.pairLimit { return ClipSource(file) }
            let data = try? Data(contentsOf: file.url, options: .alwaysMapped)
            return ClipSource(data, maximum: DraftVideo.pairLimit)
        }
        let prefix = "data:video/mp4;base64,"
        guard uri.hasPrefix(prefix), uri.utf8.count <= prefix.utf8.count + ((limit + 2) / 3) * 4 else { return nil }
        return ClipSource(Data(base64Encoded: String(uri.dropFirst(prefix.count))))
    }

    // A lightweight first frame travels with the viewer's bounded clip window.
    @MainActor var galleryPoster: CGImage?

    @MainActor func prepareGalleryPoster() async {
        guard galleryPoster == nil, !Task.isCancelled else { return }
        let frame = await ClipPosters.firstFrame(asset())
        if !Task.isCancelled { galleryPoster = frame }
    }

    func asset() -> AVURLAsset {
        let asset = AVURLAsset(url: fileURL ?? url, options: [
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
        ])
        if download == nil { asset.resourceLoader.setDelegate(self, queue: Self.queue) }
        return asset
    }

    func save(to destination: URL) throws {
        let files = FileManager.default
        let folder = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                   appropriateFor: destination, create: true)
        defer { try? files.removeItem(at: folder) }
        let temp = folder.appendingPathComponent("Video.mp4")
        if let download {
            try withExtendedLifetime(download) { try files.copyItem(at: download.url, to: temp) }
        } else if let bytes {
            try bytes.write(to: temp, options: .withoutOverwriting)
        }
        try AttachmentData.publish(temp, to: destination)
    }

    func resourceLoader(_ loader: AVAssetResourceLoader,
                        shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        guard let bytes, request.request.url == url else { return false }
        if let info = request.contentInformationRequest {
            info.contentType = UTType.mpeg4Movie.identifier
            info.contentLength = Int64(bytes.count)
            info.isByteRangeAccessSupported = true
        }
        if let range = request.dataRequest {
            let start = Int(range.currentOffset)
            guard (0...bytes.count).contains(start) else { return false }
            let count = range.requestsAllDataToEndOfResource ? bytes.count - start : min(range.requestedLength, bytes.count - start)
            let offset = bytes.startIndex + start
            range.respond(with: bytes[offset..<(offset + count)])
        }
        request.finishLoading()
        return true
    }

}

// Public, content-addressed News media never goes through the JS bridge as
// base64. Keep the attachment player's byte-only AVAsset boundary intact.
private final class NewsClips: NSObject, URLSessionTaskDelegate {
    private static let limit = 4 * 1024 * 1024
    private static let cache: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.totalCostLimit = limit * 2
        cache.countLimit = 6
        return cache
    }()
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: NewsClips(), delegateQueue: nil)
    }()

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func load(_ uri: String) async throws -> ClipSource? {
        let prefix = "pepper-news:https://updates.peppermessenger.com/news/"
        guard uri.hasPrefix(prefix), uri.hasSuffix(".mp4") else { return nil }
        let hash = uri.dropFirst(prefix.count).dropLast(4)
        guard hash.utf8.count == 64, hash.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let url = URL(string: String(uri.dropFirst("pepper-news:".count))) else { return nil }
        let key = String(hash) as NSString
        if let data = cache.object(forKey: key) { return ClipSource(data as Data) }
        let (stream, response) = try await session.bytes(from: url)
        guard response.url == url, (response as? HTTPURLResponse)?.statusCode == 200,
              response.expectedContentLength <= limit else { stream.task.cancel(); return nil }
        var bytes = Data()
        bytes.reserveCapacity(max(0, Int(response.expectedContentLength)))
        for try await byte in stream {
            guard bytes.count < limit, !Task.isCancelled else { stream.task.cancel(); return nil }
            bytes.append(byte)
        }
        guard SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == hash,
              let clip = ClipSource(bytes) else { return nil }
        cache.setObject(bytes as NSData, forKey: key, cost: bytes.count)
        return clip
    }
}

extension AppDelegate {
    func makeClipSurface() -> NSView { ClipSurface(frame: .zero, gravity: .resizeAspectFill) }
    func clearClipPosters(_ account: String) {
        if ClipPosters.current?.account == account { ClipPosters.current = nil }
    }
    func makeGifPreview() -> NSView { GifPreview() }
    func makeGifHint() -> NSView { GifHint() }
}

// NSTextView draws the new character before React can remove the hint.
// Hide it in the editor's own change notification, including paste and IME.
private final class GifHint: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self, name: NSText.didChangeNotification, object: nil)
        guard let window else { return }
        NotificationCenter.default.addObserver(self, selector: #selector(updateHint),
            name: NSText.didChangeNotification, object: nil)
        if let editor = window.firstResponder as? NSTextView { update(editor) }
    }

    @objc private func updateHint(_ note: Notification) {
        if let editor = note.object as? NSTextView, editor === window?.firstResponder { update(editor) }
    }

    private func update(_ editor: NSTextView) {
        isHidden = editor.string.lowercased() != "@gif "
    }
}

// RN macOS flattens animated images during resizing. Let AppKit advance
// the original GIF frames, and let the tile clip them at their natural ratio.
private final class GifPreview: NSImageView {
    private var request: Task<Void, Never>?
    @objc var onQuickPick: (([String: Any]) -> Void)?
    @objc var holdMs: Double = 0 { didSet { if holdMs == 0 { endPress() } } }
    @objc var fadeMs: Double = 0
    @objc var onPreviewReady: (([String: Any]) -> Void)?
    @objc var onDecodeError: (([String: Any]) -> Void)?
    @objc var uri: String? {
        didSet {
            guard uri != oldValue else { return }
            endPress()
            request?.cancel()
            image = nil
            guard let uri, let url = URL(string: uri), url.scheme == "https" else { return }
            imageScaling = .scaleAxesIndependently
            request = Task { [weak self] in
                let result = try? await URLSession.shared.data(from: url)
                guard !Task.isCancelled, let self else { return }
                guard let (data, response) = result, response.mimeType == "image/gif",
                      let preview = NSImage(data: data) else { onDecodeError?([:]); return }
                image = preview
                animates = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
                onPreviewReady?([:])
            }
        }
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        holdMs > 0 && image != nil && super.hitTest(point) != nil ? self : nil
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        endPress()
        if window != nil { _ = Self.mouseDownMonitor }
    }

    private static func tile(at event: NSEvent) -> GifPreview? {
        guard let root = event.window?.contentView else { return nil }
        let point = root.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow
        return root.hitTest(point) as? GifPreview
    }

    // Own the whole pointer sequence before RN's press recognizer sees it.
    // Keyboard and accessibility activation still go through the Pressable.
    private static let mouseDownMonitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { event in
        guard !event.modifierFlags.contains(.control), let source = tile(at: event) else { return event }
        source.beginPress(event)
        return nil
    }

    private var monitor: Any?
    private var timer: Timer?
    private var overlay: GifOverlay?

    private func beginPress(_ down: NSEvent) {
        guard let window else { return }
        endPress()
        let delay = holdMs / 1000
        NotificationCenter.default.addObserver(self, selector: #selector(endPress),
            name: NSWindow.didResignKeyNotification, object: window)
        NotificationCenter.default.addObserver(self, selector: #selector(endPress),
            name: NSWindow.willCloseNotification, object: window)
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let root = self.window?.contentView else { return }
                let view = GifOverlay(frame: root.bounds)
                view.autoresizingMask = [.width, .height]
                view.wantsLayer = true
                view.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.67).cgColor
                view.imageScaling = .scaleProportionallyUpOrDown
                view.image = self.image
                view.animates = self.animates
                view.alphaValue = 0
                root.addSubview(view)
                self.overlay = view
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = self.animates ? self.fadeMs / 1000 : 0
                    view.animator().alphaValue = 1
                }
            }
        }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp,
            .leftMouseDown, .rightMouseDown, .scrollWheel, .keyDown]) { [weak self] event in
            guard let self else { return event }
            if event.type == .scrollWheel && event.scrollingDeltaX == 0 && event.scrollingDeltaY == 0 { return event }
            guard event.window === self.window, event.type == .leftMouseUp || event.type == .leftMouseDragged else {
                self.endPress()
                return event
            }
            let target = Self.tile(at: event)
            let a = down.locationInWindow, b = event.locationInWindow
            let moved = hypot(a.x - b.x, a.y - b.y) > 10
            if event.type == .leftMouseUp {
                let pick = self.overlay == nil && !moved && target === self && event.timestamp - down.timestamp < delay
                self.endPress()
                if pick { self.onQuickPick?([:]) }
            } else if let overlay = self.overlay {
                if let target, target.image !== overlay.image { overlay.image = target.image }
            } else if moved {
                self.endPress()
            }
            return nil
        }
    }

    @objc private func endPress() {
        guard let monitor else { return }
        NSEvent.removeMonitor(monitor)
        self.monitor = nil
        NotificationCenter.default.removeObserver(self, name: NSWindow.didResignKeyNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: NSWindow.willCloseNotification, object: nil)
        timer?.invalidate()
        timer = nil
        overlay?.removeFromSuperview()
        overlay = nil
    }

    deinit { request?.cancel() }
}

private final class GifOverlay: NSImageView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

// Only the current account owns a poster cache. Surfaces and in-flight
// snapshots hold it weakly so logout also discards any late results.
@MainActor private final class ClipPosters {
    static var current: ClipPosters?
    let account: String
    let frames = NSCache<NSString, CGImage>()

    init(account: String) {
        self.account = account
        frames.countLimit = 48
        frames.totalCostLimit = 8 * 1024 * 1024
    }

    // These tiny, one-off blurs don't need a GPU pipeline or texture cache.
    private nonisolated static let context = CIContext(options: [.cacheIntermediates: false, .useSoftwareRenderer: true])

    nonisolated static func firstFrame(_ asset: AVAsset, thumbnail: Bool = false) async -> CGImage? {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        let edge: CGFloat = thumbnail ? 384 : 112
        generator.maximumSize = CGSize(width: edge, height: edge)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.2, preferredTimescale: 600)
        guard !Task.isCancelled, let frame = try? await generator.image(at: .zero).image,
              !Task.isCancelled else { return nil }
        if thumbnail { return frame }
        let image = CIImage(cgImage: frame)
        return context.createCGImage(image.clampedToExtent().applyingGaussianBlur(sigma: 1), from: image.extent)
    }
}

final class ClipSurface: NSView, LightboxSurface {
    static let audioChanged = Notification.Name("PepperClipCallAudioChanged")
    private static var calls: Set<UInt64> = []
    static var inCall: Bool { !calls.isEmpty }

    static func callAudio(_ handle: UInt64, active: Bool) {
        let previous = inCall
        if active { calls.insert(handle) } else { calls.remove(handle) }
        if previous != inCall { NotificationCenter.default.post(name: audioChanged, object: nil) }
    }

    private let video: AVPlayerLayer
    private let poster = CALayer()
    private var spinner: NSProgressIndicator?
    private weak var posters: ClipPosters?
    private var snapshot: Task<Void, Never>?
    private var ready: NSKeyValueObservation?
    private var source: ClipSource?
    private var hdrSource: ClipSource?
    private var decoding: Task<Void, Never>?
    private var status: NSKeyValueObservation?
    private var looper: AVPlayerLooper?
    private var loopStatus: NSKeyValueObservation?
    @objc var gallery: String?
    @objc var photoKey: String? { didSet { if oldValue != photoKey { bindPoster() } } }
    @objc var posterAccount: String? { didSet { if oldValue != posterAccount { bindPoster() } } }
    @objc var loading = false { didSet { updatePlaceholder() } }
    @objc var deferred = false
    @objc var hdrSize = 0
    @objc var onDecodeError: (([String: Any]) -> Void)?
    var onClipEnd: (() -> Void)?
    var onFirstFrame: (() -> Void)?
    @objc var onPlaybackEnd: (([String: Any]) -> Void)?
    @objc var onReplayDuration: (([String: Any]) -> Void)?
    @objc var muted = false { didSet { syncPlayback() } }
    var volume: Float = 1 { didSet { video.player?.volume = volume } }
    @objc var playing = false { didSet { syncPlayback() } }
    @objc var loop = false { didSet { syncPlayback() } }
    @objc var uri: String? {
        didSet {
            guard uri != oldValue else { return }
            reset()
            guard let uri else { return }
            decoding = Task.detached(priority: .userInitiated) { [weak self] in
                if uri.hasPrefix("pepper-news:") {
                    let clip = try? await NewsClips.load(uri)
                    await self?.installNews(clip)
                } else if uri.hasPrefix("pepper-draft:") {
                    let asset = await MacDraftMedia.shared.videoAsset(uri)
                    await self?.installAsset(asset)
                } else {
                    let source = ClipSource.decode(uri)
                    await self?.install(source)
                }
            }
        }
    }

    init(frame: NSRect, gravity: AVLayerVideoGravity) {
        // Both layer creation and initial gravity must share a non-animated
        // transaction. Otherwise AVFoundation scales the first visible frame.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        video = AVPlayerLayer()
        video.videoGravity = gravity
        CATransaction.commit()
        super.init(frame: frame)
        NotificationCenter.default.addObserver(self, selector: #selector(callChanged),
            name: Self.audioChanged, object: nil)
    }

    @objc private func callChanged() {
        if Self.inCall && !muted && !loop {
            playing = false
            muted = true
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func makeBackingLayer() -> CALayer { video }

    deinit {
        decoding?.cancel()
        snapshot?.cancel()
    }

    private func bindPoster() {
        guard let posterAccount, photoKey != nil else {
            posters = nil
            poster.removeFromSuperlayer()
            poster.contents = nil
            return
        }
        if ClipPosters.current?.account != posterAccount {
            ClipPosters.current = ClipPosters(account: posterAccount)
        }
        posters = ClipPosters.current
        installPoster(previewFrame, gravity: .resizeAspectFill)
    }

    var previewFrame: CGImage? {
        photoKey.flatMap { posters?.frames.object(forKey: $0 as NSString) }
    }

    private func installPoster(_ frame: CGImage?, gravity: CALayerContentsGravity) {
        wantsLayer = true
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        poster.name = "PepperClipPoster"
        poster.contentsGravity = gravity
        poster.masksToBounds = true
        poster.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
        poster.frame = video.bounds
        video.addSublayer(poster)
        poster.contents = frame
        CATransaction.commit()
        updatePlaceholder()
    }

    private func updatePlaceholder() {
        // Keep the poster over the player until it has pixels to present.
        let displaying = video.player != nil && video.isReadyForDisplay
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        poster.isHidden = displaying
        CATransaction.commit()
        if displaying || poster.contents != nil {
            onFirstFrame?()
            onFirstFrame = nil
        }
        if !loading || displaying || poster.contents != nil {
            spinner?.stopAnimation(nil)
            spinner?.removeFromSuperview()
            spinner = nil
        } else if spinner == nil {
            let indicator = NSProgressIndicator(frame: NSRect(x: bounds.midX - 10, y: bounds.midY - 10, width: 20, height: 20))
            indicator.style = .spinning
            indicator.appearance = NSAppearance(named: .darkAqua)
            indicator.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
            addSubview(indicator)
            indicator.startAnimation(nil)
            spinner = indicator
        }
    }

    // An offscreen decode can finish after paging has already started the
    // player. Attach that snapshot to this source only, until AV has pixels.
    func installGalleryPoster(for source: ClipSource) {
        guard self.source === source, let frame = source.galleryPoster else { return }
        installPoster(frame, gravity: .resizeAspect)
    }

    private func preparePoster(_ item: AVPlayerItem) {
        guard posters != nil || poster.contents != nil || onFirstFrame != nil else { return }
        ready = video.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self, weak item] _, _ in
            DispatchQueue.main.async {
                if let item, self?.video.player?.currentItem === item { self?.updatePlaceholder() }
            }
        }
        guard poster.contents == nil, let posters, let photoKey else { return }
        snapshot = Task(priority: .utility) { [weak self, weak posters] in
            guard let frame = await ClipPosters.firstFrame(item.asset), !Task.isCancelled,
                  let posters, let self, self.posters === posters, self.photoKey == photoKey else { return }
            posters.frames.setObject(frame, forKey: photoKey as NSString, cost: frame.bytesPerRow * frame.height)
            poster.contents = frame
            updatePlaceholder()
        }
    }

    func open() -> Bool {
        guard let gallery, let photoKey, let app = window?.delegate as? AppDelegate else { return false }
        if deferred { return app.showPhoto(nil, gallery: gallery, key: photoKey) }
        guard let source else { return false }
        let size = video.player?.currentItem?.presentationSize ?? .zero
        if let previewFrame { source.galleryPoster = previewFrame }
        return app.showPhoto(.clip(source, size.width > 0 && size.height > 0 ? size : bounds.size, loop: loop, hdrSize: hdrSize),
                             gallery: gallery, key: photoKey)
    }

    // A second, SDR monitor can host the window even if AVPlayer reports
    // global HDR eligibility.
    var canPlayHDR: Bool {
        (window?.screen?.maximumPotentialExtendedDynamicRangeColorComponentValue ?? 1) > 1 &&
            AVPlayer.eligibleForHDRPlayback && VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)
    }

    func showClip(_ source: ClipSource, loop: Bool, hdrSize: Int = 0) {
        if let frame = source.galleryPoster { installPoster(frame, gravity: .resizeAspect) }
        self.loop = loop
        if Self.inCall { muted = true }
        playing = true
        hdrSource = loop ? nil : source.hdrSource(expectedSize: hdrSize)
        install(source)
    }

    var playbackTime: (position: Double, duration: Double)? {
        guard !loop, let item = video.player?.currentItem, item.status == .readyToPlay,
              item.duration.isNumeric, item.duration.seconds > 0 else { return nil }
        let position = item.currentTime().seconds
        guard position.isFinite else { return nil }
        return (position, item.duration.seconds)
    }

    func seek(to seconds: Double) {
        guard seconds.isFinite, let time = playbackTime else { return }
        let target = CMTime(seconds: min(time.duration, max(0, seconds)), preferredTimescale: 600)
        video.player?.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func showDeferredPoster(_ frame: CGImage) {
        guard deferred, let posters, let photoKey else { return }
        posters.frames.setObject(frame, forKey: photoKey as NSString, cost: frame.bytesPerRow * frame.height)
        installPoster(frame, gravity: .resizeAspectFill)
    }

    private func install(_ clip: ClipSource?) {
        guard !Task.isCancelled else { return }
        guard let clip else { onDecodeError?([:]); return }
        // A deferred cell receives either a one-frame preview or a read-only
        // replay lease. Never retain the clip or attach a player to the row.
        if deferred {
            if posters == nil { bindPoster() }
            let needsFrame = previewFrame == nil
            // Only local replay leases carry the complete movie. A sparse
            // data URI describes a single frame, not the original runtime.
            let readTime = uri?.hasPrefix("pepper-video:") == true && onReplayDuration != nil
            guard needsFrame || readTime else { return }
            snapshot = Task(priority: .utility) { [weak self] in
                defer { withExtendedLifetime(clip) {} }
                let asset = clip.asset()
                if needsFrame {
                    let image = await ClipPosters.firstFrame(asset, thumbnail: true)
                    guard !Task.isCancelled, let self else { return }
                    guard let frame = image else { onDecodeError?([:]); return }
                    showDeferredPoster(frame)
                    if let gallery, let photoKey, let app = window?.delegate as? AppDelegate {
                        app.refreshVideoPreview(gallery, key: photoKey)
                    }
                }
                if readTime, let duration = try? await asset.load(.duration),
                   !Task.isCancelled, duration.isNumeric, duration.seconds > 0, let self, let photoKey {
                    onReplayDuration?(["seconds": duration.seconds, "key": photoKey])
                }
            }
            return
        }
        source = clip
        installAsset((hdrSource ?? clip).asset())
    }

    func installNews(_ clip: ClipSource?) async {
        guard !Task.isCancelled else { return }
        guard let clip else { onDecodeError?([:]); return }
        let asset = clip.asset()
        // AVPlayerLooper otherwise loads the duration synchronously on the main thread.
        let duration = try? await asset.load(.duration)
        guard !Task.isCancelled else { return }
        guard let duration, duration.isNumeric, duration > .zero else {
            onDecodeError?([:])
            return
        }
        source = clip
        guard loop else { installAsset(asset); return }

        // Queue the next pass before the current one ends. News is always
        // silent, and the normal player still owns single-pass Reduce Motion.
        wantsLayer = true
        let queue = AVQueuePlayer()
        queue.isMuted = true
        let looper = AVPlayerLooper(player: queue, templateItem: AVPlayerItem(asset: asset))
        self.looper = looper
        loopStatus = looper.observe(\.status, options: [.initial, .new]) { [weak self] looper, _ in
            guard looper.status == .failed else { return }
            DispatchQueue.main.async {
                guard let self, self.looper === looper else { return }
                self.clearPlayer()
                self.onDecodeError?([:])
            }
        }
        video.player = queue
        syncPlayback()
    }

    private func installAsset(_ asset: AVURLAsset?, resumeAt time: CMTime = .zero) {
        guard !Task.isCancelled else { return }
        guard let asset else { onDecodeError?([:]); return }
        wantsLayer = true
        let item = AVPlayerItem(asset: asset)
        status = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            guard item.status == .failed else { return }
            DispatchQueue.main.async {
                self?.failed(item)
            }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(failedToPlay(_:)),
            name: AVPlayerItem.failedToPlayToEndTimeNotification, object: item)
        NotificationCenter.default.addObserver(self, selector: #selector(ended),
            name: AVPlayerItem.didPlayToEndTimeNotification, object: item)
        video.player = AVPlayer(playerItem: item)
        video.player?.volume = volume
        if time.isNumeric && time > .zero { video.player?.seek(to: time) }
        syncPlayback()
        preparePoster(item)
    }

    @objc nonisolated private func failedToPlay(_ note: Notification) {
        guard let item = note.object as? AVPlayerItem else { return }
        DispatchQueue.main.async { [weak self] in self?.failed(item) }
    }

    // A Main10 decoder can fail after the item becomes ready. Fall back
    // once, ignoring late callbacks from a removed or replaced player.
    private func failed(_ item: AVPlayerItem) {
        guard video.player?.currentItem === item else { return }
        let time = item.currentTime()
        clearPlayer()
        guard let source, hdrSource != nil else { onDecodeError?([:]); return }
        hdrSource = nil
        installAsset(source.asset(), resumeAt: time)
    }

    @objc private func ended() {
        video.player?.seek(to: .zero)
        if loop { syncPlayback() }
        else {
            playing = false
            onClipEnd?()
            onPlaybackEnd?([:])
        }
    }

    private func reset() {
        decoding?.cancel()
        clearPlayer()
        source = nil
        hdrSource = nil
        updatePlaceholder()
    }

    private func clearPlayer() {
        snapshot?.cancel()
        ready = nil
        status = nil
        loopStatus = nil
        looper?.disableLooping()
        looper = nil
        NotificationCenter.default.removeObserver(self, name: AVPlayerItem.didPlayToEndTimeNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: AVPlayerItem.failedToPlayToEndTimeNotification, object: nil)
        video.player?.pause()
        video.player = nil
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: nil)
        if let window {
            NotificationCenter.default.addObserver(self, selector: #selector(syncPlayback),
                name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        syncPlayback()
    }

    @objc private func syncPlayback() {
        guard let player = video.player else { return }
        player.isMuted = loop || muted || Self.inCall
        if playing && window?.occlusionState.contains(.visible) == true { player.play() }
        else { player.pause() }
    }
}
