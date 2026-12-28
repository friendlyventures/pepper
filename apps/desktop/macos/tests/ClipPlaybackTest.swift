// From apps/desktop/macos:
// xcrun swiftc macos/Pepper/Bridge/{ClipSurface,PhotoLightbox}.swift \
//   tests/ClipPlaybackTest.swift -o /tmp/pepper-clip-test && /tmp/pepper-clip-test
import AppKit
import AVFoundation

// The harness uses the real player and loader without a React Native host.
enum PepperVideoBytes { static func take(_ id: String) -> Data? { nil } }
enum MacWindow { static func photoGallery(_ event: [String: Any]) {} }
@MainActor final class AppDelegate: NSObject, NSWindowDelegate { let chats = NSWindow() }
protocol MacPhotoDeck {}
actor MacDraftMedia {
    static let shared = MacDraftMedia()
    func videoAsset(_ id: String) -> AVURLAsset? { nil }
}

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

    @MainActor static func main() async throws {
        _ = NSApplication.shared
        try await photoHandoff()
        let movie = try Data(contentsOf: URL(fileURLWithPath: "../../node/tests/fixtures/hdr.mp4"))
        let pair = ClipSource(movie)!
        let size = 1764 // signed hdrSize in the shared cross-platform fixture
        precondition(pair.bytes == movie.dropLast(size + 24))
        precondition(pair.hdrSource(expectedSize: size + 1) == nil)
        precondition(ClipSource(pair.bytes)?.hdrSource(expectedSize: size) == nil)
        precondition(ClipSource(movie.dropLast())?.bytes == pair.bytes)
        precondition(ClipSource(movie + movie.dropFirst(pair.bytes.count))?.hdrSource(expectedSize: size) == nil)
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
        precondition(moov.lowerBound > pair.bytes.count)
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
