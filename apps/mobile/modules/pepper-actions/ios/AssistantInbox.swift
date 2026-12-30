import Foundation

/// Single-use handoff from the app's foreground intents. Never put dictated text
/// in a deep link, app group or preferences, even on a cold start.
@MainActor
public final class AssistantInbox {
  public static let shared = AssistantInbox()
  public enum Action: String { case open, message, voice, video }

  private var pending: (values: [String: String], expires: ContinuousClock.Instant)?
  var notify: (() -> Void)?

  private struct MessageTooLong: LocalizedError {
    var errorDescription: String? { "That message is too long. Try a shorter message." }
  }

  public func submit(_ action: Action, recipient: String, text: String? = nil) throws {
    pending = nil
    // A truncated name could accidentally match an entirely different person.
    let name = recipient.utf16.count <= 256 ? recipient : ""
    var values = ["action": action.rawValue, "recipient": name]
    if action == .message, let text {
      guard text.utf8.count <= 4_000 else { throw MessageTooLong() }
      values["text"] = text
    }
    let deadline = ContinuousClock.now.advanced(by: .seconds(60))
    pending = (values, deadline)
    Task { [weak self] in
      try? await Task.sleep(until: deadline, clock: .continuous)
      if self?.pending?.expires == deadline { self?.pending = nil }
    }
    notify?()
  }

  func take(at now: ContinuousClock.Instant = .now) -> [String: String]? {
    defer { pending = nil }
    guard let pending, now < pending.expires else { return nil }
    return pending.values
  }
}
