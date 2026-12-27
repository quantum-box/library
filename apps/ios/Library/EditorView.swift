import LibraryKit
import PhotosUI
import SwiftUI

/// The document screen: loads the record, then opens it in the block editor.
struct EditorView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let org: String
    let repo: String
    let summary: DataSummary

    @State private var editor: EditorModel?
    @State private var error: String?
    /// An edit left on the device for a document that cannot be opened.
    @State private var stranded: Draft?
    /// The document came from the device, so the server may have a newer one.
    @State private var fromDevice = false
    /// The body was changed elsewhere while the keyboard was up here.
    @State private var outdated = false
    @State private var typing = false
    @State private var panel: Panel?
    @State private var deleting = false
    @State private var resolving = false

    private enum Panel: String, Identifiable {
        case links, history, publicLinks, properties
        var id: Self { self }
    }

    /// The body is a page of its own, without the title and properties above it.
    private var isArtifact: Bool { editor?.document.format == .html }

    private var record: String { Draft.id(org: org, repo: repo, record: summary.id) }

    var body: some View {
        Group {
            if let editor {
                BlockEditor(editor: editor)
                    // The page belongs to one model.
                    .id(ObjectIdentifier(editor))
                    .safeAreaInset(edge: .top, spacing: 0) {
                        // Offline, the bar below says so already.
                        if fromDevice, app.online {
                            StaleBar(text: "前に開いた内容を表示しています") { await load() }
                        } else if outdated {
                            StaleBar(text: "ほかの場所で更新されました") { await load() }
                        }
                    }
            } else if let error, let stranded {
                StrandedEdit(message: error, draft: stranded) { await load() } discard: {
                    app.discard(stranded)
                    dismiss()
                }
            } else if let error {
                LoadFailure(message: error) { await load() }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(isArtifact ? editor?.title ?? "" : "")
        .navigationBarTitleDisplayMode(.inline)
        // Leaving would drop the photo on its way.
        .navigationBarBackButtonHidden(editor?.uploading ?? false)
        .toolbar {
            if let editor {
                if editor.uploading {
                    ToolbarItem(placement: .topBarLeading) { Button("画像を中止") { editor.cancelUpload() } }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    LivePeers(names: editor.live?.peers ?? [])
                    status(editor)
                    if isArtifact, !editor.properties.isEmpty {
                        Button("プロパティ", systemImage: "list.bullet.rectangle") { panel = .properties }
                    }
                    menu(editor)
                }
            }
        }
        .onAppear { app.opened(record) }
        .task { if editor == nil { await load() } }
        .onDisappear {
            // Leaving before the delayed save ran: save what is there now.
            let (app, editor, record) = (app, editor, record)
            inBackground {
                await editor?.flush()
                app.closed(record)
            }
        }
        .onChange(of: phase) {
            if phase == .active, fromDevice { Task { await load(quietly: true) } }
        }
        .onChange(of: app.online) {
            guard app.online else { return }
            Task {
                if let editor, editor.hasUnsavedEdits {
                    await editor.flush()
                } else if editor == nil || fromDevice {
                    await load(quietly: true)
                }
            }
        }
        .task(id: Watch(on: app.active && app.online, editor: editor.map(ObjectIdentifier.init))) {
            guard app.active, app.online, editor != nil else { return }
            await app.follow(org: org, repo: repo, since: nil) { _ in try await refresh() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in typing = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in typing = false }
        .onChange(of: editor?.state) { if editor?.state == .conflict { resolving = true } }
        .sheet(item: $panel) { panel in
            switch panel {
            case .properties: if let editor { PropertyList(editor: editor) }
            case .links: LinksView(org: org, repo: repo, id: summary.id)
            case .history: HistoryView(org: org, repo: repo, id: summary.id) { await load() }
            case .publicLinks: PublicLinksView(org: org, repo: repo, id: summary.id, url: editor?.document.url)
            }
        }
        .confirmationDialog("このドキュメントを削除しますか?", isPresented: $deleting, titleVisibility: .visible) {
            Button("削除", role: .destructive) { delete() }
        } message: {
            Text("この操作は取り消せません。")
        }
        .alert("ほかの場所で更新されています", isPresented: $resolving) {
            Button("自分の変更で上書き") { Task { await load(.mine) } }
            Button("最新を読み込む", role: .destructive) { Task { await load(.theirs) } }
            Button("あとで決める", role: .cancel) {}
        } message: {
            Text("このドキュメントは、開いたあとに別の場所で変更されました。上書きしても、この端末で変えていない項目は最新のまま残ります。最新を読み込むと、この端末での変更は失われます。")
        }
    }

    @ViewBuilder private func status(_ editor: EditorModel) -> some View {
        if editor.uploading {
            ProgressView().accessibilityLabel("画像を追加中")
        } else if editor.editable || editor.state != .saved || isArtifact {
            SaveStatus(editor: editor) { resolving = true }
        } else {
            Text("本文は閲覧のみ")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private func menu(_ editor: EditorModel) -> some View {
        Menu {
            Section {
                PinButton(org: org, repo: repo, document: current(editor))
                if editor.editable {
                    Button("写真を追加", systemImage: "photo") { editor.pickingImage = true }
                        .disabled(!app.online || editor.uploading)
                }
            }
            Section {
                if let url = editor.document.url {
                    ShareLink("リンクを共有", item: url)
                    Button("リンクをコピー", systemImage: "doc.on.doc") {
                        UIPasteboard.general.url = url
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    }
                }
                Button("公開リンク", systemImage: "globe") { panel = .publicLinks }
            }
            Section {
                Button("リンクしているページ", systemImage: "link") { panel = .links }
                Button("変更履歴", systemImage: "clock.arrow.circlepath") {
                    Task {
                        // Restoring compares with what the server holds.
                        await editor.flush()
                        if editor.hasUnsavedEdits {
                            editor.notice = "未保存の変更があるため、変更履歴を開けません。"
                        } else {
                            panel = .history
                        }
                    }
                }
            }
            Section {
                Button("削除", systemImage: "trash", role: .destructive) { deleting = true }
                    .disabled(!app.online)
            }
        } label: {
            Label("その他", systemImage: "ellipsis.circle")
        }
    }

    private func current(_ editor: EditorModel) -> DataSummary {
        DataSummary(id: summary.id, title: editor.title, url: editor.document.url?.absoluteString)
    }

    private struct Watch: Equatable {
        let on: Bool
        let editor: ObjectIdentifier?
    }

    /// The repository changed: brings this document up to date without
    /// disturbing whoever is typing in it.
    private func refresh() async throws {
        guard let editor, !fromDevice else { return }
        // An edit on its way finds out by itself; look again once it is saved.
        while !editor.settled || editor.editing != nil { try await Task.sleep(for: .seconds(1)) }
        let revision = editor.revision
        let latest = try await app.client.document(org: org, repo: repo, id: summary.id)
        guard self.editor === editor, editor.revision == revision else { throw CancellationError() }
        if editor.merge(latest) {
            outdated = false
            await nameLinks(editor, client: app.client)
        } else if typing {
            outdated = true
        } else {
            await load(quietly: true)
        }
    }

    /// Which edit stays when the document is read again.
    private enum Keep { case unsaved, mine, theirs }

    private func load(_ keep: Keep = .unsaved, quietly: Bool = false) async {
        let old = editor
        let revision = old?.revision
        await app.draftsSettled()
        let client = app.client
        do {
            let document: LibraryKit.Document
            var cached = false
            do {
                document = try await client.document(org: org, repo: repo, id: summary.id)
            } catch let error as LibraryError where error.kind == .offline && old == nil {
                document = try await app.saved.document(org: org, repo: repo, id: summary.id)
                cached = true
            }
            // Another load was faster.
            guard editor === old else { return }
            var draft = app.drafts.draft(org: org, repo: repo, record: summary.id)
            if let old {
                // The old page stayed in use during the read.
                switch keep {
                case .unsaved:
                    let wasFromDevice = fromDevice
                    if document.version == old.version { fromDevice = false }
                    guard old.settled, old.revision == revision else {
                        Task { await old.flush() }
                        return
                    }
                    // One opened offline starts over, to be edited together again.
                    if document.version == old.version, !wasFromDevice || typing { return }
                    old.finish()
                case .mine:
                    draft = old.handOver(to: document)
                case .theirs:
                    old.finish()
                    app.drafts.removeDraft(org: org, repo: repo, record: summary.id)
                    draft = nil
                }
            }
            let editor = EditorModel(
                document: document, draft: draft, client: client, drafts: app.drafts,
                org: org, repo: repo, id: summary.id,
                live: cached ? nil : app.liveAccess(org: org, repo: repo, id: summary.id, document: document))
            editor.openPage = { [weak app] page in app?.open(page) }
            editor.renamed = { [weak app, org, repo, id = summary.id] title in
                app?.renamed(org: org, repo: repo, id: id, title: title)
            }
            app.register(editor, for: record)
            self.editor = editor
            fromDevice = cached
            outdated = false
            (error, stranded) = (nil, nil)
            app.shelf.opened(org: org, repo: repo, current(editor))
            app.renamed(org: org, repo: repo, id: summary.id, title: editor.title)
            // On its own, so that leaving the screen does not cancel the request.
            if editor.hasUnsavedEdits { Task { await editor.save() } }
            await nameLinks(editor, client: client)
        } catch is CancellationError {
        } catch {
            if let old {
                if !quietly { old.notice = error.localizedDescription }
            } else {
                stranded = app.drafts.draft(org: org, repo: repo, record: summary.id)
                self.error = error.localizedDescription
            }
        }
    }

    /// Relations hold only IDs; their titles come from a second, slower read.
    private func nameLinks(_ editor: EditorModel, client: LibraryClient) async {
        let linked = editor.properties.contains {
            guard [.relation, .parent].contains($0.kind), case .list = $0.value else { return false }
            return true
        }
        guard linked, let links = try? await client.links(org: org, repo: repo, id: summary.id) else { return }
        editor.setLinkedTitles(links)
    }

    private func delete() {
        guard let editor else { return }
        Task {
            do {
                try await app.delete(org: org, repo: repo, id: summary.id)
                // Nothing is left to save on the way out.
                editor.finish()
                self.editor = nil
                dismiss()
            } catch {
                editor.notice = "削除できませんでした。\(error.localizedDescription)"
            }
        }
    }
}

/// The document cannot be opened, but an edit of it is still on the device.
private struct StrandedEdit: View {
    let message: String
    let draft: Draft
    let retry: () async -> Void
    let discard: () -> Void
    @State private var asking = false
    @State private var copied = false

    var body: some View {
        List {
            Section {
                Label(message, systemImage: "exclamationmark.triangle")
                Button("再読み込み") { Task { await retry() } }
            } header: {
                Text("読み込めませんでした")
            }
            Section {
                Text(draft.plainText).textSelection(.enabled)
                Button(copied ? "コピーしました" : "コピー", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = draft.plainText
                    copied = true
                }
                Button("変更を破棄", systemImage: "trash", role: .destructive) { asking = true }
            } header: {
                Text("未送信の変更")
            } footer: {
                Text("この変更は端末にだけ残っています。")
            }
        }
        .confirmationDialog("この変更を破棄しますか?", isPresented: $asking, titleVisibility: .visible) {
            Button("破棄", role: .destructive, action: discard)
        } message: {
            Text("サーバーに送っていない変更が失われます。")
        }
    }
}

struct BlockEditor: View {
    @Bindable var editor: EditorModel
    @State private var photo: PhotosPickerItem?
    @Environment(\.scenePhase) private var phase

    @ViewBuilder private var page: some View {
        if editor.document.format != .html {
            BlockWebView(editor: editor).editsProperties(of: editor)
        } else if editor.body.allSatisfy(\.isWhitespace) {
            ContentUnavailableView(
                "HTML がまだありません", systemImage: "chevron.left.forwardslash.chevron.right",
                description: Text("PC 版で HTML を書くと、ここに表示されます。"))
                .onAppear { editor.shown = true }
        } else {
            ArtifactView(source: editor.body, shown: { editor.shown = true }, openPage: editor.openPage)
        }
    }

    var body: some View {
        page
            .onChange(of: phase) {
                switch phase {
                case .background: inBackground { await editor.suspend() }
                case .active: Task { await editor.resume() }
                default: break
                }
            }
            #if DEBUG
            .toolbar {
                if editor === EditorModel.liveSample {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        LivePeers(names: editor.live?.peers ?? [])
                        SaveStatus(editor: editor) {}
                    }
                }
            }
            #endif
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay { if !editor.shown { ProgressView() } }
            .sheet(item: $editor.sheet) { sheet in
                PageSheetView(sheet: sheet) { editor.run("choose", $0) }
            }
            .photosPicker(isPresented: $editor.pickingImage, selection: $photo, matching: .images)
            .onChange(of: photo) {
                guard let photo else { return }
                self.photo = nil
                editor.insert { try await photo.loadTransferable(type: Data.self) }
            }
            .alert(editor.notice ?? "", isPresented: Binding(
                get: { editor.notice != nil }, set: { if !$0 { editor.notice = nil } })) {}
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
    }
}

private extension BlockEditor {
    func setLink(_ text: String) {
        var address = text.trimmingCharacters(in: .whitespaces)
        guard address != editor.selectedLink else { return }
        // The web client links its own pages as `/org/repo/data/id`.
        let isPath = address.hasPrefix("/") && !address.hasPrefix("//")
        if !address.isEmpty, !isPath, URL(string: address)?.scheme == nil { address = "https://" + address }
        editor.run("link", address)
    }
}

struct SaveStatus: View {
    let editor: EditorModel
    let resolve: () -> Void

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
        case .offline:
            Menu {
                Text("この端末に保存しました。接続したら送信します。")
                Button("今すぐ送信", systemImage: "arrow.clockwise") { editor.retry() }
            } label: {
                Image(systemName: "icloud.slash").foregroundStyle(.secondary)
            }
            .accessibilityLabel("未送信の変更があります")
        case .conflict:
            Button("更新の競合", systemImage: "exclamationmark.triangle.fill", action: resolve)
                .labelStyle(.iconOnly)
                .tint(.orange)
        case .failed(let message):
            Menu {
                Text(message)
                Button("もう一度保存", systemImage: "arrow.clockwise") { editor.retry() }
            } label: {
                Image(systemName: "exclamationmark.icloud")
                    .foregroundStyle(.red)
            }
            .accessibilityLabel("保存できませんでした")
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
        ("写真を追加", "photo", "photo", nil),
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
                            if action.command == "photo" {
                                editor.pickingImage = true
                            } else if action.command == "link" {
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
