import AVFoundation
import Photos
import UniformTypeIdentifiers

/// Only the native picker can supply a Live Photo pair. Keep the handle
/// private and defer the iCloud movie download until the sender opts in.
struct LivePhotoSource {
  let write: (URL) async throws -> Void

  static func library(_ asset: PHAsset) -> LivePhotoSource? {
    guard asset.mediaSubtypes.contains(.photoLive), asset.playbackStyle == .livePhoto,
          asset.playbackVariation == .none, let date = asset.modificationDate else { return nil }
    let resources = PHAssetResource.assetResources(for: asset)
    guard let movie = pairedIndex(resources.map(\.type), adjusted: asset.hasAdjustments) else { return nil }
    return LivePhotoSource { url in
      // Don't combine an old draft preview with a newer movie, or use a
      // still-accessible original resource after the selection was edited.
      func checkRevision() throws {
        let current = PHAsset.fetchAssets(withLocalIdentifiers: [asset.localIdentifier], options: nil).firstObject
        guard current?.modificationDate == date, current?.playbackStyle == .livePhoto,
              current?.hasAdjustments == asset.hasAdjustments else { throw CocoaError(.fileReadNoPermission) }
      }
      try checkRevision()
      try await copy(resources[movie], to: url)
      try checkRevision()
    }
  }

  static func picker(_ provider: NSItemProvider) -> LivePhotoSource? {
    // PHPicker supplies its own current representation even without a
    // library grant. Don't ask for permission or fetch a different asset.
    guard provider.canLoadObject(ofClass: PHLivePhoto.self) else { return nil }
    return LivePhotoSource { url in
      let progress = Progress(totalUnitCount: 1)
      let live: PHLivePhoto = try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { continuation in
          let request = provider.loadObject(ofClass: PHLivePhoto.self) { object, error in
            if let live = object as? PHLivePhoto { continuation.resume(returning: live) }
            else { continuation.resume(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
          }
          progress.addChild(request, withPendingUnitCount: 1)
          if progress.isCancelled { request.cancel() }
        }
      } onCancel: { progress.cancel() }
      try Task.checkCancellation()
      defer { withExtendedLifetime(live) {} }
      let resources = PHAssetResource.assetResources(for: live)
      guard let movie = pairedIndex(resources.map(\.type), adjusted: false) else {
        throw CocoaError(.fileReadCorruptFile)
      }
      try await copy(resources[movie], to: url)
    }
  }

  static func pairedIndex(_ types: [PHAssetResourceType], adjusted: Bool) -> Int? {
    let rendered = types.indices.filter { types[$0] == .fullSizePairedVideo }
    if rendered.count == 1 { return rendered.first }
    // An edit can mute or trim motion. Only accept a bare original pair
    // when there are no adjustments or auxiliary edit resources.
    guard !adjusted, types.count == 2, types.contains(.photo) else { return nil }
    return types.firstIndex(of: .pairedVideo)
  }

  private static func copy(_ resource: PHAssetResource, to url: URL) async throws {
    try Task.checkCancellation()
    try Data().write(to: url, options: [.withoutOverwriting, .completeFileProtection])
    let file = try FileHandle(forWritingTo: url)
    defer { try? file.close() }
    let manager = PHAssetResourceManager.default()
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = true
    let progress = Progress(totalUnitCount: 1)
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
        // PhotoKit serializes data and completion callbacks.
        var remaining = MotionAttachment.inputLimit
        var failure: Error?
        let request = manager.requestData(for: resource, options: options) { data in
          guard failure == nil, !progress.isCancelled else { return }
          do {
            guard data.count <= remaining else { throw CocoaError(.fileReadTooLarge) }
            try file.write(contentsOf: data)
            remaining -= data.count
          } catch {
            failure = error
            progress.cancel()
          }
        } completionHandler: { error in
          if let error = failure ?? error { continuation.resume(throwing: error) }
          else { continuation.resume() }
        }
        progress.cancellationHandler = { manager.cancelDataRequest(request) }
      }
    } onCancel: { progress.cancel() }
    try Task.checkCancellation()
  }
}

