import Foundation

/// What a large board asks the server for: the first cards of each column and
/// how many there are, so that not every record has to be read.
public struct BoardQuery: Codable, Equatable, Sendable {
    struct Filter: Codable, Equatable, Sendable {
        var propertyId: String
        var value: String
    }

    /// What one listing asks for. All of it has to hold, except that
    /// `matchAny` lets one of the conditions do.
    struct Part: Codable, Equatable, Sendable {
        var filters: [Filter] = []
        var conditions: [SharedView.Rule] = []
        var matchAny = false
    }

    struct Column: Codable, Equatable, Sendable {
        let id: String
        /// The column's records are those of any part.
        var parts: [Part]
        /// The records two parts share, so that they count once.
        var overlap: Part?
    }

    /// Words to look for in titles and properties. The server leaves bodies
    /// out, which a large repository has too many of.
    struct Search: Codable, Equatable, Sendable {
        var text: String
        /// Members whose name matches. The server knows them by ID alone.
        var members: [String]
    }

    var columns: [Column]
    /// Nil too in what an earlier version kept.
    let search: Search?
    public var searches: Bool { search != nil }
    public let sort: BoardSort
    let memberOrder: [String]
    /// The reader's day, when a rule depends on it.
    let day: String?

    /// Nil when the server's listings cannot express what is shown.
    /// `due` names the date rules of which one has to hold.
    public init?(
        filters: SharedView.Filters?, group: RecordProperty?, sort: BoardSort, schema: BoardSchema, context: BoardContext,
        mine: Bool = false, due: [String] = [], options: [String: Set<String>] = [:], search: String = ""
    ) {
        let text = search.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf8.count <= Self.maximumSearch else { return nil }
        self.search = text.isEmpty ? nil : Search(
            text: text,
            members: Set(schema.properties.filter { $0.kind == .member }.flatMap(\.options)
                .filter { $0.name.localizedStandardContains(text) }.map(\.id)).sorted())
        var base = Part()
        if let filters {
            guard !filters.namesOptions else { return nil }
            base.filters = (filters.options ?? [:]).sorted { $0.key < $1.key }.map { Filter(propertyId: $0.key, value: $0.value) }
            base.conditions = filters.conditions ?? []
            base.matchAny = filters.matchAny == true && base.conditions.count > 1
        }
        var extra: [SharedView.Rule] = []
        if mine, let owner = schema.owner {
            guard let me = context.me else { return nil }
            base.filters.append(Filter(propertyId: owner.id, value: me))
        }
        for (id, wanted) in options.sorted(by: { $0.key < $1.key }) where !wanted.isEmpty {
            // A property removed since then hides nothing.
            guard let property = schema.property(id) else { continue }
            let chosen = wanted.subtracting([""]).sorted()
            if chosen.isEmpty {
                extra.append(.init(propertyId: id, op: "empty"))
            } else if wanted.contains("") {
                // Without a value or with one of these: none of the others.
                guard property.kind == .select else { return nil }
                let others = property.options.map(\.id).filter { !wanted.contains($0) }
                if !others.isEmpty { extra.append(.init(propertyId: id, op: "isNot", values: others)) }
            } else {
                // The server refuses a rule about an option that is gone.
                if property.kind != .member, !chosen.allSatisfy({ id in property.options.contains { $0.id == id } }) { return nil }
                extra.append(.init(propertyId: id, op: "is", values: chosen))
            }
        }
        var parts = [Part()]
        var overlaps = false
        if !due.isEmpty, let property = schema.due {
            if let status = schema.status, !schema.doneOptions.isEmpty {
                extra.append(.init(propertyId: status.id, op: "isNot", values: schema.doneOptions))
            }
            parts = due.map { Part(conditions: [.init(propertyId: property.id, op: $0)]) }
            // This week also has days that have passed.
            overlaps = due.contains("overdue") && due.contains("thisWeek")
            guard parts.count == 1 || parts.count == 2 else { return nil }
        }

        func join(_ filter: Filter?, _ rules: [SharedView.Rule]) -> Part {
            Part(filters: base.filters + [filter].compactMap { $0 }, conditions: base.conditions + extra + rules, matchAny: base.matchAny)
        }
        func column(_ id: String, _ filter: Filter? = nil, _ rules: [SharedView.Rule] = []) -> Column {
            Column(
                id: id, parts: parts.map { join(filter, rules + $0.conditions) },
                overlap: overlaps ? join(filter, rules + parts.flatMap(\.conditions)) : nil)
        }
        if let group {
            let ids = group.options.map(\.id)
            columns = ids.map { column($0, Filter(propertyId: group.id, value: $0)) }
            columns.append(column("", nil, [
                ids.count <= Self.maximumValues
                    ? .init(propertyId: group.id, op: "isNot", values: ids) : .init(propertyId: group.id, op: "empty"),
            ]))
        } else {
            columns = [column("")]
        }
        let every = columns.flatMap { $0.parts + [$0.overlap].compactMap { $0 } }
        let added = base.conditions.count
        guard every.allSatisfy({ part in
            part.conditions.count <= 32 && part.conditions.allSatisfy { ($0.values?.count ?? 0) <= Self.maximumValues }
                // Among alternatives there is no saying that a rule has to hold.
                && (!part.matchAny || part.conditions.count == added)
        }) else { return nil }

        var sort = sort
        // Ordered by a property removed since then.
        if case .property(let id, _) = sort, schema.property(id) == nil { sort = .newest }
        if case .property(let id, _) = sort, let property = schema.property(id) {
            if [.html, .richtext, .markdown, .formula, .rollup, .unknown].contains(property.kind) { return nil }
            memberOrder = property.kind == .member ? property.options.map(\.id) : []
        } else {
            memberOrder = []
        }
        self.sort = sort
        let dated: Set = ["today", "overdue", "thisWeek", "nextWeek", "currentPeriod", "nextPeriod"]
        day = every.contains { $0.conditions.contains { dated.contains($0.op) } } ? context.day(context.now) : nil
    }

