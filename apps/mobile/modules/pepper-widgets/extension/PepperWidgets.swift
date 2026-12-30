import SwiftUI
import WidgetKit

private struct Entry: TimelineEntry {
  let date = Date()
  let pins: [WidgetPin]
  var retryAfterUnlock = false
}

private struct Provider: TimelineProvider {
  let kind: PepperWidgetKind

  func placeholder(in context: Context) -> Entry {
    let names = ["Maya", "Leo", "Ivy", "Omar"]
    return Entry(pins: names.enumerated().map { index, name in
      WidgetPin(key: "preview-\(index)", name: name, initials: String(name.prefix(1)), color: index, photo: nil)
    })
  }

  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : load())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    let entry = load()
    // A protected file can be unavailable while locked. Recheck after
    // unlock even when the app has no new snapshot to publish.
    completion(Timeline(entries: [entry], policy: entry.retryAfterUnlock ? .after(Date().addingTimeInterval(900)) : .never))
  }

  private func load() -> Entry {
    guard kind == .pins, let file = WidgetPin.file else { return Entry(pins: []) }
    do {
      return Entry(pins: try JSONDecoder().decode([WidgetPin].self, from: Data(contentsOf: file)))
    } catch {
      return Entry(pins: [], retryAfterUnlock: (error as? CocoaError)?.code == .fileReadNoPermission)
    }
  }
}

private struct Pins: Widget {
  var body: some WidgetConfiguration { PepperWidgetKind.pins.configuration }
}

private struct Shortcuts: Widget {
  var body: some WidgetConfiguration { PepperWidgetKind.shortcuts.configuration }
}

@MainActor
private extension PepperWidgetKind {
  var configuration: some WidgetConfiguration {
    StaticConfiguration(
      kind: self == .pins ? WidgetPin.kind : "PepperShortcuts", provider: Provider(kind: self)
    ) { entry in
      WidgetContent(kind: self, entry: entry)
    }
    .configurationDisplayName(title)
    .description(self == .pins ? "Open the chats you pinned in Pepper." : "Start a message or jump to Saved Messages.")
    .supportedFamilies([.systemSmall, .systemMedium])
    .contentMarginsDisabled()
  }
}

private struct WidgetContent: View {
  let kind: PepperWidgetKind
  let entry: Entry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    PepperWidgetView(kind: kind, pins: entry.pins, small: family == .systemSmall)
  }
}

@main
struct PepperWidgetBundle: WidgetBundle {
  var body: some Widget {
    Pins()
    Shortcuts()
  }
}
