#![allow(clippy::redundant_closure)]
//! SDK-based implementation of the AuthApp trait.
//!
//! Calls tachyon-api REST endpoints via the auto-generated
//! `tachyon-sdk` crate where available, and falls back to raw
//! reqwest for endpoints not yet covered by the SDK.

use std::collections::BTreeMap;
use std::fmt::Debug;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::ttl_cache::TtlCache;
use tachyon_sdk::apis::configuration::Configuration;
use tachyon_sdk::auth::{
    self, AuthApp, Identifier, Operator, Policy, PolicyId, PublicApiKey,
    PublicApiKeyId, PublicApiKeyValue, ServiceAccount, ServiceAccountId,
    TenantHierarchy, TenantId, User, UserId,
};

use tachyon_sdk::auth::UserPolicy;
use tachyon_sdk::auth::UserQuery;

mod github_oauth;
pub(crate) mod mcp_exchange;
mod service;
pub(crate) use mcp_exchange::chosen_companies;
use mcp_exchange::PolicyAsker;
pub use service::ServiceEndpoint;
mod workload;
mod workload_registry;
pub use github_oauth::github_oauth_broker_enabled;
pub(crate) use github_oauth::github_token_tenant;
pub(crate) use tachyon_sdk::workload_identity::looks_like_workload_token as is_workload_token;

/// Budgets for GET requests to tachyon-api.
///
/// Sized from what the slowest GET actually costs. `/v1/me` answers an
/// authenticated request in 2.0-2.5s measured end to end, nearly all of
/// it server-side: connect and TLS together account for under 0.35s,
/// and the time to first byte is the rest. An unauthenticated probe
/// returns in 0.25s, which is why a smaller budget looked sufficient
/// until it was measured against a real token.
///
/// Anything at or below that 2.5s ceiling makes `/v1/me` time out on
/// every request, and `verify_token` then falls back to legacy verify,
/// which reports no tenant memberships — so every caller silently
/// becomes a member of nothing.
///
/// The per-attempt timeout therefore stays at 5s, well clear of that
/// ceiling. What came down is how many times a failing call repeats:
/// three attempts against a 12s budget turned an upstream that was
/// merely unwell into 12-second requests, and production traces showed
/// exactly that — a warm invocation spending 5.1s failing `/v1/me`
/// three times before it even began the fallback. Two attempts inside
/// a 7s budget still ride out a single hiccup without making the
/// caller wait out a sustained one.
const SDK_GET_RETRY_POLICY: SdkGetRetryPolicy = SdkGetRetryPolicy {
    max_attempts: 2,
    per_attempt_timeout: Duration::from_millis(5_000),
    total_budget: Duration::from_millis(7_000),
    base_delay: Duration::from_millis(50),
    max_jitter: Duration::from_millis(25),
};

/// How long an idle connection stays available for reuse.
///
/// Lambda freezes the execution environment between invocations, and a
/// connection left idle across a freeze is often dead by the time it
/// thaws. A short idle window keeps the reuse that matters — several
/// upstream calls within one request, and requests arriving back to
/// back — without offering up a connection the peer already dropped.
const CLIENT_POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// User agent of the generated SDK, which builds it from the OpenAPI
/// document version. Repeated here because these configurations are
/// assembled field by field rather than from [`Configuration::default`],
/// whose only other act is to build a `reqwest::Client` that is then
/// thrown away.
const SDK_USER_AGENT: &str = "OpenAPI-Generator/0.51.0/rust";

/// How long a verified token is trusted without re-asking tachyon.
const DEFAULT_VERIFY_CACHE_TTL_SECS: u64 = 60;

/// How many verified tokens are held at once.
const DEFAULT_VERIFY_CACHE_CAPACITY: usize = 1_024;

/// Clock skew allowed when a token's own expiry bounds its entry.
const VERIFY_CACHE_EXPIRY_SKEW: Duration = Duration::from_secs(5);

/// The one client to tachyon-api.
///
/// A `reqwest::Client` owns its connection pool. Clients used to be kept
/// per header set, which put every caller's token in a pool of its own:
/// each new user on an execution environment reconnected and repeated the
/// TLS handshake, and a connection opened while starting up served nobody.
/// The headers now travel on the `Configuration` instead (see
/// `Configuration::apply_headers`), so every request shares these
/// connections.
static TACHYON_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .pool_idle_timeout(CLIENT_POOL_IDLE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("Tachyon HTTP client")
});

/// Send a request built from `config.client` with `config`'s headers, the
/// way the generated SDK calls send theirs.
trait SendWithConfig {
    async fn send_with(
        self,
        config: &Configuration,
    ) -> reqwest::Result<reqwest::Response>;
}

impl SendWithConfig for reqwest::RequestBuilder {
    async fn send_with(
        self,
        config: &Configuration,
    ) -> reqwest::Result<reqwest::Response> {
        let mut request = self.build()?;
        config.apply_headers(&mut request);
        config.client.execute(request).await
    }
}

/// Users resolved from a bearer token by `/v1/me`.
///
/// Every authenticated request verifies its bearer, and that call is
/// the slowest thing on the request path. Holding the result briefly
/// takes it off all but the first request of each window.
///
/// A cached entry also carries the caller's tenant memberships through
/// a short upstream outage, where the legacy fallback would report none
/// and hide every repository the caller can actually see.
static VERIFIED_USERS: Lazy<TtlCache<[u8; 32], User>> = Lazy::new(|| {
    TtlCache::new(verify_cache_ttl(), verify_cache_capacity())
});

/// How long a verified token stays cached.
///
/// `AUTH_VERIFY_CACHE_TTL_SECS` overrides it, and `0` disables the
/// cache outright — the switch to reach for when a token revoked
/// upstream has to stop working immediately rather than at the end of
/// its window.
fn verify_cache_ttl() -> Duration {
    let secs = std::env::var("AUTH_VERIFY_CACHE_TTL_SECS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(DEFAULT_VERIFY_CACHE_TTL_SECS);
    Duration::from_secs(secs)
}

/// How many verified tokens are held, from
/// `AUTH_VERIFY_CACHE_MAX_ENTRIES`.
fn verify_cache_capacity() -> usize {
    std::env::var("AUTH_VERIFY_CACHE_MAX_ENTRIES")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(DEFAULT_VERIFY_CACHE_CAPACITY)
}

/// `headers` with every credential marked sensitive, so a `Configuration`
/// printed with `{:?}` shows no token.
fn sensitive(
    mut headers: reqwest::header::HeaderMap,
) -> reqwest::header::HeaderMap {
    for (name, value) in headers.iter_mut() {
        if name == reqwest::header::AUTHORIZATION || name == "x-api-key" {
            value.set_sensitive(true);
        }
    }
    headers
}

/// A fingerprint of a bearer token, so the cache is keyed by the
/// credential without holding it.
fn token_fingerprint(token: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hasher.finalize().into()
}

/// How long a verification of `token` may be reused.
///
/// A cached user must never outlive the credential it was read from, so
/// a JWT's own `exp` caps the entry. A token that carries no readable
/// expiry — an opaque credential, or one this cannot parse — falls back
/// to the configured TTL, which bounds every entry anyway.
fn token_cache_ttl(token: &str) -> Duration {
    let Some(expires_at) = jwt_expiry_secs(token) else {
        return verify_cache_ttl();
    };

    let now = chrono::Utc::now().timestamp();
    let remaining = expires_at.saturating_sub(now);
    if remaining <= 0 {
        return Duration::ZERO;
    }

    Duration::from_secs(remaining.unsigned_abs())
        .saturating_sub(VERIFY_CACHE_EXPIRY_SKEW)
}

/// The `exp` claim of a JWT, in seconds since the epoch.
///
/// The signature is not checked: tachyon-api is what decides whether a
/// token is valid, and this only reads how long its own answer may be
/// reused. A forged `exp` can shorten that window, never extend it past
/// the configured TTL.
fn jwt_expiry_secs(token: &str) -> Option<i64> {
    let mut parts = token.split('.');
    let (_header, payload) = (parts.next()?, parts.next()?);
    parts.next()?;

    let decoded = URL_SAFE_NO_PAD.decode(payload).ok()?;
    let claims: serde_json::Value =
        serde_json::from_slice(&decoded).ok()?;
    claims.get("exp")?.as_i64()
}

#[derive(Clone, Copy)]
struct SdkGetRetryPolicy {
    max_attempts: usize,
    per_attempt_timeout: Duration,
    total_budget: Duration,
    base_delay: Duration,
    max_jitter: Duration,
}

#[derive(Debug, Clone, Copy)]
enum SdkRequestError {
    Transport {
        retryable: bool,
        timeout: bool,
        connect: bool,
        attempts: usize,
    },
    HttpStatus {
        status: reqwest::StatusCode,
        attempts: usize,
    },
    Decode {
        attempts: usize,
    },
    /// Tachyon answered that its database cannot serve queries.
    DatabaseUnavailable {
        attempts: usize,
    },
}

#[derive(Debug)]
struct SdkRequestFailure {
    error: SdkRequestError,
    correlation_id: Option<String>,
}

impl SdkRequestError {
    fn transport(error: &reqwest::Error) -> Self {
        let timeout = error.is_timeout();
        let connect = error.is_connect();
        Self::Transport {
            retryable: timeout || connect,
            timeout,
            connect,
            attempts: 1,
        }
    }

    fn http_status(status: reqwest::StatusCode) -> Self {
        Self::HttpStatus {
            status,
            attempts: 1,
        }
    }

    fn decode() -> Self {
        Self::Decode { attempts: 1 }
    }

    fn with_attempts(self, attempts: usize) -> Self {
        match self {
            Self::Transport {
                retryable,
                timeout,
                connect,
                ..
            } => Self::Transport {
                retryable,
                timeout,
                connect,
                attempts,
            },
            Self::HttpStatus { status, .. } => {
                Self::HttpStatus { status, attempts }
            }
            Self::Decode { .. } => Self::Decode { attempts },
            Self::DatabaseUnavailable { .. } => {
                Self::DatabaseUnavailable { attempts }
            }
        }
    }

    fn error_kind(self) -> &'static str {
        match self {
            Self::Transport { .. } => "transport",
            Self::HttpStatus { .. } => "http_status",
            Self::Decode { .. } => "decode",
            Self::DatabaseUnavailable { .. } => "database_unavailable",
        }
    }

    fn retryable(self) -> bool {
        matches!(
            self,
            Self::Transport {
                retryable: true,
                ..
            }
        )
    }

    fn timeout(self) -> bool {
        matches!(self, Self::Transport { timeout: true, .. })
    }

    fn connect(self) -> bool {
        matches!(self, Self::Transport { connect: true, .. })
    }

    fn attempts(self) -> usize {
        match self {
            Self::Transport { attempts, .. } => attempts,
            Self::HttpStatus { attempts, .. }
            | Self::Decode { attempts }
            | Self::DatabaseUnavailable { attempts } => attempts,
        }
    }

    fn status(self) -> Option<reqwest::StatusCode> {
        match self {
            Self::HttpStatus { status, .. } => Some(status),
            Self::DatabaseUnavailable { .. } => {
                Some(reqwest::StatusCode::SERVICE_UNAVAILABLE)
            }
            Self::Transport { .. } | Self::Decode { .. } => None,
        }
    }

    fn into_public_error(self) -> errors::Error {
        match self {
            Self::DatabaseUnavailable { .. } => {
                errors::Error::database_unavailable()
            }
            Self::Transport { .. } => errors::Error::service_unavailable(
                "Upstream dependency unavailable",
            ),
            Self::HttpStatus {
                status: reqwest::StatusCode::UNAUTHORIZED,
                ..
            } => errors::Error::unauthorized(
                "Upstream authentication rejected",
            ),
            Self::HttpStatus {
                status: reqwest::StatusCode::FORBIDDEN,
                ..
            } => {
                errors::Error::forbidden("Upstream authorization rejected")
            }
            Self::HttpStatus {
                status: reqwest::StatusCode::NOT_FOUND,
                ..
            } => errors::Error::not_found("Upstream resource not found"),
            Self::HttpStatus { status, .. }
                if status.is_server_error()
                    || status == reqwest::StatusCode::REQUEST_TIMEOUT
                    || status == reqwest::StatusCode::TOO_MANY_REQUESTS =>
            {
                errors::Error::service_unavailable(
                    "Upstream dependency unavailable",
                )
            }
            Self::HttpStatus { status, .. } if status.is_client_error() => {
                errors::Error::bad_request("Upstream request rejected")
            }
            Self::HttpStatus { .. } | Self::Decode { .. } => {
                errors::Error::internal_server_error(
                    "Upstream protocol error",
                )
            }
        }
    }
}

impl From<SdkRequestError> for errors::Error {
    fn from(error: SdkRequestError) -> Self {
        error.into_public_error()
    }
}

/// Envelope of a tachyon-api GraphQL response. GraphQL reports failures
/// in `errors` with a `200`, so the HTTP status alone says nothing.
#[derive(Debug, Deserialize)]
struct GraphqlResp {
    #[serde(default)]
    errors: Vec<GraphqlRespError>,
}

#[derive(Debug, Deserialize)]
struct GraphqlRespError {
    #[serde(default)]
    extensions: Option<serde_json::Value>,
}

impl GraphqlRespError {
    fn code(&self) -> Option<&str> {
        self.extensions.as_ref()?.get("code")?.as_str()
    }

    /// Like `SdkRequestError::into_public_error`, keep the upstream
    /// message out of the response and map only the error class.
    fn into_public_error(self) -> errors::Error {
        match self.code() {
            Some("UNAUTHORIZED") => errors::Error::unauthorized(
                "Upstream authentication rejected",
            ),
            Some("FORBIDDEN") => {
                errors::Error::forbidden("Upstream authorization rejected")
            }
            Some("NOT_FOUND") => {
                errors::Error::not_found("Upstream resource not found")
            }
            Some("BAD_REQUEST") => {
                errors::Error::bad_request("Upstream request rejected")
            }
            Some(errors::DATABASE_UNAVAILABLE_CODE) => {
                errors::Error::database_unavailable()
            }
            Some("SERVICE_UNAVAILABLE") => {
                errors::Error::service_unavailable(
                    "Upstream dependency unavailable",
                )
            }
            _ => errors::Error::internal_server_error(
                "Upstream protocol error",
            ),
        }
    }
}

/// AuthApp implementation that delegates to tachyon-api
/// REST endpoints via the tachyon-sdk.
///
/// For user-scoped calls (check_policy, get_user, etc.),
/// the caller's original JWT should be forwarded so that
/// tachyon-api evaluates the correct user's policies.
/// Use `with_caller_token()` to create a request-scoped
/// instance that carries the user's token.
pub struct SdkAuthApp {
    service: ServiceEndpoint,
    /// An explicit request credential, independent of the process identity.
    caller_token: Option<String>,
}

/// tachyon-api evaluates these for a user named in the body, authorized
/// by Library's own credential (`auth:EvaluatePoliciesForUser`), so a
/// caller's resource-bound token never has to be forwarded.
const CHECK_POLICIES_FOR_USER_PATH: &str =
    "/v1/auth/policies/check-for-user";
const CHECK_RESOURCE_POLICY_FOR_USER_PATH: &str =
    "/v1/auth/policies/check-for-resource-for-user";

tokio::task_local! {
    /// Bearer token of the request currently being handled.
    ///
    /// tachyon-api authenticates every operator lookup, but the
    /// organization-resolution path runs deep inside use cases that
    /// have no request context of their own. Carrying the credential
    /// in task-local storage lets those calls authenticate as the
    /// requester without threading a parameter through every use case.
    ///
    /// Set by [`caller_token_scope`] at the HTTP boundary.
    static REQUEST_CALLER_TOKEN: Option<String>;
}

/// Run `future` with `token` recorded as the request's caller credential.
pub async fn caller_token_scope<F>(
    token: Option<String>,
    future: F,
) -> F::Output
where
    F: std::future::Future,
{
    REQUEST_CALLER_TOKEN.scope(token, future).await
}

/// Extract the bearer credential from an `Authorization` header.
///
/// The scheme is matched case-insensitively, as required by RFC 9110 and
/// as the `Authorization<Bearer>` extractor already does. Matching it
/// exactly here would drop the credential for a request the extractor
/// authenticates, silently downgrading the lookup to the process-level
/// token.
fn bearer_token_from_headers(
    headers: &axum::http::HeaderMap,
) -> Option<String> {
    let value = headers
        .get(axum::http::header::AUTHORIZATION)?
        .to_str()
        .ok()?;
    let (scheme, token) = value.split_once(char::is_whitespace)?;
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return None;
    }

    let token = token.trim();
    (!token.is_empty()).then(|| token.to_string())
}

/// Record the request's `Authorization` bearer credential for the
/// duration of the request so downstream SDK calls can authenticate as
/// the caller.
pub async fn caller_token_middleware(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let token = bearer_token_from_headers(request.headers());

    caller_token_scope(token, next.run(request)).await
}

/// The caller credential of the request currently being handled, if any.
pub(crate) fn request_caller_token() -> Option<String> {
    REQUEST_CALLER_TOKEN
        .try_with(|token| token.clone())
        .ok()
        .flatten()
}

/// The claims of a JWT, read without checking its signature: enough to
/// choose how to ask tachyon-api, never to decide who the caller is.
fn unverified_claims<T: serde::de::DeserializeOwned>(
    token: &str,
) -> Option<T> {
    let mut parts = token.split('.');
    let (Some(_), Some(payload), Some(_), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    let bytes =
        URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Whether `token` is an OAuth access token issued for a resource
/// (RFC 8707) rather than to its client.
///
/// Library is the resource such a token names. tachyon-api rejects it,
/// deliberately, so it cannot be replayed there; forwarding it would
/// also be the token passthrough MCP forbids. This only decides *how*
/// Library talks to tachyon-api for the caller. Who the caller is still
/// comes from the verified executor, and the extractors check that the
/// audience is Library's own resource.
pub(crate) fn is_resource_bound_token(token: &str) -> bool {
    #[derive(Deserialize)]
    struct Claims {
        #[serde(default)]
        aud: Option<serde_json::Value>,
        #[serde(default)]
        client_id: Option<String>,
    }

    let Some(claims) = unverified_claims::<Claims>(token) else {
        return false;
    };
    // Cognito tokens and API keys carry no client_id claim of this kind.
    let Some(client_id) = claims.client_id else {
        return false;
    };
    match claims.aud {
        None => false,
        Some(serde_json::Value::String(aud)) => aud != client_id,
        Some(serde_json::Value::Array(auds)) => {
            !(auds.len() == 1 && auds[0].as_str() == Some(&client_id))
        }
        Some(_) => true,
    }
}

/// `token` if it may be sent to tachyon-api, or `None` for a
/// resource-bound token, which must never leave Library.
fn forwardable(token: &str) -> Option<&str> {
    (!is_resource_bound_token(token)).then_some(token)
}

/// What a per-call token must be allowed before Library confirms that a
/// chosen user is a member of the organization.
///
/// Tachyon never lets such a token attempt an `auth:` action, so the
/// directory's own `auth:FindAllUsers` cannot be asked. The policy that
/// grants it to an organization's members (LibraryUserPolicy) also grants
/// this one, and no repository role grants either.
const MEMBER_LOOKUP_ACTION: &str = "library:CreateRepo";

/// The tenant a delegated decision is evaluated in: the caller's
/// organization. `None` leaves it to tachyon-api, which then evaluates in
/// the calling (platform) tenant.
fn delegated_tenant_id(
    multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
) -> Option<String> {
    multi_tenancy
        .get_operator_id()
        .ok()
        .map(|id| id.to_string())
}

/// Insert `Authorization: Bearer` unless the token must not be forwarded.
/// Without it tachyon-api answers 401, so a caller-scoped call fails
/// closed instead of running with Library's own credential.
fn insert_bearer(headers: &mut reqwest::header::HeaderMap, token: &str) {
    if let Some(token) = forwardable(token) {
        if let Ok(value) = format!("Bearer {token}").parse() {
            headers.insert("Authorization", value);
        }
    }
}

impl Debug for SdkAuthApp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SdkAuthApp")
            .field("base_url", &self.service.base_url)
            .finish()
    }
}

impl SdkAuthApp {
    pub fn new(
        base_url: impl Into<String>,
        default_operator_id: &TenantId,
        auth_token: impl Into<String>,
    ) -> Self {
        Self {
            service: ServiceEndpoint::new(
                base_url.into(),
                default_operator_id,
                auth_token.into(),
            ),
            caller_token: None,
        }
    }

    /// Create a request-scoped instance that uses the
    /// caller's original Bearer token for tachyon-api calls.
    /// This ensures user-scoped operations (check_policy,
    /// get_user, etc.) evaluate the correct user's policies.
    pub fn with_caller_token(&self, token: &str) -> Self {
        Self {
            service: self.service.clone(),
            caller_token: Some(token.to_string()),
        }
    }

    /// Base URL and process credential for calls the service makes on
    /// its own behalf rather than for a caller.
    ///
    /// Deliberately the process token and not `request_caller_token`:
    /// background work such as translating a repo's schema is billed
    /// to the platform, and must not run with the permissions of
    /// whoever happened to trigger it.
    pub fn service_endpoint(&self) -> ServiceEndpoint {
        self.service.clone()
    }

