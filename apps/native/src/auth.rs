//! OAuth 2.1 sign-in against the Library API's authorization server.
//!
//! Same flow as `library auth login` in `apps/cli/src/oauth.rs` (RFC 9728
//! discovery, RFC 7591 public-client registration, PKCE S256), except the
//! redirect goes to the app's own URL scheme and the browser is the system
//! auth session (`ASWebAuthenticationSession` / Custom Tabs).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use whisker_secure_store::WhiskerSecureStore;
use whisker_web_browser::{AuthSessionResult, open_auth_session_async};

use crate::http::{self, Body};

pub const API_BASE_URL: &str = "https://library-api.txcloud.app";
const REDIRECT_URI: &str = "com.quantumbox.library.native://oauth/callback";
const SCOPES: &str = "openid profile email mcp:read mcp:write";
const STORE_KEY: &str = "library.oauth.session";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub token_endpoint: String,
    pub revocation_endpoint: Option<String>,
    pub client_id: String,
    pub resource: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
}

impl Session {
    pub fn needs_refresh(&self, now: i64) -> bool {
        self.expires_at.is_some_and(|at| now >= at - 60)
    }
}

#[derive(Deserialize)]
struct ProtectedResource {
    resource: String,
    #[serde(default)]
    authorization_servers: Vec<String>,
}

#[derive(Deserialize)]
struct ServerMetadata {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    revocation_endpoint: Option<String>,
}

#[derive(Deserialize)]
struct Registration {
    client_id: String,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
}

pub fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn code_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// The value of `name` in a redirect URL's query string.
pub fn query_param(url: &str, name: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    let query = query.split('#').next().unwrap_or(query);
    form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn origin_and_path(url: &str) -> Result<(&str, &str), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| format!("https ではない URL です: {url}"))?;
    let split = rest.find('/').map_or(url.len(), |i| i + "https://".len());
    Ok((&url[..split], url[split..].trim_end_matches('/')))
}

async fn discover() -> Result<(String, ServerMetadata), String> {
    let resource: ProtectedResource = http::get_json(
        format!("{API_BASE_URL}/.well-known/oauth-protected-resource/mcp"),
        vec![],
    )
    .await?;
    let issuer = resource
        .authorization_servers
        .first()
        .ok_or("認可サーバーが見つかりません")?
        .trim_end_matches('/')
        .to_string();
    let (origin, path) = origin_and_path(&issuer)?;
    let metadata: ServerMetadata = http::get_json(
        format!("{origin}/.well-known/oauth-authorization-server{path}"),
        vec![],
    )
    .await?;
    if metadata.issuer.trim_end_matches('/') != issuer {
        return Err(format!(
            "認可サーバーの issuer が一致しません: {}",
            metadata.issuer
        ));
    }
    Ok((resource.resource, metadata))
}

async fn token_request(
    endpoint: &str,
    form: Vec<(&str, &str)>,
) -> Result<Tokens, String> {
    let form = form
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    let response =
        http::send("POST", endpoint.to_string(), vec![], Body::Form(form))
            .await?;
    if !(200..300).contains(&response.status) {
        return Err(format!(
            "トークンを取得できませんでした (HTTP {})",
            response.status
        ));
    }
    serde_json::from_str(&response.body).map_err(|e| e.to_string())
}

