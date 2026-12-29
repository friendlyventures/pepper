import AVFoundation
import ExpoModulesCore
import ImageIO
import PhotosUI
import UniformTypeIdentifiers

struct PhotoKeyboardOptions: Record {
  @Field var camera: Bool = false
  @Field var videos: Bool = false
  @Field var audioClaimed: Bool = false
  @Field var attachments: Bool = false
  @Field var gifEnabled: Bool = false
  @Field var editor: Int = 0
  @Field var height: Double = 0
  @Field var dark: Bool = false
  @Field var foreground: UIColor = .label
}

// A custom responder gives UIKit an explicit input controller. That controller
// owns the Photos picker throughout the keyboard transition, even when the
// system moves the input into a different window.
final class PhotoGrid: ExpoView, PHPickerViewControllerDelegate {
  // Warm one private picker after entering the first writable conversation.
  // No view is presented, no delegate is installed and no assets are read.
  private static let prepared = NSCache<NSString, PHPickerViewController>()
  private static var started: Bool?

  static func prepare(videos: Bool) {
    guard #available(iOS 17, *), started != videos,
          [.denied, .restricted].contains(PHPhotoLibrary.authorizationStatus(for: .readWrite)) else { return }
    started = videos
    let picker = makePicker(inline: true, videos: videos)
    picker.loadViewIfNeeded()
    prepared.setObject(picker, forKey: videos ? "media" : "inline")
  }