    fn caller_bearer(&self) -> Option<String> {
        request_caller_token().or_else(|| self.caller_token.clone())
    }

    async fn auth_token(&self) -> errors::Result<String> {
        match &self.caller_token {
            Some(token) => Ok(token.clone()),
            None => self.service.token().await,
        }
    }

    /// Whether tachyon-api has `flag` on for the tenant of `multi_tenancy`.
    ///
    /// The probe action is deliberately one that no flag names, so an
    /// unregistered `flag` reads as off instead of falling back to a
    /// broader key.
    pub async fn feature_enabled(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
        multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
        flag: &str,
    ) -> errors::Result<bool> {
        use tachyon_sdk::models::{
            ActionEvaluationRequest, EvaluateActionsRequest,
        };
        let config = self
            .sdk_config_with_context(executor, multi_tenancy)
            .await?;
        let mut entry = ActionEvaluationRequest::new(
            "library_release:View".to_string(),
        );
        entry.resource_pattern = Some(Some(flag.to_string()));
        let mut request = EvaluateActionsRequest::new();
        request.actions = Some(vec![entry]);
        let response =
            tachyon_sdk::apis::feature_flags_api::evaluate_actions(
                &config, request,
            )
            .await
            .map_err(|error| {
                errors::Error::service_unavailable(format!(
                    "feature flag evaluation failed: {error}"
                ))
            })?;
        Ok(response.results.iter().any(|result| result.feature_enabled))
    }

    pub(crate) fn base_url(&self) -> &str {
        &self.service.base_url
    }

    // ---- SDK Configuration builders ----

    /// Build an SDK Configuration that sends `headers` on every
    /// request, over a client shared with anything else sending
    /// exactly those headers.
    fn configuration(
        &self,
        headers: reqwest::header::HeaderMap,
    ) -> Configuration {
        Configuration {
            base_path: self.service.base_url.clone(),
            user_agent: Some(SDK_USER_AGENT.to_string()),
            client: TACHYON_CLIENT.clone(),
            basic_auth: None,
            oauth_access_token: None,
            bearer_access_token: None,
            api_key: None,
            headers: sensitive(headers),
        }
    }

    /// Open a connection to tachyon-api in the shared client's pool.
    ///
    /// Meant for start-up: the first request after a cold start otherwise
    /// pays for the TCP and TLS handshake itself. Any outcome is fine --
    /// the response is discarded, and a failure leaves the first request
    /// to connect as it always has.
    pub async fn warm_connection(&self, timeout: Duration) {
        let url = format!(
            "{}/health",
            self.service.base_url.trim_end_matches('/')
        );
        match TACHYON_CLIENT.get(url).timeout(timeout).send().await {
            Ok(response) => {
                let _ = response.bytes().await;
            }
            Err(error) => {
                tracing::info!(
                    timeout = error.is_timeout(),
                    connect = error.is_connect(),
                    "tachyon-api warm-up connection failed; the first request will connect"
                );
            }
        }
    }

    /// Build an SDK Configuration for public endpoints that
    /// do not require authentication (e.g. verify, oauth-config).
    fn sdk_config_public(&self) -> Configuration {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "x-operator-id",
            self.service.operator_id.parse().unwrap(),
        );

