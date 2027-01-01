import AVFoundation
import ExpoModulesCore
import Photos
import UIKit
import UniformTypeIdentifiers
import VideoToolbox

public final class PepperActionsModule: Module {
  private let downloads = DocumentDownloads()
  private let selectionShare = SelectionShare()
  private let documents = DocumentFiles()
  private let preview = DocumentPreview()
  private let browser = InAppBrowser()
  private let voice = VoiceMessages()
  private var pastes = [Int: ImagePaste]()

  public func definition() -> ModuleDefinition {
    Name("PepperActions")
    Constant("maxPlayableVideoBytes") { Double(DraftVideo.movieLimit) }
    AsyncFunction("canPlayHdrVideo") { (_: Int, _: Int) -> Bool in
      // Recheck for every viewing. HDR eligibility follows the active display.
      AVPlayer.eligibleForHDRPlayback && VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)
    }
    Function("uses24HourClock") {
      let cycle = Locale.autoupdatingCurrent.hourCycle
      return cycle == .zeroToTwentyThree || cycle == .oneToTwentyFour
    }
    Events("onImagePaste", "onTextPaste", "onVoiceEnd", "onRecordingInterrupted", "onAssistantRequest")
    AsyncFunction("takeAssistantRequest") { [weak self] () -> [String: String]? in
      MainActor.assumeIsolated {
        // Subscribe and drain atomically so a shortcut arriving during JS
        // startup cannot fall between reading the inbox and observing it.
        AssistantInbox.shared.notify = { [weak self] in self?.sendEvent("onAssistantRequest", [:]) }
        return AssistantInbox.shared.take()
      }
    }.runOnQueue(.main)
    AsyncFunction("exportDraftMedia") { (id: String, options: [String: Any]) async throws -> [String: Any] in
      try await DraftMedia.shared.export(id, options: options)
    }
    AsyncFunction("prepareOriginalFile") { (id: String) async throws -> [String: Any] in
      try await DraftMedia.shared.export(id, options: nil)
    }
    AsyncFunction("releaseDraftMedia") { (id: String) async in await DraftMedia.shared.release(id) }
    AsyncFunction("cancelDraftExport") { (id: String) async in await DraftMedia.shared.cancel(id) }
    AsyncFunction("pickFile") { (promise: Promise) in
      self.documents.present(from: self.appContext?.utilities?.currentViewController(), promise: promise)
    }.runOnQueue(.main)
    AsyncFunction("pickOriginal") { (promise: Promise) in
      self.documents.present(from: self.appContext?.utilities?.currentViewController(), originals: true, promise: promise)
    }.runOnQueue(.main)
    AsyncFunction("readLarge") { (id: String, offset: Double, length: Double) in
      try OriginalDocuments.read(id, offset: offset, length: length)
    }
    AsyncFunction("releaseLarge") { (id: String) in try OriginalDocuments.release(id) }
    AsyncFunction("pruneLarge") { (keep: [String]) in try OriginalDocuments.prune(keep) }
    AsyncFunction("beginLarge") { (name: String, size: Double) in try self.downloads.begin(name, size: size) }
    AsyncFunction("writeLarge") { (id: String, offset: Double, data: String) in
      try self.downloads.write(id, offset: offset, data: data)
    }
    AsyncFunction("finishLarge") { (id: String, promise: Promise) in
      let url = try self.downloads.finish(id)
      DispatchQueue.main.async {
        self.documents.present(from: self.appContext?.utilities?.currentViewController(), completed: url, promise: promise)
      }
    }
    AsyncFunction("abortLarge") { (id: String) in self.downloads.abort(id) }
    AsyncFunction("beginSelectionShare") { try self.selectionShare.begin() }
    AsyncFunction("writeSelectionShare") { (id: String, name: String, _: String, base64: String, offset: Double, size: Double) in
      try self.selectionShare.write(id, name: name, base64: base64, offset: offset, size: size)
    }
    AsyncFunction("abortSelectionShare") { (id: String) in self.selectionShare.abort(id) }
    AsyncFunction("presentSelectionShare") { (id: String, text: String, promise: Promise) in
      try MainActor.assumeIsolated {
        try self.selectionShare.present(id, text: text, from: self.appContext?.utilities?.currentViewController()) { error in
          if error != nil { promise.reject("ERR_SHARE", "Couldn’t share the selection.") }
          else { promise.resolve(nil) }
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("previewDocument") { (name: String, base64: String, promise: Promise) in
      guard let file = PreviewFile(name: name, base64: base64) else {
        promise.resolve(false)
        return
      }
      DispatchQueue.main.async {
        promise.resolve(self.preview.present(file, from: self.appContext?.utilities?.currentViewController()))
      }
    }
    AsyncFunction("openInAppBrowser") { (url: String, promise: Promise) in
      MainActor.assumeIsolated {
        self.browser.open(url, from: self.appContext?.utilities?.currentViewController()) { opened in
          if opened { promise.resolve(true) }
          else { promise.reject("ERR_BROWSER", "Can’t open this link right now.") }
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("saveAttachment") { (name: String, jpeg: String, promise: Promise) in
      guard let data = Data(base64Encoded: jpeg) else {
        promise.reject("ERR_DOCUMENT", "File unavailable")
        return
      }
      DispatchQueue.main.async {
        self.documents.present(from: self.appContext?.utilities?.currentViewController(),
                               export: (name, data), promise: promise)
      }
    }
    AsyncFunction("requestMicrophone") { (promise: Promise) in
      if #available(iOS 17.0, *) {
        AVAudioApplication.requestRecordPermission { allowed in promise.resolve(allowed) }
      } else {
        AVAudioSession.sharedInstance().requestRecordPermission { allowed in promise.resolve(allowed) }
      }
    }
    AsyncFunction("startVoice") {
      guard UIApplication.shared.applicationState != .background else { throw CocoaError(.userCancelled) }
      let id = UUID().uuidString
      try self.voice.start { [weak self] in self?.sendEvent("onRecordingInterrupted", ["id": id]) }
      return id
    }.runOnQueue(.main)
    AsyncFunction("stopVoice") { (promise: Promise) in
      self.voice.finish { result in
        if let result { promise.resolve(result) }
        else { promise.reject("ERR_VOICE", "Recording unavailable") }
      }
    }.runOnQueue(.main)
    AsyncFunction("cancelVoice") { self.voice.cancel() }.runOnQueue(.main)
    AsyncFunction("recordingLevel") { self.voice.recordingLevel() }.runOnQueue(.main)
    AsyncFunction("pauseRecording") { try self.voice.pauseRecording() }.runOnQueue(.main)
    AsyncFunction("resumeRecording") {
      guard UIApplication.shared.applicationState == .active else { throw CocoaError(.userCancelled) }
      try self.voice.resumeRecording()
    }.runOnQueue(.main)
    AsyncFunction("playVoice") { [self] (jpeg: String, id: Int) in
      let data = try VoiceWave.decode(jpeg)
      try self.voice.play(data) { [weak self] in self?.sendEvent("onVoiceEnd", ["id": id]) }
    }.runOnQueue(.main)
    AsyncFunction("stopPlayback") { self.voice.stopPlayback() }.runOnQueue(.main)
    AsyncFunction("pausePlayback") { self.voice.pause() }.runOnQueue(.main)
    AsyncFunction("resumePlayback") { try self.voice.resume() }.runOnQueue(.main)
    AsyncFunction("playbackPosition") { self.voice.playbackPosition() }.runOnQueue(.main)
    AsyncFunction("seekPlayback") { (ms: Double) in try self.voice.seekPlayback(ms) }.runOnQueue(.main)
    AsyncFunction("setPlaybackRate") { (rate: Double) in try self.voice.setPlaybackRate(rate) }.runOnQueue(.main)
    AsyncFunction("canTranscribeVoice") { () async -> Bool in await VoiceTranscript.available() }
    AsyncFunction("transcribeVoice") { (jpeg: String) async throws -> String in
      try await VoiceTranscript.transcribe(VoiceWave.decode(jpeg))
    }
    OnAppEntersBackground { [voice] in voice.suspend() }
    OnDestroy { [voice, preview, browser] in
      Task { await DraftMedia.shared.clear() }
      DispatchQueue.main.async {
        preview.cancel()
        browser.cancel()
        voice.cancel()
        voice.stopPlayback()
      }
    }
    AsyncFunction("copyMedia") { (base64: String, kind: String, promise: Promise) in
      let prefix = "pepper-video:"
      if kind == "video", base64.hasPrefix(prefix) {
        guard let provider = ClipboardMovie.provider(name: String(base64.dropFirst(prefix.count))) else {
          promise.reject("ERR_MEDIA", "Media unavailable")
          return
        }
        DispatchQueue.main.async {
          UIPasteboard.general.setItemProviders([provider], localOnly: true, expirationDate: nil)
          promise.resolve(nil)
        }
        return
      }
      guard let data = Data(base64Encoded: base64), !data.isEmpty else {
        promise.reject("ERR_MEDIA", "Media unavailable")
        return
      }
      DispatchQueue.main.async {
        let type: UTType = kind == "photo" ? (data.first == 0x89 ? .png : .jpeg) : .mpeg4Movie
        var item = [type.identifier: data]
        if kind == "gif" { item[AppleMediaProvider.loopMarker] = Data([1]) }
        UIPasteboard.general.setItems([item])
        promise.resolve(nil)
      }
    }
    AsyncFunction("savePhoto") { (jpeg: String, promise: Promise) in
      guard let data = Data(base64Encoded: jpeg) else {
        promise.resolve("failed")
        return
      }
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
        guard status == .authorized || status == .limited else {
          promise.resolve("denied")
          return
        }
        PHPhotoLibrary.shared().performChanges {
          PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
        } completionHandler: { saved, _ in
          promise.resolve(saved ? "saved" : "failed")
        }
      }
    }
    AsyncFunction("preparePhotoKeyboard") { (videos: Bool) in
      PhotoGrid.prepare(videos: videos)
    }.runOnQueue(.main)
    // The photo tray already occupies the keyboard's space. Restore the
    // native editor in place, without a second keyboard entrance animation.
    AsyncFunction("resumeComposer") { [self] (tag: Int) -> Bool in
      guard let view = self.appContext?.findView(withTag: tag, ofType: UIView.self),
            let editor = view as? UITextView ?? view.subviews.compactMap({ $0 as? UITextView }).first,
            editor.window != nil else { return false }
      UIView.performWithoutAnimation { _ = editor.becomeFirstResponder() }
      return editor.isFirstResponder
    }.runOnQueue(.main)
    AsyncFunction("setImagePaste") { [self] (tag: Int, enabled: Bool) -> Bool in
      self.pastes.removeValue(forKey: tag)?.detach()
      guard enabled else { return true }
      guard let view = self.appContext?.findView(withTag: tag, ofType: UIView.self),
            let paste = ImagePaste(view, importer: DraftMedia.importer(), pastedText: { [weak self] text in
              self?.sendEvent("onTextPaste", ["tag": tag, "text": text])
            }, emit: { [weak self] images, skipped in
              self?.sendEvent("onImagePaste", ["tag": tag, "images": images, "skipped": skipped])
            }) else { return false }
      self.pastes[tag] = paste
      return true
    }.runOnQueue(.main)
    Constant("hasMessageSelection") { true }
    View(MessageActionsView.self) {
      Events("onAction")
      Prop("body") { (view, text: String) in view.body = text }
      Prop("mediaCopyLabel") { (view, label: String) in view.mediaCopyLabel = label }
      Prop("copyLinks") { (view, links: [MessageLinkRange]) in view.copyLinks = links }
      Prop("copyOnly") { (view, value: Bool) in view.copyOnly = value }
      Prop("canCopyText") { (view, enabled: Bool) in view.canCopyText = enabled }
      Prop("mine") { (view, emoji: String) in view.mine = emoji }
      Prop("mineAll") { (view, emoji: [String]?) in view.mineAll = emoji }
      Prop("choices") { (view, emoji: [String]) in view.choices = emoji }
      Prop("canReply") { (view, enabled: Bool) in view.canReply = enabled }
      Prop("canForward") { (view, enabled: Bool) in view.canForward = enabled }
      Prop("canEdit") { (view, enabled: Bool) in view.canEdit = enabled }
      Prop("canDelete") { (view, enabled: Bool) in view.canDelete = enabled }
      Prop("canSelect") { (view, enabled: Bool) in view.canSelect = enabled }
      Prop("selectAlbumCount") { (view, count: Int) in view.selectAlbumCount = count }
      Prop("selectionScale") { (view, scale: Double) in view.selectionScale = scale }
      Prop("selectionRuns") { (view, runs: [SelectionRun]?) in view.selectionRuns = runs ?? [] }
      Prop("canRetry") { (view, enabled: Bool) in view.canRetry = enabled }
      Prop("canRemovePreview") { (view, enabled: Bool) in view.canRemovePreview = enabled }
      Prop("outgoing") { (view, outgoing: Bool) in view.outgoing = outgoing }
      Prop("accountId") { (view, id: String) in view.accountId = id }
      Prop("railLeft") { (view, left: Double) in view.railLeft = left }
      Prop("railRight") { (view, right: Double) in view.railRight = right }
    }
    Constant("hasMessageDust") { true }
    View(MessageDustView.self) {
      AsyncFunction("capture") { (view: MessageDustView, tag: Int) in view.capture(tag) }
      AsyncFunction("finish") { (view: MessageDustView, success: Bool) in view.finish(success) }
    }
    View(ContactMenuView.self) {
      Events("onContactAction")
    }
    View(SearchSnapView.self) {
      Prop("distance") { (view, value: Double) in view.distance = value }
    }
    View(PinListDropView.self) {
      Events("onPinDropFinished")
      Prop("landing") { (view, value: [String: Double]?) in view.landing = value }
    }
    View(PinInteractionView.self) {
      Events("onPinDrag", "onPinAction")
      Prop("muteChoices") { (view, value: [String]) in view.muteChoices = value }
      Prop("group") { (view, value: Bool) in view.group = value }
      Prop("slot") { (view, value: Int) in view.slot = value }
      Prop("liftHeight") { (view, value: Double) in view.liftHeight = value }
    }
    View(PhotoMenuView.self) {
      Events("onPhotoMenu")
      Prop("menuButton") { (view, value: Bool) in view.menuButton = value }
      Prop("canOpen") { (view, value: Bool) in view.canOpen = value }
      Prop("showInChat") { (view, value: Bool) in view.showInChat = value }
      Prop("photoActions") { (view, value: Bool) in view.photoActions = value }
      Prop("saved") { (view, value: Bool) in view.saved = value }
    }
    View(PhotoGrid.self) {
      Events("onPhoto", "onPhotoHeight")
      Prop("keyboard") { (view: PhotoGrid, value: PhotoKeyboardOptions) in view.options = value }
      Prop("capacity") { (view: PhotoGrid, value: Int) in view.capacity = value }
      Prop("removed") { (view: PhotoGrid, ids: [String]) in view.remove(ids) }
      Prop("previewing") { (view: PhotoGrid, value: Bool) in view.previewing = value }
      OnViewDidUpdateProps { (view: PhotoGrid) in view.install() }
    }
  }
}

// UIKit anchors the menu to the same button in the toolbar or the Duo rail.
final class ContactMenuView: ExpoView {
  let onContactAction = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    let button = UIButton(type: .system)
    button.frame = bounds
    button.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    button.accessibilityLabel = "More"
    button.accessibilityIdentifier = "contact-menu"
    button.showsMenuAsPrimaryAction = true
    button.menu = UIMenu(children: [
      UIAction(title: "Add contact", image: UIImage(systemName: "person.badge.plus")) { [weak self] _ in
        self?.onContactAction(["action": "add"])
      },
      UIAction(title: "Share contact", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in
        self?.onContactAction(["action": "share"])
      },
    ])
    addSubview(button)
  }
}

// Track the same recognizer that arbitrates with scrolling and swipe-to-reply.
// Only animate the presentation layer, keeping layout and hit targets stable.
private final class BubbleHold: UILongPressGestureRecognizer {
  private static let delay = 0.12
  private static let compression = 0.2
  static let recognitionTime = delay + compression
  private let key = "bubblePress"
  private var feedback: UIImpactFeedbackGenerator?
  private var preparation: DispatchWorkItem?
  private(set) var preparedMenu: MessageMenu?

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard state == .possible, let view, !view.bounds.isEmpty else { return }
    feedback = UIImpactFeedbackGenerator(style: .medium)
    feedback?.prepare()
    // Build the glass and lay out the first set of glyphs during the press,
    // after a normal tap or scroll has had a chance to cancel it.
    let prepare = DispatchWorkItem { [weak self] in
      guard let self, self.state == .possible, let bubble = self.view as? MessageActionsView,
            let window = bubble.window else { return }
      self.preparedMenu = MessageMenu(bubble: bubble, window: window)
      self.preparedMenu?.layoutIfNeeded()
    }
    preparation = prepare
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.delay, execute: prepare)
    guard !UIAccessibility.isReduceMotionEnabled else { return }
    let press = CABasicAnimation(keyPath: "transform.scale")
    press.fromValue = 1
    // Sink by a consistent width. Bound vertical travel for long transcripts
    // so the pressed line doesn't slide away from the finger.
    press.toValue = max(0.7, 1 - 15 / max(view.bounds.width, view.bounds.height / 2))
    press.beginTime = view.layer.convertTime(CACurrentMediaTime(), from: nil) + Self.delay
    press.duration = Self.compression
    press.timingFunction = CAMediaTimingFunction(name: .linear)
    press.fillMode = .forwards
    press.isRemovedOnCompletion = false
    view.layer.add(press, forKey: key)
  }

