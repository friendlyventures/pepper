import AppKit
import SwiftUI
import UniformTypeIdentifiers

final class ShareViewController: NSViewController {
    override func loadView() {
        let size = NSSize(width: 370, height: 334)
        view = NSView(frame: NSRect(origin: .zero, size: size))
        preferredContentSize = size
    }

    override func viewWillAppear() {
        super.viewWillAppear()
        guard children.isEmpty, let context = extensionContext else { return }
        let host = NSHostingController(rootView: SaveSheet(context: context))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.width, .height]
        view.addSubview(host.view)
    }
}

private struct SaveSheet: View {
    let context: NSExtensionContext
    @State private var session: ShareInbox.Session?
    @State private var draft: ShareDraft?
    @State private var text = ""
    @State private var error: String?
    @State private var saving = false
    @State private var saveAsFile = false

    private var message: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tooLong: Bool { message.utf8.count > 4000 }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: "bookmark.fill").foregroundStyle(.white)
                    .frame(width: 32, height: 32).background(.indigo.gradient, in: Circle())
                Text("Saved Messages").font(.headline)
            }
            if let error {
                Spacer()
                Text(error).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            } else if let draft {
                if !draft.files.isEmpty {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(draft.files, id: \.self) { file in
                                Label(file.lastPathComponent, systemImage: "paperclip")
                                    .lineLimit(1).truncationMode(.middle)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(height: min(54, CGFloat(draft.files.count) * 20))
                }
                TextField("Add a note", text: $text, axis: .vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(1...4)
                if tooLong {
                    Text("Shorten your message.").foregroundStyle(.red)
                }
                if draft.document {
                    Text("The original file can include location data.").foregroundStyle(.secondary)
                } else if draft.canChooseFile {
                    VStack(alignment: .leading, spacing: 4) {
                        Toggle("Save as file", isOn: $saveAsFile)
                        if saveAsFile {
                            Text("The original can include location data.").foregroundStyle(.secondary)
                        } else if draft.requiresFile {
                            Text("Items over 128 MiB must be saved as files.").foregroundStyle(.secondary)
                        }
                    }
                }
            } else {
                ProgressView("Preparing…").controlSize(.small)
            }
            Spacer(minLength: 0)
            if error == nil && !tooLong {
                Text("If Pepper is closed, this will sync when you open it.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                Button("Cancel") {
                    context.cancelRequest(withError: CocoaError(.userCancelled))
                }.keyboardShortcut(.cancelAction)
                Button("Save", action: save).keyboardShortcut(.defaultAction)
                    .disabled(error != nil || draft == nil || tooLong || (message.isEmpty && draft?.files.isEmpty != false)
                              || (draft?.requiresFile == true && !saveAsFile))
            }
        }.padding(20).disabled(saving).task {
            guard let current = try? ShareInbox.open().session() else {
                error = "Open Pepper with Saved Messages available, then try again."
                return
            }
            session = current
            do {
                guard let items = context.inputItems as? [NSExtensionItem] else { throw CocoaError(.fileReadCorruptFile) }
                let draft = try await ShareDraft(items: items, largeFiles: current.largeFiles == true)
                text = draft.text
                self.draft = draft
            } catch {
                let limit = current.largeFiles == true ? "4 GiB" : "4 MiB"
                self.error = "Share text, a link, up to six photos or videos totaling 128 MiB, or one file up to \(limit)."
            }
        }
    }

    private func save() {
        guard let session, let draft, !saving, !draft.requiresFile || saveAsFile else { return }
        let asFile = draft.document || (draft.canChooseFile && saveAsFile)
        let note = message.isEmpty ? nil : message
        saving = true
        Task {
            do {
                try await Task.detached(priority: .userInitiated) {
                    try ShareInbox.open().enqueue(session, text: note, files: draft.files, asFile: asFile)
                }.value
                context.completeRequest(returningItems: nil)
            } catch {
                self.error = "Couldn’t save this item. Open Pepper and share again."
                saving = false
            }
        }
    }
}

// Provider URLs can disappear when their callback returns. Hold private
// copies in the extension sandbox until the user confirms the whole batch.
final class ShareDraft {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private(set) var files: [URL] = []
    private(set) var text = ""
    private static let mediaLimit = 128 * 1024 * 1024
    private var totalSize = 0
    private let stagingLimit: Int
    private let documentLimit: Int
    private(set) var document = false
    var canChooseFile: Bool { files.count == 1 && !document && totalSize <= documentLimit }
    var requiresFile: Bool { !document && totalSize > Self.mediaLimit }

