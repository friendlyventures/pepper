import AppIntents
internal import PepperActions

// Siri asks for a name. Match it only in the unlocked Pepper session, without
// donating a directory of chat names or placing calls from an intent.
struct PepperOpenChatIntent: AppIntent {
  static let title: LocalizedStringResource = "Open Chat"
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true
  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  @Parameter(title: "Chat", requestValueDialog: "Which chat?")
  var recipient: String

  static var parameterSummary: some ParameterSummary { Summary("Open \(\.$recipient)") }

  @MainActor
  func perform() async throws -> some IntentResult {
    try Task.checkCancellation()
    try AssistantInbox.shared.submit(.open, recipient: recipient)
    return .result()
  }
}

struct PepperWriteMessageIntent: AppIntent {
  static let title: LocalizedStringResource = "Compose Message"
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true
  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  @Parameter(title: "Recipient", requestValueDialog: "Who would you like to message?")
  var recipient: String
  @Parameter(title: "Message", requestValueDialog: "What would you like to say?")
  var text: String

  static var parameterSummary: some ParameterSummary {
    Summary("Draft \(\.$text) for \(\.$recipient)")
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    try Task.checkCancellation()
    try AssistantInbox.shared.submit(.message, recipient: recipient, text: text)
    return .result(dialog: "Review your message in Pepper before sending.")
  }
}

struct PepperVoiceCallIntent: AppIntent {
  static let title: LocalizedStringResource = "Start Voice Call"
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true
  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  @Parameter(title: "Contact", requestValueDialog: "Who would you like to call?")
  var recipient: String

  static var parameterSummary: some ParameterSummary { Summary("Voice call \(\.$recipient)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    try Task.checkCancellation()
    try AssistantInbox.shared.submit(.voice, recipient: recipient)
    return .result(dialog: "Confirm the call in Pepper.")
  }
}

struct PepperVideoCallIntent: AppIntent {
  static let title: LocalizedStringResource = "Start Video Call"
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true
  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  @Parameter(title: "Contact", requestValueDialog: "Who would you like to video call?")
  var recipient: String

  static var parameterSummary: some ParameterSummary { Summary("Video call \(\.$recipient)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    try Task.checkCancellation()
    try AssistantInbox.shared.submit(.video, recipient: recipient)
    return .result(dialog: "Confirm the call in Pepper.")
  }
}

struct PepperShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: PepperOpenChatIntent(),
      phrases: ["Open a chat in \(.applicationName)", "Open a \(.applicationName) chat"],
      shortTitle: "Open Chat", systemImageName: "bubble.left"
    )
    AppShortcut(
      intent: PepperWriteMessageIntent(),
      phrases: ["Write a message in \(.applicationName)", "Compose a \(.applicationName) message"],
      shortTitle: "Compose Message", systemImageName: "square.and.pencil"
    )
    AppShortcut(
      intent: PepperVoiceCallIntent(),
      phrases: ["Make a voice call in \(.applicationName)", "Start a \(.applicationName) voice call"],
      shortTitle: "Voice Call", systemImageName: "phone"
    )
    AppShortcut(
      intent: PepperVideoCallIntent(),
      phrases: ["Make a video call in \(.applicationName)", "Start a \(.applicationName) video call"],
      shortTitle: "Video Call", systemImageName: "video"
    )
  }
}
