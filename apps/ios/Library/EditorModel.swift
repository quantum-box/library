import Foundation
import LibraryKit
import Observation

/// One document open in the editor page, saved a moment after typing stops.
///
/// Saves go through the MCP `update_data` tool with the record version the
/// screen loaded, so an edit made elsewhere is reported instead of overwritten.
/// Each edit is kept on the device until the server has taken it.
///
/// While a room carries the body (`live`), the page saves the body through it
/// and only the title and the other properties are saved from here.
@Observable @MainActor
final class EditorModel {
    enum SaveState: Equatable {
        case saved, pending, saving
        /// Kept on the device until the connection is back.
        case offline
        /// Changed elsewhere: the user picks which edit stays.
        case conflict
        case failed(String)
    }

    let document: Document
    private(set) var title: String
    private(set) var body: String
    private(set) var properties: [RecordProperty]
    /// The property being edited, and the menu the page asked for.
    var editing: RecordProperty?
    var sheet: PageSheet?
    var pickingImage = false
    /// The photo on its way into the document.
    private var upload: Task<Void, Never>?
    var uploading: Bool { upload != nil }
    /// The page has drawn the document.
    var shown = false
    /// A failure to tell the user about once.
    var notice: String?
    private(set) var state: SaveState = .saved
    /// What the cursor is on, which picks the keyboard bar's buttons.
    enum Mode: String { case text, selection, table }
    var mode: Mode = .text
    var styles: Set<String> = []
    /// The link under the selection, and the address being typed for it.
    var selectedLink = ""
    var linkDraft: String?
    /// Runs a toolbar command in the editor page.
    var run: (_ command: String, _ argument: String?) -> Void = { _, _ in }
    /// Opens another document the body links to.
    var openPage: (PageAddress) -> Void = { _ in }
    var renamed: (String) -> Void = { _ in }

    private let client: LibraryClient
    private let drafts: LocalStore
    let org: String
    let repo: String
    let id: String
    /// The document as the server is known to hold it.
    private var stored: Document
    private var changedProperties: Set<String> = []
    private(set) var revision = 0
    private var savedRevision = 0
    private var saving = false
    private var pendingSave: Task<Void, Never>?
    private var keeping: Task<Void, Never>?
    /// Another model took over this document, so nothing here is saved.
    private var finished = false

    /// What shared editing needs, nil when this body is only edited alone.
    let access: LiveAccess?
    /// How shared editing stands, nil when this body is only edited alone.
    private(set) var live: LiveReport?
    /// Text on screen that no save has confirmed, while a room carries the body.
    private var bodyDirty = false
    /// A body the page asked to be saved from here, since no room took it.
    private var released: String?
    /// A room has raised the record's version since the document was read.
    private var sharedVersion = false
    private var lostRoom: Task<Void, Never>?
    /// Asks the page to send what it holds, or to step out of and back into the room.
    var page: (PageCall) async -> Void = { _ in }
    enum PageCall: String { case flush, suspend, resume }
    var showTitle: (String) -> Void = { _ in }

    static let saveDelay: Duration = .milliseconds(1200)
    /// A connection can fail without the device noticing it is offline.
    static let retryDelay: Duration = .seconds(20)

    /// Whether the title and body can be edited. Properties always can.
    var editable: Bool { document.property != nil }
    var hasUnsavedEdits: Bool { revision != savedRevision }
    /// Whether nothing is lost when another model takes over.
    var settled: Bool { !hasUnsavedEdits && !saving && !uploading }
    var version: String { stored.version }
    var savedBody: String { stored.body }
    /// Whether the page decides when the body is saved.
    private var pageOwnsBody: Bool { live.map { $0.mode != .unavailable } ?? false }
    private var roomOwesBody: Bool { pageOwnsBody && bodyDirty }

    init(
        document: Document, draft: Draft? = nil, client: LibraryClient, drafts: LocalStore,
        org: String, repo: String, id: String, live access: LiveAccess? = nil
    ) {
        self.document = document
        self.client = client
        self.drafts = drafts
        self.org = org
        self.repo = repo
        self.id = id
        self.title = document.title
        self.body = document.body
        self.stored = document
        self.properties = document.properties
        // An edit of an older version is a conflict to settle before others see it.
        self.access = document.property != nil && (draft == nil || draft?.version == document.version) ? access : nil
        if let draft { take(draft) }
        if self.access != nil { pageRestarted() }
    }

