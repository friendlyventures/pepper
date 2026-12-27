import ExpoModulesCore
import EXUpdates
import UIKit

public final class PepperUpdatesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PepperUpdates")

    AsyncFunction("stage") { (promise: Promise) in
      Task { @MainActor in
        // The app may have left the foreground since JS received the event.
        guard UIApplication.shared.applicationState == .active else {
          promise.resolve()
          return
        }

        // Keep the grant until Expo has verified and cached the entire update.
        // Release it natively even if React Native has paused JS execution.
        let time = BackgroundTime()
        AppController.sharedInstance.fetchUpdate { result in
          Task { @MainActor in
            time.end()
            if case .error(let error) = result {
              promise.reject(error)
            } else {
              promise.resolve()
            }
          }
        } error: { error in
          Task { @MainActor in
            time.end()
            promise.reject(error)
          }
        }
      }
    }
  }
}

@MainActor
private final class BackgroundTime {
  private var identifier: UIBackgroundTaskIdentifier = .invalid

  init() {
    identifier = UIApplication.shared.beginBackgroundTask(withName: "Stage Pepper update") { [weak self] in
      self?.end()
    }
  }

  func end() {
    guard identifier != .invalid else { return }
    let task = identifier
    identifier = .invalid
    UIApplication.shared.endBackgroundTask(task)
  }
}