// Keep full-resolution and iCloud requests behind PhotoGrid's bounded import queue.
enum RecentAssetProvider {
  // Only a single unedited still has a verifiable original in this picker.
  // A Photos composition, RAW pair or Live Photo can include other resources.
  static func originalName(for asset: PHAsset) -> String? {
    guard asset.mediaType == .image, !asset.hasAdjustments, !asset.mediaSubtypes.contains(.photoLive)
    else { return nil }
    let resources = PHAssetResource.assetResources(for: asset)
    guard resources.count == 1, let raw = resources.first, raw.type == .photo,
          let type = UTType(raw.uniformTypeIdentifier), [UTType.jpeg, .png, .heic].contains(type),
          let ext = type.preferredFilenameExtension else { return nil }
    return "Photo." + ext
  }

  static func provider(for asset: PHAsset) -> NSItemProvider {
    let provider = NSItemProvider()
    switch asset.mediaType {
    case .image:
      // Photos returns the rendered version of edits, otherwise the original
      // bytes (including every GIF frame). Foundation owns the temporary file.
      let gif = !asset.hasAdjustments && PHAssetResource.assetResources(for: asset).contains {
        $0.type == .photo && $0.uniformTypeIdentifier == UTType.gif.identifier
      }
      let type: UTType = gif ? .gif : .image
      provider.registerDataRepresentation(forTypeIdentifier: type.identifier, visibility: .ownProcess) { finish in
        let progress = Progress(totalUnitCount: 1)
        let options = PHImageRequestOptions()
        options.version = .current
        options.isNetworkAccessAllowed = true
        let manager = PHImageManager.default()
        let id = manager.requestImageDataAndOrientation(for: asset, options: options) { data, _, _, info in
          // PhotoKit calls back on main. Let Foundation materialize the file off it.
          let error = failure(info)
          DispatchQueue.global(qos: .userInitiated).async {
            defer { progress.completedUnitCount = 1 }
            if progress.isCancelled { return finish(nil, CancellationError()) }
            if let error { return finish(nil, error) }
            guard let data, !data.isEmpty else { return finish(nil, CocoaError(.fileReadCorruptFile)) }
            finish(data, nil)
          }
        }
        progress.cancellationHandler = { manager.cancelImageRequest(id) }
        return progress
      }
    case .video:
      provider.registerFileRepresentation(forTypeIdentifier: UTType.movie.identifier,
                                          fileOptions: [], visibility: .ownProcess) { finish in
        let progress = Progress(totalUnitCount: 1)
        let options = PHVideoRequestOptions()
        options.version = .current
        options.deliveryMode = .highQualityFormat
        options.isNetworkAccessAllowed = true
        let manager = PHImageManager.default()
        let id = manager.requestAVAsset(forVideo: asset, options: options) { video, mix, info in
          let complete: @Sendable (URL?, Error?) -> Void = { url, error in
            defer { progress.completedUnitCount = 1 }
            if progress.isCancelled { return finish(nil, false, CancellationError()) }
            finish(url, false, error)
          }
          if let error = failure(info) { return complete(nil, error) }
          if progress.isCancelled { return complete(nil, CancellationError()) }
          // Borrow the Photos URL only while the provider copies it.
          if let file = video as? AVURLAsset, file.url.isFileURL, mix == nil {
            return complete(file.url, nil)
          }
          // Slow-motion and other edits can be compositions without a file URL.
          guard let video, let session = AVAssetExportSession(asset: video, presetName: AVAssetExportPresetHighestQuality),
                session.supportedFileTypes.contains(.mov) else {
            return complete(nil, CocoaError(.fileReadUnknown))
          }
          let output = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
          session.outputFileType = .mov
          session.outputURL = output
          session.audioMix = mix
          let export = Progress(totalUnitCount: 1)
          progress.addChild(export, withPendingUnitCount: 1)
          export.cancellationHandler = { session.cancelExport() }
          session.exportAsynchronously {
            // No .openInPlace option. The provider copies before finish returns.
            defer { try? FileManager.default.removeItem(at: output) }
            if session.status == .completed { complete(output, nil) }
            else { complete(nil, session.error ?? CocoaError(.fileWriteUnknown)) }
          }
          if progress.isCancelled { session.cancelExport() }
        }
        progress.cancellationHandler = { manager.cancelImageRequest(id) }
        return progress
      }
    default:
      break
    }
    return provider
  }

  private static func failure(_ info: [AnyHashable: Any]?) -> Error? {
    if info?[PHImageCancelledKey] as? Bool == true { return CancellationError() }
    return info?[PHImageErrorKey] as? Error
  }
}
