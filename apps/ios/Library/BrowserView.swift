import LibraryKit
import SwiftUI

enum Route: Hashable {
    case org(Org)
    case repo(org: String, Repo)
    case document(org: String, repo: String, DataSummary)
}

/// The organization opened last, so the next launch starts in it.
enum LastOrg {
    private static let key = "lastOrg"

    static func load() -> Org? {
        UserDefaults.standard.data(forKey: key)
            .flatMap { try? JSONDecoder().decode(Org.self, from: $0) }
    }

    static func save(_ org: Org) {
        UserDefaults.standard.set(try? JSONEncoder().encode(org), forKey: key)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}

/// Organizations → repositories → documents → editor, as one navigation stack.
struct BrowserView: View {
    // The organization list stays underneath: going back is how to switch.
    @State private var path: [Route] = LastOrg.load().map { [.org($0)] } ?? []

    var body: some View {
        NavigationStack(path: $path) {
            OrganizationsView()
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .org(let org):
                        ReposView(org: org)
                    case .repo(let org, let repo):
                        DocumentsView(org: org, repo: repo)
                    case .document(let org, let repo, let summary):
                        EditorView(org: org, repo: repo, summary: summary)
                    }
                }
        }
    }
}

/// Loads a value for a screen and shows loading, error and empty states.
struct Loaded<Value, Content: View>: View {
    let load: () async throws -> Value
    let isEmpty: (Value) -> Bool
    let emptyTitle: String
    let emptyImage: String
    @ViewBuilder let content: (Value) -> Content

    @State private var value: Value?
    @State private var error: String?

    var body: some View {
        Group {
            if let value {
                if isEmpty(value) {
                    ContentUnavailableView(emptyTitle, systemImage: emptyImage)
                } else {
                    content(value)
                }
            } else if let error {
                ContentUnavailableView {
                    Label("読み込めませんでした", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(error)
                } actions: {
                    Button("再読み込み") { Task { await reload() } }
                        .buttonStyle(.bordered)
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { if value == nil { await reload() } }
        .refreshable { await reload() }
    }

    private func reload() async {
        do {
            value = try await load()
            error = nil
        } catch is CancellationError {
        } catch {
            if value == nil { self.error = error.localizedDescription }
        }
    }
}

struct OrganizationsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loaded(
            load: { try await model.client.organizations() },
            isEmpty: \.isEmpty,
            emptyTitle: "組織がありません",
            emptyImage: "building.2"
        ) { orgs in
            List(orgs) { org in
                NavigationLink(value: Route.org(org)) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(org.displayName)
                        if org.displayName != org.username {
                            Text(org.username)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("組織")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("ログアウト", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        Task { await model.signOut() }
                    }
                } label: {
                    Image(systemName: "person.crop.circle")
                }
            }
        }
    }
}

struct ReposView: View {
    @Environment(AppModel.self) private var model
    let org: Org

    var body: some View {
        Loaded(
            load: { try await model.client.repos(org: org.username) },
            isEmpty: \.isEmpty,
            emptyTitle: "リポジトリがありません",
            emptyImage: "folder"
        ) { repos in
            List(repos) { repo in
                NavigationLink(value: Route.repo(org: org.username, repo)) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(repo.name.isEmpty ? repo.username : repo.name)
                            if !repo.isPublic {
                                Image(systemName: "lock.fill")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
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
        .navigationTitle(org.displayName)
        .onAppear { LastOrg.save(org) }
    }
}

struct DocumentsView: View {
    @Environment(AppModel.self) private var model
    let org: String
    let repo: Repo

    var body: some View {
        Loaded(
            load: { try await model.client.dataList(org: org, repo: repo.username) },
            isEmpty: \.items.isEmpty,
            emptyTitle: "ドキュメントがありません",
            emptyImage: "doc.text"
        ) { page in
            List {
                Section {
                    ForEach(page.items) { item in
                        NavigationLink(value: Route.document(org: org, repo: repo.username, item)) {
                            Label {
                                Text(item.title.trimmingCharacters(in: .whitespaces).isEmpty ? "無題" : item.title)
                            } icon: {
                                Image(systemName: "doc.text")
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                } footer: {
                    Text("\(page.total) 件のドキュメント")
                }
            }
        }
        .navigationTitle(repo.name.isEmpty ? repo.username : repo.name)
    }
}