        self.configuration(headers)
    }

    /// Build an SDK Configuration for public endpoints
    /// scoped to a specific tenant (no Authorization header).
    fn sdk_config_public_for_tenant(
        &self,
        tenant_id: &TenantId,
    ) -> Configuration {
        let mut headers = reqwest::header::HeaderMap::new();
        headers
            .insert("x-operator-id", tenant_id.as_str().parse().unwrap());

        self.configuration(headers)
    }

    /// Build an SDK Configuration scoped to `tenant_id` and
    /// authenticated as the current request's caller when one is
    /// known, falling back to the process-level credential otherwise.
    ///
    /// This is what [`sdk_config_with_context`] produces for a user
    /// executor inside a tenant scope, for the endpoints whose trait
    /// signature carries no executor to derive it from.
    ///
    /// [`sdk_config_with_context`]: Self::sdk_config_with_context
    async fn sdk_config_as_caller_for_tenant(
        &self,
        tenant_id: &TenantId,
    ) -> errors::Result<Configuration> {
        let token = match self.caller_bearer() {
            Some(token) => token,
            None => self.service.token().await?,
        };
        let mut headers = reqwest::header::HeaderMap::new();
        insert_bearer(&mut headers, &token);
        headers
            .insert("x-operator-id", tenant_id.as_str().parse().unwrap());
        Ok(self.configuration(headers))
    }

    async fn sdk_config_as_caller(&self) -> errors::Result<Configuration> {
        match self.caller_bearer() {
            Some(token) => Ok(self.sdk_config_with_token(&token)),
            None => self.sdk_config_as_service().await,
        }
    }

    /// Build an SDK Configuration using an explicit bearer token.
    fn sdk_config_with_token(&self, token: &str) -> Configuration {
        let mut headers = reqwest::header::HeaderMap::new();
        insert_bearer(&mut headers, token);
        headers.insert(
            "x-operator-id",
            self.service.operator_id.parse().unwrap(),
        );

        self.configuration(headers)
    }

    /// Build an SDK Configuration with the default operator
    /// header. Used for methods that don't take
    /// executor/multi-tenancy context.
    async fn sdk_config(&self) -> errors::Result<Configuration> {
        Ok(self.sdk_config_with_token(&self.auth_token().await?))
    }

    /// Build an SDK Configuration with auth headers derived
    /// from executor and multi-tenancy context.
    ///
    /// The bearer follows the executor. A user executor means the call
    /// is a decision about what *that user* may do, so it carries the
    /// caller's own credential and tachyon-api evaluates the user's
    /// policies. A system executor means internal provisioning, which
    /// keeps the process-level credential.
    ///
    /// The `x-user-id` header below cannot stand in for the caller:
    /// tachyon-api only honours it in debug builds running with
    /// `ENVIRONMENT=development|test`, so in production every context
    /// call used to resolve to this service account no matter which
    /// user was acting.
    ///
    /// An anonymous executor sends no credential at all, and tachyon-api
    /// answers 401. Lending it the process credential made every
    /// anonymous request run upstream as Library's service account in the
    /// platform tenant. Work that really is Library's own uses
    /// [`sdk_config_as_service`](Self::sdk_config_as_service) or a system
    /// executor, never an absent caller.
    async fn sdk_config_with_context(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
        multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
    ) -> errors::Result<Configuration> {
        let mut headers = reqwest::header::HeaderMap::new();
        if let Some(identity) = executor.workload_identity() {
            if multi_tenancy.operator_id().as_ref()
                != Some(&identity.tenant_id)
            {
                return Err(errors::Error::forbidden(
                    "Workload tenant mismatch",
                ));
            }
        }
        if let Some(bearer) = self.context_bearer(executor).await? {
            insert_bearer(&mut headers, &bearer);
        }
        Self::insert_tenant_headers(&mut headers, multi_tenancy);

        if executor.is_user() {
            if let Ok(user_id) = executor.get_user_id() {
                if let Ok(val) = user_id.to_string().parse() {
                    headers.insert("x-user-id", val);
                }
            }
        }

        Ok(self.configuration(headers))
    }

    /// An external executor must never borrow the process identity if its
    /// caller credential was lost, for example across a spawned task.
    async fn context_bearer(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
    ) -> errors::Result<Option<String>> {
        if executor.is_user() || executor.is_service_account() {
            let token = self.caller_bearer().ok_or_else(|| {
                errors::Error::unauthenticated(
                    "Caller credential is missing",
                )
            })?;
            if executor.workload_identity().is_some()
                && !is_workload_token(&token)
            {
                return Err(errors::Error::unauthenticated(
                    "Workload credential is missing",
                ));
            }
            Ok(Some(token))
        } else if executor.is_system_user() {
            Ok(Some(self.service.token().await?))
        } else {
            Ok(None)
        }
    }

    /// `x-operator-id`, plus `x-platform-id` when it differs.
    fn insert_tenant_headers(
        headers: &mut reqwest::header::HeaderMap,
        multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
    ) {
        let resolved_op = multi_tenancy.get_operator_id().ok();

        if let Some(ref op_id) = resolved_op {
            if let Ok(val) = op_id.to_string().parse() {
                headers.insert("x-operator-id", val);
            }
        }

        if let Some(ref platform_id) = multi_tenancy.platform_id() {
            let same_as_operator =
                resolved_op.as_ref() == Some(platform_id);
            if !same_as_operator {
                if let Ok(val) = platform_id.to_string().parse() {
                    headers.insert("x-platform-id", val);
                }
            }
        }
    }

    /// Library's own credential, for asking tachyon-api about a verified
    /// user without their token.
    ///
    /// The service key verifies only in Library's platform tenant, so the
    /// request is scoped there and the organization the decision is for
    /// travels as `tenantId` in the body (see `delegated_tenant_id`);
    /// tachyon-api checks that it descends from this tenant.
    async fn sdk_config_as_service(&self) -> errors::Result<Configuration> {
        Ok(self.sdk_config_with_token(&self.service.token().await?))
    }

    async fn sdk_config_for_tenant(
        &self,
        tenant_id: &TenantId,
    ) -> errors::Result<Configuration> {
        let mut headers = reqwest::header::HeaderMap::new();
        insert_bearer(&mut headers, &self.auth_token().await?);
        headers
            .insert("x-operator-id", tenant_id.as_str().parse().unwrap());
        Ok(self.configuration(headers))
    }

    // ---- Raw REST helpers ----

    /// Make a GET request and deserialize the response.
    async fn rest_get<T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
    ) -> errors::Result<T> {
        Self::rest_get_typed(config, path).await.map_err(Into::into)
    }

    /// Make a GET request with query params.
    async fn rest_get_query<T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
        query: &[(&str, &str)],
    ) -> errors::Result<T> {
        Self::rest_get_query_typed(config, path, query)
            .await
            .map_err(Into::into)
    }

    async fn rest_get_typed<T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
    ) -> Result<T, SdkRequestError> {
        Self::rest_get_query_with_policy(
            config,
            path,
            &[],
            SDK_GET_RETRY_POLICY,
        )
        .await
    }

    async fn rest_get_query_typed<T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, SdkRequestError> {
        Self::rest_get_query_with_policy(
            config,
            path,
            query,
            SDK_GET_RETRY_POLICY,
        )
        .await
    }

    async fn rest_get_query_with_policy<T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
        query: &[(&str, &str)],
        policy: SdkGetRetryPolicy,
    ) -> Result<T, SdkRequestError> {
        let started_at = Instant::now();
        let mut last_error = SdkRequestError::Transport {
            retryable: true,
            timeout: true,
            connect: false,
            attempts: 0,
        };

        for attempt in 0..policy.max_attempts.max(1) {
            let Some(remaining_budget) =
                policy.total_budget.checked_sub(started_at.elapsed())
            else {
                return Err(last_error);
            };
            if remaining_budget.is_zero() {
                return Err(last_error);
            }

            let response = config
                .client
                .get(format!("{}{}", config.base_path, path))
                .query(query)
                .timeout(policy.per_attempt_timeout.min(remaining_budget))
                .send_with(config)
                .await;

            match response {
                Ok(response) => {
                    return handle_rest_response(response)
                        .await
                        .map_err(|error| error.with_attempts(attempt + 1))
                }
                Err(error) => {
                    last_error = SdkRequestError::transport(&error)
                        .with_attempts(attempt + 1);
                    if !last_error.retryable()
                        || attempt + 1 >= policy.max_attempts.max(1)
                    {
                        return Err(last_error);
                    }
                }
            }

            let exponent =
                u32::try_from(attempt).unwrap_or(u32::MAX).min(8);
            let backoff = policy
                .base_delay
                .saturating_mul(2_u32.saturating_pow(exponent));
            let jitter_millis =
                u64::try_from(policy.max_jitter.as_millis())
                    .unwrap_or(u64::MAX);
            let jitter = if jitter_millis == 0 {
                Duration::ZERO
            } else {
                Duration::from_millis(
                    rand::random::<u64>() % (jitter_millis + 1),
                )
            };
            let delay = backoff.saturating_add(jitter);
            let Some(remaining_budget) =
                policy.total_budget.checked_sub(started_at.elapsed())
            else {
                return Err(last_error);
            };
            if delay >= remaining_budget {
                return Err(last_error);
            }
            tokio::time::sleep(delay).await;
        }

        Err(last_error)
    }

    /// Make a POST request with a JSON body.
    async fn rest_post<B: Serialize, T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
        body: &B,
    ) -> errors::Result<T> {
        let resp = config
            .client
            .post(format!("{}{}", config.base_path, path))
            .json(body)
            .send_with(config)
            .await
            .map_err(|error| SdkRequestError::transport(&error))?;
        handle_rest_response(resp).await.map_err(Into::into)
    }

    /// Make a POST request whose success carries no body.
    ///
    /// `rest_post` insists on decoding a JSON response, which turns a
    /// `204 No Content` — the documented success of revoke — into a
    /// decode error.
    async fn rest_post_no_content<B: Serialize>(
        config: &Configuration,
        path: &str,
        body: &B,
    ) -> errors::Result<()> {
        let resp = config
            .client
            .post(format!("{}{}", config.base_path, path))
            .json(body)
            .send_with(config)
            .await
            .map_err(|error| SdkRequestError::transport(&error))?;
        if !resp.status().is_success() {
            return Err(rejected(resp).await.into());
        }
        Ok(())
    }

    /// Make a POST request while retaining safe downstream diagnostics.
    async fn rest_post_observed<
        B: Serialize,
        T: serde::de::DeserializeOwned,
    >(
        config: &Configuration,
        path: &str,
        body: &B,
    ) -> Result<T, SdkRequestFailure> {
        let resp = config
            .client
            .post(format!("{}{}", config.base_path, path))
            .json(body)
            .send_with(config)
            .await
            .map_err(|error| SdkRequestFailure {
                error: SdkRequestError::transport(&error),
                correlation_id: None,
            })?;
        let correlation_id = downstream_correlation_id(resp.headers());
        if !resp.status().is_success() {
            return Err(SdkRequestFailure {
                error: rejected(resp).await,
                correlation_id,
            });
        }
        resp.json::<T>().await.map_err(|_| SdkRequestFailure {
            error: SdkRequestError::decode(),
            correlation_id,
        })
    }

    /// Make a DELETE request.
    async fn rest_delete(
        config: &Configuration,
        path: &str,
    ) -> errors::Result<()> {
        let resp = config
            .client
            .delete(format!("{}{}", config.base_path, path))
            .send_with(config)
            .await
            .map_err(|error| SdkRequestError::transport(&error))?;
        if !resp.status().is_success() {
            return Err(rejected(resp).await.into());
        }
        Ok(())
    }

    // ---- OAuth bootstrap (raw reqwest - IaC not in SDK) ----

    /// OAuth configuration is shared across the process. Always authenticate
    /// as Library, including when a user triggers the initial lookup.
    pub async fn fetch_oauth_config(
        &self,
        tenant_id: &TenantId,
    ) -> errors::Result<OAuthBootstrapConfig> {
        let config = self.sdk_config_as_service().await?;
        let body: OAuthProvidersResp = Self::rest_get_query(
            &config,
            "/v1/iac/oauth-providers",
            &[("tenant_id", tenant_id.as_str())],
        )
        .await?;

        let mut bootstrap = OAuthBootstrapConfig::default();

        for p in body.providers {
            match p.provider.as_str() {
                "github" => {
                    bootstrap.github_credentials = Some(OAuthCredentials {
                        client_id: p.client_id,
                        client_secret: p.client_secret,
                        redirect_uri: p.redirect_uri,
                    });
                    bootstrap.github_webhook_secret = p.webhook_secret;
                }
                "linear" => {
                    bootstrap.linear_credentials = Some(OAuthCredentials {
                        client_id: p.client_id,
                        client_secret: p.client_secret,
                        redirect_uri: p.redirect_uri,
                    });
                    bootstrap.linear_webhook_secret = p.webhook_secret;
                }
                _ => {}
            }
        }

        Ok(bootstrap)
    }

    // ---- Library-specific REST methods (not on AuthApp) ----

    /// Find operators accessible to a user under a platform.
    pub async fn find_operators_by_user(
        &self,
        platform_id: &TenantId,
        user_id: &str,
    ) -> errors::Result<Vec<OperatorResp>> {
        let config = self.sdk_config_public();
        let resp: SdkOperatorsByUserResp = Self::rest_get_query(
            &config,
            "/v1/auth/operators/by-user",
            &[("platform_id", platform_id.as_str()), ("user_id", user_id)],
        )
        .await?;

        let operators = match resp {
            SdkOperatorsByUserResp::Wrapped { operators } => operators,
            SdkOperatorsByUserResp::Bare(operators) => operators,
        };

        Ok(operators.into_iter().map(operator_resp_from_rest).collect())
    }

    /// Get a single operator by ID.
    pub async fn get_operator(
        &self,
        operator_id: &str,
    ) -> errors::Result<Option<OperatorResp>> {
        let config = self.sdk_config().await?;
        let path = format!("/v1/auth/operators/{}", operator_id);
        match Self::rest_get::<SdkOperatorResp>(&config, &path).await {
            Ok(resp) => Ok(Some(operator_resp_from_rest(resp))),
            Err(e) if is_not_found(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Create an operator via REST.
    pub async fn create_operator_rest(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
        multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
        req: &CreateOperatorReq,
    ) -> errors::Result<CreateOperatorResp> {
        let config = self
            .sdk_config_with_context(executor, multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "platformId": req.platform_id,
            "operatorAlias": req.operator_alias,
            "operatorName": req.operator_name,
            "newOperatorOwnerMethod": req.new_operator_owner_method,
            "newOperatorOwnerId": req.new_operator_owner_id,
            "newOperatorOwnerPassword": req.new_operator_owner_password,
        });

        let resp: RestCreateOperatorResp =
            Self::rest_post(&config, "/v1/auth/operators", &body).await?;

        Ok(CreateOperatorResp {
            operator: operator_resp_from_rest(resp.operator),
            owner_id: resp.owner_id,
        })
    }

    /// Invite a user to a tenant via REST.
    ///
    /// `policyIds` are granted in `tenant_id` by tachyon itself: at once
    /// for a user who already exists, and on acceptance for an email
    /// that has no account yet. That is the only way to give a pending
    /// invitee anything, since there is no user to attach a policy to
    /// until they sign up.
    pub async fn invite_user_rest(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
        multi_tenancy: &dyn tachyon_sdk::auth::MultiTenancyAction,
        req: &InviteUserReq,
    ) -> errors::Result<InviteUserOutcome> {
        let config = self
            .sdk_config_with_context(executor, multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "tenantId": req.tenant_id,
            "platformId": req.platform_id,
            "inviteeId": req.invitee_id,
            "inviteeEmail": req.invitee_email,
            "notifyUser": req.notify_user,
            "policyIds": req.policy_ids,
        });

        let resp: RestInviteUserResponse =
            Self::rest_post(&config, "/v1/auth/users/invite", &body)
                .await?;

        invite_outcome_from_rest(resp)
    }

    /// Get an operator by alias within a platform.
    ///
    /// tachyon-api requires authentication on this endpoint, so the
    /// request's caller credential is forwarded when one is available
    /// (see [`caller_token_scope`]). Anonymous requests fall back to
    /// the process-level credential.
    pub async fn get_operator_by_alias(
        &self,
        platform_id: &TenantId,
        alias: &str,
    ) -> errors::Result<OperatorResp> {
        let config = self.sdk_config_as_caller().await?;
        let resp: SdkOperatorResp = Self::rest_get_query_typed(
            &config,
            "/v1/auth/operators/by-alias",
            &[("platform_id", platform_id.as_str()), ("alias", alias)],
        )
        .await
        .map_err(|error| {
            observe_sdk_request_failure(
                "get_operator_by_alias",
                error,
                None,
            );
            if matches!(
                error,
                SdkRequestError::HttpStatus {
                    status: reqwest::StatusCode::NOT_FOUND,
                    ..
                }
            ) {
                errors::Error::not_found("Operator".to_string())
            } else {
                error.into_public_error()
            }
        })?;

        Ok(operator_resp_from_rest(resp))
    }

    /// Verify a bearer token via SDK.
    /// Uses public endpoint (no auth required).
    pub async fn verify_token(&self, token: &str) -> errors::Result<User> {
        if is_workload_token(token) {
            return Err(errors::Error::unauthenticated(
                "A workload identity is not a user session",
            ));
        }
        match self.bootstrap_token(token).await {
            Ok(user) => return Ok(user),
            Err(err) => {
                // Warn, not debug: this fallback drops the tenant list
                // tachyon only reports through `/v1/me`, so a request
                // served this way is authenticated but less informed.
                tracing::warn!(
                    error = %err,
                    "bootstrap token verification failed; falling back to legacy verify"
                );
            }
        }

        let config = self.sdk_config_public();
        let req = tachyon_sdk::models::VerifyRequest {
            token: token.to_string(),
        };

        let resp = tachyon_sdk::apis::auth_verify_api::verify(&config, req)
            .await
            .map_err(sdk_api_err)?;

        let mut user = user_from_sdk_model(&resp.user)?;

        // Legacy verify reports no memberships, and the executor built
        // from this user answers `has_tenant_id` straight from them. An
        // empty list therefore reads as "belongs to nothing" and hides
        // every repository and dataset the caller can actually see, so
        // a tachyon outage would look like a permission change. Resolve
        // the memberships separately instead.
        if user.tenants.is_empty() {
            user.tenants = self.memberships_for(&user).await;
        }

        Ok(mcp_exchange::within_grant(user, token))
    }

    /// Tenant memberships for `user`, or an empty list when they cannot
    /// be resolved. Only used to repair a legacy-verify result, which
    /// carries none of its own.
    async fn memberships_for(&self, user: &User) -> Vec<TenantId> {
        let operator_id = match TenantId::new(&self.service.operator_id) {
            Ok(operator_id) => operator_id,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "cannot resolve tenant memberships: \
                     the default operator id is not a tenant id"
                );
                return Vec::new();
            }
        };

        match self
            .get_user_by_id_full(&operator_id, user.id.as_ref())
            .await
        {
            Ok(Some(full)) => full.tenants,
            Ok(None) => {
                tracing::warn!(
                    user_id = %user.id,
                    "cannot resolve tenant memberships: unknown user"
                );
                Vec::new()
            }
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    user_id = %user.id,
                    "cannot resolve tenant memberships"
                );
                Vec::new()
            }
        }
    }

    /// Verify a bearer token with Tachyon's bootstrap endpoint.
    ///
    /// `/v1/me` accepts Tachyon-issued session JWTs as well as
    /// external IdP tokens and returns tenant memberships, which
    /// Library needs before applying repo visibility checks.
    pub async fn bootstrap_token(
        &self,
        token: &str,
    ) -> errors::Result<User> {
        // Verifying the same bearer again within the cache window
        // costs a round trip to the slowest endpoint on the request
        // path, and a GraphQL query resolving several fields used to
        // pay it once per field.
        let cache_key = token_fingerprint(token);
        if let Some(user) = VERIFIED_USERS.get(&cache_key) {
            return Ok(user);
        }

        // Verification is the one call a resource-bound token may make:
        // it goes to the token's own issuer, which is what verification
        // means, and returns identity only. Everything else refuses it;
        // see `insert_bearer`.
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "Authorization",
            format!("Bearer {token}")
                .parse()
                .map_err(sdk_internal_err)?,
        );

        let config = self.configuration(headers);

        // Observed like every other upstream call: this one decides
        // whether a request is served with the caller's tenant list or
        // without it, and its failures are otherwise indistinguishable
        // — a refused connection and a 503 both surface as
        // `ServiceUnavailable`.
        let resp: BootstrapResponse = Self::rest_get_typed(
            &config, "/v1/me",
        )
        .await
        .map_err(|error| {
            observe_sdk_request_failure("bootstrap_token", error, None);
            error.into_public_error()
        })?;

        let user = mcp_exchange::within_grant(
            user_from_bootstrap_response(&resp)?,
            token,
        );
        // Only a verification that succeeded is reused. Caching a
        // failure would hold an upstream hiccup against the caller for
        // the rest of the window.
        VERIFIED_USERS.insert_until(
            cache_key,
            user.clone(),
            token_cache_ttl(token),
        );
        Ok(user)
    }

    /// Call `/v1/me` using the current `auth_token` and return
    /// the full user with all tenant memberships.
    ///
    /// Unlike `get_user_by_id_full`, this uses no
    /// `x-operator-id` header so tachyon returns memberships
    /// across all platforms, not just the Library platform.
    /// Use this when you need the caller's complete tenant
    /// list (e.g. onboarding wizard seed candidates).
    pub async fn get_caller_user(&self) -> errors::Result<User> {
        let token = self.auth_token().await?;
        if is_workload_token(&token) {
            return Err(errors::Error::unauthenticated(
                "A workload identity is not a user session",
            ));
        }
        self.bootstrap_token(&token).await
    }

    /// Verify a public API key via REST.
    pub async fn verify_api_key(
        &self,
        tenant_id: &TenantId,
        api_key: &str,
    ) -> errors::Result<ServiceAccount> {
        let config = self.sdk_config().await?;
        let body = serde_json::json!({
            "tenantId": tenant_id.as_str(),
            "apiKey": api_key,
        });

        let resp: RestVerifyApiKeyResp =
            Self::rest_post(&config, "/v1/auth/api-keys/verify", &body)
                .await?;

        let id: ServiceAccountId =
            resp.service_account_id.parse().map_err(|e| {
                sdk_internal_err(format!("Invalid service account id: {e}"))
            })?;
        let sa_tenant_id = TenantId::new(&resp.tenant_id)?;

        Ok(ServiceAccount {
            id,
            tenant_id: sa_tenant_id,
            name: resp.name.clone(),
            created_at: chrono::Utc::now(),
        })
    }

    /// Sign in with platform via SDK.
    pub async fn sign_in_with_platform(
        &self,
        platform_id: &str,
        access_token: &str,
        allow_sign_up: Option<bool>,
        email: Option<&str>,
        name: Option<&str>,
    ) -> errors::Result<User> {
        let req = tachyon_sdk::models::SignInWithPlatformRequest {
            platform_id: platform_id.to_string(),
            access_token: access_token.to_string(),
            allow_sign_up: Some(allow_sign_up),
            email: Some(email.map(|s| s.to_string())),
            name: Some(name.map(|s| s.to_string())),
        };

        let resp = self.post_sign_in_with_platform(req).await?;

        user_from_sdk_model(&resp.user)
    }

    async fn post_sign_in_with_platform(
        &self,
        req: tachyon_sdk::models::SignInWithPlatformRequest,
    ) -> errors::Result<tachyon_sdk::models::SignInWithPlatformResponse>
    {
        let url = format!(
            "{}/auth/v1beta/sign-in-with-platform",
            self.service.base_url
        );
        let resp = TACHYON_CLIENT
            .post(url)
            .header(
                reqwest::header::AUTHORIZATION,
                format!("Bearer {}", self.auth_token().await?),
            )
            .header("x-operator-id", self.service.operator_id.as_str())
            .json(&req)
            .send()
            .await
            .map_err(|error| SdkRequestError::transport(&error))?;

        handle_rest_response(resp).await.map_err(Into::into)
    }

    /// Search user by username via REST.
    pub async fn find_user_by_username(
        &self,
        username: &str,
    ) -> errors::Result<Option<User>> {
        let config = self.sdk_config().await?;
        let path = format!(
            "/v1/auth/users/search/by-username?username={}",
            username
        );
        match Self::rest_get::<RestUserResponse>(&config, &path).await {
            Ok(resp) => user_from_rest_user_response(&resp).map(Some),
            Err(e) if is_not_found(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Find user-policy mappings by resource scope via REST.
    ///
    /// Uses a public (unauthenticated) config because this is a
    /// read-only query that does not require a Bearer token.
    /// The schema-level `auth_token` (`SERVICE_AUTH_TOKEN`) may
    /// be a placeholder like `dummy-token` which production
    /// tachyon-api rejects as an invalid JWT.
    pub async fn find_user_policy_mappings_by_resource_scope(
        &self,
        tenant_id: &TenantId,
        resource_trn: &str,
    ) -> errors::Result<Vec<UserPolicy>> {
        let config = self.sdk_config_public_for_tenant(tenant_id);
        let resp: RestUserPolicyMappingsResp = Self::rest_get_query(
            &config,
            "/v1/auth/user-policy-mappings",
            &[
                ("tenantId", tenant_id.as_str()),
                ("resourceScope", resource_trn),
            ],
        )
        .await?;

        resp.mappings
            .into_iter()
            .map(|m| {
                let assigned_at =
                    chrono::DateTime::parse_from_rfc3339(&m.assigned_at)
                        .map_err(sdk_internal_err)?
                        .with_timezone(&chrono::Utc);

                let policy_id: PolicyId =
                    m.policy_id.parse().map_err(|e| {
                        sdk_internal_err(format!("Invalid policy_id: {e}"))
                    })?;

                let user_id: UserId = m.user_id.parse().map_err(|e| {
                    sdk_internal_err(format!("Invalid user_id: {e}"))
                })?;
                Ok(UserPolicy {
                    user_id,
                    tenant_id: TenantId::new(&m.tenant_id)?,
                    policy_id,
                    resource_scope: m.resource_scope.flatten(),
                    assigned_at,
                })
            })
            .collect()
    }

    /// List the policies attached to a user inside a tenant.
    ///
    /// `GET /v1/auth/users/{user_id}/policies?tenantId=...`, the same
    /// endpoint `tachyon org users policies` reads. Policy evaluation
    /// (`evaluate_policies_batch`, `check_policy`) only ever answers
    /// for the caller, so this is the one way to ask what somebody
    /// *else* has been granted.
    ///
    /// Reads as the caller rather than the service account: the
    /// service account belongs to the Library platform tenant and is
    /// rejected in a per-organization scope.
    pub async fn list_user_policies_in_tenant(
        &self,
        user_id: &UserId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<PolicyId>> {
        let config =
            self.sdk_config_as_caller_for_tenant(tenant_id).await?;
        let resp =
            tachyon_sdk::apis::auth_user_policies_api::list_user_policies(
                &config,
                user_id.as_ref(),
                Some(tenant_id.as_str()),
            )
            .await
            .map_err(sdk_api_err)?;

        Ok(resp.policy_ids.into_iter().map(PolicyId::from).collect())
    }

    /// Get user by ID with tenant list via SDK.
    /// The tenants `user_id` belongs to, as tachyon reports them to
    /// Library's own credential. A token issued for Library carries only
    /// its client's tenant (ADR-0104); this is the caller's full list, for
    /// listings that then ask delegated evaluation about each tenant.
    pub async fn memberships_as_service(
        &self,
        user_id: &str,
    ) -> errors::Result<Vec<TenantId>> {
        match tachyon_sdk::apis::auth_users_api::get_user(
            &self.sdk_config_as_service().await?,
            user_id,
        )
        .await
        {
            Ok(resp) => {
                let user = user_from_sdk_user_response(&resp)?;
                if user.id().as_str() != user_id {
                    return Err(
                        SdkRequestError::decode().into_public_error()
                    );
                }
                Ok(user.tenants)
            }
            Err(tachyon_sdk::apis::Error::ResponseError(resp))
                if resp.status == reqwest::StatusCode::NOT_FOUND =>
            {
                Ok(Vec::new())
            }
            Err(e) => Err(sdk_api_err(e)),
        }
    }

    /// Record that the tenant in `scope` lets Library evaluate policies
    /// for its users (tachyon ADR-0177), as the signed-in administrator
    /// importing it.
    ///
    /// An OAuth token issued for Library (MCP, CLI sign-in) is never
    /// forwarded: Library asks tachyon about its user with its own
    /// credential. For a tenant on another platform tachyon answers only
    /// once that tenant has consented, and without it every such caller is
    /// refused there, whatever their own permissions are. Idempotent.
    pub async fn consent_to_delegated_evaluation(
        &self,
        executor: &dyn tachyon_sdk::auth::ExecutorAction,
        scope: &dyn tachyon_sdk::auth::MultiTenancyAction,
    ) -> errors::Result<()> {
        const OPERATION: &str = "consent_to_delegated_evaluation";
        let Some(account) = self.service.account()? else {
            tracing::warn!(
                "Library runs on a static key; delegation consent skipped"
            );
            return Ok(());
        };
        let config = self.sdk_config_with_context(executor, scope).await?;
        let response = config
            .client
            .post(format!(
                "{}/v1/auth/delegation-consents",
                config.base_path
            ))
            .json(&serde_json::json!({
                "serviceAccountId": account.to_string(),
            }))
            .send_with(&config)
            .await;
        // Success is `204` with no body to decode.
        let (error, correlation_id) = match response {
            Ok(response) if response.status().is_success() => return Ok(()),
            Ok(response) => {
                let correlation_id =
                    downstream_correlation_id(response.headers());
                (rejected(response).await, correlation_id)
            }
            Err(error) => (SdkRequestError::transport(&error), None),
        };
        observe_scope_rejection(OPERATION, error, scope);
        observe_sdk_request_failure(
            OPERATION,
            error,
            correlation_id.as_deref(),
        );
        Err(error.into_public_error())
    }

    pub async fn get_user_by_id_full(
        &self,
        operator_id: &TenantId,
        user_id: &str,
    ) -> errors::Result<Option<User>> {
        let config = self.sdk_config_for_tenant(operator_id).await?;
        match tachyon_sdk::apis::auth_users_api::get_user(&config, user_id)
            .await
        {
            Ok(resp) => user_from_sdk_user_response(&resp).map(Some),
            Err(tachyon_sdk::apis::Error::ResponseError(resp))
                if resp.status == reqwest::StatusCode::NOT_FOUND =>
            {
                Ok(None)
            }
            Err(e) => Err(sdk_api_err(e)),
        }
    }
}

// ---- REST response types for endpoints not in SDK ----

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SdkOperatorResp {
    id: String,
    name: String,
    operator_name: String,
    platform_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum SdkOperatorsByUserResp {
    Wrapped { operators: Vec<SdkOperatorResp> },
    Bare(Vec<SdkOperatorResp>),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestCreateOperatorResp {
    operator: SdkOperatorResp,
    owner_id: String,
}

#[derive(Debug, Deserialize)]
struct RestUserResponse {
    id: String,
    email: Option<String>,
    name: Option<String>,
    role: String,
    #[serde(default)]
    tenants: Vec<String>,
}

/// `POST /v1/auth/users/invite` answers with a wrapper, not a user:
/// `user` is absent when an email without an account was invited.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestInviteUserResponse {
    #[serde(default)]
    invitation_sent: bool,
    email: Option<String>,
    user: Option<RestUserResponse>,
}

/// What an invitation did upstream.
#[derive(Debug, Clone)]
pub enum InviteUserOutcome {
    /// An existing account was given access to the tenant.
    TenantAccessGranted(Box<User>),
    /// No account had the email, so an invitation was recorded and sent;
    /// the invitee joins when they first sign in.
    InvitationSent { email: Option<String> },
}

fn invite_outcome_from_rest(
    resp: RestInviteUserResponse,
) -> errors::Result<InviteUserOutcome> {
    match resp.user {
        Some(user) => Ok(InviteUserOutcome::TenantAccessGranted(Box::new(
            user_from_rest_user_response(&user)?,
        ))),
        None if resp.invitation_sent => {
            Ok(InviteUserOutcome::InvitationSent { email: resp.email })
        }
        None => Err(sdk_internal_err(
            "invite response carried neither a user nor a sent invitation",
        )),
    }
}

#[derive(Debug, Deserialize)]
struct BootstrapResponse {
    user: BootstrapUser,
    tenants: Vec<BootstrapTenant>,
}

#[derive(Debug, Deserialize)]
struct BootstrapUser {
    id: String,
    email: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BootstrapTenant {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestVerifyApiKeyResp {
    service_account_id: String,
    tenant_id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
struct RestUserPolicyMappingsResp {
    mappings: Vec<RestUserPolicyMapping>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestUserPolicyMapping {
    user_id: String,
    tenant_id: String,
    policy_id: String,
    resource_scope: Option<Option<String>>,
    assigned_at: String,
}

#[derive(Debug, Deserialize)]
struct RestOAuthTokenListResp {
    tokens: Vec<RestOAuthToken>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestOAuthToken {
    provider: String,
    access_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestOAuthTokenDetail {
    provider: String,
    provider_user_id: String,
    access_token: String,
    refresh_token: Option<Option<String>>,
    expires_at: String,
}

// ---- Public DTOs (used by callers outside this module) ----

/// Response DTO for operator
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperatorResp {
    pub id: String,
    pub name: String,
    pub operator_name: String,
    pub platform_id: String,
}

/// Request DTO for creating an operator
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOperatorReq {
    pub platform_id: String,
    pub operator_alias: Option<String>,
    pub operator_name: String,
    pub new_operator_owner_method: String,
    pub new_operator_owner_id: String,
    pub new_operator_owner_password: Option<String>,
}

/// Response DTO for creating an operator
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOperatorResp {
    pub operator: OperatorResp,
    pub owner_id: String,
}

/// Request DTO for inviting a user
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteUserReq {
    pub platform_id: Option<String>,
    pub tenant_id: String,
    pub invitee_id: Option<String>,
    pub invitee_email: Option<String>,
    pub notify_user: Option<bool>,
    /// Policies tachyon grants in `tenant_id` with the invitation.
    pub policy_ids: Vec<String>,
}

// ---- OAuth bootstrap types (IaC-specific) ----

/// Response from `GET /v1/iac/oauth-providers`
#[derive(Debug, Deserialize)]
struct OAuthProvidersResp {
    providers: Vec<OAuthProviderItemResp>,
}

#[derive(Debug, Deserialize)]
struct OAuthProviderItemResp {
    provider: String,
    client_id: String,
    client_secret: String,
    redirect_uri: String,
    webhook_secret: Option<String>,
}

/// OAuth credentials for a single provider
#[derive(Debug, Clone)]
pub struct OAuthCredentials {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_uri: String,
}

/// Bootstrap configuration fetched via REST.
#[derive(Debug, Clone, Default)]
pub struct OAuthBootstrapConfig {
    pub github_credentials: Option<OAuthCredentials>,
    pub github_webhook_secret: Option<String>,
    pub linear_credentials: Option<OAuthCredentials>,
    pub linear_webhook_secret: Option<String>,
}

// ---- Helpers ----

fn sdk_internal_err(msg: impl std::fmt::Display) -> errors::Error {
    errors::Error::internal_server_error(format!(
        "SDK integration error: {msg}"
    ))
}

/// Record the scope a refused request carried. The public error says only
/// "Upstream authorization rejected"; the platform and operator sent are what
/// tell a missing grant from a scope on the wrong platform.
fn observe_scope_rejection(
    operation: &'static str,
    error: SdkRequestError,
    multi_tenancy: &dyn auth::MultiTenancyAction,
) {
    if error.status() != Some(reqwest::StatusCode::FORBIDDEN) {
        return;
    }
    tracing::warn!(
        operation,
        platform_id = multi_tenancy
            .platform_id()
            .map(|id| id.to_string())
            .unwrap_or_default(),
        operator_id = multi_tenancy
            .operator_id()
            .map(|id| id.to_string())
            .unwrap_or_default(),
        "upstream refused the request's scope"
    );
}

fn observe_sdk_request_failure(
    operation: &'static str,
    error: SdkRequestError,
    correlation_id: Option<&str>,
) {
    debug_assert!(error.attempts() > 0);
    tracing::warn!(
        operation,
        error_kind = error.error_kind(),
        http_status = error.status().map(|status| status.as_u16()),
        upstream_request_id = correlation_id.unwrap_or(""),
        attempts = error.attempts(),
        retryable = error.retryable(),
        timeout = error.timeout(),
        connect = error.connect(),
        "upstream SDK request failed"
    );

    let mut data: BTreeMap<String, sentry::protocol::Value> = [
        ("operation".to_string(), operation.into()),
        ("error_kind".to_string(), error.error_kind().into()),
        ("attempts".to_string(), error.attempts().into()),
        ("retryable".to_string(), error.retryable().into()),
        ("timeout".to_string(), error.timeout().into()),
        ("connect".to_string(), error.connect().into()),
    ]
    .into_iter()
    .collect();
    if let Some(status) = error.status() {
        data.insert("http_status".to_string(), status.as_u16().into());
    }
    if let Some(correlation_id) = correlation_id {
        data.insert(
            "upstream_request_id".to_string(),
            correlation_id.into(),
        );
    }

    sentry::add_breadcrumb(sentry::Breadcrumb {
        category: Some("sdk_auth".to_string()),
        message: Some("upstream SDK request failed".to_string()),
        level: sentry::Level::Warning,
        data,
        ..Default::default()
    });
}

fn downstream_correlation_id(
    headers: &reqwest::header::HeaderMap,
) -> Option<String> {
    headers
        .get(telemetry::http::REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 128
                && value.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric()
                        || matches!(byte, b'-' | b'_' | b':' | b'.')
                })
        })
        .map(ToOwned::to_owned)
}

/// Convert a tachyon-sdk API error into an errors::Error.
fn sdk_api_err<T: std::fmt::Debug>(
    err: tachyon_sdk::apis::Error<T>,
) -> errors::Error {
    match err {
        tachyon_sdk::apis::Error::ResponseError(resp) => {
            rejection(resp.status, &resp.content).into_public_error()
        }
        tachyon_sdk::apis::Error::Reqwest(e) => {
            SdkRequestError::transport(&e).into_public_error()
        }
        tachyon_sdk::apis::Error::Serde(e) => {
            let _ = e;
            SdkRequestError::decode().into_public_error()
        }
        tachyon_sdk::apis::Error::Io(e) => {
            let _ = e;
            errors::Error::internal_server_error("Upstream protocol error")
        }
    }
}

/// The failure behind a non-success response. The body is read only for the
/// one cause a caller can tell their user about: Tachyon's database is down.
async fn rejected(resp: reqwest::Response) -> SdkRequestError {
    let status = resp.status();
    if status != reqwest::StatusCode::SERVICE_UNAVAILABLE {
        return SdkRequestError::http_status(status);
    }
    rejection(status, &resp.text().await.unwrap_or_default())
}

fn rejection(status: reqwest::StatusCode, body: &str) -> SdkRequestError {
    let database = status == reqwest::StatusCode::SERVICE_UNAVAILABLE
        && serde_json::from_str::<serde_json::Value>(body).is_ok_and(
            |body| body["code"] == errors::DATABASE_UNAVAILABLE_CODE,
        );
    if database {
        SdkRequestError::DatabaseUnavailable { attempts: 1 }
    } else {
        SdkRequestError::http_status(status)
    }
}

/// Handle a REST response: check status and deserialize.
async fn handle_rest_response<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
) -> Result<T, SdkRequestError> {
    if !resp.status().is_success() {
        return Err(rejected(resp).await);
    }
    resp.json::<T>()
        .await
        .map_err(|_| SdkRequestError::decode())
}

/// Check if an error is a 404 not-found error.
fn is_not_found(e: &errors::Error) -> bool {
    matches!(e, errors::Error::NotFound { .. })
}

/// Convert REST OperatorResp → local OperatorResp
fn operator_resp_from_rest(resp: SdkOperatorResp) -> OperatorResp {
    OperatorResp {
        id: resp.id,
        name: resp.name,
        operator_name: resp.operator_name,
        platform_id: resp.platform_id,
    }
}

/// Convert REST operator data → domain Operator
fn operator_from_rest(resp: &SdkOperatorResp) -> errors::Result<Operator> {
    let id = TenantId::new(&resp.id)?;
    let platform_id = TenantId::new(&resp.platform_id)?;
    let operator_name: Identifier =
        resp.operator_name.parse().map_err(|e| {
            sdk_internal_err(format!("Invalid operator_name: {e}"))
        })?;
    let now = chrono::Utc::now();
    Ok(Operator {
        id,
        name: resp.name.clone(),
        operator_name,
        platform_id,
        created_at: now,
        updated_at: now,
    })
}

/// Construct an Operator domain object from OperatorResp
pub fn operator_from_resp(resp: &OperatorResp) -> errors::Result<Operator> {
    let id = TenantId::new(&resp.id)?;
    let platform_id = TenantId::new(&resp.platform_id)?;
    let operator_name: Identifier =
        resp.operator_name.parse().map_err(|e| {
            sdk_internal_err(format!("Invalid operator_name: {e}"))
        })?;
    let now = chrono::Utc::now();
    Ok(Operator {
        id,
        name: resp.name.clone(),
        operator_name,
        platform_id,
        created_at: now,
        updated_at: now,
    })
}

/// Construct a User from SDK's `models::User` (no tenants).
fn user_from_sdk_model(
    user: &tachyon_sdk::models::User,
) -> errors::Result<User> {
    let id: UserId = user
        .id
        .parse()
        .map_err(|e| sdk_internal_err(format!("Invalid user id: {e}")))?;
    let username = id.to_string();
    let email: Option<String> =
        user.email.as_ref().and_then(|e| e.as_ref()).cloned();
    let name: Option<String> =
        user.name.as_ref().and_then(|n| n.as_ref()).cloned();
    let role: tachyon_sdk::auth::DefaultRole = user
        .role
        .parse()
        .unwrap_or(tachyon_sdk::auth::DefaultRole::General);

    // `models::User` carries memberships when tachyon reports them.
    // Keep whatever arrives; the caller repairs an empty list.
    let tenants: Vec<TenantId> = user
        .tenants
        .as_ref()
        .map(|tenants| {
            tenants
                .iter()
                .map(|tenant| TenantId::new(tenant))
                .collect::<errors::Result<Vec<_>>>()
        })
        .transpose()?
        .unwrap_or_default();

    Ok(User {
        id,
        username,
        email,
        name,
        email_verified: None,
        image: None,
        role,
        tenants,
        metadata: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    })
}

/// Construct a User from SDK's `models::UserResponse`
/// (with tenants).
fn user_from_sdk_user_response(
    resp: &tachyon_sdk::models::UserResponse,
) -> errors::Result<User> {
    let id: UserId = resp
        .id
        .parse()
        .map_err(|e| sdk_internal_err(format!("Invalid user id: {e}")))?;
    let username = id.to_string();
    let email: Option<String> =
        resp.email.as_ref().and_then(|e| e.as_ref()).cloned();
    let name: Option<String> =
        resp.name.as_ref().and_then(|n| n.as_ref()).cloned();
    let role: tachyon_sdk::auth::DefaultRole = resp
        .role
        .parse()
        .unwrap_or(tachyon_sdk::auth::DefaultRole::General);
    let tenants: Vec<TenantId> = resp
        .tenants
        .iter()
        .map(|t| TenantId::new(t))
        .collect::<errors::Result<Vec<_>>>()?;

    Ok(User {
        id,
        username,
        email,
        name,
        email_verified: None,
        image: None,
        role,
        tenants,
        metadata: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    })
}

/// Construct a User from Tachyon's bootstrap response.
fn user_from_bootstrap_response(
    resp: &BootstrapResponse,
) -> errors::Result<User> {
    let id: UserId =
        resp.user.id.parse().map_err(|e| {
            sdk_internal_err(format!("Invalid user id: {e}"))
        })?;
    let tenants: Vec<TenantId> = resp
        .tenants
        .iter()
        .map(|t| TenantId::new(&t.id))
        .collect::<errors::Result<Vec<_>>>()?;

    Ok(User {
        id: id.clone(),
        username: id.to_string(),
        email: resp.user.email.clone(),
        name: None,
        email_verified: None,
        image: None,
        role: tachyon_sdk::auth::DefaultRole::General,
        tenants,
        metadata: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    })
}

/// Construct a User from REST user response.
fn user_from_rest_user_response(
    resp: &RestUserResponse,
) -> errors::Result<User> {
    let id: UserId = resp
        .id
        .parse()
        .map_err(|e| sdk_internal_err(format!("Invalid user id: {e}")))?;
    let username = id.to_string();
    let email: Option<String> = resp.email.clone();
    let name: Option<String> = resp.name.clone();
    let role: tachyon_sdk::auth::DefaultRole = resp
        .role
        .parse()
        .unwrap_or(tachyon_sdk::auth::DefaultRole::General);
    let tenants: Vec<TenantId> = resp
        .tenants
        .iter()
        .map(|t| TenantId::new(t))
        .collect::<errors::Result<Vec<_>>>()?;

    Ok(User {
        id,
        username,
        email,
        name,
        email_verified: None,
        image: None,
        role,
        tenants,
        metadata: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    })
}

fn service_account_from_sdk(
    resp: &tachyon_sdk::models::ServiceAccountResponse,
) -> errors::Result<ServiceAccount> {
    let id: ServiceAccountId = resp.id.clone().into();
    let tenant_id = TenantId::new(&resp.tenant_id)?;
    let created_at = chrono::DateTime::parse_from_rfc3339(&resp.created_at)
        .map_err(sdk_internal_err)?
        .with_timezone(&chrono::Utc);
    Ok(ServiceAccount {
        id,
        tenant_id,
        name: resp.name.clone(),
        created_at,
    })
}

fn api_key_from_sdk(
    resp: &tachyon_sdk::models::ApiKeyResponse,
    tenant_id: &TenantId,
) -> errors::Result<PublicApiKey> {
    let id: PublicApiKeyId = resp.id.parse().map_err(|e| {
        sdk_internal_err(format!("Invalid api key id: {e}"))
    })?;
    let sa_id: ServiceAccountId = resp.service_account_id.clone().into();
    let value: PublicApiKeyValue = resp.value.parse().map_err(|e| {
        sdk_internal_err(format!("Invalid api key value: {e}"))
    })?;
    let created_at = chrono::DateTime::parse_from_rfc3339(&resp.created_at)
        .map_err(sdk_internal_err)?
        .with_timezone(&chrono::Utc);
    Ok(PublicApiKey {
        id,
        tenant_id: tenant_id.clone(),
        service_account_id: sa_id,
        name: resp.name.clone(),
        value,
        created_at,
    })
}

// ---- AuthApp trait implementation ----

/// An Allow is usable only when the response completely and unambiguously
/// accounts for the requested actions. Keep batch order independent while
/// preserving repeated actions requested by the caller.
fn validate_policy_decisions(
    requested_actions: &[&str],
    results: &[tachyon_sdk::models::PolicyEvaluationOutcome],
) -> errors::Result<()> {
    if results.len() != requested_actions.len() {
        return Err(SdkRequestError::decode().into_public_error());
    }
    let mut remaining = BTreeMap::new();
    let mut decisions = BTreeMap::new();
    for action in requested_actions {
        *remaining.entry(*action).or_insert(0_usize) += 1;
    }
    for result in results {
        let Some(count) = remaining.get_mut(result.action.as_str()) else {
            return Err(SdkRequestError::decode().into_public_error());
        };
        if *count == 0
            || (result.allowed
                && result.error.as_ref().and_then(Option::as_ref).is_some())
        {
            return Err(SdkRequestError::decode().into_public_error());
        }
        if let Some(previous) =
            decisions.insert(result.action.as_str(), result.allowed)
        {
            if previous != result.allowed {
                return Err(SdkRequestError::decode().into_public_error());
            }
        }
        *count -= 1;
    }
    Ok(())
}

#[async_trait::async_trait]
impl crate::usecase::record_context::RecordAuth for SdkAuthApp {
    async fn contains_members(
        &self,
        input: &auth::FindUsersByTenantInput<'_>,
        requested: &std::collections::BTreeSet<&UserId>,
    ) -> errors::Result<bool> {
        if input.multi_tenancy.operator_id().as_ref()
            != Some(input.tenant_id)
        {
            return Err(errors::Error::forbidden(
                "Member lookup scope mismatch",
            ));
        }
        // The OAuth credential names Library and must stay here. Ask, as the
        // verified caller, for a permission no wider than the directory
        // endpoint's, before checking only the requested IDs. No profile or
        // membership list crosses this boundary. A denial never falls back
        // to service access.
        let action = match self
            .policy_asker(input.executor, input.multi_tenancy)
            .await?
        {
            PolicyAsker::Caller(_) => {
                return crate::usecase::record_context::directory_contains(
                    self, input, requested,
                )
                .await;
            }
            PolicyAsker::Service { .. } => "auth:FindAllUsers",
            PolicyAsker::Exchanged(_) => MEMBER_LOOKUP_ACTION,
        };
        self.check_policy(&auth::CheckPolicyInput {
            executor: input.executor,
            multi_tenancy: input.multi_tenancy,
            action,
        })
        .await?;
        for id in requested {
            if !self
                .memberships_as_service(id.as_str())
                .await?
                .contains(input.tenant_id)
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

#[async_trait::async_trait]
impl AuthApp for SdkAuthApp {
    async fn check_policy<'a>(
        &self,
        input: &auth::CheckPolicyInput<'a>,
    ) -> errors::Result<()> {
        workload::require_action(input.executor, input.action)?;
        let (config, path, req) = match self
            .policy_asker(input.executor, input.multi_tenancy)
            .await?
        {
            PolicyAsker::Service { config, user_id } => (
                config,
                CHECK_POLICIES_FOR_USER_PATH,
                serde_json::json!({
                    "userId": user_id,
                    "tenantId": delegated_tenant_id(input.multi_tenancy),
                    "actions": [input.action.to_string()],
                }),
            ),
            PolicyAsker::Caller(config)
            | PolicyAsker::Exchanged(config) => (
                config,
                "/v1/auth/policies/check",
                serde_json::json!({ "actions": [input.action.to_string()] }),
            ),
        };

        let resp: tachyon_sdk::models::EvaluatePoliciesBatchResponse =
            Self::rest_post_observed(&config, path, &req)
                .await
                .map_err(|failure| {
                    observe_scope_rejection(
                        "check_policy",
                        failure.error,
                        input.multi_tenancy,
                    );
                    observe_sdk_request_failure(
                        "check_policy",
                        failure.error,
                        failure.correlation_id.as_deref(),
                    );
                    failure.error.into_public_error()
                })?;

        validate_policy_decisions(&[input.action], &resp.results)?;
        if !resp.results[0].allowed {
            return Err(errors::Error::forbidden(format!(
                "action: {}",
                input.action
            )));
        }

        Ok(())
    }

    async fn evaluate_policies_batch<'a>(
        &self,
        input: &auth::EvaluatePoliciesBatchInput<'a>,
    ) -> errors::Result<Vec<auth::EvaluatePoliciesBatchOutcome>> {
        let actions: Vec<String> =
            input.actions.iter().map(|a| a.to_string()).collect();
        let resp: tachyon_sdk::models::EvaluatePoliciesBatchResponse =
            match self
                .policy_asker(input.executor, input.multi_tenancy)
                .await?
            {
                PolicyAsker::Service { config, user_id } => {
                    Self::rest_post(
                        &config,
                        CHECK_POLICIES_FOR_USER_PATH,
                        &serde_json::json!({
                            "userId": user_id,
                            "tenantId": delegated_tenant_id(input.multi_tenancy),
                            "actions": actions,
                        }),
                    )
                    .await?
                }
                PolicyAsker::Caller(config)
                | PolicyAsker::Exchanged(config) => {
                    let req =
                        tachyon_sdk::models::EvaluatePoliciesBatchRequest {
                            actions,
                        };
                    tachyon_sdk::apis::auth_policies_api::evaluate_policies_batch(
                        &config, req,
                    )
                    .await
                    .map_err(sdk_api_err)?
                }
            };

        validate_policy_decisions(input.actions, &resp.results)?;
        let workload = input.executor.workload_identity();
        Ok(resp
            .results
            .into_iter()
            .map(|o| auth::EvaluatePoliciesBatchOutcome {
                allowed: o.allowed
                    && workload
                        .as_ref()
                        .is_none_or(|identity| identity.permits(&o.action)),
                action: o.action,
                error: o.error.flatten(),
            })
            .collect())
    }

    async fn get_tenant_hierarchy<'a>(
        &self,
        _tenant_id: &'a TenantId,
    ) -> errors::Result<TenantHierarchy> {
        Err(sdk_internal_err(
            "get_tenant_hierarchy not supported via SDK",
        ))
    }

    async fn get_user_id_by_user_provider_id<'a>(
        &self,
        _input: &auth::GetUserIdByUserProviderIdInput<'a>,
    ) -> errors::Result<Option<String>> {
        Err(sdk_internal_err(
            "get_user_id_by_user_provider_id not supported",
        ))
    }

    async fn delete_operator<'a>(
        &self,
        input: &auth::DeleteOperatorInput<'a>,
    ) -> errors::Result<()> {
        // `DELETE /v1/auth/operators/{id}` authorizes the acting scope
        // (`x-operator-id`), which must be the target operator itself or
        // its parent platform. Scope the request to the target so a
        // caller who owns the operator is authorized regardless of the
        // tenant context the surrounding call ran under.
        let scope = tachyon_sdk::auth::MultiTenancy::new(
            Some(input.platform_id.clone()),
            Some(input.operator_id.clone()),
        );
        let config =
            self.sdk_config_with_context(input.executor, &scope).await?;
        let path = format!("/v1/auth/operators/{}", input.operator_id);
        Self::rest_delete(&config, &path).await
    }

    async fn get_operator_by_identifier<'a>(
        &self,
        _input: &auth::GetOperatorByIdentifierInput<'a>,
    ) -> errors::Result<Option<Operator>> {
        Err(sdk_internal_err(
            "get_operator_by_identifier not supported via SDK",
        ))
    }

    async fn get_operator_by_id<'a>(
        &self,
        input: &auth::GetOperatorByIdInput<'a>,
    ) -> errors::Result<Option<Operator>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let path = format!("/v1/auth/operators/{}", input.operator_id);
        match Self::rest_get::<SdkOperatorResp>(&config, &path).await {
            Ok(resp) => operator_from_rest(&resp).map(Some),
            Err(e) if is_not_found(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn create_operator<'a>(
        &self,
        input: &auth::CreateOperatorInput<'a>,
    ) -> errors::Result<Operator> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "platformId": input.platform_id.to_string(),
            "operatorAlias": input.operator_alias.to_string(),
            "operatorName": input.operator_name.to_string(),
            "newOperatorOwnerMethod": match input.new_operator_owner_method {
                auth::NewOperatorOwnerMethod::Inherit => "Inherit",
                auth::NewOperatorOwnerMethod::Create => "Create",
            },
            "newOperatorOwnerId": input.new_operator_owner_id.to_string(),
            "newOperatorOwnerPassword": input.new_operator_owner_password.map(|s| s.to_string()),
        });

        let resp: RestCreateOperatorResp =
            Self::rest_post(&config, "/v1/auth/operators", &body).await?;

        // Tachyon decides the owner; the request only asks. Whether the
        // assignment matches the request is what decides if the creator
        // can grant policies inside the tenant they just made, and the
        // answer was being dropped here along with the rest of the
        // response.
        tracing::info!(
            operator_id = %resp.operator.id,
            requested_owner = %input.new_operator_owner_id,
            assigned_owner = %resp.owner_id,
            "created operator"
        );

        operator_from_rest(&resp.operator)
    }

    async fn oauth_tokens<'a>(
        &self,
        input: &auth::OAuthTokenInput<'a>,
    ) -> errors::Result<Vec<auth::OAuthToken>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let resp: RestOAuthTokenListResp =
            Self::rest_get(&config, "/v1/auth/oauth-tokens").await?;

        Ok(resp
            .tokens
            .into_iter()
            .map(|t| auth::OAuthToken {
                provider: t.provider,
                access_token: t.access_token,
            })
            .collect())
    }

    async fn get_oauth_token_by_provider<'a>(
        &self,
        input: &auth::GetOAuthTokenByProviderInput<'a>,
    ) -> errors::Result<Option<auth::OAuthTokenDetail>> {
        if input.provider == "github" {
            github_oauth::github_token_tenant(
                input.executor,
                input.multi_tenancy,
            )?;
        }
        if input.provider == "github" && github_oauth_broker_enabled() {
            return self
                .authorized_github_broker_token(
                    input.executor,
                    input.multi_tenancy,
                )
                .await;
        }
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let path = format!("/v1/auth/oauth-tokens/{}", input.provider);
        match Self::rest_get::<RestOAuthTokenDetail>(&config, &path).await {
            Ok(resp) => {
                let expires_at =
                    chrono::DateTime::parse_from_rfc3339(&resp.expires_at)
                        .map_err(sdk_internal_err)?
                        .with_timezone(&chrono::Utc);

                Ok(Some(auth::OAuthTokenDetail {
                    provider: resp.provider,
                    provider_user_id: resp.provider_user_id,
                    access_token: resp.access_token,
                    refresh_token: resp.refresh_token.flatten(),
                    expires_at,
                }))
            }
            Err(e) if is_not_found(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn save_oauth_token<'a>(
        &self,
        input: &auth::SaveOAuthTokenInput<'a>,
    ) -> errors::Result<()> {
        if input.provider == "github" {
            github_oauth::github_token_tenant(
                input.executor,
                input.multi_tenancy,
            )?;
        }
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "provider": input.provider,
            "accessToken": input.access_token,
            "refreshToken": input.refresh_token,
            "expiresIn": input.expires_in,
            "scope": null,
            "providerUserId": input.provider_user_id,
        });

        let _: serde_json::Value =
            Self::rest_post(&config, "/v1/auth/oauth-tokens", &body)
                .await?;

        Ok(())
    }

    async fn delete_oauth_token<'a>(
        &self,
        input: &auth::DeleteOAuthTokenInput<'a>,
    ) -> errors::Result<()> {
        if input.provider == "github" {
            github_oauth::github_token_tenant(
                input.executor,
                input.multi_tenancy,
            )?;
        }
        if input.provider == "github" && github_oauth_broker_enabled() {
            let config = self
                .github_broker_context(input.executor, input.multi_tenancy)
                .await?;
            return Self::rest_delete(&config, github_oauth::TOKEN_PATH)
                .await;
        }
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let path = format!("/v1/auth/oauth-tokens/{}", input.provider);
        Self::rest_delete(&config, &path).await
    }

    async fn create_service_account<'a>(
        &self,
        input: &auth::CreateServiceAccountInput<'a>,
    ) -> errors::Result<ServiceAccount> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let req = tachyon_sdk::models::CreateServiceAccountRequest {
            name: input.name.to_string(),
            tenant_id: input.tenant_id.to_string(),
        };

        let resp =
            tachyon_sdk::apis::auth_service_accounts_api::create_service_account(
                &config, req,
            )
            .await
            .map_err(sdk_api_err)?;

        service_account_from_sdk(&resp)
    }

    async fn update_service_account<'a>(
        &self,
        _input: &auth::UpdateServiceAccountInput<'a>,
    ) -> errors::Result<ServiceAccount> {
        Err(sdk_internal_err(
            "update_service_account not supported via SDK",
        ))
    }

    async fn get_service_account_by_name<'a>(
        &self,
        input: &auth::GetServiceAccountByNameInput<'a>,
    ) -> errors::Result<Option<ServiceAccount>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        let resp =
            tachyon_sdk::apis::auth_service_accounts_api::list_service_accounts(
                &config,
                input.tenant_id.as_ref(),
            )
            .await
            .map_err(sdk_api_err)?;

        for sa in resp.service_accounts {
            if sa.name == input.name {
                return service_account_from_sdk(&sa).map(Some);
            }
        }
        Ok(None)
    }

    async fn find_all_service_accounts<'a>(
        &self,
        input: &auth::FindAllServiceAccountsInput<'a>,
    ) -> errors::Result<Vec<ServiceAccount>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        let resp =
            tachyon_sdk::apis::auth_service_accounts_api::list_service_accounts(
                &config,
                input.tenant_id.as_ref(),
            )
            .await
            .map_err(sdk_api_err)?;

        resp.service_accounts
            .iter()
            .map(service_account_from_sdk)
            .collect()
    }

    async fn delete_service_account<'a>(
        &self,
        input: &auth::DeleteServiceAccountInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        tachyon_sdk::apis::auth_service_accounts_api::delete_service_account(
            &config,
            input.service_account_id.as_ref(),
        )
        .await
        .map_err(sdk_api_err)?;

        Ok(())
    }

    async fn create_public_api_key<'a>(
        &self,
        input: &auth::CreatePublicApiKeyInput<'a>,
    ) -> errors::Result<PublicApiKey> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let req = tachyon_sdk::models::CreateApiKeyRequest {
            name: input.name.to_string(),
            operator_id: input.operator_id.to_string(),
        };

        let resp = tachyon_sdk::apis::auth_api_keys_api::create_api_key(
            &config,
            input.service_account_id.as_ref(),
            req,
        )
        .await
        .map_err(sdk_api_err)?;

        api_key_from_sdk(&resp, input.operator_id)
    }

    async fn find_all_public_api_key<'a>(
        &self,
        input: &auth::FindAllPublicApiKeyInput<'a>,
    ) -> errors::Result<Vec<PublicApiKey>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        let resp = tachyon_sdk::apis::auth_api_keys_api::list_api_keys(
            &config,
            input.service_account_id.as_ref(),
            input.operator_id.as_ref(),
        )
        .await
        .map_err(sdk_api_err)?;

        resp.api_keys
            .into_iter()
            .map(|k| api_key_from_sdk(&k, input.operator_id))
            .collect()
    }

    async fn revoke_public_api_key<'a>(
        &self,
        input: &auth::RevokePublicApiKeyInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "operatorId": input.operator_id.to_string(),
        });

        // Not in the generated client yet, so the path is spelled out.
        Self::rest_post_no_content(
            &config,
            &format!(
                "/v1/auth/service-accounts/{}/api-keys/{}/revoke",
                input.service_account_id.as_str(),
                input.api_key_id.as_str(),
            ),
            &body,
        )
        .await
    }

    async fn attach_user_policy<'a>(
        &self,
        input: &auth::AttachUserPolicyInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "userId": input.user_id.to_string(),
            "policyId": input.policy_id.to_string(),
            "tenantId": input.tenant_id.to_string(),
        });

        // Observed like `check_policy`: a refused grant is the failure
        // that decides whether a new organization is usable, and the
        // public error alone ("Upstream authorization rejected") says
        // neither which status came back nor which upstream request to
        // correlate against.
        let _: serde_json::Value = Self::rest_post_observed(
            &config,
            "/v1/auth/user-policies/attach",
            &body,
        )
        .await
        .map_err(|failure| {
            observe_sdk_request_failure(
                "attach_user_policy",
                failure.error,
                failure.correlation_id.as_deref(),
            );
            failure.error.into_public_error()
        })?;

        Ok(())
    }

    async fn detach_user_policy<'a>(
        &self,
        input: &auth::DetachUserPolicyInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "userId": input.user_id.to_string(),
            "policyId": input.policy_id.to_string(),
            "tenantId": input.tenant_id.to_string(),
        });

        let _: serde_json::Value = Self::rest_post(
            &config,
            "/v1/auth/user-policies/detach",
            &body,
        )
        .await?;

        Ok(())
    }

    async fn check_policy_for_resource<'a>(
        &self,
        input: &auth::CheckPolicyForResourceInput<'a>,
    ) -> errors::Result<()> {
        workload::require_action(input.executor, input.action)?;
        let (config, path, body) = match self
            .policy_asker(input.executor, input.multi_tenancy)
            .await?
        {
            PolicyAsker::Service { config, user_id } => (
                config,
                CHECK_RESOURCE_POLICY_FOR_USER_PATH,
                serde_json::json!({
                    "userId": user_id,
                    "tenantId": delegated_tenant_id(input.multi_tenancy),
                    "action": input.action.to_string(),
                    "resourceTrn": input.resource_trn.to_string(),
                }),
            ),
            PolicyAsker::Caller(config) => (
                config,
                "/v1/auth/policies/check-for-resource",
                serde_json::json!({
                    "action": input.action.to_string(),
                    "resourceTrn": input.resource_trn.to_string(),
                }),
            ),
            // A per-call token is answered here instead: 204 when allowed.
            PolicyAsker::Exchanged(config) => {
                return Self::rest_post_no_content(
                    &config,
                    "/v1/auth/policies/authorize",
                    &serde_json::json!({
                        "action": input.action.to_string(),
                        "resourceTrn": input.resource_trn.to_string(),
                    }),
                )
                .await;
            }
        };

        #[derive(Deserialize)]
        struct Resp {
            allowed: bool,
        }

        let resp: Resp =
            Self::rest_post(&config, path, &body).await.map_err(|e| {
                tracing::debug!(
                    action = %input.action,
                    resource = %input.resource_trn,
                    error = %e,
                    "check_policy_for_resource failed"
                );
                e
            })?;

        if !resp.allowed {
            return Err(errors::Error::forbidden(format!(
                "action: {} on {}",
                input.action, input.resource_trn
            )));
        }

        Ok(())
    }

    async fn attach_user_policy_with_scope<'a>(
        &self,
        input: &auth::AttachUserPolicyWithScopeInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "userId": input.user_id.to_string(),
            "policyId": input.policy_id.to_string(),
            "tenantId": input.tenant_id.to_string(),
            "resourceScope": input.resource_scope.to_string(),
        });

        let _: serde_json::Value = Self::rest_post(
            &config,
            "/v1/auth/user-policies/attach-with-scope",
            &body,
        )
        .await?;

        Ok(())
    }

    async fn detach_user_policy_with_scope<'a>(
        &self,
        input: &auth::DetachUserPolicyWithScopeInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "userId": input.user_id.to_string(),
            "policyId": input.policy_id.to_string(),
            "tenantId": input.tenant_id.to_string(),
            "resourceScope": input.resource_scope.to_string(),
        });

        let _: serde_json::Value = Self::rest_post(
            &config,
            "/v1/auth/user-policies/detach-with-scope",
            &body,
        )
        .await?;

        Ok(())
    }

    async fn add_user_to_tenant<'a>(
        &self,
        input: &auth::AddUserToTenantInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        let body = serde_json::json!({
            "tenantId": input.tenant_id.to_string(),
        });

        let path = format!("/v1/auth/users/{}/tenants", input.user_id);
        let _: serde_json::Value =
            Self::rest_post(&config, &path, &body).await?;

        Ok(())
    }

    async fn get_user_by_id<'a>(
        &self,
        input: &auth::GetUserByIdInput<'a>,
    ) -> errors::Result<Option<User>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        match tachyon_sdk::apis::auth_users_api::get_user(
            &config,
            input.user_id.as_ref(),
        )
        .await
        {
            Ok(resp) => user_from_sdk_user_response(&resp).map(Some),
            Err(tachyon_sdk::apis::Error::ResponseError(resp))
                if resp.status == reqwest::StatusCode::NOT_FOUND =>
            {
                Ok(None)
            }
            Err(e) => Err(sdk_api_err(e)),
        }
    }

    async fn find_users_by_tenant<'a>(
        &self,
        input: &auth::FindUsersByTenantInput<'a>,
    ) -> errors::Result<Vec<User>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        let resp = tachyon_sdk::apis::auth_users_api::list_users(
            &config,
            input.tenant_id.as_ref(),
        )
        .await
        .map_err(sdk_api_err)?;

        resp.users.iter().map(user_from_sdk_user_response).collect()
    }

    async fn get_policy_by_id<'a>(
        &self,
        input: &auth::GetPolicyByIdInput<'a>,
    ) -> errors::Result<Option<Policy>> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;

        match tachyon_sdk::apis::auth_policies_api::get_policy(
            &config,
            input.policy_id.as_ref(),
        )
        .await
        {
            Ok(resp) => {
                let tenant_id = resp
                    .tenant_id
                    .flatten()
                    .map(|t| TenantId::new(&t))
                    .transpose()?;

                let created_at =
                    chrono::DateTime::parse_from_rfc3339(&resp.created_at)
                        .map(|dt| dt.with_timezone(&chrono::Utc))
                        .unwrap_or_else(|_| chrono::Utc::now());
                let updated_at =
                    chrono::DateTime::parse_from_rfc3339(&resp.updated_at)
                        .map(|dt| dt.with_timezone(&chrono::Utc))
                        .unwrap_or_else(|_| chrono::Utc::now());

                Ok(Some(Policy {
                    id: PolicyId::from(resp.id),
                    name: resp.name,
                    description: resp.description.flatten(),
                    is_system: resp.is_system,
                    tenant_id,
                    created_at,
                    updated_at,
                }))
            }
            Err(tachyon_sdk::apis::Error::ResponseError(resp))
                if resp.status == reqwest::StatusCode::NOT_FOUND =>
            {
                Ok(None)
            }
            Err(e) => Err(sdk_api_err(e)),
        }
    }

    async fn register_policy<'a>(
        &self,
        _input: &auth::RegisterPolicyInput<'a>,
    ) -> errors::Result<Policy> {
        Err(errors::Error::internal_server_error(
            "register_policy not implemented in SdkAuthApp".to_string(),
        ))
    }

    async fn find_policy_by_name<'a>(
        &self,
        _input: &auth::FindPolicyByNameInput<'a>,
    ) -> errors::Result<Option<Policy>> {
        Err(errors::Error::internal_server_error(
            "find_policy_by_name not implemented in SdkAuthApp".to_string(),
        ))
    }

    async fn attach_sa_policy<'a>(
        &self,
        input: &auth::AttachSaPolicyInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        // tachyon-api exposes this grant only as a GraphQL mutation; there
        // is no REST route for attaching a policy to an existing service
        // account. The attachment is idempotent upstream.
        let body = serde_json::json!({
            "query": "mutation AttachServiceAccountPolicy($input: AttachServiceAccountPolicyInput!) { attachServiceAccountPolicy(input: $input) { success } }",
            "variables": {
                "input": {
                    "serviceAccountId": input.service_account_id.to_string(),
                    "policyId": input.policy_id.to_string(),
                }
            },
        });

        let resp: GraphqlResp =
            Self::rest_post_observed(&config, "/v1/graphql", &body)
                .await
                .map_err(|failure| {
                    observe_sdk_request_failure(
                        "attach_sa_policy",
                        failure.error,
                        failure.correlation_id.as_deref(),
                    );
                    failure.error.into_public_error()
                })?;

        if let Some(error) = resp.errors.into_iter().next() {
            tracing::warn!(
                service_account = %input.service_account_id,
                policy = %input.policy_id,
                code = ?error.code(),
                "attach_sa_policy rejected upstream"
            );
            return Err(error.into_public_error());
        }

        Ok(())
    }

    async fn detach_sa_policy<'a>(
        &self,
        input: &auth::AttachSaPolicyInput<'a>,
    ) -> errors::Result<()> {
        let config = self
            .sdk_config_with_context(input.executor, input.multi_tenancy)
            .await?;
        // The counterpart of `attach_sa_policy`, and GraphQL-only for the
        // same reason.
        let body = serde_json::json!({
            "query": "mutation DetachServiceAccountPolicy($input: DetachServiceAccountPolicyInput!) { detachServiceAccountPolicy(input: $input) { success } }",
            "variables": {
                "input": {
                    "serviceAccountId": input.service_account_id.to_string(),
                    "policyId": input.policy_id.to_string(),
                }
            },
        });

        let resp: GraphqlResp =
            Self::rest_post_observed(&config, "/v1/graphql", &body)
                .await
                .map_err(|failure| {
                    observe_sdk_request_failure(
                        "detach_sa_policy",
                        failure.error,
                        failure.correlation_id.as_deref(),
                    );
                    failure.error.into_public_error()
                })?;

        if let Some(error) = resp.errors.into_iter().next() {
            tracing::warn!(
                service_account = %input.service_account_id,
                policy = %input.policy_id,
                code = ?error.code(),
                "detach_sa_policy rejected upstream"
            );
            return Err(error.into_public_error());
        }

        Ok(())
    }

    async fn create_oauth2_client<'a>(
        &self,
        _input: &auth::CreateOAuth2ClientInput<'a>,
    ) -> errors::Result<auth::OAuth2ClientCreated> {
        Err(errors::Error::internal_server_error(
            "create_oauth2_client not implemented in SdkAuthApp"
                .to_string(),
        ))
    }

    async fn find_oauth2_client_by_name<'a>(
        &self,
        _input: &auth::FindOAuth2ClientByNameInput<'a>,
    ) -> errors::Result<Option<String>> {
        Err(errors::Error::internal_server_error(
            "find_oauth2_client_by_name not implemented in SdkAuthApp"
                .to_string(),
        ))
    }
}