    /// Continues an edit the server has not taken.
    private func take(_ draft: Draft) {
        if draft.renamed { title = draft.title }
        // The body only fits the property and format it was written for.
        if let text = draft.body, draft.bodyProperty == document.property { body = text }
        for property in draft.properties {
            guard let index = properties.firstIndex(where: { $0.id == property.id && $0.kind == property.kind })
            else { continue }
            properties[index].value = property.value
            properties[index].linkedTitles = property.linkedTitles
            changedProperties.insert(property.id)
        }
        stored.version = draft.version
        revision = 1
        state = .pending
    }

    /// An edit in the page. `mine` is false for text another person typed.
    func update(title: String, body: String, mine: Bool = true) {
        let (newTitle, newBody) = (title != self.title, body != self.body)
        guard editable, newTitle || newBody else { return }
        if newTitle { renamed(title) }
        self.title = title
        self.body = body
        if newBody, pageOwnsBody {
            if mine { bodyDirty = true }
            // Their room saves what they type.
            if !bodyDirty { stored.body = body }
        }
        if newTitle || !pageOwnsBody || bodyDirty { changed() }
    }

    // MARK: Editing together

    /// The page starts from this model: at first, and when the system ended it.
    func pageRestarted() {
        guard access != nil else { return }
        live = LiveReport()
        bodyDirty = body != stored.body
    }

    func liveChanged(_ report: LiveReport) {
        guard !finished, let before = live else { return }
        live = report
        switch report.mode {
        case .live:
            sharedVersion = true
            stored.version = LiveTarget.newer(stored.version, report.version)
            released = nil
            if !report.dirty {
                bodyDirty = false
                stored.body = body
            }
            // The room settled what an ordinary save could not.
            if before.mode != .live, state == .conflict { state = .pending }
        case .conflict:
            if before.mode != .conflict {
                try? drafts.save(draft)
                state = .conflict
            }
        default:
            if before.mode == .conflict, state == .conflict { state = .pending }
        }
        if report.connected || !roomOwesBody {
            lostRoom?.cancel()
            lostRoom = nil
            if state == .offline, report.connected { state = .pending }
        } else if lostRoom == nil, report.mode == .live {
            // While joining, the page hands its text to an ordinary save in time.
            // The room is left and joined again every minute; that is not news.
            lostRoom = Task { [weak self] in
                try? await Task.sleep(for: .seconds(6))
                guard !Task.isCancelled, let self else { return }
                self.lostRoom = nil
                if self.roomOwesBody, self.state == .pending { self.state = .offline }
            }
        }
        if hasUnsavedEdits, !roomOwesBody, state != .conflict { Task { await save() } }
    }

    /// Saves a body no room took. True only once the server holds this very text.
    func commitBody(_ text: String) async -> Bool {
        guard !finished, state != .conflict else { return false }
        if stored.body == text, body == text { return true }
        released = text
        while saving { try? await Task.sleep(for: .milliseconds(50)) }
        if released != nil { await save() }
        while saving { try? await Task.sleep(for: .milliseconds(50)) }
        return stored.body == text
    }

    /// The app is about to be stopped.
    func suspend() async {
        await flush()
        await page(.suspend)
    }

    func resume() async { await page(.resume) }

    /// Takes in what was changed elsewhere, keeping every edit made here.
    /// Returns false when the body on screen is not the latest one.
    func merge(_ latest: Document) -> Bool {
        // The version alone does not tell: a room raises it past changes to
        // other fields that were not read here.
        guard !finished, settled,
              LiveTarget.newer(stored.version, latest.version) == latest.version || latest.version == stored.version
        else { return true }
        // A room brings its own changes to the body.
        if !pageOwnsBody, latest.version != stored.version, !Draft.sameBody(latest.body, stored.body) { return false }
        if latest.title != title {
            title = latest.title
            showTitle(title)
            renamed(title)
        }
        let old = properties
        properties = latest.properties.map { property in
            var property = property
            if let known = old.first(where: { $0.id == property.id }), known.value == property.value {
                property.linkedTitles = known.linkedTitles
            }
            return property
        }
        if properties != old { showProperties(pageProperties) }
        let body = stored.body
        stored = latest
        stored.body = body
        return true
    }

    /// A tap on a property row: a checkbox flips, the others open an editor.
    func open(property id: String) {
        guard var property = properties.first(where: { $0.id == id }), property.opens else { return }
        if property.kind == .boolean {
            property.value = .flag(property.value != .flag(true))
            set(property)
        } else {
            editing = property
        }
    }

    func set(_ property: RecordProperty) {
        guard let index = properties.firstIndex(where: { $0.id == property.id }),
              properties[index] != property else { return }
        properties[index] = property
        changedProperties.insert(property.id)
        showProperties(pageProperties)
        changed()
    }

    /// Redraws the page's property rows.
    var showProperties: (_ rows: [[String: Any]]) -> Void = { _ in }