  let onPhoto = EventDispatcher()
  let onPhotoHeight = EventDispatcher()
  private var displayLink: CADisplayLink?
  private var startedAt: CFTimeInterval = 0
  private var sample: (time: CFTimeInterval, height: CGFloat)?
  private var publishedHeight: CGFloat = 0
  var options: PhotoKeyboardOptions?
  var capacity = 6 {
    didSet {
      guard oldValue != capacity, #available(iOS 17, *) else { return }
      var change = PHPickerConfiguration.Update()
      change.selectionLimit = max(1, capacity)
      embedded?.updatePicker(using: change)
      updateActions()
    }
  }
  var previewing = false {
    didSet {
      guard oldValue != previewing, hasTray, !closing else { return }
      if previewing {
        camera.setSuspended(true)
        if isFirstResponder { _ = resignFirstResponder() }
      } else {
        resumePicker()
      }
    }
  }
  private weak var editor: UITextView?
  private let controller = UIInputViewController()
  private let keyboard = UIInputView(frame: .zero, inputViewStyle: .keyboard)
  private let photos = UIButton(type: .system)
  private let gif = UIButton(type: .system)
  private let document = UIButton(type: .system)
  private let microphone = UIButton(type: .system)
  private let location = UIButton(type: .system)
  private let strip = UIView()
  private let camera = CameraTile()
  private let library = UIView()
  private var requestingCamera = false
  private var requestingPhotos = false
  private var recent: RecentMediaStrip?
  private var hasTray: Bool { recent != nil || embedded != nil }
  private var embedded: PHPickerViewController?
  // UIKit owns the recording and review until dismissal. Never interrupt
  // the picker to acquire the microphone, which would lose an unsaved take.
  private var presented: UIViewController? {
    didSet {
      func offersMovie(_ view: UIViewController?) -> Bool {
        (view as? UIImagePickerController)?.mediaTypes.contains(UTType.movie.identifier) == true
      }
      let open = offersMovie(presented)
      if open != offersMovie(oldValue) {
        onPhoto(["state": open ? "movieCameraOpen" : "movieCameraClosed"])
      }
    }
  }
  private var closing = false
  private var restoringInput = false
  private var pendingKeyboardHide = false
  // The library identifier is private to this picker. Reselecting an asset
  // allocates a new token so a stale load or removal can't affect it.
  private struct Choice {
    let asset: String?
    let id = UUID().uuidString
    var original: String?
    var live: LivePhotoSource?
    var provider: NSItemProvider?
    var request: Progress?
    var pending: Bool { provider != nil || request != nil }
  }
  private var choices: [Choice] = []
  override var inputViewController: UIInputViewController? { controller }
  override var canBecomeFirstResponder: Bool { true }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned { camera.setSuspended(true) }
    if resigned && presented == nil && !requestingCamera && !requestingPhotos && !previewing && editor != nil { close() }
    return resigned
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { install() } else { uninstall() }
  }

  private var host: UIViewController? {
    var responder = next
    while let current = responder {
      if let controller = current as? UIViewController { return controller }
      responder = current.next
    }
    return nil
  }

  func install() {
    guard window != nil, let options else { return }
    camera.ownerScene = window?.windowScene
    camera.tintColor = options.foreground
    keyboard.overrideUserInterfaceStyle = options.dark ? .dark : .light
    for button in [photos, gif, document, microphone, location] {
      button.configuration?.baseForegroundColor = options.foreground
    }
    updateActions()
    guard editor == nil && !closing else { return }
    guard let parent = host,
          let view = appContext?.findView(withTag: options.editor, ofType: UIView.self),
          let editor = view as? UITextView ?? view.subviews.compactMap({ $0 as? UITextView }).first,
          editor.window != nil else { return close() }

    self.editor = editor
    guard #available(iOS 17, *) else {
      if options.camera { openCamera() } else { openLibrary() }
      return
    }
    let measured = parent.view.keyboardLayoutGuide.layoutFrame.height
    let swapping = editor.isFirstResponder && measured > 170
    let height = swapping ? measured : CGFloat(options.height)
    keyboard.frame = CGRect(x: 0, y: 0, width: parent.view.bounds.width, height: height)
    keyboard.translatesAutoresizingMaskIntoConstraints = false
    keyboard.allowsSelfSizing = true
    keyboard.heightAnchor.constraint(equalToConstant: height).isActive = true
    keyboard.accessibilityIdentifier = "photo-tray"

    controller.inputView = keyboard
    strip.frame = CGRect(x: 0, y: 0, width: keyboard.bounds.width - 36, height: 144)
    strip.alpha = 0
    camera.addTarget(self, action: #selector(openCamera), for: .touchUpInside)
    strip.layer.cornerRadius = 16
    strip.clipsToBounds = true

    var config: UIButton.Configuration
    if #available(iOS 26, *) { config = .glass() } else { config = .gray() }
    config.cornerStyle = .capsule
    config.image = UIImage(systemName: "photo.on.rectangle")
    config.imagePadding = 8
    let label = options.videos ? "Photos & videos" : "Photos"
    let compact = options.attachments && keyboard.bounds.width < 440
    config.title = compact ? "Photos" : label
    let showGIF = options.attachments && options.gifEnabled
    let tablet = traitCollection.userInterfaceIdiom == .pad
    let iconRow = showGIF || (tablet && options.attachments)
    if iconRow || (compact && (keyboard.bounds.width < 340 || traitCollection.preferredContentSizeCategory.isAccessibilityCategory)) {
      config.title = nil
      config.imagePadding = 0
    }
    photos.accessibilityLabel = label
    config.baseForegroundColor = options.foreground
    config.contentInsets = iconRow ? .zero : .init(top: 12, leading: 18, bottom: 12, trailing: 18)
    photos.configuration = config
    photos.addTarget(self, action: #selector(openLibrary), for: .touchUpInside)
    let actions = UIStackView(arrangedSubviews: [photos])
    if iconRow { actions.distribution = .fillEqually }
    if options.attachments {
      config.title = nil
      config.imagePadding = 0
      config.contentInsets = .zero
      var buttons = [(document, UIImage(systemName: "doc"), "Attach file"),
                     (microphone, UIImage(systemName: "mic"), "Record voice message"),
                     (location, UIImage(systemName: "mappin.and.ellipse"), "Share location")]
      if showGIF {
        gif.accessibilityIdentifier = "attach-gif"
        buttons.insert((gif, Self.gifIcon, "Search GIFs"), at: 0)
      }
      for (button, image, title) in buttons {
        config.image = image
        button.configuration = config
        button.accessibilityLabel = title
        button.addTarget(self, action: #selector(chooseAttachment(_:)), for: .touchUpInside)
        if !iconRow {
          let width = button.widthAnchor.constraint(equalToConstant: 46)
          width.priority = .defaultHigh
          width.isActive = true
        }
        button.heightAnchor.constraint(equalToConstant: 46).isActive = true
        actions.addArrangedSubview(button)
      }
    }
    actions.alignment = .center
    actions.spacing = 10
    if !iconRow {
      photos.setContentHuggingPriority(.required, for: .horizontal)
      photos.setContentCompressionResistancePriority(.required, for: .horizontal)
    }
    let stack = UIStackView(arrangedSubviews: [strip, actions])
    stack.axis = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    keyboard.addSubview(stack)
    if tablet {
      // Keep the photo strip full width. Center the controls below it and
      // let the equal-width buttons shrink together in narrow windows.
      stack.alignment = .center
      strip.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
      actions.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor).isActive = true
      if iconRow {
        let count = CGFloat(actions.arrangedSubviews.count)
        let preferred = actions.widthAnchor.constraint(equalToConstant: count * 84 + (count - 1) * actions.spacing)
        preferred.priority = UILayoutPriority(999)
        preferred.isActive = true
      }
    }
    let idealHeight = strip.heightAnchor.constraint(equalToConstant: 144)
    idealHeight.priority = .defaultHigh
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: keyboard.leadingAnchor, constant: 18),
      stack.trailingAnchor.constraint(equalTo: keyboard.trailingAnchor, constant: -18),
      stack.centerYAnchor.constraint(equalTo: keyboard.safeAreaLayoutGuide.centerYAnchor),
      stack.topAnchor.constraint(greaterThanOrEqualTo: keyboard.topAnchor, constant: 8),
      photos.heightAnchor.constraint(greaterThanOrEqualToConstant: 46),
      idealHeight,
    ])
    keyboard.layoutIfNeeded()
    actions.alpha = 0
    if !UIAccessibility.isReduceMotionEnabled {
      actions.transform = CGAffineTransform(scaleX: 0.5, y: 0.5)
    }

    // Present after the React mount transaction, where UIKit animations are
    // disabled. Give Photos one stable row at the final width before revealing
    // it. The embedded view is remote, so animate its local container.
    DispatchQueue.main.async { [weak self, weak strip] in
      guard let self, let strip, self.window != nil else { return }
      guard self.becomeFirstResponder() else { return self.close() }
      self.installGallery()
      self.updateActions()
      if !swapping {
        let link = CADisplayLink(target: self, selector: #selector(self.followInput(_:)))
        self.displayLink = link
        self.startedAt = CACurrentMediaTime()
        self.sample = (self.startedAt, 0)
        link.add(to: .main, forMode: .common)
      }
      NotificationCenter.default.addObserver(self, selector: #selector(self.keyboardHidden),
        name: UIResponder.keyboardDidHideNotification, object: nil)
      NotificationCenter.default.addObserver(self, selector: #selector(self.keyboardShown),
        name: UIResponder.keyboardDidShowNotification, object: nil)
      let reduced = UIAccessibility.isReduceMotionEnabled
      UIView.animate(withDuration: reduced ? 0.12 : 0.4, delay: 0, usingSpringWithDamping: 1,
                     initialSpringVelocity: 0, options: [.allowUserInteraction]) {
        actions.alpha = 1
        actions.transform = .identity
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + (swapping ? 0.19 : 0.15)) { [weak strip] in
        UIView.animate(withDuration: reduced ? 0.12 : 0.18, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
          strip?.alpha = 1
        }
      }
    }
  }

  // The keyboard layout guide may report its destination before the custom
  // input is onscreen. Follow the actual presentation layer just for the lift.
  @objc private func followInput(_ link: CADisplayLink) {
    guard link.timestamp - startedAt < 0.7 else { return stopFollowing() }
    guard let host = keyboard.window, let layer = keyboard.layer.presentation(),
          let root = host.layer.presentation() else { return }
    let top = layer.convert(CGPoint.zero, to: root).y
    let visible = max(0, host.bounds.height - top)
    guard visible < keyboard.bounds.height - 0.5 else { return stopFollowing() }
    // UIKit starts moving before the first display callback. Project through
    // the next layout commit, limiting the lead after a missed frame.
    var next = visible
    if let sample {
      let frame = link.targetTimestamp - link.timestamp
      let elapsed = max(frame, link.timestamp - sample.time)
      let fraction = elapsed > 0 ? 1.5 * frame / elapsed : 0
      let advance = max(0, visible - sample.height) * fraction
      next += min(advance, keyboard.bounds.height / 6, (keyboard.bounds.height - visible) / 2)
    }
    sample = (link.timestamp, visible)
    guard next > publishedHeight else { return }
    publishedHeight = next
    onPhotoHeight(["height": next])
  }

  private func stopFollowing() {
    guard let displayLink else { return }
    displayLink.invalidate()
    self.displayLink = nil
    onPhotoHeight(["height": -1])
  }

  @objc private func keyboardShown() {
    pendingKeyboardHide = false
    if isFirstResponder {
      restoringInput = false
      updateActions()
    }
  }

  @objc private func keyboardHidden() {
    // When rotating an iPad, UIKit hides and re-presents the same custom
    // keyboard in one layout pass. Let didShow cancel that transient hide
    // before resigning the picker and discarding its selection.
    if traitCollection.userInterfaceIdiom == .pad && isFirstResponder {
      pendingKeyboardHide = true
      DispatchQueue.main.async { [weak self] in
        guard let self, self.pendingKeyboardHide else { return }
        self.pendingKeyboardHide = false
        self.finishKeyboardHide()
      }
    } else {
      finishKeyboardHide()
    }
  }

  private func finishKeyboardHide() {
    // A library or preview temporarily suspends input. Keep the remote
    // picker and its scroll position alive while another surface covers it.
    guard presented == nil, !requestingCamera, !requestingPhotos, !previewing, !restoringInput, !closing,
          window?.windowScene?.activationState == .foregroundActive else { return }
    if isFirstResponder { _ = resignFirstResponder() }
    else { close() }
  }

  private func resumePicker() {
    // The system library may finish hiding its own keyboard *after* our
    // responder has reclaimed focus. Ignore its didHide until our didShow.
    restoringInput = true
    DispatchQueue.main.async { [weak self] in
      guard let self, self.window != nil, !self.previewing, self.presented == nil, !self.closing else { return }
      if self.becomeFirstResponder() { self.updateActions() } else { self.close() }
    }
  }

  private func close() {
    guard !closing else { return }
    closing = true
    camera.setSuspended(true)
    if !pending { onPhoto(["state": "closed"]) }
  }

  private func uninstall() {
    pendingKeyboardHide = false
    camera.setSuspended(true)
    requestingCamera = false
    requestingPhotos = false
    recent?.removeFromSuperview()
    recent = nil
    stopFollowing()
    NotificationCenter.default.removeObserver(self)
    for choice in choices { choice.request?.cancel() }
    choices.removeAll()
    presented?.dismiss(animated: false)
    presented = nil
    editor = nil
    embedded?.delegate = nil
    embedded = nil
  }

  private static func makePicker(inline: Bool, videos: Bool, limit: Int = 6, assets: [String] = []) -> PHPickerViewController {
    // Supplying the library gives us stable identifiers for the user's
    // choices only, including items outside a limited-library grant.
    var config = PHPickerConfiguration(photoLibrary: .shared())
    config.filter = videos ? .any(of: [.images, .videos]) : .images
    config.selectionLimit = max(1, limit)
    config.preferredAssetRepresentationMode = .current
    if limit > 1 {
      config.selection = .ordered
      config.preselectedAssetIdentifiers = assets
    }
    if #available(iOS 17, *), inline {
      config.mode = .compact
      config.edgesWithoutContentMargins = [.top, .bottom]
      config.disabledCapabilities = [.search, .collectionNavigation]
      config.selection = limit > 1 ? .continuousAndOrdered : .continuous
    }
    return PHPickerViewController(configuration: config)
  }

  // Request only on the user's first attachment-tray opening, never during
  // chat prewarming. Denying access still leaves both system pickers usable.
  private func installGallery() {
    guard let options, !closing, window != nil, !hasTray else { return }
    let access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    switch access {
    case .notDetermined:
      requestingPhotos = true
      PHPhotoLibrary.requestAuthorization(for: .readWrite) { [weak self] status in
        DispatchQueue.main.async {
          guard let self, self.requestingPhotos else { return }
          self.requestingPhotos = false
          if status == .notDetermined { return self.close() }
          self.installGallery()
          if !self.isFirstResponder { self.resumePicker() }
          self.updateActions()
        }
      }
    case .authorized, .limited:
      let recent = RecentMediaStrip(camera: camera, videos: options.videos, limited: access == .limited)
      recent.choose = { [weak self] asset, image in self?.toggle(asset, preview: image) }
      recent.manage = { [weak self] in self?.managePhotos() }
      recent.frame = strip.bounds
      recent.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      strip.addSubview(recent)
      self.recent = recent
    default:
      installPrivatePicker(videos: options.videos)
    }
  }

  private func managePhotos() {
    guard !closing, presented == nil, !requestingPhotos, !requestingCamera, let host else { return }
    requestingPhotos = true
    updateActions()
    if isFirstResponder { _ = resignFirstResponder() }
    PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: host) { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, self.requestingPhotos else { return }
        self.requestingPhotos = false
        self.recent?.refresh()
        self.resumePicker()
      }
    }
  }

  private func toggle(_ asset: PHAsset, preview: UIImage?) {
    guard !closing, presented == nil, !requestingPhotos, !requestingCamera, !previewing else { return }
    if let choice = choices.first(where: { $0.asset == asset.localIdentifier }) {
      onPhoto(["state": "removed", "id": choice.id])
      remove([choice.id])
      return
    }
    guard choices.count < capacity else { return }
    let choice = Choice(asset: asset.localIdentifier, original: RecentAssetProvider.originalName(for: asset),
                        live: LivePhotoSource.library(asset),
                        provider: RecentAssetProvider.provider(for: asset))
    choices.append(choice)
    onPhoto(["state": "picking", "id": choice.id])
    if let preview {
      let id = choice.id
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        guard let uri = PickerThumbnail.uri(preview) else { return }
        DispatchQueue.main.async { [weak self] in
          guard let self, self.choices.contains(where: { $0.id == id && $0.pending }) else { return }
          self.onPhoto(["state": "thumbnail", "id": id, "uri": uri])
        }
      }
    }
    advance()
  }

  private func installPrivatePicker(videos: Bool) {
    Self.started = videos
    let cacheKey: NSString = videos ? "media" : "inline"
    let picker = (capacity == 6 ? Self.prepared.object(forKey: cacheKey) : nil)
      ?? Self.makePicker(inline: true, videos: videos, limit: capacity)
    Self.prepared.removeObject(forKey: cacheKey)
    let row = UIStackView(arrangedSubviews: [camera, library])
    row.spacing = 2
    row.translatesAutoresizingMaskIntoConstraints = false
    strip.addSubview(row)
    let portrait = camera.widthAnchor.constraint(equalTo: strip.heightAnchor, multiplier: 0.68)
    portrait.priority = .defaultHigh
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: strip.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: strip.trailingAnchor),
      row.topAnchor.constraint(equalTo: strip.topAnchor),
      row.bottomAnchor.constraint(equalTo: strip.bottomAnchor),
      camera.widthAnchor.constraint(lessThanOrEqualTo: strip.widthAnchor, multiplier: 1 / 3),
      portrait,
    ])
    strip.layoutIfNeeded()
    embed(picker)
  }

  private func embed(_ picker: PHPickerViewController) {
    if let previous = embedded {
      previous.delegate = nil
      previous.willMove(toParent: nil)
      previous.view.removeFromSuperview()
      previous.removeFromParent()
    }
    picker.delegate = self
    embedded = picker
    controller.addChild(picker)
    picker.view.accessibilityIdentifier = "photo-grid"
    picker.view.frame = library.bounds
    picker.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    library.addSubview(picker.view)
    picker.didMove(toParent: controller)
  }

  private var pending: Bool { choices.contains(where: \.pending) }

  private static let gifIcon: UIImage = {
    let size = CGSize(width: 25, height: 21)
    return UIGraphicsImageRenderer(size: size).image { _ in
      let frame = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 1, dy: 1), cornerRadius: 4)
      frame.lineWidth = 1.7
      frame.stroke()
      let label = NSAttributedString(string: "GIF", attributes: [.font: UIFont.systemFont(ofSize: 10, weight: .bold)])
      let text = label.size()
      label.draw(at: CGPoint(x: (size.width - text.width) / 2, y: (size.height - text.height) / 2))
    }.withRenderingMode(.alwaysTemplate)
  }()

  private func updateActions() {
    let available = !requestingCamera && !requestingPhotos && !closing
    let enabled = options?.attachments == true && choices.isEmpty && available
    gif.isEnabled = enabled && options?.gifEnabled == true
    document.isEnabled = enabled
    microphone.isEnabled = enabled && options?.audioClaimed != true
    location.isEnabled = enabled
    photos.isEnabled = available && capacity > 0 && (capacity > 1 || choices.isEmpty) && !pending
    strip.isUserInteractionEnabled = capacity > 0 && available
    recent?.updateSelection(choices.compactMap(\.asset))
    camera.isEnabled = available && choices.count < capacity && !pending
    camera.setSuspended(choices.count >= capacity || !isFirstResponder || closing || previewing ||
                        presented != nil || requestingCamera || requestingPhotos)
  }

  @objc private func chooseAttachment(_ sender: UIButton) {
    if sender === microphone && options?.audioClaimed == true { return }
    guard choices.isEmpty, presented == nil, !requestingCamera, !requestingPhotos, options?.attachments == true else { return }
    if sender === gif {
      guard options?.gifEnabled == true else { return }
      onPhoto(["state": "gif"])
      returnToEditor()
      return
    }
    onPhoto(["state": sender === document ? "file" : sender === location ? "location" : "voice"])
    _ = resignFirstResponder()
  }

  @objc private func openLibrary() {
    guard let parent = host, presented == nil, !requestingCamera, !requestingPhotos, !pending, capacity > 0 else { return }
    let picker = Self.makePicker(inline: false, videos: options?.videos == true,
                                 limit: capacity, assets: choices.compactMap(\.asset))
    picker.delegate = self
    picker.isModalInPresentation = true
    presented = picker
    camera.setSuspended(true)
    if isFirstResponder { _ = resignFirstResponder() }
    parent.present(picker, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard !closing, window != nil else { return }
    // A provider without a local library ID can still import. Its checkmark
    // can't be reconciled with future snapshots, so return to typing once
    // this batch has been handed to the draft instead of losing it.
    let anonymous = results.contains { $0.assetIdentifier == nil }
    if picker === embedded {
      guard presented == nil, !requestingCamera else { return }
      reconcile(results)
      if anonymous { returnToEditor() }
      return
    }
    guard picker === presented else { return }
    let previous = choices.compactMap(\.asset)
    reconcile(results)
    let assets = choices.compactMap(\.asset)
    if embedded != nil, !anonymous, previous != assets {
      // Photos can remove but cannot add checkmarks on an existing picker.
      // Swap only the hidden picker when a full-library selection changes.
      embed(Self.makePicker(inline: true, videos: options?.videos == true, limit: capacity, assets: assets))
    }
    picker.dismiss(animated: true) { [weak self] in
      guard let self, self.window != nil else { return }
      self.presented = nil
      if self.hasTray, !anonymous { self.resumePicker() }
      else { self.returnToEditor() }
    }
  }

  private func returnToEditor() {
    _ = editor?.becomeFirstResponder()
    close()
  }

  // Continuous selection is a snapshot, not a series of individual taps.
  // Retain providers already being imported, including empty preselected
  // providers returned by the full library when Cancel is tapped.
  private func reconcile(_ results: [PHPickerResult]) {
    let assets = results.map(\.assetIdentifier)
    for choice in choices where !assets.contains(choice.asset) {
      choice.request?.cancel()
      onPhoto(["state": "removed", "id": choice.id])
    }
    choices.removeAll { !assets.contains($0.asset) }
    for result in results {
      let asset = result.assetIdentifier
      if let asset, choices.contains(where: { $0.asset == asset }) { continue }
      guard choices.count < capacity else {
        if let asset { embedded?.deselectAssets(withIdentifiers: [asset]) }
        continue
      }
      let choice = Choice(asset: asset, live: LivePhotoSource.picker(result.itemProvider), provider: result.itemProvider)
      choices.append(choice)
      let id = choice.id
      onPhoto(["state": "picking", "id": id])
      PickerThumbnail.request(result.itemProvider) { [weak self] uri in
        guard let self, self.choices.contains(where: { $0.id == id && $0.pending }) else { return }
        self.onPhoto(["state": "thumbnail", "id": id, "uri": uri])
      }
    }
    advance()
  }

  func remove(_ ids: [String]) {
    let removed = choices.filter { ids.contains($0.id) }
    guard !removed.isEmpty else { return }
    for choice in removed { choice.request?.cancel() }
    choices.removeAll { ids.contains($0.id) }
    // Captures and anonymous imports have no Photos ID. PhotosUI asserts on an empty list.
    let assets = removed.compactMap(\.asset)
    if !assets.isEmpty { embedded?.deselectAssets(withIdentifiers: assets) }
    advance()
  }

  private func finishChoice(_ id: String, photo: [String: Any]?, libraryMovie: Bool) {
    guard window != nil, let i = choices.firstIndex(where: { $0.id == id }) else {
      return DraftMedia.discard(photo)
    }
    choices[i].request = nil
    if let photo {
      onPhoto(["state": "selected", "id": id, "photo": photo])
      advance()
    } else {
      onPhoto(["state": libraryMovie ? "videoError" : "error", "id": id])
      remove([id])
    }
  }

  private func advance() {
    // Publish every thumbnail immediately, but limit concurrent full-size
    // imports and transcodes, even when the library returns a batch of six.
    let available = 2 - choices.filter { $0.request != nil }.count
    for index in choices.indices.filter({ choices[$0].provider != nil }).prefix(available) {
      guard let provider = choices[index].provider else { continue }
      let id = choices[index].id
      choices[index].provider = nil
      let movie = AppleMediaProvider.type(provider) != .image
      let importer = DraftMedia.importer(original: choices[index].original, live: choices[index].live)
      choices[index].live = nil
      choices[index].request = AppleMediaProvider.load(provider, fromPicker: true, importer: importer) { [weak self] photo in
        guard let self else { return DraftMedia.discard(photo) }
        self.finishChoice(id, photo: photo, libraryMovie: movie)
      }
    }
    updateActions()
    if closing && !pending { onPhoto(["state": "closed"]) }
  }
}

