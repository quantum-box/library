import SwiftUI

/// A menu the editor page asks for: what a block, row or column can do. The
/// page keeps the actions; the choice goes back to it by key.
struct PageSheet: Identifiable {
    struct Item: Identifiable {
        let id: String
        let label: String
        let danger: Bool
        /// Nil when the item is not a switch.
        let checked: Bool?
    }

    let id = UUID()
    let title: String
    let kinds: [Item]
    let colors: Bool
    let actions: [Item]

    init(_ message: [String: Any]) {
        func items(_ name: String) -> [Item] {
            (message[name] as? [[String: Any]] ?? []).compactMap { item in
                guard let key = item["key"] as? String, let label = item["label"] as? String else { return nil }
                return Item(
                    id: key, label: label, danger: item["danger"] as? Bool ?? false, checked: item["checked"] as? Bool)
            }
        }
        title = message["title"] as? String ?? ""
        kinds = items("kinds")
        colors = message["colors"] as? Bool ?? false
        actions = items("actions")
    }
}

struct PageSheetView: View {
    @Environment(\.dismiss) private var dismiss
    let sheet: PageSheet
    let choose: (String) -> Void

    /// BlockNote's color names, with a system color close to each.
    private static let colors: [(key: String, name: String, color: Color)] = [
        ("default", "標準", .primary), ("gray", "グレー", .gray), ("brown", "茶", .brown), ("red", "赤", .red),
        ("orange", "オレンジ", .orange), ("yellow", "黄", .yellow), ("green", "緑", .green), ("blue", "青", .blue),
        ("purple", "紫", .purple), ("pink", "ピンク", .pink),
    ]

    var body: some View {
        NavigationStack {
            List {
                if !sheet.actions.isEmpty {
                    Section {
                        ForEach(sheet.actions) { item in
                            Button(role: item.danger ? .destructive : nil) { pick(item.id) } label: {
                                HStack {
                                    Text(item.label)
                                    Spacer()
                                    if item.checked == true {
                                        Image(systemName: "checkmark").foregroundStyle(.tint)
                                    }
                                }
                                .contentShape(.rect)
                            }
                            .foregroundStyle(item.danger ? .red : .primary)
                            .accessibilityAddTraits(item.checked == true ? .isSelected : [])
                        }
                    }
                }
                if !sheet.kinds.isEmpty {
                    Section("変換") {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                            ForEach(sheet.kinds) { item in
                                Button { pick(item.id) } label: {
                                    Text(item.label).font(.subheadline).frame(maxWidth: .infinity, minHeight: 36)
                                }
                                .buttonStyle(.bordered)
                                .tint(.primary)
                            }
                        }
                        .listRowInsets(EdgeInsets(top: 10, leading: 10, bottom: 10, trailing: 10))
                    }
                }
                if sheet.colors {
                    Section("文字の色") { swatches("textColor") }
                    Section("背景の色") { swatches("backgroundColor") }
                }
            }
            .navigationTitle(sheet.title)
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func swatches(_ property: String) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 5), spacing: 10) {
            ForEach(Self.colors, id: \.key) { color in
                Button { pick("\(property):\(color.key)") } label: {
                    Group {
                        if property == "textColor" {
                            Text("A").font(.headline).foregroundStyle(color.color)
                        } else {
                            Color.clear
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 36)
                    .background(
                        property == "backgroundColor" && color.key != "default"
                            ? AnyShapeStyle(color.color.opacity(0.25)) : AnyShapeStyle(.clear),
                        in: .rect(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(.quaternary))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(color.name)
            }
        }
    }

    private func pick(_ key: String) {
        choose(key)
        dismiss()
    }
}
