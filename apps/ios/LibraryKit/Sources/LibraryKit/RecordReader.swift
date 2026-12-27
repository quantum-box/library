import Foundation

/// What library-api's REST side answered.
public struct RESTAnswer: Sendable {
    public var status: Int
    public var data: Data
    public var etag: String?

    public init(status: Int, data: Data, etag: String? = nil) {
        self.status = status
        self.data = data
        self.etag = etag
    }
}

/// One record as a list or a board shows it, with every property's value.
public struct RecordRow: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public var title: String
    public var version: String
    public var url: String?
    public var values: [String: RecordProperty.Value]

    public init(id: String, title: String, version: String, url: String? = nil, values: [String: RecordProperty.Value] = [:]) {
        self.id = id
        self.title = title
        self.version = version
        self.url = url
        self.values = values
    }

    public var summary: DataSummary { DataSummary(id: id, title: title, url: url) }

    public func isNewer(than other: RecordRow) -> Bool {
        (UInt64(version) ?? 0) > (UInt64(other.version) ?? 0)
    }

    /// The record inside an MCP answer to `get_data`, `create_data` or `update_data`.
    public init?(answer: Any) {
        guard let data = (answer as? [String: Any])?["data"] as? [String: Any],
              let id = data["id"] as? String, let version = LibraryClient.recordVersion(answer) else { return nil }
        self.init(id: id, title: data["title"] as? String ?? "", version: version, url: data["url"] as? String)
        for entry in data["property_data"] as? [[String: Any]] ?? [] {
            guard let property = entry["property_id"] as? String else { continue }
            values[property] = RecordProperty.value(entry["value"])
        }
    }
}

