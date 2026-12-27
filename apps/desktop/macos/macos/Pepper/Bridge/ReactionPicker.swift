import SwiftUI

extension ReactionCatalog {
    static let pickerHeight: CGFloat = 263
}

struct ReactionPicker<Emoji: View>: View {
    let quick: [String]
    let recent: [String]
    let choose: (String) -> Void
    let emoji: (String) -> Emoji
    @State private var category = "Smileys"
    @State private var query = ""
    @FocusState private var searching: Bool

    private var groups: [Category] {
        recent.isEmpty ? ReactionCatalog.groups : [Category(name: "Recent", emoji: recent)] + ReactionCatalog.groups
    }

    private var categories: some View {
        HStack(spacing: 0) {
            ForEach(groups, id: \.name) { group in
                Button {
                    category = group.name
                    query = ""
                    searching = true
                } label: {
                    Image(systemName: group.icon)
                        .font(.system(size: 13)).frame(width: 25, height: 25)
                        .background(.primary.opacity(category == group.name && query.isEmpty ? 0.12 : 0), in: Circle())
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(group.name)
                .accessibilityLabel(group.name)
            }
        }
    }

    private func search(_ first: String?) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            TextField("Search emoji", text: $query)
                .textFieldStyle(.plain)
                .disableAutocorrection(true)
                .focused($searching)
                .onSubmit { if let first { choose(first) } }
                // Let AppKit finish mounting the editor and choosing its initial
                // key view before moving focus away from the reaction buttons.
                .onAppear {
                    DispatchQueue.main.async {
                        MessageMenu.focusSearch(true)
                        searching = true
                    }
                }
            if !query.isEmpty {
                Button {
                    query = ""
                    searching = true
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10).frame(height: 29)
        .background(.secondary.opacity(0.14), in: Capsule())
        .padding(.horizontal, 4)
    }

    var body: some View {
        let browsing = groups.first { $0.name == category }?.emoji ?? []
        let matches = ReactionCatalog.search(query, quick: quick)
        let results = matches ?? browsing
        VStack(spacing: 6) {
            categories
            search(matches?.first)
            if results.isEmpty {
                Text("No emoji found").foregroundStyle(.secondary).frame(maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVGrid(columns: Array(repeating: GridItem(.fixed(31), spacing: 1), count: 8), spacing: 2) {
                        ForEach(results, id: \.self) { value in emoji(value) }
                    }
                }
                .scrollIndicators(.hidden)
                .id(category + ":" + query)
            }
        }
        .frame(width: 256, height: ReactionCatalog.pickerHeight)
    }
}
