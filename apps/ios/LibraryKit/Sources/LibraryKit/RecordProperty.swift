import Foundation

/// One of a record's typed fields, besides its title and body.
public struct RecordProperty: Equatable, Identifiable, Sendable {
    public enum Kind: String, Sendable {
        case string, integer, decimal, quantity, markdown, select, multiselect, boolean, date, image
        case id, relation, parent, location, formula, rollup, html, richtext, unknown
    }

    public struct Option: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public enum Value: Equatable, Sendable {
        case empty
        case text(String)
        case flag(Bool)
        case list([String])
        case quantity(String, unit: String)
    }

    public let id: String
    public let name: String
    public let kind: Kind
    /// The choices of a select property.
    public var options: [Option] = []
    /// The units of a quantity, its default first.
    public var units: [String] = []
    public var includesTime = false
    public var value: Value

    public init(
        id: String, name: String, kind: Kind, options: [Option] = [], units: [String] = [],
        includesTime: Bool = false, value: Value = .empty
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.options = options
        self.units = units
        self.includesTime = includesTime
        self.value = value
    }

    /// IDs never change, computed values follow others, and the rest need an
    /// editor this app does not have.
    public var editable: Bool {
        switch kind {
        case .string, .integer, .decimal, .quantity, .markdown, .select, .multiselect, .boolean, .date, .image: true
        default: false
        }
    }

    /// The value in one line, empty when there is none.
    public var summary: String {
        switch value {
        case .empty: ""
        case .flag(let on): on ? "オン" : "オフ"
        case .quantity(let number, let unit): "\(number) \(unit)"
        case .list(let ids) where kind == .multiselect: ids.map(optionName).joined(separator: ", ")
        case .list(let ids): "\(ids.count) 件"
        case .text(let id) where kind == .select: optionName(id)
        case .text(let text) where kind == .date: Self.date(text)?.formatted(
            date: .abbreviated, time: text.contains("T") ? .shortened : .omitted) ?? text
        case .text(let text): text
        }
    }

    /// The names of the chosen options.
    public var chosen: [String] {
        switch (kind, value) {
        case (.select, .text(let id)): [optionName(id)]
        case (.multiselect, .list(let ids)): ids.map(optionName)
        default: []
        }
    }

    private func optionName(_ id: String) -> String { options.first { $0.id == id }?.name ?? id }

    // MARK: Dates

    /// A stored date: a calendar day without a time zone, or an instant.
    public static func date(_ text: String) -> Date? {
        if text.contains("T") {
            // The server writes nanoseconds, more than the parser takes.
            let seconds = text.replacing(#/\.\d+/#, with: "")
            return try? Date(seconds, strategy: .iso8601)
        }
        return try? Date(text, strategy: day)
    }

    public static func text(_ date: Date, includesTime: Bool) -> String {
        includesTime ? date.formatted(.iso8601) : date.formatted(day)
    }

    private static var day: Date.ISO8601FormatStyle {
        Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
    }

    // MARK: Wire

    /// What `update_data` takes for this value. Empty text clears a field.
    var wire: [String: Any] {
        let type = kind == .multiselect ? "multi_select" : kind.rawValue
        let encoded: Any = switch value {
        case .empty where kind == .multiselect: [String]()
        case .empty where kind == .quantity: NSNull()
        case .empty: ""
        case .text(let text): text
        case .flag(let on): on
        case .list(let ids): ids
        case .quantity(let number, let unit): ["value": number, "unit": unit]
        }
        return ["property_id": id, "value_type": type, "value": encoded]
    }

    static func value(_ stored: Any?) -> Value {
        switch stored {
        case nil, is NSNull: return .empty
        case let text as String: return text.isEmpty ? .empty : .text(text)
        case let ids as [String]: return ids.isEmpty ? .empty : .list(ids)
        case let number as NSNumber:
            return CFGetTypeID(number) == CFBooleanGetTypeID() ? .flag(number.boolValue) : .text(number.stringValue)
        case let object as [String: Any]:
            if let number = object["value"] as? String {
                if let unit = object["unit"] as? String { return .quantity(number, unit: unit) }
                return .text(number)
            }
            // A computed value that is not ready has only a status.
            if object["status"] != nil { return .empty }
            if let latitude = object["latitude"], let longitude = object["longitude"] {
                return .text("\(latitude), \(longitude)")
            }
            return .empty
        default: return .empty
        }
    }
}

extension PropertyDefinition {
    func property(stored: Any?) -> RecordProperty {
        RecordProperty(
            id: id,
            name: displayName.flatMap { $0.isEmpty ? nil : $0 } ?? name,
            kind: RecordProperty.Kind(rawValue: type) ?? .unknown,
            options: (meta?.items ?? []).map { .init(id: $0.id, name: $0.name) },
            units: {
                let units = meta?.allowedUnits ?? []
                guard let first = meta?.defaultUnit, !first.isEmpty else { return units }
                return [first] + units.filter { $0 != first }
            }(),
            includesTime: meta?.includeTime ?? false,
            value: RecordProperty.value(stored))
    }
}
