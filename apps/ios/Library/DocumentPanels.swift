import LibraryKit
import SwiftUI

/// The records this document links to and the ones linking to it.
struct LinksView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    let repo: String
    let id: String

    var body: some View {
        NavigationStack {
            Loaded(
                load: { try await $0.links(org: org, repo: repo, id: id) },
                isEmpty: \.isEmpty,
                emptyTitle: "リンクしているページはありません",
                emptyImage: "link"
            ) { links in
                List {
                    section("このページへのリンク", links.filter(\.incoming))
                    section("このページからのリンク", links.filter { !$0.incoming })
                }
            }
            .navigationTitle("リンクしているページ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func section(_ title: String, _ links: [RecordLink]) -> some View {
        if !links.isEmpty {
            Section(title) {
                ForEach(links) { link in
                    let detail = [link.repoName ?? link.repo, link.propertyLabel ?? ""]
                        .filter { !$0.isEmpty }.joined(separator: " · ")
                    if let name = link.name {
                        Button {
                            dismiss()
                            model.open(PageAddress(org: org, repo: link.repo, id: link.dataId), title: name)
                        } label: {
                            DocumentRow(title: name.isEmpty ? "無題" : name, detail: detail)
                        }
                        .foregroundStyle(.primary)
                    } else {
                        DocumentRow(title: "開けないページ", detail: detail, symbol: "lock.doc")
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

struct HistoryView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    let repo: String
    let id: String
    let restored: () async -> Void

    @State private var list: VersionList?
    @State private var error: String?
    @State private var loading = false

    var body: some View {
        NavigationStack {
            Group {
                if let list {
                    List {
                        Section("現在") { row(list.current) }
                        if list.items.isEmpty {
                            Text("以前の版はありません").foregroundStyle(.secondary)
                        } else {
                            Section("以前の版") {
                                ForEach(list.items) { version in
                                    NavigationLink(value: version) { row(version) }
                                }
                                if list.nextBefore != nil {
                                    Button(loading ? "読み込み中" : "さらに読み込む") { Task { await more() } }
                                        .disabled(loading)
                                }
                            }
                        }
                        if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                    }
                } else if let error {
                    LoadFailure(message: error) { await load() }
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("変更履歴")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: RecordVersion.self) { version in
                VersionView(org: org, repo: repo, id: id, version: version) {
                    dismiss()
                    await restored()
                }
            }
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } } }
        }
        .task { if list == nil { await load() } }
    }

    private func row(_ version: RecordVersion) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(version.date?.formatted(date: .abbreviated, time: .shortened) ?? version.updatedAt)
            Text("版 \(version.recordVersion) · \(version.name)")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }

    private func load() async {
        do {
            list = try await model.client.versions(org: org, repo: repo, id: id)
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func more() async {
        guard let before = list?.nextBefore else { return }
        loading = true
        defer { loading = false }
        do {
            let next = try await model.client.versions(org: org, repo: repo, id: id, before: before)
            list?.items += next.items
            list?.nextBefore = next.nextBefore
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// What an earlier version held where it differs from now.
struct VersionView: View {
    @Environment(AppModel.self) private var model
    let org: String
    let repo: String
    let id: String
    let version: RecordVersion
    let restored: () async -> Void

    @State private var asking = false
    @State private var restoring = false
    @State private var failure: String?
    @State private var revision = 0

    var body: some View {
        Loaded(
            revision: revision,
            load: { try await $0.compare(org: org, repo: repo, id: id, version: version.recordVersion) },
            isEmpty: { _ in false },
            emptyTitle: "", emptyImage: ""
        ) { comparison in
            List {
                if comparison.changes.isEmpty {
                    Text("現在の内容と同じです").foregroundStyle(.secondary)
                }
                ForEach(comparison.changes) { change in
                    Section(change.label) {
                        side("この版", change.before)
                        side("現在", change.after)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if !comparison.restorable {
                        Text("プロパティの構成が変わったため、この版には戻せません。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button { asking = true } label: {
                        Group { if restoring { ProgressView() } else { Text("この版に戻す") } }
                            .frame(maxWidth: .infinity, minHeight: 30)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!comparison.restorable || comparison.changes.isEmpty || restoring)
                }
                .padding()
                .background(.bar)
            }
            .confirmationDialog("この版に戻しますか?", isPresented: $asking, titleVisibility: .visible) {
                Button("この版に戻す") { restore(comparison) }
            } message: {
                Text("現在の内容も変更履歴に残ります。")
            }
        }
        .navigationTitle(version.date?.formatted(date: .abbreviated, time: .shortened) ?? "版 \(version.recordVersion)")
        .navigationBarTitleDisplayMode(.inline)
        .alert(failure ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {}
    }

    private func side(_ name: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name).font(.caption).foregroundStyle(.secondary)
            Text(text.isEmpty ? "空" : text)
                .foregroundStyle(text.isEmpty ? .secondary : .primary)
                .textSelection(.enabled)
        }
    }

    private func restore(_ comparison: VersionComparison) {
        restoring = true
        Task {
            defer { restoring = false }
            do {
                // Guarded by the version on screen, not the newest one.
                try await model.client.restore(
                    org: org, repo: repo, id: id,
                    version: version.recordVersion, current: comparison.current.recordVersion)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                await restored()
            } catch let error as LibraryError where error.kind == .conflict {
                failure = "ほかの場所で更新されたため戻せませんでした。最新の内容と比べ直します。"
                revision += 1
            } catch {
                failure = "戻せませんでした。\(error.localizedDescription)"
            }
        }
    }
}

/// Links that open the document without an account.
struct PublicLinksView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    let repo: String
    let id: String
    /// The document's normal address, which opens for anyone in a public repository.
    let url: URL?

    private struct Links {
        let isPublic: Bool
        let active: [PublicLink]
    }

    @State private var asking = false
    @State private var working = false
    @State private var created: URL?
    @State private var revoking: PublicLink?
    /// Hidden at once, whether or not the list could be read again.
    @State private var revoked: Set<String> = []
    @State private var failure: String?
    @State private var revision = 0

    var body: some View {
        NavigationStack {
            Loaded(
                revision: revision,
                load: { client in
                    async let repos = client.repos(org: org)
                    async let active = client.publicLinks(org: org, repo: repo, id: id)
                    return try await Links(
                        isPublic: repos.first { $0.username == repo }?.isPublic ?? false, active: active)
                },
                isEmpty: { _ in false },
                emptyTitle: "", emptyImage: ""
            ) { answer in
                let links = answer.active.filter { !revoked.contains($0.id) }
                List {
                    if let created {
                        Section {
                            Text(created.absoluteString).font(.footnote).textSelection(.enabled)
                            ShareLink("共有", item: created)
                            Button("コピー", systemImage: "doc.on.doc") {
                                UIPasteboard.general.url = created
                                UINotificationFeedbackGenerator().notificationOccurred(.success)
                            }
                        } header: {
                            Text("作成したリンク")
                        } footer: {
                            Text("このアドレスは今しか表示できません。閉じる前に共有かコピーをしてください。")
                        }
                    }
                    if answer.isPublic {
                        Section {
                            if let url { ShareLink("リンクを共有", item: url) }
                        } footer: {
                            Text("このリポジトリは公開されているため、通常のリンクをログインせずに開けます。")
                        }
                    } else { Section {
                        Button { asking = true } label: {
                            HStack {
                                Label("公開リンクを作成", systemImage: "plus")
                                if working {
                                    Spacer()
                                    ProgressView()
                                }
                            }
                        }
                        .disabled(working || !model.online)
                    } footer: {
                        Text("リンクを知っている人は、ログインせずにこのドキュメントを閲覧できます。")
                    } }
                    if !links.isEmpty {
                        Section("有効なリンク") {
                            ForEach(links) { link in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(link.name ?? "名前なし")
                                        Text(link.date?.formatted(date: .abbreviated, time: .shortened) ?? link.createdAt)
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Button("無効にする", role: .destructive) { revoking = link }
                                        .buttonStyle(.borderless)
                                        .disabled(working)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("公開リンク")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() }.disabled(working) }
            }
            // A swipe must not lose the address, which shows only once.
            .interactiveDismissDisabled(working || created != nil)
            .confirmationDialog("公開リンクを作成しますか?", isPresented: $asking, titleVisibility: .visible) {
                Button("作成") {
                    run { created = try await model.client.createPublicLink(org: org, repo: repo, id: id) }
                }
            } message: {
                Text("リンクを知っている人は誰でも閲覧できるようになります。")
            }
            .confirmationDialog(
                "このリンクを無効にしますか?",
                isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }),
                titleVisibility: .visible, presenting: revoking
            ) { link in
                Button("無効にする", role: .destructive) {
                    run {
                        try await model.client.revokePublicLink(org: org, repo: repo, link: link.id)
                        revoked.insert(link.id)
                        // Which link the address on screen belongs to is not shown, so hide it.
                        created = nil
                    }
                }
            } message: { _ in
                Text("このリンクからは開けなくなります。元には戻せません。")
            }
            .alert(failure ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {}
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        working = true
        Task {
            defer { working = false }
            do {
                try await work()
                revision += 1
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}

/// Picks the records a relation points at.
struct RelationPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let org: String
    @State var property: RecordProperty
    let save: (RecordProperty) -> Void
    let open: (PageAddress) -> Void

    @State private var search = ""

    private var chosen: [String] {
        if case .list(let ids) = property.value { ids } else { [] }
    }

    var body: some View {
        NavigationStack {
            Loaded(
                load: { client in
                    try await client.repos(org: org).filter { $0.databases?.contains(property.databaseID ?? "") == true }
                },
                isEmpty: \.isEmpty,
                emptyTitle: "リンク先のリポジトリを開けません",
                emptyImage: "folder.badge.questionmark"
            ) { repos in
                if let repo = repos.first { candidates(repo) }
            }
            .navigationTitle(property.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") {
                        save(property)
                        dismiss()
                    }
                }
            }
        }
    }

    private func candidates(_ repo: Repo) -> some View {
        let list = model.list(org: org, repo: repo.username)
        let query = search.trimmingCharacters(in: .whitespaces)
        let items = query.isEmpty ? list.items : list.items.filter { $0.title.localizedStandardContains(query) }
        return List {
            if !chosen.isEmpty, query.isEmpty {
                Section("リンク中") {
                    ForEach(chosen, id: \.self) { id in
                        HStack {
                            Text(title(id, list))
                            Spacer()
                            Button("開く") {
                                save(property)
                                dismiss()
                                open(PageAddress(org: org, repo: repo.username, id: id))
                            }
                            .buttonStyle(.borderless)
                            Button("リンクを外す", systemImage: "minus.circle.fill") { toggle(id, "") }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                                .tint(.red)
                        }
                    }
                }
            }
            Section(repo.displayName) {
                ForEach(items) { item in
                    let on = chosen.contains(item.id)
                    Button { toggle(item.id, item.displayTitle) } label: {
                        HStack {
                            Text(item.displayTitle)
                            Spacer()
                            if on { Image(systemName: "checkmark").foregroundStyle(.tint) }
                        }
                        .contentShape(.rect)
                    }
                    .foregroundStyle(.primary)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
                if query.isEmpty { MoreRow(list: list) }
                if list.loading {
                    if !query.isEmpty { ProgressView().frame(maxWidth: .infinity) }
                } else if let error = list.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                } else if items.isEmpty {
                    Text("見つかりません").foregroundStyle(.secondary)
                }
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "タイトルで検索")
        .task { await list.start() }
        .task(id: query.isEmpty) { if !query.isEmpty { await list.loadAll() } }
    }

    private func title(_ id: String, _ list: DocumentList) -> String {
        property.linkedTitles[id] ?? list.items.first { $0.id == id }?.displayTitle ?? id
    }

    private func toggle(_ id: String, _ title: String) {
        if chosen.contains(id) {
            let next = chosen.filter { $0 != id }
            property.value = next.isEmpty ? .empty : .list(next)
        } else {
            property.value = .list(chosen + [id])
            property.linkedTitles[id] = title
        }
    }
}
