import Foundation
import Security

// Shared only between Pepper and the notification service. Explicitly opt
// into the data protection keychain on Mac so access groups are enforced.
enum PreviewKey {
  private static let query: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecUseDataProtectionKeychain: true,
    kSecAttrService: "com.friendlyventures.pepper.preview",
    kSecAttrAccount: "v1",
    kSecAttrAccessGroup: "W2M45J7495.com.friendlyventures.pepper.preview-key",
  ]

  static func read() -> Data? {
    var request = query
    request[kSecReturnData] = true
    var value: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess,
          let key = value as? Data, key.count == 32 else { return nil }
    return key
  }

  static func replace(with hex: String?) throws {
    let status: OSStatus
    if let hex {
      guard hex.utf8.count == 64, hex.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecParam))
      }
      let key = Data(stride(from: 0, to: 64, by: 2).map { offset in
        UInt8(hex.dropFirst(offset).prefix(2), radix: 16)!
      })
      var item = query
      item[kSecValueData] = key
      item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      let result = SecItemAdd(item as CFDictionary, nil)
      status = result == errSecDuplicateItem
        ? SecItemUpdate(query as CFDictionary, [kSecValueData: key] as CFDictionary)
        : result
    } else {
      status = SecItemDelete(query as CFDictionary)
      if status == errSecItemNotFound { return }
    }
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }
}
