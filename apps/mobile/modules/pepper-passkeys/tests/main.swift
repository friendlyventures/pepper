// From pepper-passkeys on macOS run
// cat ios/PasskeyHandle.swift tests/main.swift | xcrun swift -
import Foundation

// Fixed WebAuthn user handle for the bytes 0x00 through 0x3f.
let encoded = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-Pw"
let node = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
let account = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f"
let handle = Data(base64URL: encoded)!
precondition(handle.accountID(for: node) == account)

// The same relying party can return a valid passkey for a different node.
precondition(handle.accountID(for: account) == nil)
precondition(handle.accountID(for: node.uppercased()) == nil)
precondition(handle.dropLast().accountID(for: node) == nil)
precondition((handle + Data([0])).accountID(for: node) == nil)

// Reject padded or alternate representations of the same byte sequence.
precondition(Data(base64URL: encoded + "==") == nil)
precondition(Data(base64URL: String(encoded.dropLast()) + "x") == nil)
precondition(Data(base64URL: encoded.replacingOccurrences(of: "-", with: "+")) == nil)
