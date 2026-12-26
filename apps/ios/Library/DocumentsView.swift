import LibraryKit
import SwiftUI

struct DocumentsView: View {
    @Environment(AppModel.self) private var model
    let org: String
    let repo: Repo

    @State private var search = ""
    @State private var creating = false
    @State private var deleting: DataSummary?
    @State private var failure: String?

    var body: some View {
        let list = model.list(org: org, repo: repo.username)
        let board = model.board(org: org, repo: repo.username)
        let query = search.trimmingCharacters(in: .whitespaces)
        let layout = board.layout
        let isBoard = layout == .board
        let showsRecords = isBoard || layout == .records
        let items = query.isEmpty ? list.items : list.items.filter { $0.title.localizedStandardContains(query) }
        Group {
            if showsRecords {
                BoardView(board: board, query: query) { deleting = $0 }
            } else if list.items.isEmpty, let error = list.error {
                LoadFailure(message: error) { await list.refresh() }
            } else if list.total == nil || layout == .unknown {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                documents(items, list, query)
                    .safeAreaInset(edge: .top, spacing: 0) {
                        if board.hasViews {
                            HStack { ViewChip(board: board) }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 8)
                        }
                    }
            }
        }
        .searchable(text: $search, prompt: isBoard ? "カードを検索" : showsRecords ? "ドキュメントを検索" : "タイトルで検索")
        .navigationTitle(repo.displayName)
        // The cards need the height.
        .navigationBarTitleDisplayMode(showsRecords ? .inline : .automatic)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    ViewPicker(board: board)
                    if showsRecords { Section { BoardOptions(board: board) } }
                } label: {
                    Label("表示", systemImage: isBoard ? "rectangle.split.3x1" : board.view?.symbol ?? "list.bullet")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("ドキュメントを作成", systemImage: "plus") { creating = true }
                    .disabled(!model.online)
            }
        }
        .sheet(isPresented: $creating) { NewDocumentView(org: org, repos: [repo]) }
        .task(id: "\(showsRecords) \(model.active && model.online)") {
            guard !showsRecords, model.active else { return }
            await board.followViews()
        }
        .task(id: "\(showsRecords) \(model.active && model.online)") {
            guard !showsRecords else { return }
            if model.active { await list.follow() } else { await list.start() }
        }
        .task(id: "\(showsRecords) \(query.isEmpty)") { if !showsRecords, !query.isEmpty { await list.loadAll() } }
        .onChange(of: model.online) { if model.online, !showsRecords { Task { await refresh(list, query) } } }
        .confirmationDialog(
            "「\(deleting?.displayTitle ?? "")」を削除しますか?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible, presenting: deleting
        ) { item in
            Button("削除", role: .destructive) { delete(item) }
        } message: { _ in
            Text("この操作は取り消せません。")
        }
        .alert("削除できませんでした", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
        } message: {
            Text(failure ?? "")
        }
    }

    private func documents(_ items: [DataSummary], _ list: DocumentList, _ query: String) -> some View {
        List {
            Section {
                ForEach(items) { item in
                    NavigationLink(value: Route.document(org: org, repo: repo.username, item)) {
                        DocumentRow(title: item.displayTitle)
                    }
                    .swipeActions(edge: .trailing) {
                        // Without the destructive role, which would drop the row before the answer.
                        Button("削除", systemImage: "trash") { deleting = item }
                            .tint(.red)
                            .disabled(!model.online)
                    }
                    .swipeActions(edge: .leading) { PinButton(org: org, repo: repo.username, document: item) }
                    .contextMenu {
                        PinButton(org: org, repo: repo.username, document: item)
                        if let url = item.url.flatMap(URL.init(string:)) {
                            ShareLink("リンクを共有", item: url)
                        }
                        Button("削除", systemImage: "trash", role: .destructive) { deleting = item }
                            .disabled(!model.online)
                    }
                }
                if query.isEmpty { MoreRow(list: list) }
            } footer: {
                footer(list, query, found: items.count)
            }
        }
        .overlay {
            if query.isEmpty, items.isEmpty {
                ContentUnavailableView {
                    Label("ドキュメントがありません", systemImage: "doc.text")
                } actions: {
                    Button("ドキュメントを作成") { creating = true }
                        .buttonStyle(.borderedProminent)
                        .disabled(!model.online)
                }
            } else if items.isEmpty, list.complete {
                ContentUnavailableView.search(text: query)
            }
        }
        .refreshable { await refresh(list, query) }
    }

    private func refresh(_ list: DocumentList, _ query: String) async {
        await list.refresh()
        // A search covers every page.
        if !query.isEmpty { await list.loadAll() }
    }

    @ViewBuilder private func footer(_ list: DocumentList, _ query: String, found: Int) -> some View {
        if let error = list.error {
            HStack {
                Text(error)
                Spacer()
                Button("再試行") { Task { query.isEmpty ? await list.loadMore() : await list.loadAll() } }
                    .font(.footnote)
            }
        } else if list.loading, !query.isEmpty {
            HStack(spacing: 8) {
                ProgressView()
                Text("\(list.items.count) / \(list.total ?? 0) 件を検索済み")
            }
            .frame(maxWidth: .infinity)
        } else if found > 0 {
            Text(query.isEmpty ? "\(list.total ?? 0) 件のドキュメント" : "\(found) 件見つかりました")
        }
    }

    private func delete(_ item: DataSummary) {
        Task {
            do {
                try await model.delete(org: org, repo: repo.username, id: item.id)
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}

/// Reads the next page whenever the end of the list is in sight.
struct MoreRow: View {
    let list: DocumentList

    var body: some View {
        if !list.complete, list.error == nil {
            ProgressView()
                .frame(maxWidth: .infinity)
                .task(id: "\(list.items.count) \(list.loading)") { await list.loadMore() }
        }
    }
}

/// Asks for a title, and for the repository when there is a choice.
struct NewDocumentView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    let repos: [Repo]

    @AppStorage("newDocumentRepo") private var lastRepo = ""
    @State private var repo = ""
    @State private var title = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("タイトル", text: $title)
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit { create() }
                    if repos.count > 1 {
                        Picker("リポジトリ", selection: $repo) {
                            ForEach(repos) { Text($0.displayName).tag($0.username) }
                        }
                        .pickerStyle(.navigationLink)
                    }
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("ドキュメントを作成")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("作成") { create() } }
                }
            }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled(saving)
        .onAppear {
            guard repo.isEmpty else { return }
            repo = repos.first { $0.username == lastRepo }?.username ?? repos.first?.username ?? ""
            focused = true
        }
    }

    private func create() {
        guard !saving, !repo.isEmpty else { return }
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                let document = try await model.client.createDocument(org: org, repo: repo, title: title)
                lastRepo = repo
                model.list(org: org, repo: repo).insert(document)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss()
                model.path.append(.document(org: org, repo: repo, document))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct NewRepoView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    let created: () -> Void

    @State private var name = ""
    @State private var username = ""
    @State private var description = ""
    @State private var isPublic = false
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名前", text: $name)
                        .focused($focused)
                        .onChange(of: name) { old, new in
                            // The address follows the name until it is typed itself.
                            if username == LibraryClient.address(from: old) {
                                username = LibraryClient.address(from: new)
                            }
                        }
                    TextField("URL に使う名前(半角英数字)", text: $username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                    TextField("説明(任意)", text: $description, axis: .vertical)
                } footer: {
                    if !username.isEmpty, let problem = LibraryClient.addressProblem(username) {
                        Text("URL に使う名前: \(problem)").foregroundStyle(.red)
                    } else {
                        Text("\(PageAddress.webHost)/\(org)/\(username.isEmpty ? "…" : username)")
                    }
                }
                Section {
                    Toggle("誰でも見られるようにする", isOn: $isPublic)
                } footer: {
                    if let error {
                        Text(error).foregroundStyle(.red)
                    } else {
                        Text(isPublic ? "ログインしていない人も閲覧できます。" : "組織のメンバーだけが閲覧できます。")
                    }
                }
            }
            .navigationTitle("リポジトリを作成")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("作成") { create() }
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty
                                || LibraryClient.addressProblem(username) != nil)
                    }
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .onAppear { focused = true }
    }

    private func create() {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                let repo = try await model.client.createRepo(
                    org: org, name: name.trimmingCharacters(in: .whitespaces), username: username,
                    description: description.trimmingCharacters(in: .whitespacesAndNewlines), isPublic: isPublic)
                created()
                dismiss()
                model.path.append(.repo(org: org, repo))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