    deinit { try? FileManager.default.removeItem(at: folder) }

    private enum Representation: Equatable {
        case fileURL, link, text, media(UTType), document(String)
    }

    private static func representation(_ provider: NSItemProvider) throws -> Representation {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        if types.contains(.fileURL) { return .fileURL }
        let named = provider.suggestedName?.isEmpty == false
            || !provider.registeredTypeIdentifiers(fileOptions: .openInPlace).isEmpty
        let plain = types.contains { $0.conforms(to: .plainText) }
        // A link can have a preview image and a photo can have a source URL.
        // Prefer the original representation over an alternate preview.
        for type in types {
            if type.conforms(to: .url) { return .link }
            if type.conforms(to: .movie) || type.conforms(to: .image) {
                let primary = types.prefix { !$0.conforms(to: .url) }
                return .media(primary.first { $0.conforms(to: .movie) || $0 == .gif }
                              ?? primary.first { $0 == .png } ?? type)
            }
            if type.conforms(to: .text) && !named && plain { continue }
            if type.conforms(to: .data), type != .data {
                return .document(type.identifier)
            }
        }
        if plain && !named { return .text }
        if types.contains(.data) { return .document(UTType.data.identifier) }
        // A file exported by another app may use a format not installed
        // on this Mac. Request its file representation, never an object.
        if named, provider.registeredTypeIdentifiers.count == 1,
           let identifier = provider.registeredTypeIdentifiers.first, UTType(identifier) == nil,
           identifier.range(of: #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$"#, options: .regularExpression) != nil {
            return .document(identifier)
        }
        throw CocoaError(.fileReadUnsupportedScheme)
    }

    private static func loadURL(_ provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, error in
                if let error { continuation.resume(throwing: error) }
                else if let url { continuation.resume(returning: url) }
                else { continuation.resume(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
            }
        }
    }

