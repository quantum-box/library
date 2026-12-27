import LibraryKit
import SwiftUI

enum Route: Hashable {
    case repo(org: String, Repo)
    case document(org: String, repo: String, DataSummary)
}

/// An organization's home (repositories) → documents → editor, as one navigation stack.
struct BrowserView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        // Below the screens, as an inset would cover a search field at the bottom.
        VStack(spacing: 0) {
            NavigationStack(path: $model.path) {
                Group {
                    if let org = model.org {
                        // Another organization starts afresh, without the last one's search.
                        HomeView(org: org).id(org.id)
                    } else {
                        FirstOrgView()
                    }
                }
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .repo(let org, let repo):
                        DocumentsView(org: org, repo: repo)
                    case .document(let org, let repo, let summary):
                        EditorView(org: org, repo: repo, summary: summary)
                    }
                }
            }
            if !model.online { OfflineBar(unsent: model.unsent.count) }
        }
        .animation(.default, value: model.online)
        // Not on the button, which goes away when the organization changes.
        .sheet(isPresented: $model.showsAccount) { AccountView() }
        .task {
            // Once the first screen had its turn.
            try? await Task.sleep(for: .seconds(1))
            EditorWebView.warmUp()
        }
    }
}

struct OfflineBar: View {
    let unsent: Int

    var body: some View {
        Label(
            unsent == 0 ? "オフラインです。前に開いた内容を表示しています" : "オフラインです。変更 \(unsent) 件は接続後に送信します",
            systemImage: "wifi.slash")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .padding(.horizontal, 12)
            .background(.bar)
    }
}

/// Loads a value for a screen and shows loading, error and empty states. What
/// the last visit left on the device shows first.
struct Loaded<Value, Content: View>: View {
    @Environment(AppModel.self) private var model
    /// Loads again when this changes.
    var revision = 0
    let load: (LibraryClient) async throws -> Value
    let isEmpty: (Value) -> Bool
    let emptyTitle: String
    let emptyImage: String
    @ViewBuilder let content: (Value) -> Content

    @State private var value: Value?
    @State private var error: String?
    @State private var loadedRevision: Int?

