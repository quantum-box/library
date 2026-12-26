import Foundation

/// A view the repository's editors share: which records it shows and how.
public struct SharedView: Codable, Equatable, Identifiable, Sendable {
    public struct Rule: Codable, Equatable, Sendable {
        public var propertyId: String
        public var op: String
        public var values: [String]?
        public var startId: String?
        public var endId: String?

        public init(propertyId: String, op: String, values: [String]? = nil, startId: String? = nil, endId: String? = nil) {
            self.propertyId = propertyId
            self.op = op
            self.values = values
            self.startId = startId
            self.endId = endId
        }
    }

    public struct Filters: Codable, Equatable, Sendable {
        public var options: [String: String]?
        public var conditions: [Rule]?
        public var matchAny: Bool?
        public var status: String?
        public var priority: String?
        public var assignee: String?
        public var project: String?
        public var labels: [String]?

        public init(options: [String: String]? = nil, conditions: [Rule]? = nil, matchAny: Bool? = nil) {
            self.options = options
            self.conditions = conditions
            self.matchAny = matchAny
        }
    }

    public struct Sort: Codable, Equatable, Sendable {
        public var id: String
        public var desc: Bool
    }

    public struct Board: Codable, Equatable, Sendable {
        public var compact: Bool?
        public var groupPropertyId: String?
        public var showEmpty: Bool?
    }

    public struct Layout: Codable, Equatable, Sendable {
        public var sort: Sort?
    }

    public struct Definition: Codable, Equatable, Sendable {
        public var name: String
        public var type: String
        public var filters: Filters
        public var sorting: Sort?
        public var board: Board?
        public var layout: Layout?
    }

    public let id: String
    public let definition: Definition
}

/// The properties a task board gives a meaning to, found by name the way the
/// desktop client finds them.
public struct BoardSchema: Sendable {
    public let properties: [RecordProperty]
    /// What records can be grouped by.
    public let groups: [RecordProperty]
    public let status: RecordProperty?
    public let owner: RecordProperty?
    public let due: RecordProperty?
    public let priority: RecordProperty?
    public let labels: RecordProperty?
    public let parent: RecordProperty?
    /// The status options that need no more work.
    private let done: Set<String>

