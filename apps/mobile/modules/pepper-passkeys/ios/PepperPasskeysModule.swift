import AuthenticationServices
import ExpoModulesCore
import UIKit

private let relyingParty = "peppermessenger.com"

public final class PepperPasskeysModule: Module {
  @MainActor private var active: PasskeySession?

  public func definition() -> ModuleDefinition {
    Name("PepperPasskeys")

    Function("accountId") { (nodeID: String, handle: String) -> String? in
      Data(base64URL: handle)?.accountID(for: nodeID)
    }

    AsyncFunction("create") { (nodeID: String, options: String, promise: Promise) in
      Task { @MainActor in
        self.begin(.create, nodeID, options, promise)
      }
    }

    AsyncFunction("get") { (nodeID: String, options: String, promise: Promise) in
      Task { @MainActor in
        self.begin(.get, nodeID, options, promise)
      }
    }

    OnDestroy {
      Task { @MainActor in self.active?.cancel() }
    }
  }

  @MainActor
  private func begin(_ action: Action, _ nodeID: String, _ raw: String, _ promise: Promise) {
    guard active == nil else {
      promise.reject("ERR_PASSKEY_BUSY", "Another passkey request is in progress.")
      return
    }
    guard UIApplication.shared.applicationState == .active, let window = Utilities.keyWindow() else {
      promise.reject("ERR_PASSKEY_UNAVAILABLE", "Return to the app and try again.")
      return
    }
    guard let request = action.request(nodeID, raw) else {
      promise.reject("ERR_PASSKEY_INVALID", "Invalid passkey request.")
      return
    }

    // ASAuthorizationController holds its delegates weakly.
    let session = PasskeySession(action, nodeID, window, promise) { [weak self] in
      self?.active = nil
    }
    active = session
    session.perform(request)
  }
}

private enum Action {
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
    guard nodeID.utf8.count == 64, raw.utf8.count <= 32_768,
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
      // Let the user pick a discoverable credential in their chosen manager.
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
  private let action: Action
  private let nodeID: String
  private let window: UIWindow
  private let promise: Promise
  private let finished: () -> Void
  private var controller: ASAuthorizationController?

  init(_ action: Action, _ nodeID: String, _ window: UIWindow, _ promise: Promise,
       finished: @escaping () -> Void) {
    self.action = action
    self.nodeID = nodeID
    self.window = window
    self.promise = promise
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
        promise.reject("ERR_PASSKEY_UNAVAILABLE", "Incomplete passkey registration.")
        return
      }
      resolve(registration, ["attestationObject": attestation.base64URL])
    case (.get, let assertion as ASAuthorizationPlatformPublicKeyCredentialAssertion):
      guard assertion.userID.accountID(for: nodeID) != nil else {
        promise.reject("ERR_PASSKEY_NODE", "Choose a passkey for this node.")
        return
      }
      resolve(assertion, [
        "authenticatorData": assertion.rawAuthenticatorData.base64URL,
        "signature": assertion.signature.base64URL,
        "userHandle": assertion.userID.base64URL
      ])
    default:
      promise.reject("ERR_PASSKEY_UNAVAILABLE", "Unexpected credential.")
    }
  }

  private func resolve(_ credential: ASPublicKeyCredential, _ fields: [String: String]) {
    var response = fields
    response["clientDataJSON"] = credential.rawClientDataJSON.base64URL
    let id = credential.credentialID.base64URL
    let json: [String: Any] = [
      "id": id, "rawId": id, "type": "public-key", "response": response,
      "clientExtensionResults": [String: String]()
    ]
    promise.resolve(json)
  }

  func authorizationController(controller: ASAuthorizationController,
                               didCompleteWithError error: Error) {
    defer { finished() }
    if (error as? ASAuthorizationError)?.code == .canceled {
      promise.reject("ERR_PASSKEY_CANCELLED", "Passkey request canceled.")
    } else {
      promise.reject("ERR_PASSKEY_UNAVAILABLE", "Unable to complete the passkey request.")
    }
  }
}
