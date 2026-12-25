import LibraryKit
import SwiftUI

/// Edits one property. A choice applies at once; typed values and dates apply
/// with "完了".
struct PropertyEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var property: RecordProperty
    @State private var text = ""
    @State private var unit = ""
    @State private var date = Date()
    @State private var search = ""
    @FocusState private var focused: Bool
    let save: (RecordProperty) -> Void

    init(property: RecordProperty, save: @escaping (RecordProperty) -> Void) {
        self.save = save
        _property = State(initialValue: property)
        _unit = State(initialValue: property.units.first ?? "")
        switch property.value {
        case .text(let text):
            _text = State(initialValue: text)
            if property.kind == .date { _date = State(initialValue: RecordProperty.date(text) ?? Date()) }
        case .quantity(let number, let unit):
            _text = State(initialValue: number)
            _unit = State(initialValue: unit)
        default:
            break
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                switch property.kind {
                case .select, .multiselect: options
                case .date: dates
                default: field
                }
                if property.value != .empty {
                    Button("値を消去", role: .destructive) { finish(.empty) }
                }
            }
            .navigationTitle(property.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
                if property.kind != .select {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("完了") { finish(typed) }.disabled(!valid)
                    }
                }
            }
        }
        .presentationDetents(property.kind == .date ? [.large] : [.medium, .large])
        .onAppear { focused = true }
    }

    @ViewBuilder private var options: some View {
        if property.options.count > 8 {
            TextField("検索", text: $search)
        }
        if property.options.isEmpty {
            Text("選択肢がありません。Web 版で追加してください。").foregroundStyle(.secondary)
        }
        Section {
            ForEach(property.options.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }) { option in
                let on = chosen.contains(option.id)
                Button {
                    if property.kind == .select {
                        finish(.text(option.id))
                    } else {
                        let next = on ? chosen.filter { $0 != option.id } : chosen + [option.id]
                        property.value = next.isEmpty ? .empty : .list(next)
                    }
                } label: {
                    HStack {
                        Text(option.name)
                        Spacer()
                        if on { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    }
                    .contentShape(.rect)
                }
                .foregroundStyle(.primary)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }

    private var chosen: [String] {
        switch property.value {
        case .text(let id): [id]
        case .list(let ids): ids
        default: []
        }
    }

    @ViewBuilder private var dates: some View {
        DatePicker("日付", selection: $date, displayedComponents: .date)
            .datePickerStyle(.graphical)
            .labelsHidden()
        if property.includesTime {
            DatePicker("時刻", selection: $date, displayedComponents: .hourAndMinute)
        }
    }

    @ViewBuilder private var field: some View {
        Section {
            TextField(property.name, text: $text, axis: multiline ? .vertical : .horizontal)
                .lineLimit(multiline ? 4...12 : 1...1)
                .keyboardType(keyboard)
                .focused($focused)
            if property.kind == .quantity, property.units.count > 1 {
                Picker("単位", selection: $unit) {
                    ForEach(property.units, id: \.self) { Text($0) }
                }
            }
        } footer: {
            if !valid { Text("数値を入力してください").foregroundStyle(.red) }
        }
    }

    private var multiline: Bool { property.kind == .markdown || property.kind == .string }

    private var keyboard: UIKeyboardType {
        switch property.kind {
        // The number pads have no minus sign.
        case .integer, .decimal, .quantity: .numbersAndPunctuation
        case .image: .URL
        default: .default
        }
    }

    private var valid: Bool {
        let number = text.trimmingCharacters(in: .whitespaces)
        return switch property.kind {
        case .integer: number.isEmpty || Int(number) != nil
        case .decimal, .quantity: number.isEmpty || number.wholeMatch(of: #/-?\d+(\.\d+)?/#) != nil
        default: true
        }
    }

    private var typed: RecordProperty.Value {
        switch property.kind {
        case .multiselect: return property.value
        case .date: return .text(RecordProperty.text(date, includesTime: property.includesTime))
        case .string, .markdown: return text.isEmpty ? .empty : .text(text)
        default:
            let trimmed = text.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { return .empty }
            return property.kind == .quantity ? .quantity(trimmed, unit: unit) : .text(trimmed)
        }
    }

    private func finish(_ value: RecordProperty.Value) {
        property.value = value
        save(property)
        dismiss()
    }
}