    /// Found once, as every card asks for them.
    public init(_ properties: [RecordProperty]) {
        func named(_ kinds: Set<RecordProperty.Kind>, _ names: Regex<Substring>) -> RecordProperty? {
            properties.first { property in
                kinds.contains(property.kind) && [property.name, property.key ?? ""].contains {
                    (try? names.ignoresCase().wholeMatch(in: $0.trimmingCharacters(in: .whitespaces))) != nil
                }
            }
        }
        self.properties = properties
        groups = properties.filter { $0.kind == .select && !$0.options.isEmpty }
        status = named([.select], #/status|state|状態|ステータス/#).flatMap { $0.options.isEmpty ? nil : $0 } ?? groups.first
        owner = named([.member], #/assignee|owner|担当者?/#) ?? properties.first { $0.kind == .member }
        due = named([.date], #/due|due[ _-]?date|deadline|期限|期日|締め?切り?|締切日/#)
        priority = named([.select], #/priority|優先度|優先順位/#)
        labels = named([.multiselect], #/labels?|tags?|ラベル|タグ/#)
        parent = properties.first { $0.kind == .parent }
        let words: Set = ["done", "closed", "complete", "completed", "cancelled", "canceled", "完了", "済", "完了済み", "中止", "キャンセル"]
        done = Set((status?.options ?? []).filter { option in
            [option.key ?? "", option.name].contains { words.contains(Tone.normalized($0)) }
        }.map(\.id))
    }

    public func property(_ id: String?) -> RecordProperty? { id.flatMap { id in properties.first { $0.id == id } } }

    /// Computed values change without the record changing, so nothing says when.
    public var hasComputedValues: Bool { properties.contains { [.formula, .rollup].contains($0.kind) } }

    public var doneOptions: [String] { (status?.options ?? []).map(\.id).filter(done.contains) }

    /// Whether the record needs no more work.
    public func isDone(_ row: RecordRow) -> Bool {
        guard let status, case .text(let id) = row.values[status.id] else { return false }
        return done.contains(id)
    }
}

/// An option's color, the same on every client.
public enum Tone {
    static let all: [UInt32] = [0x64748b, 0x2563eb, 0xb77909, 0x128458, 0x8b5cf6, 0xcf4141, 0x0d8797]
    public static let none: UInt32 = 0x64748b

    static func normalized(_ name: String) -> String {
        name.lowercased().replacingOccurrences(of: " ", with: "_").replacingOccurrences(of: "-", with: "_")
    }

    public static func color(_ option: RecordProperty.Option, in options: [RecordProperty.Option]) -> UInt32 {
        let key = option.key.flatMap { $0.isEmpty ? nil : $0 } ?? (option.name.isEmpty ? option.id : option.name)
        switch normalized(key) {
        case "backlog", "todo", "low": return all[0]
        case "in_progress", "medium": return all[1]
        case "in_review": return all[2]
        case "done": return all[3]
        case "cancelled", "urgent", "high": return all[5]
        default: return all[(options.firstIndex { $0.id == option.id } ?? 0) % all.count]
        }
    }
}

/// The order of a board's cards.
public enum BoardSort: Codable, Hashable, Sendable {
    case created(descending: Bool)
    case updated(descending: Bool)
    case title(descending: Bool)
    case property(String, descending: Bool)

    /// The order without a choice.
    public static let newest = BoardSort.created(descending: true)
}

/// What a filter needs to know besides the record.
public struct BoardContext: Sendable {
    public var me: String?
    public var now: Date
    public var calendar: Calendar
    /// The records of related databases, for the rules about periods.
    public var related: [String: [RecordRow]]

    public init(me: String?, now: Date = Date(), calendar: Calendar = .current, related: [String: [RecordRow]] = [:]) {
        self.me = me
        self.now = now
        self.calendar = calendar
        self.related = related
    }

    /// `2026-12-25`, which also orders by date.
    public func day(_ date: Date) -> String {
        let parts = Calendar.gregorian(calendar.timeZone).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    public func day(_ value: RecordProperty.Value?) -> String? {
        guard case .text(let text) = value else { return nil }
        return text.contains("T") ? RecordProperty.date(text).map(day) : String(text.prefix(10))
    }

    public var endOfWeek: String { week(0).upperBound }

    /// Monday to Sunday, whatever the device's calendar starts with.
    func week(_ offset: Int) -> ClosedRange<String> {
        let calendar = Calendar.gregorian(calendar.timeZone)
        let monday = calendar.date(byAdding: .day, value: -((calendar.component(.weekday, from: now) + 5) % 7) + 7 * offset, to: now)!
        return day(monday)...day(calendar.date(byAdding: .day, value: 6, to: monday)!)
    }
}

extension Calendar {
    static func gregorian(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }
}

extension SharedView.Filters {
    /// Whether the view shows the record, by the server's rules.
    public func matches(_ row: RecordRow, _ schema: BoardSchema, _ context: BoardContext) -> Bool {
        for (id, expected) in options ?? [:] {
            guard let property = schema.property(id) else { return false }
            let value = row.values[id] ?? .empty
            switch property.kind {
            case .boolean: if (value == .flag(true) ? "true" : "false") != expected { return false }
            case .member where expected == "unassigned": if value != .empty { return false }
            case .member, .select: if value != .text(expected) { return false }
            default: return false
            }
        }
        if let rules = conditions, !rules.isEmpty {
            let all = rules.lazy.map { $0.matches(row, schema, context) }
            guard matchAny == true ? all.contains(true) : !all.contains(false) else { return false }
        }
        return matchesNames(row, schema)
    }

    /// The older filters, which name options instead of pointing at them.
    private func matchesNames(_ row: RecordRow, _ schema: BoardSchema) -> Bool {
        func names(_ keys: Set<String>) -> [String]? {
            guard let property = schema.properties.first(where: { property in
                [property.key ?? "", property.name].contains {
                    keys.contains($0.lowercased().filter { !$0.isWhitespace && $0 != "_" && $0 != "-" })
                }
            }) else { return nil }
            var filled = property
            filled.value = row.values[property.id] ?? .empty
            let chosen: [String] = switch filled.value {
            case .text(let id): [id]
            case .list(let ids): ids
            default: []
            }
            return property.options.filter { chosen.contains($0.id) }.flatMap { [$0.key ?? "", $0.name] } + [filled.summary]
        }
        func canonical(_ name: String) -> String {
            switch Tone.normalized(name) {
            case "open": "todo"
            case "doing", "inprogress", "progress": "in_progress"
            case "review", "inreview": "in_review"
            case "closed", "complete", "completed": "done"
            case "canceled": "cancelled"
            case "normal": "medium"
            case let other: other
            }
        }
        func holds(_ wanted: String?, _ keys: Set<String>) -> Bool {
            guard let wanted, !wanted.isEmpty else { return true }
            // A view may name a property the repository does not have.
            guard let names = names(keys) else { return keys.contains("project") }
            return names.contains { canonical($0) == canonical(wanted) }
        }
        /// A record without one of the known values counts as `other`, as on the desktop.
        func holds(_ wanted: String?, _ keys: Set<String>, among known: Set<String>, or other: String) -> Bool {
            guard let wanted, !wanted.isEmpty else { return true }
            let names = (names(keys) ?? []).map(canonical)
            return names.contains(canonical(wanted)) || (names.first(where: known.contains) ?? other) == canonical(wanted)
        }
        return holds(status, ["status", "state"], among: ["backlog", "todo", "in_progress", "in_review", "done", "cancelled"], or: "backlog")
            && holds(priority, ["priority"], among: ["none", "low", "medium", "high", "urgent"], or: "none")
            && holds(assignee, ["assignee", "owner", "担当"]) && holds(project, ["project", "repo", "repository"])
            && (labels ?? []).allSatisfy { holds($0, ["labels", "tags", "tag"]) }
    }
}

extension SharedView.Rule {
    var isPeriod: Bool { op == "currentPeriod" || op == "nextPeriod" }

    func matches(_ row: RecordRow, _ schema: BoardSchema, _ context: BoardContext) -> Bool {
        guard let property = schema.property(propertyId) else { return false }
        let value = row.values[propertyId] ?? .empty
        let stored: [String] = switch value {
        case .text(let text): [text]
        case .list(let ids): ids
        case .flag(let on): [on ? "true" : "false"]
        default: []
        }
        switch op {
        case "is", "isNot":
            guard [.select, .multiselect, .boolean, .member, .relation, .parent].contains(property.kind), let values else { return false }
            if [.select, .multiselect].contains(property.kind),
               !values.allSatisfy({ id in property.options.contains { $0.id == id } }) { return false }
            return stored.contains { values.contains($0) } == (op == "is")
        case "empty", "notEmpty":
            guard ![.html, .richtext, .markdown, .formula, .rollup].contains(property.kind) else { return false }
            let blank = if case .text(let text) = value { text.allSatisfy(\.isWhitespace) } else { value == .empty }
            return blank == (op == "empty")
        case "me":
            return property.kind == .member && context.me != nil && stored == [context.me!]
        case "today", "overdue", "thisWeek", "nextWeek":
            guard property.kind == .date, let day = context.day(value) else { return false }
            return switch op {
            case "today": day == context.day(context.now)
            case "overdue": day < context.day(context.now)
            case "thisWeek": context.week(0).contains(day)
            default: context.week(1).contains(day)
            }
        case "currentPeriod", "nextPeriod":
            guard [.relation, .parent].contains(property.kind) else { return false }
            return stored.contains(where: periods(property, context).contains)
        default: return false
        }
    }

    /// The related records whose dates cover today, or the next ones to start.
    private func periods(_ property: RecordProperty, _ context: BoardContext) -> Set<String> {
        let today = context.day(context.now)
        let periods = (context.related[property.databaseID ?? ""] ?? []).compactMap { row -> (id: String, start: String, end: String)? in
            guard let start = context.day(row.values[startId ?? ""]), let end = context.day(row.values[endId ?? ""]), start <= end else { return nil }
            return (row.id, start, end)
        }
        if op == "currentPeriod" { return Set(periods.filter { $0.start <= today && today <= $0.end }.map(\.id)) }
        let next = periods.map(\.start).filter { $0 > today }.min()
        return Set(periods.filter { $0.start == next }.map(\.id))
    }
}

extension SharedView {
    /// The related databases the rules about periods need.
    public func periodDatabases(_ schema: BoardSchema) -> Set<String> {
        Set((definition.filters.conditions ?? []).filter(\.isPeriod).compactMap { schema.property($0.propertyId)?.databaseID })
    }

    public func sort(_ schema: BoardSchema) -> BoardSort? {
        guard let sort = definition.layout?.sort ?? definition.sorting else { return nil }
        if sort.id.hasPrefix("property:") {
            let id = String(sort.id.dropFirst("property:".count))
            return schema.property(id).map { .property($0.id, descending: sort.desc) }
        }
        let named: RecordProperty? = switch sort.id {
        case "status": schema.status
        case "priority": schema.priority
        case "assignee": schema.owner
        case "labels": schema.labels
        default: nil
        }
        if let named { return .property(named.id, descending: sort.desc) }
        return switch sort.id {
        case "name", "title": .title(descending: sort.desc)
        case "updatedAt": .updated(descending: sort.desc)
        case "createdAt": .created(descending: sort.desc)
        default: nil
        }
    }
}

public struct BoardColumn: Identifiable, Sendable {
    /// Nil for the records without a choice.
    public let option: RecordProperty.Option?
    public var rows: [RecordRow]
    /// How many records it has, with those not read yet.
    public var total: Int
    public var hasMore = false
    public var id: String { option?.id ?? "" }

    public init(option: RecordProperty.Option?, rows: [RecordRow]) {
        self.option = option
        self.rows = rows
        total = rows.count
    }

    public var name: String { option?.name ?? "未設定" }

    /// The options in their order, then the records without one.
    public static func columns(_ rows: [RecordRow], by group: RecordProperty, showsEmpty: Bool) -> [BoardColumn] {
        var found: [String: [RecordRow]] = [:]
        let known = Set(group.options.map(\.id))
        for row in rows {
            let id = if case .text(let id) = row.values[group.id], known.contains(id) { id } else { "" }
            found[id, default: []].append(row)
        }
        var columns = group.options.map { BoardColumn(option: $0, rows: found[$0.id] ?? []) }
        if !showsEmpty, !rows.isEmpty { columns.removeAll(where: \.rows.isEmpty) }
        if let rest = found[""] { columns.append(BoardColumn(option: nil, rows: rest)) }
        return columns
    }
}

extension BoardSort {
    /// What a card is ordered by, worked out once per card.
    private enum Key: Comparable {
        case number(Decimal)
        case time(Date)
        case plain(String)
        case text(String)

        static func < (a: Key, b: Key) -> Bool {
            switch (a, b) {
            case (.number(let a), .number(let b)): a < b
            case (.time(let a), .time(let b)): a < b
            case (.plain(let a), .plain(let b)): a < b
            case (.text(let a), .text(let b)): a.localizedStandardCompare(b) == .orderedAscending
            default: false
            }
        }
    }

    /// Sorts rows that come in the order the server last changed them.
    public func sorted(_ rows: [RecordRow], _ schema: BoardSchema) -> [RecordRow] {
        switch self {
        case .updated(let descending): return descending ? rows : rows.reversed()
        // Record IDs start with the time they were made.
        case .created(let descending): return rows.sorted { descending ? $0.id > $1.id : $0.id < $1.id }
        case .title(let descending): return Self.sorted(rows, descending) { .text($0.title) }
        case .property(let id, let descending):
            guard let property = schema.property(id) else { return BoardSort.newest.sorted(rows, schema) }
            let order = Dictionary(property.options.enumerated().map { ($1.id, $0) }) { first, _ in first }
            return Self.sorted(rows, descending) { row in
                guard let value = row.values[id], value != .empty else { return nil }
                switch (property.kind, value) {
                case (.select, .text(let option)), (.member, .text(let option)):
                    return order.isEmpty ? .plain(option) : .number(Decimal(order[option] ?? .max))
                case (.date, .text(let text)): return RecordProperty.date(text).map(Key.time)
                case (.quantity, .quantity(let text, let unit)):
                    // Kilograms and liters among grams and milliliters.
                    return Decimal(string: text).map { .number(["kg", "L"].contains(unit) ? $0 * 1000 : $0) }
                case (.integer, .text(let text)), (.decimal, .text(let text)), (.formula, .text(let text)), (.rollup, .text(let text)):
                    return Decimal(string: text).map(Key.number)
                default:
                    var property = property
                    property.value = value
                    return .text(property.summary)
                }
            }
        }
    }

    /// Records without a value come last either way, and equal ones newest first.
    private static func sorted(_ rows: [RecordRow], _ descending: Bool, by key: (RecordRow) -> Key?) -> [RecordRow] {
        rows.map { (row: $0, key: key($0)) }.sorted { a, b in
            guard let x = a.key, let y = b.key else { return a.key == nil && b.key == nil ? a.row.id > b.row.id : b.key == nil }
            if x < y { return !descending }
            if y < x { return descending }
            return a.row.id > b.row.id
        }.map(\.row)
    }
}

/// A board as last seen, for showing it at once and without a connection.
public struct BoardSnapshot: Codable, Sendable {
    public var properties: [RecordProperty]
    public var rows: [RecordRow]
    public var total: Int
    public var views: [SharedView]
    public var editable: Bool?
    /// Which part of a large repository the rows are, or nil for all of it.
    public var pages: BoardPages?

    public init(
        properties: [RecordProperty], rows: [RecordRow], total: Int, views: [SharedView], editable: Bool? = nil,
        pages: BoardPages? = nil
    ) {
        self.properties = properties
        self.rows = rows
        self.total = total
        self.views = views
        self.editable = editable
        self.pages = pages
    }

    /// For `LocalStore.keep`. Large boards take a while, so not on the main thread.
    public var encoded: Data? { try? JSONEncoder().encode(self) }
}

extension LocalStore {
    public func keep(board: Data, org: String, repo: String) {
        try? write(board, Self.name("board", org, repo))
    }

    public func board(org: String, repo: String) -> BoardSnapshot? {
        read(Self.name("board", org, repo)).flatMap { try? JSONDecoder().decode(BoardSnapshot.self, from: $0) }
    }
}