/// Run the whole browser sign-in. `Ok(None)` means the user closed the sheet.
pub async fn sign_in() -> Result<Option<Session>, String> {
    let (resource, metadata) = discover().await?;
    let registration = metadata
        .registration_endpoint
        .as_deref()
        .ok_or("この認可サーバーはクライアント登録に対応していません")?;
    let registered = http::send(
        "POST",
        registration.to_string(),
        vec![],
        Body::Json(serde_json::json!({
            "client_name": "Library (iOS / Android)",
            "redirect_uris": [REDIRECT_URI],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
            "scope": SCOPES,
        })),
    )
    .await?;
    let client_id =
        http::parse::<Registration>(registration, registered)?.client_id;

    let verifier = random_token()?;
    let state = random_token()?;
    let query: String = form_urlencoded::Serializer::new(String::new())
        .append_pair("response_type", "code")
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", REDIRECT_URI)
        .append_pair("scope", SCOPES)
        .append_pair("state", &state)
        .append_pair("code_challenge", &code_challenge(&verifier))
        .append_pair("code_challenge_method", "S256")
        .append_pair("resource", &resource)
        .finish();
    let separator = if metadata.authorization_endpoint.contains('?') {
        '&'
    } else {
        '?'
    };
    let authorize =
        format!("{}{separator}{query}", metadata.authorization_endpoint);

    let callback = match open_auth_session_async(
        &authorize,
        REDIRECT_URI,
        false,
    )
    .await
    {
        AuthSessionResult::Success { url } => url,
        AuthSessionResult::Cancel | AuthSessionResult::Dismiss => {
            return Ok(None);
        }
        AuthSessionResult::Error(message) => return Err(message),
    };
    if let Some(error) = query_param(&callback, "error") {
        let detail =
            query_param(&callback, "error_description").unwrap_or_default();
        return Err(format!("ログインできませんでした: {error} {detail}"));
    }
    if query_param(&callback, "state").as_deref() != Some(state.as_str()) {
        return Err(
            "ログインの応答が一致しません。もう一度お試しください。".into(),
        );
    }
    let code = query_param(&callback, "code")
        .ok_or("認可コードが返ってきませんでした")?;

    let tokens = token_request(
        &metadata.token_endpoint,
        vec![
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", REDIRECT_URI),
            ("client_id", &client_id),
            ("code_verifier", &verifier),
            ("resource", &resource),
        ],
    )
    .await?;
    let session = Session {
        token_endpoint: metadata.token_endpoint,
        revocation_endpoint: metadata.revocation_endpoint,
        client_id,
        resource,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_in.map(|s| now_unix() + s),
    };
    save(&session);
    Ok(Some(session))
}

pub async fn refresh(session: &Session) -> Result<Session, String> {
    let refresh_token = session
        .refresh_token
        .as_deref()
        .ok_or("ログインの有効期限が切れました")?;
    let tokens = token_request(
        &session.token_endpoint,
        vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", &session.client_id),
            ("resource", &session.resource),
        ],
    )
    .await?;
    let renewed = Session {
        access_token: tokens.access_token,
        refresh_token: tokens
            .refresh_token
            .or_else(|| session.refresh_token.clone()),
        expires_at: tokens.expires_in.map(|s| now_unix() + s),
        ..session.clone()
    };
    save(&renewed);
    Ok(renewed)
}

/// Best-effort server-side revocation; the local session is dropped either way.
pub async fn sign_out(session: Session) {
    let _ = WhiskerSecureStore::remove(STORE_KEY.into());
    let (Some(endpoint), Some(token)) =
        (session.revocation_endpoint, session.refresh_token)
    else {
        return;
    };
    let form = vec![
        ("token".to_string(), token),
        ("token_type_hint".to_string(), "refresh_token".to_string()),
        ("client_id".to_string(), session.client_id),
    ];
    let _ = http::send("POST", endpoint, vec![], Body::Form(form)).await;
}

pub fn load() -> Option<Session> {
    let raw = WhiskerSecureStore::load(STORE_KEY.into()).ok()??;
    serde_json::from_str(&raw).ok()
}

fn save(session: &Session) {
    if let Ok(raw) = serde_json::to_string(session) {
        let _ = WhiskerSecureStore::save(STORE_KEY.into(), raw);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn challenge_matches_rfc_7636_example() {
        assert_eq!(
            code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn query_params_come_from_the_redirect() {
        let url = "com.quantumbox.library.native://oauth/callback?code=a%2Bb&state=xyz#frag";
        assert_eq!(query_param(url, "code").as_deref(), Some("a+b"));
        assert_eq!(query_param(url, "state").as_deref(), Some("xyz"));
        assert_eq!(query_param(url, "error"), None);
    }

    #[test]
    fn issuer_splits_into_origin_and_path() {
        assert_eq!(
            origin_and_path("https://api.n1.tachy.one").unwrap(),
            ("https://api.n1.tachy.one", "")
        );
        assert_eq!(
            origin_and_path("https://a.example/tenant/").unwrap(),
            ("https://a.example", "/tenant")
        );
        assert!(origin_and_path("http://a.example").is_err());
    }

    #[test]
    fn refresh_starts_a_minute_before_expiry() {
        let session = Session {
            token_endpoint: String::new(),
            revocation_endpoint: None,
            client_id: String::new(),
            resource: String::new(),
            access_token: String::new(),
            refresh_token: None,
            expires_at: Some(1_000),
        };
        assert!(!session.needs_refresh(900));
        assert!(session.needs_refresh(940));
    }
}
