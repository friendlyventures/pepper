import ExpoModulesCore
import UserNotifications

public final class PepperPreviewModule: Module {
  private var observer: NSObjectProtocol?
  private var inboxObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PepperPreview")

    Events("replyPending", "inboxChanged")
    OnCreate {
      self.observer = NotificationCenter.default.addObserver(
        forName: NotificationReply.changed, object: nil, queue: .main
      ) { [weak self] _ in self?.sendEvent("replyPending", [:]) }
      self.inboxObserver = NotificationCenter.default.addObserver(
        forName: NotificationInbox.changed, object: nil, queue: .main
      ) { [weak self] _ in self?.sendEvent("inboxChanged", [:]) }
    }
    OnDestroy {
      if let observer = self.observer { NotificationCenter.default.removeObserver(observer) }
      if let observer = self.inboxObserver { NotificationCenter.default.removeObserver(observer) }
    }
    AsyncFunction("pendingMessages") { (scope: String) in
      NotificationInbox.pendingMessages(scope: scope)
    }
    AsyncFunction("pendingReplies") { try NotificationReply.pending() }
    AsyncFunction("finishReply") { (id: String, accepted: Bool) in
      try NotificationReply.finish(id, accepted: accepted)
    }

    AsyncFunction("reconcileInbox") { (json: String) async throws in
      try await NotificationInbox.reconcileInbox(json)
    }

    AsyncFunction("setAvatars") { (json: String) throws in
      try NotificationInbox.setAvatars(json)
    }

    AsyncFunction("setKey") { (hex: String?) throws in
      guard let hex else {
        defer { UNUserNotificationCenter.current().removeAllDeliveredNotifications() }
        try PreviewKey.replace(with: nil)
        try NotificationInbox.clearMessages()
        try NotificationReply.clear()
        try NotificationInbox.setAvatars("{}")
        return
      }

      guard hex.utf8.count == 64,
            hex.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
        throw NSError(domain: "PepperPreview", code: 1)
      }
      let key = Data(stride(from: 0, to: 64, by: 2).map { offset in
        UInt8(hex.dropFirst(offset).prefix(2), radix: 16)!
      })
      try PreviewKey.replace(with: key)
      try NotificationInbox.clearMessages()
    }
  }
}
