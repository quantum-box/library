import Foundation
import Testing
@testable import LibraryKit

@Suite struct MarkdownTests {
    @Test func frontMatterIsSeparatedFromTheBody() {
        let (fm, body) = Markdown.splitFrontmatter("---\nid: d1\n---\n# Body\n")
        #expect(fm == "id: d1")
        #expect(body == "# Body\n")
        let (none, same) = Markdown.splitFrontmatter("no front matter")
        #expect(none == nil)
        #expect(same == "no front matter")
    }
}

@Suite struct ClientTests {
    func envelope(_ text: String, isError: Bool = false) -> Data {
        let object: [String: Any] = ["jsonrpc": "2.0", "id": 1, "result": [
            "content": [["type": "text", "text": text]], "isError": isError,
        ]]
        return try! JSONSerialization.data(withJSONObject: object)
    }

    @Test func toolTextIsParsed() throws {
        let value = try LibraryClient.toolResult(envelope(#"{"organizations":[{"username":"o","name":"Org"}]}"#))
        let orgs: [Org] = try LibraryClient.field(value, "organizations")
        #expect(orgs.map(\.displayName) == ["Org"])
    }

    @Test func errorsAreSurfaced() {
        #expect(throws: LibraryError("boom")) { try LibraryClient.toolResult(envelope("boom", isError: true)) }
        let rpc = try! JSONSerialization.data(withJSONObject: ["error": ["message": "nope"]])
        #expect(throws: LibraryError("nope")) { try LibraryClient.toolResult(rpc) }
    }

    @Test func dataPageReadsTheTotal() throws {
        let value: [String: Any] = [
            "data": [["id": "d1", "title": "A", "url": "u"]],
            "paginator": ["total_items": 42],
        ]
        let page = try LibraryClient.dataPage(value)
        #expect(page.items.map(\.id) == ["d1"])
        #expect(page.total == 42)
    }

    func property(_ id: String, _ name: String, _ type: String) -> PropertyDefinition {
        PropertyDefinition(id: id, name: name, propertyType: type)
    }

    @Test func theBodyPropertyIsPickedByType() {
        let all = [property("m", "notes", "MARKDOWN"), property("r", "doc", "RICH_TEXT")]
        #expect(LibraryClient.bodyProperty(all)?.id == "r")
        #expect(LibraryClient.bodyProperty(all + [property("c", "Content", "STRING")])?.id == "r")
        #expect(LibraryClient.bodyProperty([property("c", "content", "HTML"), property("m", "memo", "RICH_TEXT")])?.id == "m")
        #expect(LibraryClient.bodyProperty([property("c", "Content", "STRING")])?.id == "c")
        #expect(LibraryClient.bodyProperty([property("s", "name", "STRING")]) == nil)
    }

    @Test func richTextBodyStaysJSON() throws {
        let value: [String: Any] = ["data": [
            "title": "T", "record_version": "7",
            "property_data": [["property_id": "r", "value_type": "rich_text", "value": [["type": "paragraph"]]]],
        ]]
        let doc = try LibraryClient.document(value, properties: [property("r", "content", "RICH_TEXT")])
        #expect(doc.format == .richText)
        #expect(doc.body == #"[{"type":"paragraph"}]"#)
        #expect(doc.property == BodyProperty(id: "r", valueType: "rich_text"))
        #expect(doc.version == "7")
    }

    @Test func realHTMLAndRecordsWithoutABodyAreReadOnly() throws {
        let html: [String: Any] = ["data": ["title": "T", "property_data": [["property_id": "h", "value": " <div/>"]]]]
        #expect(try LibraryClient.document(html, properties: [property("h", "content", "HTML")]).property == nil)
        let none = try LibraryClient.document(["data": ["title": "T", "markdown": "text"]], properties: [])
        #expect(none.property == nil)
        #expect(none.body == "text")
    }

    @Test func otherPropertiesAreReadWithTheirSettings() throws {
        let schema = """
            {"properties": [
              {"id": "c", "name": "content", "property_type": "MARKDOWN"},
              {"id": "s", "name": "status", "display_name": "状態", "property_type": "SELECT",
               "meta": {"items": [{"id": "op_1", "key": "todo", "name": "未着手"}]}},
              {"id": "m", "name": "tags", "property_type": "MULTI_SELECT", "meta": {"items": []}},
              {"id": "b", "name": "done", "property_type": "BOOLEAN", "meta": "odd"},
              {"id": "q", "name": "size", "property_type": "QUANTITY",
               "meta": {"allowed_units": ["g", "kg"], "default_unit": "kg"}},
              {"id": "f", "name": "sum", "property_type": "FORMULA"}
            ]}
            """
        let definitions: [PropertyDefinition] = try LibraryClient.field(
            try JSONSerialization.jsonObject(with: Data(schema.utf8)), "properties")
        let value: [String: Any] = ["data": ["title": "T", "property_data": [
            ["property_id": "c", "value": "body"],
            ["property_id": "s", "value": "op_1"],
            ["property_id": "b", "value": true],
            ["property_id": "q", "value": ["value": "1.5", "unit": "kg"]],
            ["property_id": "f", "value": ["status": "ready", "value": "3"]],
        ]]]
        let fields = try LibraryClient.document(value, properties: definitions).properties
        #expect(fields.map(\.name) == ["状態", "tags", "done", "size", "sum"])
        #expect(fields.map(\.summary) == ["未着手", "", "オン", "1.5 kg", "3"])
        #expect(fields[3].units == ["kg", "g"])
        #expect(!fields[4].editable)
    }

    @Test func propertyValuesAreSentInTheShapeTheServerTakes() throws {
        func json(_ kind: RecordProperty.Kind, _ value: RecordProperty.Value) throws -> String {
            let wire = RecordProperty(id: "p", name: "", kind: kind, value: value).wire
            return String(decoding: try JSONSerialization.data(withJSONObject: wire, options: .sortedKeys), as: UTF8.self)
        }
        #expect(try json(.select, .empty) == #"{"property_id":"p","value":"","value_type":"select"}"#)
        #expect(try json(.multiselect, .list(["op_1"])) == #"{"property_id":"p","value":["op_1"],"value_type":"multi_select"}"#)
        #expect(try json(.quantity, .empty) == #"{"property_id":"p","value":null,"value_type":"quantity"}"#)
        #expect(try json(.boolean, .flag(false)) == #"{"property_id":"p","value":false,"value_type":"boolean"}"#)
    }

    @Test func datesKeepTheirDayAndReadNanoseconds() throws {
        let day = try #require(RecordProperty.date("2026-12-25"))
        #expect(RecordProperty.text(day, includesTime: false) == "2026-12-25")
        let instant = try #require(RecordProperty.date("2026-12-25T01:02:03.000000000Z"))
        #expect(RecordProperty.text(instant, includesTime: true) == "2026-12-25T01:02:03Z")
    }
}

@Suite struct ServerRuleTests {
    @Test func anAccountWithoutANameIsRead() async throws {
        let server = FakeServer { _, _, _ in ["id": "us_1", "name": NSNull(), "username": "us_1"] }
        #expect(try await server.client.me().displayName == "名前未設定")
    }

    @Test func numbersFollowTheServersLimits() {
        var decimal = RecordProperty(id: "p", name: "", kind: .decimal)
        decimal.precision = 5
        decimal.scale = 2
        #expect(decimal.number("１２.５") == "12.5")
        #expect(decimal.number("999.990") == "999.990")
        for refused in ["1.234", "1234", "٣", "1e3", ".5", ""] { #expect(decimal.number(refused) == nil, "\(refused)") }
        let integer = RecordProperty(id: "p", name: "", kind: .integer)
        #expect(integer.number("-12") == "-12")
        #expect(integer.number("3000000000") == nil)
    }

    @Test func valuesAreComparedHoweverTheyAreSpelled() {
        func same(_ kind: RecordProperty.Kind, _ a: RecordProperty.Value, _ b: RecordProperty.Value) -> Bool {
            RecordProperty(id: "p", name: "", kind: kind, value: a).holdsSame(as: .init(id: "p", name: "", kind: kind, value: b))
        }
        #expect(same(.date, .text("2026-12-25T01:02:03Z"), .text("2026-12-25T01:02:03.000000000Z")))
        #expect(!same(.date, .text("2026-12-25"), .text("2026-12-26")))
        #expect(same(.quantity, .quantity("1.50", unit: "kg"), .quantity("1.5", unit: "kg")))
        #expect(!same(.string, .text("1.50"), .text("1.5")))
    }

    @Test func repositoryAddressesFollowTheServersRules() {
        for good in ["abc", "a-_b", "Hello_1"] { #expect(LibraryClient.addressProblem(good) == nil) }
        for bad in ["", "ai", "-abc", "abc_", "a--b", "a b c", "日本語", String(repeating: "a", count: 41)] {
            #expect(LibraryClient.addressProblem(bad) != nil, "\(bad)")
        }
        let long = LibraryClient.address(from: String(repeating: "abc ", count: 15))
        #expect(LibraryClient.addressProblem(long) == nil)
        #expect(LibraryClient.address(from: "Team Wiki!") == "team-wiki")
    }
}

@Suite struct OAuthTests {
    @Test func challengeMatchesRFC7636Example() {
        #expect(OAuth.codeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
            == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test func metadataURLPutsTheIssuerPathLast() throws {
        #expect(try OAuth.metadataURL(issuer: "https://api.n1.tachy.one").absoluteString
            == "https://api.n1.tachy.one/.well-known/oauth-authorization-server")
        #expect(try OAuth.metadataURL(issuer: "https://a.example/tenant").absoluteString
            == "https://a.example/.well-known/oauth-authorization-server/tenant")
        #expect(throws: LibraryError.self) { try OAuth.metadataURL(issuer: "http://a.example") }
    }

    @Test func refreshStartsAMinuteBeforeExpiry() {
        let session = Session(
            tokenEndpoint: URL(string: "https://a.example/token")!, revocationEndpoint: nil,
            clientID: "", resource: "", accessToken: "", refreshToken: nil,
            expiresAt: Date(timeIntervalSince1970: 1_000))
        #expect(!session.needsRefresh(now: Date(timeIntervalSince1970: 900)))
        #expect(session.needsRefresh(now: Date(timeIntervalSince1970: 940)))
    }

    @Test func formEncodingEscapesReservedCharacters() {
        #expect(HTTP.formEncode(["a": "x y+z", "b": "/"]) == "a=x%20y%2Bz&b=%2F")
    }
}

/// Calls recorded and answered in memory.
actor FakeServer {
    private(set) var calls: [(tool: String, arguments: [String: Any])] = []
    private let answer: @Sendable (String, [String: Any], Int) throws -> Any

    init(_ answer: @escaping @Sendable (String, [String: Any], Int) throws -> Any) { self.answer = answer }

    func call(_ tool: String, _ arguments: [String: Any]) throws -> Any {
        calls.append((tool, arguments))
        return try answer(tool, arguments, calls.count)
    }

    nonisolated var client: LibraryClient {
        LibraryClient { tool, arguments in try await self.call(tool, arguments) }
    }
}

@Suite struct ToolTests {
    @Test func everyPageOfRepositoriesIsRead() async throws {
        let server = FakeServer { _, arguments, _ in
            let page = arguments["page"] as! Int
            let names = page == 1 ? (1...100).map { "r\($0)" } : ["last"]
            return ["repos": names.map { ["username": $0, "name": $0, "is_public": true] }, "paginator": ["total_items": 101]]
        }
        #expect(try await server.client.repos(org: "o").count == 101)
        #expect(await server.calls.count == 2)
    }

    @Test func blankTitlesAreNamedAndLongOnesRefused() async throws {
        #expect(try LibraryClient.recordName("  ") == "無題")
        #expect(try LibraryClient.recordName(String(repeating: "あ", count: 191)).count == 191)
        #expect(throws: LibraryError.self) { try LibraryClient.recordName(String(repeating: "あ", count: 192)) }
    }

    @Test func linksContinueFromTheCursor() async throws {
        let server = FakeServer { _, arguments, _ in
            let next = arguments["relations_cursor"] == nil
            let link: [String: Any] = [
                "incoming": next, "propertyId": "p", "propertyLabel": "L", "databaseId": "db", "repo": "r",
                "repoName": "R", "dataId": next ? "a" : "b", "name": NSNull(), "recordVersion": NSNull()]
            return ["relations": ["recordVersion": "1", "items": [link], "nextCursor": next ? "c" : NSNull()] as [String: Any]]
        }
        let links = try await server.client.links(org: "o", repo: "r", id: "x")
        #expect(links.map(\.dataId) == ["a", "b"])
        #expect(links[0].name == nil)
    }

    @Test func comparisonShowsOnlyChangesAsText() throws {
        let definitions: [PropertyDefinition] = try LibraryClient.field(["properties": [
            ["id": "s", "name": "status", "property_type": "SELECT", "meta": ["items": [["id": "op_1", "name": "未着手"]]]],
        ]], "properties")
        let header = { (version: String, name: String) in
            ["recordVersion": version, "name": name, "updatedAt": "2026-12-25T01:02:03.123456789+00:00"]
        }
        let body: [[String: Any]] = [
            ["type": "paragraph", "content": [["type": "text", "text": "親"]], "children": [["content": "子"]]],
        ]
        let value: [String: Any] = ["comparison": [
            "version": header("1", "前"), "current": header("2", "後"), "compatible": true,
            "relationNames": ["db": ["d1": "手引き"]],
            "properties": [
                ["propertyId": "s", "typeKey": "select", "label": "状態", "changed": true, "value": "op_1", "currentValue": NSNull()],
                ["propertyId": "b", "typeKey": "rich_text", "label": "本文", "changed": true, "value": body, "currentValue": ""],
                ["propertyId": "r", "typeKey": "relation", "label": "関連", "changed": true,
                 "value": ["database_id": "db", "data_ids": ["d1"]], "currentValue": NSNull()],
                ["propertyId": "x", "typeKey": "string", "label": "同じ", "changed": false, "value": "a", "currentValue": "a"],
            ],
        ] as [String: Any]]
        let comparison = try LibraryClient.comparison(value, properties: definitions)
        #expect(comparison.changes.map(\.label) == ["タイトル", "状態", "本文", "関連"])
        #expect(comparison.changes.map(\.before) == ["前", "未着手", "親\n子", "手引き"])
        #expect(comparison.changes[1].after == "")
        #expect(comparison.version.date != nil)
    }

    @Test func relationsAreEditedByID() throws {
        let definitions: [PropertyDefinition] = try LibraryClient.field(["properties": [
            ["id": "r", "name": "rel", "property_type": "RELATION", "meta": ["database_id": "db"]],
        ]], "properties")
        var property = definitions[0].property(stored: ["d1", "d2"])
        #expect(property.editable)
        #expect(property.summary == "2 件")
        property.linkedTitles["d1"] = "手引き"
        #expect(property.chosen == ["手引き", "開けないページ"])
        #expect(property.wire["value_type"] as? String == "relation")
        property.value = .empty
        #expect(property.wire["value"] as? [String] == [])
    }

    @Test func pageAddressesAreToldFromOtherLinks() throws {
        let page = PageAddress(URL(string: "https://planetlibrary.txcloud.app/o/r/data/d_1")!)
        #expect(page?.id == "d_1")
        #expect(PageAddress(URL(string: "file:///o/r/data/d_1")!)?.org == "o")
        #expect(PageAddress(URL(string: "https://example.com/o/r/data/d_1")!) == nil)
        #expect(PageAddress(URL(string: "https://planetlibrary.txcloud.app/o/r")!) == nil)
    }
}

@Suite struct LocalStoreTests {
    let store = LocalStore(folder: .temporaryDirectory.appending(path: UUID().uuidString))

    func draft(_ body: String?, title: String = "T", version: String = "1") -> Draft {
        Draft(
            org: "o", repo: "r", record: "d", title: title, renamed: true, body: body,
            bodyProperty: BodyProperty(id: "c", valueType: "rich_text"),
            properties: [RecordProperty(id: "s", name: "S", kind: .select, value: .text("op_1"))], version: version)
    }

    @Test func answersAreReadBackOffline() async throws {
        defer { store.removeAll() }
        store.keep(["data": [["id": "d", "title": "A"]]], tool: "list_data", arguments: ["repo": "r", "org": "o", "page": 1, "page_size": 100])
        let offline = LibraryClient(transport: store.transport)
        #expect(try await offline.dataList(org: "o", repo: "r").items.map(\.id) == ["d"])
        await #expect(throws: LibraryError.self) { try await offline.organizations() }
        // The address of a public link must not stay on the device.
        store.keep(["url": "secret"], tool: "create_share_link", arguments: [:])
        await #expect(throws: LibraryError.self) { try await store.transport("create_share_link", [:]) }
    }

    @Test func aDraftEditedWhileSendingIsKept() throws {
        defer { store.removeAll() }
        let sent = draft("[]")
        try store.save(sent)
        #expect(store.drafts() == [sent])
        let newer = draft("[1]")
        try store.save(newer)
        store.remove(sent)
        #expect(store.draft(org: "o", repo: "r", record: "d") == newer)
        store.remove(newer)
        #expect(store.drafts().isEmpty)
    }

    func server(body: Any, status: String = "op_1") -> FakeServer {
        FakeServer { tool, _, _ in
            switch tool {
            case "update_data": throw LibraryError(tool: "Conflict: data was modified concurrently")
            case "list_properties": return ["properties": [
                ["id": "c", "name": "content", "property_type": "RICH_TEXT"], ["id": "s", "name": "S", "property_type": "SELECT"]]]
            default: return ["data": ["title": "T", "record_version": "2", "property_data": [
                ["property_id": "c", "value": body], ["property_id": "s", "value": status]]]]
            }
        }
    }

    @Test func aSaveWhoseAnswerWasLostIsNotAConflict() async throws {
        let edit = draft(#"[ {"b": 1, "a": "x"} ]"#)
        #expect(try await server(body: [["a": "x", "b": 1]]).client.save(edit) == "2")
    }

    @Test func aSavedEditOnAChangedDocumentIsAConflict() async throws {
        await #expect {
            try await server(body: "new").client.save(draft(nil)) { $0.body == "old" }
        } throws: { ($0 as? LibraryError)?.kind == .conflict }
    }

    @Test func aTitleLeftAloneDoesNotCount() async throws {
        var edit = draft(nil, title: "before")
        edit.renamed = false
        #expect(try await server(body: "").client.save(edit) == "2")
    }

    @Test func aDraftIsReadableAsText() {
        #expect(draft(#"[{"type":"paragraph","content":"本文"}]"#).plainText == "T\nS: op_1\n本文")
    }

    @Test func anEditMadeElsewhereIsAConflict() async throws {
        for server in [server(body: [["a": "y"]]), server(body: [["a": "x", "b": 1]], status: "op_2")] {
            await #expect {
                try await server.client.save(draft(#"[{"a": "x", "b": 1}]"#))
            } throws: { ($0 as? LibraryError)?.kind == .conflict }
        }
    }
}