/// Someone who can be put on a record.
public struct Member: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public var name: String?
    public var email: String?

    public init(id: String, name: String?, email: String? = nil) {
        self.id = id
        self.name = name
        self.email = email
    }

    /// The members as choices. Two people with one name also show their address.
    public static func options(_ members: [Member]) -> [RecordProperty.Option] {
        func name(_ member: Member) -> String {
            let name = member.name?.trimmingCharacters(in: .whitespaces) ?? ""
            return name.isEmpty ? member.email ?? member.id : name
        }
        let counts = Dictionary(members.map { (name($0), 1) }, uniquingKeysWith: +)
        return members.map { member in
            let name = name(member)
            return .init(id: member.id, name: counts[name] == 1 ? name : "\(name) (\(member.email ?? member.id))")
        }
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

/// Reads whole repositories over REST, which carries what the MCP list does
/// not: property values, and a tag that tells whether anything changed.
public struct RecordReader: Sendable {
    public typealias Fetch = @Sendable (
        _ method: String, _ path: String, _ query: [URLQueryItem], _ etag: String?, _ body: Data?
    ) async throws -> RESTAnswer

    let fetch: Fetch

    public init(fetch: @escaping Fetch) { self.fetch = fetch }

    public static let pageSize = 100
    /// Enough for a board to stay usable; the screen says when there is more.
    public static let maximum = 3000

    public struct Records: Sendable {
        public var rows: [RecordRow]
        public var total: Int
        public var etag: String?
        /// Whether the reader may change them.
        public var editable: Bool
    }

    /// Every record, the one changed last first, or nil when nothing changed
    /// since `etag`. The tag covers the whole repository, not one page. With
    /// `computed` values it differs each time, so it cannot prove a read whole.
    public func records(
        org: String, repo: String, etag: String? = nil, editable: Bool = true, computed: Bool = false
    ) async throws -> Records? {
        var last: Records?
        var tag = etag
        var editable = editable
        // An edit between two pages can hide a record, so read again then.
        for _ in 0..<3 {
            var first = try await page(1, org, repo, etag: tag, editable: editable)
            if first.status == 403, editable {
                // Only someone who can edit may search unpublished records. Others
                // see them in the plain list, which has no tag and no order.
                editable = false
                first = try await page(1, org, repo, etag: nil, editable: false)
            }
            if first.status == 304 { return last }
            try Self.check(first)
            var records = try Self.records(editable ? first : try await listed(1, org, repo))
            (records.editable, records.etag) = (editable, first.etag)
            let pages = (min(records.total, Self.maximum) + Self.pageSize - 1) / Self.pageSize
            if pages > 1 {
                records.rows += try await rest(2...pages, org, repo, editable: editable)
                var known = Set<String>()
                records.rows.removeAll { !known.insert($0.id).inserted }
            }
            last = records
            tag = first.etag
            if pages <= 1 || first.etag == nil || computed { break }
        }
        return last
    }

    /// Four pages at a time, to go easy on the server.
    private func rest(_ pages: ClosedRange<Int>, _ org: String, _ repo: String, editable: Bool) async throws -> [RecordRow] {
        try await withThrowingTaskGroup(of: (Int, [RecordRow]).self) { group in
            var found: [Int: [RecordRow]] = [:]
            for (index, number) in pages.enumerated() {
                if index >= 4, let (page, rows) = try await group.next() { found[page] = rows }
                group.addTask {
                    let answer = editable
                        ? try await page(number, org, repo, etag: nil, editable: true) : try await listed(number, org, repo)
                    return (number, try Self.records(answer).rows)
                }
            }
            for try await (page, rows) in group { found[page] = rows }
            return pages.flatMap { found[$0] ?? [] }
        }
    }

    private func page(_ number: Int, _ org: String, _ repo: String, etag: String?, editable: Bool) async throws -> RESTAnswer {
        try await fetch("GET", Self.path(org, repo, "data-search"), [
            .init(name: "sort", value: "updated"),
            .init(name: "page", value: "\(number)"), .init(name: "page_size", value: "\(Self.pageSize)"),
        ] + Self.unpublished(editable), etag, nil)
    }

    private func listed(_ number: Int, _ org: String, _ repo: String) async throws -> RESTAnswer {
        try await fetch("GET", Self.path(org, repo, "data-list"), [
            .init(name: "page", value: "\(number)"), .init(name: "page_size", value: "\(Self.pageSize)"),
        ], nil, nil)
    }

    /// These records as they are now, without those that are gone.
    public func records(org: String, repo: String, ids: [String], editable: Bool) async throws -> [RecordRow] {
        var rows: [RecordRow] = []
        for start in stride(from: 0, to: ids.count, by: Self.pageSize) {
            rows += try Self.records(try await fetch("GET", Self.path(org, repo, "data-search"), [
                .init(name: "ids", value: ids[start..<min(start + Self.pageSize, ids.count)].joined(separator: ",")),
                .init(name: "page_size", value: "\(Self.pageSize)"),
            ] + Self.unpublished(editable), nil, nil)).rows
        }
        return rows
    }

    /// One record as it is now, or nil when it is gone.
    public func record(org: String, repo: String, id: String) async throws -> RecordRow? {
        try Self.records(try await fetch(
            "GET", Self.path(org, repo, "data-search"), [.init(name: "ids", value: id)] + Self.unpublished(true), nil, nil)).rows.first
    }

    /// A tag that changes with any record or property of the repository. It
    /// also names the record changed last: with computed values the server
    /// gives another tag each time, and only that record tells.
    public func tag(org: String, repo: String, since tag: String?) async throws -> String? {
        try await state(org: org, repo: repo, since: tag)?.tag ?? tag
    }

    /// How a repository is now.
    public struct State: Sendable {
        public var tag: String
        public var total: Int
        /// Whether the reader may change its records.
        public var editable: Bool
    }

    /// Nil when nothing changed since `tag`.
    public func state(org: String, repo: String, since tag: String?) async throws -> State? {
        let parts = tag?.split(separator: "\n", maxSplits: 1).map(String.init) ?? []
        let (etag, state) = (parts.first, parts.count > 1 ? parts[1] : nil)
        guard let now = try await look(org, repo, etag: etag) else { return nil }
        if now.state == state {
            // Nothing newer: a property changed, or the tag never stays.
            guard let etag = now.etag, try await look(org, repo, etag: etag) == nil else { return nil }
        }
        return State(tag: (now.etag ?? "") + "\n" + now.state, total: now.total, editable: now.editable)
    }

    private func look(_ org: String, _ repo: String, etag: String?) async throws
        -> (etag: String?, state: String, total: Int, editable: Bool)? {
        let query = [URLQueryItem(name: "sort", value: "updated"), URLQueryItem(name: "page_size", value: "1")]
        var answer = try await fetch("GET", Self.path(org, repo, "data-search"), query + Self.unpublished(true), etag, nil)
        let editable = answer.status != 403
        if !editable {
            answer = try await fetch("GET", Self.path(org, repo, "data-search"), query, etag, nil)
        }
        if answer.status == 304 { return nil }
        let newest = try Self.records(answer)
        let state = "\(newest.total) \(newest.rows.first?.id ?? "") \(newest.rows.first?.version ?? "")"
        return (answer.etag, state, newest.total, editable)
    }

    public func properties(org: String, repo: String) async throws -> [RecordProperty] {
        let answer = try await fetch("GET", Self.path(org, repo, "properties"), [], nil, nil)
        try Self.check(answer)
        return try JSONDecoder().decode([Definition].self, from: answer.data).map(\.property)
    }

    /// The views the repository's editors share.
    public func views(org: String, repo: String) async throws -> [SharedView] {
        struct List: Decodable { let items: [SharedView] }
        let answer = try await fetch("GET", Self.path(org, repo, "views"), [], nil, nil)
        try Self.check(answer)
        return try JSONDecoder().decode(List.self, from: answer.data).items
    }

    public func members(org: String) async throws -> [Member] {
        struct Answer: Decodable {
            struct Data: Decodable { let organization: Organization? }
            struct Organization: Decodable { let users: [Member] }
            let data: Data?
        }
        let body = try JSONSerialization.data(withJSONObject: [
            "query": "query($username: String!) { organization(username: $username) { users { id name email } } }",
            "variables": ["username": org],
        ])
        let answer = try await fetch("POST", "v1/graphql", [], nil, body)
        try Self.check(answer)
        guard let users = try JSONDecoder().decode(Answer.self, from: answer.data).data?.organization?.users else {
            throw LibraryError("メンバーを読み込めませんでした")
        }
        return users
    }

    // MARK: Wire

    private static func path(_ org: String, _ repo: String, _ name: String) -> String { "v1beta/repos/\(org)/\(repo)/\(name)" }

    private static func unpublished(_ editable: Bool) -> [URLQueryItem] {
        editable ? [.init(name: "include_unpublished", value: "true")] : []
    }

    static func check(_ answer: RESTAnswer) throws {
        guard !(200..<300).contains(answer.status) else { return }
        throw LibraryError(HTTP.describe(status: answer.status, body: answer.data), kind: answer.status == 401 ? .signedOut : .other)
    }

    static func records(_ answer: RESTAnswer) throws -> Records {
        try check(answer)
        guard let object = try? JSONSerialization.jsonObject(with: answer.data) as? [String: Any],
              let data = object["data"] as? [[String: Any]] else { throw LibraryError("一覧の応答を読めませんでした") }
        let rows = data.compactMap { record -> RecordRow? in
            guard let id = record["id"] as? String else { return nil }
            var row = RecordRow(
                id: id, title: record["name"] as? String ?? "",
                version: record["recordVersion"] as? String ?? "", url: record["url"] as? String)
            for item in record["items"] as? [[String: Any]] ?? [] {
                guard let property = item["property_id"] as? String else { continue }
                row.values[property] = value(item["value"])
            }
            return row
        }
        return Records(rows: rows, total: LibraryClient.total(object) ?? rows.count, etag: answer.etag, editable: true)
    }

    /// REST wraps each value in an object naming its type.
    static func value(_ wrapped: Any?) -> RecordProperty.Value {
        guard let (type, inner) = (wrapped as? [String: Any])?.first else { return .empty }
        switch type {
        case "relation": return RecordProperty.value((inner as? [String: Any])?["data_id"])
        case "richTextPreview": return RecordProperty.value((inner as? [String: Any])?["text"])
        // Bodies come whole, and a list only needs their beginning.
        case "markdown", "html", "richText": return RecordProperty.value((inner as? String).map { String($0.prefix(300)) })
        default: return RecordProperty.value(inner)
        }
    }

    private struct Definition: Decodable {
        struct Option: Decodable {
            let id: String
            var key: String?
            var name: String?
        }
        let id: String
        let name: String
        var display_name: String?
        let property_type: String
        var options: [Option]?
        var database_id: String?
        var include_time: Bool?

        var property: RecordProperty {
            var property = RecordProperty(
                id: id, name: display_name.flatMap { $0.isEmpty ? nil : $0 } ?? name,
                kind: .init(rawValue: property_type.lowercased().replacingOccurrences(of: "_", with: "")) ?? .unknown,
                options: (options ?? []).map { option in
                    .init(id: option.id, name: [option.name, option.key].compactMap { $0 }.first { !$0.isEmpty } ?? option.id, key: option.key)
                },
                includesTime: include_time ?? false)
            property.key = name
            property.databaseID = database_id
            return property
        }
    }

    // MARK: Transport

    /// library-api. It treats a dead token as no token, so the caller has to
    /// hand over a fresh one.
    public static func server(
        token: @escaping @Sendable () async throws -> String,
        unauthorized: @escaping @Sendable (String) async -> Void
    ) -> RecordReader {
        RecordReader { method, path, query, etag, body in
            let token = try await token()
            var url = OAuth.apiBase.appending(path: path)
            if !query.isEmpty { url.append(queryItems: query) }
            var request = URLRequest(url: url)
            request.httpMethod = method
            // The tag is ours to compare, not the system cache's.
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
            if let body {
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let answer = try await HTTP.answer(request)
            if answer.status == 401 { await unauthorized(token) }
            return answer
        }
    }
}

extension LibraryClient {
    /// Completes a `list_properties` answer: the MCP tool leaves out a select's
    /// options unless a client stored them, and never knows the members.
    public static func complete(_ answer: Any, options known: [RecordProperty], members: [Member]) -> Any {
        guard var object = answer as? [String: Any], let properties = object["properties"] as? [[String: Any]] else { return answer }
        let known = Dictionary(known.map { ($0.id, $0.options) }) { first, _ in first }
        let people = Member.options(members)
        object["properties"] = properties.map { property -> [String: Any] in
            let type = (property["property_type"] as? String ?? "").uppercased()
            let options: [RecordProperty.Option]
            switch type {
            case "SELECT", "MULTI_SELECT": options = (property["id"] as? String).flatMap { known[$0] } ?? []
            case "MEMBER": options = people
            default: return property
            }
            guard !options.isEmpty else { return property }
            var property = property
            var meta = property["meta"] as? [String: Any] ?? [:]
            meta["items"] = options.map { ["id": $0.id, "name": $0.name, "key": $0.key ?? ""] }
            property["meta"] = meta
            return property
        }
        return object
    }
}