    var body: some View {
        Group {
            if let value {
                if isEmpty(value) {
                    // In a scroll view so pulling down reloads here too.
                    ScrollView {
                        ContentUnavailableView(emptyTitle, systemImage: emptyImage)
                            .containerRelativeFrame(.vertical)
                    }
                } else {
                    content(value)
                }
            } else if let error {
                LoadFailure(message: error) { await reload() }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // Offline, the bar below says so already.
            if value != nil, error != nil, model.online {
                StaleBar(text: "最新の内容を読み込めませんでした") { await reload() }
            }
        }
        .task(id: revision) {
            guard loadedRevision != revision else { return }
            if value == nil { value = try? await load(model.saved) }
            await reload()
        }
        .onChange(of: model.online) { if model.online { Task { await reload() } } }
        .refreshable { await reload() }
    }

    private func reload() async {
        let revision = revision
        do {
            value = try await load(model.client)
            error = nil
            loadedRevision = revision
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Says that what is on screen may be out of date.
struct StaleBar: View {
    let text: String
    let retry: () async -> Void
    @State private var working = false

    var body: some View {
        HStack {
            Label(text, systemImage: "exclamationmark.arrow.circlepath").foregroundStyle(.secondary)
            Spacer()
            Button("再読み込み") {
                working = true
                Task {
                    await retry()
                    working = false
                }
            }
            .disabled(working)
        }
        .font(.footnote)
        .padding(.vertical, 8)
        .padding(.horizontal, 16)
        .background(.bar)
    }
}

struct LoadFailure: View {
    let message: String
    let retry: () async -> Void

    var body: some View {
        ContentUnavailableView {
            Label("読み込めませんでした", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("再読み込み") { Task { await retry() } }
                .buttonStyle(.bordered)
        }
    }
}

/// Before any organization was opened on this device: starts in the first one.
struct FirstOrgView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loaded(
            load: { try await $0.organizations() },
            isEmpty: \.isEmpty,
            emptyTitle: "組織がありません",
            emptyImage: "building.2"
        ) { orgs in
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onAppear { if let first = orgs.first { model.show(first) } }
        }
        .toolbar { AccountButton() }
    }
}

/// The first letter of a name on a tile.
struct Monogram: View {
    let name: String

    var body: some View {
        Text(name.prefix(1).uppercased())
            .font(.headline)
            .foregroundStyle(.tint)
            // The tile keeps its size, so the letter does too.
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .frame(width: 34, height: 34)
            .background(.tint.opacity(0.14), in: .rect(cornerRadius: 8))
            .accessibilityHidden(true)
    }
}

/// An organization's start page: pinned and recent documents, repositories,
/// and a search over all of them.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    let org: Org

    @State private var search = ""
    @State private var creating: Creation?
    @State private var discarding: Draft?
    @State private var revision = 0

    private enum Creation: String, Identifiable {
        case document, repo
        var id: Self { self }
    }

    var body: some View {
        Loaded(
            revision: revision,
            load: { try await $0.repos(org: org.username) },
            isEmpty: { _ in false },
            emptyTitle: "", emptyImage: ""
        ) { repos in
            Group {
                if search.trimmingCharacters(in: .whitespaces).isEmpty {
                    home(repos)
                } else {
                    SearchResults(org: org.username, repos: repos, query: search.trimmingCharacters(in: .whitespaces))
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("ドキュメントを作成", systemImage: "doc.badge.plus") { creating = .document }
                            .disabled(repos.isEmpty)
                        Button("リポジトリを作成", systemImage: "folder.badge.plus") { creating = .repo }
                    } label: {
                        Label("作成", systemImage: "plus")
                    }
                    .disabled(!model.online)
                }
            }
            .sheet(item: $creating) { creation in
                switch creation {
                case .document: NewDocumentView(org: org.username, repos: repos)
                case .repo: NewRepoView(org: org.username) { revision += 1 }
                }
            }
        }
        .searchable(text: $search, prompt: "ドキュメントとリポジトリ")
        .navigationTitle(org.displayName)
        .toolbar { AccountButton() }
        .confirmationDialog(
            "この変更を破棄しますか?",
            isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } }),
            titleVisibility: .visible, presenting: discarding
        ) { draft in
            Button("破棄", role: .destructive) { model.discard(draft) }
        } message: { _ in
            Text("サーバーに送っていない変更が失われます。")
        }
    }

    private func home(_ repos: [Repo]) -> some View {
        let pinned = model.shelf.pinned.filter { $0.org == org.username }
        let recent = model.shelf.recent.filter { $0.org == org.username }.prefix(5)
        let first = repos.filter { model.shelf.isPinned(org: org.username, repo: $0.username) }
        let rest = repos.filter { !model.shelf.isPinned(org: org.username, repo: $0.username) }
        return List {
            let unsent = model.unsent.filter { $0.org == org.username }
            if !unsent.isEmpty {
                Section("未送信の変更") {
                    ForEach(unsent) { draft in
                        NavigationLink(value: Route.document(
                            org: draft.org, repo: draft.repo, DataSummary(id: draft.record, title: draft.title))
                        ) {
                            DocumentRow(
                                title: DataSummary(id: draft.record, title: draft.title).displayTitle,
                                detail: model.online ? "開いて確認してください" : "接続したら送信します", symbol: "exclamationmark.icloud")
                        }
                        .swipeActions(edge: .trailing) {
                            Button("破棄", systemImage: "trash") { discarding = draft }.tint(.red)
                        }
                    }
                }
            }
            if !pinned.isEmpty { Section("ピン留め") { ForEach(pinned) { shelfRow($0, repos) } } }
            if !recent.isEmpty { Section("最近開いたドキュメント") { ForEach(recent) { shelfRow($0, repos, recent: true) } } }
            Section("リポジトリ") {
                if repos.isEmpty {
                    Button("最初のリポジトリを作成", systemImage: "folder.badge.plus") { creating = .repo }
                }
                ForEach(first + rest) { repo in
                    NavigationLink(value: Route.repo(org: org.username, repo)) {
                        RepoRow(repo: repo, pinned: model.shelf.isPinned(org: org.username, repo: repo.username))
                    }
                    .swipeActions(edge: .leading) { pinButton(repo) }
                    .contextMenu { pinButton(repo) }
                }
            }
        }
    }

    private func shelfRow(_ entry: Shelf.Entry, _ repos: [Repo], recent: Bool = false) -> some View {
        NavigationLink(value: Route.document(org: entry.org, repo: entry.repo, entry.document)) {
            DocumentRow(
                title: entry.document.displayTitle,
                detail: repos.first { $0.username == entry.repo }?.displayName ?? entry.repo)
        }
        .swipeActions(edge: .trailing) {
            if recent {
                Button("履歴から消す", systemImage: "eye.slash") { model.shelf.forget(entry) }
            }
        }
        .swipeActions(edge: .leading) { PinButton(org: entry.org, repo: entry.repo, document: entry.document) }
        .contextMenu {
            PinButton(org: entry.org, repo: entry.repo, document: entry.document)
            if recent {
                Button("履歴から消す", systemImage: "eye.slash") { model.shelf.forget(entry) }
            }
        }
    }

    private func pinButton(_ repo: Repo) -> some View {
        let pinned = model.shelf.isPinned(org: org.username, repo: repo.username)
        return Button(pinned ? "ピン留めを外す" : "ピン留め", systemImage: pinned ? "pin.slash" : "pin") {
            withAnimation { model.shelf.togglePin(org: org.username, repo: repo.username) }
        }
        .tint(.orange)
    }
}

