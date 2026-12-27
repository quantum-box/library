import CryptoKit
import Foundation
import Security

public struct LibraryError: LocalizedError, Equatable, Sendable {
    public enum Kind: Sendable {
        case other
        /// The server was not reached.
        case offline
        /// The session is over.
        case signedOut
        /// Someone else changed the record first.
        case conflict
    }

    public let message: String
    public let kind: Kind

    public init(_ message: String, kind: Kind = .other) {
        self.message = message
        self.kind = kind
    }

    /// An error an MCP tool reported, which carries only text.
    init(tool message: String) {
        let conflict = message.contains("modified concurrently") || message.lowercased().contains("conflict")
        self.init(message, kind: conflict ? .conflict : .other)
    }

    public var errorDescription: String? { message }
}

/// A signed-in session. The access token is issued for the MCP resource.
public struct Session: Codable, Equatable, Sendable {
    public var tokenEndpoint: URL
    public var revocationEndpoint: URL?
    public var clientID: String
    public var resource: String
    public var accessToken: String
    public var refreshToken: String?
    public var expiresAt: Date?

    public func needsRefresh(now: Date = Date()) -> Bool {
        guard let expiresAt else { return false }
        return now >= expiresAt.addingTimeInterval(-60)
    }
}

/// Everything needed to finish a sign-in once the browser comes back.
public struct PendingSignIn: Sendable {
    public let authorizeURL: URL
    let state: String
    let verifier: String
    let clientID: String
    let resource: String
    let tokenEndpoint: URL
    let revocationEndpoint: URL?
}

/// OAuth 2.1 sign-in against the Library API's authorization server: the
/// same flow as `library auth login` in `apps/cli/src/oauth.rs` (RFC 9728
/// discovery, RFC 7591 public-client registration, PKCE S256), redirecting to
/// the app's own URL scheme.
public enum OAuth {
    public static let apiBase = URL(string: "https://library-api.txcloud.app")!
    public static let callbackScheme = "com.quantumbox.library.ios"
    public static let redirectURI = "\(callbackScheme)://oauth/callback"
    static let scopes = "openid profile email mcp:read mcp:write"

    struct ProtectedResource: Decodable {
        let resource: String
        let authorization_servers: [String]?
    }

    struct ServerMetadata: Decodable {
        let issuer: String
        let authorization_endpoint: String
        let token_endpoint: String
        let registration_endpoint: String?
        let revocation_endpoint: String?
    }

    struct Registration: Decodable { let client_id: String }

    struct Tokens: Decodable {
        let access_token: String
        let refresh_token: String?
        let expires_in: Double?
    }

    // MARK: Steps

