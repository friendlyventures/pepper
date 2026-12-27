import Photos
import UIKit

// PhotosUI's embedded picker owns its scrolling in a remote process. With
// permission, use one collection for the camera and the visible recent assets.
final class RecentMediaStrip: UICollectionView, UICollectionViewDataSource, UICollectionViewDelegateFlowLayout,
                              PHPhotoLibraryChangeObserver {
  private let camera: CameraTile
  private let videos: Bool
  private let limited: Bool
  private var assets: PHFetchResult<PHAsset>?
  private let images = PHCachingImageManager()
  private var selected: [String] = []
  var choose: ((PHAsset, UIImage?) -> Void)?
  var manage: (() -> Void)?

  init(camera: CameraTile, videos: Bool, limited: Bool) {
    self.camera = camera
    self.videos = videos
    self.limited = limited
    let layout = UICollectionViewFlowLayout()
    layout.scrollDirection = .horizontal
    layout.minimumLineSpacing = 2
    layout.minimumInteritemSpacing = 2
    super.init(frame: .zero, collectionViewLayout: layout)
    accessibilityIdentifier = "photo-grid"
    backgroundColor = .clear
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    register(RecentCell.self, forCellWithReuseIdentifier: "asset")
    register(UICollectionReusableView.self, forSupplementaryViewOfKind: UICollectionView.elementKindSectionHeader,
             withReuseIdentifier: "camera")
    dataSource = self
    delegate = self
    PHPhotoLibrary.shared().register(self)
    refresh()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  deinit { PHPhotoLibrary.shared().unregisterChangeObserver(self) }

  nonisolated func photoLibraryDidChange(_ change: PHChange) {
    DispatchQueue.main.async { [weak self] in
      guard let self, let assets = self.assets, change.changeDetails(for: assets) != nil else { return }
      self.refresh()
    }
  }

  func refresh() {
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    options.fetchLimit = 120
    let types = videos ? [PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue] : [PHAssetMediaType.image.rawValue]
    options.predicate = NSPredicate(format: "mediaType IN %@", types)
    assets = PHAsset.fetchAssets(with: options)
    reloadData()
  }

  func updateSelection(_ ids: [String]) {
    guard ids != selected else { return }
    selected = ids
    for cell in visibleCells.compactMap({ $0 as? RecentCell }) { cell.updateSelection(ids) }
  }

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    (assets?.count ?? 0) + (limited ? 1 : 0)
  }

  // Keep a usable tap target when a flick ends close to the leading edge.
  // Once the camera has gone by, leave normal photo scrolling untouched.
  private var cameraWidth: CGFloat { min(bounds.width / 3, bounds.height * 0.68) + 2 }

  func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint,
                                 targetContentOffset: UnsafeMutablePointer<CGPoint>) {
    let x = targetContentOffset.pointee.x
    guard x > 0, x < cameraWidth else { return }
    targetContentOffset.pointee.x = velocity.x < 0 || (velocity.x == 0 && x < cameraWidth / 2)
      ? 0 : min(cameraWidth, max(0, contentSize.width - bounds.width))
  }

  func collectionView(_ collectionView: UICollectionView, layout: UICollectionViewLayout,
                      referenceSizeForHeaderInSection section: Int) -> CGSize {
    CGSize(width: cameraWidth, height: bounds.height)
  }

  func collectionView(_ collectionView: UICollectionView, viewForSupplementaryElementOfKind kind: String,
                      at indexPath: IndexPath) -> UICollectionReusableView {
    dequeueReusableSupplementaryView(ofKind: kind, withReuseIdentifier: "camera", for: indexPath)
  }

  func collectionView(_ collectionView: UICollectionView, willDisplaySupplementaryView view: UICollectionReusableView,
                      forElementKind elementKind: String, at indexPath: IndexPath) {
    camera.frame = view.bounds.inset(by: UIEdgeInsets(top: 0, left: 0, bottom: 0, right: 2))
    camera.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(camera)
  }

  func collectionView(_ collectionView: UICollectionView, didEndDisplayingSupplementaryView view: UICollectionReusableView,
                      forElementOfKind elementKind: String, at indexPath: IndexPath) {
    if camera.superview === view { camera.removeFromSuperview() }
  }

  func collectionView(_ collectionView: UICollectionView, layout: UICollectionViewLayout,
                      sizeForItemAt indexPath: IndexPath) -> CGSize {
    let side = bounds.height >= 128 ? floor((bounds.height - 2) / 2) : bounds.height
    return CGSize(width: side, height: side)
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = dequeueReusableCell(withReuseIdentifier: "asset", for: indexPath) as! RecentCell
    if let assets, indexPath.item < assets.count {
      cell.show(assets.object(at: indexPath.item), manager: images)
      cell.updateSelection(selected)
    } else {
      cell.showManage()
    }
    return cell
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    deselectItem(at: indexPath, animated: false)
    guard let assets, indexPath.item < assets.count else {
      manage?()
      return
    }
    let cell = cellForItem(at: indexPath) as? RecentCell
    choose?(assets.object(at: indexPath.item), cell?.preview)
  }

  override func touchesShouldCancel(in view: UIView) -> Bool {
    view is CameraTile || super.touchesShouldCancel(in: view)
  }
}