    var pageProperties: [[String: Any]] {
        properties.map {
            ["id": $0.id, "name": $0.name, "kind": $0.kind.rawValue, "text": $0.rowText,
             "tags": $0.chosen, "editable": $0.opens, "on": $0.value == .flag(true)]
        }
    }

    /// The titles of the records the relations point at, found after opening.
    func setLinkedTitles(_ links: [RecordLink]) {
        for index in properties.indices where [.relation, .parent].contains(properties[index].kind) {
            for link in links where !link.incoming && link.propertyId == properties[index].id {
                properties[index].linkedTitles[link.dataId] = link.name.map { $0.isEmpty ? "無題" : $0 }
            }
        }
        showProperties(pageProperties)
    }

    /// Stores a photo in the repository and returns its address.
    func store(_ photo: Data) async throws -> String {
        guard let jpeg = await Photo.jpeg(photo) else { throw LibraryError("この画像は読み込めませんでした") }
        return try await client.uploadImage(org: org, repo: repo, jpeg: jpeg)
    }

    /// Puts a photo below the block the cursor is on.
    func insert(_ photo: @escaping () async throws -> Data?) {
        guard upload == nil else { return }
        upload = Task {
            defer { upload = nil }
            do {
                guard let data = try await photo() else { throw LibraryError("この画像は読み込めませんでした") }
                let address = try await store(data)
                try Task.checkCancellation()
                run("image", address)
            } catch is CancellationError {
            } catch {
                if !Task.isCancelled { notice = "画像を追加できませんでした。\(error.localizedDescription)" }
            }
        }
    }

    func cancelUpload() { upload?.cancel() }

