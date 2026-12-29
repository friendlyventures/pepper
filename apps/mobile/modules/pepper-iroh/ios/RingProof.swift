import CryptoKit
import Foundation
#if os(iOS)
import DeviceCheck
#endif

// A single foreground enrollment. JS supplies only the ordinary route.
// PushKit supplies token, the confirmed ordinary APNs channel supplies nonce.
final class RingProof {
  let route: String
  let token: String
  let deadline: ContinuousClock.Instant
  private var reply: ((String?) -> Void)?
  private var consumed = false
  private var operation: Task<Void, Never>?

  init(route: String, token: String, reply: @escaping (String?) -> Void) {
    self.route = route
    self.token = token
    self.reply = reply
    deadline = .now + .seconds(60)
  }

  struct Binding {
    let proof: String
    let hash: Data

    init(route: String, token: String, nonce: String) {
      let data = Data("pepper/call-bind/1:\(route):\(nonce):\(token)".utf8)
      proof = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      let context = Data("pepper/call-attest/1:\(route):\(nonce):\(token):\(proof)".utf8)
      hash = Data(SHA256.hash(data: context))
    }

    func encode(keyID: String, attestation: Data) -> String? {
      guard let key = Data(base64Encoded: keyID), key.count == 32, key.base64EncodedString() == keyID,
            (1...12_288).contains(attestation.count) else { return nil }
      let body = ["proof": proof, "keyId": keyID, "attestation": attestation.base64EncodedString()]
      guard let data = try? JSONEncoder().encode(body) else { return nil }
      return String(decoding: data, as: UTF8.self)
    }
  }

  // Only the serial owner may start, complete or cancel a proof. Never
  // publish an attestation that outlived its opt-in or its local PK token.
  func consume(_ nonce: String) -> Binding? {
    guard !consumed, reply != nil, .now < deadline, RingRegistration.hex(nonce) else { return nil }
    consumed = true
    return Binding(route: route, token: token, nonce: nonce)
  }

  func finish(_ value: String?) {
    let respond = reply
    reply = nil
    operation?.cancel()
    operation = nil
    respond?(consumed && .now < deadline ? value : nil)
  }

  #if os(iOS)
  static var supported: Bool {
    #if PEPPER_PINNED_RING_ENROLLMENT
    return true
    #else
    return DCAppAttestService.shared.isSupported
    #endif
  }

  func attest(_ binding: Binding, completion: @escaping (String?) -> Void) {
    #if PEPPER_PINNED_RING_ENROLLMENT
    // A separate, explicitly pinned build only. Never downgrade after failure.
    completion(binding.proof)
    #else
    let deadline = deadline
    operation = Task {
      let service = DCAppAttestService.shared
      do {
        guard !Task.isCancelled, .now < deadline, service.isSupported else { completion(nil); return }
        // The gateway verifies this key only for this enrollment. Renewals
        // use the existing grant and never generate or attest another key.
        let key = try await service.generateKey()
        try Task.checkCancellation()
        guard .now < deadline else { completion(nil); return }
        let data: Data
        do {
          data = try await service.attestKey(key, clientDataHash: binding.hash)
        } catch let error as DCError where error.code == .serverUnavailable {
          // Apple requires a retry to use the exact same key and hash.
          try await Task.sleep(for: .seconds(2))
          guard .now < deadline else { completion(nil); return }
          data = try await service.attestKey(key, clientDataHash: binding.hash)
        }
        try Task.checkCancellation()
        completion(binding.encode(keyID: key, attestation: data))
      } catch {
        completion(nil)
      }
    }
    #endif
  }
  #endif
}
