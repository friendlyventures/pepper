import AVFoundation
import UIKit

private final class MenuScrollView: UIScrollView {
  override func touchesShouldCancel(in view: UIView) -> Bool { true }
}

private extension CALayer {
  // The menu snapshot freezes video. Mirror the inline GIF's existing
  // player so the two surfaces share a clock, a decoder and the loop.
  func liveClip() -> CALayer? {
    let content: CALayer
    if let video = self as? AVPlayerLayer, let player = video.player, player.isMuted {
      let mirror = AVPlayerLayer(player: player)
      mirror.videoGravity = video.videoGravity
      content = mirror
    } else {
      var child: CALayer?
      for layer in sublayers ?? [] {
        child = layer.liveClip()
        if child != nil { break }
      }
      guard let child else { return nil }
      content = CALayer()
      content.addSublayer(child)
    }
    // Preserve the nested media crop and Fabric's asymmetric bubble mask,
    // including messages with a quote above or a caption below the clip.
    content.bounds = bounds
    content.position = position
    content.anchorPoint = anchorPoint
    content.transform = transform
    content.masksToBounds = masksToBounds
    content.cornerRadius = cornerRadius
    content.maskedCorners = maskedCorners
    content.cornerCurve = cornerCurve
    if let shape = mask as? CAShapeLayer {
      let clip = CAShapeLayer()
      clip.frame = shape.frame
      clip.path = shape.path
      content.mask = clip
    }
    return content
  }
}

// Keep the original snapshot (including formatting, links and live media).
// TextKit supplies only the selection highlight, handles and edit menu.
private final class SelectionLayout: NSLayoutManager {
  override func drawGlyphs(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {}
}

private final class PreviewText: UITextView {
  private let wordMenu = UIEditMenuInteraction(delegate: nil)
  var onSelectWord: (() -> Void)?

  init(paragraph: UIView, bubble: MessageActionsView) {
    let container = NSTextContainer(size: paragraph.bounds.size)
    container.lineFragmentPadding = 0
    container.lineBreakMode = .byClipping
    let layout = SelectionLayout()
    layout.usesFontLeading = false
    layout.addTextContainer(container)
    let storage = NSTextStorage()
    storage.addLayoutManager(layout)
    super.init(frame: paragraph.bounds, textContainer: container)
    isEditable = false
    isSelectable = true
    isScrollEnabled = false
    backgroundColor = .clear
    textContainerInset = .zero
    contentInsetAdjustmentBehavior = .never
    let scale = bubble.selectionScale > 0 ? bubble.selectionScale : 1
    // Match the transcript's type and baseline, including dynamic type.
    let font = UIFont.systemFont(ofSize: 17 * scale)
    let style = NSMutableParagraphStyle()
    style.minimumLineHeight = 21 * scale
    style.maximumLineHeight = style.minimumLineHeight
    let formatted = NSMutableAttributedString()
    let runs = bubble.selectionRuns
    if runs.isEmpty {
      formatted.append(NSAttributedString(string: paragraph.accessibilityLabel ?? bubble.body,
        attributes: [.font: font]))
    }
    for run in runs {
      var face = font
      if run.code {
        face = UIFont(name: "Menlo", size: font.pointSize) ?? .monospacedSystemFont(ofSize: font.pointSize, weight: .regular)
      } else if run.bold || run.italic {
        var traits = font.fontDescriptor.symbolicTraits
        if run.bold { traits.insert(.traitBold) }
        if run.italic { traits.insert(.traitItalic) }
        if let descriptor = font.fontDescriptor.withSymbolicTraits(traits) {
          face = UIFont(descriptor: descriptor, size: font.pointSize)
        }
      }
      formatted.append(NSAttributedString(string: run.text, attributes: [.font: face]))
    }
    let full = NSRange(location: 0, length: formatted.length)
    formatted.addAttributes([.paragraphStyle: style,
      .baselineOffset: (style.maximumLineHeight - font.lineHeight) / 2], range: full)
    attributedText = formatted
    addInteraction(wordMenu)
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(selectWord)))
  }

  required init?(coder: NSCoder) { fatalError() }

  // Use the same UTF-16 layout as native word selection. Reject margins
  // before asking TextKit, which otherwise returns the nearest glyph.
  func link(at point: CGPoint, in links: [MessageLinkRange]) -> String? {
    guard bounds.contains(point) else { return nil }
    let glyph = layoutManager.glyphIndex(for: point, in: textContainer)
    guard glyph < layoutManager.numberOfGlyphs,
          layoutManager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil).contains(point) else { return nil }
    let offset = layoutManager.characterIndexForGlyph(at: glyph)
    return links.first { NSLocationInRange(offset, NSRange(location: $0.start, length: $0.length)) }?.href
  }

  @objc private func selectWord(_ tap: UITapGestureRecognizer) {
    let point = tap.location(in: self)
    guard let character = characterRange(at: point), !character.isEmpty else { return }
    let word = tokenizer.rangeEnclosingPosition(character.start, with: .word, inDirection: .storage(.forward))
    let range = word ?? character
    guard becomeFirstResponder() else { return }
    selectedTextRange = range
    onSelectWord?()
    let selection = firstRect(for: range)
    let config = UIEditMenuConfiguration(identifier: nil,
      sourcePoint: CGPoint(x: selection.midX, y: selection.minY - 8))
    config.preferredArrowDirection = .down
    wordMenu.presentEditMenu(with: config)
  }

  func clearSelection() {
    selectedTextRange = nil
    wordMenu.dismissMenu()
    resignFirstResponder()
  }
}

