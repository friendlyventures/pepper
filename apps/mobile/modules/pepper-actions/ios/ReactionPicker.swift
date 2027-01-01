import UIKit

final class ReactionPicker: UIView, UICollectionViewDataSource, UICollectionViewDelegate, UITextFieldDelegate {
  private static var recent: [String] = []
  private static var account = ""

  static func activate(_ accountId: String) {
    DispatchQueue.global(qos: .userInitiated).async { _ = ReactionCatalog.groups }
    guard account != accountId else { return }
    account = accountId
    recent.removeAll()
  }

  private let categories: [Category]
  private let search = UISearchTextField()
  private let empty = UILabel()
  private let quick: [String]
  private var matches: [String]?
  private var items: [String] {
    if let matches { return matches }
    return categories.isEmpty ? [] : categories[index].emoji
  }
  private let tabs = UIScrollView()
  private let buttons = UIStackView()
  private let layout = UICollectionViewFlowLayout()
  private lazy var grid = UICollectionView(frame: .zero, collectionViewLayout: layout)
  private let mine: [String]
  private var index = 0
  var select: ((String, UILabel?) -> Void)?

  init(mine: [String], quick: [String]) {
    self.quick = quick
    self.mine = mine
    var groups = ReactionCatalog.groups
    if !Self.recent.isEmpty {
      groups.insert(Category(name: "Recent", emoji: Self.recent), at: 0)
      index = min(1, groups.count - 1)
    }
    categories = groups
    super.init(frame: .zero)
    tabs.showsHorizontalScrollIndicator = false
    tabs.addSubview(buttons)
    addSubview(tabs)
    buttons.distribution = .fillEqually
    for (i, group) in categories.enumerated() {
      let button = UIButton(type: .system)
      button.setImage(UIImage(systemName: group.icon), for: .normal)
      button.accessibilityLabel = group.name
      button.layer.cornerRadius = 18
      button.addAction(UIAction { [weak self] _ in self?.choose(i) }, for: .touchUpInside)
      buttons.addArrangedSubview(button)
    }
    search.placeholder = "Search emoji"
    search.accessibilityLabel = search.placeholder
    search.accessibilityIdentifier = "reaction-search"
    search.autocorrectionType = .no
    search.spellCheckingType = .no
    search.autocapitalizationType = .none
    search.returnKeyType = .search
    search.delegate = self
    search.addAction(UIAction { [weak self] _ in self?.filterEmoji() }, for: .editingChanged)
    addSubview(search)

    empty.text = "No emoji found"
    empty.textAlignment = .center
    empty.textColor = .secondaryLabel
    empty.font = .preferredFont(forTextStyle: .subheadline)
    empty.isHidden = true
    addSubview(empty)

    grid.backgroundColor = .clear
    grid.contentInsetAdjustmentBehavior = .never
    grid.showsVerticalScrollIndicator = false
    grid.register(EmojiCell.self, forCellWithReuseIdentifier: "emoji")
    grid.delegate = self
    grid.dataSource = self
    layout.minimumInteritemSpacing = 0
    layout.minimumLineSpacing = 0
    addSubview(grid)
    updateSelection()
  }

  required init?(coder: NSCoder) { fatalError() }

  static func remember(_ emoji: String) {
    recent.removeAll { $0 == emoji }
    recent.insert(emoji, at: 0)
    if recent.count > 21 { recent.removeLast() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // On very short displays, put search next to the collapse button rather
    // than losing the last row of results behind a landscape keyboard.
    let compact = bounds.height < 144
    tabs.isHidden = compact
    tabs.frame = CGRect(x: 0, y: 0, width: max(0, bounds.width - 44), height: 44)
    buttons.frame = CGRect(x: 0, y: 0, width: CGFloat(categories.count) * 44, height: 44)
    tabs.contentSize = buttons.frame.size
    search.frame = CGRect(x: 6, y: compact ? 3 : 46, width: max(0, bounds.width - (compact ? 52 : 12)), height: 38)
    let top = search.frame.maxY + 4
    grid.frame = CGRect(x: 0, y: top, width: bounds.width, height: max(0, bounds.height - top))
    empty.frame = grid.frame
    let columns = max(1, floor(bounds.width / 44))
    layout.itemSize = CGSize(width: floor(bounds.width / columns), height: 44)
    if !categories.isEmpty {
      tabs.scrollRectToVisible(buttons.arrangedSubviews[index].frame, animated: false)
    }
  }

  private func filterEmoji() {
    matches = ReactionCatalog.search(search.text ?? "", quick: quick)
    empty.isHidden = !items.isEmpty
    updateSelection()
    grid.contentOffset = .zero
    grid.reloadData()
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    if let first = matches?.first { select?(first, emojiLabel(at: IndexPath(item: 0, section: 0))) }
    return false
  }

  private func choose(_ i: Int) {
    index = i
    search.text = nil
    matches = nil
    empty.isHidden = true
    updateSelection()
    tabs.scrollRectToVisible(buttons.arrangedSubviews[i].frame.insetBy(dx: -12, dy: 0), animated: true)
    grid.contentOffset = .zero
    grid.reloadData()
  }

  private func updateSelection() {
    for (i, button) in buttons.arrangedSubviews.enumerated() {
      let selected = matches == nil && i == index
      button.tintColor = selected ? .label : .secondaryLabel
      button.backgroundColor = selected ? .secondarySystemFill : .clear
      button.accessibilityTraits = selected ? [.button, .selected] : .button
    }
  }

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    items.count
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
    let cell = grid.dequeueReusableCell(withReuseIdentifier: "emoji", for: path) as! EmojiCell
    let emoji = items[path.item]
    cell.configure(emoji, selected: mine.contains(emoji))
    return cell
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt path: IndexPath) {
    select?(items[path.item], emojiLabel(at: path))
  }

  private func emojiLabel(at path: IndexPath) -> UILabel? {
    (grid.cellForItem(at: path) as? EmojiCell)?.label
  }
}

private final class EmojiCell: UICollectionViewCell {
  let label = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isAccessibilityElement = true
    label.font = .systemFont(ofSize: 26)
    label.textAlignment = .center
    label.frame = contentView.bounds.insetBy(dx: 2, dy: 2)
    label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    label.layer.cornerRadius = 20
    label.clipsToBounds = true
    contentView.addSubview(label)
  }

  required init?(coder: NSCoder) { fatalError() }

  func configure(_ emoji: String, selected: Bool) {
    label.text = emoji
    label.backgroundColor = selected ? .secondarySystemFill : .clear
    accessibilityLabel = (selected ? "Remove reaction " : "React with ") + emoji
    accessibilityTraits = selected ? [.button, .selected] : .button
  }

  override var isHighlighted: Bool {
    didSet { label.alpha = isHighlighted ? 0.5 : 1 }
  }
}