extension PhotoGrid: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  @objc private func openCamera() {
    guard !closing, !requestingCamera, !requestingPhotos, presented == nil, !pending, choices.count < capacity else { return }
    requestingCamera = true
    updateActions()
    camera.handOff { [weak self] in
      guard let self, self.requestingCamera, self.window != nil, !self.closing else { return }
      if UIImagePickerController.isSourceTypeAvailable(.camera),
         AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
        AVCaptureDevice.requestAccess(for: .video) { [weak self] _ in
          DispatchQueue.main.async { self?.presentCamera() }
        }
      } else {
        self.presentCamera()
      }
    }
  }

  @objc private func presentCamera() {
    let center = NotificationCenter.default
    center.removeObserver(self, name: UIScene.didActivateNotification, object: nil)
    guard requestingCamera, !closing else { return }
    guard let scene = window?.windowScene else {
      requestingCamera = false
      return close()
    }
    // The permission callback can arrive while the system prompt is still up.
    if scene.activationState == .foregroundInactive {
      center.addObserver(self, selector: #selector(presentCamera), name: UIScene.didActivateNotification, object: scene)
      return
    }
    requestingCamera = false
    guard scene.activationState == .foregroundActive, let parent = host, parent.presentedViewController == nil,
          parent.view.window != nil, !previewing, !pending, choices.count < capacity else {
      updateActions()
      if !hasTray { returnToEditor() }
      return
    }

    let available = UIImagePickerController.availableMediaTypes(for: .camera) ?? []
    let status = AVCaptureDevice.authorizationStatus(for: .video)
    if !UIImagePickerController.isSourceTypeAvailable(.camera) || !available.contains(UTType.image.identifier) ||
        status != .authorized {
      let denied = status == .denied
      let alert = UIAlertController(title: denied ? "Camera access is off" : "Camera unavailable",
        message: denied ? "Allow camera access in Settings to take photos in chat." : "Choose a photo from your library instead.",
        preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.dismissCamera() })
      if denied {
        alert.addAction(UIAlertAction(title: "Settings", style: .default) { [weak self] _ in
          self?.dismissCamera()
          if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        })
      }
      presented = alert
    } else {
      let picker = UIImagePickerController()
      picker.delegate = self
      picker.sourceType = .camera
      if options?.videos == true && options?.audioClaimed != true && available.contains(UTType.movie.identifier) {
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        picker.videoMaximumDuration = 15
      }
      // UIKit detaches the presenting view after a .fullScreen transition.
      // That would uninstall this grid, dismiss the camera and discard the
      // draft. Keep the presenter attached for the whole capture instead.
      picker.modalPresentationStyle = .overFullScreen
      presented = picker
    }
    if isFirstResponder { _ = resignFirstResponder() }
    if let presented { parent.present(presented, animated: true) }
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    guard picker === presented else { return }
    dismissCamera()
  }

  func imagePickerController(_ picker: UIImagePickerController,
                             didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    guard picker === presented, !closing else { return }
    let movie = info[.mediaType] as? String == UTType.movie.identifier
    guard choices.count < capacity, !movie || options?.videos == true else { return dismissCamera() }
    let image = info[.originalImage] as? UIImage
    // Take ownership of the temporary recording before UIKit dismisses the camera.
    let recording: URL?
    if movie, let source = info[.mediaURL] as? URL, source.isFileURL {
      let destination = MotionAttachment.temporary("mov")
      do {
        try FileManager.default.moveItem(at: source, to: destination)
        recording = destination
      } catch {
        recording = nil
      }
    } else {
      recording = nil
    }
    let request = Progress(totalUnitCount: 1)
    let choice = Choice(asset: nil, request: request)
    choices.append(choice)
    let id = choice.id
    onPhoto(["state": "picking", "id": id])
    // Wait for UIKit to finish dismissing before any import failure can
    // present its alert. A recording has no library original to reselect.
    dismissCamera(captured: true) { [weak self] in
      guard self?.window != nil, !request.isCancelled else {
        if let recording { try? FileManager.default.removeItem(at: recording) }
        return
      }
      let task = Task { [weak self] in
        defer { if let recording { try? FileManager.default.removeItem(at: recording) } }
        let result: [String: Any]?
        if let recording {
          result = try? await DraftMedia.shared.preview(recording, movie: true, original: "Video.mov")
        } else {
          result = await Self.preparePhoto(image)
        }
        guard !Task.isCancelled, let self else { return DraftMedia.discard(result) }
        self.finishChoice(id, photo: result, libraryMovie: false)
      }
      request.cancellationHandler = { task.cancel() }
    }
  }

  nonisolated private static func preparePhoto(_ image: UIImage?) async -> [String: Any]? {
    guard let image, !Task.isCancelled, let data = image.jpegData(compressionQuality: 1) else { return nil }
    let url = MotionAttachment.temporary("jpg")
    defer { try? FileManager.default.removeItem(at: url) }
    do {
      try data.write(to: url, options: .completeFileProtection)
      return try await DraftMedia.shared.preview(url, movie: false)
    } catch { return nil }
  }

  private func dismissCamera(captured: Bool = false, completion: @escaping () -> Void = {}) {
    guard let presented else { return completion() }
    presented.dismiss(animated: true) { [weak self] in
      defer { completion() }
      guard let self, self.window != nil, self.presented === presented else { return }
      self.presented = nil
      if captured || !self.hasTray { self.returnToEditor() }
      else { self.resumePicker() }
    }
  }
}

