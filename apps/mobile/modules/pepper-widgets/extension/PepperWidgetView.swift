import SwiftUI
import WidgetKit

enum PepperWidgetKind {
  case pins, shortcuts

  var title: String { self == .pins ? "Pinned chats" : "Shortcuts" }
}

// Cayenne and Ember from packages/brand/pepper.json. In accented mode
// WidgetKit supplies the foreground and only the accent group gets tinted.
private struct Palette {
  let dark: Bool

  private func color(_ light: Int, _ night: Int) -> Color {
    let value = dark ? night : light
    return Color(red: Double(value >> 16) / 255, green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
  }

  var background: Color { color(0xfffcf9, 0x19171d) }
  var foreground: Color { color(0x291f23, 0xfaf5f1) }
  var accent: Color { color(0xb93220, 0xff926d) }
  var selection: Color { color(0xffe6cd, 0x4b3630) }

  func avatar(_ index: Int) -> Color {
    switch index {
    case 1: color(0xffd3af, 0x6a3a30)
    case 2: color(0xe6d8f7, 0x4b3b68)
    case 3: color(0xbdebdd, 0x21574c)
    default: color(0xcbdff7, 0x29476a)
    }
  }
}

struct PepperWidgetView: View {
  let kind: PepperWidgetKind
  let pins: [WidgetPin]
  let small: Bool

  @Environment(\.colorScheme) private var scheme
  @Environment(\.widgetRenderingMode) private var mode
  private var palette: Palette { Palette(dark: scheme == .dark) }

  private struct Item: Identifiable {
    let id: String
    let label: String
    let symbol: String
    var pin: WidgetPin?
    var url: URL { URL(string: "pepper://widget/")!.appendingPathComponent(id) }
  }

  private var items: [Item] {
    let list: [Item] = kind == .pins ? pins.map {
      Item(id: $0.key, label: $0.name, symbol: "", pin: $0)
    } : [
      Item(id: "compose", label: "New", symbol: "square.and.pencil"),
      Item(id: "saved", label: "Saved", symbol: "bookmark.fill"),
      Item(id: "chats", label: "Chats", symbol: "bubble.left.and.bubble.right.fill"),
      Item(id: "contacts", label: "Contacts", symbol: "person.2.fill"),
    ]
    if !small { return Array(list.prefix(4)) }
    if #available(iOS 17.0, *) { return Array(list.prefix(2)) }
    // On iOS 16, a small widget has a single destination.
    return Array(list.prefix(1))
  }

  var body: some View {
    if #available(iOS 17.0, *) {
      content.containerBackground(for: .widget) { palette.background }
    } else {
      content.background(palette.background)
    }
  }

  private var content: some View {
    let entries = items
    let fallback = URL(string: "pepper://widget/chats")
    return GeometryReader { proxy in
      let size = min(64, max(32, min(proxy.size.height - 84, (proxy.size.width - 24) / (small ? 2 : 4) - 10)))
      VStack(alignment: .leading, spacing: 5) {
        HStack {
          Text(kind.title).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.75)
          Spacer(minLength: 2)
          Image(systemName: kind == .pins ? "pin.fill" : "bolt.fill")
            .font(.footnote).foregroundStyle(palette.accent).widgetAccentable().accessibilityHidden(true)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, 5)
        if entries.isEmpty {
          Text("Pin a chat in Pepper to see it here.")
            .font(.subheadline).lineLimit(3).minimumScaleFactor(0.8)
            .padding(.horizontal, 5).frame(maxHeight: .infinity)
        } else {
          HStack(spacing: 0) {
            ForEach(entries) { item in
              if entries.count > 1 {
                Link(destination: item.url) { tile(item, size: size) }
              } else {
                tile(item, size: size)
              }
            }
          }
          .privacySensitive(kind == .pins)
        }
      }
      .padding(.horizontal, 11).padding(.top, 14).padding(.bottom, 10)
      .foregroundStyle(palette.foreground).lineLimit(1)
      .frame(width: proxy.size.width, height: proxy.size.height)
    }
    .widgetURL(entries.count == 1 ? entries.first?.url : fallback)
  }

  private func tile(_ item: Item, size: CGFloat) -> some View {
    VStack(spacing: 7) {
      Group {
        if let pin = item.pin {
          if let data = pin.photo, let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill()
          } else {
            Circle().fill(mode == .fullColor ? palette.avatar(pin.color) : Color.primary.opacity(0.18))
              .overlay { Text(pin.initials).font(.system(size: size * 0.38, weight: .medium, design: .rounded)) }
          }
        } else {
          Circle().fill(mode == .fullColor ? palette.selection : Color.primary.opacity(0.16))
            .overlay {
              Image(systemName: item.symbol).font(.system(size: size * 0.41, weight: .medium))
                .foregroundStyle(palette.accent).widgetAccentable()
            }
        }
      }
      .frame(width: size, height: size).clipShape(Circle())
      Text(verbatim: item.label).font(.caption.weight(.medium))
        .allowsTightening(item.pin == nil)
        .minimumScaleFactor(item.pin == nil ? 0.56 : 0.8)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(item.id == "compose" ? "New message" : item.label)
  }
}
