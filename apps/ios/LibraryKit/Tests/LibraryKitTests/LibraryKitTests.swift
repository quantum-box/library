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

    @Test func theBodyPropertyMatchesTheServerOrder() {
        let all = [property("m", "notes", "MARKDOWN"), property("r", "doc", "RICH_TEXT")]
        #expect(LibraryClient.bodyProperty(all)?.id == "r")
        #expect(LibraryClient.bodyProperty(all + [property("c", "Content", "STRING")])?.id == "c")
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
