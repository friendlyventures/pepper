// From apps/desktop/macos:
// xcrun swiftc macos/Pepper/Bridge/{ClipSurface,PhotoLightbox,AttachmentData,MacDraftMedia}.swift \
//   ../../mobile/modules/pepper-actions/ios/{DraftVideo,DraftPhoto,MotionAttachment,PhotoJPEG}.swift \
//   tests/ClipPlaybackTest.swift -o /tmp/pepper-clip-test && /tmp/pepper-clip-test
import AppKit
import AVFoundation

// The harness uses the real player and loader without a React Native host.
enum PepperVideoBytes {
    static let cache = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    static let downloads = ClipDownloads(folder: cache)
    static func take(_ id: String) -> DownloadedClip? { downloads.take(id) }
}
enum MacWindow {
    static func photoGallery(_ event: [String: Any]) {}
    @MainActor static func makeViewerRoute() -> NSView { NSView() }
}
@MainActor final class AppDelegate: NSObject, NSWindowDelegate { var chats = NSWindow() }
protocol MacPhotoDeck {}

@main
struct ClipPlaybackTest {
    @MainActor static func photoHandoff() async throws {
        func jpeg(_ edge: Int) -> String {
            let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: edge, pixelsHigh: edge,
                bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
            return bitmap.representation(using: .jpeg, properties: [:])!.base64EncodedString()
        }
        let thumbnail = jpeg(8), full = "data:image/jpeg;base64," + jpeg(64)
        let window = NSWindow(contentRect: NSMakeRect(0, 0, 128, 128), styleMask: .borderless,
                              backing: .buffered, defer: false)
        let deck = PhotoDeck(frame: window.contentView!.bounds)
        window.contentView!.addSubview(deck)
        deck.selection = ["keys": ["a"], "index": 0]
        deck.sources = ["a": ["thumbnail": thumbnail]]
        let layer = deck.layer!.sublayers!.first!.sublayers!.first!
        let preview = layer.contents as! CGImage
        precondition(preview.width == 8)
        deck.sources = ["a": ["thumbnail": thumbnail, "uri": full]]
        precondition(layer.contents as! CGImage === preview)
        for _ in 0..<100 where layer.contents as! CGImage === preview {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition((layer.contents as! CGImage).width == 64)
        // Exercise the real AppKit canvas without ordering the panel onscreen.
        // A warm page swaps in synchronously, and a quick reversal cancels both
        // the loading label and any early transfer progress.
        let panel = PhotoLightbox(display: NSScreen.main!, item: .photo(preview, full), gallery: "test", key: "a")
        let views = panel.contentView!.subviews
        let still = views.compactMap { $0 as? NSImageView }.first!
        let status = views.compactMap { $0 as? NSTextField }.first!
        let progress = views.compactMap { $0 as? NSProgressIndicator }.first!
        let rightClick = NSEvent.mouseEvent(with: .rightMouseDown,
            location: NSPoint(x: still.frame.midX, y: still.frame.midY), modifierFlags: [], timestamp: 0,
            windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        precondition(panel.contentView?.menu(for: rightClick) != nil)
        let more = views.flatMap { $0.subviews }.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "More actions" }!
        panel.select(["a", "b"], canReply: true, canShow: true)
        panel.load(full, key: "b")
        panel.select(["b", "a"], canReply: true, canShow: true)
        panel.progress("b", label: "Downloading", fraction: 0.25)
        precondition(still.image != nil && status.isHidden && progress.isHidden)
        precondition(panel.contentView?.menu(for: rightClick) == nil && !more.isEnabled)
        for _ in 0..<100 where still.image?.size.width != 64 {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(still.image?.size.width == 64 && status.isHidden && progress.isHidden)
        precondition(panel.contentView?.menu(for: rightClick) != nil)
        panel.select(["a", "b"], canReply: true, canShow: true)
        precondition(still.image?.size.width == 8)
        panel.select(["b", "a", "c"], canReply: true, canShow: true)
        precondition(still.image?.size.width == 64)
        panel.select(["c", "b"], canReply: true, canShow: true)
        panel.progress("c", label: "Downloading", fraction: 0.5)
        panel.select(["b", "a", "c"], canReply: true, canShow: true)
        try await Task.sleep(for: .milliseconds(210))
        precondition(still.image?.size.width == 64 && status.isHidden && progress.isHidden)
        panel.select(["c", "b"], canReply: true, canShow: true)
        panel.progress("c", label: "Downloading", fraction: 0.75)
        try await Task.sleep(for: .milliseconds(210))
        precondition(still.image == nil && !progress.isHidden && progress.doubleValue == 0.75)
        precondition(more.isEnabled)
        panel.select(["c", "b"], canReply: false, canShow: false)
        precondition(!more.isEnabled)
        panel.select(["b"], canReply: true, canShow: true)
        panel.load("invalid", key: "c")
        precondition(still.image?.size.width == 64 && status.isHidden && progress.isHidden)

        // Return to an offscreen image after its full attachment has left
        // the three-item window. Keep the correct pixels without stale actions.
        panel.select(["c"], canReply: false, canShow: true)
        panel.select(["b", "c"], canReply: true, canShow: true)
        panel.progress("b", label: "Downloading", fraction: 0.25)
        try await Task.sleep(for: .milliseconds(220))
        precondition(still.image?.size.width == 64 && status.isHidden && progress.isHidden)
        precondition(panel.contentView?.menu(for: rightClick) == nil)
        try await Task.sleep(for: .milliseconds(340))
        precondition(still.image != nil && status.isHidden && !progress.isHidden)
        precondition(progress.style == .bar && progress.doubleValue == 0.25)
        panel.load(full, key: "b")
        for _ in 0..<100 where !more.isEnabled {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(more.isEnabled && progress.isHidden)

        // A clip can arrive with its poster still decoding. The player must
        // receive that late poster without needing a second navigation.
        let bytes = try Data(contentsOf: URL(fileURLWithPath: "../../node/tests/fixtures/clip.mp4"))
        let clip = ClipSource(bytes)!
        let movie = PhotoLightbox(display: NSScreen.main!, item: .clip(clip, CGSize(width: 160, height: 96),
            loop: false, hdrSize: 0), gallery: "test", key: "movie")
        let photoView = movie.contentView!.subviews.compactMap { $0 as? NSImageView }.first!
        let player = photoView.subviews.compactMap { $0 as? ClipSurface }.first!
        for _ in 0..<200 where clip.galleryPoster == nil { try await Task.sleep(for: .milliseconds(10)) }
        precondition(clip.galleryPoster != nil)
        precondition(player.layer?.sublayers?.contains { $0.contents != nil } == true)
        // AppKit also reports display changes during playback. Fit the new
        // screen without tearing down the panel, replacing the player or
        // resetting controls when adjacent messages arrive.
        window.addChildWindow(movie, ordered: .above)
        let video = (player.layer as! AVPlayerLayer).player!
        movie.setContentSize(NSSize(width: 375, height: 640))
        player.muted = true
        movie.select(["movie", "new"], canReply: false, canShow: true)
        NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: NSApp)
        precondition(movie.parent === window && movie.frame == (window.screen ?? NSScreen.main)?.frame)
        precondition((player.layer as! AVPlayerLayer).player === video && player.playing && player.muted)
        player.muted = false
        // The old timeline occupied the same rectangle as More and Close.
        // Check actual hit areas in both portrait and wide desktop layouts.
        let canvas = movie.contentView!
        let chrome = canvas.subviews.flatMap { $0.subviews }
        let slider = chrome.compactMap { $0 as? NSSlider }.first!
        let volume = chrome.compactMap { $0 as? NSSlider }.last!
        // The full-screen panel covers the chat. Its independent call strip
        // must preserve the playing video while ringing and on decline.
        let app = AppDelegate()
        app.chats = window
        var events: [String] = []
        func mirror(_ call: [String: Any]) {
            app.viewerCall(call) { id, action in events.append(id + "/" + action) }
            canvas.layoutSubtreeIfNeeded()
        }
        func callButton(_ label: String) -> NSButton {
            canvas.subviews.flatMap { $0.subviews }.compactMap { $0 as? NSButton }
                .first { $0.accessibilityLabel() == label }!
        }
        mirror(["id": "first", "incoming": true, "name": "Sam", "status": "Incoming voice call"])
        let answer = callButton("Answer with audio")
        let decline = callButton("Decline")
        for width in [320, 375, 1850] {
            movie.setContentSize(NSSize(width: width, height: 640))
            canvas.layoutSubtreeIfNeeded()
            let track = slider.convert(slider.bounds, to: canvas)
            precondition(volume.isHidden == (width < 520))
            precondition(!slider.isHiddenOrHasHiddenAncestor && track.width >= 72 && track.midY < canvas.bounds.midY)
            for button in [answer, decline] {
                let rect = button.convert(button.bounds, to: canvas)
                precondition(canvas.bounds.contains(rect) && !rect.intersects(track))
                precondition(canvas.hitTest(NSPoint(x: rect.midX, y: rect.midY)) === button)
            }
            for label in ["Pause", "Mute", "More actions", "Close viewer"] {
                let button = chrome.first { $0.accessibilityLabel() == label && !$0.isHiddenOrHasHiddenAncestor }!
                let rect = button.convert(button.bounds, to: canvas)
                precondition(canvas.bounds.contains(rect) && !rect.intersects(track))
                precondition(canvas.hitTest(NSPoint(x: rect.midX, y: rect.midY)) === button)
            }
        }
        decline.performClick(nil)
        mirror([:])
        precondition(answer.window == nil && decline.window == nil)
        precondition(player.playing && !player.muted && (player.layer as! AVPlayerLayer).player === video)
        mirror(["id": "next", "incoming": true])
        answer.performClick(nil) // A stale click cannot answer the next caller.
        callButton("Answer with audio").performClick(nil)
        ClipSurface.callAudio(1, active: true)
        precondition(!player.playing && player.muted && (player.layer as! AVPlayerLayer).player === video)
        mirror(["id": "next", "canMute": true])
        callButton("Mute microphone").performClick(nil)
        mirror(["id": "next", "canMute": true, "sharing": true])
        let stop = callButton("Stop sharing")
        for width in [320, 1850] {
            movie.setContentSize(NSSize(width: width, height: 640))
            canvas.layoutSubtreeIfNeeded()
            let rect = stop.convert(stop.bounds, to: canvas)
            precondition(canvas.bounds.contains(rect) && stop.title == "Stop sharing")
            precondition(canvas.hitTest(NSPoint(x: rect.midX, y: rect.midY)) === stop)
            precondition(!stop.frame.intersects(callButton("End call").frame))
        }
        stop.performClick(nil)
        mirror(["id": "next", "canMute": true, "cameraOn": true])
        stop.performClick(nil) // A stale stop must not switch off the new source.
        callButton("Turn off camera").performClick(nil)
        mirror(["id": "next", "canMute": true, "muted": true])
        callButton("Unmute microphone").performClick(nil)
        callButton("End call").performClick(nil)
        ClipSurface.callAudio(1, active: false)
        mirror([:])
        precondition(!player.playing && player.muted)
        player.playing = true
        precondition(events == ["first/decline", "next/answer", "next/mute", "next/stopSharing",
                                "next/cameraOff", "next/unmute", "next/end"])
        func key(_ code: UInt16, _ text: String) {
            movie.keyDown(with: NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: movie.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text,
                isARepeat: false, keyCode: code)!)
        }
        for level in [0.32, 0] {
            volume.doubleValue = level
            volume.sendAction(volume.action, to: volume.target)
        }
        precondition(player.muted)
        key(46, "m")
        precondition(!player.muted && abs(volume.doubleValue - 0.32) < 0.001)
        key(46, "m")
        key(49, " ")
        precondition(player.muted && !player.playing)
        movie.select(["other", "movie"], canReply: false, canShow: true)
        precondition(slider.isHiddenOrHasHiddenAncestor)
        precondition(photoView.image != nil)
        movie.select(["movie", "other"], canReply: false, canShow: true)
        precondition(photoView.subviews.contains { $0 is ClipSurface })
        key(53, "\u{1b}")
        precondition(movie.parent == nil && movie.contentView == nil)

        deck.sources = [:]
        precondition(layer.contents == nil)

        let photo = PhotoSurface(frame: deck.bounds)
        window.contentView!.addSubview(photo)
        var failed = false
        photo.onDecodeError = { _ in failed = true }
        photo.source = ["key": "a", "thumbnail": thumbnail, "uri": full]
        precondition(photo.layer!.contents != nil)
        photo.source = ["key": "b", "uri": full]
        precondition(photo.layer!.contents == nil)
        photo.source = ["key": "c", "thumbnail": thumbnail, "uri": "invalid"]
        for _ in 0..<100 where !failed { try await Task.sleep(for: .milliseconds(10)) }
        precondition(failed && photo.layer!.contents == nil)
    }

    static func decode(_ clip: ClipSource, codec: CMVideoCodecType) async throws {
        let asset = clip.asset()
        let tracks = try await asset.loadTracks(withMediaType: .video)
        let formats = try await tracks[0].load(.formatDescriptions)
        precondition(CMFormatDescriptionGetMediaSubType(formats[0]) == codec)
        let frame = try await AVAssetImageGenerator(asset: asset).image(at: .zero).image
        precondition(frame.width == 160 && frame.height == 96)
    }

    @MainActor static func deferredPoster() async throws {
        let path = ProcessInfo.processInfo.environment["PEPPER_TEST_POSTER"] ?? "../../node/tests/fixtures/clip.mp4"
        let clip = try Data(contentsOf: URL(fileURLWithPath: path))
        let cell = ClipSurface(frame: NSRect(x: 0, y: 0, width: 160, height: 96), gravity: .resizeAspectFill)
        cell.deferred = true
        cell.onReplayDuration = { _ in preconditionFailure("A sparse poster has no playback duration") }
        cell.posterAccount = "poster-test"
        cell.photoKey = "video"
        cell.uri = "data:video/mp4;base64," + clip.base64EncodedString()
        for _ in 0..<100 where cell.previewFrame == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        precondition(cell.previewFrame != nil && (cell.layer as? AVPlayerLayer)?.player == nil,
                     "A deferred row must show the preview without mounting a player")
        let window = NSWindow(contentRect: cell.bounds, styleMask: .borderless, backing: .buffered, defer: false)
        cell.gallery = "test"
        window.contentView!.addSubview(cell)
        let panel = PhotoLightbox(display: NSScreen.main!, item: nil, gallery: "test", key: "video")
        window.addChildWindow(panel, ordered: .above)
        defer { window.removeChildWindow(panel); panel.close() }
        let still = panel.contentView!.subviews.compactMap { $0 as? NSImageView }.first!
        panel.refreshPreview("video")
        try await Task.sleep(for: .milliseconds(210))
        precondition(still.image != nil)
        print("PASS deferred poster without player, handoff", still.image!.size)
    }

    @MainActor static func downloadAndSeek() async throws {
        let downloads = PepperVideoBytes.downloads
        let files = FileManager.default
        let folder = try MacDraftMedia.privateFolder()
        defer { try? files.removeItem(at: folder) }
        let chunk = LargeFileStore.chunk
        for invalid in [Double(4 * chunk), 4_294_967_297, .nan, 5_242_880.5] {
            precondition((try? downloads.begin(invalid)) == nil)
        }
        do {
            let canceled = try downloads.begin(4_294_967_296)
            downloads.discard(canceled)
            precondition(downloads.take(canceled) == nil)
        } catch CocoaError.fileWriteOutOfSpace { /* small CI volume */ }
        let invalid = try downloads.begin(Double(5 * chunk))
        precondition((try? downloads.write(invalid, offset: 0, data: Data(count: chunk).base64EncodedString())) == nil)

        // Optionally exercise a full synthetic movie. The default fixture uses
        // a sparse MP4 free box to cross the legacy limit without a large repo asset.
        let input: URL
        if let path = ProcessInfo.processInfo.environment["PEPPER_TEST_MOVIE"] {
            input = URL(fileURLWithPath: path)
        } else {
            input = folder.appendingPathComponent("padded.mp4")
            try files.copyItem(at: URL(fileURLWithPath: "../../node/tests/fixtures/clip.mp4"), to: input)
            let writer = try FileHandle(forWritingTo: input)
            let end = try writer.seekToEnd()
            try writer.write(contentsOf: Data([4, 0, 0, 0]) + Data("free".utf8))
            try writer.truncate(atOffset: end + 64 * 1024 * 1024)
            try writer.close()
        }
        let size = try input.resourceValues(forKeys: [.fileSizeKey]).fileSize!
        let reader = try FileHandle(forReadingFrom: input)
        defer { try? reader.close() }
        let key = String(repeating: "a", count: 64)
        let other = String(repeating: "b", count: 64)
        let token = try downloads.begin(Double(size))
        for offset in stride(from: 0, to: size, by: chunk) {
            try autoreleasepool {
                let encoded = try reader.read(upToCount: chunk)!.base64EncodedString()
                if offset == 0 {
                    let early = try downloads.begin(Double(size))
                    try downloads.write(early, offset: 0, data: encoded)
                    downloads.keep(early, key: key)
                    precondition(downloads.cached(key, size: Double(size), touch: false) == nil)
                    precondition(downloads.take(early) == nil)
                    let gap = try downloads.begin(Double(size))
                    precondition((try? downloads.write(gap, offset: Double(chunk), data: encoded)) == nil)
                }
                try downloads.write(token, offset: Double(offset), data: encoded)
            }
        }
        downloads.keep(token, key: key)
        // Recover a missing duration from a completed local file without
        // opening the viewer or instantiating a player in the transcript.
        let cell = ClipSurface(frame: .zero, gravity: .resizeAspectFill)
        cell.deferred = true
        cell.photoKey = "local"
        cell.posterAccount = "cache-test"
        var seconds: Double?
        cell.onReplayDuration = { event in
            precondition(event["key"] as? String == "local")
            seconds = event["seconds"] as? Double
        }
        cell.uri = downloads.cached(key, size: Double(size), touch: false)!
        for _ in 0..<100 where seconds == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        let expected = try await AVURLAsset(url: input).load(.duration)
        precondition(seconds == expected.seconds && cell.previewFrame != nil && cell.playbackTime == nil)
        print("PASS cached video duration without player", expected.seconds)
        let cache = PepperVideoBytes.cache
        let reloaded = ClipDownloads(folder: cache, budget: 1)
        precondition(reloaded.cached(other, size: Double(size), touch: false) == nil)
        precondition(reloaded.cached(key, size: Double(size + 1), touch: false) == nil)
        precondition(reloaded.cached("../" + key, size: Double(size), touch: false) == nil)
        let hit = reloaded.cached(key, size: Double(size), touch: true)!
        reloaded.keep(hit, key: other)
        precondition(reloaded.cached(key, size: Double(size), touch: false) == nil)
        let playing = reloaded.take(hit)!
        let cachedURL = cache.appendingPathComponent(other)
        try files.setAttributes([.modificationDate: Date(timeIntervalSince1970: 0)], ofItemAtPath: cachedURL.path)
        precondition(reloaded.cached(other, size: Double(size), touch: false) == nil)
        reloaded.evict(other)
        precondition(!files.fileExists(atPath: cachedURL.path))
        precondition(files.contentsEqual(atPath: input.path, andPath: playing.url.path))
        print("PASS replay across cache instances, expiry, eviction and active lease")
        let privateURL: URL
        do {
            let source = ClipSource.decode(token)!
            privateURL = source.fileURL!
            precondition(source.bytes == nil && ClipSource.decode(token) == nil)
            let output = folder.appendingPathComponent("saved.mp4")
            try source.save(to: output)
            let saved = try output.resourceValues(forKeys: [.fileSizeKey, .quarantinePropertiesKey])
            precondition(saved.fileSize == size && saved.quarantineProperties != nil)
            let board = NSPasteboard.withUniqueName()
            defer { board.clearContents(); board.releaseGlobally() }
            precondition(MediaClipboard.clip(source, loop: false).write(to: board))
            let copy = URL(string: board.string(forType: .fileURL)!)!
            let copied = try copy.resourceValues(forKeys: [.fileSizeKey])
            precondition(copy != privateURL && copied.fileSize == size)
            let surface = ClipSurface(frame: .zero, gravity: .resizeAspect)
            surface.showClip(source, loop: false)
            surface.playing = false
            for _ in 0..<200 where surface.playbackTime == nil {
                try await Task.sleep(for: .milliseconds(20))
            }
            let target = surface.playbackTime!.duration * 0.75
            surface.seek(to: target)
            for _ in 0..<200 where abs(surface.playbackTime!.position - target) > 0.08 {
                try await Task.sleep(for: .milliseconds(20))
            }
            precondition(!surface.playing && abs(surface.playbackTime!.position - target) <= 0.08)
            print("PASS file-backed playback, seek, save and copy (\(size) bytes)")
        }
        for _ in 0..<100 where files.fileExists(atPath: privateURL.path) {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(!files.fileExists(atPath: privateURL.path))
    }

    @MainActor static func main() async throws {
        _ = NSApplication.shared
        defer {
            PepperVideoBytes.downloads.evict(nil)
            MacDraftMedia.close()
        }
        try await deferredPoster()
        try await downloadAndSeek()
        try await photoHandoff()
        let movie = try Data(contentsOf: URL(fileURLWithPath: "../../node/tests/fixtures/hdr.mp4"))
        let pair = ClipSource(movie)!
        let size = 1764 // signed hdrSize in the shared cross-platform fixture
        precondition(pair.bytes == movie.dropLast(size + 24))
        precondition(pair.hdrSource(expectedSize: size + 1) == nil)
        precondition(ClipSource(pair.bytes)?.hdrSource(expectedSize: size) == nil)
        precondition(ClipSource(movie.dropLast())?.bytes == pair.bytes)
        precondition(ClipSource(movie + movie.dropFirst(pair.bytes!.count))?.hdrSource(expectedSize: size) == nil)
        try await decode(pair, codec: kCMVideoCodecType_H264)
        let hdr = pair.hdrSource(expectedSize: size)!
        if VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC) {
            try await decode(hdr, codec: kCMVideoCodecType_HEVC)
        }

        // Queue real copies for News instead of issuing a seek on the final
        // frame. A detached (offscreen) view must never start playing.
        let news = ClipSurface(frame: .zero, gravity: .resizeAspectFill)
        news.loop = true
        news.playing = true
        await news.installNews(pair)
        let queue = (news.layer as! AVPlayerLayer).player as! AVQueuePlayer
        for _ in 0..<100 where queue.items().count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        precondition(queue.isMuted && queue.rate == 0 && queue.items().count >= 2)
        news.uri = "pepper-news:https://example.org/clip.mp4"
        precondition((news.layer as! AVPlayerLayer).player == nil)
        var rejected = false
        news.onDecodeError = { _ in rejected = true }
        for _ in 0..<100 where !rejected { try await Task.sleep(for: .milliseconds(10)) }
        precondition(rejected)

        // Reduce Motion plays just once, even for a previously looping clip.
        await pair.prepareGalleryPoster()
        precondition(pair.galleryPoster != nil)
        let preview = ClipSurface(frame: .zero, gravity: .resizeAspect)
        var ended = 0
        preview.muted = true
        preview.onPlaybackEnd = { _ in ended += 1 }
        preview.showClip(pair, loop: true)
        let player = (preview.layer as! AVPlayerLayer).player!
        precondition(preview.layer?.sublayers?.contains { $0.contents != nil && !$0.isHidden } == true)
        precondition(player.isMuted)
        NotificationCenter.default.post(name: AVPlayerItem.didPlayToEndTimeNotification, object: player.currentItem!)
        precondition(ended == 0 && preview.playing)
        preview.loop = false
        precondition(player.isMuted)
        NotificationCenter.default.post(name: AVPlayerItem.didPlayToEndTimeNotification, object: player.currentItem!)
        precondition(ended == 1 && !preview.playing)

        // Supply the size as the viewer does after its display check. A
        // playback failure must switch once, even if a late failure follows.
        let view = ClipSurface(frame: .zero, gravity: .resizeAspect)
        precondition(!view.canPlayHDR)
        var errors = 0
        view.onDecodeError = { _ in errors += 1 }
        view.showClip(pair, loop: false, hdrSize: size)
        let layer = view.layer as! AVPlayerLayer
        let first = layer.player!.currentItem!
        view.playing = false
        for _ in 0..<2 {
            NotificationCenter.default.post(name: AVPlayerItem.failedToPlayToEndTimeNotification, object: first)
        }
        for _ in 0..<100 where layer.player?.currentItem === first {
            try await Task.sleep(for: .milliseconds(10))
        }
        let second = layer.player!.currentItem!
        precondition(first !== second && errors == 0 && !view.playing)
        let tracks = try await second.asset.loadTracks(withMediaType: .video)
        let formats = try await tracks[0].load(.formatDescriptions)
        precondition(CMFormatDescriptionGetMediaSubType(formats[0]) == kCMVideoCodecType_H264)
        NotificationCenter.default.post(name: AVPlayerItem.failedToPlayToEndTimeNotification, object: second)
        for _ in 0..<100 where errors == 0 { try await Task.sleep(for: .milliseconds(10)) }
        precondition(errors == 1)

        // Also fail during actual AVFoundation preparation before any frames
        // are playable. Damage the companion movie only.
        var corrupt = movie
        let moov = corrupt.range(of: Data("moov".utf8), options: .backwards)!
        precondition(moov.lowerBound > pair.bytes!.count)
        corrupt.replaceSubrange(moov, with: Data("bad!".utf8))
        let broken = ClipSurface(frame: .zero, gravity: .resizeAspect)
        broken.onDecodeError = { _ in fatalError("Expected SDR fallback") }
        broken.showClip(ClipSource(corrupt)!, loop: false, hdrSize: size)
        let brokenLayer = broken.layer as! AVPlayerLayer
        let failed = brokenLayer.player!.currentItem!
        for _ in 0..<200 where brokenLayer.player?.currentItem?.status != .readyToPlay {
            try await Task.sleep(for: .milliseconds(20))
        }
        precondition(failed.status == .failed && brokenLayer.player?.currentItem?.status == .readyToPlay)
    }
}
