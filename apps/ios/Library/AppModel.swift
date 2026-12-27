import AuthenticationServices
import LibraryKit
import Network
import SwiftUI

/// The signed-in session, kept in the Keychain, the client built on it, and
/// what the screens share: the navigation path, the lists and unsent edits.
@Observable @MainActor
final class AppModel {
    private(set) var session: Session? = SessionStore.load()
    private(set) var signingIn = false
    private(set) var signInError: String?
    private var refreshing: Task<Session, Error>?

    /// The organization on screen. Switched in the account screen only.
    private(set) var org: Org? = LastOrg.load()
    var path: [Route] = []
    var showsAccount = false
    let shelf = Shelf()
    private(set) var online = true
    /// On screen, so that watching the server is worth it.
    var active = false
    /// Who is signed in, once the server or the last visit told.
    private(set) var me: Me?
    /// Edits kept on the device because the server has not taken them.
    private(set) var unsent: [Draft] = []
    /// The drafts the server would not take as they are.
    private(set) var stuck: Set<String> = []
    private var sendAgain = false
    private var retry: Task<Void, Never>?
    /// Counts the people this device was handed to, so that late work for one
    /// does not end up with the next.
    private(set) var owner = 0

    let drafts = LocalStore(folder: .applicationSupportDirectory.appending(path: "Drafts"))
    private let answers = LocalStore(folder: .cachesDirectory.appending(path: "Answers"))
    private var lists: [String: DocumentList] = [:]
    private var boards: [String: BoardModel] = [:]
    private var directories: [String: (members: [Member], read: Date)] = [:]
    private var openRecords: [String: Int] = [:]
    /// The models still in the navigation stack, on screen or covered.
    @ObservationIgnored private var editors: [String: WeakEditor] = [:]
    private struct WeakEditor { weak var model: EditorModel? }
    private var sending: Task<Void, Never>?
    private let monitor = NWPathMonitor()

    #if DEBUG
    /// Made-up data in memory, to try the app without an account.
    private(set) var sample: SampleServer?
    #endif

