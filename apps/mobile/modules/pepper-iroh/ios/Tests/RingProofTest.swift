// swiftc -j 1 RingState.swift RingProof.swift Tests/RingProofTest.swift -o /tmp/ring-proof && /tmp/ring-proof
// Fixed public gateway fixture. No keys generated or Apple services contacted.
import Foundation

@main struct RingProofTest {
  static func main() throws {
    let route = String(repeating: "11", count: 32)
    let nonce = String(repeating: "22", count: 32)
    let token = String(repeating: "33", count: 32)
    var replies = [String?]()
    let pending = RingProof(route: route, token: token) { replies.append($0) }
    precondition(pending.consume("invalid") == nil)
    let binding = pending.consume(nonce)!
    precondition(pending.consume(nonce) == nil)
    precondition(binding.proof == "d54f2272271249e61585abc1a59d5ab654e0c857832024e3d9ee03c562257199")
    let hex = binding.hash.map { String(format: "%02x", $0) }.joined()
    precondition(hex == "a3d6be1d9f5ee165a7b191737386ebccf310e1ce68388ff5b8afeb74918f342f")
    let key = Data(repeating: 1, count: 32).base64EncodedString()
    let object = Data([0xFA, 0xBC, 0x01, 0xFF])
    let json = binding.encode(keyID: key, attestation: object)!
    let data = try JSONDecoder().decode([String: String].self, from: Data(json.utf8))
    precondition(data == ["proof": binding.proof, "keyId": key, "attestation": object.base64EncodedString()])
    precondition(binding.encode(keyID: "invalid", attestation: object) == nil)
    precondition(binding.encode(keyID: key, attestation: Data()) == nil)
    precondition(binding.encode(keyID: key, attestation: Data(repeating: 0, count: 12289)) == nil)
    // Rotation or logout can race a successful Apple callback.
    pending.finish(nil)
    pending.finish(json)
    precondition(replies == [nil])
    print("Gateway proof and attestation digest, encoding, bounds, replay and late cancellation passed")
  }
}
