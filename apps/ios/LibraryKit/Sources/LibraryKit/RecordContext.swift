import Foundation

/// A link between records, in either direction.
public struct RecordLink: Decodable, Hashable, Identifiable, Sendable {
    public let incoming: Bool
    public let propertyId: String
    public let propertyLabel: String?
    public let repo: String
    public let repoName: String?
    public let dataId: String
    /// Nil when the record is gone or cannot be read.
    public let name: String?
    public var id: String { "\(incoming)/\(propertyId)/\(repo)/\(dataId)" }
}

public struct RecordVersion: Decodable, Hashable, Identifiable, Sendable {
    public let recordVersion: String
    public let name: String
    public let updatedAt: String
    public var id: String { recordVersion }
    public var date: Date? { RecordProperty.date(updatedAt) }
}

public struct VersionList: Decodable, Sendable {
    public let current: RecordVersion
    public var items: [RecordVersion]
    public var nextBefore: String?
}

/// An earlier version beside the current one, as text for reading.
public struct VersionComparison: Sendable {
    public struct Change: Identifiable, Sendable {
        public let id: String
        public let label: String
        public let before: String
        public let after: String
    }

    public let version: RecordVersion
    public let current: RecordVersion
    public let changes: [Change]
    /// Whether the version still fits the repository's properties.
    public let restorable: Bool
}

/// A link that opens one record without signing in.
public struct PublicLink: Decodable, Identifiable, Sendable {
    public let id: String
    public let name: String?
    public let createdAt: String
    public let active: Bool
    public var date: Date? { RecordProperty.date(createdAt) }

    enum CodingKeys: String, CodingKey {
        case id, name, active
        case createdAt = "created_at"
    }
}

extension LibraryClient {
    /// The records this one links to and the ones linking here.
    public func links(org: String, repo: String, id: String) async throws -> [RecordLink] {
        struct Page: Decodable {
            let items: [RecordLink]
            let nextCursor: String?
        }
        var links: [RecordLink] = []
        var cursor: String?
        repeat {
            var arguments: [String: Any] = ["org": org, "repo": repo, "data_id": id, "include_relations": true]
            if let cursor { arguments["relations_cursor"] = cursor }
            let page: Page = try Self.field(try await callTool("get_data", arguments), "relations")
            links += page.items
            cursor = page.nextCursor
        } while cursor != nil
        return links
    }

    public func versions(org: String, repo: String, id: String, before: String? = nil) async throws -> VersionList {
        var arguments: [String: Any] = ["org": org, "repo": repo, "data_id": id, "include_versions": true]
        if let before { arguments["versions_before"] = before }
        return try Self.field(try await callTool("get_data", arguments), "versions")
    }

    public func compare(org: String, repo: String, id: String, version: String) async throws -> VersionComparison {
        async let record = callTool(
            "get_data", ["org": org, "repo": repo, "data_id": id, "compare_version": version])
        async let schema = callTool("list_properties", ["org": org, "repo": repo])
        let properties: [PropertyDefinition] = try Self.field(try await schema, "properties")
        return try Self.comparison(try await record, properties: properties)
    }

    /// Brings an earlier version back as a new one. `current` is the version it was compared with.
    public func restore(org: String, repo: String, id: String, version: String, current: String) async throws {
        _ = try await callTool("update_data", [
            "org": org, "repo": repo, "data_id": id,
            "restore_version": version, "expected_record_version": current,
        ])
    }

    public func publicLinks(org: String, repo: String, id: String) async throws -> [PublicLink] {
        let links: [PublicLink] = try Self.field(
            try await callTool("list_share_links", ["org": org, "repo": repo, "data_id": id]), "share_links")
        return links.filter(\.active)
    }

    /// The address is only ever returned here.
    public func createPublicLink(org: String, repo: String, id: String) async throws -> URL {
        let value = try await callTool(
            "create_share_link", ["org": org, "repo": repo, "data_id": id, "name": "iOS アプリ"])
        let address: String = try Self.field(value, "url")
        guard let url = URL(string: address) else { throw LibraryError("公開リンクを読めませんでした") }
        return url
    }

    public func revokePublicLink(org: String, repo: String, link: String) async throws {
        _ = try await callTool("revoke_share_link", ["org": org, "repo": repo, "share_link_id": link])
    }

    // MARK: Reading versions