// ---- REST-backed UserPolicyMappingRepository ----

/// REST-backed implementation of UserPolicyMappingRepository
/// that delegates to tachyon-api endpoints via SDK.
#[derive(Debug)]
pub struct SdkUserPolicyMappingRepository {
    sdk: Arc<SdkAuthApp>,
}

impl SdkUserPolicyMappingRepository {
    pub fn new(sdk: Arc<SdkAuthApp>) -> Self {
        Self { sdk }
    }
}

#[async_trait::async_trait]
impl tachyon_sdk::auth::UserPolicyMappingRepository
    for SdkUserPolicyMappingRepository
{
    async fn create_mapping(
        &self,
        _user_id: &tachyon_sdk::auth::UserId,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
    ) -> errors::Result<()> {
        Err(sdk_internal_err("create_mapping: use AuthApp trait"))
    }

    async fn delete_mapping(
        &self,
        _user_id: &tachyon_sdk::auth::UserId,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
    ) -> errors::Result<()> {
        Err(sdk_internal_err("delete_mapping: use AuthApp trait"))
    }

    async fn find_policies_by_user(
        &self,
        user_id: &tachyon_sdk::auth::UserId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<tachyon_sdk::auth::PolicyId>> {
        self.sdk
            .list_user_policies_in_tenant(user_id, tenant_id)
            .await
    }

    async fn find_users_by_policy(
        &self,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
    ) -> errors::Result<Vec<tachyon_sdk::auth::UserId>> {
        Err(sdk_internal_err("find_users_by_policy: use AuthApp"))
    }

    async fn exists_mapping(
        &self,
        _user_id: &tachyon_sdk::auth::UserId,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
    ) -> errors::Result<bool> {
        Err(sdk_internal_err("exists_mapping: use AuthApp"))
    }

    async fn create_mapping_with_scope(
        &self,
        _user_id: &tachyon_sdk::auth::UserId,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
        _resource_scope: &str,
    ) -> errors::Result<()> {
        Err(sdk_internal_err("create_mapping_with_scope: use AuthApp"))
    }

    async fn delete_mapping_with_scope(
        &self,
        _user_id: &tachyon_sdk::auth::UserId,
        _policy_id: &tachyon_sdk::auth::PolicyId,
        _tenant_id: &TenantId,
        _resource_scope: &str,
    ) -> errors::Result<()> {
        Err(sdk_internal_err("delete_mapping_with_scope: use AuthApp"))
    }

    async fn find_by_resource_scope(
        &self,
        tenant_id: &TenantId,
        resource_trn: &str,
    ) -> errors::Result<Vec<UserPolicy>> {
        self.sdk
            .find_user_policy_mappings_by_resource_scope(
                tenant_id,
                resource_trn,
            )
            .await
    }
}

// ---- REST-backed UserQuery ----

/// REST-backed implementation of UserQuery
#[derive(Debug)]
pub struct SdkUserQuery {
    sdk: Arc<SdkAuthApp>,
}

impl SdkUserQuery {
    pub fn new(sdk: Arc<SdkAuthApp>) -> Self {
        Self { sdk }
    }
}

#[async_trait::async_trait]
impl UserQuery for SdkUserQuery {
    async fn find_by_id(
        &self,
        id: &UserId,
    ) -> errors::Result<Option<User>> {
        // Delegate to get_by_user_id with a dummy tenant
        // (SDK user lookup doesn't require tenant context)
        self.sdk
            .get_user_by_id_full(
                &TenantId::new("tn_00000000000000000000000000")?,
                id.as_str(),
            )
            .await
    }

    async fn find_by_tenant(
        &self,
        _tenant_id: &TenantId,
    ) -> errors::Result<Vec<User>> {
        // Not used by library-api
        Ok(vec![])
    }

    async fn get_by_user_id(
        &self,
        tenant_id: &TenantId,
        id: &str,
    ) -> errors::Result<Option<User>> {
        self.sdk.get_user_by_id_full(tenant_id, id).await
    }

    async fn get_by_email(
        &self,
        _tenant_id: &TenantId,
        _email: &str,
    ) -> errors::Result<Option<User>> {
        // Not used by library-api
        Ok(None)
    }

    async fn get_by_username(
        &self,
        username: &value_object::Username,
    ) -> errors::Result<Option<User>> {
        self.sdk.find_user_by_username(username.value()).await
    }

    async fn search_by_username_prefix(
        &self,
        _prefix: &str,
        _limit: u32,
    ) -> errors::Result<Vec<User>> {
        // Not used by library-api
        Ok(vec![])
    }
}

// ---- SDK-backed OAuthTokenRepository ----

/// SDK-backed implementation of StoredOAuthTokenRepository.
#[derive(Debug)]
pub struct SdkOAuthTokenRepository {
    sdk: Arc<SdkAuthApp>,
}

impl SdkOAuthTokenRepository {
    pub fn new(sdk: Arc<SdkAuthApp>) -> Self {
        Self { sdk }
    }
}

#[async_trait::async_trait]
impl inbound_sync_domain::OAuthTokenRepository for SdkOAuthTokenRepository {
    async fn save(
        &self,
        token: &inbound_sync_domain::StoredOAuthToken,
    ) -> errors::Result<()> {
        if token.provider == inbound_sync_domain::OAuthProvider::Github
            && github_oauth_broker_enabled()
        {
            return Err(errors::Error::bad_request(
                "GitHub tokens are managed by Tachyon OAuth broker",
            ));
        }
        let expires_in = token
            .expires_at
            .map(|exp| (exp - chrono::Utc::now()).num_seconds().max(0))
            .unwrap_or(3600);

        let scope = if token.scopes.is_empty() {
            None
        } else {
            Some(token.scopes.join(" "))
        };

        let sdk_tenant_id = TenantId::new(token.tenant_id.as_ref())?;
        let config = self.sdk.sdk_config_for_tenant(&sdk_tenant_id).await?;
        let body = serde_json::json!({
            "provider": token.provider.to_string(),
            "accessToken": token.access_token,
            "refreshToken": token.refresh_token,
            "expiresIn": expires_in,
            "scope": scope,
            "providerUserId": token.external_account_id
                .as_deref()
                .unwrap_or("unknown"),
        });

        let _: serde_json::Value =
            SdkAuthApp::rest_post(&config, "/v1/auth/oauth-tokens", &body)
                .await?;

        Ok(())
    }

    async fn find_by_tenant_and_provider(
        &self,
        tenant_id: &value_object::TenantId,
        provider: inbound_sync_domain::OAuthProvider,
    ) -> errors::Result<Option<inbound_sync_domain::StoredOAuthToken>> {
        let sdk_tenant_id = TenantId::new(tenant_id.as_ref())?;
        if provider == inbound_sync_domain::OAuthProvider::Github
            && github_oauth_broker_enabled()
        {
            let config = self.sdk.github_broker_tenant(
                &crate::domain::LIBRARY_TENANT,
                &self.sdk.service.token().await?,
            )?;
            return Ok(SdkAuthApp::github_broker_token(
                &config,
                &sdk_tenant_id,
            )
            .await?
            .map(|token| {
                inbound_sync_domain::StoredOAuthToken {
                    id: String::new(),
                    tenant_id: tenant_id.clone(),
                    provider,
                    access_token: token.access_token,
                    refresh_token: None,
                    token_type: "Bearer".into(),
                    expires_at: Some(token.expires_at),
                    scopes: vec![],
                    external_account_id: Some(token.provider_user_id),
                    external_account_name: None,
                    created_at: chrono::Utc::now(),
                    updated_at: chrono::Utc::now(),
                }
            }));
        }
        let config = self.sdk.sdk_config_for_tenant(&sdk_tenant_id).await?;
        let path = format!("/v1/auth/oauth-tokens/{}", provider);
        match SdkAuthApp::rest_get::<RestOAuthTokenDetail>(&config, &path)
            .await
        {
            Ok(detail) => {
                let expires_at = chrono::DateTime::parse_from_rfc3339(
                    &detail.expires_at,
                )
                .ok()
                .map(|dt| dt.with_timezone(&chrono::Utc));

                Ok(Some(inbound_sync_domain::StoredOAuthToken {
                    id: String::new(),
                    tenant_id: tenant_id.clone(),
                    provider,
                    access_token: detail.access_token,
                    refresh_token: detail.refresh_token.flatten(),
                    token_type: "Bearer".to_string(),
                    expires_at,
                    scopes: vec![],
                    external_account_id: Some(detail.provider_user_id),
                    external_account_name: None,
                    created_at: chrono::Utc::now(),
                    updated_at: chrono::Utc::now(),
                }))
            }
            Err(e) if is_not_found(&e) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn delete(
        &self,
        tenant_id: &value_object::TenantId,
        provider: inbound_sync_domain::OAuthProvider,
    ) -> errors::Result<()> {
        let sdk_tenant_id = TenantId::new(tenant_id.as_ref())?;
        if provider == inbound_sync_domain::OAuthProvider::Github
            && github_oauth_broker_enabled()
        {
            let config = self.sdk.github_broker_tenant(
                &crate::domain::LIBRARY_TENANT,
                &self.sdk.service.token().await?,
            )?;
            return SdkAuthApp::rest_delete(
                &config,
                &format!(
                    "{}?tenant_id={sdk_tenant_id}",
                    github_oauth::TOKEN_PATH
                ),
            )
            .await;
        }
        let config = self.sdk.sdk_config_for_tenant(&sdk_tenant_id).await?;
        let path = format!("/v1/auth/oauth-tokens/{}", provider);
        SdkAuthApp::rest_delete(&config, &path).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_graphql::ErrorExtensions;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tracing_subscriber::prelude::*;

    const TEST_TENANT_ID: &str = "tn_01j702qf86pc2j35s0kv0gv3gy";

    /// tachyon answers an invitation with a wrapper around the user.
    /// Reading the body as a bare user failed every invitation after
    /// tachyon had already granted access.
    #[test]
    fn an_invite_response_for_an_existing_user_carries_the_user() {
        let resp: RestInviteUserResponse =
            serde_json::from_value(serde_json::json!({
                "invitationSent": false,
                "email": "member@example.com",
                "user": {
                    "id": "us_01ke1h5471vxsbscp8jd3bramn",
                    "email": "member@example.com",
                    "name": null,
                    "role": "GENERAL",
                    "tenants": [TEST_TENANT_ID],
                },
                "deprecatedInviteIdPath": true,
            }))
            .unwrap();

        match invite_outcome_from_rest(resp).unwrap() {
            InviteUserOutcome::TenantAccessGranted(user) => {
                assert_eq!(
                    user.id().to_string(),
                    "us_01ke1h5471vxsbscp8jd3bramn"
                );
                assert_eq!(user.tenants().len(), 1);
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }

    #[test]
    fn an_invite_response_for_a_new_email_has_no_user() {
        let resp: RestInviteUserResponse =
            serde_json::from_value(serde_json::json!({
                "invitationSent": true,
                "email": "new@example.com",
                "user": null,
                "deprecatedInviteIdPath": false,
            }))
            .unwrap();

        assert!(matches!(
            invite_outcome_from_rest(resp).unwrap(),
            InviteUserOutcome::InvitationSent { email: Some(email) }
                if email == "new@example.com"
        ));
    }

    fn public_error_class(error: &errors::Error) -> &'static str {
        match error {
            errors::Error::Unauthorized { .. } => "unauthorized",
            errors::Error::Forbidden { .. } => "forbidden",
            errors::Error::NotFound { .. } => "not_found",
            errors::Error::BadRequest { .. } => "bad_request",
            errors::Error::ServiceUnavailable { .. } => {
                "service_unavailable"
            }
            errors::Error::InternalServerError { .. } => "internal",
            errors::Error::Conflict { .. }
            | errors::Error::PaymentRequired { .. } => "other",
        }
    }

    fn test_config(base_url: String) -> Configuration {
        Configuration {
            base_path: base_url,
            client: reqwest::Client::new(),
            ..Default::default()
        }
    }

    fn fast_retry_policy() -> SdkGetRetryPolicy {
        SdkGetRetryPolicy {
            max_attempts: 3,
            per_attempt_timeout: Duration::from_millis(20),
            total_budget: Duration::from_millis(150),
            base_delay: Duration::from_millis(2),
            max_jitter: Duration::ZERO,
        }
    }

    async fn single_response_case(
        status: &str,
        body: &str,
    ) -> SdkRequestError {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = tokio::time::timeout(
                Duration::from_secs(1),
                listener.accept(),
            )
            .await
            .unwrap()
            .unwrap();
            let mut request = vec![0_u8; 4096];
            let _ = socket.read(&mut request).await;
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let config = test_config(format!("http://{addr}"));
        let error =
            SdkAuthApp::rest_get_query_with_policy::<SdkOperatorResp>(
                &config,
                "/v1/auth/operators/by-alias",
                &[("platform_id", TEST_TENANT_ID), ("alias", "safe-alias")],
                fast_retry_policy(),
            )
            .await
            .unwrap_err();
        server.await.unwrap();

        error
    }

    async fn policy_check_response_case(
        status: &str,
        body: &str,
        request_id: Option<&str>,
    ) -> errors::Result<()> {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let request_id_header = request_id
            .map(|request_id| format!("x-request-id: {request_id}\r\n"))
            .unwrap_or_default();
        let response = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\n{request_id_header}connection: close\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0_u8; 4096];
            let n = socket.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..n]);
            assert!(request.contains("POST /v1/auth/policies/check "));
            assert!(request.contains("authorization: Bearer caller-token"));
            assert!(request
                .contains("x-operator-id: tn_01j702qf86pc2j35s0kv0gv3gz"));
            assert!(request.contains("library:CreateRepo"));
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let default_tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let operator: TenantId =
            "tn_01j702qf86pc2j35s0kv0gv3gz".parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &default_tenant,
            "caller-token",
        );
        let executor = tachyon_sdk::auth::Executor::SystemUser;
        let multi_tenancy =
            tachyon_sdk::auth::MultiTenancy::new(None, Some(operator));
        let result = sdk
            .check_policy(&tachyon_sdk::auth::CheckPolicyInput {
                executor: &executor,
                multi_tenancy: &multi_tenancy,
                action: "library:CreateRepo",
            })
            .await;
        server.await.unwrap();
        result
    }

    /// `delete_operator` must scope the request to the operator being
    /// deleted, not the caller's ambient tenant: the endpoint authorizes
    /// the acting scope, and only the target itself (owner path) or its
    /// parent platform may delete.
    #[tokio::test]
    async fn delete_operator_scopes_the_request_to_the_target() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = r#"{"success":true}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0_u8; 4096];
            let n = socket.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..n]);
            assert!(
                request.contains(
                    "DELETE /v1/auth/operators/tn_01j702qf86pc2j35s0kv0gv3gz "
                ),
                "request was:\n{request}"
            );
            assert!(
                request.contains(
                    "x-operator-id: tn_01j702qf86pc2j35s0kv0gv3gz"
                ),
                "request was:\n{request}"
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let default_tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let operator: TenantId =
            "tn_01j702qf86pc2j35s0kv0gv3gz".parse().unwrap();
        let platform: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &default_tenant,
            "caller-token",
        );
        let executor = tachyon_sdk::auth::Executor::SystemUser;
        // Ambient context deliberately points at a different tenant to
        // prove the implementation scopes to the input, not the context.
        let ambient = tachyon_sdk::auth::MultiTenancy::new(
            None,
            Some(default_tenant.clone()),
        );
        sdk.delete_operator(&tachyon_sdk::auth::DeleteOperatorInput {
            executor: &executor,
            multi_tenancy: &ambient,
            platform_id: &platform,
            operator_id: &operator,
        })
        .await
        .unwrap();
        server.await.unwrap();
    }

    #[test]
    fn sdk_request_error_mapping_separates_auth_and_dependency_failures() {
        let cases = [
            (
                "401",
                SdkRequestError::http_status(
                    reqwest::StatusCode::UNAUTHORIZED,
                ),
                "http_status",
                "unauthorized",
                true,
            ),
            (
                "403",
                SdkRequestError::http_status(
                    reqwest::StatusCode::FORBIDDEN,
                ),
                "http_status",
                "forbidden",
                true,
            ),
            (
                "404",
                SdkRequestError::http_status(
                    reqwest::StatusCode::NOT_FOUND,
                ),
                "http_status",
                "not_found",
                false,
            ),
            (
                "5xx",
                SdkRequestError::http_status(
                    reqwest::StatusCode::BAD_GATEWAY,
                ),
                "http_status",
                "service_unavailable",
                false,
            ),
            (
                "decode",
                SdkRequestError::decode(),
                "decode",
                "internal",
                false,
            ),
            (
                "timeout",
                SdkRequestError::Transport {
                    retryable: true,
                    timeout: true,
                    connect: false,
                    attempts: 1,
                },
                "transport",
                "service_unavailable",
                false,
            ),
            (
                "connect",
                SdkRequestError::Transport {
                    retryable: true,
                    timeout: false,
                    connect: true,
                    attempts: 1,
                },
                "transport",
                "service_unavailable",
                false,
            ),
        ];

        for (name, sdk_error, error_kind, public_class, is_auth) in cases {
            assert_eq!(sdk_error.error_kind(), error_kind, "case={name}");
            let public_error = sdk_error.into_public_error();
            assert_eq!(
                public_error_class(&public_error),
                public_class,
                "case={name}"
            );
            assert_eq!(
                matches!(
                    public_error,
                    errors::Error::Unauthorized { .. }
                        | errors::Error::Forbidden { .. }
                ),
                is_auth,
                "case={name}"
            );
            assert!(
                !public_error.to_string().contains("SDK auth error"),
                "case={name}"
            );
        }
    }

    #[tokio::test]
    async fn status_and_decode_failures_are_not_retried() {
        let cases = [
            ("401 Unauthorized", "{}", "unauthorized"),
            ("403 Forbidden", "{}", "forbidden"),
            ("404 Not Found", "{}", "not_found"),
            ("502 Bad Gateway", "{}", "service_unavailable"),
            ("200 OK", "not-json", "internal"),
        ];

        for (status, body, expected_class) in cases {
            let sdk_error = single_response_case(status, body).await;
            assert_eq!(sdk_error.attempts(), 1, "status={status}");
            assert_eq!(
                public_error_class(&sdk_error.into_public_error()),
                expected_class,
                "status={status}"
            );
        }
    }

    #[tokio::test]
    async fn check_policy_distinguishes_deny_from_upstream_failures() {
        let deny = policy_check_response_case(
            "200 OK",
            r#"{"results":[{"action":"library:CreateRepo","allowed":false}]}"#,
            Some("auth-deny-request"),
        )
        .await
        .unwrap_err();
        assert!(matches!(deny, errors::Error::Forbidden { .. }));
        assert!(deny.to_string().contains("library:CreateRepo"));

        let authentication_failure = policy_check_response_case(
            "401 Unauthorized",
            "{}",
            Some("auth-401-request"),
        )
        .await
        .unwrap_err();
        assert!(matches!(
            authentication_failure,
            errors::Error::Unauthorized { .. }
        ));
        assert!(!authentication_failure
            .to_string()
            .contains("library:CreateRepo"));

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = listener.local_addr().unwrap();
        drop(listener);
        let tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{closed_addr}"),
            &tenant,
            "caller-token",
        );
        let transport_failure = sdk
            .check_policy(&tachyon_sdk::auth::CheckPolicyInput {
                executor: &tachyon_sdk::auth::Executor::SystemUser,
                multi_tenancy: &tachyon_sdk::auth::MultiTenancy::default(),
                action: "library:CreateRepo",
            })
            .await
            .unwrap_err();
        assert!(matches!(
            transport_failure,
            errors::Error::ServiceUnavailable { .. }
        ));
    }

    #[test]
    fn check_policy_breadcrumb_keeps_status_and_correlation() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let events = sentry::test::with_captured_events(|| {
            let error = runtime.block_on(policy_check_response_case(
                "401 Unauthorized",
                "{}",
                Some("auth-correlation-401"),
            ));
            assert!(matches!(
                error,
                Err(errors::Error::Unauthorized { .. })
            ));
            sentry::capture_message(
                "check policy observability test",
                sentry::Level::Error,
            );
        });

        let breadcrumb = events[0]
            .breadcrumbs
            .iter()
            .find(|breadcrumb| {
                breadcrumb.category.as_deref() == Some("sdk_auth")
                    && breadcrumb
                        .data
                        .get("operation")
                        .and_then(|value| value.as_str())
                        == Some("check_policy")
            })
            .expect("check_policy breadcrumb must be captured");
        assert_eq!(
            breadcrumb
                .data
                .get("http_status")
                .and_then(|value| value.as_u64()),
            Some(401)
        );
        assert_eq!(
            breadcrumb
                .data
                .get("upstream_request_id")
                .and_then(|value| value.as_str()),
            Some("auth-correlation-401")
        );
    }

    #[tokio::test]
    async fn timeout_and_connect_send_failures_are_bounded_and_retryable() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let timeout_addr = listener.local_addr().unwrap();
        let timeout_attempts = Arc::new(AtomicUsize::new(0));
        let server_attempts = timeout_attempts.clone();
        let server = tokio::spawn(async move {
            let mut sockets = Vec::new();
            for _ in 0..3 {
                let (socket, _) = tokio::time::timeout(
                    Duration::from_secs(1),
                    listener.accept(),
                )
                .await
                .unwrap()
                .unwrap();
                server_attempts.fetch_add(1, Ordering::SeqCst);
                sockets.push(socket);
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        });

        let timeout_error =
            SdkAuthApp::rest_get_query_with_policy::<SdkOperatorResp>(
                &test_config(format!("http://{timeout_addr}")),
                "/v1/auth/operators/by-alias",
                &[],
                fast_retry_policy(),
            )
            .await
            .unwrap_err();
        server.await.unwrap();
        assert_eq!(timeout_attempts.load(Ordering::SeqCst), 3);
        assert!(timeout_error.retryable());
        assert!(timeout_error.timeout());
        assert!(!timeout_error.connect());
        assert_eq!(timeout_error.attempts(), 3);

        let closed_listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed_listener.local_addr().unwrap();
        drop(closed_listener);
        let connect_error =
            SdkAuthApp::rest_get_query_with_policy::<SdkOperatorResp>(
                &test_config(format!("http://{closed_addr}")),
                "/v1/auth/operators/by-alias",
                &[],
                fast_retry_policy(),
            )
            .await
            .unwrap_err();
        assert!(connect_error.retryable());
        assert!(connect_error.connect());
        assert!(!connect_error.timeout());
        assert_eq!(connect_error.attempts(), 3);
    }

    #[test]
    fn transport_failure_is_redacted_and_captured_once() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let mut rendered_error = String::new();
        let mut redacted_inputs = Vec::new();

        let events = sentry::test::with_captured_events(|| {
            let subscriber = tracing_subscriber::registry().with(
                sentry_tracing::layer().event_filter(|metadata| {
                    if metadata.level() == &tracing::Level::ERROR {
                        sentry_tracing::EventFilter::Event
                    } else {
                        sentry_tracing::EventFilter::Ignore
                    }
                }),
            );
            tracing::subscriber::with_default(subscriber, || {
                runtime.block_on(async {
                    let listener =
                        tokio::net::TcpListener::bind("127.0.0.1:0")
                            .await
                            .unwrap();
                    let closed_addr = listener.local_addr().unwrap();
                    drop(listener);

                    let base_url = format!("http://{closed_addr}");
                    let alias = "query-identifier-marker";
                    let credential = "credential-marker";
                    let tenant_id: TenantId =
                        TEST_TENANT_ID.parse().unwrap();
                    let sdk = SdkAuthApp::new(
                        base_url.clone(),
                        &tenant_id,
                        credential,
                    );
                    let error = sdk
                        .get_operator_by_alias(&tenant_id, alias)
                        .await
                        .unwrap_err();

                    assert!(matches!(
                        error,
                        errors::Error::ServiceUnavailable { .. }
                    ));
                    assert!(!matches!(
                        error,
                        errors::Error::Unauthorized { .. }
                            | errors::Error::Forbidden { .. }
                    ));

                    rendered_error = format!("{error:?}\n{error}");
                    redacted_inputs = vec![
                        base_url,
                        closed_addr.to_string(),
                        alias.to_string(),
                        tenant_id.as_str().to_string(),
                        credential.to_string(),
                    ];

                    crate::handler::graphql::log_graphql_operation_error(
                        "library_query",
                        &error,
                    );
                    let _ = error.extend();
                });
            });
        });

        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].message.as_deref(),
            Some("ServiceUnavailable: Upstream dependency unavailable")
        );

        let sdk_breadcrumb = events[0]
            .breadcrumbs
            .iter()
            .find(|breadcrumb| {
                breadcrumb.category.as_deref() == Some("sdk_auth")
            })
            .expect(
                "sdk_auth breadcrumb must be attached to the error event",
            );
        assert_eq!(
            sdk_breadcrumb
                .data
                .get("operation")
                .and_then(|value| value.as_str()),
            Some("get_operator_by_alias")
        );
        assert_eq!(
            sdk_breadcrumb
                .data
                .get("error_kind")
                .and_then(|value| value.as_str()),
            Some("transport")
        );
        assert_eq!(
            sdk_breadcrumb
                .data
                .get("retryable")
                .and_then(|value| value.as_bool()),
            Some(true)
        );
        assert_eq!(
            sdk_breadcrumb
                .data
                .get("connect")
                .and_then(|value| value.as_bool()),
            Some(true)
        );

        let sentry_payload = format!("{:#?}", events[0]);
        for sensitive in redacted_inputs {
            assert!(!rendered_error.contains(&sensitive));
            assert!(!sentry_payload.contains(&sensitive));
        }
    }

    #[tokio::test]
    async fn sign_in_with_platform_sends_operator_header_directly(
    ) -> anyhow::Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0_u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_string();

            assert!(
                request.contains(
                    "x-operator-id: tn_01j702qf86pc2j35s0kv0gv3gy"
                ),
                "request was missing x-operator-id header: {request}"
            );

            let body = serde_json::json!({
                "user": {
                    "id": "us_01hs2yepy5hw4rz8pdq2wywnwt",
                    "role": "GENERAL",
                    "tenants": ["tn_01j702qf86pc2j35s0kv0gv3gy"]
                }
            })
            .to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let tenant_id: TenantId =
            "tn_01j702qf86pc2j35s0kv0gv3gy".parse()?;
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "pk_test_service_token",
        );

        let user = sdk
            .sign_in_with_platform(
                tenant_id.as_str(),
                "access-token",
                Some(true),
                None,
                None,
            )
            .await?;

        assert_eq!(user.id().as_str(), "us_01hs2yepy5hw4rz8pdq2wywnwt");
        server.await?;

        Ok(())
    }

    #[tokio::test]
    async fn find_operators_by_user_uses_public_auth_endpoint(
    ) -> anyhow::Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0_u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_string();

            assert!(
                request.contains("GET /v1/auth/operators/by-user?"),
                "request did not call operators by-user endpoint: {request}"
            );
            assert!(
                request.contains(
                    "x-operator-id: tn_01j702qf86pc2j35s0kv0gv3gy"
                ),
                "request was missing x-operator-id header: {request}"
            );
            assert!(
                !request.to_ascii_lowercase().contains("authorization:"),
                "public operator lookup must not send Authorization: {request}"
            );

            let body = serde_json::json!({
                "operators": [{
                    "id": "tn_01j702qf86pc2j35s0kv0gv3gy",
                    "name": "Library",
                    "operatorName": "library",
                    "platformId": "tn_01j702qf86pc2j35s0kv0gv3gy"
                }]
            })
            .to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(response.as_bytes()).await.unwrap();
        });

        let tenant_id: TenantId =
            "tn_01j702qf86pc2j35s0kv0gv3gy".parse()?;
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "pk_test_service_token",
        );

        let operators = sdk
            .find_operators_by_user(
                &tenant_id,
                "us_01hs2yepy5hw4rz8pdq2wywnwt",
            )
            .await?;

        assert_eq!(operators.len(), 1);
        assert_eq!(operators[0].id, tenant_id.as_str());
        server.await?;

        Ok(())
    }

    /// Serves a `/v1/me` that counts what reaches it, and returns the
    /// number of requests each of `tokens` produced.
    async fn bootstrap_upstream_hits(tokens: &[&str]) -> usize {
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();

        let app = axum::Router::new().route(
            "/v1/me",
            axum::routing::get(move || {
                counter.fetch_add(1, Ordering::SeqCst);
                async move {
                    axum::Json(serde_json::json!({
                        "user": { "id": "us_01testcaller" },
                        "tenants": [{ "id": "tn_01memberofthis" }],
                    }))
                }
            }),
        );

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );

        for token in tokens {
            let user = sdk.bootstrap_token(token).await.unwrap();
            assert_eq!(user.id.to_string(), "us_01testcaller");
            assert_eq!(
                user.tenants
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>(),
                vec!["tn_01memberofthis".to_string()],
            );
        }

        hits.load(Ordering::SeqCst)
    }

    /// Verifying a bearer is the slowest call on the request path, and
    /// a single GraphQL query used to repeat it once per resolver.
    #[tokio::test]
    async fn a_token_is_verified_once_within_the_cache_window() {
        let hits = bootstrap_upstream_hits(&[
            "cache-window-token",
            "cache-window-token",
            "cache-window-token",
        ])
        .await;

        assert_eq!(hits, 1, "the repeat calls came from the cache");
    }

    /// The cache is keyed by credential, so one caller's verification
    /// can never answer for another's.
    #[tokio::test]
    async fn each_token_is_verified_on_its_own() {
        let hits = bootstrap_upstream_hits(&[
            "distinct-token-a",
            "distinct-token-b",
        ])
        .await;

        assert_eq!(hits, 2);
    }

    /// A JWT that expires sooner than the cache window bounds its own
    /// entry: a cached user must never outlive the credential it was
    /// read from.
    #[test]
    fn a_token_expiry_shortens_its_cache_entry() {
        let expires_at = chrono::Utc::now().timestamp() + 10;
        let token = jwt_expiring_at(expires_at);

        let ttl = token_cache_ttl(&token);

        assert!(
            ttl <= Duration::from_secs(10),
            "an entry must not outlive the token: {ttl:?}"
        );
        assert!(!ttl.is_zero(), "a live token is still cacheable");
    }

    /// An already-expired token is not worth caching at all.
    #[test]
    fn an_expired_token_is_not_cached() {
        let expires_at = chrono::Utc::now().timestamp() - 1;

        assert_eq!(
            token_cache_ttl(&jwt_expiring_at(expires_at)),
            Duration::ZERO
        );
    }

    /// An opaque credential carries no expiry to read, and falls back
    /// to the window every entry is bounded by anyway.
    #[test]
    fn a_token_without_a_readable_expiry_uses_the_configured_window() {
        assert_eq!(token_cache_ttl("not-a-jwt"), verify_cache_ttl());
    }

    fn jwt_expiring_at(expires_at: i64) -> String {
        let claims = serde_json::json!({ "exp": expires_at }).to_string();
        format!(
            "{}.{}.{}",
            URL_SAFE_NO_PAD.encode(r#"{"alg":"none"}"#),
            URL_SAFE_NO_PAD.encode(claims),
            URL_SAFE_NO_PAD.encode("signature"),
        )
    }

    fn headers_from(pairs: &[(&str, &str)]) -> reqwest::header::HeaderMap {
        let mut headers = reqwest::header::HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(
                reqwest::header::HeaderName::from_bytes(name.as_bytes())
                    .unwrap(),
                value.parse().unwrap(),
            );
        }
        headers
    }

    /// Callers with different tokens share one connection, each request
    /// still carrying its own headers. Clients used to be kept per header
    /// set, so every new caller reconnected and repeated the TLS handshake.
    #[tokio::test]
    async fn callers_with_different_tokens_share_one_connection() {
        use std::net::SocketAddr;
        let seen: Arc<std::sync::Mutex<Vec<(SocketAddr, String, String)>>> =
            Arc::default();
        let recorded = seen.clone();
        let app = axum::Router::new().route(
            "/probe",
            axum::routing::get(
                move |axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<SocketAddr>,
                      headers: axum::http::HeaderMap| {
                    let recorded = recorded.clone();
                    async move {
                        let get = |name: &str| {
                            headers
                                .get(name)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or_default()
                                .to_string()
                        };
                        recorded.lock().unwrap().push((
                            peer,
                            get("authorization"),
                            get("x-operator-id"),
                        ));
                        "ok"
                    }
                },
            ),
        );
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        let tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant,
            "service-token",
        );
        for token in ["token-one", "token-two"] {
            let config = sdk.sdk_config_with_token(token);
            let response = config
                .client
                .get(format!("{}/probe", config.base_path))
                .send_with(&config)
                .await
                .unwrap();
            assert!(response.status().is_success());
            let _ = response.text().await;
        }

        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].1, "Bearer token-one");
        assert_eq!(seen[1].1, "Bearer token-two");
        assert_eq!(seen[0].2, TEST_TENANT_ID);
        assert_eq!(
            seen[0].0, seen[1].0,
            "both requests used one connection"
        );
    }

    /// A header the request sets itself wins over the configuration's, as
    /// it did when the headers were the client's defaults.
    #[test]
    fn a_header_set_on_the_request_wins_over_the_configuration() {
        let config = Configuration {
            headers: headers_from(&[("x-operator-id", "tn_01configured")]),
            ..Default::default()
        };
        let mut request = reqwest::Client::new()
            .get("http://localhost/")
            .header("x-operator-id", "tn_01explicit")
            .build()
            .unwrap();

        config.apply_headers(&mut request);

        let values: Vec<_> =
            request.headers().get_all("x-operator-id").iter().collect();
        assert_eq!(values, vec!["tn_01explicit"]);
    }

    /// A configuration printed with `{:?}` shows no token.
    #[test]
    fn a_configuration_does_not_print_its_token() {
        let tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk =
            SdkAuthApp::new("http://localhost", &tenant, "service-token");

        let printed =
            format!("{:?}", sdk.sdk_config_with_token("secret-token"));

        assert!(!printed.contains("secret-token"), "{printed}");
    }

    /// Serve one GraphQL response and hand back the request it answered.
    async fn attach_sa_policy_against(
        response_body: serde_json::Value,
    ) -> (errors::Result<()>, String) {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0_u8; 8192];
            let n = socket.read(&mut buf).await.unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = response_body.to_string();
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(response.as_bytes()).await.unwrap();
            request
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "pk_test_service_token",
        );
        let executor = auth::test_helper::create_test_executor();
        let multi_tenancy = auth::test_helper::create_test_multi_tenancy();
        let result = AuthApp::attach_sa_policy(
            &sdk,
            &auth::AttachSaPolicyInput {
                executor: &executor,
                multi_tenancy: &multi_tenancy,
                service_account_id: &"sa_01libraryreader"
                    .to_string()
                    .into(),
                policy_id: &PolicyId::new("pol_01libraryreporeader"),
            },
        )
        .await;

        (result, server.await.unwrap())
    }

    #[tokio::test]
    async fn attach_sa_policy_sends_the_graphql_mutation() {
        let (result, request) = attach_sa_policy_against(serde_json::json!({
            "data": { "attachServiceAccountPolicy": { "success": true } }
        }))
        .await;

        result.unwrap();
        assert!(request.starts_with("POST /v1/graphql "), "{request}");
        assert!(
            request.contains("attachServiceAccountPolicy"),
            "{request}"
        );
        assert!(
            request.contains(r#""serviceAccountId":"sa_01libraryreader""#),
            "{request}"
        );
        assert!(
            request.contains(r#""policyId":"pol_01libraryreporeader""#),
            "{request}"
        );
    }

    /// GraphQL refuses with a 200 and an `errors` entry; that must not
    /// read as success.
    #[tokio::test]
    async fn attach_sa_policy_surfaces_a_graphql_refusal() {
        let (result, _) = attach_sa_policy_against(serde_json::json!({
            "data": null,
            "errors": [{
                "message": "Forbidden: auth:AttachServiceAccountPolicy",
                "extensions": { "code": "FORBIDDEN" }
            }]
        }))
        .await;

        assert_eq!(public_error_class(&result.unwrap_err()), "forbidden");
    }
}

#[cfg(test)]
mod caller_token_scope_tests {
    use super::*;
    use tachyon_sdk::auth::test_helper::TEST_TENANT_ID;

    #[tokio::test]
    async fn forwards_the_request_caller_token() {
        let observed =
            caller_token_scope(Some("caller-jwt".to_string()), async {
                request_caller_token()
            })
            .await;

        assert_eq!(observed.as_deref(), Some("caller-jwt"));
    }

    #[tokio::test]
    async fn reports_no_token_for_anonymous_requests() {
        let observed =
            caller_token_scope(None, async { request_caller_token() })
                .await;

        assert_eq!(observed, None);
    }

    #[tokio::test]
    async fn reports_no_token_outside_a_request() {
        assert_eq!(request_caller_token(), None);
    }

    fn headers_with_authorization(value: &str) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            value.parse().unwrap(),
        );
        headers
    }

    #[test]
    fn accepts_the_bearer_scheme_in_any_case() {
        for scheme in ["Bearer", "bearer", "BEARER", "BeArEr"] {
            let headers = headers_with_authorization(&format!(
                "{scheme} token-value"
            ));

            assert_eq!(
                bearer_token_from_headers(&headers).as_deref(),
                Some("token-value"),
                "scheme {scheme} must be accepted",
            );
        }
    }

    #[test]
    fn ignores_non_bearer_and_empty_credentials() {
        for value in ["Basic dXNlcjpwYXNz", "Bearer", "Bearer   ", "token"]
        {
            let headers = headers_with_authorization(value);

            assert_eq!(
                bearer_token_from_headers(&headers),
                None,
                "value {value:?} must not yield a token",
            );
        }
    }

    #[test]
    fn reports_no_token_without_an_authorization_header() {
        assert_eq!(
            bearer_token_from_headers(&axum::http::HeaderMap::new()),
            None
        );
    }

    #[tokio::test]
    async fn operator_lookup_sends_the_caller_token() {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = requests.clone();

        let app = axum::Router::new().route(
            "/v1/auth/operators/by-alias",
            axum::routing::get(move |headers: axum::http::HeaderMap| {
                let captured = captured.clone();
                async move {
                    let auth = headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string);
                    captured.lock().unwrap().push(auth);
                    axum::http::StatusCode::NOT_FOUND
                }
            }),
        );

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );

        let _ = caller_token_scope(Some("caller-jwt".to_string()), async {
            sdk.get_operator_by_alias(&tenant_id, "some-org").await
        })
        .await;

        let seen = requests.lock().unwrap().clone();
        assert_eq!(seen, vec![Some("Bearer caller-jwt".to_string())]);
    }

    /// Runs one `check_policy` call against a stub tachyon-api and
    /// returns the Authorization header it received.
    async fn authorization_for_check_policy(
        executor: &dyn auth::ExecutorAction,
    ) -> Option<String> {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = requests.clone();

        let app = axum::Router::new().route(
            "/v1/auth/policies/check",
            axum::routing::post(move |headers: axum::http::HeaderMap| {
                let captured = captured.clone();
                async move {
                    let auth = headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string);
                    captured.lock().unwrap().push(auth);
                    axum::Json(serde_json::json!({ "results": [{
                        "action": "library:CreateOrganization",
                        "allowed": true,
                    }] }))
                }
            }),
        );

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );
        let multi_tenancy = auth::MultiTenancy::new(
            Some(tenant_id.clone()),
            Some(tenant_id.clone()),
        );

        let _ = caller_token_scope(Some("caller-jwt".to_string()), async {
            AuthApp::check_policy(
                &sdk,
                &auth::CheckPolicyInput {
                    executor,
                    multi_tenancy: &multi_tenancy,
                    action: "library:CreateOrganization",
                },
            )
            .await
        })
        .await;

        let seen = requests.lock().unwrap().clone();
        seen.into_iter().next().flatten()
    }

    #[derive(Debug)]
    struct UserExecutor;

    impl auth::ExecutorAction for UserExecutor {
        fn get_id(&self) -> &str {
            "us_01testcaller"
        }
        fn has_tenant_id(&self, _tenant_id: &TenantId) -> bool {
            true
        }
        fn is_system_user(&self) -> bool {
            false
        }
        fn is_user(&self) -> bool {
            true
        }
        fn is_service_account(&self) -> bool {
            false
        }
        fn is_none(&self) -> bool {
            false
        }
    }

    #[tokio::test]
    async fn context_calls_for_a_user_send_the_caller_token() {
        // Otherwise tachyon-api resolves the executor from this
        // service account's key and evaluates its policies instead of
        // the signed-in user's. `x-user-id` cannot substitute: it is
        // honoured only in debug builds.
        assert_eq!(
            authorization_for_check_policy(&UserExecutor).await,
            Some("Bearer caller-jwt".to_string()),
        );
    }

    #[tokio::test]
    async fn context_calls_for_the_system_keep_the_process_credential() {
        // Provisioning done on nobody's behalf — sign-in policy
        // seeding, for one — has no caller to borrow.
        assert_eq!(
            authorization_for_check_policy(&auth::Executor::SystemUser)
                .await,
            Some("Bearer process-level-token".to_string()),
        );
    }

    #[tokio::test]
    async fn context_calls_for_a_service_account_send_the_caller_token() {
        let executor = auth::Executor::ServiceAccount(Box::new(
            auth::ServiceAccount {
                id: Default::default(),
                tenant_id: TEST_TENANT_ID.parse().unwrap(),
                name: "MCP test key".to_string(),
                created_at: chrono::Utc::now(),
            },
        ));
        assert_eq!(
            authorization_for_check_policy(&executor).await,
            Some("Bearer caller-jwt".to_string()),
            "API-key policies must not be evaluated using the service's fallback credential",
        );
    }

    #[tokio::test]
    async fn context_calls_for_an_anonymous_caller_send_no_credential() {
        // Lending an anonymous request the process credential ran it
        // upstream as Library's service account in the platform tenant.
        // Without a credential tachyon-api answers 401, as it does for
        // any anonymous request.
        assert_eq!(
            authorization_for_check_policy(&auth::Executor::None).await,
            None,
        );
    }

    #[test]
    fn github_connections_need_a_member_of_an_organization_tenant() {
        let org: TenantId =
            "tn_01hy91qw3362djx6z9jerr34v4".parse().unwrap();
        let in_org = auth::MultiTenancy::new(None, Some(org.clone()));
        let in_platform = auth::MultiTenancy::new(
            Some(crate::domain::LIBRARY_TENANT.clone()),
            Some(crate::domain::LIBRARY_TENANT.clone()),
        );

        assert_eq!(
            github_token_tenant(&UserExecutor, &in_org).unwrap(),
            org
        );
        // One slot shared by every Library user.
        assert!(matches!(
            github_token_tenant(&UserExecutor, &in_platform),
            Err(errors::Error::Forbidden { .. })
        ));
        assert!(matches!(
            github_token_tenant(&auth::Executor::None, &in_org),
            Err(errors::Error::Unauthorized { .. })
        ));
        assert!(github_token_tenant(
            &UserExecutor,
            &auth::MultiTenancy::new(None, None)
        )
        .is_err());

        #[derive(Debug)]
        struct Outsider;
        impl auth::ExecutorAction for Outsider {
            fn get_id(&self) -> &str {
                "us_01testoutsider"
            }
            fn has_tenant_id(&self, _tenant_id: &TenantId) -> bool {
                false
            }
            fn is_system_user(&self) -> bool {
                false
            }
            fn is_user(&self) -> bool {
                true
            }
            fn is_service_account(&self) -> bool {
                false
            }
            fn is_none(&self) -> bool {
                false
            }
        }
        assert!(matches!(
            github_token_tenant(&Outsider, &in_org),
            Err(errors::Error::Forbidden { .. })
        ));
    }

    /// An unsigned JWT with `claims`; only the payload matters to the
    /// classifier, which never trusts it for identity.
    fn fake_jwt(claims: serde_json::Value) -> String {
        let enc = |v: &serde_json::Value| {
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(v).unwrap())
        };
        format!(
            "{}.{}.sig",
            enc(&serde_json::json!({ "alg": "RS256", "kid": "k" })),
            enc(&claims)
        )
    }

    fn library_resource_token() -> String {
        fake_jwt(serde_json::json!({
            "sub": "us_01testcaller",
            "client_id": "mcp_cli",
            "aud": "https://library-api.txcloud.app/mcp",
        }))
    }

    #[test]
    fn classifies_resource_bound_tokens() {
        assert!(is_resource_bound_token(&library_resource_token()));
        assert!(is_resource_bound_token(&fake_jwt(serde_json::json!({
            "client_id": "c", "aud": ["c", "https://other"],
        }))));
        // Issued to the client itself: tachyon-api accepts these.
        assert!(!is_resource_bound_token(&fake_jwt(serde_json::json!({
            "client_id": "c", "aud": "c",
        }))));
        assert!(!is_resource_bound_token(&fake_jwt(serde_json::json!({
            "client_id": "c", "aud": ["c"],
        }))));
        // Cognito tokens, API keys and junk are not resource-bound.
        assert!(!is_resource_bound_token(&fake_jwt(serde_json::json!({
            "sub": "u", "token_use": "access",
        }))));
        assert!(!is_resource_bound_token("pk_live_abc"));
        assert!(!is_resource_bound_token("caller-jwt"));
        assert!(!is_resource_bound_token("a.b.c"));
    }

    #[test]
    fn resource_bound_tokens_are_never_put_in_a_header() {
        let mut headers = reqwest::header::HeaderMap::new();
        insert_bearer(&mut headers, &library_resource_token());
        assert!(headers.get("Authorization").is_none());

        insert_bearer(&mut headers, "caller-jwt");
        assert_eq!(headers["Authorization"], "Bearer caller-jwt");
    }

    /// Importing a tenant records its consent as the importing
    /// administrator, in that tenant, for the account Library runs as.
    /// Without the record tachyon refuses every MCP and CLI caller there.
    #[tokio::test]
    async fn importing_a_tenant_consents_to_the_library_account() {
        const IMPORTED: &str = "tn_01kshr165k3wwr8xyk0e6vy36c";
        const ACCOUNT: &str = "sa_01ma8zzajzdrfjayfxyz2fhbyk";

        for (status, expected) in [
            (axum::http::StatusCode::NO_CONTENT, true),
            (axum::http::StatusCode::FORBIDDEN, false),
        ] {
            let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
            let recorder = seen.clone();
            let app = axum::Router::new().route(
                "/v1/auth/delegation-consents",
                axum::routing::post(
                    move |headers: axum::http::HeaderMap,
                          axum::Json(body): axum::Json<
                        serde_json::Value,
                    >| {
                        recorder.lock().unwrap().push((
                            headers["authorization"]
                                .to_str()
                                .unwrap()
                                .to_string(),
                            headers["x-operator-id"]
                                .to_str()
                                .unwrap()
                                .to_string(),
                            body,
                        ));
                        async move { status }
                    },
                ),
            );
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });

            let library: TenantId = TEST_TENANT_ID.parse().unwrap();
            let mut sdk = SdkAuthApp::new(
                format!("http://{addr}"),
                &library,
                "process-level-token",
            );
            sdk.service =
                sdk.service.with_account(ACCOUNT.parse().unwrap());
            let scope = auth::MultiTenancy::new(
                None,
                Some(IMPORTED.parse().unwrap()),
            );

            let result = caller_token_scope(
                Some("caller-jwt".to_string()),
                sdk.consent_to_delegated_evaluation(&UserExecutor, &scope),
            )
            .await;

            assert_eq!(result.is_ok(), expected, "{result:?}");
            assert_eq!(
                *seen.lock().unwrap(),
                [(
                    "Bearer caller-jwt".to_string(),
                    IMPORTED.to_string(),
                    serde_json::json!({ "serviceAccountId": ACCOUNT }),
                )]
            );
        }
    }

    type PolicyCall = for<'a> fn(
        &'a SdkAuthApp,
        &'a UserExecutor,
        &'a auth::MultiTenancy,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = ()> + Send + 'a>,
    >;

    /// One policy call against a stub tachyon-api, as a user signed in
    /// with `caller_token`. Returns (path, Authorization, body) per request.
    async fn policy_requests_as_user(
        caller_token: String,
        call: PolicyCall,
    ) -> Vec<(String, Option<String>, serde_json::Value)> {
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = requests.clone();
        let app = axum::Router::new().fallback(axum::routing::any(
            move |uri: axum::http::Uri,
                  headers: axum::http::HeaderMap,
                  body: axum::body::Bytes| {
                let captured = captured.clone();
                async move {
                    let auth = headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string);
                    let body = serde_json::from_slice(&body)
                        .unwrap_or(serde_json::Value::Null);
                    captured.lock().unwrap().push((
                        uri.path().to_string(),
                        auth,
                        body,
                    ));
                    axum::Json(serde_json::json!({
                        "results": [{ "action": "library:UpdateRepo", "allowed": true }],
                        "allowed": true,
                    }))
                }
            },
        ));
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );
        let multi_tenancy = auth::MultiTenancy::new(
            Some(tenant_id.clone()),
            Some(tenant_id.clone()),
        );
        caller_token_scope(Some(caller_token), async {
            call(&sdk, &UserExecutor, &multi_tenancy).await
        })
        .await;
        let seen = requests.lock().unwrap().clone();
        seen
    }

    fn policy_response_error_class(error: &errors::Error) -> &'static str {
        match error {
            errors::Error::Forbidden { .. } => "forbidden",
            errors::Error::InternalServerError { .. } => "internal",
            _ => "other",
        }
    }

    async fn check_policy_response_as_caller(
        response: serde_json::Value,
        resource_bound: bool,
        executor: &dyn auth::ExecutorAction,
        batch_actions: Option<&[&str]>,
    ) -> errors::Result<Vec<auth::EvaluatePoliciesBatchOutcome>> {
        let expected_path = if resource_bound {
            CHECK_POLICIES_FOR_USER_PATH
        } else {
            "/v1/auth/policies/check"
        };
        let expected_authorization = if resource_bound {
            "Bearer process-level-token"
        } else {
            "Bearer caller-jwt"
        };
        let expected_actions = serde_json::json!(
            batch_actions.unwrap_or(&["library:UpdateRepo"])
        );
        let app =
            axum::Router::new().fallback(
                axum::routing::any(
                    move |uri: axum::http::Uri,
                          headers: axum::http::HeaderMap,
                          axum::Json(body): axum::Json<
                        serde_json::Value,
                    >| {
                        let response = response.clone();
                        let expected_actions = expected_actions.clone();
                        async move {
                            assert_eq!(uri.path(), expected_path);
                            assert_eq!(
                                headers[axum::http::header::AUTHORIZATION],
                                expected_authorization
                            );
                            assert_eq!(body["actions"], expected_actions);
                            if resource_bound {
                                assert_eq!(
                                    body["userId"],
                                    "us_01testcaller"
                                );
                                assert_eq!(
                                    body["tenantId"],
                                    TEST_TENANT_ID
                                );
                            }
                            axum::Json(response)
                        }
                    },
                ),
            );
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );
        let multi_tenancy = auth::MultiTenancy::new(
            Some(tenant_id.clone()),
            Some(tenant_id),
        );
        let token = if resource_bound {
            library_resource_token()
        } else {
            "caller-jwt".to_string()
        };
        let result = caller_token_scope(Some(token), async {
            match batch_actions {
                Some(actions) => {
                    AuthApp::evaluate_policies_batch(
                        &sdk,
                        &auth::EvaluatePoliciesBatchInput {
                            executor,
                            multi_tenancy: &multi_tenancy,
                            actions,
                        },
                    )
                    .await
                }
                None => AuthApp::check_policy(
                    &sdk,
                    &auth::CheckPolicyInput {
                        executor,
                        multi_tenancy: &multi_tenancy,
                        action: "library:UpdateRepo",
                    },
                )
                .await
                .map(|_| Vec::new()),
            }
        })
        .await;
        server.abort();
        result
    }

    #[tokio::test]
    async fn check_policy_requires_one_matching_decision_for_each_caller() {
        let service_account = auth::Executor::ServiceAccount(Box::new(
            auth::ServiceAccount {
                id: Default::default(),
                tenant_id: TEST_TENANT_ID.parse().unwrap(),
                name: "MCP test key".to_string(),
                created_at: chrono::Utc::now(),
            },
        ));
        let callers: [(&str, bool, &dyn auth::ExecutorAction); 3] = [
            ("user", false, &UserExecutor),
            ("service_account", false, &service_account),
            ("resource_bound_user", true, &UserExecutor),
        ];
        let cases = [
            ("empty", serde_json::json!({"results": []}), "internal"),
            ("missing_results", serde_json::json!({}), "internal"),
            (
                "null_results",
                serde_json::json!({"results": null}),
                "internal",
            ),
            (
                "missing_action",
                serde_json::json!({"results": [{"allowed": true}]}),
                "internal",
            ),
            (
                "missing_allowed",
                serde_json::json!({"results": [{"action": "library:UpdateRepo"}]}),
                "internal",
            ),
            (
                "unrelated_allow",
                serde_json::json!({"results": [{"action": "library:ViewPrivateRepo", "allowed": true}]}),
                "internal",
            ),
            (
                "extra_decision",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:ViewPrivateRepo", "allowed": true}]}),
                "internal",
            ),
            (
                "duplicate_allow",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:UpdateRepo", "allowed": true}]}),
                "internal",
            ),
            (
                "conflicting_duplicate",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:UpdateRepo", "allowed": false}]}),
                "internal",
            ),
            (
                "allow_with_error",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true, "error": "synthetic evaluation failure"}]}),
                "internal",
            ),
            (
                "deny",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": false}]}),
                "forbidden",
            ),
            (
                "deny_with_error",
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": false, "error": "synthetic deny"}]}),
                "forbidden",
            ),
        ];
        for (caller, resource_bound, executor) in callers {
            for (case, response, expected_class) in &cases {
                let error = check_policy_response_as_caller(
                    response.clone(),
                    resource_bound,
                    executor,
                    None,
                )
                .await
                .unwrap_err();
                assert_eq!(
                    policy_response_error_class(&error),
                    *expected_class,
                    "caller={caller}, case={case}"
                );
                assert!(!error.to_string().contains("synthetic"));
            }
            for response in [
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}]}),
                serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true, "error": null}]}),
            ] {
                check_policy_response_as_caller(
                    response,
                    resource_bound,
                    executor,
                    None,
                )
                .await
                .unwrap();
            }
        }
    }

    #[tokio::test]
    async fn batch_policy_decisions_must_cover_exactly_the_requested_actions(
    ) {
        let service_account = auth::Executor::ServiceAccount(Box::new(
            auth::ServiceAccount {
                id: Default::default(),
                tenant_id: TEST_TENANT_ID.parse().unwrap(),
                name: "MCP test key".to_string(),
                created_at: chrono::Utc::now(),
            },
        ));
        let callers: [(&str, bool, &dyn auth::ExecutorAction); 3] = [
            ("user", false, &UserExecutor),
            ("service_account", false, &service_account),
            ("resource_bound_user", true, &UserExecutor),
        ];
        let actions = &["library:UpdateRepo", "library:ViewPrivateRepo"];
        let invalid_responses = [
            serde_json::json!({"results": []}),
            serde_json::json!({}),
            serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}]}),
            serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:UpdateRepo", "allowed": false}]}),
            serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:CreateRepo", "allowed": true}]}),
            serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:ViewPrivateRepo", "allowed": true, "error": "synthetic error"}]}),
            serde_json::json!({"results": [{"action": "library:UpdateRepo", "allowed": true}, {"action": "library:ViewPrivateRepo", "allowed": true}, {"action": "library:CreateRepo", "allowed": true}]}),
        ];
        for (caller, resource_bound, executor) in callers {
            for (case, response) in invalid_responses.iter().enumerate() {
                let error = check_policy_response_as_caller(
                    response.clone(),
                    resource_bound,
                    executor,
                    Some(actions),
                )
                .await
                .unwrap_err();
                assert_eq!(
                    policy_response_error_class(&error),
                    "internal",
                    "caller={caller}, case={case}"
                );
                assert!(!error.to_string().contains("synthetic"));
            }
            // Upstream may return decisions in another order, and a batch
            // carries legitimate Deny outcomes without losing them.
            let outcomes = check_policy_response_as_caller(
                serde_json::json!({"results": [
                    {"action": "library:ViewPrivateRepo", "allowed": false, "error": "synthetic deny"},
                    {"action": "library:UpdateRepo", "allowed": true}
                ]}), resource_bound, executor, Some(actions),
            ).await.unwrap();
            assert_eq!(outcomes.len(), 2);
            assert_eq!(outcomes[0].action, "library:ViewPrivateRepo");
            assert!(!outcomes[0].allowed);
            assert_eq!(
                outcomes[0].error.as_deref(),
                Some("synthetic deny")
            );
            assert!(outcomes[1].allowed);

            // A repeated request remains valid when both decisions exist.
            let repeated = &["library:UpdateRepo", "library:UpdateRepo"];
            let error = check_policy_response_as_caller(
                serde_json::json!({"results": [
                    {"action": "library:UpdateRepo", "allowed": true},
                    {"action": "library:UpdateRepo", "allowed": false}
                ]}),
                resource_bound,
                executor,
                Some(repeated),
            )
            .await
            .unwrap_err();
            assert_eq!(policy_response_error_class(&error), "internal");
            let outcomes = check_policy_response_as_caller(
                serde_json::json!({"results": [
                    {"action": "library:UpdateRepo", "allowed": true},
                    {"action": "library:UpdateRepo", "allowed": true}
                ]}),
                resource_bound,
                executor,
                Some(repeated),
            )
            .await
            .unwrap();
            assert_eq!(outcomes.len(), 2);
            assert!(outcomes.iter().all(|outcome| outcome.allowed));
            let outcomes = check_policy_response_as_caller(
                serde_json::json!({"results": [
                    {"action": "library:UpdateRepo", "allowed": false},
                    {"action": "library:UpdateRepo", "allowed": false}
                ]}),
                resource_bound,
                executor,
                Some(repeated),
            )
            .await
            .unwrap();
            assert_eq!(outcomes.len(), 2);
            assert!(outcomes.iter().all(|outcome| !outcome.allowed));
        }
    }

    #[tokio::test]
    async fn resource_policy_responses_require_an_explicit_boolean_decision(
    ) {
        let service_account = auth::Executor::ServiceAccount(Box::new(
            auth::ServiceAccount {
                id: Default::default(),
                tenant_id: TEST_TENANT_ID.parse().unwrap(),
                name: "MCP test key".to_string(),
                created_at: chrono::Utc::now(),
            },
        ));
        let callers: [(bool, &dyn auth::ExecutorAction); 3] = [
            (false, &UserExecutor),
            (false, &service_account),
            (true, &UserExecutor),
        ];
        let cases = [
            (serde_json::json!({}), Some("internal")),
            (serde_json::json!({"allowed": null}), Some("internal")),
            (serde_json::json!({"allowed": "true"}), Some("internal")),
            (
                serde_json::json!({"results": [{"allowed": true}]}),
                Some("internal"),
            ),
            (serde_json::json!({"allowed": false}), Some("forbidden")),
            (serde_json::json!({"allowed": true}), None),
            (
                serde_json::json!({"allowed": true, "executionMode": "production", "sandboxRestriction": {"configured": "allow", "result": "not_applicable", "reason": null}}),
                None,
            ),
        ];
        for (resource_bound, executor) in callers {
            for (response, expected_error) in &cases {
                let response = response.clone();
                let path = if resource_bound {
                    CHECK_RESOURCE_POLICY_FOR_USER_PATH
                } else {
                    "/v1/auth/policies/check-for-resource"
                };
                let router = axum::Router::new().route(
                    path,
                    axum::routing::post(
                        move |headers: axum::http::HeaderMap,
                              axum::Json(body): axum::Json<
                            serde_json::Value,
                        >| {
                            let response = response.clone();
                            async move {
                                assert_eq!(
                                    headers
                                        [axum::http::header::AUTHORIZATION],
                                    if resource_bound {
                                        "Bearer process-level-token"
                                    } else {
                                        "Bearer caller-jwt"
                                    }
                                );
                                assert_eq!(
                                    body["action"],
                                    "library:ViewRepo"
                                );
                                assert_eq!(
                                    body["resourceTrn"],
                                    "trn:library:repo:rp_test"
                                );
                                if resource_bound {
                                    assert_eq!(
                                        body["userId"],
                                        "us_01testcaller"
                                    );
                                    assert_eq!(
                                        body["tenantId"],
                                        TEST_TENANT_ID
                                    );
                                }
                                axum::Json(response)
                            }
                        },
                    ),
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                    .await
                    .unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    axum::serve(listener, router).await.unwrap();
                });
                let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
                let sdk = SdkAuthApp::new(
                    format!("http://{addr}"),
                    &tenant_id,
                    "process-level-token",
                );
                let multi_tenancy = auth::MultiTenancy::new(
                    Some(tenant_id.clone()),
                    Some(tenant_id),
                );
                let token = if resource_bound {
                    library_resource_token()
                } else {
                    "caller-jwt".to_string()
                };
                let result = caller_token_scope(Some(token), async {
                    AuthApp::check_policy_for_resource(
                        &sdk,
                        &auth::CheckPolicyForResourceInput {
                            executor,
                            multi_tenancy: &multi_tenancy,
                            action: "library:ViewRepo",
                            resource_trn: "trn:library:repo:rp_test",
                        },
                    )
                    .await
                })
                .await;
                server.abort();
                match expected_error {
                    Some(class) => assert_eq!(
                        policy_response_error_class(&result.unwrap_err()),
                        *class
                    ),
                    None => result.unwrap(),
                }
            }
        }
    }

    fn check_update_repo<'a>(
        sdk: &'a SdkAuthApp,
        executor: &'a UserExecutor,
        multi_tenancy: &'a auth::MultiTenancy,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>>
    {
        Box::pin(async move {
            AuthApp::check_policy(
                sdk,
                &auth::CheckPolicyInput {
                    executor,
                    multi_tenancy,
                    action: "library:UpdateRepo",
                },
            )
            .await
            .unwrap();
        })
    }

    #[tokio::test]
    async fn member_checks_keep_the_callers_scope_and_directory_permissions(
    ) {
        use crate::usecase::record_context::RecordAuth;
        use axum::http::{HeaderMap, Uri};
        use serde_json::json;
        use std::sync::atomic::{AtomicBool, Ordering};

        let other = "tn_01j702qf86pc2j35s0kv0gv3gz";
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let captured = requests.clone();
        let allowed = Arc::new(AtomicBool::new(true));
        let policy = allowed.clone();
        let app = axum::Router::new().fallback(axum::routing::any(
            move |uri: Uri, headers: HeaderMap, body: axum::body::Bytes| {
                let captured = captured.clone();
                let allow = policy.load(Ordering::SeqCst);
                async move {
                    let path = uri.path();
                    let payload =
                        serde_json::from_slice::<serde_json::Value>(&body)
                            .unwrap_or_default();
                    captured.lock().unwrap().push((
                        path.to_owned(),
                        headers["authorization"]
                            .to_str()
                            .unwrap()
                            .to_owned(),
                        headers["x-operator-id"]
                            .to_str()
                            .unwrap()
                            .to_owned(),
                        payload,
                    ));
                    let profile = |id: &str, tenant: &str| {
                        json!({
                            "id": id, "tenants": [tenant], "role": "general"
                        })
                    };
                    let member = profile("us_alice", TEST_TENANT_ID);
                    axum::Json(match path {
                        CHECK_POLICIES_FOR_USER_PATH => json!({
                            "results": [{
                                "action": "auth:FindAllUsers",
                                "allowed": allow,
                            }],
                        }),
                        "/v1/auth/users" => json!({"users":[member]}),
                        "/v1/auth/users/us_alice"
                        | "/v1/auth/users/us_mismatch" => member,
                        "/v1/auth/users/us_outside" => {
                            profile("us_outside", other)
                        }
                        _ => panic!("unexpected member request: {path}"),
                    })
                }
            },
        ));
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let tenant: TenantId = TEST_TENANT_ID.parse().unwrap();
        let platform: TenantId = other.parse().unwrap();
        let scope = auth::MultiTenancy::new(
            Some(platform.clone()),
            Some(tenant.clone()),
        );
        let input = auth::FindUsersByTenantInput {
            executor: &UserExecutor,
            multi_tenancy: &scope,
            tenant_id: &tenant,
        };
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &platform,
            "process-level-token",
        );
        let alice: UserId = "us_alice".parse().unwrap();
        let outside: UserId = "us_outside".parse().unwrap();
        let mismatch: UserId = "us_mismatch".parse().unwrap();
        let targets = std::collections::BTreeSet::from([&alice]);
        let take = || std::mem::take(&mut *requests.lock().unwrap());

        caller_token_scope(Some(library_resource_token()), async {
            assert!(sdk.contains_members(&input, &targets).await.unwrap());
            let calls = take();
            assert_eq!(calls.len(), 2);
            assert_eq!(calls[0].0, CHECK_POLICIES_FOR_USER_PATH);
            assert_eq!(
                calls[0].3,
                json!({
                    "tenantId": TEST_TENANT_ID,
                    "userId": "us_01testcaller",
                    "actions": ["auth:FindAllUsers"]
                })
            );
            assert_eq!(calls[1].0, "/v1/auth/users/us_alice");
            for (_, token, operator, _) in calls {
                assert_eq!(token, "Bearer process-level-token");
                assert_eq!(operator, other);
            }
            let mixed = [&alice, &outside].into();
            assert!(!sdk.contains_members(&input, &mixed).await.unwrap());
            let wrong_id = [&mismatch].into();
            assert!(sdk.contains_members(&input, &wrong_id).await.is_err());
            let _ = take();

            allowed.store(false, Ordering::SeqCst);
            assert!(sdk.contains_members(&input, &targets).await.is_err());
            let calls = take();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].0, CHECK_POLICIES_FOR_USER_PATH);
            let wrong_scope = auth::FindUsersByTenantInput {
                tenant_id: &platform,
                ..input.clone()
            };
            assert!(sdk
                .contains_members(&wrong_scope, &targets)
                .await
                .is_err());
            assert!(take().is_empty());
        })
        .await;

        caller_token_scope(Some("caller-jwt".to_owned()), async {
            assert!(sdk.contains_members(&input, &targets).await.unwrap());
            let calls = take();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].0, "/v1/auth/users");
            assert_eq!(calls[0].1, "Bearer caller-jwt");
            assert_eq!(calls[0].2, TEST_TENANT_ID);
        })
        .await;
    }

    #[tokio::test]
    async fn a_resource_bound_caller_is_checked_with_the_service_credential(
    ) {
        let seen = policy_requests_as_user(
            library_resource_token(),
            check_update_repo,
        )
        .await;
        assert_eq!(seen.len(), 1);
        let (path, auth, body) = &seen[0];
        assert_eq!(path, CHECK_POLICIES_FOR_USER_PATH);
        assert_eq!(auth.as_deref(), Some("Bearer process-level-token"));
        assert_eq!(body["userId"], "us_01testcaller");
        assert_eq!(
            body["actions"],
            serde_json::json!(["library:UpdateRepo"])
        );
        assert_eq!(body["tenantId"], TEST_TENANT_ID);
    }

    #[tokio::test]
    async fn a_client_token_caller_is_still_checked_as_themselves() {
        let seen =
            policy_requests_as_user("caller-jwt".into(), check_update_repo)
                .await;
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].0, "/v1/auth/policies/check");
        assert_eq!(seen[0].1.as_deref(), Some("Bearer caller-jwt"));
    }

    #[tokio::test]
    async fn a_resource_bound_caller_is_checked_per_resource_as_the_service(
    ) {
        let seen = policy_requests_as_user(
            library_resource_token(),
            |sdk, executor, mt| {
                Box::pin(async move {
                    AuthApp::check_policy_for_resource(
                        sdk,
                        &auth::CheckPolicyForResourceInput {
                            executor,
                            multi_tenancy: mt,
                            action: "library:ViewRepo",
                            resource_trn: "trn:library:repo:rp_1",
                        },
                    )
                    .await
                    .unwrap();
                })
            },
        )
        .await;
        let (path, auth, body) = &seen[0];
        assert_eq!(path, CHECK_RESOURCE_POLICY_FOR_USER_PATH);
        assert_eq!(auth.as_deref(), Some("Bearer process-level-token"));
        assert_eq!(body["userId"], "us_01testcaller");
        assert_eq!(body["resourceTrn"], "trn:library:repo:rp_1");
        assert_eq!(body["tenantId"], TEST_TENANT_ID);
    }

    #[tokio::test]
    async fn other_caller_calls_never_carry_a_resource_bound_token() {
        // Not a policy check: there is no delegated form, so the call
        // goes out unauthenticated and fails, instead of forwarding the
        // token or borrowing Library's credential.
        let seen = policy_requests_as_user(
            library_resource_token(),
            |sdk, _executor, _mt| {
                Box::pin(async move {
                    let tenant_id: TenantId =
                        TEST_TENANT_ID.parse().unwrap();
                    let _ = sdk
                        .get_operator_by_alias(&tenant_id, "some-org")
                        .await;
                })
            },
        )
        .await;
        assert!(!seen.is_empty());
        for (_, auth, _) in seen {
            assert_eq!(auth, None);
        }
    }

    /// Serves a tachyon whose `/v1/me` is down, so `verify_token` has to
    /// fall back to legacy verify. `verify_tenants` is what that
    /// fallback reports, and `user_tenants` is what a follow-up user
    /// lookup would report.
    async fn verify_token_falling_back(
        verify_tenants: Option<&[&str]>,
        user_tenants: &[&str],
    ) -> User {
        let verify_body = match verify_tenants {
            Some(tenants) => serde_json::json!({
                "user": {
                    "id": "us_01testcaller",
                    "role": "general",
                    "tenants": tenants,
                }
            }),
            None => serde_json::json!({
                "user": { "id": "us_01testcaller", "role": "general" }
            }),
        };
        let user_body = serde_json::json!({
            "id": "us_01testcaller",
            "role": "general",
            "tenants": user_tenants,
        });

        let app = axum::Router::new()
            .route(
                "/v1/me",
                axum::routing::get(|| async {
                    axum::http::StatusCode::SERVICE_UNAVAILABLE
                }),
            )
            .route(
                "/auth/v1beta/verify",
                axum::routing::post(move || {
                    let body = verify_body.clone();
                    async move { axum::Json(body) }
                }),
            )
            .route(
                "/v1/auth/users/:id",
                axum::routing::get(move || {
                    let body = user_body.clone();
                    async move { axum::Json(body) }
                }),
            );

        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tenant_id: TenantId = TEST_TENANT_ID.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{addr}"),
            &tenant_id,
            "process-level-token",
        );

        sdk.verify_token("caller-jwt").await.unwrap()
    }

    /// The executor built from this user answers `has_tenant_id` from
    /// its tenant list, so dropping the list during a `/v1/me` outage
    /// would read as "member of nothing" and hide everything the caller
    /// can see.
    #[tokio::test]
    async fn the_legacy_fallback_resolves_the_missing_memberships() {
        let user =
            verify_token_falling_back(None, &["tn_01memberofthis"]).await;

        assert_eq!(
            user.tenants
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>(),
            vec!["tn_01memberofthis".to_string()],
        );
    }

    /// When legacy verify does report memberships, they are the answer:
    /// no second lookup gets to overwrite them.
    #[tokio::test]
    async fn the_legacy_fallback_keeps_the_memberships_it_is_given() {
        let user = verify_token_falling_back(
            Some(&["tn_01reportedbyverify"]),
            &["tn_01fetchedseparately"],
        )
        .await;

        assert_eq!(
            user.tenants
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>(),
            vec!["tn_01reportedbyverify".to_string()],
        );
    }
}