// The Swift PHPickerResult thumbnail entry point can be absent even on
// iOS 27.3. Use the provider's optional preview independently of the import.
// If unavailable, the prepared photo or video poster fills the reserved slot.
private enum PickerThumbnail {
  private static let size = CGSize(width: 240, height: 240)
  private static let maxBytes = 2 * 1024 * 1024

  static func uri(_ image: UIImage) -> String? {
    if let alpha = image.cgImage?.alphaInfo, ![.none, .noneSkipFirst, .noneSkipLast].contains(alpha) {
      return image.pngData().map { "data:image/png;base64," + $0.base64EncodedString() }
    }
    return image.jpegData(compressionQuality: 0.8).map { "data:image/jpeg;base64," + $0.base64EncodedString() }
  }

  static func request(_ provider: NSItemProvider, completion: @escaping @MainActor (String) -> Void) {
    provider.loadPreviewImage(options: [NSItemProviderPreferredImageSizeKey: NSValue(cgSize: size)]) { item, _ in
      // A temporary file is only valid inside the provider callback.
      let data: Data?
      if let url = item as? URL {
        guard url.isFileURL, let file = try? FileHandle(forReadingFrom: url) else { return }
        defer { try? file.close() }
        data = try? file.read(upToCount: maxBytes + 1)
      } else {
        data = item as? Data
      }
      let image = item as? UIImage
      guard image != nil || (data?.count ?? 0) > 0 else { return }
      DispatchQueue.global(qos: .userInitiated).async {
        let preview = image?.preparingThumbnail(of: size) ?? decode(data)
        guard let preview, let uri = uri(preview) else { return }
        DispatchQueue.main.async { completion(uri) }
      }
    }
  }

  private static func decode(_ data: Data?) -> UIImage? {
    guard let data, data.count <= maxBytes,
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size.width,
          ] as CFDictionary) else { return nil }
    return UIImage(cgImage: image)
  }
}
