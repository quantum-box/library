import Foundation

/// One of a record's typed fields, besides its title and body.
public struct RecordProperty: Codable, Equatable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case string, integer, decimal, quantity, markdown, select, multiselect, boolean, date, image
        case id, relation, parent, location, formula, rollup, html, richtext, member, unknown
    }

    public struct Option: Codable, Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        /// The name clients recognise it by, such as `in_progress`.
        public var key: String?

        public init(id: String, name: String, key: String? = nil) {
            self.id = id
            self.name = name
            self.key = key
        }
    }

    public enum Value: Codable, Equatable, Sendable {
        case empty
        case text(String)
        case flag(Bool)
        case list([String])
        case quantity(String, unit: String)
    }

    public let id: String
    public let name: String
    public let kind: Kind
    /// The name programs use for it.
    public var key: String?
    /// The choices of a select property, or the people of a member property.
    public var options: [Option] = []
    /// The units of a quantity, its default first.
    public var units: [String] = []
    public var includesTime = false
    /// How many digits the server keeps, in all and after the point.
    public var precision: Int?
    public var scale: Int?
    /// The database a relation points at, and the titles known of its records.
    public var databaseID: String?
    public var linkedTitles: [String: String] = [:]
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
        case .relation: databaseID != nil
        case .member: !options.isEmpty
        default: false
        }
    }

    /// The value in one line, empty when there is none.
    public var summary: String {
        switch value {
        case .empty: ""
        // An ID alone says nothing to a reader.
        case .text(let id) where kind == .member: options.first { $0.id == id }?.name ?? "メンバー"
        case .flag(let on): on ? "オン" : "オフ"
        case .quantity(let number, let unit): "\(number) \(unit)"
        case .list(let ids) where kind == .multiselect: ids.map(optionName).joined(separator: ", ")
        case .list(let ids) where ids.contains { linkedTitles[$0] != nil }: chosen.joined(separator: ", ")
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
        case (.relation, .list(let ids)), (.parent, .list(let ids)):
            ids.contains { linkedTitles[$0] != nil } ? ids.map { linkedTitles[$0] ?? "開けないページ" } : []
        default: []
        }
    }

    private func optionName(_ id: String) -> String { options.first { $0.id == id }?.name ?? id }

    // MARK: Numbers

    /// A typed number the way the server takes it, or nil when it would
    /// refuse it. A Japanese keyboard types full-width digits.
    public func number(_ typed: String) -> String? {
        let text = (typed.applyingTransform(.fullwidthToHalfwidth, reverse: false) ?? typed)
            .trimmingCharacters(in: .whitespaces)
        if kind == .integer { return text.wholeMatch(of: #/-?[0-9]+/#) != nil && Int32(text) != nil ? text : nil }
        guard let match = text.wholeMatch(of: #/-?([0-9]+)(?:\.([0-9]+))?/#) else { return nil }
        let whole = match.1.drop { $0 == "0" }.count
        // Zeros at the end hold nothing, so they do not count.
        let decimals = String(match.2 ?? "").replacing(#/0+$/#, with: "").count
        if let scale, decimals > scale { return nil }
        if let precision, whole > precision - (scale ?? 0) { return nil }
        return text
    }

    /// Whether both hold the same value, however the server spells it.
    public func holdsSame(as other: RecordProperty) -> Bool {
        func same(_ a: String, _ b: String) -> Bool {
            if a == b { return true }
            switch kind {
            case .date:
                guard a.contains("T"), b.contains("T"), let a = Self.date(a), let b = Self.date(b) else { return false }
                return a == b
            case .integer, .decimal, .quantity:
                guard let a = Decimal(string: a), let b = Decimal(string: b) else { return false }
                return a == b
            default: return false
            }
        }
        switch (value, other.value) {
        case (.text(let a), .text(let b)): return same(a, b)
        case (.quantity(let a, let unit), .quantity(let b, let otherUnit)): return unit == otherUnit && same(a, b)
        // An unchecked box may be stored as nothing.
        case (.flag(false), .empty), (.empty, .flag(false)): return true
        default: return value == other.value
        }
    }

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
        case .empty where kind == .multiselect || kind == .relation: [String]()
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
        var property = RecordProperty(
            id: id,
            name: displayName.flatMap { $0.isEmpty ? nil : $0 } ?? name,
            kind: RecordProperty.Kind(rawValue: type) ?? .unknown,
            options: (meta?.items ?? []).map { .init(id: $0.id, name: $0.name, key: $0.key) },
            units: {
                let units = meta?.allowedUnits ?? []
                guard let first = meta?.defaultUnit, !first.isEmpty else { return units }
                return [first] + units.filter { $0 != first }
            }(),
            includesTime: meta?.includeTime ?? false,
            value: RecordProperty.value(stored))
        property.key = name
        property.databaseID = meta?.databaseID
        property.precision = meta?.decimal?.precision ?? meta?.precision
        property.scale = meta?.decimal?.scale ?? meta?.scale
        return property
    }
}
