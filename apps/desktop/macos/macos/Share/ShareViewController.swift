import AppKit
import SwiftUI
import UniformTypeIdentifiers

final class ShareViewController: NSViewController {
    override func loadView() {
        let size = NSSize(width: 370, height: 278)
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
                    .disabled(error != nil || draft == nil || tooLong || (message.isEmpty && draft?.files.isEmpty != false))
            }
        }.padding(20).disabled(saving).task {
            guard let current = try? ShareInbox.open().session() else {
                error = "Open Pepper with Saved Messages available, then try again."
                return
            }
            session = current
            do {
                let draft = try await ShareDraft(items: context.inputItems.compactMap { $0 as? NSExtensionItem })
                text = draft.text
                self.draft = draft
            } catch {
                self.error = "Share text, a link, up to six photos or videos totaling 128 MiB, or one file up to 4 MiB."
            }
        }
    }

    private func save() {
        guard let session, let draft, !saving else { return }
        let note = message.isEmpty ? nil : message
        saving = true
        Task {
            do {
                try await Task.detached(priority: .userInitiated) {
                    try ShareInbox.open().enqueue(session, text: note, files: draft.files)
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
    private var remaining = 128 * 1024 * 1024
    private var document = false

    deinit { try? FileManager.default.removeItem(at: folder) }

    init(items: [NSExtensionItem]) async throws {
        var parts: [String] = []
        for item in items {
            let providers = item.attachments ?? []
            if providers.isEmpty, let value = item.attributedContentText?.string { parts.append(value) }
            for provider in providers {
                try Task.checkCancellation()
                let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
                if types.contains(.fileURL) || types.contains(.url) {
                    let file: URL = try await withCheckedThrowingContinuation { continuation in
                        _ = provider.loadObject(ofClass: URL.self) { url, error in
                            if let url { continuation.resume(returning: url) }
                            else { continuation.resume(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
                        }
                    }
                    if !file.isFileURL {
                        parts.append(file.absoluteString)
                        continue
                    }
                    guard types.contains(.fileURL) else { throw CocoaError(.fileReadUnsupportedScheme) }
                    let scoped = file.startAccessingSecurityScopedResource()
                    defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                    try add(source: file, name: file.lastPathComponent)
                } else if let media = types.first(where: { $0.conforms(to: .movie) || $0 == .gif })
                            ?? types.first(where: { $0 == .png })
                            ?? types.first(where: { $0.conforms(to: .image) }) {
                    try await importFile(provider, type: media)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    let text: String = try await withCheckedThrowingContinuation { continuation in
                        _ = provider.loadObject(ofClass: String.self) { value, error in
                            if let value { continuation.resume(returning: value) }
                            else { continuation.resume(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
                        }
                    }
                    parts.append(text)
                } else if let file = types.first(where: { $0.conforms(to: .data) }) {
                    try await importFile(provider, type: file)
                } else { throw CocoaError(.fileReadUnsupportedScheme) }
            }
        }
        text = parts.joined(separator: "\n")
        guard !files.isEmpty || !text.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
    }

    private func importFile(_ provider: NSItemProvider, type: UTType) async throws {
        let suggested = provider.suggestedName
        let index = files.count, folder = self.folder, remaining = self.remaining
        guard !document else { throw CocoaError(.fileReadUnsupportedScheme) }
        let copy: Copy = try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { file, error in
                do {
                    guard let file else { throw error ?? CocoaError(.fileReadUnknown) }
                    var name = suggested ?? file.lastPathComponent
                    if let ext = type.preferredFilenameExtension,
                       UTType(filenameExtension: (name as NSString).pathExtension)?.conforms(to: type) != true {
                        name += "." + ext
                    }
                    continuation.resume(returning: try Self.copy(file, name: name, folder: folder,
                                                                 index: index, remaining: remaining))
                } catch { continuation.resume(throwing: error) }
            }
        }
        append(copy)
    }

    private func add(source: URL, name: String) throws {
        guard !document else { throw CocoaError(.fileReadUnsupportedScheme) }
        append(try Self.copy(source, name: name, folder: folder, index: files.count, remaining: remaining))
    }

    private typealias Copy = (url: URL, remaining: Int, document: Bool)

    private func append(_ copy: Copy) {
        remaining = copy.remaining
        document = copy.document
        files.append(copy.url)
    }

    private static func copy(_ url: URL, name: String, folder: URL, index: Int, remaining: Int) throws -> Copy {
        var remaining = remaining
        guard url.isFileURL, url.host?.isEmpty != false || url.host == "localhost",
              !name.contains("/"), !["", ".", ".."].contains(name), index < 6
        else { throw CocoaError(.fileReadUnsupportedScheme) }
        let type = UTType(filenameExtension: (name as NSString).pathExtension)
        let document = type?.conforms(to: .movie) != true && type?.conforms(to: .image) != true
        if document {
            guard index == 0 else { throw CocoaError(.fileReadUnsupportedScheme) }
            remaining = 4 * 1024 * 1024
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
        while let chunk = try input.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            remaining -= chunk.count
            guard remaining >= 0 else { throw CocoaError(.fileReadTooLarge) }
            try output.write(contentsOf: chunk)
        }
        guard try output.offset() == info.st_size else { throw CocoaError(.fileReadCorruptFile) }
        return (target, remaining, document)
    }
}