    /// The most values the server takes in one rule.
    private static let maximumValues = 64
    /// The longest search the server takes, in bytes.
    private static let maximumSearch = 2048
}

extension SharedView.Filters {
    /// Whether the older filters, which name options, are in use.
    var namesOptions: Bool {
        [status, priority, assignee, project].contains { $0?.isEmpty == false } || labels?.isEmpty == false
    }
}

/// How much of a large board was read.
public struct BoardPages: Codable, Equatable, Sendable {
    /// Where the server listed a record, and as which version.
    public struct Place: Codable, Equatable, Sendable {
        public var column: String
        public var version: String

        public init(column: String, version: String) {
            self.column = column
            self.version = version
        }
    }

    public static let step = 20

    public let query: BoardQuery
    /// How many cards to read of a column, when more than the first few.
    public var limits: [String: Int] = [:]
    /// How many records the server has for each column.
    public var totals: [String: Int] = [:]
    public var places: [String: Place] = [:]

    public init(query: BoardQuery) { self.query = query }

    public func limit(_ column: String) -> Int { limits[column] ?? Self.step }

    /// Adds how many records each column has and whether the server has more.
    /// What this device moved, made or changed since the read counts along.
    public func counted(_ columns: [BoardColumn]) -> [BoardColumn] {
        var listed: [String: Int] = [:]
        for place in places.values { listed[place.column, default: 0] += 1 }
        return columns.map { column in
            let unread = max(0, (totals[column.id] ?? 0) - (listed[column.id] ?? 0))
            var column = column
            column.total = column.rows.count + unread
            column.hasMore = unread > 0
            return column
        }
    }

    public mutating func remove(_ id: String) {
        guard let place = places.removeValue(forKey: id) else { return }
        totals[place.column]? -= 1
    }
}

extension RecordReader {
    /// The first cards of a column, in the order of the query.
    public struct Cards: Sendable {
        public var rows: [RecordRow]
        public var total: Int
    }

    private struct Listing {
        var part: BoardQuery.Part
        var size: Int
        var page: Int
    }

    private struct Answer {
        var rows: [(row: RecordRow, updated: String)]
        var total: Int
    }

    /// The first cards of the columns, `limits` of each. `only` leaves out the
    /// other columns.
    public func cards(
        org: String, repo: String, pages: BoardPages, schema: BoardSchema, only: String? = nil
    ) async throws -> [String: Cards] {
        let query = pages.query
        let columns = query.columns.filter { only == nil || $0.id == only }
        var listings: [Listing] = []
        for column in columns {
            let limit = pages.limit(column.id)
            for part in column.parts {
                if limit <= Self.pageSize {
                    listings.append(Listing(part: part, size: limit, page: 1))
                } else {
                    let count = (limit + Self.pageSize - 1) / Self.pageSize
                    listings += (1...count).map { Listing(part: part, size: Self.pageSize, page: $0) }
                }
            }
            if let overlap = column.overlap { listings.append(Listing(part: overlap, size: 1, page: 1)) }
        }
        var answers: [Answer] = []
        // The server bounds how much one request may ask for.
        for start in stride(from: 0, to: listings.count, by: 12) {
            answers += try await list(org, repo, query, Array(listings[start..<min(start + 12, listings.count)]))
        }
        var found: [String: Cards] = [:]
        var next = answers.makeIterator()
        for column in columns {
            let limit = pages.limit(column.id)
            var rows: [(row: RecordRow, updated: String)] = []
            var total = 0
            for _ in column.parts {
                for page in 1...max(1, (limit + Self.pageSize - 1) / Self.pageSize) {
                    guard let answer = next.next() else { continue }
                    rows += answer.rows
                    if page == 1 { total += answer.total }
                }
            }
            if column.overlap != nil { total -= next.next()?.total ?? 0 }
            var known = Set<String>()
            rows.removeAll { !known.insert($0.row.id).inserted }
            var sorted = rows.map(\.row)
            if column.parts.count > 1 {
                if case .updated(let descending) = query.sort {
                    sorted = rows.sorted { descending ? $0.updated > $1.updated : $0.updated < $1.updated }.map(\.row)
                } else {
                    sorted = query.sort.sorted(sorted, schema)
                }
            }
            found[column.id] = Cards(rows: Array(sorted.prefix(limit)), total: total)
        }
        return found
    }