    init(items: [NSExtensionItem], largeFiles: Bool = false) async throws {
        documentLimit = largeFiles ? 4 * 1024 * 1024 * 1024 : 4 * 1024 * 1024
        let groups = try items.map { item in
            try (item.attachments ?? []).map { ($0, try Self.representation($0)) }
        }
        let sources = groups.flatMap { $0 }
        let attachments = sources.filter { $0.1 != .text && $0.1 != .link }
        guard attachments.count <= 6 else { throw CocoaError(.fileReadTooLarge) }
        // A single large clip can still be offered as a file. Publishing
        // it requires a separate opt-in before the user confirms Save.
        stagingLimit = attachments.count == 1 ? max(Self.mediaLimit, documentLimit) : Self.mediaLimit
        if attachments.count > 1 {
            for (_, kind) in attachments {
                if case .document = kind { throw CocoaError(.fileReadUnsupportedScheme) }
            }
        }
        // Safari can supply a filename with localized dimensions followed
        // by a separate item containing the original, possibly private URL.
        let browserImage = groups.count == 2 && groups[0].count == 1 && groups[1].count == 1
            && groups[0][0].0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            && groups[1][0].1 == .link && attachments.count == 1
        var parts: [String] = []
        for (index, item) in items.enumerated() {
            // A source can supply the same caption as attributed text and as
            // a separate text or URL provider. Keep distinct items independent.
            var seen = Set<String>()
            func appendText(_ value: String) {
                let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty, seen.insert(trimmed).inserted { parts.append(value) }
            }
            if let caption = item.attributedContentText?.string,
               !(browserImage && index == 0 && caption.range(
                   of: #"\s\d[\d\p{Zs}.,]*×[\d\p{Zs}.,]*\d"#, options: .regularExpression) != nil) {
                appendText(caption)
            }
            for (provider, kind) in groups[index] {
                try Task.checkCancellation()
                switch kind {
                case .media(let type):
                    try await importFile(provider, identifier: type.identifier, media: true)
                case .document(let identifier):
                    try await importFile(provider, identifier: identifier, media: false)
                case .link:
                    if !attachments.isEmpty { continue }
                    let link = try await Self.loadURL(provider)
                    guard !link.isFileURL, link.scheme != nil else { throw CocoaError(.fileReadUnsupportedScheme) }
                    appendText(link.absoluteString)
                case .fileURL:
                    let file = try await Self.loadURL(provider)
                    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
                    let scoped = file.startAccessingSecurityScopedResource()
                    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                    try add(source: file, name: file.lastPathComponent)
                case .text:
                    let text: String = try await withCheckedThrowingContinuation { continuation in
                        _ = provider.loadObject(ofClass: String.self) { value, error in
                            if let value { continuation.resume(returning: value) }
                            else { continuation.resume(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
                        }
                    }
                    appendText(text)
                }
            }
        }
        if !files.isEmpty {
            // Some hosts repeat the URL as a caption. Keep distinct notes.
            func webURL(_ value: String) -> URL? {
                guard let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
                      let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
                return url
            }
            parts.removeAll { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("file:") }
            for (provider, _) in sources where provider.registeredTypeIdentifiers.contains(UTType.url.identifier) {
                guard parts.contains(where: { webURL($0) != nil }) else { break }
                let origin = try? await Self.loadURL(provider)
                parts.removeAll { value in
                    guard let url = webURL(value) else { return false }
                    return origin == nil || url == origin
                }
            }
        }
        text = parts.joined(separator: "\n")
        guard !files.isEmpty || !text.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
    }

    private func importFile(_ provider: NSItemProvider, identifier: String, media: Bool) async throws {
        let suggested = provider.suggestedName.flatMap { $0.isEmpty ? nil : $0 }
        let index = files.count, folder = self.folder, remaining = stagingLimit - totalSize, limit = documentLimit
        guard !document else { throw CocoaError(.fileReadUnsupportedScheme) }
        let copy: Copy = try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: identifier) { file, error in
                do {
                    if let error { throw error }
                    guard let file else { throw CocoaError(.fileReadUnknown) }
                    var name = suggested ?? file.lastPathComponent
                    guard ShareInbox.validName(name) else { throw CocoaError(.fileReadInvalidFileName) }
                    if (media || suggested == nil), (name as NSString).pathExtension.isEmpty,
                       let ext = UTType(identifier)?.preferredFilenameExtension {
                        name += "." + ext
                    }
                    continuation.resume(returning: try Self.copy(file, name: name, folder: folder,
                                                                 index: index, remaining: remaining, limit: limit, media: media))
                } catch { continuation.resume(throwing: error) }
            }
        }
        append(copy)
    }

    private func add(source: URL, name: String) throws {
        guard !document else { throw CocoaError(.fileReadUnsupportedScheme) }
        append(try Self.copy(source, name: name, folder: folder, index: files.count,
                             remaining: stagingLimit - totalSize, limit: documentLimit))
    }

    private typealias Copy = (url: URL, size: Int, document: Bool)

    private func append(_ copy: Copy) {
        totalSize += copy.size
        document = copy.document
        files.append(copy.url)
    }

    private static func copy(_ url: URL, name: String, folder: URL, index: Int, remaining: Int,
                             limit: Int, media: Bool = false) throws -> Copy {
        var remaining = remaining
        guard url.isFileURL, url.host?.isEmpty != false || url.host == "localhost",
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
              url.path.hasPrefix("/"), !url.pathComponents.contains(".."), !url.hasDirectoryPath,
              ShareInbox.validName(name), index < 6
        else { throw CocoaError(.fileReadUnsupportedScheme) }
        let type = UTType(filenameExtension: (name as NSString).pathExtension)
        let document = !media && type?.conforms(to: .movie) != true && type?.conforms(to: .image) != true
        if document {
            guard index == 0 else { throw CocoaError(.fileReadUnsupportedScheme) }
            remaining = limit
        }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw CocoaError(.fileReadUnknown) }
        let input = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? input.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_size > 0, info.st_size <= remaining else { throw CocoaError(.fileReadTooLarge) }
        let dir = folder.appendingPathComponent(String(index))
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let target = dir.appendingPathComponent(name)
        try Data().write(to: target, options: .withoutOverwriting)
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        var left = Int(info.st_size)
        while left > 0 {
            try Task.checkCancellation()
            let count = min(left, 1024 * 1024)
            try autoreleasepool {
                guard let chunk = try input.read(upToCount: count), chunk.count == count else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                try output.write(contentsOf: chunk)
            }
            left -= count
        }
        var end = stat()
        guard fstat(fd, &end) == 0, end.st_size == info.st_size,
              end.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec,
              end.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec,
              try output.offset() == info.st_size else { throw CocoaError(.fileReadCorruptFile) }
        try output.close()
        return (target, Int(info.st_size), document)
    }
}