private final class RecentCell: UICollectionViewCell {
  private let thumbnail = UIImageView()
  var preview: UIImage? { thumbnail.contentMode == .scaleAspectFill ? thumbnail.image : nil }
  private let badge = UILabel()
  private let duration = UILabel()
  private var identifier: String?
  private var request: PHImageRequestID?
  private weak var manager: PHImageManager?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isAccessibilityElement = true
    backgroundColor = .secondarySystemGroupedBackground
    thumbnail.clipsToBounds = true
    thumbnail.frame = contentView.bounds
    thumbnail.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    contentView.addSubview(thumbnail)
    for label in [badge, duration] {
      label.translatesAutoresizingMaskIntoConstraints = false
      label.textAlignment = .center
      label.textColor = .white
      label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
      label.clipsToBounds = true
      contentView.addSubview(label)
    }
    badge.backgroundColor = .systemBlue
    badge.layer.cornerRadius = 11
    badge.layer.borderWidth = 1.5
    badge.layer.borderColor = UIColor.white.cgColor
    duration.backgroundColor = UIColor.black.withAlphaComponent(0.58)
    duration.layer.cornerRadius = 4
    NSLayoutConstraint.activate([
      badge.widthAnchor.constraint(equalToConstant: 22),
      badge.heightAnchor.constraint(equalToConstant: 22),
      badge.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4),
      badge.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -4),
      duration.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4),
      duration.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -4),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func prepareForReuse() {
    super.prepareForReuse()
    if let request { manager?.cancelImageRequest(request) }
    request = nil
    identifier = nil
    thumbnail.image = nil
  }

  func show(_ asset: PHAsset, manager: PHImageManager) {
    identifier = asset.localIdentifier
    self.manager = manager
    thumbnail.contentMode = .scaleAspectFill
    let video = asset.mediaType == .video
    accessibilityLabel = video ? "Video" : "Photo"
    duration.isHidden = !video
    let seconds = Int(asset.duration.rounded())
    duration.text = String(format: " %d:%02d ", seconds / 60, seconds % 60)
    let side = bounds.height * traitCollection.displayScale
    request = manager.requestImage(for: asset, targetSize: CGSize(width: side, height: side),
                                  contentMode: .aspectFill, options: nil) { [weak self] image, _ in
      guard let self, self.identifier == asset.localIdentifier else { return }
      self.thumbnail.image = image ?? UIImage(systemName: "icloud")
      self.thumbnail.contentMode = image == nil ? .center : .scaleAspectFill
    }
  }

  func updateSelection(_ ids: [String]) {
    let index = identifier.flatMap { ids.firstIndex(of: $0) }
    accessibilityTraits = index == nil ? .button : [.button, .selected]
    badge.isHidden = index == nil
    badge.text = index.map { String($0 + 1) }
    thumbnail.alpha = index == nil ? 1 : 0.6
  }

  func showManage() {
    accessibilityLabel = "Manage photo access"
    thumbnail.contentMode = .center
    thumbnail.image = UIImage(systemName: "plus.circle")
    duration.isHidden = true
    updateSelection([])
  }
}
