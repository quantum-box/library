import Foundation

public struct Org: Codable, Hashable, Identifiable, Sendable {
    public let username: String
    public let name: String
    public var id: String { username }
    public var displayName: String { name.isEmpty ? username : name }
}

public struct Repo: Decodable, Hashable, Identifiable, Sendable {
    public let username: String
    public let name: String
    public let description: String?
    public let isPublic: Bool
    public var id: String { username }

    enum CodingKeys: String, CodingKey {
        case username, name, description
        case isPublic = "is_public"
    }
}

public struct DataSummary: Decodable, Hashable, Identifiable, Sendable {
    public let id: String
    public let title: String
}

public struct DataPage: Sendable {
    public let items: [DataSummary]
    public let total: Int
}

/// A record as the editor needs it.
public struct Document: Equatable, Sendable {
    public enum Format: String, Sendable {
        case markdown, richText, html
    }

    public var title: String
    public var body: String
    /// How the editor page reads `body`.
    public var format: Format
    /// Where the body is saved. Nil when the record cannot be edited here.
    public var property: BodyProperty?
    /// The record's other fields, in the repository's order.
    public var properties: [RecordProperty]
    /// Sent back on save so an edit made elsewhere is not overwritten.
    public var version: String

    public init(
        title: String, body: String, format: Format, property: BodyProperty?,
        properties: [RecordProperty] = [], version: String
    ) {
        self.title = title
        self.body = body
        self.format = format
        self.property = property
        self.properties = properties
        self.version = version
    }
}

public struct BodyProperty: Equatable, Sendable {
    public let id: String
    /// The `value_type` `update_data` expects.
    public let valueType: String

    public init(id: String, valueType: String) {
        self.id = id
        self.valueType = valueType
    }
}

struct PropertyDefinition: Decodable {
    let id: String
    let name: String
    let propertyType: String
    var displayName: String?
    var meta: Meta?

    enum CodingKeys: String, CodingKey {
        case id, name, meta
        case propertyType = "property_type"
        case displayName = "display_name"
    }

    /// The settings of the types this app edits.
    struct Meta: Decodable {
        struct Item: Decodable {
            let id: String
            let name: String
        }
        var items: [Item]?
        var includeTime: Bool?
        var allowedUnits: [String]?
        var defaultUnit: String?

        enum CodingKeys: String, CodingKey {
            case items
            case includeTime = "include_time"
            case allowedUnits = "allowed_units"
            case defaultUnit = "default_unit"
        }

        /// Settings vary by type, so an unexpected shape reads as none.
        init(from decoder: Decoder) throws {
            guard let values = try? decoder.container(keyedBy: CodingKeys.self) else { return }
            items = try? values.decode([Item].self, forKey: .items)
            includeTime = try? values.decode(Bool.self, forKey: .includeTime)
            allowedUnits = try? values.decode([String].self, forKey: .allowedUnits)
            defaultUnit = try? values.decode(String.self, forKey: .defaultUnit)
        }
    }

    var type: String { propertyType.lowercased().replacingOccurrences(of: "_", with: "") }
}

/// The Library calls the screens make. The sign-in token is issued for the
/// MCP resource and library-api only accepts it at `/mcp` (the CLI sends it
/// nowhere else), so every call goes through the MCP tools over their plain
/// JSON-RPC transport.
public struct LibraryClient: Sendable {
    /// The largest page the MCP list tools serve.
    static let pageSize = 100

    /// A token good for at least another minute.
    let token: @Sendable () async throws -> String
    /// Called when the server rejects the token.
    let unauthorized: @Sendable () async -> Void

    public init(
        token: @escaping @Sendable () async throws -> String,
        unauthorized: @escaping @Sendable () async -> Void
    ) {
        self.token = token
        self.unauthorized = unauthorized
    }

    public func organizations() async throws -> [Org] {
        let value = try await callTool("list_orgs", ["page_size": Self.pageSize])
        return try Self.field(value, "organizations")
    }

    public func repos(org: String) async throws -> [Repo] {
        let value = try await callTool("list_repos", ["org": org, "page_size": Self.pageSize])
        let repos: [Repo] = try Self.field(value, "repos")
        return repos.sorted { $0.name.lowercased() < $1.name.lowercased() }
    }

    public func dataList(org: String, repo: String) async throws -> DataPage {
        let value = try await callTool(
            "list_data", ["org": org, "repo": repo, "page": 1, "page_size": Self.pageSize])
        return try Self.dataPage(value)
    }

    public func document(org: String, repo: String, id: String) async throws -> Document {
        async let record = callTool("get_data", ["org": org, "repo": repo, "data_id": id])
        async let schema = callTool("list_properties", ["org": org, "repo": repo])
        let properties: [PropertyDefinition] = try Self.field(try await schema, "properties")
        return try Self.document(try await record, properties: properties)
    }