    /// Several listings in one request. Bodies are left out: no card shows them.
    private func list(_ org: String, _ repo: String, _ query: BoardQuery, _ listings: [Listing]) async throws -> [Answer] {
        var order: (by: String, descending: Bool)
        switch query.sort {
        case .created(let descending): order = ("createdAt", descending)
        case .updated(let descending): order = ("updatedAt", descending)
        case .title(let descending): order = ("name", descending)
        case .property(let id, let descending): order = ("property:\(id)", descending)
        }
        var variables: [String: Any] = ["org": org, "repo": repo]
        var parameters = "$org: String!, $repo: String!"
        var fields = ""
        for (index, listing) in listings.enumerated() {
            parameters += ", $f\(index): [DataListFilterInput!], $v\(index): DataListViewInput, $n\(index): Int, $p\(index): Int"
            fields += " l\(index): dataList(filters: $f\(index), view: $v\(index), pageSize: $n\(index), page: $p\(index)) { ...Cards }"
            variables["f\(index)"] = listing.part.filters.map { ["propertyId": $0.propertyId, "value": $0.value] }
            variables["n\(index)"] = listing.size
            variables["p\(index)"] = listing.page
            var view: [String: Any] = [
                "conditions": listing.part.conditions.map { rule in
                    var wire: [String: Any] = ["propertyId": rule.propertyId, "op": rule.op, "values": rule.values ?? []]
                    if let start = rule.startId { wire["startId"] = start }
                    if let end = rule.endId { wire["endId"] = end }
                    return wire
                },
                "matchAny": listing.part.matchAny, "orderBy": order.by, "descending": order.descending,
                "locale": Locale.current.language.languageCode?.identifier ?? "en",
                "offsetMinutes": TimeZone.current.secondsFromGMT() / 60, "memberOrder": query.memberOrder,
            ]
            if let search = query.search {
                view["search"] = search.text
                view["searchPropertiesOnly"] = true
                view["memberMatches"] = search.members
            }
            variables["v\(index)"] = view
        }
        let document = """
            query BoardCards(\(parameters)) { repo(orgUsername: $org, repoUsername: $repo) {\(fields) } }
            fragment Cards on DataList { paginator { totalItems } items { id name recordVersion updatedAt propertyData { propertyId value {
              ... on StringValue { string } ... on IntegerValue { number } ... on DecimalValue { decimal }
              ... on QuantityValue { quantity } ... on SelectValue { optionId } ... on MultiSelectValue { optionIds }
              ... on BooleanValue { boolean } ... on DateValue { date } ... on MemberValue { member }
              ... on RelationValue { dataIds } ... on FormulaValue { formula } ... on RollupValue { rollup }
              ... on IdValue { id } ... on ImageValue { url } ... on LocationValue { latitude longitude }
            } } } }
            """
        let body = try JSONSerialization.data(withJSONObject: ["query": document, "variables": variables])
        let answer = try await fetch("POST", "v1/graphql", [], nil, body)
        try Self.check(answer)
        let object = try? JSONSerialization.jsonObject(with: answer.data) as? [String: Any]
        if let error = (object?["errors"] as? [[String: Any]])?.first {
            throw LibraryError(error["message"] as? String ?? "カードを読み込めませんでした")
        }
        guard let found = (object?["data"] as? [String: Any])?["repo"] as? [String: Any] else {
            throw LibraryError("一覧の応答を読めませんでした")
        }
        return try listings.indices.map { index in
            guard let list = found["l\(index)"] as? [String: Any], let items = list["items"] as? [[String: Any]],
                  let total = (list["paginator"] as? [String: Any])?["totalItems"] as? Int else {
                throw LibraryError("一覧の応答を読めませんでした")
            }
            return Answer(rows: items.compactMap { item in
                guard let id = item["id"] as? String else { return nil }
                var row = RecordRow(
                    id: id, title: item["name"] as? String ?? "", version: item["recordVersion"] as? String ?? "",
                    url: "https://\(PageAddress.webHost)/\(org)/\(repo)/data/\(id)")
                for entry in item["propertyData"] as? [[String: Any]] ?? [] {
                    guard let property = entry["propertyId"] as? String else { continue }
                    row.values[property] = Self.listedValue(entry["value"] as? [String: Any] ?? [:])
                }
                return (row, item["updatedAt"] as? String ?? "")
            }, total: total)
        }
    }

    /// GraphQL names a value's field by its type.
    static func listedValue(_ value: [String: Any]) -> RecordProperty.Value {
        for key in ["quantity", "formula", "rollup"] {
            // Computed and measured values come as JSON text.
            guard let text = value[key] as? String else { continue }
            return RecordProperty.value(try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed))
        }
        if value["latitude"] != nil { return RecordProperty.value(value) }
        return RecordProperty.value(value.first { $0.key != "__typename" }?.value)
    }
}
