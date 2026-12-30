import AppKit
import React
import Security
import UserNotifications

// Install at launch, before React mounts. The local preview extension may
// attach a subscription-specific conversation handle after decrypting the alert.
extension AppDelegate: UNUserNotificationCenterDelegate {
  func installPushNotifications() {
    CallTones.shared.trackWindow { MacWindow.canReadTranscript }
    UNUserNotificationCenter.current().delegate = self
    NotificationReply.register()
  }

  @objc func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    PepperPush.current?.registered(token)
  }

  @objc func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    PepperPush.current?.registrationFailed(error)
  }

  // Silent reads don't run the notification service extension.
  @objc func application(_ application: NSApplication, didReceiveRemoteNotification userInfo: [String: Any]) {
    guard userInfo["inbox"] != nil else { return }
    Task {
      await NotificationInbox.receive(userInfo)
      PepperPush.current?.sendEvent(withName: "pepperPushInbox", body: nil)
      await NotificationInbox.repairStaleBadge(userInfo)
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler complete: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let identifier = notification.request.identifier
    if notification.request.trigger == nil, identifier.hasPrefix(CallTones.alert + ".") {
      Task { @MainActor in
        complete(CallTones.shared.presentation(identifier))
      }
      return
    }
    let content = notification.request.content
    let body = content.userInfo["body"] as? [String: Any]
    if body?["kind"] as? String == "replyStatus" {
      complete([.banner, .list])
      return
    }
    let challenge = body?["challenge"] as? String
    Task { @MainActor in
      if let challenge {
        PepperPush.current?.sendEvent(withName: "pepperPushChallenge", body: challenge)
        complete([])
        return
      }
      // The extension has already committed the encrypted payload. Wake the
      // transcript before waiting for the foreground banner's read grace.
      if content.userInfo["inbox"] != nil {
        PepperPush.current?.sendEvent(withName: "pepperPushInbox", body: nil)
      }
      let reading = PepperPush.current?.readingTranscript == true && MacWindow.canReadTranscript
      complete(await self.foregroundAlerts.presentation(content.userInfo, reading: reading) {
        await NotificationInbox.receive(content.userInfo)
      })
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler complete: @escaping () -> Void
  ) {
    let request = response.notification.request
    if request.trigger == nil, request.identifier.hasPrefix(CallTones.alert + ".") {
      let identifier = request.identifier
      let open = response.actionIdentifier == UNNotificationDefaultActionIdentifier
      Task { @MainActor in
        if open, CallTones.shared.ringing(identifier) { AppDelegate.showConversationWindow() }
        complete()
      }
      return
    }
    if NotificationReply.handle(response, complete: complete) { return }
    let content = response.notification.request.content
    let body = content.userInfo["body"] as? [String: Any]
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          let kind = body?["kind"] as? String,
          kind == "message" || kind == "request" || kind == "replyStatus" else { complete(); return }
    if kind == "request" {
      // Never interpret a request as a chat, even if its sender has since
      // become a contact. The shared client also checks the current pairing.
      let scope = ForegroundAlerts.requestScope(content.userInfo, current: NotificationInbox.current())
      DispatchQueue.main.async {
        AppDelegate.showConversationWindow()
        if let scope { PepperPush.open(["kind": "request", "scope": scope]) }
        complete()
      }
      return
    }
    // Older service extensions only supplied groupTag for groups. A delivered
    // direct alert can still carry a signed, subscription-scoped reply route.
    let tag = body?["groupTag"] as? String ?? (content.categoryIdentifier == ReplyRoute.category ?
      ReplyRoute.resolve(content, current: NotificationInbox.current(), key: PreviewKey.read())?.target : nil)
    DispatchQueue.main.async {
      AppDelegate.showConversationWindow()
      if kind == "message" { PepperPush.open(tag) }
      complete()
    }
  }
}

@objc(PepperPush)
final class PepperPush: RCTEventEmitter {
  fileprivate static weak var current: PepperPush?
  fileprivate private(set) var readingTranscript = false
  @objc func setReadingTranscript(_ reading: Bool) {
    readingTranscript = reading
  }
  private static var pendingOpen: Any?

  fileprivate static func open(_ destination: Any?) {
    guard let current else {
      pendingOpen = destination
      return
    }
    current.sendEvent(withName: "pepperPushOpen", body: destination)
  }
  private var registration: (resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock)?
  // Thumbnails can take longer than a frame. Serialize writes with key removal
  // and logout so a pending encode cannot repopulate a cleared cache.
  private let storage = DispatchQueue(label: "com.friendlyventures.pepper.push.storage", qos: .utility)

  override static func requiresMainQueueSetup() -> Bool { true }
  override var methodQueue: DispatchQueue! { .main }

  override func constantsToExport() -> [AnyHashable: Any]! {
    // Local ad hoc builds have no production APNs entitlement.
    let environment = SecTaskCreateFromSelf(nil).flatMap {
      SecTaskCopyValueForEntitlement($0, "com.apple.developer.aps-environment" as CFString, nil)
    } as? String
    return ["configured": environment == "production"]
  }

  override func supportedEvents() -> [String] {
    ["pepperPushChallenge", "pepperPushRotation", "pepperPushOpen", "pepperPushReply", "pepperPushInbox"]
  }

  override func startObserving() {
    Self.current = self
    NotificationCenter.default.addObserver(self, selector: #selector(repliesChanged(_:)),
                                           name: NotificationReply.changed, object: nil)
    if let destination = Self.pendingOpen {
      Self.pendingOpen = nil
      Self.open(destination)
    }
  }
  override func stopObserving() {
    NotificationCenter.default.removeObserver(self, name: NotificationReply.changed, object: nil)
    if Self.current === self { Self.current = nil }
  }

  @objc private func repliesChanged(_ notification: Notification) {
    sendEvent(withName: "pepperPushReply", body: nil)
  }

  @objc func pendingMessages(_ scope: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    storage.async {
      resolve(NotificationInbox.pendingMessages(scope: scope))
    }
  }

  @objc func pendingReplies(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    storage.async {
      do {
        resolve(try NotificationReply.pending())
      } catch {
        reject("replies", "Could not load notification replies", error)
      }
    }
  }

  @objc func finishReply(_ id: String, accepted: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    storage.async {
      do {
        try NotificationReply.finish(id, accepted: accepted)
        resolve(nil)
      } catch {
        reject("replies", "Could not finish notification reply", error)
      }
    }
  }

  @objc func permissions(_ request: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let center = UNUserNotificationCenter.current()
    func read() {
      center.getNotificationSettings { settings in
        let granted = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        resolve(["granted": granted, "badge": granted && settings.badgeSetting == .enabled])
      }
    }
    guard request else { read(); return }
    center.requestAuthorization(options: [.alert, .badge, .sound]) { _, error in
      if let error { reject("permission", "Could not request notifications", error) }
      else { read() }
    }
  }

  @objc func register(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    // The shared client serializes registrations and applies a 20s deadline.
    registration?.reject("expired", "Previous APNs request expired", nil)
    registration = (resolve, reject)
    NSApplication.shared.registerForRemoteNotifications()
  }

  fileprivate func registered(_ token: Data) {
    let hex = token.map { String(format: "%02x", $0) }.joined()
    if let pending = registration {
      registration = nil
      pending.resolve(hex)
    } else {
      sendEvent(withName: "pepperPushRotation", body: hex)
    }
  }

  fileprivate func registrationFailed(_ error: Error) {
    registration?.reject("registration", "APNs registration failed", error)
    registration = nil
  }

  @objc func unregister(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    registration?.reject("cancelled", "APNs request cancelled", nil)
    registration = nil
    Self.pendingOpen = nil
    NSApplication.shared.unregisterForRemoteNotifications()
    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    storage.async {
      do {
        try NotificationInbox.reset()
        try NotificationReply.clear()
        resolve(nil)
      } catch {
        reject("inbox", "Could not clear notification data", error)
      }
    }
  }

  @objc func reconcileInbox(_ json: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    Task {
      do {
        try await NotificationInbox.reconcileInbox(json)
        resolve(nil)
      } catch {
        reject("inbox", "Could not reconcile notifications", error)
      }
    }
  }

  @objc func setAvatars(_ json: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    storage.async {
      do {
        try NotificationInbox.setAvatars(json)
        resolve(nil)
      } catch {
        reject("avatars", "Could not update notification photos", error)
      }
    }
  }

  @objc func setBadge(_ count: Int, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    UNUserNotificationCenter.current().setBadgeCount(count) { error in
      if let error { reject("badge", "Could not update badge", error) }
      else { resolve(nil) }
    }
  }

  @objc func setKey(_ key: String?, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    storage.async {
      do {
        try PreviewKey.replace(with: key)
        try NotificationInbox.clearMessages()
        if key == nil {
          UNUserNotificationCenter.current().removeAllDeliveredNotifications()
          try NotificationReply.clear()
          try NotificationInbox.clearAvatars()
        }
        resolve(nil)
      } catch {
        reject("keychain", "Could not update notification preview key", error)
      }
    }
  }
}