    init() {
        unsent = drafts.drafts()
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in self?.connection(online) }
        }
        monitor.start(queue: .main)
    }

    var signedIn: Bool {
        #if DEBUG
        if sample != nil { return true }
        #endif
        return session != nil
    }

    private func connection(_ now: Bool) {
        #if DEBUG
        let now = sample.map { !$0.offline } ?? now
        #endif
        guard now != online else { return }
        online = now
        if now { sendDrafts() }
    }

    // MARK: Clients

    /// Asks the server, and keeps its answers for reading offline.
    var client: LibraryClient {
        let answers = answers
        let server = server
        return LibraryClient { [weak self] tool, arguments in
            guard let self else { throw CancellationError() }
            let value = try await answer(tool, arguments, server)
            guard await signedIn else { return value }
            answers.keep(value, tool: tool, arguments: arguments)
            if tool == "update_data", let org = arguments["org"], let repo = arguments["repo"], let id = arguments["data_id"] {
                // The saved record comes back whole, so it replaces the one last read.
                answers.keep(value, tool: "get_data", arguments: ["org": org, "repo": repo, "data_id": id])
            }
            if ["create_data", "update_data"].contains(tool), let row = RecordRow(answer: value),
               let org = arguments["org"] as? String, let repo = arguments["repo"] as? String {
                await boards["\(org)/\(repo)"]?.take(row)
            }
            return value
        }
    }

    /// The server's answer, completed where the tool leaves something out.
    private func answer(_ tool: String, _ arguments: [String: Any], _ server: LibraryClient.Transport) async throws -> Any {
        guard tool == "list_properties", let org = arguments["org"] as? String, let repo = arguments["repo"] as? String else {
            return try await server(tool, arguments)
        }
        let reader = reader
        async let known = try? reader.properties(org: org, repo: repo)
        let value = try await server(tool, arguments)
        let options = await known ?? []
        let members = options.contains { $0.kind == .member } ? await members(org: org) ?? [] : []
        return LibraryClient.complete(value, options: options, members: members)
    }

    /// Reads property values and notices changes, which the tools cannot.
    var reader: RecordReader {
        #if DEBUG
        if let sample { return RecordReader(fetch: sample.fetch) }
        #endif
        return RecordReader.server(
            token: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.validToken()
            },
            unauthorized: { [weak self] token in await self?.refused(token) })
    }

    /// The organization's people, or nil when they cannot be read.
    func members(org: String) async -> [Member]? {
        if let known = directories[org], known.read.timeIntervalSinceNow > -300 { return known.members }
        guard let members = try? await reader.members(org: org) else { return directories[org]?.members }
        if signedIn { directories[org] = (members, Date()) }
        return members
    }

    var userID: String? {
        #if DEBUG
        if sample != nil { return SampleServer.me }
        #endif
        return UserDefaults.standard.string(forKey: Self.userKey) ?? me?.id
    }

    var signedInName: String? { me?.displayName }

    func loadMe() async {
        if me == nil { me = try? await saved.me() }
        let owner = owner
        guard let fresh = try? await client.me(), signedIn, owner == self.owner else { return }
        me = fresh
        // A session from before the app kept this.
        if session != nil, UserDefaults.standard.string(forKey: Self.userKey) == nil {
            UserDefaults.standard.set(fresh.id, forKey: Self.userKey)
        }
    }

    /// A token that lasts through a live editing session.
    func liveToken() async throws -> String { try await validToken(for: 180) }

    // MARK: Watching

    static let watchInterval: Duration = .seconds(5)

    /// Tells when a repository changed since `tag`, until cancelled. A change
    /// whose handling throws is told again.
    func follow(org: String, repo: String, since tag: String?, changed: @MainActor (String?) async throws -> Void) async {
        var tag = tag
        var wait = Self.watchInterval
        while !Task.isCancelled {
            do {
                let latest = try await reader.tag(org: org, repo: repo, since: tag)
                guard !Task.isCancelled else { return }
                if latest != tag {
                    try await changed(latest)
                    tag = latest
                }
                wait = Self.watchInterval
            } catch {
                wait = min(wait * 2, .seconds(60))
            }
            try? await Task.sleep(for: wait)
        }
    }

    /// Answers from the last visit, without the network.
    var saved: LibraryClient { LibraryClient(transport: answers.transport) }

    private var server: LibraryClient.Transport {
        #if DEBUG
        if let sample { return sample.transport }
        #endif
        return LibraryClient.server(
            token: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.validToken()
            },
            unauthorized: { [weak self] token in await self?.refused(token) })
    }

    // MARK: Signing in and out

    func signIn(using authentication: WebAuthenticationSession) async {
        signingIn = true
        signInError = nil
        defer { signingIn = false }
        do {
            let pending = try await OAuth.prepare()
            let callback = try await authentication.authenticate(
                using: pending.authorizeURL,
                callbackURLScheme: OAuth.callbackScheme)
            let session = try await OAuth.complete(pending, callback: callback)
            // What is on the device belongs to whoever signed in before.
            let me = try await LibraryClient(transport: LibraryClient.server(
                token: { session.accessToken }, unauthorized: { _ in })).me()
            // Unknown means an older version of the app, so nothing is thrown away.
            if let before = UserDefaults.standard.string(forKey: Self.userKey), before != me.id { clearDevice() }
            UserDefaults.standard.set(me.id, forKey: Self.userKey)
            SessionStore.save(session)
            self.session = session
            sendDrafts()
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            // The user closed the sheet.
        } catch is CancellationError {
        } catch {
            signInError = error.localizedDescription
        }
    }

    private static let userKey = "userID"

    func signOut() async {
        let session = session
        expire()
        clearDevice()
        #if DEBUG
        sample = nil
        #endif
        if let session { await OAuth.revoke(session) }
    }

    /// A late answer may be about a session already replaced.
    private func refused(_ token: String) {
        if session?.accessToken == token { expire() }
    }

    /// The session ended by itself. Unsent edits stay for the next sign-in.
    private func expire() {
        sending?.cancel()
        retry?.cancel()
        refreshing?.cancel()
        refreshing = nil
        SessionStore.clear()
        session = nil
        lists = [:]
        boards = [:]
        directories = [:]
        me = nil
        path = []
        showsAccount = false
    }

    private func clearDevice() {
        owner += 1
        stuck = []
        LastOrg.clear()
        org = nil
        shelf.clear()
        answers.removeAll()
        drafts.removeAll()
        unsent = []
        lists = [:]
        boards = [:]
        directories = [:]
        me = nil
        BoardSettings.clear()
        path = []
        UserDefaults.standard.removeObject(forKey: Self.userKey)
    }

    func show(_ org: Org) {
        guard org != self.org else { return }
        path = []
        self.org = org
        LastOrg.save(org)
    }

    func clearAnswers() { answers.removeAll() }

    /// A token good for at least another minute. Concurrent callers share one
    /// refresh, since the server may rotate the refresh token.
    private func validToken(for seconds: TimeInterval = 60) async throws -> String {
        guard let current = session else { throw LibraryError("ログインしていません", kind: .signedOut) }
        guard current.needsRefresh(now: Date() + seconds - 60) else { return current.accessToken }
        if let refreshing { return try await refreshing.value.accessToken }
        let task = Task { try await OAuth.refresh(current) }
        refreshing = task
        defer { if refreshing == task { refreshing = nil } }
        do {
            let renewed = try await task.value
            guard session == current else { throw LibraryError("ログインしていません", kind: .signedOut) }
            SessionStore.save(renewed)
            session = renewed
            return renewed.accessToken
        } catch let error as LibraryError where error.kind == .signedOut {
            // Only a refused token ends the session, not a lost connection.
            if session == current { expire() }
            throw error
        }
    }

    // MARK: Documents

    func list(org: String, repo: String) -> DocumentList {
        let key = "\(org)/\(repo)"
        if let list = lists[key] { return list }
        let list = DocumentList(app: self, org: org, repo: repo)
        lists[key] = list
        return list
    }

    func board(org: String, repo: String) -> BoardModel {
        let key = "\(org)/\(repo)"
        if let board = boards[key] { return board }
        let board = BoardModel(app: self, org: org, repo: repo, answers: answers)
        boards[key] = board
        return board
    }

    /// Goes back to the document when it is already in the stack, so that
    /// no two editors hold the same one.
    func open(_ page: PageAddress, title: String = "") {
        let index = path.firstIndex {
            guard case .document(let org, let repo, let item) = $0 else { return false }
            return org == page.org && repo == page.repo && item.id == page.id
        }
        if let index {
            path.removeSubrange((index + 1)...)
        } else {
            path.append(.document(org: page.org, repo: page.repo, DataSummary(id: page.id, title: title)))
        }
    }

    func delete(org: String, repo: String, id: String) async throws {
        try await client.deleteDocument(org: org, repo: repo, id: id)
        drafts.removeDraft(org: org, repo: repo, record: id)
        unsent = drafts.drafts()
        shelf.remove(org: org, repo: repo, id: id)
        lists["\(org)/\(repo)"]?.remove(id)
        boards["\(org)/\(repo)"]?.remove(id)
    }

    func renamed(org: String, repo: String, id: String, title: String) {
        shelf.rename(org: org, repo: repo, id: id, title: title)
        lists["\(org)/\(repo)"]?.rename(id, title: title)
    }

    // MARK: Unsent edits

    /// An editor sends its own edits, also while another document covers it.
    func register(_ editor: EditorModel, for record: String) {
        editors = editors.filter { $0.value.model != nil }
        editors[record] = WeakEditor(model: editor)
    }

    /// A document on screen is about to have an editor.
    func opened(_ record: String) { openRecords[record, default: 0] += 1 }

    func closed(_ record: String) {
        openRecords[record, default: 1] -= 1
        if openRecords[record] == 0 { openRecords[record] = nil }
        unsent = drafts.drafts()
        if unsent.contains(where: { $0.id == record }) { sendDrafts() }
    }

    /// Keeps an edit made outside the editor until it can be sent.
    func keep(_ edit: Draft) {
        var draft = drafts.draft(org: edit.org, repo: edit.repo, record: edit.record)
        if draft == nil { draft = edit } else { draft?.add(edit) }
        guard let draft else { return }
        try? drafts.save(draft)
        stuck.remove(draft.id)
        unsent = drafts.drafts()
    }

    /// Gives an edit to the editor that has edits of its own for the document,
    /// as only one of them can send. False when there is none.
    func handToEditor(_ edit: Draft) async -> Bool {
        guard let editor = editors[edit.id]?.model, !editor.settled else { return false }
        for property in edit.properties { editor.set(property) }
        await flush(editor, edit.id)
        return true
    }

    private func flush(_ editor: EditorModel, _ record: String) async {
        await editor.flush()
        unsent = drafts.drafts()
        if editor.state == .conflict, let draft = unsent.first(where: { $0.id == record }) { needsAttention(draft) }
    }

    func discard(_ draft: Draft) {
        drafts.removeDraft(org: draft.org, repo: draft.repo, record: draft.record)
        stuck.remove(draft.id)
        unsent = drafts.drafts()
    }

    /// Waits until no draft is on its way, so what comes next sees the result.
    func draftsSettled() async {
        while let sending { await sending.value }
    }

    func sendDrafts() {
        guard signedIn, online else { return }
        guard sending == nil else { return sendAgain = true }
        retry?.cancel()
        sendAgain = false
        sending = Task {
            for known in drafts.drafts() {
                await send(known)
                if Task.isCancelled || !online || !signedIn { break }
            }
            unsent = drafts.drafts()
            sending = nil
            if sendAgain, !Task.isCancelled { sendDrafts() }
        }
    }

    /// A connection can fail without the device noticing it is offline.
    func sendLater() {
        retry?.cancel()
        retry = Task {
            try? await Task.sleep(for: .seconds(30))
            if !Task.isCancelled { sendDrafts() }
        }
    }

    private func send(_ known: Draft) async {
        // It may have been changed or discarded while others were sent.
        guard var draft = drafts.draft(org: known.org, repo: known.repo, record: known.record) else { return }
        if let editor = editors[draft.id]?.model {
            // Not awaited: an editor waits for this task before it loads.
            Task { await flush(editor, known.id) }
            return
        }
        guard openRecords[draft.id] == nil else { return }
        for _ in 0..<3 {
            do {
                _ = try await client.save(draft)
                drafts.removeDraft(org: draft.org, repo: draft.repo, record: draft.record)
                stuck.remove(draft.id)
                return
            } catch let error as LibraryError where error.kind == .offline {
                return sendLater()
            } catch let error as LibraryError where error.kind == .signedOut {
                return
            } catch is CancellationError {
                return
            } catch let error as LibraryError where error.kind == .conflict {
                do {
                    let latest = try await client.document(org: draft.org, repo: draft.repo, id: draft.record)
                    guard let next = draft.rebased(on: latest) else { return needsAttention(draft) }
                    // Discarded meanwhile.
                    guard drafts.draft(org: draft.org, repo: draft.repo, record: draft.record) != nil else { return }
                    draft = next
                    try? drafts.save(draft)
                } catch let error as LibraryError where error.kind == .offline {
                    return sendLater()
                } catch is CancellationError {
                    return
                } catch {
                    return needsAttention(draft)
                }
            } catch {
                return needsAttention(draft)
            }
        }
        sendLater()
    }

    /// A conflict or a refusal waits for the user to open the document.
    private func needsAttention(_ draft: Draft) {
        guard stuck.insert(draft.id).inserted else { return }
        boards["\(draft.org)/\(draft.repo)"]?.notice = "「\(draft.title)」の変更を保存できませんでした。カードを開いて確認してください。"
    }

    #if DEBUG
    func trySample() {
        clearDevice()
        sample = SampleServer()
    }

    func setSampleOffline(_ offline: Bool) {
        sample?.offline = offline
        connection(!offline)
    }
    #endif
}

/// Finishes work after the app leaves the screen.
@MainActor
func inBackground(_ work: @escaping @MainActor () async -> Void) {
    var id = UIBackgroundTaskIdentifier.invalid
    let end: @MainActor @Sendable () -> Void = {
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
    id = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
    Task {
        await work()
        if id != .invalid { end() }
    }
}