    /// Saves the title, the body when given, and the changed properties, and
    /// returns the record's new version. Fields left out keep their values.
    public func save(
        org: String, repo: String, id: String, title: String,
        body: (property: BodyProperty, text: String)?, properties: [RecordProperty], expectedVersion: String
    ) async throws -> String {
        var values = properties.map(\.wire)
        if let body {
            values.append(["property_id": body.property.id, "value_type": body.property.valueType, "value": body.text])
        }
        var arguments: [String: Any] = [
            "org": org, "repo": repo, "data_id": id,
            "name": title.trimmingCharacters(in: .whitespacesAndNewlines),
            "property_data": values,
        ]
        if !expectedVersion.isEmpty { arguments["expected_record_version"] = expectedVersion }
        let value = try await callTool("update_data", arguments)
        if let version = Self.recordVersion(value) { return version }
        // The response did not carry it: read the record back.
        return try await document(org: org, repo: repo, id: id).version
    }

    // MARK: Transport

    func callTool(_ name: String, _ arguments: [String: Any]) async throws -> Any {
        let token = try await token()
        let (data, status) = try await HTTP.post(
            OAuth.apiBase.appending(path: "mcp"),
            json: [
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": ["name": name, "arguments": arguments],
            ],
            headers: ["Authorization": "Bearer \(token)"])
        if status == 401 { await unauthorized() }
        guard (200..<300).contains(status) else {
            throw LibraryError(HTTP.describe(status: status, body: data))
        }
        return try Self.toolResult(data)
    }

    /// The tool's own JSON, or the error the server or the tool reported.
    static func toolResult(_ data: Data) throws -> Any {
        guard let envelope = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw LibraryError("MCP の応答を読めませんでした")
        }
        if let error = envelope["error"] {
            let message = (error as? [String: Any])?["message"] as? String
            throw LibraryError(message ?? "\(error)")
        }
        guard let result = envelope["result"] as? [String: Any] else {
            throw LibraryError("MCP の応答に結果がありません")
        }
        guard let content = result["content"] as? [[String: Any]],
              let text = content.first?["text"] as? String
        else { throw LibraryError("MCP の応答に本文がありません") }
        if result["isError"] as? Bool == true { throw LibraryError(text) }
        guard let value = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed) else {
            throw LibraryError("MCP の本文を読めませんでした")
        }
        return value
    }

    static func field<T: Decodable>(_ value: Any, _ name: String) throws -> T {
        let inner = (value as? [String: Any])?[name] ?? NSNull()
        let data = try JSONSerialization.data(withJSONObject: inner, options: .fragmentsAllowed)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw LibraryError("\(name) を読めませんでした: \(error.localizedDescription)")
        }
    }

    static func dataPage(_ value: Any) throws -> DataPage {
        let items: [DataSummary] = try field(value, "data")
        let paginator = (value as? [String: Any])?["paginator"] as? [String: Any]
        let total = (paginator?["total_items"] as? NSNumber)?.intValue ?? items.count
        return DataPage(items: items, total: total)
    }

    /// The property the body lives in, picked the way the server's markdown
    /// composer picks it: one named `content` first, then by type.
    static func bodyProperty(_ properties: [PropertyDefinition]) -> PropertyDefinition? {
        let types = ["richtext", "markdown", "html"]
        if let content = properties.first(where: {
            $0.name.lowercased() == "content" && (types + ["string"]).contains($0.type)
        }) {
            return content
        }
        return types.lazy.compactMap { type in properties.first { $0.type == type } }.first
    }

    static func document(_ value: Any, properties: [PropertyDefinition]) throws -> Document {
        guard let data = (value as? [String: Any])?["data"] as? [String: Any] else {
            throw LibraryError("ドキュメントがありません")
        }
        let title = data["title"] as? String ?? ""
        let version = recordVersion(value) ?? ""
        var stored: [String: Any] = [:]
        for entry in data["property_data"] as? [[String: Any]] ?? [] {
            if let id = entry["property_id"] as? String { stored[id] = entry["value"] }
        }
        let bodyID = bodyProperty(properties)?.id
        let fields = properties.filter { $0.id != bodyID }.map { $0.property(stored: stored[$0.id]) }
        guard let definition = bodyProperty(properties) else {
            let (_, body) = Markdown.splitFrontmatter(data["markdown"] as? String ?? "")
            return Document(title: title, body: body, format: .markdown, property: nil, properties: fields, version: version)
        }
        let content = stored[definition.id] ?? NSNull()
        let body: String
        if let text = content as? String {
            body = text
        } else if content is NSNull {
            body = ""
        } else {
            body = String(decoding: try JSONSerialization.data(withJSONObject: content), as: UTF8.self)
        }
        var format = Document.Format.markdown
        var valueType = definition.type
        if definition.type == "richtext" {
            format = .richText
            valueType = "rich_text"
        }
        var property: BodyProperty? = BodyProperty(id: definition.id, valueType: valueType)
        // Real HTML is shown, not edited: blocks cannot hold all of it.
        if definition.type == "html" && body.drop(while: \.isWhitespace).hasPrefix("<") {
            format = .html
            property = nil
        }
        return Document(title: title, body: body, format: format, property: property, properties: fields, version: version)
    }

    static func recordVersion(_ value: Any) -> String? {
        let object = value as? [String: Any]
        let data = object?["data"] as? [String: Any]
        for candidate in [data?["record_version"], object?["record_version"]] {
            if let string = candidate as? String, !string.isEmpty { return string }
            if let number = candidate as? NSNumber { return number.stringValue }
        }
        return nil
    }
}