// A sibling of the transcript so that neither inversion nor list clipping
// affects the controls.
final class MessageMenu: UIView, UITextViewDelegate {
  private weak var bubble: MessageActionsView?
  private var source: CGRect
  private let preview = UIScrollView()
  private var previewText: PreviewText?
  private var linkButton: UIButton?
  private var pressedHref: String?
  private var croppedTop = false
  private var croppedBottom = false
  private static let edgeDepth: CGFloat = 12
  // Stretch only the opaque centre. The two ramps stay twelve points deep
  // regardless of the height of the keyboard, the picker or the message.
  private static let edgeFade: UIImage = {
    let size = CGSize(width: 1, height: 2 * edgeDepth + 1)
    let ramp = CAGradientLayer()
    ramp.frame = CGRect(origin: .zero, size: size)
    let black = UIColor.black.cgColor
    let clear = UIColor.clear.cgColor
    ramp.colors = [clear, black, black, clear]
    let stop = edgeDepth / size.height
    ramp.locations = [0, NSNumber(value: stop), NSNumber(value: 1 - stop), 1]
    return UIGraphicsImageRenderer(size: size).image { ramp.render(in: $0.cgContext) }
      .resizableImage(withCapInsets: UIEdgeInsets(top: edgeDepth, left: 0, bottom: edgeDepth, right: 0),
                      resizingMode: .stretch)
  }()
  private let backdrop = UIVisualEffectView()
  private let dim = UIControl()
  private let strip = UIStackView()
  private let actions = UIStackView()
  private let actionScroll = MenuScrollView()
  private let tray = glass()
  private let menu = glass()
  private var picker: ReactionPicker?
  private var expanded = false
  private var opening = true
  private var closing = false
  private let rowHeight: CGFloat

  private let more = UIButton(type: .system)
  private weak var previousEditor: UIView?
  private var keyboardFrame: CGRect?

