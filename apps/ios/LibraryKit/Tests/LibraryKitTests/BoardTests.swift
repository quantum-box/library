import Foundation
import Testing
@testable import LibraryKit

/// Answers REST calls from a function and remembers them.
private actor FakeREST {
    private(set) var calls: [(path: String, query: [String: String], etag: String?)] = []
    let answer: @Sendable (Int, [String: String], String?) throws -> RESTAnswer

    init(_ answer: @escaping @Sendable (Int, [String: String], String?) throws -> RESTAnswer) { self.answer = answer }

    private func take(_ path: String, _ query: [URLQueryItem], _ etag: String?) throws -> RESTAnswer {
        let query = Dictionary(query.map { ($0.name, $0.value ?? "") }) { $1 }
        calls.append((path, query, etag))
        return try answer(calls.count, query, etag)
    }

    nonisolated var reader: RecordReader { RecordReader { _, path, query, etag, _ in try await self.take(path, query, etag) } }
}

private func page(_ ids: [String], total: Int, etag: String?) -> RESTAnswer {
    let data = ids.map { ["id": $0, "name": $0, "recordVersion": "1", "url": "u", "items": [Any]()] as [String: Any] }
    return RESTAnswer(
        status: 200, data: try! JSONSerialization.data(withJSONObject: ["data": data, "paginator": ["total_items": total]]), etag: etag)
}

private func option(_ id: String, _ name: String, _ key: String? = nil) -> RecordProperty.Option { .init(id: id, name: name, key: key) }

private let status = RecordProperty(
    id: "s", name: "状態", kind: .select, options: [option("1", "未着手", "todo"), option("2", "進行中", "in_progress"), option("3", "完了", "done")])
private let schema = BoardSchema([
    status, RecordProperty(id: "d", name: "期限", kind: .date), RecordProperty(id: "o", name: "担当", kind: .member),
    RecordProperty(id: "b", name: "確認", kind: .boolean),
    { var sprint = RecordProperty(id: "r", name: "期間", kind: .relation); sprint.databaseID = "db"; return sprint }(),
])

private func row(_ id: String, _ values: [String: RecordProperty.Value] = [:]) -> RecordRow {
    RecordRow(id: id, title: id, version: "1", values: values)
}

