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
  @State private var error: String?
  @State private var ready = false
  @State private var saving = false

  var body: some View {
    NavigationStack {
      Group {
        if let error {
          Text(error).foregroundStyle(.secondary).multilineTextAlignment(.center).padding()
        } else if let directory {
          List {
            Section {
              if !ready {
                ProgressView("Preparing…")
              } else {
                if !media.isEmpty {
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
                TextField("Message", text: $text, axis: .vertical).lineLimit(1...6)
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
          }.scrollIndicators(.hidden).scrollDismissesKeyboard(.interactively)
        } else {
          ProgressView()
        }
      }
      .navigationTitle("Pepper").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { context.cancelRequest(withError: CocoaError(.userCancelled)) }.disabled(saving)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Send", action: send)
            .disabled(!ready || error != nil || saving || peer == nil || !search.isEmpty ||
              (media.isEmpty && bodyText.isEmpty) || bodyText.utf8.count > 4000)
        }
      }
      .task { await prepare() }
    }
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
    do {
      let inbox = try ShareInbox.open()
      try inbox.enqueue(session: directory.session, peer: peer, text: bodyText, media: media)
      Task {
        await inbox.remindIfPending()
        context.completeRequest(returningItems: nil)
      }
    } catch {
      self.error = "Couldn’t queue your message. Open Pepper and try again."
      saving = false
    }
  }

  @MainActor
  private func prepare() async {
    guard let book = try? ShareInbox.open().read(), !book.targets.isEmpty else {
      error = "Open Pepper and start a chat before sharing."
      return
    }
    let intent = context.intent as? INSendMessageIntent
    peer = book.suggested(intent?.conversationIdentifier)?.id
    directory = book
    var parts: [String] = []
    do {
      for item in context.inputItems.compactMap({ $0 as? NSExtensionItem }) {
        let providers = item.attachments ?? []
        if providers.isEmpty, let value = item.attributedContentText?.string { parts.append(value) }
        for provider in providers {
          try Task.checkCancellation()
          if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) &&
            !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
             let url = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !url.isFileURL {
            parts.append(url.absoluteString)
          } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
            guard media.count < 6 else { throw CocoaError(.fileReadTooLarge) }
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
              } else if let url = value as? URL {
                attachment = try await MotionAttachment.image(url)
              }
            }
            guard let attachment else { throw CocoaError(.fileReadCorruptFile) }
            media.append(attachment)
          } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            guard let value = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String
            else { throw CocoaError(.fileReadUnsupportedScheme) }
            parts.append(value)
          } else {
            throw CocoaError(.fileReadUnsupportedScheme)
          }
        }
      }
      text = parts.joined(separator: "\n")
      guard !text.isEmpty || !media.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
      ready = true
    } catch {
      self.error = "Couldn’t prepare this share. Try text, a link, or up to six photos and short videos."
    }
  }
}
