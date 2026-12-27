import CryptoKit
import Foundation

extension Preview {
  var title: String { groupName.map { "\(sender) in \($0)" } ?? sender }

  // Share a subscription-local handle with the app, never a raw group ID.
  func groupTag(scope: String) -> String? {
    guard let groupId else { return nil }
    return SHA256.hash(data: Data((scope + groupId).utf8)).map { String(format: "%02x", $0) }.joined()
  }
}
