import Foundation
import LibraryKit
import Observation

/// How this device shows a repository.
@dynamicMemberLookup
struct BoardSettings: Codable, Equatable {
    enum Due: String, Codable, CaseIterable, Identifiable {
        case overdue, today, week
        var id: Self { self }
        var name: String {
            switch self {
            case .overdue: "期限切れ"
            case .today: "今日まで"
            case .week: "今週まで"
            }
        }
        /// The rules it stands for, of which one has to hold.
        var rules: [String] {
            switch self {
            case .overdue: ["overdue"]
            case .today: ["overdue", "today"]
            case .week: ["overdue", "thisWeek"]
            }
        }
    }

    /// What was chosen here for one view, before what the view itself says.
    struct Choice: Codable, Equatable {
        var group: String?
        var sort: BoardSort?
        var compact: Bool?
        var showsEmpty: Bool?
        var mine = false
        var due: Due?
        /// The options to show, by property. `""` stands for none.
        var options: [String: Set<String>] = [:]

        var filters: Bool { mine || due != nil || !options.isEmpty }
    }

    /// The board added on this device.
    static let ownBoard = "own"

    /// A shared view or `ownBoard`, or nil for the plain list of documents.
    var view: String?
    var hasOwnBoard = false
    private var choices: [String: Choice] = [:]

    subscript<Value>(dynamicMember path: WritableKeyPath<Choice, Value>) -> Value {
        get { (choices[view ?? ""] ?? Choice())[keyPath: path] }
        set { choices[view ?? "", default: Choice()][keyPath: path] = newValue }
    }

    var filters: Bool { choices[view ?? ""]?.filters ?? false }

    mutating func clearFilters() {
        self.mine = false
        self.due = nil
        self.options = [:]
    }

    mutating func addOwnBoard() {
        hasOwnBoard = true
        view = Self.ownBoard
    }

    mutating func removeOwnBoard() {
        hasOwnBoard = false
        choices[Self.ownBoard] = nil
        if view == Self.ownBoard { view = nil }
    }

    private static let prefix = "board."

    static func load(_ key: String) -> BoardSettings {
        UserDefaults.standard.data(forKey: prefix + key).flatMap { try? JSONDecoder().decode(Self.self, from: $0) } ?? .init()
    }

    func save(_ key: String) { UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.prefix + key) }

    static func clear() {
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
}

/// A repository's records as cards, kept up to date while on screen. A change
/// shows at once and is sent in the background.
@Observable @MainActor
final class BoardModel {
    /// A card typed into a column, on its way to the server.
    struct NewCard: Identifiable {
        let id = UUID()
        let title: String
        let option: String?
        /// Why it is not there yet, when making it failed.
        var failure: String?
    }

    /// Where a card's changes stand.
    enum Sync { case saving, waiting, stuck }

    /// What the chosen view looks like here.
    enum Layout { case documents, records, board, unknown }

    /// The last move, to take back.
    struct Move: Equatable {
        let id: String
        let title: String
        let from: RecordProperty
        let to: RecordProperty
    }

    let org: String
    let repo: String
    private(set) var schema = BoardSchema([])
    /// What the server last said, the record changed last first.
    private(set) var rows: [RecordRow] = []
    /// How many records the repository has.
    private(set) var total = 0
    /// Which part of a large repository `rows` is. Nil when it is all of it.
    private(set) var pages: BoardPages?
    /// The columns whose next cards are on their way.
    private(set) var extending: Set<String> = []
    /// The views the repository's editors share, of every type.
    private(set) var views: [SharedView] = []
    /// False until the server or the last visit told the views.
    private var viewsKnown = false
    private(set) var loaded = false
    /// False until the server or the last visit says otherwise.
    private(set) var editable = false
    /// Why the board may be out of date.
    private(set) var error: String?
    private(set) var creating: [NewCard] = []
    var lastMove: Move?
    /// A failure to tell the user about once.
    var notice: String?
    var settings: BoardSettings {
        didSet {
            guard settings != oldValue else { return }
            settings.save("\(org)/\(repo)")
            created = []
            changed = []
            // Another view may need the records of related repositories.
            if settings.view != oldValue.view, loaded { Task { await readViews(app.reader) } }
            showChosen()
        }
    }
    /// What is searched for.
    private var query = ""
    /// Waits for the typing to pause.
    private var typing: Task<Void, Never>?
    /// Whether cards for what was typed are still to come.
    var searching: Bool { typing != nil || reading }

