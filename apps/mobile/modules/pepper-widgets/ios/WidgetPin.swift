import Foundation

// The widget never receives account or chat identifiers. The app resolves
// opaque keys against the current account's current pins after a tap.
struct WidgetPin: Codable {
  let key: String
  let name: String
  let initials: String
  let color: Int
  let photo: Data?

  static let kind = "PepperPinnedChats"

  static var file: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.friendlyventures.pepper.widgets")?
      .appendingPathComponent("Library/Caches/PinnedChats.json")
  }
}
