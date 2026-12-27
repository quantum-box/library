import CryptoKit
import Foundation

/// Files the app keeps on the device: what the server last answered, for
/// reading offline, and edits the server has not taken yet.
public struct LocalStore: Sendable {
    let folder: URL

    public init(folder: URL) { self.folder = folder }

    func write(_ data: Data, _ name: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
        let options: Data.WritingOptions = .atomic
        #endif
        try data.write(to: folder.appending(path: name), options: options)
    }

    func read(_ name: String) -> Data? { try? Data(contentsOf: folder.appending(path: name)) }

    func remove(_ name: String) { try? FileManager.default.removeItem(at: folder.appending(path: name)) }

    public func removeAll() { try? FileManager.default.removeItem(at: folder) }

    static func name(_ parts: String...) -> String {
        SHA256.hash(data: Data(parts.joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined() + ".json"
    }

    // MARK: Answers

    /// The answers the screens can be drawn from again.
    static let kept: Set<String> = ["get_me", "list_orgs", "list_repos", "list_data", "list_properties", "get_data"]

    private static func key(_ tool: String, _ arguments: [String: Any]) -> String? {
        guard kept.contains(tool),
              let data = try? JSONSerialization.data(withJSONObject: arguments, options: .sortedKeys) else { return nil }
        return name(tool, String(decoding: data, as: UTF8.self))
    }

    public func keep(_ value: Any, tool: String, arguments: [String: Any]) {
        guard let key = Self.key(tool, arguments), JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value) else { return }
        try? write(data, key)
    }

    /// Answers from the device only.
    public var transport: LibraryClient.Transport {
        { tool, arguments in
            guard let key = Self.key(tool, arguments), let data = read(key) else {
                throw LibraryError("オフラインでは開けません", kind: .offline)
            }
            return try JSONSerialization.jsonObject(with: data)
        }
    }
}

/// An edit the server has not taken yet.
public struct Draft: Codable, Equatable, Identifiable, Sendable {
    public let org: String
    public let repo: String
    public let record: String
    public var title: String
    /// Whether this edit changed the title.
    public var renamed: Bool
    /// Nil when the body did not change.
    public var body: String?
    public var bodyProperty: BodyProperty?
    public var properties: [RecordProperty]
    /// The version the edit started from.
    public var version: String
    /// What the properties held before, where that is known.
    public var replaced: [String: RecordProperty.Value]?

    public var id: String { Self.id(org: org, repo: repo, record: record) }

    public static func id(org: String, repo: String, record: String) -> String { LocalStore.name(org, repo, record) }

    public init(
        org: String, repo: String, record: String, title: String, renamed: Bool, body: String?, bodyProperty: BodyProperty?,
        properties: [RecordProperty], version: String, replaced: [String: RecordProperty.Value]? = nil
    ) {
        self.org = org
        self.repo = repo
        self.record = record
        self.title = title
        self.renamed = renamed
        self.body = body
        self.bodyProperty = bodyProperty
        self.properties = properties
        self.version = version
        self.replaced = replaced
    }
}

extension LocalStore {
    public func save(_ draft: Draft) throws { try write(try JSONEncoder().encode(draft), draft.id) }

    public func draft(org: String, repo: String, record: String) -> Draft? {
        read(Draft.id(org: org, repo: repo, record: record)).flatMap { try? JSONDecoder().decode(Draft.self, from: $0) }
    }

    /// Removes the draft, unless it changed since `sent` was read.
    public func remove(_ sent: Draft) {
        guard draft(org: sent.org, repo: sent.repo, record: sent.record) == sent else { return }
        remove(sent.id)
    }

    public func removeDraft(org: String, repo: String, record: String) { remove(Draft.id(org: org, repo: repo, record: record)) }

    public func drafts() -> [Draft] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { try? JSONDecoder().decode(Draft.self, from: Data(contentsOf: $0)) }
    }
}

extension Draft {
    /// Adds property values set later. What the first of them replaced stays known.
    public mutating func add(_ edit: Draft) {
        for property in edit.properties {
            if !properties.contains(where: { $0.id == property.id }), let old = edit.replaced?[property.id] {
                replaced = (replaced ?? [:]).merging([property.id: old]) { $1 }
            }
            properties.removeAll { $0.id == property.id }
            properties.append(property)
        }
    }

    /// This edit on top of a newer version, or nil when both changed the same
    /// thing. Text is for the user to compare.
    public func rebased(on latest: Document) -> Draft? {
        guard !renamed, body == nil, latest.version != version else { return nil }
        for mine in properties {
            guard let old = replaced?[mine.id], let now = latest.properties.first(where: { $0.id == mine.id }) else { return nil }
            var before = mine
            before.value = old
            guard now.holdsSame(as: before) || now.holdsSame(as: mine) else { return nil }
        }
        var next = self
        next.title = latest.title
        next.version = latest.version
        return next
    }

    /// Whether the server already holds this edit, as after a save whose answer was lost.
    func isSaved(in document: Document) -> Bool {
        if renamed, document.title != (try? LibraryClient.recordName(title)) { return false }
        if let body, !Self.sameBody(body, document.body) { return false }
        return properties.allSatisfy { mine in
            document.properties.first { $0.id == mine.id }.map(mine.holdsSame) ?? false
        }
    }

    /// The edit's text, to copy when the document cannot be opened.
    public var plainText: String {
        let text = body.map { body in
            LibraryClient.richText(try? JSONSerialization.jsonObject(with: Data(body.utf8))) ?? body
        }
        let fields = properties.map { "\($0.name): \($0.summary)" }
        return ([title] + fields + [text ?? ""]).filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// Rich text is JSON, whose spelling may differ.
    public static func sameBody(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        let parse = { (text: String) in try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSArray }
        guard let a = parse(a), let b = parse(b) else { return false }
        return a == b
    }
}

extension LibraryClient {
    /// Saves a draft and returns the record's new version.
    ///
    /// A conflict may be this very edit, saved before with the answer lost.
    /// Then `matches` tells whether the rest of the latest document is what
    /// the screen shows too; if not, its next save would undo that change.
    public func save(
        _ draft: Draft, matches: @Sendable (Document) async -> Bool = { _ in true }
    ) async throws -> String {
        do {
            return try await save(
                org: draft.org, repo: draft.repo, id: draft.record, title: draft.title,
                body: draft.body.flatMap { body in draft.bodyProperty.map { ($0, body) } },
                properties: draft.properties, expectedVersion: draft.version)
        } catch let error as LibraryError where error.kind == .conflict {
            let latest = try? await document(org: draft.org, repo: draft.repo, id: draft.record)
            guard let latest, draft.isSaved(in: latest), await matches(latest) else { throw error }
            return latest.version
        }
    }
}