@Suite struct RecordReaderTests {
    @Test func everyValueTypeIsRead() throws {
        let json = """
            {"data": [{"id": "d1", "name": "T", "recordVersion": "12", "url": "u", "items": [
              {"property_id": "s", "key": "status", "value": {"select": "op_1"}},
              {"property_id": "m", "key": "tags", "value": {"multiSelect": ["a", "b"]}},
              {"property_id": "r", "key": "rel", "value": {"relation": {"database_id": "db", "data_id": ["x"]}}},
              {"property_id": "n", "key": "n", "value": null},
              {"property_id": "b", "key": "b", "value": {"boolean": true}},
              {"property_id": "i", "key": "i", "value": {"integer": 1}},
              {"property_id": "t", "key": "t", "value": {"richTextPreview": {"text": "hi", "truncated": false}}},
              {"property_id": "f", "key": "f", "value": {"formula": {"status": "ready", "value": "3"}}},
              {"property_id": "q", "key": "q", "value": {"quantity": {"value": "1.2", "unit": "kg"}}}
            ]}], "paginator": {"total_items": 1}}
            """
        let records = try RecordReader.records(RESTAnswer(status: 200, data: Data(json.utf8), etag: "e"))
        let row = try #require(records.rows.first)
        #expect(row.version == "12")
        #expect(row.values == [
            "s": .text("op_1"), "m": .list(["a", "b"]), "r": .list(["x"]), "n": .empty, "b": .flag(true), "i": .text("1"),
            "t": .text("hi"), "f": .text("3"), "q": .quantity("1.2", unit: "kg"),
        ])
    }

    @Test func nothingIsReadAgainWhileTheTagStays() async throws {
        let server = FakeREST { _, _, etag in etag == "a" ? RESTAnswer(status: 304, data: Data(), etag: "a") : page(["1"], total: 1, etag: "a") }
        #expect(try await server.reader.records(org: "o", repo: "r")?.rows.count == 1)
        #expect(try await server.reader.records(org: "o", repo: "r", etag: "a") == nil)
        #expect(await server.calls.count == 2)
    }

    @Test func aChangeBetweenPagesIsReadAgain() async throws {
        let server = FakeREST { call, query, etag in
            // The tag changes after the first two pages were read.
            let now = call <= 2 ? "a" : "b"
            if etag == now { return RESTAnswer(status: 304, data: Data(), etag: now) }
            return query["page"] == "1" ? page([now + "1"], total: 101, etag: now) : page([now + "2"], total: 101, etag: now)
        }
        let records = try #require(try await server.reader.records(org: "o", repo: "r"))
        #expect(records.rows.map(\.id) == ["b1", "b2"])
        #expect(records.etag == "b")
    }

    @Test func aReaderWhoCannotEditSeesWhatIsPublished() async throws {
        let server = FakeREST { _, query, etag in
            if query["include_unpublished"] != nil { return RESTAnswer(status: 403, data: Data()) }
            return etag == "p" ? RESTAnswer(status: 304, data: Data(), etag: "p") : page(["1"], total: 101, etag: "p")
        }
        let records = try #require(try await server.reader.records(org: "o", repo: "r"))
        #expect(!records.editable)
        // Refused, asked again, then both pages of the plain list and the check that nothing moved.
        #expect(await server.calls.map(\.path).filter { $0.hasSuffix("data-list") }.count == 2)
        #expect(await server.calls.count == 5)
        #expect(try await server.reader.tag(org: "o", repo: "r", since: "p") == "p")
    }

    @Test func computedValuesAreReadOnce() async throws {
        let server = FakeREST { call, _, _ in page(["\(call)"], total: 101, etag: "\(call)") }
        #expect(try await server.reader.records(org: "o", repo: "r", computed: true)?.rows.count == 2)
        #expect(await server.calls.count == 2)
    }

    @Test func aTagThatNeverStaysIsNoChange() async throws {
        let server = FakeREST { call, _, _ in page([call < 5 ? "a" : "b"], total: 1, etag: "\(call)") }
        let first = try await server.reader.tag(org: "o", repo: "r", since: nil)
        #expect(try await server.reader.tag(org: "o", repo: "r", since: first) == first)
        _ = try await server.reader.tag(org: "o", repo: "r", since: first)
        #expect(try await server.reader.tag(org: "o", repo: "r", since: first) != first)
    }

    @Test func aChangedPropertyIsAChange() async throws {
        let server = FakeREST { call, _, etag in
            let now = call == 1 ? "x" : "y"
            return etag == now ? RESTAnswer(status: 304, data: Data(), etag: now) : page(["a"], total: 1, etag: now)
        }
        let first = try await server.reader.tag(org: "o", repo: "r", since: nil)
        #expect(try await server.reader.tag(org: "o", repo: "r", since: first) != first)
    }

    @Test func aMoveGoesOnTopOfAnotherChange() throws {
        let moved = { (now: String) in
            var property = status
            property.value = .text(now)
            return property
        }
        var draft = Draft(
            org: "o", repo: "r", record: "d", title: "A", renamed: false, body: nil, bodyProperty: nil,
            properties: [moved("2")], version: "1", replaced: ["s": .text("1")])
        // Moved on before it was sent.
        draft.add(Draft(
            org: "o", repo: "r", record: "d", title: "A", renamed: false, body: nil, bodyProperty: nil,
            properties: [moved("3")], version: "1", replaced: ["s": .text("2")]))
        #expect(draft.replaced == ["s": .text("1")])
        let latest = { (option: String) in
            Document(title: "B", body: "", format: .markdown, property: nil, properties: [moved(option)], version: "5")
        }
        let next = try #require(draft.rebased(on: latest("1")))
        #expect(next.version == "5")
        #expect(next.title == "B")
        #expect(draft.rebased(on: latest("2")) == nil)
        draft.body = "text"
        #expect(draft.rebased(on: latest("1")) == nil)
    }

    @Test func missingOptionsAndMembersAreFilledIn() throws {
        let answer: [String: Any] = ["properties": [
            ["id": "s", "name": "status", "property_type": "SELECT", "meta": NSNull()],
            ["id": "o", "name": "owner", "property_type": "MEMBER"],
        ]]
        let filled = LibraryClient.complete(answer, options: [status], members: [.init(id: "u", name: nil, email: "a@example.com")])
        let definitions: [PropertyDefinition] = try LibraryClient.field(filled, "properties")
        let properties = definitions.map { $0.property(stored: $0.id == "o" ? "u" : "2") }
        #expect(properties.map(\.summary) == ["進行中", "a@example.com"])
        #expect(properties[1].editable)
        #expect(properties[1].wire["value_type"] as? String == "member")
    }
}

