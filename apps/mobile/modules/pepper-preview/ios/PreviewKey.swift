import Foundation
import Security

// This access group holds only the preview key. Session and push credentials
// remain in the main app's private Keychain group.
enum PreviewKey {
  private static var query: [CFString: Any] {
    [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: "com.friendlyventures.pepper.preview",
      kSecAttrAccount: "v1",
      kSecAttrAccessGroup: "W2M45J7495.com.friendlyventures.pepper.preview-key"
    ]
  }

  static func read() -> Data? {
    var request = query
    request[kSecReturnData] = true
    var value: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess,
          let data = value as? Data, data.count == 32 else { return nil }
    return data
  }

  static func replace(with key: Data?) throws {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    guard let key else { return }
    var item = query
    item[kSecValueData] = key
    // People who enable previews can see them on the lock screen according
    // to iOS Show Previews. Before first unlock after boot, fail closed.
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let added = SecItemAdd(item as CFDictionary, nil)
    guard added == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(added))
    }
  }
}
