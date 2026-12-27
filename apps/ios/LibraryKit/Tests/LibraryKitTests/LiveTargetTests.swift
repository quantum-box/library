import Foundation
import Testing
@testable import LibraryKit

@Suite struct LiveTargetTests {
    static let base = Document(
        title: "題", body: "a", format: .markdown, property: BodyProperty(id: "b", valueType: "markdown"),
        properties: [
            RecordProperty(id: "memo", name: "メモ", kind: .string, value: .text("x")),
            RecordProperty(id: "note", name: "注", kind: .string, value: .text("y")),
        ],
        version: "3")

    static func draft(title: String? = nil, body: String? = nil, memo: String? = nil) -> Draft {
        var property = base.properties[0]
        property.value = .text(memo ?? "x")
        return Draft(
            org: "o", repo: "r", record: "d", title: title ?? "題", renamed: title != nil, body: body,
            bodyProperty: base.property, properties: memo == nil ? [] : [property], version: "3")
    }

    @Test func onlyMarkdownAndRichTextAreShared() {
        func target(_ format: Document.Format, _ type: String?) -> LiveTarget? {
            LiveTarget(org: "o", repo: "r", id: "d", document: Document(
                title: "", body: "", format: format, property: type.map { BodyProperty(id: "b", valueType: $0) }, version: "1"))
        }
        #expect(target(.markdown, "markdown") != nil)
        #expect(target(.richText, "rich_text") != nil)
        #expect(target(.markdown, "html") == nil)
        #expect(target(.markdown, "string") == nil)
        #expect(target(.html, nil) == nil)
    }

    @Test func aWorkerThatDoesNotKnowTheAppCountsAsTurnedOff() {
        let refused = LiveTarget.answer(status: 403, body: #"{"error":"Live origin is not allowed"}"#)
        #expect(refused.status == 404)
        #expect(refused.body.contains("LIVE_DISABLED"))
        #expect(LiveTarget.answer(status: 403, body: "{}").status == 403)
        #expect(LiveTarget.answer(status: 200, body: "Live origin is not allowed").status == 200)
    }

    @Test func versionsAreComparedAsNumbers() {
        #expect(LiveTarget.newer("9", "10") == "10")
        #expect(LiveTarget.newer("10", "9") == "10")
        #expect(LiveTarget.newer("", "2") == "2")
        #expect(LiveTarget.newer("2", "") == "2")
    }

    @Test func anEditFitsUnlessTheSameFieldChanged() {
        var latest = Self.base
        latest.version = "5"
        latest.body = "a room's body"
        latest.properties[1].value = .text("changed elsewhere")
        #expect(Self.draft(title: "新", memo: "z").fits(on: latest, startedFrom: Self.base))
        #expect(!Self.draft(body: "mine").fits(on: latest, startedFrom: Self.base))
        latest.properties[0].value = .text("theirs")
        #expect(!Self.draft(memo: "z").fits(on: latest, startedFrom: Self.base))
        #expect(Self.draft(memo: "theirs").fits(on: latest, startedFrom: Self.base))
        latest.title = "別の題"
        #expect(!Self.draft(title: "新").fits(on: latest, startedFrom: Self.base))
    }

    /// A server whose record moves on once between the read and the write.
    private actor Server {
        var title = "別の題", version = 4, refusals = 1
        private(set) var sent: [[String: String]] = []

        func answer(_ tool: String, _ arguments: [String: String]) throws -> String {
            switch tool {
            case "list_properties":
                return #"{"properties":[{"id":"b","name":"content","property_type":"MARKDOWN"},{"id":"memo","name":"memo","property_type":"STRING"}]}"#
            case "get_data": break
            default:
                sent.append(arguments)
                if refusals > 0 {
                    refusals -= 1
                    version += 1
                    throw LibraryError("conflict", kind: .conflict)
                }
                version += 1
            }
            return #"{"data":{"title":"\#(title)","record_version":"\#(version)","property_data":[{"property_id":"b","value":"room"},{"property_id":"memo","value":"x"}]}}"#
        }
    }

    @Test func aSaveBesideARoomFollowsTheVersionAndKeepsATitleChangedElsewhere() async throws {
        let server = Server()
        let client = LibraryClient { tool, arguments in
            let text = try await server.answer(tool, arguments.compactMapValues { $0 as? String })
            return try JSONSerialization.jsonObject(with: Data(text.utf8))
        }
        let version = try await client.save(Self.draft(memo: "z"), startedFrom: Self.base)
        #expect(version == "6")
        let sent = await server.sent
        #expect(sent.map { $0["expected_record_version"] } == ["4", "5"])
        #expect(sent.allSatisfy { $0["name"] == "別の題" })
    }
}
