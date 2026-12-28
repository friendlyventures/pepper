import CryptoKit
import Foundation
import WebKit

func tlsTrust(_ trust: SecTrust) {
  // ruleid: pepper.swift.tls-trust-override
  _ = URLCredential(trust: trust)
  // ok: pepper.swift.tls-trust-override
  _ = URLCredential(user: "u", password: "", persistence: .none)
}

func dynamicScript(_ webView: WKWebView, code: String) {
  // ruleid: pepper.swift.dynamic-webview-script
  webView.evaluateJavaScript(code)
  // ruleid: pepper.swift.dynamic-webview-script
  webView.evaluateJavaScript("window.name = \(code)")
  // ok: pepper.swift.dynamic-webview-script
  webView.evaluateJavaScript("document.title")
}

func bridge(_ controller: WKUserContentController, handler: WKScriptMessageHandler) {
  // ruleid: pepper.swift.webview-message-bridge
  controller.add(handler, name: "pepper")
  // ok: pepper.swift.webview-message-bridge
  controller.removeScriptMessageHandler(forName: "pepper")
}

func storage(_ value: String) {
  // ruleid: pepper.swift.sensitive-userdefaults
  UserDefaults.standard.set(value, forKey: "accessToken")
  // ok: pepper.swift.sensitive-userdefaults
  UserDefaults.standard.set(value, forKey: "appearance")
}

func diagnostics(_ accessToken: String, count: Int) {
  // ruleid: pepper.swift.sensitive-logging
  print(accessToken)
  // ok: pepper.swift.sensitive-logging
  print(count)
}

func digest(_ data: Data) {
  // ruleid: pepper.swift.weak-crypto
  _ = Insecure.SHA1.hash(data: data)
  // ok: pepper.swift.weak-crypto
  _ = SHA256.hash(data: data)
}

func accessibility() {
  // ruleid: pepper.swift.always-accessible-keychain
  _ = kSecAttrAccessibleAlways
  // ok: pepper.swift.always-accessible-keychain
  _ = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
}