  private static func glass() -> UIVisualEffectView {
    let view = UIVisualEffectView()
    if #available(iOS 26, *) {
      view.effect = UIGlassEffect()
      view.cornerConfiguration = .corners(radius: .fixed(26))
    } else {
      view.effect = UIBlurEffect(style: .systemMaterial)
      view.layer.cornerRadius = 26
      view.layer.cornerCurve = .continuous
    }
    view.clipsToBounds = true
    return view
  }

  init(bubble: MessageActionsView, window: UIWindow) {
    self.bubble = bubble
    source = bubble.convert(bubble.bounds, to: window).intersection(window.bounds)
    let font = UIFontMetrics.default.scaledFont(for: .systemFont(ofSize: 17), maximumPointSize: 26)
    rowHeight = max(44, ceil(font.lineHeight) + 14)
    super.init(frame: window.bounds)
    accessibilityViewIsModal = true
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    backdrop.frame = bounds
    backdrop.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    backdrop.isUserInteractionEnabled = false
    addSubview(backdrop)
    dim.frame = bounds
    dim.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    dim.addAction(UIAction { [weak self] _ in self?.tapOutside() }, for: .touchUpInside)
    dim.accessibilityLabel = "Dismiss message actions"
    addSubview(dim)

    preview.contentInsetAdjustmentBehavior = .never
    preview.delegate = self
    preview.showsVerticalScrollIndicator = false
    preview.layer.cornerRadius = 16
    preview.isAccessibilityElement = true
    preview.accessibilityLabel = bubble.body.isEmpty ? (bubble.accessibilityLabel ?? "Attachment") : bubble.body
    addSubview(preview)

    strip.distribution = .fillEqually
    tray.contentView.addSubview(strip)
    tray.isHidden = bubble.choices.isEmpty
    addSubview(tray)
    let extras = bubble.selectedReactions.filter { !bubble.choices.contains($0) }
    let choices = extras + bubble.choices
    for emoji in choices {
      let selected = bubble.selectedReactions.contains(emoji)
      let button = UIButton(primaryAction: UIAction(title: emoji) { [weak self] action in
        self?.react(emoji, from: (action.sender as? UIButton)?.titleLabel)
      })
      button.titleLabel?.font = .systemFont(ofSize: 24)
      button.accessibilityLabel = (selected ? "Remove reaction " : "React with ") + emoji
      if selected {
        button.layer.cornerRadius = 21
        button.backgroundColor = .secondarySystemFill
        button.accessibilityTraits.insert(.selected)
      }
      strip.addArrangedSubview(button)
    }
    more.addAction(UIAction { [weak self] _ in self?.togglePicker() }, for: .touchUpInside)
    more.setImage(UIImage(systemName: "chevron.down.circle.fill"), for: .normal)
    more.accessibilityLabel = "More reactions"
    more.tintColor = .secondaryLabel
    more.setPreferredSymbolConfiguration(.init(pointSize: 22, weight: .medium), forImageIn: .normal)
    tray.contentView.addSubview(more)

    actions.axis = .vertical
    actions.distribution = .fillEqually
    actionScroll.delaysContentTouches = false
    actionScroll.contentInsetAdjustmentBehavior = .never
    actionScroll.showsVerticalScrollIndicator = false
    actionScroll.addSubview(actions)
    menu.contentView.addSubview(actionScroll)
    addSubview(menu)
    func add(_ title: String, _ icon: String, _ name: String) {
      var config = UIButton.Configuration.plain()
      config.title = title
      config.baseForegroundColor = name == "delete" ? .systemRed : .label
      config.image = UIImage(systemName: icon)
      config.imagePadding = 14
      config.imageReservation = 24
      config.contentInsets = .init(top: 0, leading: 20, bottom: 0, trailing: 12)
      config.titleTextAttributesTransformer = .init { attributes in
        var result = attributes
        result.font = font
        return result
      }
      let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
        var payload = ["action": name]
        if name == "copyLink" { payload["href"] = self?.pressedHref }
        self?.dismiss(payload)
      })
      if name == "copyLink" { linkButton = button }
      button.contentHorizontalAlignment = .leading
      button.configurationUpdateHandler = { button in
        var config = button.configuration
        config?.background.backgroundColor = button.isHighlighted ? .secondarySystemFill : .clear
        config?.background.cornerRadius = 14
        config?.background.backgroundInsets = .init(top: 1, leading: 4, bottom: 1, trailing: 4)
        button.configuration = config
      }
      actions.addArrangedSubview(button)
    }
    if bubble.canRetry { add("Retry", "arrow.clockwise", "retry") }
    if bubble.canReply { add("Reply", "arrowshape.turn.up.left", "reply") }
    if bubble.canForward { add("Forward", "arrowshape.turn.up.right", "forward") }
    if bubble.canEdit { add("Edit", "pencil", "edit") }
    if !bubble.mediaCopyLabel.isEmpty { add(bubble.mediaCopyLabel, "doc.on.doc", "copyMedia") }
    if !bubble.copyLinks.isEmpty { add("Copy link", "link", "copyLink") }
    if !bubble.body.isEmpty && bubble.canCopyText {
      let plain = bubble.mediaCopyLabel.isEmpty && bubble.copyLinks.isEmpty
      add(plain ? "Copy" : "Copy text", "doc.on.doc", "copy")
    }
    if bubble.copyOnly { return }
    if !bubble.body.isEmpty { add("Share", "square.and.arrow.up", "share") }
    if bubble.canRemovePreview { add("Remove preview", "rectangle.badge.minus", "removePreview") }
    add("Details", "info.circle", "details")
    if bubble.canDelete { add("Delete", "trash", "delete") }
    if bubble.canSelect { add("Select", "checkmark.circle", "select") }
    if bubble.selectAlbumCount > 1 {
      add("Select All \(bubble.selectAlbumCount) Items", "checkmark.circle.fill", "selectAlbum")
    }
  }

  // Only take a snapshot once the gesture wins. The transcript can move
  // between touch-down and recognition, including when a new message arrives.
  func capture(in window: UIWindow, press: CGPoint? = nil) -> Bool {
    guard let bubble else { return false }
    let frame = bubble.convert(bubble.bounds, to: window)
    source = frame.intersection(window.bounds)
    guard !source.isEmpty, let snapshot = bubble.resizableSnapshotView(
      from: window.convert(source, to: bubble), afterScreenUpdates: false, withCapInsets: .zero)
    else { return false }
    croppedTop = frame.minY < source.minY
    croppedBottom = frame.maxY > source.maxY
    snapshot.frame = CGRect(origin: .zero, size: source.size)
    preview.addSubview(snapshot)
    if let clip = bubble.layer.liveClip() {
      clip.frame = CGRect(origin: CGPoint(x: frame.minX - source.minX, y: frame.minY - source.minY), size: frame.size)
      preview.layer.addSublayer(clip)
      preview.layer.cornerRadius = 0
      // The live player covers the frozen GIF, including the pills baked
      // into that snapshot. Mirror just the transparent reaction strip above it.
      if let pills = bubble.mediaReactions, let overlay = pills.snapshotView(afterScreenUpdates: false) {
        overlay.frame = pills.convert(pills.bounds, to: window)
          .offsetBy(dx: -source.minX, dy: -source.minY)
        overlay.isUserInteractionEnabled = false
        overlay.layer.zPosition = 1
        preview.addSubview(overlay)
      }
    }
    if bubble.copyLinks.count == 1 {
      pressedHref = bubble.copyLinks[0].href
    } else if let press, !bubble.copyLinks.isEmpty, let card = bubble.messageSubview("link-preview"),
              card.bounds.contains(card.convert(press, from: bubble)) {
      pressedHref = bubble.copyLinks.first(where: { $0.preview })?.href
    }
    if let paragraph = bubble.messageSubview("message-body") {
      let rect = paragraph.convert(paragraph.bounds, to: window)
      if rect.intersects(source) {
        let text = PreviewText(paragraph: paragraph, bubble: bubble)
        if pressedHref == nil, let press, bubble.copyLinks.count > 1 {
          pressedHref = text.link(at: paragraph.convert(press, from: bubble), in: bubble.copyLinks)
        }
        text.delegate = self
        text.onSelectWord = { [weak self] in self?.setSelectingText(true) }
        text.frame = rect.offsetBy(dx: -source.minX, dy: -source.minY)
        preview.addSubview(text)
        previewText = text
      }
    }
    if pressedHref == nil { linkButton?.removeFromSuperview() }
    preview.contentSize = source.size
    setNeedsLayout()
    NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(cancel), name: UIApplication.willResignActiveNotification, object: nil)
    return true
  }

  required init?(coder: NSCoder) { fatalError() }

  // This overlay uses manual frames. Reading the guide alone doesn't trigger
  // layout if tapping Search brings up a keyboard for the first time.
  @objc private func keyboardChanged(_ note: Notification) {
    guard !closing, let window, let info = note.userInfo,
          let frame = info[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
    if let screen = note.object as? UIScreen, screen !== window.screen { return }
    keyboardFrame = convert(frame, from: window.screen.coordinateSpace)
    let duration = info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
    let curve = info[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 0
    setNeedsLayout()
    UIView.animate(withDuration: duration, delay: 0,
                   options: [.beginFromCurrentState, .init(rawValue: curve << 16)]) {
      self.layoutIfNeeded()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !closing, !source.isEmpty, let bubble else { return }
    var safe = safeAreaInsets
    safe.left = max(safe.left, bubble.railLeft)
    safe.right = max(safe.right, bubble.railRight)
    var area = bounds.inset(by: safe).insetBy(dx: 0, dy: 8)
    let keyboard = keyboardFrame ?? keyboardLayoutGuide.layoutFrame
    if keyboard.maxY >= area.maxY, keyboard.minY > area.minY {
      area.size.height = min(area.height, keyboard.minY - area.minY - 8)
    }
    // Keep the preview in place while text selection hides the reaction tray.
    let top = bubble.choices.isEmpty ? 0.0 : 60.0
    let gap: CGFloat = 8
    let space = max(0, area.height - top - gap)
    let actionHeight = rowHeight * CGFloat(actions.arrangedSubviews.count)
    let menuHeight = min(actionHeight + 16, max(60, space - min(source.height, 56)))
    let trayHeight = expanded ? min(area.height, 366) : 52
    // Keep the message attached below the picker whenever even one line
    // fits. With the keyboard up, give the grid the available height.
    let room = expanded ? area.height - trayHeight - gap : space - menuHeight
    let height = min(source.height, max(0, room))
    let anchor = max(area.minY + top, min(source.minY, area.maxY - menuHeight - gap - height))
    let trayY = expanded ? min(anchor - top, area.maxY - height - trayHeight - gap) : anchor - top
    let y = expanded ? max(area.minY, trayY) + trayHeight + gap : anchor
    let x = max(area.minX, min(source.minX, area.maxX - source.width))
    preview.isHidden = height < min(34, source.height)
    // A handle extends above the first line and below the last one.
    preview.clipsToBounds = previewText == nil || height < source.height || croppedTop || croppedBottom
    preview.frame = CGRect(x: x, y: y, width: source.width, height: height)
    updateFade()

    func aligned(_ x: CGFloat, width: CGFloat) -> CGFloat {
      max(area.minX + 12, min(x, area.maxX - width - 12))
    }
    let width = min(area.width - 24, 248)
    let menuX = bubble.outgoing ? preview.frame.maxX - width : preview.frame.minX
    menu.frame = CGRect(x: aligned(menuX, width: width), y: y + height + gap, width: width, height: menuHeight)
    actionScroll.frame = menu.bounds.insetBy(dx: 4, dy: 8)
    actions.frame = CGRect(x: 0, y: 0, width: actionScroll.bounds.width, height: actionHeight)
    actionScroll.contentSize = actions.frame.size
    // The tray blooms from the edge facing the centre of the chat. The
    // action list below stays aligned to the outer edge of the message.
    let trayWidth = min(area.width - 24, 364)
    let trayX = bubble.outgoing ? preview.frame.minX - 26 : preview.frame.maxX + 26 - trayWidth
    tray.frame = CGRect(x: aligned(trayX, width: trayWidth), y: max(area.minY, trayY), width: trayWidth, height: trayHeight)
    more.frame = CGRect(x: trayWidth - 50, y: 4, width: 44, height: 44)
    let stripWidth = trayWidth - 56
    strip.frame = CGRect(x: 6, y: 4, width: stripWidth, height: 44)
    // Reserve space for selections first. Keep the visible buttons in their usual order.
    let count = min(max(0, Int(stripWidth / 44)), bubble.choices.count)
    let buttons = strip.arrangedSubviews
    let selected = buttons.filter { $0.accessibilityTraits.contains(.selected) }
    let others = buttons.filter { !$0.accessibilityTraits.contains(.selected) }
    let visible = (selected + others).prefix(count)
    for button in buttons { button.isHidden = !visible.contains(button) }
    picker?.frame = CGRect(x: 6, y: 4, width: trayWidth - 12, height: max(0, trayHeight - 14))
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if scrollView === preview, !closing { updateFade() }
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    setSelectingText(textView.selectedRange.length > 0)
  }

  private func setSelectingText(_ selecting: Bool) {
    guard !closing, !expanded, let bubble else { return }
    // UIKit positions the edit menu above or below the selection as the
    // handles move. Leave both sides clear of competing controls.
    tray.isHidden = selecting || bubble.choices.isEmpty
    menu.isHidden = selecting
  }

  // Move the ramps outside the viewport at a readable edge. Animating the
  // mask's frame alongside the scroll view gives both the same spring,
  // including when a dismissal reverses the lift partway through.
  private func updateFade(uncovered: Bool = false) {
    guard let mask = preview.mask else { return }
    let rect = preview.bounds
    let depth = Self.edgeDepth
    let top = uncovered ? 0 : croppedTop ? depth : min(depth, max(0, rect.minY))
    let bottom = uncovered ? 0 : croppedBottom ? depth : min(depth, max(0, source.height - rect.maxY))
    mask.frame = rect.insetBy(dx: -depth, dy: -depth)
      .inset(by: UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0))
  }

  func show(in window: UIWindow, pressedScale: CGFloat) {
    ReactionPicker.activate(bubble?.accountId ?? "")
    previousEditor = window.editingView
    window.addSubview(self)
    layoutIfNeeded()
    let motion = !UIAccessibility.isReduceMotionEnabled
    let blur = !UIAccessibility.isReduceTransparencyEnabled
    dim.backgroundColor = .black.withAlphaComponent(blur ? 0.17 : 0.55)
    dim.alpha = 0
    UIView.animate(withDuration: 0.2, delay: 0, options: [.allowUserInteraction, .curveEaseInOut]) {
      if blur { self.backdrop.effect = UIBlurEffect(style: .systemUltraThinMaterial) }
      self.dim.alpha = 1
    }

    // Take over at the last presentation scale in one transaction. Leaving
    // the real message visible behind the blur would create a second halo.
    let destination = preview.frame
    if motion {
      preview.frame = source
      if let bubble {
        let rect = convert(source, to: bubble)
        preview.transform = CGAffineTransform(scaleX: pressedScale, y: pressedScale)
        preview.transform.ty = (rect.midY - bubble.bounds.midY) * (pressedScale - 1)
      }
      menu.transform = CGAffineTransform(translationX: source.midX - destination.midX,
                                         y: source.maxY - menu.center.y)
        .scaledBy(x: 0.01, y: 0.01)
    } else {
      preview.alpha = 0
    }
    preview.mask = UIImageView(image: Self.edgeFade)
    updateFade(uncovered: true)
    bubble?.alpha = 0.01
    let menuEffect = menu.effect
    menu.effect = nil
    actionScroll.alpha = 0
    UIView.animate(withDuration: motion ? 0.05 : 0.15) {
      self.menu.effect = menuEffect
      self.actionScroll.alpha = 1
    }
    revealTray(over: destination, motion: motion)
    UIView.animate(withDuration: motion ? 0.42 : 0.15, delay: 0,
                   usingSpringWithDamping: 0.78, initialSpringVelocity: 0, options: [.allowUserInteraction]) {
      self.preview.alpha = 1
      self.preview.transform = .identity
      self.preview.frame = destination
      self.updateFade()
      self.menu.transform = .identity
    } completion: { _ in
      guard !self.closing else { return }
      self.opening = false
    }
    UIAccessibility.post(notification: .screenChanged, argument: tray.isHidden ? actions.arrangedSubviews.first : strip.arrangedSubviews.first)
  }

  private func revealTray(over message: CGRect, motion: Bool) {
    guard !tray.isHidden else { return }
    let effect = tray.effect
    tray.effect = nil
    strip.alpha = 0
    more.alpha = 0
    UIView.animate(withDuration: 0.15, delay: motion ? 0.1 : 0) {
      self.tray.effect = effect
      self.strip.alpha = 1
      self.more.alpha = 1
    }
    guard motion else { return }
    let frame = tray.frame
    let stripFrame = strip.frame
    let moreFrame = more.frame
    let tip = bubble?.outgoing == true ? message.minX : message.maxX
    let radius = frame.height / 2
    let origin = min(max(tip - radius, frame.minX), frame.maxX - frame.height)
    let offset = origin - frame.minX
    // Grow the glass from a circle. Counter-move the contents so their
    // centres stay put rather than squeezing emoji as the bar widens.
    tray.frame = CGRect(x: origin, y: frame.minY, width: frame.height, height: frame.height)
    strip.frame = stripFrame.offsetBy(dx: -offset, dy: 0)
    more.frame = moreFrame.offsetBy(dx: -offset, dy: 0)
    UIView.animate(withDuration: 0.5, delay: 0.11, usingSpringWithDamping: 0.78, initialSpringVelocity: 0,
                   options: [.allowUserInteraction]) {
      self.tray.frame = frame
      self.strip.frame = stripFrame
      self.more.frame = moreFrame
    }
    for item in strip.arrangedSubviews + [more] where !item.isHidden {
      let x = item === more ? moreFrame.midX : stripFrame.minX + item.center.x
      let distance = abs(x - (offset + radius)) / frame.width
      item.transform = CGAffineTransform(scaleX: 0.01, y: 0.01)
      UIView.animate(withDuration: 0.3, delay: 0.01 + 0.3 * distance,
                     usingSpringWithDamping: 0.68, initialSpringVelocity: 0, options: [.allowUserInteraction]) {
        item.transform = .identity
      }
    }
  }

  private func react(_ emoji: String, from label: UILabel?) {
    guard !closing, let bubble, !bubble.choices.isEmpty else { return }
    if !bubble.selectedReactions.contains(emoji) {
      ReactionPicker.remember(emoji)
      if let label, let window, !UIAccessibility.isReduceMotionEnabled {
        ReactionFlight.launch(emoji, from: label, to: bubble, in: window)
      }
    }
    UISelectionFeedbackGenerator().selectionChanged()
    dismiss(["action": "react", "emoji": emoji])
  }

  private func togglePicker() {
    guard let bubble else { return }
    if !expanded { restoreEditor() }
    previewText?.clearSelection()
    expanded.toggle()
    previewText?.isUserInteractionEnabled = !expanded
    if expanded {
      let extras = bubble.selectedReactions.filter { !bubble.choices.contains($0) }
      let picker = ReactionPicker(mine: bubble.selectedReactions, quick: bubble.choices + extras)
      picker.select = { [weak self] in self?.react($0, from: $1) }
      tray.contentView.insertSubview(picker, belowSubview: more)
      self.picker = picker
    } else {
      restoreEditor()
      picker?.removeFromSuperview()
      picker = nil
    }
    if expanded { strip.removeFromSuperview() }
    else { tray.contentView.insertSubview(strip, belowSubview: more) }
    more.setImage(UIImage(systemName: expanded ? "chevron.up.circle.fill" : "chevron.down.circle.fill"), for: .normal)
    more.accessibilityLabel = expanded ? "Collapse reactions" : "More reactions"
    menu.isHidden = expanded
    setNeedsLayout()
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.34, delay: 0,
                   usingSpringWithDamping: 0.88, initialSpringVelocity: 0) {
      self.layoutIfNeeded()
    }
  }

  private func restoreEditor() {
    guard picker?.editingView != nil || previewText?.isFirstResponder == true else { return }
    if previousEditor?.window !== window || previousEditor?.becomeFirstResponder() != true {
      picker?.endEditing(true)
    }
  }

  private func tapOutside() {
    if !expanded, let previewText, previewText.selectedRange.length > 0 || menu.isHidden {
      restoreEditor()
      previewText.clearSelection()
      setSelectingText(false)
    } else {
      dismiss()
    }
  }

  override func accessibilityPerformEscape() -> Bool {
    if expanded { togglePicker() } else { tapOutside() }
    return true
  }

  @objc func cancel() { dismiss(animated: false) }

  // The inverted list paints older cells above newer ones. As the snapshot
  // gives way to the live message, keep its branch in front until it lands.
  // Animate only the presentation layers so Fabric keeps its own z-order.
  private func liftForReturn(_ bubble: UIView, duration: TimeInterval) {
    let lift = CABasicAnimation(keyPath: "zPosition")
    lift.duration = duration
    var child = bubble
    while let parent = child.superview, !(parent is UIScrollView) {
      if parent.subviews.count > 1 {
        let top = (parent.subviews.map { $0.layer.zPosition }.max() ?? 0) + 1
        lift.fromValue = top
        lift.toValue = top
        child.layer.add(lift, forKey: "menuReturn")
      }
      child = parent
    }
  }

  // Reactions can grow the live footer immediately. Hand over the pixels
  // in one transaction and keep both effects off the moving message.
  // UIKit copies a visual effect's mask internally, so move the oversized
  // effect with the bubble instead of trying to animate the mask's path.
  private func revealLiveBubble(_ bubble: UIView, at target: CGRect) -> CGAffineTransform {
    let dx = preview.frame.minX - target.minX
    let dy = preview.frame.minY - target.minY
    let coverage = bounds.union(bounds.offsetBy(dx: dx, dy: dy))
    let hole = preview.frame.offsetBy(dx: -coverage.minX, dy: -coverage.minY)
    for view in [backdrop, dim] {
      view.frame = coverage
      let mask = UIView(frame: view.bounds)
      let cutout = CAShapeLayer()
      cutout.frame = mask.bounds
      let path = UIBezierPath(rect: mask.bounds)
      path.append(UIBezierPath(roundedRect: hole, cornerRadius: preview.layer.cornerRadius))
      cutout.fillRule = .evenOdd
      cutout.path = path.cgPath
      mask.layer.addSublayer(cutout)
      view.mask = mask
    }
    preview.isHidden = true
    bubble.transform = CGAffineTransform(translationX: dx, y: dy)
    bubble.alpha = 1
    return bubble.transform.inverted()
  }

  private func dismiss(_ payload: [String: String]? = nil, animated: Bool = true) {
    guard !closing else { return }
    closing = true
    if animated { restoreEditor() }
    previewText?.clearSelection()
    isUserInteractionEnabled = false
    // Queue the reaction immediately so the real bubble grows while it
    // travels back. Navigation and dialogs still wait for menu dismissal.
    let reacting = payload?["action"] == "react"
    let immediate = reacting || payload?["action"] == "copy" || payload?["action"] == "copyMedia" || payload?["action"] == "copyLink"
    if immediate, let payload { bubble?.onAction(payload) }
    let duration = animated ? (reacting ? 0.25 : 0.2) : 0
    // Fade glyphs first. Fading a UIVisualEffectView's alpha directly
    // drops its material before the labels and leaves floating text.
    let fade = reacting ? duration * 0.32 : duration * 0.7
    UIView.animate(withDuration: fade * 0.52, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
      self.actionScroll.alpha = 0
      self.strip.alpha = 0
      self.more.alpha = 0
      self.picker?.alpha = 0
    }
    UIView.animate(withDuration: fade, delay: 0, options: [.beginFromCurrentState, .curveEaseIn]) {
      self.tray.effect = nil
      self.menu.effect = nil
    }
    bringSubviewToFront(preview)
    var returnFrame: CGRect?
    var backdropTravel: CGAffineTransform?
    if animated, !UIAccessibility.isReduceMotionEnabled, let bubble, !preview.isHidden {
      let target = bubble.convert(bubble.bounds, to: self).intersection(bounds)
      if !target.isEmpty, target.size == source.size {
        returnFrame = target
        if reacting, !opening, preview.bounds.size == target.size, preview.contentOffset == .zero,
           !croppedTop, !croppedBottom {
          liftForReturn(bubble, duration: duration)
          backdropTravel = revealLiveBubble(bubble, at: target)
        }
      }
    }
    // A normal dismissal (including an interrupted lift or a scrolled
    // preview) keeps the sharp snapshot above the blur until it lands.
    UIView.animate(withDuration: reacting ? fade : duration, delay: 0,
                   options: [.beginFromCurrentState, .curveEaseInOut]) {
      self.backdrop.effect = nil
      self.dim.alpha = 0
      if returnFrame == nil {
        self.preview.alpha = 0
        self.bubble?.alpha = 1
      }
    }
    UIView.animate(withDuration: duration, delay: 0, options: [.beginFromCurrentState, .curveEaseInOut]) {
      if let backdropTravel {
        self.backdrop.transform = backdropTravel
        self.dim.transform = backdropTravel
        self.bubble?.transform = .identity
      }
      if let returnFrame {
        let travel = returnFrame.minY - self.preview.frame.minY
        self.preview.transform = .identity
        self.preview.contentOffset = .zero
        self.preview.frame = returnFrame
        self.updateFade(uncovered: true)
        self.tray.transform = CGAffineTransform(translationX: 0, y: travel)
          .scaledBy(x: 0.9, y: 0.9)
        self.menu.transform = CGAffineTransform(translationX: 0, y: returnFrame.maxY - self.menu.center.y)
          .scaledBy(x: 0.01, y: 0.01)
      }
    } completion: { _ in
      self.bubble?.alpha = 1
      self.removeFromSuperview()
      UIAccessibility.post(notification: .screenChanged, argument: self.bubble)
      if let payload, !immediate { self.bubble?.onAction(payload) }
    }
  }
}

private extension UIView {
  func messageSubview(_ identifier: String) -> UIView? {
    if accessibilityIdentifier == identifier { return self }
    for child in subviews {
      if let body = child.messageSubview(identifier) { return body }
    }
    return nil
  }

  var mediaReactions: UIView? {
    if accessibilityIdentifier == "media-reactions" { return self }
    for child in subviews {
      if let pills = child.mediaReactions { return pills }
    }
    return nil
  }

  var editingView: UIView? {
    if isFirstResponder && self is UITextInput { return self }
    for child in subviews {
      if let editor = child.editingView { return editor }
    }
    return nil
  }
}
