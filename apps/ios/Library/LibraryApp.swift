import AuthenticationServices
import LibraryKit
import SwiftUI

@main
struct LibraryApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}

/// The signed-in session, kept in the Keychain, and the client built on it.
@Observable @MainActor
final class AppModel {
    var session: Session? = SessionStore.load()
    var signingIn = false
    var signInError: String?
    private var refreshing: Task<Session, Error>?

    var client: LibraryClient {
        LibraryClient(
            token: { [weak self] in
                guard let self else { throw LibraryError("ログインしていません") }
                return try await self.validToken()
            },
            unauthorized: { [weak self] in await self?.forget() })
    }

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
            SessionStore.save(session)
            self.session = session
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            // The user closed the sheet.
        } catch {
            signInError = error.localizedDescription
        }
    }

    func signOut() async {
        guard let session else { return }
        LastOrg.clear()
        forget()
        await OAuth.revoke(session)
    }

    private func forget() {
        SessionStore.clear()
        session = nil
    }

    /// A token good for at least another minute. Concurrent callers share one
    /// refresh, since the server may rotate the refresh token.
    private func validToken() async throws -> String {
        guard let current = session else { throw LibraryError("ログインしていません") }
        guard current.needsRefresh() else { return current.accessToken }
        if let refreshing { return try await refreshing.value.accessToken }
        let task = Task { try await OAuth.refresh(current) }
        refreshing = task
        defer { refreshing = nil }
        do {
            let renewed = try await task.value
            SessionStore.save(renewed)
            session = renewed
            return renewed.accessToken
        } catch {
            forget()
            throw error
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        #if DEBUG
        if ProcessInfo.processInfo.environment["LIBRARY_EDITOR_SAMPLE"] != nil {
            NavigationStack { BlockEditor(editor: .sample(client: model.client)) }
        } else { signedInOrOut }
        #else
        signedInOrOut
        #endif
    }

    @ViewBuilder private var signedInOrOut: some View {
        if model.session == nil {
            SignInView()
        } else {
            BrowserView()
        }
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var authentication

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "books.vertical.fill")
                .font(.system(size: 64))
                .foregroundStyle(.tint)
            Text("Library")
                .font(.largeTitle.bold())
            Text("GitHub のようにデータを持ち、\nNotion のように編集する")
                .font(.callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
            if let error = model.signInError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }
            Button {
                Task { await model.signIn(using: authentication) }
            } label: {
                Group {
                    if model.signingIn {
                        ProgressView()
                    } else {
                        Text("Tachyon でログイン")
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 34)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.signingIn)
        }
        .padding(24)
    }
}
