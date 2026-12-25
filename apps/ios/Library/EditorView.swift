import LibraryKit
import SwiftUI

/// The document screen: loads the record, then opens it in the block editor.
struct EditorView: View {
    @Environment(AppModel.self) private var app
    let org: String
    let repo: String
    let summary: DataSummary

    @State private var editor: EditorModel?
    @State private var error: String?

    var body: some View {
        Group {
            if let editor {
                BlockEditor(editor: editor)
            } else if let error {
                ContentUnavailableView {
                    Label("読み込めませんでした", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("再読み込み") { Task { await load() } }
                        .buttonStyle(.bordered)
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task { if editor == nil { await load() } }
        .onDisappear {
            // Leaving before the delayed save ran: save what is there now.
            if let editor { Task { await editor.save() } }
        }
    }

    private func load() async {
        do {
            let client = app.client
            let document = try await client.document(org: org, repo: repo, id: summary.id)
            editor = EditorModel(document: document, client: client, org: org, repo: repo, id: summary.id)
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct BlockEditor: View {
    @Bindable var editor: EditorModel

    var body: some View {
        BlockWebView(editor: editor)
            .ignoresSafeArea(.container, edges: .bottom)
            .sheet(item: $editor.sheet) { sheet in
                PageSheetView(sheet: sheet) { editor.run("choose", $0) }
            }
            .sheet(item: $editor.editing) { property in
                PropertyEditor(property: property) { editor.set($0) }
            }
            .alert("リンク", isPresented: Binding(
                get: { editor.linkDraft != nil },
                set: { if !$0 { editor.linkDraft = nil } }
            )) {
                TextField("https://", text: Binding(
                    get: { editor.linkDraft ?? "" }, set: { editor.linkDraft = $0 }))
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("設定") { setLink(editor.linkDraft ?? "") }
                if !editor.selectedLink.isEmpty {
                    Button("リンクを外す", role: .destructive) { setLink("") }
                }
                Button("キャンセル", role: .cancel) {}
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if editor.editable || editor.state != .saved {
                        SaveStatus(editor: editor)
                    } else {
                        Text("本文は閲覧のみ")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
    }
}

private extension BlockEditor {
    func setLink(_ text: String) {
        var address = text.trimmingCharacters(in: .whitespaces)
        if !address.isEmpty, URL(string: address)?.scheme == nil { address = "https://" + address }
        editor.run("link", address)
    }
}

struct SaveStatus: View {
    let editor: EditorModel

    var body: some View {
        switch editor.state {
        case .saved:
            Label("保存済み", systemImage: "checkmark.circle")
                .labelStyle(.iconOnly)
                .foregroundStyle(.secondary)
                .accessibilityLabel("保存済み")
        case .pending, .saving:
            ProgressView()
                .accessibilityLabel("保存中")
        case .failed(let message):
            Menu {
                Text(message)
                Button("もう一度保存", systemImage: "arrow.clockwise") { editor.retry() }
            } label: {
                Image(systemName: "exclamationmark.icloud")
                    .foregroundStyle(.red)
            }
        }
    }
}

/// The toolbar above the keyboard. It follows the cursor: styles for selected
/// text, rows and columns inside a table, otherwise the block's kind.
struct FormatBar: View {
    let editor: EditorModel

    private typealias Action = (label: String, symbol: String, command: String, argument: String?)

    private var actions: [Action] {
        switch editor.mode {
        case .text: Self.blockActions
        case .selection: Self.styleActions
        case .table: Self.tableActions
        }
    }

    private static let styleActions: [Action] = [
        ("太字", "bold", "style", "bold"),
        ("斜体", "italic", "style", "italic"),
        ("下線", "underline", "style", "underline"),
        ("取り消し線", "strikethrough", "style", "strike"),
        ("インラインコード", "chevron.left.forwardslash.chevron.right", "style", "code"),
        ("リンク", "link", "link", nil),
        ("元に戻す", "arrow.uturn.backward", "undo", nil),
        ("やり直す", "arrow.uturn.forward", "redo", nil),
    ]

    private static let tableActions: [Action] = [
        ("前のセル", "arrow.left.to.line", "cell", "previous"),
        ("次のセル", "arrow.right.to.line", "cell", "next"),
        ("上に行を追加", "arrow.up.square", "row", "above"),
        ("下に行を追加", "arrow.down.square", "row", "below"),
        ("左に列を追加", "arrow.left.square", "column", "left"),
        ("右に列を追加", "arrow.right.square", "column", "right"),
        ("元に戻す", "arrow.uturn.backward", "undo", nil),
        ("やり直す", "arrow.uturn.forward", "redo", nil),
    ]

    private static let blockActions: [Action] = [
        ("ブロックを追加", "plus", "slash", nil),
        ("テキスト", "text.alignleft", "type", "paragraph"),
        ("見出し1", "textformat.size.larger", "type", "heading:1"),
        ("見出し2", "textformat.size", "type", "heading:2"),
        ("箇条書き", "list.bullet", "type", "bulletListItem"),
        ("番号付き", "list.number", "type", "numberedListItem"),
        ("ToDo", "checklist", "type", "checkListItem"),
        ("引用", "text.quote", "type", "quote"),
        ("コード", "chevron.left.forwardslash.chevron.right", "type", "codeBlock"),
        ("インデントを戻す", "decrease.indent", "outdent", nil),
        ("インデント", "increase.indent", "indent", nil),
        ("上へ移動", "arrow.up", "up", nil),
        ("下へ移動", "arrow.down", "down", nil),
        ("元に戻す", "arrow.uturn.backward", "undo", nil),
        ("やり直す", "arrow.uturn.forward", "redo", nil),
        ("ブロックを削除", "trash", "delete", nil),
    ]

    var body: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(actions, id: \.label) { action in
                        Button {
                            if action.command == "link" {
                                editor.linkDraft = editor.selectedLink
                            } else {
                                editor.run(action.command, action.argument)
                            }
                        } label: {
                            Image(systemName: action.symbol)
                                .frame(width: 36, height: 34)
                                .background(
                                    isOn(action) ? AnyShapeStyle(.tint.opacity(0.18)) : AnyShapeStyle(.clear),
                                    in: .rect(cornerRadius: 8))
                        }
                        .accessibilityLabel(action.label)
                    }
                }
                .padding(.horizontal, 10)
            }
            Divider().frame(height: 22)
            Button {
                editor.run("blur", nil)
            } label: {
                Image(systemName: "keyboard.chevron.compact.down").frame(width: 44, height: 34)
            }
            .accessibilityLabel("キーボードを閉じる")
        }
        .frame(maxHeight: .infinity)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }

    private func isOn(_ action: Action) -> Bool {
        action.command == "style" && editor.styles.contains(action.argument ?? "")
            || action.command == "link" && !editor.selectedLink.isEmpty
    }
}