    /// Discovers the authorization server, registers this app as a public
    /// client and builds the authorize URL.
    public static func prepare() async throws -> PendingSignIn {
        let resource: ProtectedResource = try await HTTP.getJSON(
            apiBase.appending(path: ".well-known/oauth-protected-resource/mcp"))
        guard let issuer = resource.authorization_servers?.first?.trimmingTrailingSlash else {
            throw LibraryError("認可サーバーが見つかりません")
        }
        let metadata: ServerMetadata = try await HTTP.getJSON(try metadataURL(issuer: issuer))
        guard metadata.issuer.trimmingTrailingSlash == issuer else {
            throw LibraryError("認可サーバーの issuer が一致しません: \(metadata.issuer)")
        }
        guard let registrationEndpoint = metadata.registration_endpoint.flatMap(URL.init(string:)) else {
            throw LibraryError("この認可サーバーはクライアント登録に対応していません")
        }
        let registration: Registration = try await HTTP.send(
            registrationEndpoint,
            json: [
                "client_name": "Library (iOS)",
                "redirect_uris": [redirectURI],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "none",
                "scope": scopes,
            ])

        let verifier = randomToken()
        let state = randomToken()
        guard var components = URLComponents(string: metadata.authorization_endpoint),
              let tokenEndpoint = URL(string: metadata.token_endpoint)
        else { throw LibraryError("認可サーバーの URL を読めませんでした") }
        components.queryItems = (components.queryItems ?? []) + [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: registration.client_id),
            URLQueryItem(name: "redirect_uri", value: redirectURI),
            URLQueryItem(name: "scope", value: scopes),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: codeChallenge(verifier)),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "resource", value: resource.resource),
        ]
        // `+` is legal in a query but servers read it as a space.
        components.percentEncodedQuery = components.percentEncodedQuery?
            .replacingOccurrences(of: "+", with: "%2B")
        guard let authorizeURL = components.url else {
            throw LibraryError("認可 URL を作れませんでした")
        }
        return PendingSignIn(
            authorizeURL: authorizeURL,
            state: state,
            verifier: verifier,
            clientID: registration.client_id,
            resource: resource.resource,
            tokenEndpoint: tokenEndpoint,
            revocationEndpoint: metadata.revocation_endpoint.flatMap(URL.init(string:)))
    }

    /// Exchanges the code the browser came back with for tokens.
    public static func complete(_ pending: PendingSignIn, callback: URL) async throws -> Session {
        let query = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in query.first { $0.name == name }?.value }
        if let error = value("error") {
            throw LibraryError("ログインできませんでした: \(error) \(value("error_description") ?? "")")
        }
        guard value("state") == pending.state else {
            throw LibraryError("ログインの応答が一致しません。もう一度お試しください。")
        }
        guard let code = value("code") else {
            throw LibraryError("認可コードが返ってきませんでした")
        }
        let tokens = try await tokenRequest(pending.tokenEndpoint, [
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirectURI,
            "client_id": pending.clientID,
            "code_verifier": pending.verifier,
            "resource": pending.resource,
        ])
        return Session(
            tokenEndpoint: pending.tokenEndpoint,
            revocationEndpoint: pending.revocationEndpoint,
            clientID: pending.clientID,
            resource: pending.resource,
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: tokens.expires_in.map { Date().addingTimeInterval($0) })
    }

    public static func refresh(_ session: Session) async throws -> Session {
        guard let refreshToken = session.refreshToken else {
            throw LibraryError("ログインの有効期限が切れました", kind: .signedOut)
        }
        let tokens = try await tokenRequest(session.tokenEndpoint, [
            "grant_type": "refresh_token",
            "refresh_token": refreshToken,
            "client_id": session.clientID,
            "resource": session.resource,
        ])
        var renewed = session
        renewed.accessToken = tokens.access_token
        renewed.refreshToken = tokens.refresh_token ?? session.refreshToken
        renewed.expiresAt = tokens.expires_in.map { Date().addingTimeInterval($0) }
        return renewed
    }

    /// Best-effort server-side revocation of the refresh token.
    public static func revoke(_ session: Session) async {
        guard let endpoint = session.revocationEndpoint, let token = session.refreshToken else { return }
        _ = try? await HTTP.post(endpoint, form: [
            "token": token,
            "token_type_hint": "refresh_token",
            "client_id": session.clientID,
        ])
    }

    // MARK: Helpers

    static func tokenRequest(_ endpoint: URL, _ form: [String: String]) async throws -> Tokens {
        let (data, status) = try await HTTP.post(endpoint, form: form)
        guard (200..<300).contains(status) else {
            // 4xx rejects the grant; a 5xx says nothing about it.
            throw LibraryError(
                "トークンを取得できませんでした (HTTP \(status))",
                kind: (400..<500).contains(status) && status != 408 && status != 429 ? .signedOut : .other)
        }
        return try JSONDecoder().decode(Tokens.self, from: data)
    }

    /// RFC 8414: the metadata path goes between the origin and the issuer's path.
    static func metadataURL(issuer: String) throws -> URL {
        guard let url = URL(string: issuer), url.scheme == "https", let host = url.host() else {
            throw LibraryError("https ではない URL です: \(issuer)")
        }
        let port = url.port.map { ":\($0)" } ?? ""
        let path = url.path().trimmingTrailingSlash
        guard let result = URL(string: "https://\(host)\(port)/.well-known/oauth-authorization-server\(path)") else {
            throw LibraryError("認可サーバーの URL を読めませんでした")
        }
        return result
    }

    static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64URL(Data(bytes))
    }

    static func codeChallenge(_ verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// The session in the Keychain, so a restart keeps the user signed in.
public enum SessionStore {
    static let service = "com.quantumbox.library.ios"
    static let account = "oauth.session"

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    public static func load() -> Session? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data
        else { return nil }
        return try? JSONDecoder().decode(Session.self, from: data)
    }

    public static func save(_ session: Session) {
        guard let data = try? JSONEncoder().encode(session) else { return }
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }

    public static func clear() {
        SecItemDelete(query as CFDictionary)
    }
}

extension String {
    var trimmingTrailingSlash: String {
        var result = self
        while result.hasSuffix("/") { result.removeLast() }
        return result
    }
}
