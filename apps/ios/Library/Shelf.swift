import Foundation
import LibraryKit
import Observation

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

/// The documents opened lately and the ones pinned, on this device only.
@Observable @MainActor
final class Shelf {
    struct Entry: Codable, Hashable, Identifiable {
        let org: String
        let repo: String
        var document: DataSummary
        var id: String { "\(org)/\(repo)/\(document.id)" }

        func isRecord(_ org: String, _ repo: String, _ id: String) -> Bool {
            self.org == org && self.repo == repo && document.id == id
        }
    }

    private(set) var recent: [Entry] { didSet { Self.store(recent, "recent") } }
    private(set) var pinned: [Entry] { didSet { Self.store(pinned, "pinned") } }
    /// `org/repo` of each pinned repository.
    private(set) var pinnedRepos: [String] { didSet { Self.store(pinnedRepos, "pinnedRepos") } }

    init() {
        recent = Self.read("recent") ?? []
        pinned = Self.read("pinned") ?? []
        pinnedRepos = Self.read("pinnedRepos") ?? []
    }

    func opened(org: String, repo: String, _ document: DataSummary) {
        let entry = Entry(org: org, repo: repo, document: document)
        var entries = recent.filter { $0.id != entry.id }
        entries.insert(entry, at: 0)
        recent = Array(entries.prefix(50))
        rename(org: org, repo: repo, id: document.id, title: document.title)
    }

    func isPinned(org: String, repo: String, id: String) -> Bool { pinned.contains { $0.isRecord(org, repo, id) } }

    func togglePin(org: String, repo: String, _ document: DataSummary) {
        if isPinned(org: org, repo: repo, id: document.id) {
            pinned.removeAll { $0.isRecord(org, repo, document.id) }
        } else {
            pinned.append(Entry(org: org, repo: repo, document: document))
        }
    }

    func isPinned(org: String, repo: String) -> Bool { pinnedRepos.contains("\(org)/\(repo)") }

    func togglePin(org: String, repo: String) {
        let key = "\(org)/\(repo)"
        if pinnedRepos.contains(key) { pinnedRepos.removeAll { $0 == key } } else { pinnedRepos.append(key) }
    }

    func rename(org: String, repo: String, id: String, title: String) {
        if let index = recent.firstIndex(where: { $0.isRecord(org, repo, id) }), recent[index].document.title != title {
            recent[index].document.title = title
        }
        if let index = pinned.firstIndex(where: { $0.isRecord(org, repo, id) }), pinned[index].document.title != title {
            pinned[index].document.title = title
        }
    }

    func forget(_ entry: Entry) { recent.removeAll { $0.id == entry.id } }

    func remove(org: String, repo: String, id: String) {
        recent.removeAll { $0.isRecord(org, repo, id) }
        pinned.removeAll { $0.isRecord(org, repo, id) }
    }

    func clear() {
        recent = []
        pinned = []
        pinnedRepos = []
    }

    private static func read<T: Decodable>(_ key: String) -> T? {
        UserDefaults.standard.data(forKey: "shelf.\(key)").flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private static func store(_ value: some Encodable, _ key: String) {
        UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: "shelf.\(key)")
    }
}
