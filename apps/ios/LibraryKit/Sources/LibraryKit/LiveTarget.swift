import Foundation

/// One body others may edit at the same time (Photon Live): a room on the
/// sync worker, which saves what it holds through library-api.
///
/// The editor page holds the room. The requests that need the user's token
/// are sent from here, so that the page never sees it.
public struct LiveTarget: Equatable, Sendable {
    public static let productionBase = URL(string: "https://library-client-sync.quantum-box.workers.dev")!
    /// Where the editor page is loaded from. The worker admits it by this exact name.
    public static let pageOrigin = "library-ios://localhost"

    public let org: String
    public let repo: String
    public let id: String
    public let property: BodyProperty
    public let base: URL
    /// Nil against a local worker, whose documents library-api does not have.
    let api: URL?

    /// Nil for a body the worker does not take.
    public init?(
        org: String, repo: String, id: String, document: Document,
        base: URL = productionBase, api: URL? = OAuth.apiBase
    ) {
        guard let property = document.property else { return nil }
        switch (document.format, property.valueType) {
        case (.markdown, "markdown"), (.richText, "rich_text"): break
        default: return nil
        }
        (self.org, self.repo, self.id, self.property, self.base, self.api) = (org, repo, id, property, base, api)
    }

    /// The worker's answer to opening a session, for the page to read.
    public func openSession(token: String) async throws -> (status: Int, body: String) {
        let (data, status) = try await HTTP.post(
            base.appending(path: "live/session"),
            json: ["org": org, "repo": repo, "data_id": id, "property_id": property.id],
            headers: ["Authorization": "Bearer \(token)", "Origin": Self.pageOrigin])
        return Self.answer(status: status, body: String(decoding: data, as: UTF8.self))
    }

    /// A worker that does not know this app's origin yet refuses everyone, for
    /// as long as it is deployed. The page is told so in the words for a
    /// worker with Live turned off, which it does not ask again.
    static func answer(status: Int, body: String) -> (status: Int, body: String) {
        guard status == 403, body.contains("Live origin is not allowed") else { return (status, body) }
        return (404, #"{"code":"LIVE_DISABLED"}"#)
    }

    /// Saves a body the room could not take, only if the record is still at `version`.
    public func checkpoint(_ body: String, version: String, token: String) async throws {
        guard let api else { return }
        _ = try await HTTP.post(
            api.appending(path: "v1beta/repos/\(org)/\(repo)/data/\(id)/live/checkpoint"),
            json: [
                "property_id": property.id, "operation_id": UUID().uuidString.lowercased(),
                "expected_record_version": version,
                "format": property.valueType == "rich_text" ? "richText" : "markdown", "body": body,
            ],
            headers: ["Authorization": "Bearer \(token)"])
    }

    /// The later of two record versions, which are decimal numbers.
    public static func newer(_ a: String, _ b: String) -> String {
        guard let x = Decimal(string: a), let y = Decimal(string: b) else { return a.isEmpty ? b : a }
        return y > x ? b : a
    }
}

extension LibraryClient {
    /// Saves a draft while others keep saving the same record: a room raises
    /// the version every time it saves the body.
    ///
    /// `base` is what the edit started from. An edit goes on top of the latest
    /// version as long as nobody else changed the same fields; otherwise this
    /// throws a conflict. The title is always sent, so one changed elsewhere
    /// is sent back as it is now.
    public func save(_ draft: Draft, startedFrom base: Document) async throws -> String {
        var attempt = 0
        while true {
            attempt += 1
            let latest = try await document(org: draft.org, repo: draft.repo, id: draft.record)
            if draft.isSaved(in: latest) { return latest.version }
            guard draft.fits(on: latest, startedFrom: base) else {
                throw LibraryError("ほかの場所で更新されています", kind: .conflict)
            }
            do {
                return try await save(
                    org: draft.org, repo: draft.repo, id: draft.record,
                    title: draft.renamed ? draft.title : latest.title,
                    body: draft.body.flatMap { body in draft.bodyProperty.map { ($0, body) } },
                    properties: draft.properties, expectedVersion: latest.version)
            } catch let error as LibraryError where error.kind == .conflict && attempt < 4 {
                continue
            }
        }
    }
}

extension Draft {
    /// Whether nobody else changed the fields this edit changes.
    func fits(on latest: Document, startedFrom base: Document) -> Bool {
        if renamed, latest.title != base.title, latest.title != title { return false }
        if body != nil, latest.version != base.version, !Self.sameBody(latest.body, base.body) { return false }
        return properties.allSatisfy { mine in
            guard let now = latest.properties.first(where: { $0.id == mine.id }) else { return false }
            let before = base.properties.first { $0.id == mine.id }
            return mine.holdsSame(as: now) || before?.holdsSame(as: now) ?? true
        }
    }
}
