import Foundation

public struct Org: Codable, Hashable, Identifiable, Sendable {
    public let username: String
    public let name: String
    public var id: String { username }
    public var displayName: String { name.isEmpty ? username : name }
}

public struct Repo: Codable, Hashable, Identifiable, Sendable {
    public let username: String
    public let name: String
    public let description: String?
    public let isPublic: Bool
    /// The databases a relation property can point at.
    public var databases: [String]?
    public var id: String { username }
    public var displayName: String { name.isEmpty ? username : name }

    enum CodingKeys: String, CodingKey {
        case username, name, description, databases
        case isPublic = "is_public"
    }
}

public struct DataSummary: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public var title: String
    public var url: String?

    public init(id: String, title: String, url: String? = nil) {
        self.id = id
        self.title = title
        self.url = url
    }

    public var displayTitle: String {
        title.trimmingCharacters(in: .whitespaces).isEmpty ? "無題" : title
    }
}

public struct DataPage: Sendable {
    public var items: [DataSummary]
    public var total: Int
}

/// Who is signed in.
public struct Me: Decodable, Sendable {
    public let id: String
    /// Missing for an account without a display name.
    public let name: String?
    public let username: String?
    public var displayName: String { name.flatMap { $0.isEmpty ? nil : $0 } ?? "名前未設定" }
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
    /// The record's page in the web client.
    public var url: URL?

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

public struct BodyProperty: Codable, Equatable, Sendable {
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
            var key: String?
        }
        var items: [Item]?
        var includeTime: Bool?
        var allowedUnits: [String]?
        var defaultUnit: String?
        var databaseID: String?
        var precision: Int?
        var scale: Int?
        /// The number settings of a quantity.
        var decimal: Digits?

        struct Digits: Decodable {
            let precision: Int
            let scale: Int
        }

        enum CodingKeys: String, CodingKey {
            case items, precision, scale, decimal
            case databaseID = "database_id"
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
            databaseID = try? values.decode(String.self, forKey: .databaseID)
            precision = try? values.decode(Int.self, forKey: .precision)
            scale = try? values.decode(Int.self, forKey: .scale)
            decimal = try? values.decode(Digits.self, forKey: .decimal)
        }
    }

    var type: String { propertyType.lowercased().replacingOccurrences(of: "_", with: "") }
}

/// The Library calls the screens make, through the MCP tools over their plain
/// JSON-RPC transport. `RecordReader` has the reads the tools do not offer.
public struct LibraryClient: Sendable {
    /// The largest page the MCP list tools serve.
    public static let pageSize = 100

    /// Runs one MCP tool and returns its JSON.
    public typealias Transport = @Sendable (_ tool: String, _ arguments: [String: Any]) async throws -> Any
    let callTool: Transport

    public init(transport: @escaping Transport) { callTool = transport }

    public func me() async throws -> Me {
        try Self.field(["me": try await callTool("get_me", [:])], "me")
    }

    public func organizations() async throws -> [Org] {
        try await allPages("list_orgs", [:], "organizations")
    }

    public func repos(org: String) async throws -> [Repo] {
        let repos: [Repo] = try await allPages("list_repos", ["org": org], "repos")
        return repos.sorted { $0.displayName.localizedStandardCompare($1.displayName) == .orderedAscending }
    }

    /// Every page of a list tool.
    private func allPages<T: Decodable>(_ tool: String, _ arguments: [String: Any], _ name: String) async throws -> [T] {
        var all: [T] = []
        var page = 1
        while true {
            var arguments = arguments
            arguments["page"] = page
            arguments["page_size"] = Self.pageSize
            let value = try await callTool(tool, arguments)
            let items: [T] = try Self.field(value, name)
            all += items
            guard !items.isEmpty, all.count < Self.total(value) ?? 0 else { return all }
            page += 1
        }
    }

    public func dataList(org: String, repo: String, page: Int = 1) async throws -> DataPage {
        let value = try await callTool(
            "list_data", ["org": org, "repo": repo, "page": page, "page_size": Self.pageSize])
        return try Self.dataPage(value)
    }

    public func createRepo(
        org: String, name: String, username: String, description: String, isPublic: Bool
    ) async throws -> Repo {
        var arguments: [String: Any] = [
            "org": org, "name": name, "username": username, "is_public": isPublic, "skip_sample_data": true,
        ]
        if !description.isEmpty { arguments["description"] = description }
        return try Self.field(try await callTool("create_repo", arguments), "repo")
    }

    public func createDocument(
        org: String, repo: String, title: String, properties: [RecordProperty] = []
    ) async throws -> DataSummary {
        var arguments: [String: Any] = ["org": org, "repo": repo, "name": try Self.recordName(title)]
        if !properties.isEmpty { arguments["property_data"] = properties.map(\.wire) }
        return try Self.field(try await callTool("create_data", arguments), "data")
    }

