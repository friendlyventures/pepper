import Foundation

extension Data {
  var base64URL: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  init?(base64URL value: String) {
    let base64 = value.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let padding = String(repeating: "=", count: (4 - base64.utf8.count % 4) % 4)
    guard let data = Data(base64Encoded: base64 + padding), data.base64URL == value else {
      return nil
    }
    self = data
  }

  // All self-hosted nodes share the app's relying party. Scope discovery
  // to the authenticated node before any assertion can leave native code.
  func accountID(for nodeID: String) -> String? {
    guard count == 64, nodeID.utf8.count == 64,
          prefix(32).map({ String(format: "%02x", $0) }).joined() == nodeID else {
      return nil
    }
    return suffix(32).map { String(format: "%02x", $0) }.joined()
  }
}
