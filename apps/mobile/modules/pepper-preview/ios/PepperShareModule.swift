import ExpoModulesCore
import Intents
import PepperActions
import UIKit

// Darwin notifications carry no user data or authorization. They only wake
// the app's normal queue reader if it is already running in another window.
private let sharePending = Notification.Name(ShareInbox.signal)
private let listen: Void = {
  CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in
    NotificationCenter.default.post(name: sharePending, object: nil)
  }, ShareInbox.signal as CFString, nil, .deliverImmediately)
}()

public final class PepperShareModule: Module {
  private let queue = DispatchQueue(label: "com.friendlyventures.pepper.share")
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PepperShare")
    Events("onShare")
    OnCreate { [weak self] in
      _ = listen
      self?.observer = NotificationCenter.default.addObserver(forName: sharePending, object: nil,
        queue: .main) { [weak self] _ in self?.sendEvent("onShare", [:]) }
    }
    OnDestroy {
      if let observer = self.observer { NotificationCenter.default.removeObserver(observer) }
    }
    AsyncFunction("syncShareTargets") { (account: String, targets: [[String: Any]]) in
      let data = try JSONSerialization.data(withJSONObject: targets)
      let people = try JSONDecoder().decode([ShareTarget].self, from: data)
      let old = try ShareInbox.open().sync(account: account, targets: people, scope: NotificationInbox.current()?.scope)
      if let old {
        self.remove(old, keeping: old.account == account ? Set(people.map(\.id)) : [])
      }
    }.runOnQueue(queue)
    AsyncFunction("donateShare") { (account: String, id: String) in
      guard let state = try ShareInbox.open().read(), state.account == account,
            let target = state.targets.first(where: { $0.id == id }) else { return }
      self.donate(state, target)
    }.runOnQueue(queue)
    AsyncFunction("clearShareTargets") {
      let inbox = try ShareInbox.open()
      let old = try? inbox.read()
      try inbox.clear()
      if let old { self.remove(old, keeping: []) }
    }.runOnQueue(queue)
    AsyncFunction("pendingShare") {
      try ShareInbox.open().pending { id, document in
        try OriginalDocuments.stageShare(id, size: document.size, copy: document.copy)
      }
    }.runOnQueue(queue)
    AsyncFunction("finishShare") { (id: String) in try ShareInbox.open().finish(id) }.runOnQueue(queue)
  }

  private func remove(_ directory: ShareDirectory, keeping ids: Set<String>) {
    for item in directory.targets where !ids.contains(item.id) {
      INInteraction.delete(with: "share." + item.handle(directory.account), completion: nil)
    }
  }

  private func donate(_ directory: ShareDirectory, _ target: ShareTarget) {
    let identifier = target.handle(directory.account)
    let image: INImage?
    if target.saved == true {
      image = INImage.systemImageNamed("bookmark.fill")
    } else {
      let picture = target.photo.flatMap { Data(base64Encoded: $0) } ?? CommunicationAvatar.monogram(target.name, target.id)
      image = picture.map { INImage(imageData: $0) }
    }
    let recipient = INPerson(personHandle: INPersonHandle(value: identifier, type: .unknown),
      nameComponents: nil, displayName: target.name, image: image, contactIdentifier: nil, customIdentifier: nil)
    let intent = INSendMessageIntent(recipients: target.group || target.saved == true ? nil : [recipient],
      outgoingMessageType: .outgoingMessageText, content: nil,
      speakableGroupName: INSpeakableString(spokenPhrase: target.name),
      conversationIdentifier: identifier, serviceName: nil, sender: nil, attachments: nil)
    if let image { intent.setImage(image, forParameterNamed: \.speakableGroupName) }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .outgoing
    interaction.groupIdentifier = "share." + identifier
    let session = directory.session
    let id = target.id
    interaction.donate { error in
      guard error == nil else { return }
      // Deletion or sign-out could race SiriKit's asynchronous write.
      guard let current = try? ShareInbox.open().read(), current.session == session,
            current.targets.contains(where: { $0.id == id }) else {
        INInteraction.delete(with: [interaction.identifier], completion: nil)
        return
      }
    }
  }
}
