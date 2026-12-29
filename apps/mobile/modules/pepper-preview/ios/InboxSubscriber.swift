import ExpoModulesCore
import UIKit
import UserNotifications

// Expo completes responses immediately after dispatch to JS. Intercept only
// Reply while the host has background time, forwarding normal taps to Expo.
private final class ReplyDelegate: NSObject, UNUserNotificationCenterDelegate {
  var downstream: UNUserNotificationCenterDelegate?

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler complete: @escaping () -> Void) {
    if NotificationReply.handle(response, complete: complete) { return }
    if downstream?.userNotificationCenter?(center, didReceive: response, withCompletionHandler: complete) == nil {
      complete()
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler complete: @escaping (UNNotificationPresentationOptions) -> Void) {
    if notification.request.trigger == nil, notification.request.identifier == "com.pepper.calls.foreground-ring" {
      complete([.sound])
      return
    }
    let body = notification.request.content.userInfo["body"] as? [String: Any]
    if notification.request.content.userInfo["inbox"] != nil {
      NotificationCenter.default.post(name: NotificationInbox.changed, object: nil)
    }
    if body?["kind"] as? String == "replyStatus" {
      complete([.banner, .list])
    } else if downstream?.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: complete) == nil {
      complete([])
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, openSettingsFor notification: UNNotification?) {
    downstream?.userNotificationCenter?(center, openSettingsFor: notification)
  }
}

// Silent read updates can arrive before React mounts. Finish the native prune
// before giving iOS back its limited background execution time.
public final class InboxSubscriber: ExpoAppDelegateSubscriber {
  private let replies = ReplyDelegate()

  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let center = UNUserNotificationCenter.current()
    if center.delegate !== replies {
      replies.downstream = center.delegate
      center.delegate = replies
    }
    NotificationReply.register()
    return true
  }

  public func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    guard userInfo["inbox"] != nil else { completionHandler(.noData); return }
    Task {
      await NotificationInbox.receive(userInfo)
      NotificationCenter.default.post(name: NotificationInbox.changed, object: nil)
      await NotificationInbox.repairStaleBadge(userInfo)
      completionHandler(.newData)
    }
  }
}