    /// Made here since the filters were set, so shown whatever they say.
    private var created: Set<String> = []
    /// Moved or edited here since then, so kept on a board that shows only the
    /// first cards.
    private var changed: Set<String> = []
    /// The names of parents that are not among the rows.
    private var titles: [String: String] = [:]
    /// Changes not sent yet, by record and property, and what they replace.
    private var edits: [String: [String: (new: RecordProperty, old: RecordProperty.Value)]] = [:]
    private var sending: Set<String> = []
    private var related: [String: [RecordRow]] = [:]
    private var tag: String?
    /// Counts what this device wrote, so that an older read does not undo it.
    private var writes = 0
    private(set) var reading = false
    /// Whether to read once more after this read, and all of it.
    private var again: Bool?
    private var viewsRead = Date.distantPast
    private var schemaRead = Date.distantPast
    private var storing: Task<Void, Never>?
    private let owner: Int
    private unowned let app: AppModel
    private let answers: LocalStore

    init(app: AppModel, org: String, repo: String, answers: LocalStore) {
        self.app = app
        self.org = org
        self.repo = repo
        self.answers = answers
        owner = app.owner
        settings = .load("\(org)/\(repo)")
    }

    // MARK: Reading

    /// Shows the last visit, then follows the server until cancelled.
    func follow() async {
        await readSaved()
        var wait = interval
        while !Task.isCancelled {
            await refresh()
            wait = error == nil ? interval : min(wait * 2, .seconds(60))
            try? await Task.sleep(for: wait)
        }
    }

    /// Keeps the views up to date while the plain list is on screen.
    func followViews() async {
        await readSaved()
        while !Task.isCancelled {
            await readViews(app.reader)
            viewsKnown = true
            try? await Task.sleep(for: .seconds(30))
        }
    }

    private func readSaved() async {
        guard !loaded else { return }
        let (answers, org, repo) = (answers, org, repo)
        let saved = await Task.detached { answers.board(org: org, repo: repo) }.value
        guard let saved, !loaded else { return }
        (schema, rows, total, views) = (BoardSchema(saved.properties), saved.rows, saved.total, saved.views)
        (editable, loaded, viewsKnown, pages) = (saved.editable ?? false, true, true, saved.pages)
    }

    private var interval: Duration {
        // The server cannot tell that computed values stayed the same, so
        // every look reads all of the repository. A large one takes a while.
        if schema.hasComputedValues { return .seconds(30) }
        guard pages == nil else { return AppModel.watchInterval }
        return max(AppModel.watchInterval, .seconds(min(total, RecordReader.maximum) / RecordReader.pageSize))
    }

    func refresh(all: Bool = false) async {
        guard !reading else {
            again = all || again == true
            return
        }
        reading = true
        // On its own, so that leaving the screen does not break off a read.
        await Task {
            defer { reading = false }
            again = all
            while let all = again {
                again = nil
                await read(all: all)
            }
        }.value
    }

    /// What to ask the server for, or nil to read every record: few enough to
    /// read at once, or shown in a way the server's listings cannot express.
    private var wanted: BoardQuery? {
        guard total > RecordReader.pageSize else { return nil }
        let layout = layout
        guard layout == .records || layout == .board && group != nil else { return nil }
        return BoardQuery(
            filters: view?.definition.filters, group: layout == .board ? group : nil, sort: sort, schema: schema,
            context: context, mine: settings.mine, due: settings.due?.rules ?? [], options: settings.options, search: query)
    }

    /// Whether what is shown was read for it, rather than for another view.
    var settled: Bool {
        let wanted = wanted
        if let pages { return pages.query == wanted }
        // Without listings the last records changed have to do.
        return loaded && rows.count >= (wanted == nil ? min(total, RecordReader.maximum) : total)
    }

    private func showChosen() {
        guard loaded, app.online, !settled else { return }
        Task { await refresh() }
    }