@Suite struct BoardTests {
    /// Friday.
    let context: BoardContext = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        let related = [row("past", ["a": .text("2026-12-01"), "z": .text("2026-12-10")]),
                       row("now", ["a": .text("2026-12-20"), "z": .text("2026-12-25")]),
                       row("next", ["a": .text("2026-12-26"), "z": .text("2027-01-05")]),
                       row("later", ["a": .text("2027-01-06"), "z": .text("2027-01-15")])]
        return BoardContext(
            me: "u", now: ISO8601DateFormatter().date(from: "2026-12-25T03:00:00Z")!, calendar: calendar, related: ["db": related])
    }()

    func matches(_ rule: SharedView.Rule, _ values: [String: RecordProperty.Value]) -> Bool {
        SharedView.Filters(conditions: [rule]).matches(row("x", values), schema, context)
    }

    @Test func columnsFollowTheOptions() {
        let rows = [row("a", ["s": .text("3")]), row("b"), row("c", ["s": .text("gone")])]
        #expect(BoardColumn.columns(rows, by: status, showsEmpty: true).map(\.id) == ["1", "2", "3", ""])
        let filled = BoardColumn.columns(rows, by: status, showsEmpty: false)
        #expect(filled.map(\.id) == ["3", ""])
        #expect(filled.last?.rows.map(\.id) == ["b", "c"])
        #expect(BoardColumn.columns([], by: status, showsEmpty: false).count == 3)
    }

    @Test func meaningsAreFoundByName() {
        #expect(schema.status?.id == "s")
        #expect(schema.due?.id == "d")
        #expect(schema.owner?.id == "o")
        #expect(schema.isDone(row("a", ["s": .text("3")])))
        #expect(!schema.isDone(row("a", ["s": .text("1")])))
    }

    @Test func dateRulesUseTheReadersDay() {
        let rule = { SharedView.Rule(propertyId: "d", op: $0) }
        #expect(matches(rule("today"), ["d": .text("2026-12-25")]))
        // 2026-12-25 00:30 in Tokyo.
        #expect(matches(rule("today"), ["d": .text("2026-12-24T15:30:00.000000000Z")]))
        #expect(matches(rule("overdue"), ["d": .text("2026-12-24")]))
        #expect(!matches(rule("overdue"), ["d": .text("2026-12-25")]))
        #expect(!matches(rule("overdue"), [:]))
        #expect(matches(rule("thisWeek"), ["d": .text("2026-12-21")]))
        #expect(matches(rule("thisWeek"), ["d": .text("2026-12-27")]))
        #expect(!matches(rule("thisWeek"), ["d": .text("2026-12-28")]))
        #expect(matches(rule("nextWeek"), ["d": .text("2026-12-28")]))
    }

    @Test func choicesAndPeopleAreCompared() {
        #expect(matches(.init(propertyId: "s", op: "is", values: ["1", "2"]), ["s": .text("2")]))
        #expect(matches(.init(propertyId: "s", op: "isNot", values: ["1"]), [:]))
        #expect(!matches(.init(propertyId: "s", op: "isNot", values: ["gone"]), [:]))
        #expect(matches(.init(propertyId: "o", op: "me"), ["o": .text("u")]))
        #expect(matches(.init(propertyId: "o", op: "empty"), [:]))
        #expect(!matches(.init(propertyId: "b", op: "empty"), ["b": .flag(false)]))
        #expect(!matches(.init(propertyId: "gone", op: "empty"), [:]))
    }

    @Test func periodsComeFromTheRelatedRecords() {
        let rule = { SharedView.Rule(propertyId: "r", op: $0, startId: "a", endId: "z") }
        #expect(matches(rule("currentPeriod"), ["r": .list(["now"])]))
        #expect(!matches(rule("currentPeriod"), ["r": .list(["past", "next"])]))
        #expect(matches(rule("nextPeriod"), ["r": .list(["next"])]))
        #expect(!matches(rule("nextPeriod"), ["r": .list(["later"])]))
    }

    @Test func rulesCombine() {
        let rules: [SharedView.Rule] = [.init(propertyId: "o", op: "me"), .init(propertyId: "d", op: "overdue")]
        let mine = row("x", ["o": .text("u")])
        #expect(!SharedView.Filters(conditions: rules).matches(mine, schema, context))
        #expect(SharedView.Filters(conditions: rules, matchAny: true).matches(mine, schema, context))
        #expect(!SharedView.Filters(options: ["s": "1"], conditions: rules, matchAny: true).matches(mine, schema, context))
        #expect(SharedView.Filters(options: ["b": "false"]).matches(mine, schema, context))
    }

    @Test func recordsWithoutAValueComeLast() {
        let rows = [row("a"), row("b", ["d": .text("2026-01-02")]), row("c", ["d": .text("2026-01-01")])]
        #expect(BoardSort.property("d", descending: false).sorted(rows, schema).map(\.id) == ["c", "b", "a"])
        #expect(BoardSort.property("d", descending: true).sorted(rows, schema).map(\.id) == ["b", "c", "a"])
        #expect(BoardSort.newest.sorted(rows, schema).map(\.id) == ["c", "b", "a"])
    }

    @Test func ordersGoBothWays() {
        let rows = [row("b"), row("a"), row("c")]
        #expect(BoardSort.title(descending: true).sorted(rows, schema).map(\.id) == ["c", "b", "a"])
        #expect(BoardSort.updated(descending: false).sorted(rows, schema).map(\.id) == ["c", "a", "b"])
        let size = BoardSchema([RecordProperty(id: "q", name: "重さ", kind: .quantity)])
        let sizes = [row("a", ["q": .quantity("2", unit: "kg")]), row("b", ["q": .quantity("500", unit: "g")])]
        #expect(BoardSort.property("q", descending: false).sorted(sizes, size).map(\.id) == ["b", "a"])
    }

    @Test func anEmptyStatusIsTheBacklog() {
        let plain = BoardSchema([RecordProperty(id: "s", name: "Status", kind: .select, options: status.options)])
        var filters = SharedView.Filters()
        filters.status = "backlog"
        #expect(filters.matches(row("a"), plain, context))
        #expect(!filters.matches(row("a", ["s": .text("1")]), plain, context))
    }

    @Test func aStoredViewIsRead() throws {
        let json = """
            {"id": "v", "revision": 2, "definition": {"name": "B", "type": "board", "visibleProperties": [],
             "filters": {"options": {}, "labels": [], "status": "todo"}, "board": {"compact": true, "groupPropertyId": "s"},
             "layout": {"order": [], "hidden": [], "widths": {}, "sort": {"id": "property:d", "desc": true}}}}
            """
        let view = try JSONDecoder().decode(SharedView.self, from: Data(json.utf8))
        #expect(view.sort(schema) == .property("d", descending: true))
        #expect(view.definition.board?.compact == true)
        // The older filter names the option.
        let plain = BoardSchema([RecordProperty(id: "s", name: "Status", kind: .select, options: status.options)])
        #expect(view.definition.filters.matches(row("a", ["s": .text("1")]), plain, context))
        #expect(!view.definition.filters.matches(row("a", ["s": .text("2")]), plain, context))
    }

    @Test func aBoardIsKeptOnTheDevice() {
        let store = LocalStore(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { store.removeAll() }
        store.keep(board: BoardSnapshot(properties: [status], rows: [row("a")], total: 1, views: []).encoded!, org: "o", repo: "r")
        #expect(store.board(org: "o", repo: "r")?.rows == [row("a")])
        #expect(store.board(org: "o", repo: "other") == nil)
    }
}
