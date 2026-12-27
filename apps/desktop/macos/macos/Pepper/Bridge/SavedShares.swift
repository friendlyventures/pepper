import AppKit
import React
import UniformTypeIdentifiers

@objc(PepperSavedShares)
final class PepperSavedShares: RCTEventEmitter {
  private let storage = DispatchQueue(label: "com.friendlyventures.pepper.saved-shares", qos: .userInitiated)
  override static func requiresMainQueueSetup() -> Bool { false }
  override var methodQueue: DispatchQueue! { storage }
  override func supportedEvents() -> [String] { ["PepperSavedShare"] }

  override func startObserving() {
    DistributedNotificationCenter.default().addObserver(self, selector: #selector(wake(_:)),
      name: ShareInbox.signal, object: nil, suspensionBehavior: .deliverImmediately)
    NotificationCenter.default.addObserver(self, selector: #selector(wake(_:)),
      name: NSApplication.didBecomeActiveNotification, object: nil)
  }

  override func stopObserving() {
    DistributedNotificationCenter.default().removeObserver(self)
    NotificationCenter.default.removeObserver(self, name: NSApplication.didBecomeActiveNotification, object: nil)
  }

  // Anyone can post a distributed notification. It is just a wake-up,
  // never a source of files, content, or routing information.
  @objc private func wake(_ notification: Notification) {
    sendEvent(withName: "PepperSavedShare", body: nil)
  }

  @objc func setAccount(_ scope: String?, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      try ShareInbox.setAccount(scope)
      resolve(true)
    } catch CocoaError.fileNoSuchFile {
      // Local ad hoc builds have no signed App Group.
      resolve(false)
    } catch {
      reject("share", "Couldn’t update the sharing account.", error)
    }
  }

  @objc func pending(_ scope: String, resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
    do {
      guard let item = try ShareInbox.pending(), item.account == scope else { return resolve(nil) }
      Task {
        var result: [String: Any] = ["id": item.id, "account": item.account, "text": item.text ?? ""]
        if item.invalid {
          result["error"] = "Couldn’t save this item. Share it again."
          return resolve(result)
        }
        do {
          var media: [[String: Any]] = []
          for url in item.files {
            let type = try url.resourceValues(forKeys: [.contentTypeKey]).contentType
            if type?.conforms(to: .movie) == true || type?.conforms(to: .image) == true {
              guard var image = await PhotoPaste.sharedMedia(url) else {
                result["error"] = "Couldn’t save this media. Try a smaller photo or shorter clip."
                return resolve(result)
              }
              image.removeValue(forKey: "poster")
              media.append(image)
            } else {
              guard item.files.count == 1 else {
                result["error"] = "Share documents one at a time."
                return resolve(result)
              }
              let bytes = try AttachmentData.pick(url)
              result["file"] = ["kind": "file", "name": url.lastPathComponent, "size": bytes.count,
                                "jpeg": bytes.base64EncodedString()]
            }
          }
          result["media"] = media
          resolve(result)
        } catch let failure as CocoaError where [.fileReadTooLarge, .fileReadUnsupportedScheme,
                                                 .fileReadCorruptFile, .fileReadNoSuchFile].contains(failure.code) {
          result["error"] = "Couldn’t save this file. Share a nonempty file up to 4 MiB."
          resolve(result)
        } catch {
          reject("share", "Couldn’t read the shared file.", error)
        }
      }
    } catch {
      reject("share", "Couldn’t open the share inbox.", error)
    }
  }

  @objc func finish(_ id: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      try ShareInbox.finish(id)
      resolve(nil)
    } catch {
      reject("share", "Couldn’t clear the shared item.", error)
    }
  }
}
