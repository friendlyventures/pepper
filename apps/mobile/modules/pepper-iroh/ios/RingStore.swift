#if os(iOS)
import Foundation
import Security

// A fresh installation must not inherit a previous install's Keychain
// authorization. The sandbox marker selects a random Keychain account,
// never the ordinary Pepper mailbox or message notification credential.
enum RingStore {
  private static let marker = "pepper.call.registration"
  private static var current: String? { UserDefaults.standard.string(forKey: marker) }
  static var enrolled: Bool { current != nil }

  private static func query(_ id: String) -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.friendlyventures.pepper.ring",
     kSecAttrAccount: id, kSecUseDataProtectionKeychain: true,
     kSecAttrSynchronizable: false]
  }

  static func read(now: UInt64) -> RingRegistration? {
    guard let id = current else { return nil }
    var item = query(id)
    item[kSecReturnData] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(item as CFDictionary, &result) == errSecSuccess,
          let data = result as? Data else { return nil }
    return RingRegistration.parse(data, now: now)
  }

  static func write(_ registration: RingRegistration) -> Bool {
    guard let data = try? JSONEncoder().encode(registration) else { return false }
    let id = UUID().uuidString
    var item = query(id)
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    item[kSecValueData] = data
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { return false }
    let old = current
    UserDefaults.standard.set(id, forKey: marker)
    if let old { SecItemDelete(query(old) as CFDictionary) }
    return true
  }

  static func erase() -> Bool {
    guard let id = current else { return true }
    UserDefaults.standard.removeObject(forKey: marker)
    let result = SecItemDelete(query(id) as CFDictionary)
    return result == errSecSuccess || result == errSecItemNotFound
  }
}
#endif