    private func changed() {
        revision += 1
        switch state {
        case .saved, .offline: state = .pending
        default: break
        }
        // The page hands a shared body to its room half a second after typing
        // stops; the device has to have it before that.
        keeping?.cancel()
        if pageOwnsBody {
            keeping = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled, let self, !self.finished, self.hasUnsavedEdits else { return }
                try? self.drafts.save(self.draft)
            }
        }
        schedule(after: Self.saveDelay)
    }

    private func schedule(after delay: Duration) {
        pendingSave?.cancel()
        pendingSave = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            // On its own, so that typing on does not cancel the request.
            Task { await self?.save() }
        }
    }

    private var draft: Draft {
        Draft(
            org: org, repo: repo, record: id, title: title, renamed: title != stored.title,
            body: body == stored.body ? nil : body, bodyProperty: document.property,
            properties: properties.filter { changedProperties.contains($0.id) }, version: stored.version)
    }

    /// Whether the latest document differs from the screen only by `sent`.
    private func shows(_ latest: Document, sent: Draft, properties: [RecordProperty]) -> Bool {
        let name = sent.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return (latest.title == sent.title || latest.title == (name.isEmpty ? "無題" : name))
            && Draft.sameBody(sent.body ?? stored.body, latest.body)
            && properties.filter(\.editable).allSatisfy { mine in
                latest.properties.first { $0.id == mine.id }.map(mine.holdsSame) ?? false
            }
    }

    /// Saves now if anything changed since the last save.
    func save() async {
        guard !finished, hasUnsavedEdits else { return }
        let edit = draft
        let sending = revision
        let shown = properties
        // First of all, so that an edit made during a slow save is safe too.
        var kept = true
        do { try drafts.save(edit) } catch { kept = false }
        // Until the user picks a side, edits only stay on the device.
        guard !saving, state != .conflict else { return }
        var outgoing = edit
        if pageOwnsBody { outgoing.body = released }
        guard outgoing.renamed || outgoing.body != nil || !outgoing.properties.isEmpty else {
            if roomOwesBody {
                if state != .offline { state = .pending }
            } else {
                drafts.remove(edit)
                savedRevision = sending
                state = .saved
            }
            return
        }
        let sent = outgoing
        saving = true
        state = .saving
        do {
            let version = if sharedVersion {
                try await client.save(sent, startedFrom: stored)
            } else {
                try await client.save(sent) { [weak self] latest in
                    await self?.shows(latest, sent: sent, properties: shown) ?? true
                }
            }
            stored.version = LiveTarget.newer(stored.version, version)
            if sent.renamed { stored.title = sent.title }
            if let text = sent.body {
                stored.body = text
                if released == text { released = nil }
                if body == text { bodyDirty = false }
            }
            for property in sent.properties {
                if let index = stored.properties.firstIndex(where: { $0.id == property.id }) { stored.properties[index] = property }
                // One edited again meanwhile has another value to send.
                if properties.contains(property) { changedProperties.remove(property.id) }
            }
            saving = false
            if roomOwesBody {
                try? drafts.save(draft)
            } else {
                drafts.remove(edit)
                savedRevision = sending
            }
            if revision != sending {
                state = .pending
                await save()
            } else {
                state = roomOwesBody ? .pending : .saved
            }
        } catch {
            saving = false
            state = switch (error as? LibraryError)?.kind {
            case .conflict: .conflict
            case .offline where kept: .offline
            default: .failed("保存できませんでした: \(error.localizedDescription)")
            }
            if state == .offline { schedule(after: Self.retryDelay) }
        }
    }

    /// Saves without waiting for typing to stop, after any save on its way.
    func flush() async {
        pendingSave?.cancel()
        if saving, hasUnsavedEdits, !finished { try? drafts.save(draft) }
        if pageOwnsBody, !finished {
            if hasUnsavedEdits { try? drafts.save(draft) }
            await page(.flush)
        }
        while saving { try? await Task.sleep(for: .milliseconds(50)) }
        await save()
    }

    func retry() {
        state = .pending
        Task { await save() }
    }

    /// Stops saving, for a model that starts over from the server's document.
    func finish() {
        finished = true
        pendingSave?.cancel()
        keeping?.cancel()
        lostRoom?.cancel()
        upload?.cancel()
    }

    /// Settles a conflict: hands this edit over to go on top of the latest version.
    func handOver(to latest: Document) -> Draft {
        finish()
        var draft = draft
        draft.version = latest.version
        try? drafts.save(draft)
        return draft
    }

    #if DEBUG
    static func sample(client: LibraryClient) -> EditorModel {
        switch ProcessInfo.processInfo.environment["LIBRARY_EDITOR_SAMPLE"] {
        case "table": return tableSample(client: client)
        case "live": return liveSample
        default: break
        }
        let body = "# 見出し\n\n本文の**太字**と[リンク](https://example.com)。\n\n- 箇条書き\n- [ ] ToDo\n\n```swift\nlet x = 1\n```\n"
        return EditorModel(
            document: Document(
                title: "サンプル", body: body, format: .markdown,
                property: BodyProperty(id: "sample", valueType: "markdown"), version: ""),
            client: client, drafts: LocalStore(folder: .temporaryDirectory.appending(path: "Sample")), org: "sample", repo: "sample", id: "sample")
    }

    static let liveSample = EditorModel(
        document: LiveRig.document, client: LiveRig.client,
        drafts: LocalStore(folder: .temporaryDirectory.appending(path: "Live")),
        org: LiveRig.org, repo: LiveRig.repo, id: LiveRig.id, live: LiveRig.access())

    /// A rich text document, the format that keeps colors and column widths.
    private static func tableSample(client: LibraryClient) -> EditorModel {
        let rows = [["項目", "担当", "期限"], ["設計", "佐藤", "1/10"], ["実装", "鈴木", "1/20"]]
        let blocks: [[String: Any]] = [
            ["type": "paragraph", "content": "表の前の段落"],
            ["type": "table", "content": ["type": "tableContent", "headerRows": 1, "rows": rows.map { ["cells": $0] }] as [String: Any]],
            ["type": "bulletListItem", "content": "箇条書き"],
            ["type": "paragraph", "content": "表の後の段落"],
        ]
        let body = (try? JSONSerialization.data(withJSONObject: blocks)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        return EditorModel(
            document: Document(
                title: "表のサンプル", body: body, format: .richText,
                property: BodyProperty(id: "sample", valueType: "rich_text"),
                properties: [
                    RecordProperty(
                        id: "status", name: "状態", kind: .select,
                        options: [.init(id: "1", name: "未着手"), .init(id: "2", name: "進行中"), .init(id: "3", name: "完了")],
                        value: .text("2")),
                    RecordProperty(
                        id: "tags", name: "タグ", kind: .multiselect,
                        options: [.init(id: "a", name: "設計"), .init(id: "b", name: "iOS")], value: .list(["a", "b"])),
                    RecordProperty(id: "due", name: "期限", kind: .date, value: .text("2026-12-31")),
                    RecordProperty(id: "done", name: "公開済み", kind: .boolean),
                    RecordProperty(id: "memo", name: "メモ", kind: .string),
                    RecordProperty(id: "size", name: "重さ", kind: .quantity, units: ["kg", "g"], value: .quantity("1.5", unit: "kg")),
                    RecordProperty(id: "id", name: "ID", kind: .id, value: .text("data_01")),
                ],
                version: ""),
            client: client, drafts: LocalStore(folder: .temporaryDirectory.appending(path: "Sample")), org: "sample", repo: "sample", id: "sample")
    }
    #endif
}
