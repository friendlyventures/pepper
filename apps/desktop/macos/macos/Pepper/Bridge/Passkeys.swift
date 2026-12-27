import AppKit
import AuthenticationServices

@objc(PepperPasskeys)
final class PepperPasskeys: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  // The shared client checks this synchronously before finishing registration or recovery.
  @objc(accountId:handle:)
  func accountId(_ nodeID: String, handle: String) -> String? {
    guard handle.utf8.count == 86 else { return nil }
    return Data(base64URL: handle)?.accountID(for: nodeID)
  }

  @objc(create:options:resolve:reject:)
  func create(_ nodeID: String, options: String,
              resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    begin(.create, nodeID, options, resolve, reject)
  }

  @objc(get:options:resolve:reject:)
  func get(_ nodeID: String, options: String,
           resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    begin(.get, nodeID, options, resolve, reject)
  }

  // ASAuthorizationController keeps only weak references to its delegates.
  @MainActor private var active: PasskeySession?

  private func begin(_ action: PasskeyAction, _ nodeID: String, _ options: String,
                     _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { [self] in
      guard self.active == nil else {
        reject("ERR_PASSKEY_BUSY", "Another passkey request is in progress.", nil)
        return
      }
      guard let request = action.request(nodeID, options) else {
        reject("ERR_PASSKEY_INVALID", "Invalid passkey request.", nil)
        return
      }
      guard NSApp.isActive, let window = NSApp.keyWindow ?? NSApp.mainWindow else {
        reject("ERR_PASSKEY_UNAVAILABLE", "Return to the app and try again.", nil)
        return
      }
      let session = PasskeySession(action, nodeID, window, resolve, reject) { [weak self] in
        self?.active = nil
      }
      self.active = session
      session.perform(request)
    }
  }

  @objc func invalidate() {
    DispatchQueue.main.async {
      self.active?.cancel()
      self.active = nil
    }
  }
}

enum PasskeyAction {
  case create, get

  private struct Options: Decodable {
    struct Party: Decodable { let id: String }
    struct User: Decodable { let id, name, displayName: String }
    struct Algorithm: Decodable { let type: String; let alg: Int }
    struct Descriptor: Decodable { let id: String }
    let challenge: String
    let rp: Party?
    let rpId: String?
    let user: User?
    let pubKeyCredParams: [Algorithm]?
    let allowCredentials: [Descriptor]?
    let excludeCredentials: [Descriptor]?
  }

  func request(_ nodeID: String, _ raw: String) -> ASAuthorizationRequest? {
    let relyingParty = "peppermessenger.com"
    guard nodeID.utf8.count == 64,
          nodeID.allSatisfy({ $0.isASCII && $0.isHexDigit && !$0.isUppercase }),
          raw.utf8.count <= 32_768,
          let options = try? JSONDecoder().decode(Options.self, from: Data(raw.utf8)),
          let challenge = Data(base64URL: options.challenge), challenge.count >= 16 else {
      return nil
    }
    let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: relyingParty)
    switch self {
    case .create:
      guard options.rp?.id == relyingParty, let user = options.user, !user.name.isEmpty,
            options.pubKeyCredParams?.contains(where: { $0.type == "public-key" && $0.alg == -7 }) == true,
            options.excludeCredentials?.isEmpty != false,
            let handle = Data(base64URL: user.id), handle.accountID(for: nodeID) != nil else {
        return nil
      }
      let request = provider.createCredentialRegistrationRequest(
        challenge: challenge, name: user.name, userID: handle
      )
      request.displayName = user.displayName
      request.userVerificationPreference = .required
      request.attestationPreference = .none
      return request
    case .get:
      guard options.rpId == relyingParty, options.allowCredentials?.isEmpty != false else {
        return nil
      }
      let request = provider.createCredentialAssertionRequest(challenge: challenge)
      request.userVerificationPreference = .required
      return request
    }
  }
}

@MainActor
private final class PasskeySession: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding {
  private let action: PasskeyAction
  private let nodeID: String
  private let window: NSWindow
  private let resolve: RCTPromiseResolveBlock
  private let reject: RCTPromiseRejectBlock
  private let finished: () -> Void
  private var controller: ASAuthorizationController?

  init(_ action: PasskeyAction, _ nodeID: String, _ window: NSWindow,
       _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
       finished: @escaping () -> Void) {
    self.action = action
    self.nodeID = nodeID
    self.window = window
    self.resolve = resolve
    self.reject = reject
    self.finished = finished
  }

  func perform(_ request: ASAuthorizationRequest) {
    let controller = ASAuthorizationController(authorizationRequests: [request])
    self.controller = controller
    controller.delegate = self
    controller.presentationContextProvider = self
    controller.performRequests()
  }

  func cancel() {
    controller?.delegate = nil
    controller?.cancel()
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    window
  }

  func authorizationController(controller: ASAuthorizationController,
                               didCompleteWithAuthorization result: ASAuthorization) {
    defer { finished() }
    switch (action, result.credential) {
    case (.create, let registration as ASAuthorizationPlatformPublicKeyCredentialRegistration):
      guard let attestation = registration.rawAttestationObject else {
        reject("ERR_PASSKEY_UNAVAILABLE", "Incomplete passkey registration.", nil)
        return
      }
      complete(registration, ["attestationObject": attestation.base64URL])
    case (.get, let assertion as ASAuthorizationPlatformPublicKeyCredentialAssertion):
      // Every node shares the relying party. Never send one node another's assertion.
      guard assertion.userID.accountID(for: nodeID) != nil else {
        reject("ERR_PASSKEY_NODE", "Choose a passkey for this node.", nil)
        return
      }
      complete(assertion, [
        "authenticatorData": assertion.rawAuthenticatorData.base64URL,
        "signature": assertion.signature.base64URL,
        "userHandle": assertion.userID.base64URL
      ])
    default:
      reject("ERR_PASSKEY_UNAVAILABLE", "Unexpected credential.", nil)
    }
  }

  private func complete(_ credential: ASPublicKeyCredential, _ fields: [String: String]) {
    var response = fields
    response["clientDataJSON"] = credential.rawClientDataJSON.base64URL
    let id = credential.credentialID.base64URL
    let json: [String: Any] = [
      "id": id, "rawId": id, "type": "public-key", "response": response,
      "clientExtensionResults": [String: String]()
    ]
    resolve(json)
  }

  func authorizationController(controller: ASAuthorizationController,
                               didCompleteWithError error: Error) {
    defer { finished() }
    if (error as? ASAuthorizationError)?.code == .canceled {
      reject("ERR_PASSKEY_CANCELLED", "Passkey request canceled.", nil)
    } else {
      reject("ERR_PASSKEY_UNAVAILABLE", "Unable to complete the passkey request.", nil)
    }
  }
}
