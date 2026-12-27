import Foundation
import Security

struct SavedShare {
    let id: String
    let account: String
    let text: String?
    let files: [URL]
    let invalid: Bool
}

// Only the host changes sessions. Signing out invalidates open share sheets
// even when the next sign-in uses the same account.
struct ShareInbox {
    static let signal = Notification.Name("com.friendlyventures.pepper.saved-share")
    private static let group = "W2M45J7495.com.friendlyventures.pepper.share"
    private let root: URL

    struct Session: Codable, Equatable {
        let account: String
        let id: UUID
    }

    private struct Manifest: Codable {
        let id: UUID
        let text: String?
        let names: [String]
    }

    static func open() throws -> Self {
        // An unsandboxed app can receive a URL even without this entitlement.
        guard let task = SecTaskCreateFromSelf(nil),
              let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil) as? [String],
              groups.contains(group),
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw CocoaError(.fileNoSuchFile) }
        return try ShareInbox(container: container)
    }

    init(container: URL) throws {
        var folder = container.appendingPathComponent("SavedShares", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var settings = URLResourceValues()
        settings.isExcludedFromBackup = true
        try folder.setResourceValues(settings)
        root = folder
    }

    private var sessionFile: URL { root.appendingPathComponent("session") }

    func session() throws -> Session? {
        do { return try PropertyListDecoder().decode(Session.self, from: Data(contentsOf: sessionFile)) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }

    private func directory(_ session: Session) -> URL {
        root.appendingPathComponent(session.id.uuidString, isDirectory: true)
    }

    func changeAccount(_ account: String?) throws {
        if let account, try session()?.account == account { return }
        let manager = FileManager.default
        // Delete the session marker first so no partially-cleared inbox is readable.
        if manager.fileExists(atPath: sessionFile.path) { try manager.removeItem(at: sessionFile) }
        for item in try manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            where UUID(uuidString: item.lastPathComponent) != nil {
            try manager.removeItem(at: item)
        }
        if let account {
            let current = Session(account: account, id: UUID())
            try manager.createDirectory(at: directory(current), withIntermediateDirectories: false)
            try PropertyListEncoder().encode(current).write(to: sessionFile, options: .atomic)
        }
    }

    func enqueue(_ expected: Session, text: String?, files: [URL]) throws {
        guard expected == (try session()), !(text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty,
              (text?.utf8.count ?? 0) <= 4000, files.count <= 6 else { throw CocoaError(.fileWriteUnknown) }
        let manifest = Manifest(id: UUID(), text: text, names: files.map(\.lastPathComponent))
        let manager = FileManager.default
        let parent = directory(expected)
        let staging = parent.appendingPathComponent("." + manifest.id.uuidString)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? manager.removeItem(at: staging) }
        for (index, file) in files.enumerated() {
            let subdir = staging.appendingPathComponent(String(index))
            try manager.createDirectory(at: subdir, withIntermediateDirectories: false)
            try manager.copyItem(at: file, to: subdir.appendingPathComponent(file.lastPathComponent))
        }
        try PropertyListEncoder().encode(manifest).write(to: staging.appendingPathComponent("payload"))
        // Publish the whole batch at once. Sign-out removes the parent directory,
        // so an in-flight Save cannot cross sessions.
        let name = "\(Int(Date().timeIntervalSince1970 * 1000))-\(manifest.id.uuidString).share"
        try manager.moveItem(at: staging, to: parent.appendingPathComponent(name))
        DistributedNotificationCenter.default().postNotificationName(Self.signal, object: nil, userInfo: nil, deliverImmediately: true)
    }

    private func items(_ current: Session) throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: directory(current), includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "share" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    func next() throws -> SavedShare? {
        guard let current = try session() else { return nil }
        for folder in try items(current) {
            let id = String(folder.deletingPathExtension().lastPathComponent.suffix(36))
            guard UUID(uuidString: id) != nil && folder.lastPathComponent.hasSuffix("-\(id).share") else {
                try FileManager.default.removeItem(at: folder)
                continue
            }
            do { return try read(folder, id: id, account: current.account) }
            catch {
                // Report a damaged item through the usual acknowledgement flow.
                // Never silently send a partial batch or block later shares.
                return SavedShare(id: id, account: current.account, text: nil, files: [], invalid: true)
            }
        }
        return nil
    }

    private func read(_ folder: URL, id: String, account: String) throws -> SavedShare {
        let info = try folder.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard info.isDirectory == true && info.isSymbolicLink != true else { throw CocoaError(.fileReadCorruptFile) }
        let payload = try Data(contentsOf: folder.appendingPathComponent("payload"))
        let item = try PropertyListDecoder().decode(Manifest.self, from: payload)
        guard item.id.uuidString == id, !(item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !item.names.isEmpty,
              (item.text?.utf8.count ?? 0) <= 4000, item.names.count <= 6 else { throw CocoaError(.fileReadCorruptFile) }
        let files: [URL] = try item.names.enumerated().map { index, name in
            guard !name.contains("/"), !["", ".", ".."].contains(name) else { throw CocoaError(.fileReadCorruptFile) }
            let directory = folder.appendingPathComponent(String(index))
            guard try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true
            else { throw CocoaError(.fileReadCorruptFile) }
            let file = directory.appendingPathComponent(name)
            let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true else { throw CocoaError(.fileReadCorruptFile) }
            return file
        }
        return SavedShare(id: id, account: account, text: item.text, files: files, invalid: false)
    }

    func remove(_ id: String) throws {
        guard UUID(uuidString: id) != nil, let current = try session(),
              let folder = try items(current).first(where: { $0.lastPathComponent.hasSuffix("-\(id).share") })
        else { return }
        try FileManager.default.removeItem(at: folder)
    }

    static func setAccount(_ account: String?) throws { try open().changeAccount(account) }
    static func pending() throws -> SavedShare? { try open().next() }
    static func finish(_ id: String) throws { try open().remove(id) }
}
