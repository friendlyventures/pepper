// Shared by the Expo and React Native macOS adapters. Keep the bytes passed to
// the Rust URL parser identical to the input, including at the C string boundary.
struct LinkPreview {
  private let href: String

  init?(_ href: String) {
    guard href.utf8.count <= 2048, !href.utf8.contains(0) else { return nil }
    self.href = href
  }

  var eligible: Bool { pepper_link_eligible(href) }

  func fetch() -> String? {
    guard let json = pepper_link_preview(href) else { return nil }
    defer { pepper_iroh_free(json) }
    return String(cString: json)
  }
}
