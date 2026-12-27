import Foundation
import LibraryKit
import Observation

/// A repository's documents, read a page at a time. The server only finds
/// exact names, so searching reads the remaining pages and filters here.
@Observable @MainActor
final class DocumentList {
    let org: String
    let repo: String
    private(set) var items: [DataSummary] = []
    private(set) var total: Int?
    private(set) var loading = false
    private(set) var error: String?
    /// The last page the server gave.
    private var page = 0
    /// The items came from the server, not from the last visit.
    private var fresh = false
    private var finished = false
    private var generation = 0
    /// What the repository's tag was when the list was last read.
    private var tag: String?
    private unowned let app: AppModel

    init(app: AppModel, org: String, repo: String) {
        self.app = app
        self.org = org
        self.repo = repo
    }

    var complete: Bool { finished }

    /// Shows the items from the last visit, then the server's.
    func start() async {
        guard !fresh, !loading else { return }
        if items.isEmpty, let saved = try? await app.saved.dataList(org: org, repo: repo), !fresh, items.isEmpty {
            (items, total) = (saved.items, saved.total)
        }
        await refresh()
    }

    func refresh() async {
        generation += 1
        await read(1, replacing: true)
    }

    /// Keeps the list up to date while it is on screen.
    func follow() async {
        await start()
        await app.follow(org: org, repo: repo, since: tag) { [self] tag in
            // The first answer only says where the list just read stands,
            // so reading again covers a change in between.
            try await reload()
            self.tag = tag
        }
    }

    /// Reads the pages on screen again without the list getting shorter.
    private func reload() async throws {
        // A page on its way belongs to the user's scrolling or search.
        while loading { try await Task.sleep(for: .milliseconds(100)) }
        guard fresh else { return await refresh() }
        generation += 1
        loading = true
        let mine = generation
        defer { if mine == generation { loading = false } }
        var found: [DataSummary] = []
        var known = Set<String>()
        var (number, count, last) = (0, 0, false)
        while number < max(page, 1), !last {
            number += 1
            let next = try await app.client.dataList(org: org, repo: repo, page: number)
            guard mine == generation else { return }
            found += next.items.filter { known.insert($0.id).inserted }
            count = next.total
            last = next.items.isEmpty || number * LibraryClient.pageSize >= next.total
        }
        (items, total, page, finished, error) = (found, count, number, last, nil)
    }

    func loadMore() async {
        guard !loading, !finished else { return }
        await read(page + 1, replacing: !fresh)
    }

    func loadAll() async {
        while !finished, !Task.isCancelled {
            if loading {
                try? await Task.sleep(for: .milliseconds(100))
                continue
            }
            await read(page + 1, replacing: !fresh)
            if error != nil { return }
        }
    }

    private func read(_ number: Int, replacing: Bool) async {
        loading = true
        // On its own: the list is shared, so a screen that goes away must not
        // cancel the read another one waits for.
        await Task { await fetch(number, replacing: replacing) }.value
    }

    private func fetch(_ number: Int, replacing: Bool) async {
        let mine = generation
        do {
            let next = try await app.client.dataList(org: org, repo: repo, page: number)
            guard mine == generation else { return }
            if replacing { items = [] }
            // A record added meanwhile shifts the pages, so one can come twice.
            let known = Set(items.map(\.id))
            items += next.items.filter { !known.contains($0.id) }
            total = next.total
            page = number
            fresh = true
            finished = next.items.isEmpty || number * LibraryClient.pageSize >= next.total
            error = nil
        } catch {
            guard mine == generation else { return }
            if !(error is CancellationError) { self.error = error.localizedDescription }
        }
        loading = false
    }

    func insert(_ item: DataSummary) {
        guard !items.contains(where: { $0.id == item.id }) else { return }
        items.insert(item, at: 0)
        total = (total ?? 0) + 1
    }

    func remove(_ id: String) {
        guard items.contains(where: { $0.id == id }) else { return }
        items.removeAll { $0.id == id }
        total = total.map { max(0, $0 - 1) }
        // Later records moved up, so the last page may hold unseen ones again.
        page = min(page, items.count / LibraryClient.pageSize)
    }

    func rename(_ id: String, title: String) {
        guard let index = items.firstIndex(where: { $0.id == id }), items[index].title != title else { return }
        items[index].title = title
    }
}