    public func deleteDocument(org: String, repo: String, id: String) async throws {
        _ = try await callTool("delete_data", ["org": org, "repo": repo, "data_id": id])
    }

    /// Stores an image in the repository and returns the URL documents embed.
    public func uploadImage(org: String, repo: String, jpeg: Data) async throws -> String {
        let value = try await callTool("upload_image", [
            "org": org, "repo": repo, "content_type": "image/jpeg", "data": jpeg.base64EncodedString(),
        ])
        return try Self.field(value, "url")
    }

    /// The server takes no blank names and at most 191 characters.
    static func recordName(_ title: String) throws -> String {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.unicodeScalars.count <= 191 else {
            throw LibraryError("タイトルが長すぎます。191文字までにしてください。")
        }
        return name.isEmpty ? "無題" : name
    }

    /// Why the server would refuse a repository address, or nil when it takes it.
    public static func addressProblem(_ address: String) -> String? {
        if address.contains(where: { !$0.isASCII || !($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) {
            return "半角の英数字と - _ だけを使えます。"
        }
        if !(3...40).contains(address.count) { return "3〜40文字にしてください。" }
        if "-_".contains(address.first!) || "-_".contains(address.last!) { return "先頭と末尾に - や _ は使えません。" }
        if address.contains("--") || address.contains("__") { return "- や _ は続けて使えません。" }
        return nil
    }

    /// An address made from a name in Latin letters.
    public static func address(from name: String) -> String {
        let words = name.lowercased().map { $0.isASCII && ($0.isLetter || $0.isNumber) ? $0 : "-" }.split(separator: "-")
        let whole = words.map { String($0) }.joined(separator: "-").prefix(40)
        return String(whole.last == "-" ? whole.dropLast() : whole)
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
            "name": try Self.recordName(title),
            "property_data": values,
        ]
        if !expectedVersion.isEmpty { arguments["expected_record_version"] = expectedVersion }
        let value = try await callTool("update_data", arguments)
        if let version = Self.recordVersion(value) { return version }
        // The response did not carry it: read the record back.
        return try await document(org: org, repo: repo, id: id).version
    }

    // MARK: Transport

    /// The server's `/mcp` endpoint. `unauthorized` runs with the token it rejects.
    public static func server(
        token: @escaping @Sendable () async throws -> String,
        unauthorized: @escaping @Sendable (String) async -> Void
    ) -> Transport {
        { name, arguments in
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
            if status == 401 { await unauthorized(token) }
            guard (200..<300).contains(status) else {
                throw LibraryError(HTTP.describe(status: status, body: data), kind: status == 401 ? .signedOut : .other)
            }
            return try toolResult(data)
        }
    }

    /// The tool's own JSON, or the error the server or the tool reported.
    static func toolResult(_ data: Data) throws -> Any {
        guard let envelope = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw LibraryError("MCP の応答を読めませんでした")
        }
        if let error = envelope["error"] {
            let message = (error as? [String: Any])?["message"] as? String
            throw LibraryError(tool: message ?? "\(error)")
        }
        guard let result = envelope["result"] as? [String: Any] else {
            throw LibraryError("MCP の応答に結果がありません")
        }
        guard let content = result["content"] as? [[String: Any]],
              let text = content.first?["text"] as? String
        else { throw LibraryError("MCP の応答に本文がありません") }
        if result["isError"] as? Bool == true { throw LibraryError(tool: text) }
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
        return DataPage(items: items, total: total(value) ?? items.count)
    }

    static func total(_ value: Any) -> Int? {
        let paginator = (value as? [String: Any])?["paginator"] as? [String: Any]
        return (paginator?["total_items"] as? NSNumber)?.intValue
    }

    /// The property the body lives in, picked the way the server's markdown
    /// composer picks it: one named `content` first, then by type.
    static func bodyProperty(_ properties: [PropertyDefinition]) -> PropertyDefinition? {
        // By type, as in the web client, so that both open and share the same one.
        ["richtext", "markdown", "html"].lazy.compactMap { type in properties.first { $0.type == type } }.first
            ?? properties.first { $0.name.lowercased() == "content" && $0.type == "string" }
    }

    static func document(_ value: Any, properties: [PropertyDefinition]) throws -> Document {
        var document = try content(value, properties: properties)
        let data = (value as? [String: Any])?["data"] as? [String: Any]
        document.url = (data?["url"] as? String).flatMap(URL.init(string:))
        return document
    }

    private static func content(_ value: Any, properties: [PropertyDefinition]) throws -> Document {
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
        if definition.type == "html", Artifact.isMarkup(body) {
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