struct RepoRow: View {
    let repo: Repo
    var pinned = false

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "folder.fill")
                .foregroundStyle(.tint)
                .frame(minWidth: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(repo.displayName)
                    if !repo.isPublic {
                        Image(systemName: "lock.fill")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel("非公開")
                    }
                    if pinned {
                        Image(systemName: "pin.fill")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                            .accessibilityLabel("ピン留め済み")
                    }
                }
                if let description = repo.description, !description.isEmpty {
                    Text(description)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
        }
    }
}

struct DocumentRow: View {
    let title: String
    var detail: String?
    var symbol = "doc.text"

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .foregroundStyle(.secondary)
                .frame(minWidth: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).lineLimit(2)
                if let detail {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
    }
}

struct PinButton: View {
    @Environment(AppModel.self) private var model
    let org: String
    let repo: String
    let document: DataSummary

    var body: some View {
        let pinned = model.shelf.isPinned(org: org, repo: repo, id: document.id)
        Button(pinned ? "ピン留めを外す" : "ピン留め", systemImage: pinned ? "pin.slash" : "pin") {
            withAnimation { model.shelf.togglePin(org: org, repo: repo, document) }
        }
        .tint(.orange)
    }
}

/// Titles across the organization. Reads every repository's list the first
/// time and shows matches as they arrive.
struct SearchResults: View {
    @Environment(AppModel.self) private var model
    let org: String
    let repos: [Repo]
    let query: String

    var body: some View {
        let lists = repos.map { ($0, model.list(org: org, repo: $0.username)) }
        let matchingRepos = repos.filter {
            $0.displayName.localizedStandardContains(query) || $0.username.localizedStandardContains(query)
        }
        let found = lists.map { repo, list in (repo, list.items.filter { $0.title.localizedStandardContains(query) }) }
            .filter { !$0.1.isEmpty }
        let left = lists.filter { !$0.1.complete && $0.1.error == nil }.count
        let failed = lists.filter { !$0.1.complete && $0.1.error != nil }.count
        List {
            if left > 0 {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("\(repos.count - left) / \(repos.count) リポジトリを検索済み")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            if failed > 0 {
                HStack {
                    Text("\(failed) 件のリポジトリは最後まで検索できませんでした")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("再試行") { Task { await readAll() } }.font(.footnote)
                }
            }
            if !matchingRepos.isEmpty {
                Section("リポジトリ") {
                    ForEach(matchingRepos) { repo in
                        NavigationLink(value: Route.repo(org: org, repo)) { RepoRow(repo: repo) }
                    }
                }
            }
            ForEach(found, id: \.0.id) { repo, items in
                Section(repo.displayName) {
                    ForEach(items.prefix(20)) { item in
                        NavigationLink(value: Route.document(org: org, repo: repo.username, item)) {
                            DocumentRow(title: item.displayTitle)
                        }
                    }
                    if items.count > 20 {
                        NavigationLink("他 \(items.count - 20) 件はリポジトリで検索", value: Route.repo(org: org, repo))
                            .font(.footnote)
                    }
                }
            }
        }
        .overlay {
            if left == 0, failed == 0, matchingRepos.isEmpty, found.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .task { await readAll() }
    }

    /// Four repositories at a time, to go easy on the server.
    private func readAll() async {
        let lists = repos.map { model.list(org: org, repo: $0.username) }.filter { !$0.complete }
        await withTaskGroup(of: Void.self) { group in
            for (index, list) in lists.enumerated() {
                if index >= 4 { await group.next() }
                group.addTask {
                    await list.start()
                    await list.loadAll()
                }
            }
        }
    }
}
