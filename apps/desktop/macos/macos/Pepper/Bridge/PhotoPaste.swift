import AppKit
import ImageIO
import UniformTypeIdentifiers

// The picker, paste and drop share a single bounded conversion path. Neither
// filenames nor file URLs cross into React.
enum PhotoPaste {
    typealias Emit = ([String: Any]) -> Void
    private static let queue = DispatchQueue(label: "Pepper.photoPaste", qos: .userInitiated)
    private static let movies = [UTType.mpeg4Movie, .quickTimeMovie, .movie].map {
        NSPasteboard.PasteboardType($0.identifier)
    }
    // A GIF or movie often comes with a static TIFF/PNG fallback.
    private static let types: [NSPasteboard.PasteboardType] = [.init(UTType.gif.identifier)] + movies + [
        .png, .init(UTType.jpeg.identifier), .init(UTType.heic.identifier), .tiff, .init(UTType.webP.identifier)
    ]
    private static let promises = NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) }
    static let dragTypes = [.fileURL] + types + promises
    private static let failed = "Couldn’t open this media. Try another photo or clip, or attach it as a file."
    private static let limit = "Attach up to six items at a time."

    static func stillOnly(_ composer: String) -> Bool { composer.hasPrefix("photo-composer:still:") }

    private static func encodeStill(_ source: CGImageSource?) -> [String: Any]? {
        guard let source, CGImageSourceGetCount(source) == 1,
              let identifier = CGImageSourceGetType(source) as String?,
              let type = UTType(identifier), type.conforms(to: .image), type != .gif else { return nil }
        return PhotoJPEG.encode(source)
    }

    private static func acceptsType(_ type: UTType?) -> Bool {
        guard let type else { return false }
        return type.conforms(to: .image) || type.conforms(to: .movie)
    }

    private enum Source {
        case file(URL, original: Bool), bytes(Data, movie: Bool), clip(Data, loop: Bool)

        func encode(still: Bool = false) async -> [String: Any]? {
            switch self {
            case .clip(let data, let loop):
                if still { return nil }
                // A private flavor is only a playback hint. Still validate
                // the actual MP4 just as we do for files dropped from Finder.
                if loop {
                    let url = MotionAttachment.temporary("mp4")
                    defer { try? FileManager.default.removeItem(at: url) }
                    guard (try? data.write(to: url, options: .withoutOverwriting)) != nil else { return nil }
                    return try? await DraftVideo.loop(url)
                }
                return try? await MacDraftMedia.shared.stage(data, movie: true)
            case .bytes(let data, let movie):
                if still { return movie ? nil : encodeStill(CGImageSourceCreateWithData(data as CFData, nil)) }
                return try? await MacDraftMedia.shared.stage(data, movie: movie)
            case .file(let url, let original):
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard url.isFileURL, url.host?.isEmpty != false || url.host == "localhost",
                      let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentTypeKey]),
                      values.isRegularFile == true, values.isSymbolicLink != true,
                      acceptsType(values.contentType) else { return nil }
                if still {
                    guard values.contentType?.conforms(to: .image) == true else { return nil }
                    return encodeStill(CGImageSourceCreateWithURL(url as CFURL, nil))
                }
                return try? await MacDraftMedia.shared.stage(url,
                  movie: values.contentType?.conforms(to: .movie) == true, original: original)
            }
        }
    }

    static func sharedMedia(_ url: URL) async -> [String: Any]? {
        // Extension shares are enqueued without a composer. They must contain
        // the final media bytes, never a thumbnail or transient draft token.
        guard url.isFileURL, let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentTypeKey]),
              values.isRegularFile == true, values.isSymbolicLink != true, acceptsType(values.contentType) else { return nil }
        if values.contentType?.conforms(to: .movie) == true { return try? await MotionAttachment.movie(url) }
        return try? await MotionAttachment.image(url)
    }

    private static func file(_ item: NSPasteboardItem, anyType: Bool = false) -> URL? {
        guard let value = item.string(forType: .fileURL), let url = URL(string: value),
              AttachmentData.isLocalFile(url),
              anyType || acceptsType(UTType(filenameExtension: url.pathExtension)) else { return nil }
        return url
    }

    // Don't load the image payload, resolve a promise or read a file on hover.
    static func accepts(_ board: NSPasteboard) -> Bool {
        guard let items = board.pasteboardItems, !items.isEmpty else { return false }
        return items.allSatisfy { item in
            if item.types.contains(.fileURL) { return file(item, anyType: items.count == 1) != nil }
            return item.availableType(from: types + promises) != nil
        }
    }

    @MainActor static func pick(_ urls: [URL], composer: String, emit: @escaping Emit) {
        guard !urls.isEmpty else { return }
        let batch = Batch(composer, emit)
        guard urls.count <= 6 else { return batch.fail(limit) }
        batch.convert(urls.map { Source.file($0, original: true) })
    }

    // Accept Finder's explicit local file items. Never interpret text,
    // links or HTML as paths, and never resolve file promises on paste.
    @MainActor static func handle(_ board: NSPasteboard, composer: String, drop: Bool = false,
                                  emit: @escaping Emit) -> Bool {
        let entries = board.pasteboardItems ?? []
        // Reject the whole Finder selection before filtering out non-media items.
        if !drop, entries.count > 1, entries.contains(where: { $0.types.contains(.fileURL) && file($0) == nil }) {
            Batch(composer, emit).fail("Attach files one at a time, separately from photos and videos.")
            return true
        }
        // A copied image may include a URL to its source document. Keep the image in that case.
        let allowDocument = entries.count == 1 && (drop || entries[0].availableType(from: types) == nil)
        let items = entries.filter { drop || file($0, anyType: allowDocument) != nil || $0.availableType(from: types) != nil }
        guard !items.isEmpty else { return false }
        let batch = Batch(composer, emit)
        if stillOnly(composer), items.count != 1 { batch.fail("Choose one still photo."); return !drop }
        guard items.count <= 6 else { batch.fail(limit); return !drop }
        if drop, items.allSatisfy({ !$0.types.contains(.fileURL) && $0.availableType(from: promises) != nil }),
           let receivers = board.readObjects(forClasses: [NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver],
           receivers.count == items.count,
           receivers.allSatisfy({ $0.fileTypes.count == 1 && acceptsType(UTType($0.fileTypes[0])) }) {
            return batch.receive(receivers)
        }
        // Snapshot the pasteboard before another paste can replace it.
        var remaining = MotionAttachment.inputLimit
        var sources: [Source] = []
        for item in items {
            if let url = file(item, anyType: allowDocument) {
                sources.append(.file(url, original: drop))
            } else {
                guard let type = item.availableType(from: types),
                      let data = item.data(forType: type), data.count <= remaining else {
                    batch.fail("Couldn’t read these attachments. Try a smaller selection.")
                    return !drop
                }
                remaining -= data.count
                if type.rawValue == UTType.mpeg4Movie.identifier,
                   let kind = item.string(forType: MediaClipboard.clipKind), kind == "gif" || kind == "video" {
                    sources.append(.clip(data, loop: kind == "gif"))
                } else {
                    sources.append(.bytes(data, movie: movies.contains(type)))
                }
            }
        }
        batch.convert(sources, allowDocument: allowDocument)
        return true
    }

    @MainActor private final class Batch {
        private let composer: String
        private var emit: Emit?
        private var folder: URL?
        private var results: [Int: [String: Any]] = [:]

        init(_ composer: String, _ emit: @escaping Emit) {
            self.composer = composer
            self.emit = emit
            emit(["composer": composer, "preparing": true])
        }

        func fail(_ message: String) { finish(["error": message]) }

        private func discard(_ image: [String: Any]) {
            guard let info = image["draftMedia"] as? [String: Any], let id = info["id"] as? String else { return }
            Task { await MacDraftMedia.shared.release(id) }
        }

        private func finish(_ event: [String: Any]) {
            guard let emit else { return }
            if event["error"] != nil { results.values.forEach(discard) }
            if let folder { try? FileManager.default.removeItem(at: folder) }
            self.emit = nil
            emit(event.merging(["composer": composer]) { _, id in id })
            results.removeAll()
        }

        func convert(_ sources: [Source], allowDocument: Bool = false) {
            Task {
                if stillOnly(composer) {
                    guard sources.count == 1, let image = await sources[0].encode(still: true)
                    else { return fail("Choose one still photo.") }
                    return finish(["images": [image]])
                }
                for (index, source) in sources.enumerated() {
                    // Share only the extension and an expiring handle. Both desktops
                    // check the same document policy before staging any bytes.
                    if allowDocument, sources.count == 1, case .file(let url, _) = source,
                       !acceptsType(UTType(filenameExtension: url.pathExtension)),
                       !acceptsType(try? url.resourceValues(forKeys: [.contentTypeKey]).contentType) {
                        return finish(["fileTicket": PepperAttachments.offer(url), "fileExtension": url.pathExtension])
                    }
                    guard let image = await source.encode() else { return fail(failed) }
                    results[index] = image
                }
                finish(["images": sources.indices.compactMap { results[$0] }])
            }
        }

        // Photos may promise to export an image instead of vending bytes.
        // Keep these files private, read them inside the coordination callback
        // and restore selection order even when exporters finish out of order.
        func receive(_ receivers: [NSFilePromiseReceiver]) -> Bool {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false,
                                                        attributes: [.posixPermissions: 0o700])
            } catch { fail(failed); return false }
            folder = dir
            let workers = OperationQueue()
            workers.maxConcurrentOperationCount = 1
            workers.underlyingQueue = queue
            let count = receivers.count
            for (index, receiver) in receivers.enumerated() {
                receiver.receivePromisedFiles(atDestination: dir, options: [:], operationQueue: workers) { url, error in
                    let inside = url.deletingLastPathComponent().standardizedFileURL.path == dir.standardizedFileURL.path
                    Task { @MainActor in
                        guard self.emit != nil else { return }
                        guard error == nil, inside, let image = await Source.file(url, original: false).encode(still: stillOnly(self.composer))
                        else { return self.fail(stillOnly(self.composer) ? "Choose one still photo." : failed) }
                        guard self.emit != nil, self.results[index] == nil else { return self.discard(image) }
                        self.results[index] = image
                        if self.results.count == count {
                            self.finish(["images": (0..<count).compactMap { self.results[$0] }])
                        }
                    }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
                if self.emit != nil { self.fail(failed) }
            }
            return true
        }
    }
}