  func lift() -> CGFloat {
    guard let layer = view?.layer, layer.animation(forKey: key) != nil else { return 1 }
    let scale = layer.presentation()?.transform.m11 ?? 1
    layer.removeAnimation(forKey: key)
    return scale
  }

  func impact() { feedback?.impactOccurred() }

  override func reset() {
    preparation?.cancel()
    preparation = nil
    preparedMenu = nil
    // A short press, a competing gesture or a system interruption failed
    // the hold. Once committed, the preview already owns the animation.
    let scale = lift()
    if scale < 1, !UIAccessibility.isReduceMotionEnabled {
      let release = CABasicAnimation(keyPath: "transform.scale")
      release.fromValue = scale
      release.toValue = 1
      release.duration = 0.2
      release.timingFunction = CAMediaTimingFunction(name: .easeOut)
      view?.layer.add(release, forKey: "bubbleRelease")
    }
    feedback = nil
    super.reset()
  }
}

struct SelectionRun: Record {
  @Field var text: String = ""
  @Field var bold = false
  @Field var italic = false
  @Field var code = false
}

struct MessageLinkRange: Record {
  @Field var start = 0
  @Field var length = 0
  @Field var href = ""
  @Field var preview = false
}

final class MessageActionsView: ExpoView {
  let onAction = EventDispatcher()
  var body = "" { didSet { if oldValue != body { menu?.cancel() } } }
  var mediaCopyLabel = "" { didSet { if oldValue != mediaCopyLabel { menu?.cancel() } } }
  var copyLinks: [MessageLinkRange] = []
  var copyOnly = false
  var canCopyText = true
  var mine = ""
  var mineAll: [String]?
  var selectedReactions: [String] { mineAll ?? (mine.isEmpty ? [] : [mine]) }
  var choices: [String] = []
  var canReply = false
  var canForward = false { didSet { if oldValue && !canForward { menu?.cancel() } } }
  var canEdit = false { didSet { if oldValue && !canEdit { menu?.cancel() } } }
  var canDelete = false { didSet { if oldValue && !canDelete { menu?.cancel() } } }
  var canSelect = false { didSet { if oldValue && !canSelect { menu?.cancel() } } }
  var selectAlbumCount = 0 { didSet { if oldValue != selectAlbumCount { menu?.cancel() } } }
  var selectionScale = 1.0
  var selectionRuns: [SelectionRun] = []
  var canRetry = false
  var canRemovePreview = false { didSet { if oldValue && !canRemovePreview { menu?.cancel() } } }
  var outgoing = false
  var accountId = "" { didSet { if oldValue != accountId { menu?.cancel() } } }
  var railLeft: CGFloat = 0
  var railRight: CGFloat = 0
  private weak var menu: MessageMenu?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    let hold = BubbleHold(target: self, action: #selector(held))
    hold.minimumPressDuration = BubbleHold.recognitionTime
    hold.allowableMovement = 8
    addGestureRecognizer(hold)
  }