    private func read(all: Bool) async {
        let reader = app.reader
        let first = !loaded
        do {
            // The tag says nothing about names, options or people.
            if all || schemaRead.timeIntervalSinceNow < -30 { try await readSchema(reader) }
            // They decide what to read.
            if !viewsKnown { await readViews(reader) }
            let now = try await reader.state(org: org, repo: repo, since: all ? nil : tag)
            if let now {
                if tag != nil, !all { try await readSchema(reader) }
                (total, editable) = (now.total, now.editable)
            }
            if now != nil || !settled || pages == nil && schema.hasComputedValues {
                try await readRows(reader)
                if let now { tag = now.tag }
            }
            error = nil
            if all || viewsRead.timeIntervalSinceNow < -30 {
                await readViews(reader)
            } else if first {
                await readRelated(reader)
            }
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func readRows(_ reader: RecordReader) async throws {
        // A card moved during the read would jump back, so read again.
        for _ in 0..<3 {
            let before = writes
            if let query = wanted {
                var pages = BoardPages(query: query)
                if self.pages?.query == query { pages.limits = self.pages?.limits ?? [:] }
                let cards = try await reader.cards(org: org, repo: repo, pages: pages, schema: schema)
                let more = try await readOthers(reader, than: cards.values.flatMap(\.rows))
                // Another view was chosen meanwhile: its own read follows.
                guard query == wanted else { return }
                guard before == writes else { continue }
                show(cards, more, pages)
            } else {
                let records = try await reader.records(
                    org: org, repo: repo, editable: editable, computed: schema.hasComputedValues)
                guard let records, wanted == nil || records.total <= RecordReader.pageSize else { return }
                guard before == writes else { continue }
                pages = nil
                if rows != records.rows || total != records.total || editable != records.editable || !loaded {
                    (rows, total, editable, loaded) = (records.rows, records.total, records.editable, true)
                }
            }
            keep()
            return
        }
        // Someone keeps working here, so the next look tries again.
        throw CancellationError()
    }

    /// The records the first cards leave out but the board needs: those
    /// changed here, and the names of parents.
    private func readOthers(_ reader: RecordReader, than rows: [RecordRow]) async throws -> [RecordRow] {
        let known = Set(rows.map(\.id))
        let mine = created.union(changed).union(edits.keys).union(drafts.keys).subtracting(known)
        let parents = Set(schema.parent.map { parent in
            rows.compactMap { row in if case .list(let ids) = row.values[parent.id] { ids.first } else { nil } }
        } ?? []).subtracting(known).subtracting(titles.keys)
        guard !mine.isEmpty || !parents.isEmpty else { return [] }
        let found = try await reader.records(org: org, repo: repo, ids: Array(mine.union(parents)), editable: editable)
        for row in found where parents.contains(row.id) { titles[row.id] = row.summary.displayTitle }
        // Asked for once, even if it cannot be read.
        for id in parents where titles[id] == nil { titles[id] = "" }
        return found.filter { mine.contains($0.id) }
    }

    private func show(_ cards: [String: RecordReader.Cards], _ others: [RecordRow], _ read: BoardPages) {
        var pages = read
        var rows: [RecordRow] = []
        for (column, cards) in cards {
            pages.totals[column] = cards.total
            for row in cards.rows where pages.places[row.id] == nil {
                pages.places[row.id] = .init(column: column, version: row.version)
                rows.append(row)
            }
        }
        let (filters, context) = (view?.definition.filters, context)
        for row in others where pages.places[row.id] == nil {
            // The server counted it, as far as it belongs here.
            if filters?.matches(row, schema, context) ?? true, passes(row, context), contains(row, query) {
                pages.places[row.id] = .init(column: column(of: row), version: row.version)
            }
            rows.append(row)
        }
        // The rows come changed last first, whatever order was asked for.
        if case .updated(descending: false) = pages.query.sort { rows.reverse() }
        (self.rows, self.pages, loaded) = (rows, pages, true)
    }

    /// Reads the next cards of a column.
    func showMore(_ column: String) async {
        guard let shown = pages, shown.query == wanted, !extending.contains(column) else { return }
        extending.insert(column)
        defer { extending.remove(column) }
        let limit = shown.limit(column) + BoardPages.step
        do {
            for _ in 0..<3 {
                let before = writes
                guard var pages, pages.query == shown.query else { return }
                pages.limits[column] = limit
                guard let cards = try await app.reader.cards(
                    org: org, repo: repo, pages: pages, schema: schema, only: column)[column] else { return }
                let more = try await readOthers(app.reader, than: rows + cards.rows)
                guard before == writes else { continue }
                guard self.pages?.query == shown.query else { return }
                let replaced = Set(cards.rows.map(\.id)).union(
                    pages.places.filter { $0.value.column == column }.keys)
                var rest = rows.filter { !replaced.contains($0.id) || isMine($0.id) && !cards.rows.map(\.id).contains($0.id) }
                for row in cards.rows { pages.places[row.id] = nil }
                pages.places = pages.places.filter { place in rest.contains { $0.id == place.key } }
                for row in cards.rows { pages.places[row.id] = .init(column: column, version: row.version) }
                pages.totals[column] = cards.total
                var added = cards.rows
                if case .updated(descending: false) = pages.query.sort { added.reverse() }
                rest.insert(contentsOf: more.filter { row in !rest.contains { $0.id == row.id } && !added.contains { $0.id == row.id } }, at: 0)
                (rows, self.pages) = (added + rest, pages)
                // A read under way has fewer cards.
                writes += 1
                keep()
                return
            }
            notice = "ほかの変更と重なったため、続きを読み込めませんでした。もう一度お試しください。"
        } catch is CancellationError {
        } catch {
            notice = "続きを読み込めませんでした。\(error.localizedDescription)"
        }
    }

    private func isMine(_ id: String) -> Bool {
        created.contains(id) || changed.contains(id) || edits[id] != nil || drafts[id] != nil
    }

    private func readSchema(_ reader: RecordReader) async throws {
        var properties = try await reader.properties(org: org, repo: repo)
        var complete = true
        if properties.contains(where: { $0.kind == .member }) {
            let people = await app.members(org: org).map(Member.options)
            complete = people != nil
            for index in properties.indices where properties[index].kind == .member {
                properties[index].options = people ?? schema.property(properties[index].id)?.options ?? []
            }
        }
        // Missing names are asked for again soon.
        schemaRead = complete ? Date() : Date() - 20
        guard properties != schema.properties else { return }
        schema = BoardSchema(properties)
        keep()
    }

    private func readViews(_ reader: RecordReader) async {
        // Without them the board still shows every record.
        guard let found = try? await reader.views(org: org, repo: repo) else { return }
        viewsRead = Date()
        viewsKnown = true
        if found != views {
            views = found
            keep()
        }
        await readRelated(reader)
    }

    private func readRelated(_ reader: RecordReader) async {
        guard loaded, let databases = view?.periodDatabases(schema), !databases.isEmpty,
              let repos = try? await app.client.repos(org: org) else { return }
        for database in databases {
            guard let target = repos.first(where: { $0.databases?.contains(database) == true }),
                  let properties = try? await reader.properties(org: org, repo: target.username),
                  let records = try? await reader.records(
                    org: org, repo: target.username, computed: BoardSchema(properties).hasComputedValues) else { continue }
            related[database] = records.rows
        }
    }

    private func keep() {
        // The next visit starts with the board, not with what was searched for.
        guard loaded, pages?.query.searches != true else { return }
        let board = BoardSnapshot(properties: schema.properties, rows: rows, total: total, views: views, editable: editable, pages: pages)
        storing?.cancel()
        storing = Task {
            let data = await Task.detached(priority: .utility) { board.encoded }.value
            guard let data, !Task.isCancelled, owner == app.owner else { return }
            answers.keep(board: data, org: org, repo: repo)
        }
    }

    /// A record as the server returned it after a write.
    func take(_ row: RecordRow) {
        writes += 1
        guard loaded else { return }
        if let index = rows.firstIndex(where: { $0.id == row.id }) {
            guard row.isNewer(than: rows[index]) else { return }
            rows.remove(at: index)
        } else {
            total += 1
        }
        rows.insert(row, at: 0)
    }

    func remove(_ id: String) {
        writes += 1
        edits[id] = nil
        pages?.remove(id)
        guard let index = rows.firstIndex(where: { $0.id == id }) else { return }
        rows.remove(at: index)
        total -= 1
    }

    // MARK: Showing

    var view: SharedView? { views.first { $0.id == settings.view && $0.layout != nil } }

    var hasViews: Bool { settings.hasOwnBoard || !views.isEmpty }

    var layout: Layout {
        guard let chosen = settings.view else { return .documents }
        if chosen == BoardSettings.ownBoard { return .board }
        if let layout = view?.layout { return layout }
        // Removed by someone, or not read yet.
        return viewsKnown ? .documents : .unknown
    }

    var group: RecordProperty? {
        let chosen = settings.group ?? view?.definition.board?.groupPropertyId
        return schema.groups.first { $0.id == chosen } ?? schema.status
    }

    var compact: Bool { settings.compact ?? view?.definition.board?.compact ?? false }
    var showsEmpty: Bool { settings.showsEmpty ?? view?.definition.board?.showEmpty ?? ((group?.options.count ?? 0) <= 5) }
    var sort: BoardSort { settings.sort ?? view?.sort(schema) ?? .newest }
    var context: BoardContext { BoardContext(me: app.userID, related: related) }

    /// The edits kept on the device until they can be sent, by record.
    private var drafts: [String: Draft] {
        Dictionary(app.unsent.filter { $0.org == org && $0.repo == repo }.map { ($0.record, $0) }) { first, _ in first }
    }

    /// The records with the changes the server has not taken yet.
    private var current: [RecordRow] {
        let drafts = drafts
        guard !drafts.isEmpty || !edits.isEmpty else { return rows }
        return rows.map { row in
            var row = row
            if let draft = drafts[row.id] {
                if draft.renamed { row.title = draft.title }
                for property in draft.properties { row.values[property.id] = property.value }
            }
            for (id, edit) in edits[row.id] ?? [:] { row.values[id] = edit.new.value }
            return row
        }
    }

    func columns(matching query: String) -> [BoardColumn] {
        guard let group else { return [] }
        let columns = counted(BoardColumn.columns(records(matching: query), by: group, showsEmpty: true))
        // One whose cards are all still to be read is not empty.
        guard !showsEmpty, columns.contains(where: { $0.total > 0 }) else { return columns }
        return columns.filter { $0.total > 0 }
    }

    /// The view's records in its order, as one column.
    func list(matching query: String) -> BoardColumn {
        counted([BoardColumn(option: nil, rows: records(matching: query))])[0]
    }

    private func counted(_ columns: [BoardColumn]) -> [BoardColumn] {
        guard let pages, pages.query == wanted else { return columns }
        return pages.counted(columns)
    }

    private func records(matching query: String) -> [RecordRow] {
        let context = context
        let filters = view?.definition.filters
        let places = pages?.query == wanted ? pages?.places ?? [:] : [:]
        let touched = places.isEmpty ? [] : Set(edits.keys).union(drafts.keys)
        let shown = current.filter { row in
            if created.contains(row.id) { return true }
            // What the server listed matches, until it changes.
            let listed = places[row.id]?.version == row.version && !touched.contains(row.id)
            return listed || (filters?.matches(row, schema, context) ?? true) && passes(row, context) && contains(row, query)
        }
        return sort.sorted(shown, schema)
    }

    private func passes(_ row: RecordRow, _ context: BoardContext) -> Bool {
        if settings.mine, let owner = schema.owner {
            guard let me = context.me, row.values[owner.id] == .text(me) else { return false }
        }
        if let due = settings.due, let property = schema.due {
            guard let day = context.day(row.values[property.id]), !schema.isDone(row) else { return false }
            let today = context.day(context.now)
            switch due {
            case .overdue: if day >= today { return false }
            case .today: if day > today { return false }
            case .week: if day > context.endOfWeek { return false }
            }
        }
        return settings.options.allSatisfy { id, wanted in
            // A property removed since then hides nothing.
            guard schema.property(id) != nil else { return true }
            return switch row.values[id] ?? .empty {
            case .text(let option): wanted.contains(option)
            case .list(let options): options.contains(where: wanted.contains)
            default: wanted.contains("")
            }
        }
    }

    /// Whether every word is in the title or a property.
    private func contains(_ row: RecordRow, _ query: String) -> Bool {
        // Most cards are settled by the title alone.
        query.split(whereSeparator: \.isWhitespace).allSatisfy { word in
            row.title.localizedStandardContains(word)
                || schema.properties.contains { summary($0, row).localizedStandardContains(word) }
        }
    }

    func property(_ property: RecordProperty, of row: RecordRow) -> RecordProperty {
        var property = property
        property.value = row.values[property.id] ?? .empty
        return property
    }

    private func summary(_ property: RecordProperty, _ row: RecordRow) -> String {
        [.relation, .parent].contains(property.kind) ? "" : self.property(property, of: row).summary
    }

    func option(of row: RecordRow) -> String? {
        guard let group, case .text(let id) = row.values[group.id] else { return nil }
        return id
    }

    /// The column a record is in, `""` for the one without a choice.
    private func column(of row: RecordRow) -> String {
        guard layout == .board, let group, let id = option(of: row), group.options.contains(where: { $0.id == id }) else { return "" }
        return id
    }

    func title(of id: String) -> String? {
        rows.first { $0.id == id }.map(\.summary.displayTitle) ?? titles[id].flatMap { $0.isEmpty ? nil : $0 }
    }

    func sync(_ row: RecordRow) -> Sync? {
        if edits[row.id] != nil { return .saving }
        guard let draft = app.unsent.first(where: { $0.org == org && $0.repo == repo && $0.record == row.id }) else { return nil }
        return app.stuck.contains(draft.id) ? .stuck : app.online ? .saving : .waiting
    }

    /// Another search starts from what matches.
    func search(_ query: String) {
        guard query != self.query else { return }
        self.query = query
        created = []
        typing?.cancel()
        typing = Task {
            try? await Task.sleep(for: .milliseconds(query.isEmpty ? 0 : 300))
            guard !Task.isCancelled else { return }
            typing = nil
            showChosen()
        }
    }

    // MARK: Changing

    /// Moves a card, unless it is there already.
    func move(_ id: String, to option: String?) {
        guard editable, let group, let row = current.first(where: { $0.id == id }) else { return }
        let from = property(group, of: row)
        var to = from
        to.value = option.map { .text($0) } ?? .empty
        guard to != from else { return }
        lastMove = Move(id: id, title: row.summary.displayTitle, from: from, to: to)
        set(to, on: id)
    }

    func undo() {
        guard let move = lastMove else { return }
        lastMove = nil
        // Someone moved it on since: leave it there.
        guard let row = current.first(where: { $0.id == move.id }), (row.values[move.to.id] ?? .empty) == move.to.value else { return }
        set(move.from, on: move.id)
    }

    func set(_ property: RecordProperty, on id: String) {
        guard let row = current.first(where: { $0.id == id }) else { return }
        let old = edits[id]?[property.id]?.old ?? row.values[property.id] ?? .empty
        edits[id, default: [:]][property.id] = (property, old)
        changed.insert(id)
        guard !sending.contains(id) else { return }
        sending.insert(id)
        inBackground {
            await self.send(id)
            self.sending.remove(id)
        }
    }

    /// Sends a record's changes, one request at a time.
    private func send(_ id: String) async {
        var attempts = 0
        while edits[id]?.isEmpty == false {
            // One request at a time: an earlier edit raises the version.
            await app.draftsSettled()
            guard owner == app.owner, let batch = edits[id], let row = rows.first(where: { $0.id == id }) else { break }
            let draft = Draft(
                org: org, repo: repo, record: id, title: row.title, renamed: false, body: nil, bodyProperty: nil,
                properties: batch.values.map(\.new), version: row.version, replaced: batch.mapValues(\.old))
            if await app.handToEditor(draft) {
                finish(id, batch)
                continue
            }
            // An edit that waits already has to go first, so go along with it.
            if !app.online || app.drafts.draft(org: org, repo: repo, record: id) != nil {
                app.keep(draft)
                finish(id, batch)
                app.sendDrafts()
                continue
            }
            do {
                // The answer updates the row on its way here.
                _ = try await app.client.save(draft)
                finish(id, batch)
                attempts = 0
            } catch where Self.canWait(error) {
                // Signed out by the user, there is no one left to send it for.
                guard owner == app.owner else { break }
                app.keep(draft)
                finish(id, batch)
                app.sendLater()
            } catch let error as LibraryError where error.kind == .conflict {
                attempts += 1
                guard attempts <= 3, let latest = try? await app.reader.record(org: org, repo: repo, id: id) else {
                    fail(id, "「\(row.summary.displayTitle)」はほかの場所で更新中のため、変更できませんでした。")
                    return
                }
                take(latest)
                // Something else changed: this change still stands.
                let untouched = batch.values.allSatisfy { change in
                    var before = change.new
                    before.value = change.old
                    var now = change.new
                    now.value = latest.values[change.new.id] ?? .empty
                    return before.holdsSame(as: now) || change.new.holdsSame(as: now)
                }
                if !untouched {
                    fail(id, "「\(row.summary.displayTitle)」はほかの場所で先に変更されました。最新の内容を表示しています。")
                    return
                }
            } catch {
                fail(id, "「\(row.summary.displayTitle)」を変更できませんでした。\(error.localizedDescription)")
                return
            }
        }
        edits[id] = nil
    }

    private static func canWait(_ error: Error) -> Bool {
        error is CancellationError || [.offline, .signedOut].contains((error as? LibraryError)?.kind)
    }

    /// Drops what was sent, but not a change made meanwhile.
    private func finish(_ id: String, _ batch: [String: (new: RecordProperty, old: RecordProperty.Value)]) {
        for (property, change) in batch {
            guard let now = edits[id]?[property] else { continue }
            if now.new == change.new {
                edits[id]?[property] = nil
            } else {
                edits[id]?[property]?.old = change.new.value
            }
        }
        if edits[id]?.isEmpty == true { edits[id] = nil }
    }

    private func fail(_ id: String, _ message: String) {
        edits[id] = nil
        if lastMove?.id == id { lastMove = nil }
        notice = message
    }

    /// Creates a record in a column.
    func create(_ title: String, in option: String?) {
        let card = NewCard(title: title, option: option)
        creating.insert(card, at: 0)
        make(card)
    }

    func retry(_ card: NewCard) {
        guard let index = creating.firstIndex(where: { $0.id == card.id }), card.failure != nil else { return }
        creating[index].failure = nil
        make(card)
    }

    func drop(_ card: NewCard) { creating.removeAll { $0.id == card.id } }

    /// Fills in what the filters ask for, where that is one value.
    private func properties(for card: NewCard) -> [RecordProperty] {
        var values = (view?.definition.filters.options ?? [:]).filter { $0.value != "unassigned" }
        for (id, wanted) in settings.options where wanted.count == 1 { values[id] = wanted.first }
        if settings.mine, let owner = schema.owner { values[owner.id] = app.userID }
        if let due = schema.due, settings.due == .today || settings.due == .week {
            values[due.id] = RecordProperty.dueText(days: 0, includesTime: due.includesTime)
        }
        if let group { values[group.id] = card.option }
        return values.compactMap { id, value in
            guard !value.isEmpty, var property = schema.property(id),
                  [.select, .multiselect, .member, .date].contains(property.kind) else { return nil }
            property.value = property.kind == .multiselect ? .list([value]) : .text(value)
            return property
        }
    }

    private func make(_ card: NewCard) {
        let properties = properties(for: card)
        inBackground { [self] in
            do {
                let made = try await app.client.createDocument(org: org, repo: repo, title: card.title, properties: properties)
                created.insert(made.id)
                drop(card)
                app.list(org: org, repo: repo).insert(made)
            } catch {
                let unsure = Self.canWait(error)
                // The answer may be what got lost, so show what is there first.
                if unsure { await refresh(all: true) }
                guard let index = creating.firstIndex(where: { $0.id == card.id }) else { return }
                creating[index].failure = unsure
                    ? "作成できたか確認できませんでした。同じカードがないか見てから再試行してください。" : error.localizedDescription
            }
        }
    }
}

extension SharedView {
    /// Nil for the types only the desktop draws.
    var layout: BoardModel.Layout? {
        switch definition.type {
        case "board": .board
        case "table", "list": .records
        default: nil
        }
    }

    var symbol: String {
        switch definition.type {
        case "board": "rectangle.split.3x1"
        case "table": "tablecells"
        case "timeline": "calendar.day.timeline.left"
        case "workflow": "point.3.connected.trianglepath.dotted"
        default: "list.bullet"
        }
    }
}

extension RecordProperty {
    /// A due day counted from today. With a time, it lasts until its end.
    static func dueText(days: Int, includesTime: Bool) -> String {
        let calendar = Calendar.current
        let day = calendar.date(byAdding: .day, value: days, to: Date())!
        let date = includesTime ? calendar.date(bySettingHour: 23, minute: 59, second: 0, of: day) ?? day : day
        return text(date, includesTime: includesTime)
    }
}
