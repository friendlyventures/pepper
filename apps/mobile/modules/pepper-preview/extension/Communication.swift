import CryptoKit
import ImageIO
import Intents
import UserNotifications

enum Communication {
  // Communication notifications require an additional entitlement on the
  // containing app. A plain local attachment works in builds without it.
  private static var supportsCommunication: Bool {
    #if os(macOS) || targetEnvironment(macCatalyst)
    return Bundle.main.object(forInfoDictionaryKey: "PepperSupportsCommunicationNotifications") as? Bool == true
    #elseif PEPPER_COMMUNICATION
    return true
    #else
    return false
    #endif
  }

  static func attachment(_ picture: Data) -> UNNotificationAttachment? {
    guard let source = CGImageSourceCreateWithData(picture as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let ctx = CGContext(data: nil, width: 128, height: 128, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return nil }
    let bounds = CGRect(x: 0, y: 0, width: 128, height: 128)
    ctx.addEllipse(in: bounds)
    ctx.clip()
    ctx.draw(image, in: bounds)
    let bytes = NSMutableData()
    guard let cropped = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithData(bytes, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, cropped, nil)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return attachment(bytes as Data, identifier: "avatar", suffix: "png")
  }

  private static func attachment(_ data: Data, identifier: String, suffix: String) -> UNNotificationAttachment? {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + suffix)
    do {
      try data.write(to: url, options: .atomic)
      // UserNotifications takes ownership of the file on delivery.
      return try UNNotificationAttachment(identifier: identifier, url: url)
    } catch {
      try? FileManager.default.removeItem(at: url)
      return nil
    }
  }

  // Install after the SiriKit update so the sender keeps their avatar and
  // the photo never becomes part of the donated interaction.
  static func attachPhoto(_ thumbnail: Data, to alert: UNMutableNotificationContent) {
    guard let photo = attachment(thumbnail, identifier: "photo", suffix: "jpg") else { return }
    for file in alert.attachments where file.identifier == "avatar" {
      try? FileManager.default.removeItem(at: file.url)
    }
    alert.attachments = [photo]
  }

  static func decorate(_ content: UNMutableNotificationContent, preview: Preview,
                       scope: String, key: Data) async -> UNNotificationContent {
    guard let sender = preview.senderId, !sender.isEmpty,
          let picture = NotificationInbox.avatar(sender, scope: scope, key: key)
            ?? CommunicationAvatar.monogram(preview.sender, sender) else { return content }

    func fallback() -> UNNotificationContent {
      content.title = preview.title
      content.subtitle = ""
      if let avatar = attachment(picture) { content.attachments = [avatar] }
      return content
    }
    guard supportsCommunication else { return fallback() }

    // Keep the message and group title out of the donated interaction.
    // One sender can participate in several unrelated group conversations.
    let handle = Data(SHA256.hash(data: Data((scope + sender).utf8))).base64EncodedString()
    let person = INPerson(personHandle: INPersonHandle(value: handle, type: .unknown),
                          nameComponents: nil, displayName: preview.sender, image: INImage(imageData: picture),
                          contactIdentifier: nil, customIdentifier: nil)
    let intent = INSendMessageIntent(recipients: nil, outgoingMessageType: .outgoingMessageText,
                                     content: nil, speakableGroupName: nil,
                                     conversationIdentifier: preview.groupTag(scope: scope) ?? handle,
                                     serviceName: nil, sender: person, attachments: nil)
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.identifier = UUID().uuidString
    interaction.direction = .incoming
    interaction.groupIdentifier = "pepper-notifications"
    do {
      try await interaction.donate()
      if PreviewKey.read() != key {
        // Opt-out may have raced a donation still being persisted by SiriKit.
        try? await INInteraction.delete(with: [interaction.identifier])
        return content
      }
      if let name = preview.groupName {
        content.title = preview.sender
        content.subtitle = name
      }
      return try content.updating(from: intent)
    } catch {
      return fallback()
    }
  }
}
