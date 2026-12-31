import Foundation
import UserNotifications

// The app projects approved contact labels only. Never consult Contacts,
// the ordinary mailbox or an address supplied in the push.
struct RingDirectory {
  private struct Entry: Decodable { let peer, name: String }
  private let labels: [String: String]

  init?(_ data: Data) {
    guard data.count <= 1_048_576, let rows = try? JSONDecoder().decode([Entry].self, from: data),
          rows.count <= 4096 else { return nil }
    var names = [String: String]()
    for row in rows {
      let name = row.name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard RingRegistration.hex(row.peer), names[row.peer] == nil else { return nil }
      guard !name.isEmpty, name.utf8.count <= 256, !name.unicodeScalars.contains(where: {
        $0.properties.isBidiControl || $0.properties.generalCategory == .control ||
          CharacterSet.newlines.contains($0)
      }) else { continue }
      names[row.peer] = name
    }
    labels = names
  }

  var empty: Bool { labels.isEmpty }

  // CallKit caller ID is separate from notification content. Do not
  // infer device authentication from Pepper's foreground state or assume
  // that CallKit redacts a submitted name while the device is locked.
  static func permitsCallerID(_ authorization: UNAuthorizationStatus, _ lockScreen: UNNotificationSetting,
                              _ previews: UNShowPreviewsSetting) -> Bool {
    authorization == .authorized && lockScreen == .enabled &&
      (previews == .always || previews == .whenAuthenticated)
  }

  // A new random revision invalidates the previous snapshot even if
  // deletion fails or the process exits partway through a replacement.
  struct Cache {
    let url: URL
    private struct Snapshot: Codable {
      let revision: String
      let labels: [String: String]
    }

    func replace(_ data: Data, revision: String) -> Bool {
      try? FileManager.default.removeItem(at: url)
      guard let directory = RingDirectory(data) else { return false }
      if directory.empty { return true }
      do {
        let bytes = try JSONEncoder().encode(Snapshot(revision: revision, labels: directory.labels))
        #if os(iOS)
        try bytes.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try bytes.write(to: url, options: .atomic)
        #endif
        return true
      } catch { return false }
    }

    func label(_ peer: String, revision: String) -> String? {
      guard let bytes = try? Data(contentsOf: url), bytes.count <= 1_048_576,
            let snapshot = try? JSONDecoder().decode(Snapshot.self, from: bytes),
            snapshot.revision == revision else { return nil }
      return snapshot.labels[peer]
    }
  }
}

#if os(iOS)
import CallKit

extension AppleRing {
  // A disposable, app-private cache. Only a random registration/revision
  // identifier is stored in preferences. Cold launch needs no React runtime.
  private static let names = RingDirectory.Cache(url: URL.cachesDirectory.appendingPathComponent("pepper-ring-names"))
  private static let namesKey = "pepper.call.directory"
  private static let io = DispatchQueue(label: "com.pepper.ring.names", qos: .userInitiated)

  private var directoryRevision: String? {
    guard let id = RingStore.current, let revision = UserDefaults.standard.string(forKey: Self.namesKey),
          revision.hasPrefix(id + ".") else { return nil }
    return revision
  }

  func clearDirectory() {
    UserDefaults.standard.removeObject(forKey: Self.namesKey)
    if let call { resetName(call) }
    Self.io.async { try? FileManager.default.removeItem(at: Self.names.url) }
  }

  func replaceDirectory(pairing: String, json: String, reply: @escaping Reply) {
    guard let registration, registration.pairing == pairing, registration.expiresAt > now,
          let id = RingStore.current else { reply(false); return }
    let revision = id + "." + UUID().uuidString
    UserDefaults.standard.set(revision, forKey: Self.namesKey)
    if let call { resetName(call) }
    Self.io.async {
      let data = json.utf8.count <= 1_048_576 ? Data(json.utf8) : Data()
      let saved = Self.names.replace(data, revision: revision)
      self.queue.async {
        guard self.directoryRevision == revision else { reply(false); return }
        if !saved { self.clearDirectory() }
        reply(saved)
      }
    }
  }

  func resetName(_ session: RingCall) {
    session.lookup = nil
    if session.named { rename(session, nil) }
  }

  private func rename(_ session: RingCall, _ name: String?) {
    let update = CXCallUpdate()
    update.localizedCallerName = name ?? session.state.genericTitle
    update.hasVideo = session.state.reportedVideo == true
    provider.reportCall(with: session.uuid, updated: update)
    session.named = name != nil
  }

  // A return from Settings can change the policy mid-call. Invalidate
  // pending lookups and recheck before submitting a name again.
  @objc func visibilityChanged(_ event: Notification) {
    queue.async {
      guard let call = self.call else { return }
      self.resetName(call)
    }
  }

  func identify(_ session: RingCall) {
    guard session.reported, let peer = session.state.verifiedPeer else {
      resetName(session)
      return
    }
    guard session.lookup == nil, let revision = directoryRevision else { return }
    let ticket = UUID()
    session.lookup = ticket
    Self.io.async { [weak session] in
      guard let name = Self.names.label(peer, revision: revision) else { return }
      UNUserNotificationCenter.current().getNotificationSettings { [weak session] settings in
        guard RingDirectory.permitsCallerID(settings.authorizationStatus, settings.lockScreenSetting,
                                            settings.showPreviewsSetting) else { return }
        self.queue.async { [weak session] in
          guard let session, self.call === session, session.lookup == ticket else { return }
          self.poll(session)
          guard self.call === session, session.lookup == ticket,
                session.state.verifiedPeer == peer, self.directoryRevision == revision else { return }
          self.rename(session, name)
        }
      }
    }
  }
}
#endif
