import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    // Apple's original alert is generic if the service runs out of time.
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    let encrypted = content.userInfo.removeValue(forKey: "preview") as? String
    content.userInfo.removeValue(forKey: "reply")
    content.categoryIdentifier = ""
    content.title = ""
    let isRequest = (content.userInfo["body"] as? [String: Any])?["kind"] as? String == "request"
    content.body = isRequest ? "New request or invitation" : "New message"
    Task {
      let snapshot = InboxSnapshot.from(content.userInfo)
      let key = encrypted == nil ? nil : PreviewKey.read()
      let preview = encrypted.flatMap { Preview.open($0, key: key) }
      var sealed: SealedMessage?
      let expiry = SealedMessage.now + SealedMessage.lifetime
      if !isRequest, let snapshot, let id = snapshot.id, let encrypted,
         preview?.transcript(scope: snapshot.scope, tag: id, expiresAt: expiry) != nil {
        sealed = SealedMessage(blob: encrypted, expiresAt: expiry)
      }
      guard await NotificationInbox.receive(content.userInfo, sealed: sealed) else {
        // A service extension cannot cancel an already received visible APNs
        // alert. Never expose a stale preview, play a sound or rewind a badge.
        content.sound = nil
        content.badge = nil
        content.interruptionLevel = .passive
        contentHandler(content)
        return
      }
      if let snapshot, let current = NotificationInbox.current(), current.revision > snapshot.revision {
        content.badge = nil
      }
      guard let key, let preview, PreviewKey.read() == key else {
        contentHandler(content)
        return
      }
      // A request has no conversation target. Never attach Reply or share
      // with SiriKit, even if the envelope contains a malformed hint.
      if isRequest {
        if let snapshot, snapshot.id != nil, preview.senderId == nil, preview.groupId == nil,
           preview.message == nil, preview.reaction != true {
          content.title = preview.sender
          content.body = preview.body
        }
        contentHandler(content)
        return
      }
      content.title = preview.title
      content.body = preview.body
      guard let inbox = snapshot else {
        contentHandler(content) // Previous node versions have no inbox.
        return
      }
      if preview.botTag != nil {
        if let tag = preview.botTarget(inbox) {
          content.userInfo["body"] = ["kind": "message", "groupTag": tag]
        }
        contentHandler(content)
        return
      }
      if let tag = preview.groupTag(scope: inbox.scope) {
        content.threadIdentifier = tag
      }
      let decorated = await Communication.decorate(content, preview: preview, scope: inbox.scope, key: key)
      // A read, account change or opt-out can arrive during the SiriKit callback.
      guard PreviewKey.read() == key, let latest = NotificationInbox.current(),
            latest.scope == inbox.scope, !latest.removes(inbox) else {
        for file in content.attachments where file.identifier == "avatar" {
          try? FileManager.default.removeItem(at: file.url)
        }
        let fallback = UNMutableNotificationContent()
        fallback.body = "New message"
        fallback.userInfo = content.userInfo
        fallback.userInfo["body"] = ["kind": "message"]
        fallback.interruptionLevel = .passive
        contentHandler(fallback)
        return
      }
      guard let alert = decorated.mutableCopy() as? UNMutableNotificationContent else {
        contentHandler(decorated)
        return
      }
      if latest.revision > inbox.revision { alert.badge = nil }
      // Only an active, scope- and tag-bound message can supply a photo.
      if sealed != nil, let thumbnail = preview.message?.photo?.thumbnail {
        Communication.attachPhoto(thumbnail, to: alert)
      }
      if let peer = preview.groupId ?? preview.senderId {
        ReplyRoute.attach(to: alert, peer: peer, inbox: inbox, key: key)
      }
      contentHandler(alert)
    }
  }
}