  // Fabric derives its actions from props. Keep the native menu alongside
  // the link actions supplied by the message renderer.
  override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
    get {
      let menu = UIAccessibilityCustomAction(name: "Message actions") { [weak self] _ in self?.present() ?? false }
      return [menu] + (super.accessibilityCustomActions ?? [])
    }
    set { super.accessibilityCustomActions = newValue }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { menu?.cancel() }
  }

  @objc private func held(_ hold: BubbleHold) {
    guard hold.state == .began, present(hold) else { return }
    // Fabric's root recognizer ignores descendant recognizers. Cancel the
    // pending JS press just as Gesture Handler does when a pan wins.
    var ancestor = superview
    while let view = ancestor {
      for handler in view.gestureRecognizers ?? [] where
        handler.isEnabled && NSStringFromClass(type(of: handler)) == "RCTSurfaceTouchHandler" {
        handler.isEnabled = false
        handler.isEnabled = true
      }
      ancestor = view.superview
    }
  }

  private func present(_ hold: BubbleHold? = nil) -> Bool {
    guard let window, menu == nil, !bounds.isEmpty else { return false }
    let overlay = hold?.preparedMenu ?? MessageMenu(bubble: self, window: window)
    guard overlay.capture(in: window, press: hold?.location(in: self)) else { return false }
    menu = overlay
    hold?.impact()
    overlay.show(in: window, pressedScale: hold?.lift() ?? 1)
    return true
  }
}
