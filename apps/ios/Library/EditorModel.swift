import Foundation
import LibraryKit
import Observation

/// One document open in the editor page, saved a moment after typing stops.
///
/// Saves go through the MCP `update_data` tool with the record version the
/// screen loaded, so an edit made elsewhere is reported instead of overwritten.
@Observable @MainActor
final class EditorModel {
    enum SaveState: Equatable {
        case saved, pending, saving
        case failed(String)
    }

    let document: Document
    private(set) var title: String
    private(set) var body: String
    private(set) var properties: [RecordProperty]
    /// The property being edited, and the menu the page asked for.
    var editing: RecordProperty?
    var sheet: PageSheet?
    var state: SaveState = .saved
    /// What the cursor is on, which picks the keyboard bar's buttons.
    enum Mode: String { case text, selection, table }
    var mode: Mode = .text
    var styles: Set<String> = []
    /// The link under the selection, and the address being typed for it.
    var selectedLink = ""
    var linkDraft: String?
    /// Runs a toolbar command in the editor page.
    var run: (_ command: String, _ argument: String?) -> Void = { _, _ in }

    private let client: LibraryClient
    private let org: String
    private let repo: String
    private let id: String
    private var version: String
    private var savedBody: String
    private var changedProperties: Set<String> = []
    private var revision = 0
    private var savedRevision = 0
    private var saving = false
    private var pendingSave: Task<Void, Never>?

    static let saveDelay: Duration = .milliseconds(1200)

    /// Whether the title and body can be edited. Properties always can.
    var editable: Bool { document.property != nil }

    init(document: Document, client: LibraryClient, org: String, repo: String, id: String) {
        self.document = document
        self.client = client
        self.org = org
        self.repo = repo
        self.id = id
        self.title = document.title
        self.body = document.body
        self.savedBody = document.body
        self.properties = document.properties
        self.version = document.version
    }

    /// An edit in the page.
    func update(title: String, body: String) {
        guard editable else { return }
        self.title = title
        self.body = body
        changed()
    }

    /// A tap on a property row: a checkbox flips, the others open an editor.
    func open(property id: String) {
        guard var property = properties.first(where: { $0.id == id }), property.editable else { return }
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
            ["id": $0.id, "name": $0.name, "kind": $0.kind.rawValue, "text": $0.summary,
             "tags": $0.chosen, "editable": $0.editable, "on": $0.value == .flag(true)]
        }
    }

    private func changed() {
        revision += 1
        if case .failed = state {} else { state = .pending }
        pendingSave?.cancel()
        pendingSave = Task { [weak self] in
            try? await Task.sleep(for: Self.saveDelay)
            guard !Task.isCancelled else { return }
            await self?.save()
        }
    }

    /// Saves now if anything changed since the last save.
    func save() async {
        guard !saving, revision != savedRevision else { return }
        saving = true
        state = .saving
        let sending = revision
        let text = body
        let fields = properties.filter { changedProperties.contains($0.id) }
        changedProperties = []
        do {
            version = try await client.save(
                org: org, repo: repo, id: id, title: title,
                body: document.property.flatMap { text == savedBody ? nil : ($0, text) },
                properties: fields, expectedVersion: version)
            savedBody = text
            savedRevision = sending
            saving = false
            if revision == sending {
                state = .saved
            } else {
                state = .pending
                await save()
            }
        } catch {
            saving = false
            changedProperties.formUnion(fields.map(\.id))
            state = .failed(Self.describe(error))
        }
    }

    func retry() {
        state = .pending
        Task { await save() }
    }

    static func describe(_ error: Error) -> String {
        let message = error.localizedDescription
        let lower = message.lowercased()
        if lower.contains("version") || lower.contains("conflict") {
            return "ほかの場所で更新されたため保存できませんでした。開き直してください。"
        }
        return "保存できませんでした: \(message)"
    }

    #if DEBUG
    static func sample(client: LibraryClient) -> EditorModel {
        if ProcessInfo.processInfo.environment["LIBRARY_EDITOR_SAMPLE"] == "table" { return tableSample(client: client) }
        let body = "# 見出し\n\n本文の**太字**と[リンク](https://example.com)。\n\n- 箇条書き\n- [ ] ToDo\n\n```swift\nlet x = 1\n```\n"
        return EditorModel(
            document: Document(
                title: "サンプル", body: body, format: .markdown,
                property: BodyProperty(id: "sample", valueType: "markdown"), version: ""),
            client: client, org: "sample", repo: "sample", id: "sample")
    }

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
            client: client, org: "sample", repo: "sample", id: "sample")
    }
    #endif
}
