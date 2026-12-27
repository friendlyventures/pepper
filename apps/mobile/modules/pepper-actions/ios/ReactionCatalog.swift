import CoreText
#if os(macOS)
import AppKit
private typealias ReactionFont = NSFont
#else
import UIKit
private typealias ReactionFont = UIFont
#endif

// Load once at the first long press, never bridge the catalog to each row.
struct Category: Decodable {
  let name: String
  let emoji: [String]
  let keywords: [String]

  init(name: String, emoji: [String], keywords: [String] = []) {
    self.name = name
    self.emoji = emoji
    self.keywords = keywords
  }

  var icon: String {
    switch name {
    case "Recent": return "clock"
    case "People": return "hand.wave"
    case "Nature": return "leaf"
    case "Food": return "fork.knife"
    case "Travel": return "car"
    case "Activities": return "soccerball"
    case "Objects": return "lightbulb"
    case "Symbols": return "heart"
    case "Flags": return "flag"
    default: return "face.smiling"
    }
  }
}

enum ReactionCatalog {
  static let groups: [Category] = {
    #if os(macOS)
    let resource = Bundle.main.url(forResource: "reactions", withExtension: "json")
    #else
    guard let url = Bundle.main.url(forResource: "PepperReactions", withExtension: "bundle"),
          let bundle = Bundle(url: url) else { return [] }
    let resource = bundle.url(forResource: "reactions", withExtension: "json")
    #endif
    guard let file = resource,
          let data = try? Data(contentsOf: file),
          let items = try? JSONDecoder().decode([Category].self, from: data) else { return [] }
    // Require a single glyph, including joined emoji sequences, before
    // offering a reaction that may need a newer system emoji font.
    let attributes: [NSAttributedString.Key: Any] = [.font: ReactionFont.systemFont(ofSize: 26)]
    return items.compactMap { category in
      let available = zip(category.emoji, category.keywords).filter { glyph, _ in
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: glyph, attributes: attributes))
        guard CTLineGetGlyphCount(line) == 1,
              let run = (CTLineGetGlyphRuns(line) as? [CTRun])?.first,
              let font = (CTRunGetAttributes(run) as NSDictionary)[NSAttributedString.Key.font] as? ReactionFont,
              CTFontGetSymbolicTraits(font).contains(.traitColorGlyphs) else { return false }
        var glyphID: CGGlyph = 0
        CTRunGetGlyphs(run, CFRange(location: 0, length: 1), &glyphID)
        return glyphID != 0
      }
      return available.isEmpty ? nil : Category(name: category.name, emoji: available.map(\.0), keywords: available.map(\.1))
    }
  }()

  static func search(_ query: String, quick: [String]) -> [String]? {
    let raw = query.lowercased()
      .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ":")))
      .replacingOccurrences(of: "\u{FE0F}", with: "")
    // Preserve the thumbs-down shortcode before splitting hyphenated names.
    let terms = raw == "-1" ? [raw] : raw.split { $0.isWhitespace || $0 == "_" || $0 == "-" }.map(String.init)
    guard !terms.isEmpty else { return nil }
    let phrase = terms.joined(separator: " ")
    var first: [String] = []
    var common: [String] = []
    var words: [String] = []
    var other: [String] = []
    for category in groups {
      for (emoji, keywords) in zip(category.emoji, category.keywords) {
        if emoji.replacingOccurrences(of: "\u{FE0F}", with: "") == phrase {
          return [emoji]
        }
        guard terms.allSatisfy({ keywords.contains($0) }) else { continue }
        if keywords == phrase {
          first.append(emoji)
        } else if quick.contains(emoji) {
          common.append(emoji)
        } else if " \(keywords) ".contains(" \(phrase) ") {
          words.append(emoji)
        } else {
          other.append(emoji)
        }
      }
    }
    return first + common + words + other
  }
}
