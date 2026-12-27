import LibraryKit
import SwiftUI
import WebKit

/// What the editor page needs to edit a body together with others.
struct LiveAccess {
    let target: LiveTarget
    /// How the others see this user.
    let user: String
    let token: @MainActor () async throws -> String

    /// Answers a request from the page. Nothing in the answer is the token.
    @MainActor func openSession() async throws -> [String: Any] {
        do {
            let answer = try await target.openSession(token: try await token())
            return ["status": answer.status, "body": answer.body]
        } catch let error as LibraryError where error.kind == .signedOut {
            return ["status": 401, "body": "{}"]
        }
    }

    @MainActor func checkpoint(_ body: String, version: String) async throws {
        try await target.checkpoint(body, version: version, token: try await token())
    }
}

/// How shared editing stands, as the editor page reports it.
struct LiveReport: Equatable {
    /// The page's `LiveBodyMode`.
    enum Mode: String { case joining, live, rejoining, conflict, unavailable }
    var mode = Mode.joining
    var connected = false
    /// Something typed here is not saved by the room yet.
    var dirty = false
    /// The version the room last saw.
    var version = ""
    /// The names of the others in the room.
    var peers: [String] = []

    init() {}

    init?(_ message: [String: Any]) {
        guard let mode = (message["mode"] as? String).flatMap(Mode.init) else { return nil }
        self.mode = mode
        connected = message["connected"] as? Bool ?? false
        dirty = message["dirty"] as? Bool ?? false
        version = message["recordVersion"] as? String ?? ""
        peers = message["peers"] as? [String] ?? []
    }
}

extension AppModel {
    /// Nil when the body cannot be shared: made-up data, or a format the worker does not take.
    func liveAccess(org: String, repo: String, id: String, document: LibraryKit.Document) -> LiveAccess? {
        #if DEBUG
        if sample != nil { return nil }
        #endif
        guard let target = LiveTarget(org: org, repo: repo, id: id, document: document) else { return nil }
        return LiveAccess(target: target, user: signedInName ?? "") { [weak self] in
            guard let self else { throw CancellationError() }
            return try await self.liveToken()
        }
    }
}

/// Who else is editing the document.
struct LivePeers: View {
    let names: [String]

    var body: some View {
        if !names.isEmpty {
            Menu {
                Section("いっしょに編集中") {
                    ForEach(names, id: \.self) { Text($0) }
                }
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "person.2.fill")
                    Text("\(names.count)").monospacedDigit()
                }
                .font(.footnote)
                .foregroundStyle(.tint)
            }
            .accessibilityLabel("\(names.joined(separator: "、"))が編集中")
        }
    }
}

/// Serves the editor page's files from the app. The sync worker admits pages
/// by their origin, and a page loaded from a file has none.
final class EditorFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "library-ios"
    static let page = URL(string: LiveTarget.pageOrigin + "/editor.html")!

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let types = ["html": "text/html", "js": "text/javascript", "css": "text/css"]
        guard let url = task.request.url, url.host() == Self.page.host(),
              url.deletingPathExtension().path() == "/editor", let type = types[url.pathExtension],
              let file = Bundle.main.url(forResource: "editor", withExtension: url.pathExtension),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe)
        else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        task.didReceive(HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: nil,
            headerFields: ["Content-Type": "\(type); charset=utf-8", "Content-Length": "\(data.count)"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

#if DEBUG
/// A local sync worker and the web client's end-to-end API fixture, to try
/// shared editing without an account. See apps/client/docs/data-editor-live.md.
///
/// `LIBRARY_EDITOR_SAMPLE=live LIBRARY_LIVE_URL=http://127.0.0.1:8789`
enum LiveRig {
    private static func setting(_ name: String, _ standard: String) -> String {
        ProcessInfo.processInfo.environment[name] ?? standard
    }

    static let worker = URL(string: setting("LIBRARY_LIVE_URL", "http://127.0.0.1:8789"))!
    static let api = URL(string: setting("LIBRARY_LIVE_API_URL", "http://127.0.0.1:50063"))!
    static let token = setting("LIBRARY_DEV_TOKEN", "dev:local")
    static let (org, repo, id) = ("quantum-box", "photon-core", "seed-data-201")
    static let property = BodyProperty(id: "prop-description", valueType: "markdown")
    /// The fixture's document as it starts out.
    static let document = LibraryKit.Document(
        title: "Prepare release notes", body: "Seed data for deterministic E2E coverage.",
        format: .markdown, property: property, version: "1")

    static func access() -> LiveAccess? {
        LiveTarget(org: org, repo: repo, id: id, document: document, base: worker, api: api)
            .map { LiveAccess(target: $0, user: setting("LIBRARY_LIVE_NAME", "iPhone")) { token } }
    }

    /// The two tools the editor saves with, on the fixture's REST API.
    static let client = LibraryClient { tool, arguments in
        if tool == "list_properties" {
            return ["properties": [["id": property.id, "name": "content", "property_type": "MARKDOWN"]]]
        }
        let url = api.appending(path: "v1beta/repos/\(org)/\(repo)/data/\(id)")
        var stored = try await send(URLRequest(url: url))
        if tool == "update_data" {
            guard stored["recordVersion"] as? String == arguments["expected_record_version"] as? String else {
                throw LibraryError("conflict", kind: .conflict)
            }
            var request = URLRequest(url: url)
            request.httpMethod = "PUT"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let values = arguments["property_data"] as? [[String: Any]] ?? []
            request.httpBody = try JSONSerialization.data(withJSONObject: [
                "name": arguments["name"] ?? "",
                "property_data": values.map { ["property_id": $0["property_id"], "value": ["markdown": $0["value"]]] },
            ])
            stored = try await send(request)
        }
        let items = stored["items"] as? [[String: Any]] ?? []
        let body = items.first { $0["property_id"] as? String == property.id }?["value"] as? [String: Any]
        return ["data": [
            "title": stored["name"] ?? "", "record_version": stored["recordVersion"] ?? "",
            "property_data": [["property_id": property.id, "value": body?["markdown"] ?? ""]],
        ]]
    }

    private static func send(_ request: URLRequest) async throws -> [String: Any] {
        var request = request
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        do {
            let (data, _) = try await URLSession.shared.data(for: request)
            return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        } catch let error as URLError {
            throw LibraryError(error.localizedDescription, kind: .offline)
        }
    }
}
#endif
