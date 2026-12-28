import Intents
import SwiftUI
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    guard let context = extensionContext else { return }
    let host = UIHostingController(rootView: ShareSheet(context: context))
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
  }
}

private struct ShareSheet: View {
  let context: NSExtensionContext
  @State private var directory: ShareDirectory?
  @State private var peer: String?
  @State private var search = ""
  @State private var text = ""
  @State private var media: [[String: Any]] = []
  @State private var file: ShareInput.DraftFile?
  @State private var original: ShareInput.FileSource?
  @State private var attachOriginal = false
  @State private var error: String?
  @State private var ready = false
  @State private var saving = false

  var body: some View {
    NavigationStack {
      Group {
        if let error {
          VStack(spacing: 12) {
            Text(error).foregroundStyle(.secondary)
            if original != nil {
              Text("The original file may include location and other metadata.").font(.subheadline)
              Button("Attach as File") { attachOriginal = true }
                .buttonStyle(.borderedProminent).disabled(attachOriginal)
            }
          }.multilineTextAlignment(.center).padding()
        } else if let directory {
          List {
            Section {
              if !ready {
                ProgressView("Preparing…")
              } else {
                if let document = file?.document {
                  Label {
                    VStack(alignment: .leading) {
                      Text(document.name).lineLimit(2).truncationMode(.middle)
                      Text(document.size.formatted(.byteCount(style: .file)))
                        .font(.subheadline).foregroundStyle(.secondary)
                    }
                  } icon: {
                    Image(systemName: "doc").font(.title2)
                  }
                } else if !media.isEmpty {
                  ScrollView(.horizontal) {
                    HStack {
                      ForEach(media.indices, id: \.self) { index in
                        let item = media[index]
                        if let preview = (item["poster"] ?? item["jpeg"]) as? String,
                           let bytes = Data(base64Encoded: preview), let image = UIImage(data: bytes)?
                             .preparingThumbnail(of: CGSize(width: 260, height: 260)) {
                          Image(uiImage: image).resizable().scaledToFill()
                            .frame(width: 86, height: 86).clipShape(RoundedRectangle(cornerRadius: 12))
                            .overlay(alignment: .bottomLeading) {
                              if let kind = item["kind"] as? String {
                                Text(kind == "gif" ? "GIF" : "Video").font(.caption.bold())
                                  .padding(4).background(.thinMaterial, in: Capsule()).padding(4)
                              }
                            }
                        }
                      }
                    }
                  }.scrollIndicators(.hidden)
                }
                TextField(file == nil ? "Message" : "Caption", text: $text, axis: .vertical).lineLimit(1...6)
              }
            } footer: {
              if bodyText.utf8.count > 4000 {
                Text("Shorten your message.").foregroundStyle(.red)
              } else {
                Text("Queued messages send when you open Pepper.")
              }
            }
            Section("To") {
              if directory.targets.count > 6 {
                TextField("Search chats", text: $search)
              }
              ForEach(matches(directory), id: \.id) { target in
                Button {
                  search = ""
                  peer = target.id
                } label: {
                  HStack(spacing: 12) {
                    if target.saved == true {
                      Image(systemName: "bookmark.fill").font(.system(size: 18)).foregroundStyle(.white)
                        .frame(width: 36, height: 36).background(Color(red: 0.44, green: 0.13, blue: 0.80), in: Circle())
                    } else if let photo = target.photo, let data = Data(base64Encoded: photo), let image = UIImage(data: data) {
                      Image(uiImage: image).resizable().scaledToFill()
                        .frame(width: 36, height: 36).clipShape(Circle())
                    } else {
                      Text(target.name.split(whereSeparator: \.isWhitespace).prefix(2)
                        .map { String($0.prefix(1)) }.joined().uppercased())
                        .font(.subheadline.bold()).foregroundStyle(.white)
                        .frame(width: 36, height: 36).background(.indigo.gradient, in: Circle())
                    }
                    Text(target.name).foregroundStyle(.primary)
                    Spacer()
                    if peer == target.id { Image(systemName: "checkmark").foregroundStyle(.tint) }
                  }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(target.name)
                  .accessibilityAddTraits(peer == target.id ? .isSelected : [])
              }
            }
          }.scrollIndicators(.hidden).scrollDismissesKeyboard(.interactively).disabled(saving)
        } else {
          ProgressView()
        }
      }
      .navigationTitle("Pepper").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            file = nil
            context.cancelRequest(withError: CocoaError(.userCancelled))
          }.disabled(saving)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: send) {
            if saving { ProgressView() } else { Text("Send") }
          }.disabled(!ready || error != nil || saving || peer == nil || !search.isEmpty ||
            (file == nil && media.isEmpty && bodyText.isEmpty) || bodyText.utf8.count > 4000)
        }
      }
    }
    .task(id: attachOriginal) { await prepare() }
  }

  private var bodyText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func matches(_ directory: ShareDirectory) -> [ShareTarget] {
    if !search.isEmpty { return directory.targets.filter { $0.name.localizedCaseInsensitiveContains(search) } }
    guard let selected = directory.targets.first(where: { $0.id == peer }) else { return directory.targets }
    return [selected] + directory.targets.filter { $0.id != selected.id }
  }

  private func send() {
    guard let directory, let peer, !saving else { return }
    saving = true
    Task {
      do {
        let inbox = try ShareInbox.open()
        if let draft = file {
          let caption = bodyText
          try await Task.detached(priority: .userInitiated) {
            try inbox.enqueue(session: directory.session, peer: peer, text: caption, media: [], file: draft.document)
          }.value
          file = nil
        } else {
          try inbox.enqueue(session: directory.session, peer: peer, text: bodyText, media: media)
        }
        await inbox.remindIfPending()
        context.completeRequest(returningItems: nil)
      } catch {
        file = nil
        self.error = "Couldn’t queue your message. Open Pepper and try again."
        saving = false
      }
    }
  }

  @MainActor
  private func prepare() async {
    guard !ready else { return }
    if attachOriginal {
      guard let original else { return }
      error = nil
      self.original = nil
      await prepareFile(original)
      return
    }
    guard let book = try? ShareInbox.open().read(), !book.targets.isEmpty else {
      error = "Open Pepper to refresh your chats, then try sharing again."
      return
    }
    let intent = context.intent as? INSendMessageIntent
    peer = book.suggested(intent?.conversationIdentifier)?.id
    directory = book
    do {
      let input = try await ShareInput.read(context.inputItems.compactMap { $0 as? NSExtensionItem })
      text = input.text
      if let source = input.file {
        await prepareFile(source)
        return
      }
      original = input.mediaAsFile
      for provider in input.media {
        try Task.checkCancellation()
        var attachment: [String: Any]? = await withCheckedContinuation { continuation in
          _ = AppleMediaProvider.load(provider, fromPicker: true) { continuation.resume(returning: $0) }
        }
        // UIActivityViewController can pass an in-memory UIImage rather
        // than a file. Never flatten a GIF or movie to its poster.
        if attachment == nil && AppleMediaProvider.type(provider) == .image {
          let value = try await provider.loadItem(forTypeIdentifier: UTType.image.identifier)
          if let image = value as? UIImage, image.images == nil,
             let preview = await image.byPreparingThumbnail(ofSize: CGSize(width: 1600, height: 1600)),
             let data = preview.pngData() {
            attachment = PhotoJPEG.encode(data: data)
          } else if let data = value as? Data {
            attachment = try await MotionAttachment.image(data)
          }
        }
        guard let attachment else { throw CocoaError(.fileReadCorruptFile) }
        media.append(attachment)
      }
      original = nil
      guard !text.isEmpty || !media.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
      ready = true
    } catch ShareInput.InputError.mixedFiles {
      error = "Share one file at a time, separately from photos and videos."
    } catch ShareInput.InputError.tooManyMedia {
      error = "Share up to six photos or videos at a time."
    } catch {
      self.error = original == nil ? "Couldn’t prepare this share." : "Couldn’t prepare this photo or video."
    }
  }

  @MainActor
  private func prepareFile(_ source: ShareInput.FileSource) async {
    do {
      let draft = try await ShareInput.DraftFile.prepare(source)
      try Task.checkCancellation()
      file = draft
      ready = true
    } catch ShareInput.InputError.emptyFile {
      error = "This file is empty."
    } catch ShareInput.InputError.fileTooLarge {
      error = "Choose a file up to 4 GB."
    } catch CocoaError.fileWriteOutOfSpace {
      error = "Free some space on this device and try again."
    } catch {
      self.error = "Couldn’t open this file."
    }
  }
}
