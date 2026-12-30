import Foundation

// swiftc ios/AssistantInbox.swift tests/AssistantInboxTest.swift -o /tmp/inbox-test
@main
struct AssistantInboxTest {
  @MainActor
  static func main() throws {
    let inbox = AssistantInbox()
    try inbox.submit(.message, recipient: "A", text: "Old draft")
    try inbox.submit(.voice, recipient: "B")
    precondition(inbox.take() == ["action": "voice", "recipient": "B"])
    precondition(inbox.take() == nil)

    var event: [String: String]?
    inbox.notify = { event = inbox.take() }
    let text = String(repeating: "🍎", count: 1_000)
    try inbox.submit(.message, recipient: "C", text: text)
    precondition(event == ["action": "message", "recipient": "C", "text": text])
    try inbox.submit(.video, recipient: String(repeating: "🍎", count: 129))
    precondition(event == ["action": "video", "recipient": ""])

    inbox.notify = nil
    try inbox.submit(.open, recipient: "D")
    precondition(inbox.take(at: .now.advanced(by: .seconds(61))) == nil)
    try inbox.submit(.open, recipient: "E")
    do {
      try inbox.submit(.message, recipient: "F", text: text + "!")
      preconditionFailure("An oversized message must not be truncated or queued")
    } catch {
      precondition(inbox.take() == nil)
    }
  }
}
