#if DEBUG
import Foundation
import LibraryKit
import Observation

/// A made-up library-api in memory, answering the MCP tools the app calls. It
/// lets the screens be tried without an account or a network.
@Observable @MainActor
final class SampleServer {
    static let org = try! JSONDecoder().decode(Org.self, from: Data(#"{"username":"sample","name":"サンプル組織"}"#.utf8))

    static let me = "us_me"
    private static let people = [("us_me", "サンプル利用者"), ("us_sato", "佐藤"), ("us_suzuki", "鈴木")]

    private struct Record {
        var id: String
        var title: String
        var values: [String: Any]
        var version = 1
        var updated = Date()
        var past: [(version: Int, title: String, values: [String: Any], updated: Date)] = []
    }

    var offline = false
    private var repos: [[String: Any]] = []
    private var records: [String: [Record]] = [:]
    private var links: [[String: Any]] = []
    private var count = 0

    init() {
        repos = [
            repo("tasks", "タスク", "進行中の作業", isPublic: false),
            repo("issues", "大きなボード", "2,000 件のタスク", isPublic: false),
            repo("docs", "ドキュメント", "社内向けの手引き", isPublic: true),
            repo("notes", "議事録", "", isPublic: false),
            repo("pages", "ページ", "HTML を埋め込んだ本文", isPublic: false),
            repo("artifacts", "Artifact", "HTML のページ", isPublic: false),
        ]
        records["docs"] = (1...230).map {
            Record(id: "doc_\($0)", title: "手引き \($0)", values: ["content": "# 手引き \($0)\n\n本文です。"])
        }
        records["notes"] = []
        records["issues"] = (1...2000).map { number -> Record in
            let statuses = ["op_1", "op_2", "op_3", "op_4", "op_4", ""]
            let due = Date().addingTimeInterval(Double(number % 40 - 20) * 86400)
            var values: [String: Any] = ["status": statuses[number % 6], "priority": "pr_\(number % 3 + 1)"]
            values["owner"] = number % 4 == 0 ? Self.me : ""
            values["due"] = RecordProperty.text(due, includesTime: false)
            values["parent"] = number > 1000 ? ["issue_0001"] : [String]()
            return Record(
                id: String(format: "issue_%04d", number), title: "課題 \(number)", values: values,
                updated: Date().addingTimeInterval(-Double(number)))
        }
        records["artifacts"] = [
            Record(id: "art_1", title: "売上ダッシュボード", values: ["content": Self.artifact, "state": "op_1", "extra": "<h1>別の HTML</h1>"]),
            Record(id: "art_2", title: "空の Artifact", values: [:]),
        ]
        records["pages"] = [Record(id: "page_1", title: "HTML ブロック入り", values: ["content": String(decoding: try! JSONSerialization.data(withJSONObject: [
            ["id": "a", "type": "paragraph", "props": [String: Any](), "content": [["type": "text", "text": "本文の中の HTML", "styles": [String: Any]()]], "children": [Any]()],
            ["id": "b", "type": "htmlPreview", "props": ["source": Self.artifact], "children": [Any]()],
        ]), as: UTF8.self)])]
        let today = Date()
        let tasks: [(String, String, String, String?, Int)] = [
            ("設計を見直す", "op_2", "pr_1", "us_me", -2), ("iOS アプリを出す", "op_1", "pr_1", "us_me", 3),
            ("リリースノートを書く", "op_1", "pr_3", nil, 10), ("問い合わせフォームの文言を直す", "op_1", "pr_2", "us_sato", 0),
            ("ログイン画面の表示が崩れる件を調べて、原因と直し方をまとめる", "op_2", "pr_2", "us_suzuki", 1),
            ("検索を速くする", "op_3", "pr_2", "us_sato", -5), ("料金表を更新する", "op_4", "pr_3", "us_me", -8),
        ]
        records["tasks"] = tasks.enumerated().map { index, task in
            Record(id: "task_\(index + 1)", title: task.0, values: [
                "status": task.1, "priority": task.2, "owner": task.3 ?? "",
                "due": RecordProperty.text(Calendar.current.date(byAdding: .day, value: task.4, to: today)!, includesTime: false),
                "labels": index % 2 == 0 ? ["la_1"] : ["la_1", "la_2"], "parent": index == 2 ? ["task_2"] : [String](),
                "content": "## やること\n\n- [ ] 下書き\n- [ ] 確認\n\n[手引き 1](/sample/docs/data/doc_1) を参照。[外部サイト](https://example.com)も見る。\n",
                "related": ["doc_\(index + 1)"], "done": false,
            ])
        }
    }

    /// A page with styles and scripts, which also tries what it must not reach.
    private static let artifact = """
        <!doctype html><html><head><title>売上</title><style>
        body{margin:0;padding:24px;font-family:system-ui;background:linear-gradient(135deg,#4338ca,#db2777);color:#fff;min-height:100vh;box-sizing:border-box}
        .bars{display:flex;gap:12px;align-items:end;height:160px}.bars div{flex:1;background:#fff8;border-radius:8px 8px 0 0}
        button{font-size:18px;padding:12px 20px;border:0;border-radius:12px}a{color:#fff}
        </style></head><body><h1>売上ダッシュボード</h1><div class="bars" id="bars"></div>
        <p>押した回数: <b id="n">0</b></p><button onclick="n.textContent=+n.textContent+1">押す</button>
        <p id="reach"></p><p><a href="/sample/docs/data/doc_1">手引き</a> <a href="#end">下へ</a> <a href="https://example.com" target="_blank">外部サイト</a></p>
        <div style="height:900px"></div><p id="end">終わり</p>
        <script>[40,70,55,90].forEach(h=>{const d=document.createElement('div');d.style.height=h+'%';bars.append(d)});
        const h=window.webkit?.messageHandlers;let store='不可';try{localStorage.x=1;store='可'}catch{}
        try{h?.library?.postMessage({type:'change',title:'乗っ取り',body:'乗っ取り'})}catch{}
        reach.textContent='保存領域: '+store+' / 橋: '+(h?.library?'あり':'なし');
        h?.libraryAsk?.postMessage({type:'session'}).then(v=>reach.append(' / 応答あり '+v),e=>reach.append(' / 拒否'));</script></body></html>
        """

    private func repo(_ username: String, _ name: String, _ description: String, isPublic: Bool) -> [String: Any] {
        ["id": username, "org": "sample", "username": username, "name": name, "description": description,
         "is_public": isPublic, "tags": [String](), "databases": ["db_\(username)"]]
    }

    private func properties(_ repo: String) -> [[String: Any]] {
        let body: [[String: Any]] = [["id": "content", "name": "content", "display_name": "本文", "property_type": "MARKDOWN"]]
        if repo == "pages" { return [["id": "content", "name": "content", "display_name": "本文", "property_type": "RICH_TEXT"]] }
        if repo == "artifacts" {
            return [
                ["id": "content", "name": "content", "display_name": "本文", "property_type": "HTML"],
                ["id": "state", "name": "state", "display_name": "状態", "property_type": "SELECT", "meta": ["items": [
                    ["id": "op_1", "name": "下書き"], ["id": "op_2", "name": "公開"]]]],
                ["id": "extra", "name": "extra", "display_name": "別の図", "property_type": "HTML"],
            ]
        }
        guard ["tasks", "issues"].contains(repo) else { return body }
        return body + [
            ["id": "status", "name": "status", "display_name": "状態", "property_type": "SELECT", "meta": ["items": [
                ["id": "op_1", "key": "todo", "name": "未着手"], ["id": "op_2", "key": "in_progress", "name": "進行中"],
                ["id": "op_3", "key": "in_review", "name": "確認中"], ["id": "op_4", "key": "done", "name": "完了"]]]],
            ["id": "priority", "name": "priority", "display_name": "優先度", "property_type": "SELECT", "meta": ["items": [
                ["id": "pr_1", "key": "high", "name": "高"], ["id": "pr_2", "key": "medium", "name": "中"], ["id": "pr_3", "key": "low", "name": "低"]]]],
            ["id": "owner", "name": "owner", "display_name": "担当", "property_type": "MEMBER"],
            ["id": "labels", "name": "labels", "display_name": "ラベル", "property_type": "MULTI_SELECT", "meta": ["items": [
                ["id": "la_1", "name": "アプリ"], ["id": "la_2", "name": "デザイン"]]]],
            ["id": "parent", "name": "parent", "display_name": "親タスク", "property_type": "PARENT", "meta": ["database_id": "db_tasks"]],
            ["id": "due", "name": "due", "display_name": "期限", "property_type": "DATE"],
            ["id": "done", "name": "done", "display_name": "確認済み", "property_type": "BOOLEAN"],
            ["id": "related", "name": "related", "display_name": "関連する手引き", "property_type": "RELATION",
             "meta": ["database_id": "db_docs"]],
            ["id": "cover", "name": "cover", "display_name": "画像", "property_type": "IMAGE"],
        ]
    }

    nonisolated var transport: LibraryClient.Transport {
        { [self] tool, arguments in
            try await Task.sleep(for: .milliseconds(250))
            return try await answer(tool, arguments)
        }
    }

    /// The REST side: record values, properties, shared views and members.
    nonisolated var fetch: RecordReader.Fetch {
        { [self] _, path, query, etag, body in
            try await Task.sleep(for: .milliseconds(200))
            return try await rest(path, query, etag, body)
        }
    }

    private func rest(_ path: String, _ query: [URLQueryItem], _ etag: String?, _ body: Data?) throws -> RESTAnswer {
        if offline { throw LibraryError("通信できませんでした: オフラインです", kind: .offline) }
        func answer(_ value: Any, etag: String? = nil) throws -> RESTAnswer {
            RESTAnswer(status: 200, data: try JSONSerialization.data(withJSONObject: value), etag: etag)
        }
        if path == "v1/graphql" {
            let asked = try body.map { try JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            if let variables = asked?["variables"] as? [String: Any], variables["repo"] != nil {
                return try answer(["data": ["repo": cards(variables)]])
            }
            return try answer(["data": ["organization": ["users": Self.people.map { ["id": $0.0, "name": $0.1] }]]])
        }
        let parts = path.split(separator: "/").map(String.init)
        guard parts.count == 5 else { return RESTAnswer(status: 404, data: Data()) }
        let (repo, query) = (parts[3], Dictionary(query.map { ($0.name, $0.value ?? "") }) { $1 })
        switch parts[4] {
        case "properties":
            return try answer(properties(repo).map { property -> [String: Any] in
                let meta = property["meta"] as? [String: Any]
                return property.merging([
                    "options": meta?["items"] ?? NSNull(), "database_id": meta?["database_id"] ?? NSNull(),
                ]) { $1 }
            })
        case "views":
            guard repo == "tasks" else { return try answer(["canEdit": true, "items": [Any]()]) }
            let table: [String: Any] = [
                "name": "アプリの仕事", "type": "table", "visibleProperties": [String](),
                "filters": ["options": [String: String](), "labels": [String](), "conditions": [
                    ["propertyId": "labels", "op": "is", "values": ["la_1"]]]] as [String: Any],
            ]
            let timeline: [String: Any] = [
                "name": "予定", "type": "timeline", "visibleProperties": [String](),
                "filters": ["options": [String: String](), "labels": [String]()] as [String: Any],
            ]
            return try answer(["canEdit": true, "items": [
                ["id": "view_2", "revision": 1, "definition": table], ["id": "view_3", "revision": 1, "definition": timeline],
                ["id": "view_1", "revision": 1, "definition": [
                "name": "残っている仕事", "type": "board", "visibleProperties": [String](),
                "filters": ["options": [String: String](), "labels": [String](), "conditions": [
                    ["propertyId": "status", "op": "isNot", "values": ["op_4"]]]] as [String: Any],
                "layout": ["order": [String](), "sort": ["id": "property:due", "desc": false]] as [String: Any],
            ] as [String: Any]]]])
        case "data-search", "data-list":
            let all = records[repo] ?? []
            let tag = "\"\(repo) \(all.count) \(all.reduce(0) { $0 + $1.version }) \(count) \(query.sorted { $0.key < $1.key })\""
            if tag == etag { return RESTAnswer(status: 304, data: Data(), etag: tag) }
            let (number, size) = (Int(query["page"] ?? "") ?? 1, Int(query["page_size"] ?? "") ?? 20)
            var found = all.sorted { $0.updated > $1.updated }
            if let ids = query["ids"]?.split(separator: ",").map(String.init) { found.removeAll { !ids.contains($0.id) } }
            let types = Dictionary(properties(repo).map { ($0["id"] as! String, $0["property_type"] as! String) }) { $1 }
            return try answer([
                "data": found.dropFirst((number - 1) * size).prefix(size).map { record -> [String: Any] in
                    ["id": record.id, "name": record.title, "recordVersion": "\(record.version)",
                     "url": "https://\(PageAddress.webHost)/sample/\(repo)/data/\(record.id)",
                     "items": record.values.map { id, value -> [String: Any] in
                         let wrapped: Any = switch types[id] {
                         case "MARKDOWN": ["markdown": value]
                         case "RELATION", "PARENT": ["relation": ["database_id": "", "data_id": value]]
                         case "MULTI_SELECT": ["multiSelect": value]
                         case let type: [(type ?? "string").lowercased(): value]
                         }
                         return ["property_id": id, "key": id, "value": wrapped]
                     }]
                },
                "paginator": ["total_items": found.count],
            ], etag: tag)
        default: return RESTAnswer(status: 404, data: Data())
        }
    }

    /// The listings a board asks for, matched the way the server does.
    private func cards(_ asked: [String: Any]) -> [String: Any] {
        let repo = asked["repo"] as? String ?? ""
        let properties = properties(repo).map { property in
            let options = (property["meta"] as? [String: Any])?["items"] as? [[String: Any]] ?? []
            let type = (property["property_type"] as! String).lowercased().replacingOccurrences(of: "_", with: "")
            return RecordProperty(
                id: property["id"] as! String, name: property["display_name"] as! String, kind: .init(rawValue: type) ?? .unknown,
                options: options.map { .init(id: $0["id"] as! String, name: $0["name"] as! String) })
        }
        let (schema, context) = (BoardSchema(properties), BoardContext(me: Self.me))
        let all = (records[repo] ?? []).map { record in
            (record, RecordRow(id: record.id, title: record.title, version: "\(record.version)", values: record.values.mapValues { value in
                switch value {
                case let text as String: text.isEmpty ? .empty : .text(text)
                case let ids as [String]: ids.isEmpty ? .empty : .list(ids)
                case let on as Bool: .flag(on)
                default: .empty
                }
            }))
        }
        let known = Dictionary(all.map { ($0.1.id, $0.0) }) { $1 }
        var found: [String: Any] = [:]
        for index in 0... {
            guard let view = asked["v\(index)"] as? [String: Any], let filters = asked["f\(index)"] as? [[String: String]],
                  let size = asked["n\(index)"] as? Int, let page = asked["p\(index)"] as? Int else { break }
            let rules = (view["conditions"] as? [[String: Any]] ?? []).map {
                SharedView.Rule(propertyId: $0["propertyId"] as! String, op: $0["op"] as! String, values: $0["values"] as? [String])
            }
            let conditions = SharedView.Filters(conditions: rules, matchAny: view["matchAny"] as? Bool)
            let words = (view["search"] as? String ?? "").split(separator: " ")
            let members = Set(view["memberMatches"] as? [String] ?? [])
            let rows = all.sorted { $0.0.updated > $1.0.updated }.map(\.1).filter { row in
                conditions.matches(row, schema, context)
                    && filters.allSatisfy { SharedView.Filters(options: [$0["propertyId"]!: $0["value"]!]).matches(row, schema, context) }
                    && (words.allSatisfy { word in
                        row.title.localizedStandardContains(word) || properties.contains { property in
                            guard case .text(let id) = row.values[property.id] else { return false }
                            return property.options.contains { $0.id == id && property.kind != .member && $0.name.localizedStandardContains(word) }
                        }
                    } || row.values.values.contains { if case .text(let id) = $0 { members.contains(id) } else { false } })
            }
            let (order, descending) = (view["orderBy"] as? String ?? "", view["descending"] as? Bool ?? false)
            let sort: BoardSort = switch order {
            case "updatedAt": .updated(descending: descending)
            case "name": .title(descending: descending)
            case "createdAt": .created(descending: descending)
            default: .property(String(order.dropFirst("property:".count)), descending: descending)
            }
            found["l\(index)"] = [
                "paginator": ["totalItems": rows.count],
                "items": sort.sorted(rows, schema).dropFirst((page - 1) * size).prefix(size).map { row -> [String: Any] in
                    ["id": row.id, "name": row.title, "recordVersion": row.version,
                     "updatedAt": known[row.id]!.updated.formatted(.iso8601),
                     "propertyData": known[row.id]!.values.map { ["propertyId": $0.key, "value": ["value": $0.value]] }]
                },
            ] as [String: Any]
        }
        return found
    }

    /// Moves a card and adds another, as someone else would.
    func workElsewhere() {
        guard let index = records["tasks"]?.firstIndex(where: { $0.values["status"] as? String == "op_1" }) else { return }
        change("tasks", index, title: nil, values: ["status": "op_3"])
        count += 1
        records["tasks"]?.append(Record(id: "zz_\(count)", title: "ほかの人が追加したタスク \(count)", values: ["status": "op_1"]))
    }

    /// Changes every task as another device would.
    func editElsewhere() {
        for index in records["tasks", default: []].indices {
            change("tasks", index, title: nil, values: ["content": "ほかの端末で書き換えた本文です。"])
        }
    }

    private func change(_ repo: String, _ index: Int, title: String?, values: [String: Any]) {
        guard var record = records[repo]?[index] else { return }
        record.past.insert((record.version, record.title, record.values, record.updated), at: 0)
        record.version += 1
        record.updated = Date()
        record.title = title ?? record.title
        record.values.merge(values) { $1 }
        records[repo]?[index] = record
    }

    private func answer(_ tool: String, _ arguments: [String: Any]) throws -> Any {
        if offline { throw LibraryError("通信できませんでした: オフラインです", kind: .offline) }
        let repo = arguments["repo"] as? String ?? ""
        let id = arguments["data_id"] as? String ?? ""
        func found() throws -> Int {
            guard let index = records[repo]?.firstIndex(where: { $0.id == id }) else { throw LibraryError("見つかりませんでした。") }
            return index
        }
        func page(_ items: [[String: Any]], _ name: String) -> [String: Any] {
            let (number, size) = (arguments["page"] as? Int ?? 1, arguments["page_size"] as? Int ?? 20)
            return [name: Array(items.dropFirst((number - 1) * size).prefix(size)), "paginator": ["total_items": items.count]]
        }
        switch tool {
        case "get_me": return ["id": Self.me, "type": "user", "name": "サンプル利用者", "username": "sample"]
        case "list_orgs": return page([["username": "sample", "name": "サンプル組織"], ["username": "sample2", "name": "別の組織"]], "organizations")
        case "list_repos": return page(repos.filter { $0["org"] as? String == arguments["org"] as? String }, "repos")
        case "list_properties": return ["properties": properties(repo)]
        case "list_data": return page((records[repo] ?? []).map(summary(repo)), "data")
        case "create_repo":
            let made = self.repo(
                arguments["username"] as? String ?? "", arguments["name"] as? String ?? "",
                arguments["description"] as? String ?? "", isPublic: arguments["is_public"] as? Bool ?? false)
            repos.append(made)
            return ["repo": made]
        case "create_data":
            count += 1
            var record = Record(id: "zz_\(count)", title: arguments["name"] as? String ?? "", values: [:])
            for entry in arguments["property_data"] as? [[String: Any]] ?? [] {
                if let property = entry["property_id"] as? String { record.values[property] = entry["value"] }
            }
            records[repo, default: []].insert(record, at: 0)
            return ["data": full(repo, record)]
        case "update_data":
            let index = try found()
            let record = records[repo]![index]
            if let expected = arguments["expected_record_version"] as? String, expected != "\(record.version)" {
                throw LibraryError("Conflict: data was modified concurrently", kind: .conflict)
            }
            if let version = arguments["restore_version"] as? String, let past = record.past.first(where: { "\($0.version)" == version }) {
                change(repo, index, title: past.title, values: past.values)
            } else {
                var values: [String: Any] = [:]
                for entry in arguments["property_data"] as? [[String: Any]] ?? [] {
                    if let property = entry["property_id"] as? String { values[property] = entry["value"] }
                }
                change(repo, index, title: arguments["name"] as? String, values: values)
            }
            return ["data": full(repo, records[repo]![index])]
        case "delete_data":
            let index = try found()
            records[repo]?.remove(at: index)
            return ["deleted": true]
        case "get_data": return try read(repo, records[repo]![try found()], arguments)
        case "upload_image": return ["id": "image", "url": "data:image/jpeg;base64,\(arguments["data"] as? String ?? "")"]
        case "list_share_links": return ["share_links": links.filter { $0["data_id"] as? String == id }]
        case "create_share_link":
            count += 1
            links.append([
                "id": "link_\(count)", "name": arguments["name"] ?? "", "data_id": id,
                "created_at": Date().formatted(.iso8601), "active": true])
            return ["url": "https://\(PageAddress.webHost)/s/shr_sample\(count)", "token": "shr_sample\(count)"]
        case "revoke_share_link":
            links.removeAll { $0["id"] as? String == arguments["share_link_id"] as? String }
            return [String: Any]()
        default: throw LibraryError("サンプルにない操作です: \(tool)")
        }
    }

    private func summary(_ repo: String) -> (Record) -> [String: Any] {
        { ["id": $0.id, "title": $0.title, "url": "https://\(PageAddress.webHost)/sample/\(repo)/data/\($0.id)"] }
    }

    private func full(_ repo: String, _ record: Record) -> [String: Any] {
        summary(repo)(record).merging([
            "record_version": "\(record.version)", "markdown": record.values["content"] ?? "",
            "property_data": record.values.map { ["property_id": $0.key, "value": $0.value] },
        ]) { $1 }
    }

    private func read(_ repo: String, _ record: Record, _ arguments: [String: Any]) throws -> Any {
        var answer: [String: Any] = ["data": full(repo, record)]
        func header(_ version: Int, _ name: String, _ date: Date) -> [String: Any] {
            ["recordVersion": "\(version)", "name": name, "updatedAt": date.formatted(.iso8601)]
        }
        let current = header(record.version, record.title, record.updated)
        if arguments["include_relations"] as? Bool == true {
            func link(_ incoming: Bool, _ repo: String, _ name: String, _ other: Record) -> [String: Any] {
                ["incoming": incoming, "propertyId": "related", "propertyLabel": "関連する手引き",
                 "repo": repo, "repoName": name, "dataId": other.id, "name": other.title]
            }
            let targets = record.values["related"] as? [String] ?? []
            let outgoing = records["docs"]!.filter { targets.contains($0.id) }.map { link(false, "docs", "ドキュメント", $0) }
            let incoming = repo != "docs" ? [] : records["tasks"]!
                .filter { ($0.values["related"] as? [String])?.contains(record.id) == true }
                .map { link(true, "tasks", "タスク", $0) }
            answer["relations"] = ["recordVersion": "\(record.version)", "items": outgoing + incoming]
        }
        if arguments["include_versions"] as? Bool == true {
            answer["versions"] = ["current": current, "items": record.past.map { header($0.version, $0.title, $0.updated) }]
        }
        if let version = arguments["compare_version"] as? String,
           let past = record.past.first(where: { "\($0.version)" == version }) {
            answer["comparison"] = [
                "current": current, "version": header(past.version, past.title, past.updated),
                "compatible": true, "relationNames": [String: Any](),
                "properties": properties(repo).map { property -> [String: Any] in
                    let id = property["id"] as! String
                    let (before, after) = (past.values[id] ?? NSNull(), record.values[id] ?? NSNull())
                    return ["propertyId": id, "typeKey": (property["property_type"] as! String).lowercased(),
                            "label": property["display_name"]!, "changed": !(before as AnyObject).isEqual(after),
                            "value": before, "currentValue": after]
                },
            ]
        }
        return answer
    }
}
#endif
