import AppKit
import Sparkle
import SwiftUI

// Sparkle owns feed validation, deltas and installation on quit. The title
// bar also offers an immediate restart once a background update is staged.
@MainActor
final class PepperUpdater: NSObject, SPUUserDriver, SPUUpdaterDelegate, NSMenuItemValidation, ObservableObject {
    static let shared = PepperUpdater()

    @Published private var node: String?
    @Published private var ordering = false
    @Published private var orderError: String?
    @Published private var status: String?
    private var offerTitle: String?
    private var critical = false
    private var pendingOffer: String?
    private var confirmation: NSAlert?
    private var action: (() -> Void)?
    private var cancellable = false
    private var installing = false
    private var stagedOnQuit = false
    private var discoveryTimer: Timer?
    private var lastProbe = ContinuousClock.now
    private var discoveredBuild: String?
    private var lastStaging: (build: String, time: ContinuousClock.Instant)?
    private var expected: UInt64 = 0
    private var received: UInt64 = 0
    private let standard = SPUStandardUserDriver(hostBundle: .main, delegate: nil)
    private weak var window: NSWindow?
    var blocked = false

    private lazy var updater: SPUUpdater? = {
        // Unsigned development builds must never replace themselves.
        guard let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String,
              Data(base64Encoded: key)?.count == 32 else { return nil }
        return SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: self)
    }()

    func addMenuItem(to menu: NSMenu) {
        guard updater != nil else { return }
        menu.addItem(withTitle: "Check for Updates…", action: #selector(check), keyEquivalent: "").target = self
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        !ordering && updater?.canCheckForUpdates == true
    }

    @objc private func check() {
        window?.makeKeyAndOrderFront(nil)
        updater?.checkForUpdates()
    }

    func start(in window: NSWindow) {
        self.window = window
        let accessory = NSTitlebarAccessoryViewController()
        accessory.layoutAttribute = .right
        let height = window.frame.height - window.contentLayoutRect.maxY
        accessory.view = HostingView(rootView: Pill(model: self, height: height))
        window.addTitlebarAccessoryViewController(accessory)
        accessory.view.translatesAutoresizingMaskIntoConstraints = false
        guard let updater else { return }
        do {
            try updater.start()
            if updater.automaticallyChecksForUpdates { updater.checkForUpdatesInBackground() }
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(resumeDiscovery), name: NSApplication.didBecomeActiveNotification, object: NSApp)
            center.addObserver(self, selector: #selector(pauseDiscovery), name: NSApplication.didResignActiveNotification, object: NSApp)
            let workspace = NSWorkspace.shared.notificationCenter
            workspace.addObserver(self, selector: #selector(resumeDiscovery), name: NSWorkspace.didWakeNotification, object: nil)
            workspace.addObserver(self, selector: #selector(pauseDiscovery), name: NSWorkspace.willSleepNotification, object: nil)
            resumeDiscovery()
        } catch {
            NSLog("Could not start Sparkle: %@", error.localizedDescription)
        }
    }

    // Pages can cache the upstream XML longer than our foreground cadence.
    // Use the download proxy's refresh key, shared across clients each minute.
    func feedURLString(for updater: SPUUpdater) -> String? {
        guard let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String,
              let url = URL(string: feed) else { return nil }
        let minute = UInt64(Date().timeIntervalSince1970 / 60)
        return url.appending(queryItems: [URLQueryItem(name: "refresh", value: String(format: "%016llx", minute))]).absoluteString
    }

    @objc private func pauseDiscovery() {
        discoveryTimer?.invalidate()
        discoveryTimer = nil
    }

    @objc private func resumeDiscovery() {
        guard NSApp.isActive, discoveryTimer == nil else { return }
        let timer = Timer.scheduledTimer(timeInterval: 120, target: self, selector: #selector(probe), userInfo: nil, repeats: true)
        timer.tolerance = 10
        discoveryTimer = timer
        probe()
    }

    private var canDiscover: Bool {
        NSApp.isActive && !ordering && status == nil && updater?.automaticallyChecksForUpdates == true
            && updater?.sessionInProgress == false
    }

    @objc private func probe() {
        guard canDiscover, lastProbe.duration(to: .now) >= .seconds(20) else { return }
        lastProbe = .now
        // Sparkle checks the signed appcast and compatibility without downloading a binary.
        updater?.checkForUpdateInformation()
    }

    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
        discoveredBuild = item.versionString
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        guard updateCheck != .updateInformation || error != nil else { return }
        if updateCheck != .updateInformation, let build = discoveredBuild {
            lastStaging = (build, .now)
        }
        discoveredBuild = nil
    }

    func updater(_ updater: SPUUpdater, willScheduleUpdateCheckAfterDelay delay: TimeInterval) {
        // Sparkle still has a session in progress in didFinishUpdateCycle.
        // Its scheduling callback comes after teardown. Only a successful probe
        // leaves a build here for Sparkle's regular download and staging path.
        guard let build = discoveredBuild else { return }
        discoveredBuild = nil
        DispatchQueue.main.async { [weak self] in
            guard let self, self.canDiscover else { return }
            // Avoid retrying a failed binary download on every feed probe.
            if let last = self.lastStaging, last.build == build, last.time.duration(to: .now) < .seconds(1800) { return }
            self.lastStaging = (build, .now)
            updater.checkForUpdatesInBackground()
        }
    }

    private final class HostingView: NSHostingView<Pill> {
        override var mouseDownCanMoveWindow: Bool { false }
    }

    private struct Pill: View {
        @ObservedObject var model: PepperUpdater
        let height: CGFloat
        var body: some View {
            if model.status != nil || model.node != nil || model.ordering {
                Button(action: model.choose) {
                    HStack(spacing: 4) {
                        Image(systemName: model.symbol)
                        Text(model.label).monospacedDigit().lineLimit(1)
                    }
                    .font(.system(size: 11, weight: .semibold))
                    .padding(.horizontal, 8)
                    .frame(height: 20)
                    .foregroundStyle(.white)
                    .background(Color.accentColor, in: Capsule())
                    .contentShape(Capsule())
                }
                .fixedSize()
                .frame(height: height)
                .buttonStyle(.plain)
                .disabled(!model.ordering && model.action == nil && (model.status != nil || model.node == nil))
                .padding(.trailing, 9)
                .help(model.hint)
                .accessibilityLabel(model.hint)
            }
        }
    }

    private var nodeFirst: Bool {
        node != nil && offerTitle != nil && orderError == nil && !critical
    }

    private var label: String {
        if ordering { return "Updating node…" }
        return status ?? "Node update"
    }

    private var symbol: String {
        if ordering { return "arrow.triangle.2.circlepath" }
        if cancellable { return "xmark.circle.fill" }
        if status == nil { return "server.rack" }
        return installing ? "arrow.triangle.2.circlepath" : "arrow.down.circle.fill"
    }

    private var hint: String {
        if ordering { return (node ?? label) + " Show node update progress" }
        if nodeFirst { return "Update your node, then update and restart Pepper" }
        if cancellable { return "Cancel update" }
        if let orderError, offerTitle != nil { return orderError + " Update Pepper only." }
        if let offerTitle { return offerTitle + " and restart Pepper" }
        return status ?? node ?? label
    }

    private func choose() {
        guard confirmation == nil else { return }
        if ordering {
            MacWindow.command("nodeUpdates")
            return
        }
        if nodeFirst {
            let token = pendingOffer ?? UUID().uuidString
            pendingOffer = token
            MacWindow.command("nodeFirst:" + token)
        } else if status != nil {
            action?()
        } else if node != nil {
            MacWindow.command("nodeUpdates")
        }
    }

    func setNodeUpdate(_ title: String, ordering: Bool, error: String) {
        node = title.isEmpty ? nil : title
        self.ordering = ordering
        orderError = error.isEmpty ? nil : error
        if !error.isEmpty { pendingOffer = nil }
    }

    // Never carry a Sparkle closure across a release change. A delayed reply
    // may only trigger the offer the user selected in this session.
    func finishNodeUpdate(_ token: String) {
        if token.isEmpty { pendingOffer = nil; return }
        guard token == pendingOffer else { return }
        pendingOffer = nil
        ordering = false
        guard offerTitle != nil, window?.isKeyWindow == true, NSApp.isActive else { return }
        action?()
    }

    private func present(_ text: String?, offerTitle: String? = nil, cancellable: Bool = false, action: (() -> Void)? = nil) {
        if let alert = confirmation {
            confirmation = nil
            alert.window.sheetParent?.endSheet(alert.window, returnCode: .cancel)
        }
        pendingOffer = nil
        self.offerTitle = offerTitle
        self.action = action
        self.cancellable = cancellable
        status = text
    }

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        standard.show(request, reply: reply)
    }

    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        present("Checking…", cancellable: true, action: cancellation)
    }

    func showUpdateFound(with item: SUAppcastItem, state: SPUUserUpdateState,
                         reply: @escaping (SPUUserUpdateChoice) -> Void) {
        guard !item.isInformationOnlyUpdate else {
            standard.showUpdateFound(with: item, state: state, reply: reply)
            return
        }
        critical = item.isCriticalUpdate
        // Only a previously staged installation can quit immediately. For
        // a new download check the current draft when Sparkle calls showReady.
        offer("Update to " + item.displayVersionString, restarts: state.stage == .installing) { reply(.install) }
    }

    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem,
                 immediateInstallationBlock install: @escaping () -> Void) -> Bool {
        // Taking the immediate handler leaves Sparkle's install-on-quit
        // scheduled. Only the title-bar action may request a relaunch.
        stagedOnQuit = true
        critical = item.isCriticalUpdate
        offer("Update to " + item.displayVersionString, install: install)
        return true
    }

    func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
        // The silent driver has no user-driver dismissal callback.
        if stagedOnQuit { dismissUpdateInstallation() }
    }

    private func offer(_ label: String, restarts: Bool = true, install: @escaping () -> Void) {
        installing = false
        present("Update", offerTitle: label) { [weak self] in
            guard let self, let window = self.window, window.isKeyWindow, NSApp.isActive,
                  !self.ordering, self.confirmation == nil, window.attachedSheet == nil else { return }
            guard restarts && self.blocked else { return self.begin(install) }
            let alert = NSAlert()
            alert.window.appearance = window.effectiveAppearance
            alert.messageText = "Update Pepper?"
            alert.informativeText = "You may lose unsent changes."
            alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            let confirm = alert.addButton(withTitle: "Update anyway")
            confirm.hasDestructiveAction = true
            confirm.keyEquivalent = ""
            self.confirmation = alert
            alert.beginSheetModal(for: window) { [weak self, weak alert, weak window] response in
                // AppKit calls the completion before returning key status to the parent.
                DispatchQueue.main.async {
                    // A replacement offer or aborted installation invalidates the sheet.
                    guard let self, let alert, self.confirmation === alert else { return }
                    self.confirmation = nil
                    guard response == .alertSecondButtonReturn, let window, self.window === window,
                          window.isKeyWindow, NSApp.isActive, !self.ordering, !self.nodeFirst else { return }
                    self.begin(install)
                }
            }
        }
    }

    private func begin(_ install: () -> Void) {
        installing = true
        present("Updating…")
        install()
    }

    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        expected = 0
        received = 0
        present("Downloading…", cancellable: true, action: cancellation)
    }

    func showDownloadDidReceiveExpectedContentLength(_ length: UInt64) { expected = length }

    func showDownloadDidReceiveData(ofLength length: UInt64) {
        // A queued progress callback can arrive after Sparkle dismisses a
        // cancelled download. Never let it resurrect the title bar button.
        guard installing && cancellable else { return }
        received += length
        guard expected > 0 else { return }
        let value = min(100, Int(100 * Double(received) / Double(expected)))
        let label = "Updating \(value)%"
        if status != label { status = label }
    }

    func showDownloadDidStartExtractingUpdate() { present("Preparing…") }
    func showExtractionReceivedProgress(_ progress: Double) {}

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        let requested = installing
        offer("Update") { reply(.install) }
        if requested && !ordering && !nodeFirst { action?() }
    }

    func showInstallingUpdate(withApplicationTerminated terminated: Bool,
                              retryTerminatingApplication retry: @escaping () -> Void) {
        present("Restarting…", action: terminated ? nil : retry)
    }

    func showUpdateInFocus() { window?.makeKeyAndOrderFront(nil) }
    func showUpdateReleaseNotes(with data: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: Error) {}

    func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        standard.showUpdateNotFoundWithError(error, acknowledgement: acknowledgement)
    }

    func showUpdaterError(_ error: Error, acknowledgement: @escaping () -> Void) {
        standard.showUpdaterError(error, acknowledgement: acknowledgement)
    }

    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        acknowledgement()
    }

    func dismissUpdateInstallation() {
        critical = false
        stagedOnQuit = false
        installing = false
        present(nil)
        standard.dismissUpdateInstallation()
    }
}