    static func comparison(_ value: Any, properties: [PropertyDefinition]) throws -> VersionComparison {
        guard let comparison = (value as? [String: Any])?["comparison"] as? [String: Any] else {
            throw LibraryError("変更履歴を読めませんでした")
        }
        let version: RecordVersion = try field(comparison, "version")
        let current: RecordVersion = try field(comparison, "current")
        let names = comparison["relationNames"] as? [String: [String: String]] ?? [:]
        var changes: [VersionComparison.Change] = []
        if version.name != current.name {
            changes.append(.init(id: "title", label: "タイトル", before: version.name, after: current.name))
        }
        for entry in comparison["properties"] as? [[String: Any]] ?? [] where entry["changed"] as? Bool == true {
            guard let id = entry["propertyId"] as? String else { continue }
            let options = properties.first { $0.id == id }?.meta?.items ?? []
            let text = { (stored: Any?) in
                storedText(stored, type: entry["typeKey"] as? String ?? "", options: options, names: names)
            }
            let label = (entry["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? entry["key"] as? String ?? id
            changes.append(.init(id: id, label: label, before: text(entry["value"]), after: text(entry["currentValue"])))
        }
        return VersionComparison(
            version: version, current: current, changes: changes,
            restorable: comparison["compatible"] as? Bool ?? false)
    }

    /// A stored value as plain text. Past content is never rendered as markup.
    static func storedText(
        _ value: Any?, type: String, options: [PropertyDefinition.Meta.Item], names: [String: [String: String]]
    ) -> String {
        func option(_ id: String) -> String { options.first { $0.id == id }?.name ?? id }
        switch value {
        case nil, is NSNull: return ""
        case let text as String:
            if type == "select" { return option(text) }
            if type == "member" { return text.isEmpty ? "" : "メンバー" }
            if type == "rich_text" { return richText(try? JSONSerialization.jsonObject(with: Data(text.utf8))) ?? text }
            return text
        case let number as NSNumber:
            return CFGetTypeID(number) == CFBooleanGetTypeID() ? (number.boolValue ? "オン" : "オフ") : number.stringValue
        case let ids as [String]: return ids.map(option).joined(separator: ", ")
        case let object as [String: Any]:
            if let ids = object["data_ids"] as? [String] {
                let titles = names[object["database_id"] as? String ?? ""] ?? [:]
                return ids.map { titles[$0] ?? "開けないページ" }.joined(separator: ", ")
            }
            if let number = object["value"] { return "\(number) \(object["unit"] as? String ?? "")" }
        default: break
        }
        if type == "rich_text", let text = richText(value) { return text }
        guard let value, JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    /// The text of BlockNote blocks, one line for each.
    static func richText(_ value: Any?) -> String? {
        guard let blocks = value as? [[String: Any]] ?? (value as? [String: Any])?["blocks"] as? [[String: Any]] else {
            return nil
        }
        func inline(_ value: Any?) -> String {
            switch value {
            case let text as String: text
            case let parts as [Any]: parts.map(inline).joined()
            case let part as [String: Any]:
                if let rows = part["rows"] as? [[String: Any]] {
                    rows.map { (($0["cells"] as? [Any]) ?? []).map(inline).joined(separator: " | ") }
                        .joined(separator: "\n")
                } else if let text = part["text"] as? String { text } else { inline(part["content"]) }
            default: ""
            }
        }
        func lines(_ blocks: [[String: Any]]) -> [String] {
            blocks.flatMap { [inline($0["content"])] + lines($0["children"] as? [[String: Any]] ?? []) }
        }
        return lines(blocks).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// The record an address points at: `/org/repo/data/id`, on the web client's
/// origin or, for links written inside a body, without one.
public struct PageAddress: Hashable, Sendable {
    public let org: String
    public let repo: String
    public let id: String

    public static let webHost = "app.txlibrary.com"
    /// Links written before `webHost` changed still open in the app.
    public static let formerWebHost = "planetlibrary.txcloud.app"

    public init(org: String, repo: String, id: String) {
        (self.org, self.repo, self.id) = (org, repo, id)
    }

    public init?(_ url: URL) {
        guard url.isFileURL || (url.scheme == "https" && [Self.webHost, Self.formerWebHost].contains(url.host())) else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 4, parts[2] == "data",
              parts[3].wholeMatch(of: #/[A-Za-z0-9_-]+/#) != nil else { return nil }
        (org, repo, id) = (parts[0], parts[1], parts[3])
    }
}
