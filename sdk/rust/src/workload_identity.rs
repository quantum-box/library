//! Tachyon Workload Identity Federation. Only the OIDC issuer sees its
//! request credential, and only Tachyon receives the OIDC subject token.
//! The application receives a short-lived bearer token held in memory.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use url::Url;

pub const DEFAULT_API_URL: &str = "https://api.n1.tachy.one";
pub const DEFAULT_AUDIENCE: &str = "tachyon-api/workload-identity";
const EXCHANGE_PATH: &str = "/v1/auth/workload-identities/token/exchange";
const TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(test)]
mod tests;

/// An untrusted routing hint only. In particular, never build an executor,
/// select a tenant or grant an action from the JWT payload.
pub fn looks_like_workload_token(token: &str) -> bool {
    let mut parts = token.split('.');
    let (Some(_), Some(payload), Some(_), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('='))
    else {
        return false;
    };
    #[derive(Deserialize)]
    struct Hint {
        token_use: String,
    }
    serde_json::from_slice::<Hint>(&bytes)
        .is_ok_and(|hint| hint.token_use == "workload_identity")
}

/// [`Error::Unavailable`] value for a Tachyon whose database cannot serve
/// queries, so a host can tell its user why sign-in failed.
pub const DATABASE_UNAVAILABLE: &str = "Tachyon database unavailable";

/// No response bodies, URLs with query strings, headers or token values
/// should appear in errors, even when an issuer echoes a request.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Invalid workload identity configuration: {0}")]
    Config(&'static str),
    #[error("Workload identity: {0}")]
    Unavailable(&'static str),
    #[error("Workload identity: {0} returned HTTP {1}")]
    Status(&'static str, u16),
}

/// An additional OIDC issuer supplied by the host (e.g. AWS STS).
#[async_trait::async_trait]
pub trait SubjectTokenProvider: Send + Sync {
    async fn subject_token(&self, audience: &str) -> Result<String, Error>;

    /// Opt in only if this issuer can mint a fresh assertion on demand.
    /// One retry on a 502 or 504 is allowed after this delay.
    fn exchange_retry_delay(&self) -> Option<Duration> {
        None
    }
}

enum Source {
    File(PathBuf),
    Environment(String),
    GitHub { url: Url, request_token: String },
    Runtime(Arc<dyn SubjectTokenProvider>),
}

impl Source {
    fn github(
        get: impl Fn(&str) -> Option<String>,
        audience: &str,
    ) -> Result<Self, Error> {
        let request_url =
            get("ACTIONS_ID_TOKEN_REQUEST_URL").ok_or(Error::Config(
                "provide an OIDC source or GitHub Actions id-token: write",
            ))?;
        let mut url = checked_url(&request_url)?;
        url.query_pairs_mut().append_pair("audience", audience);
        let request_token = get("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
            .filter(|v| !v.trim().is_empty())
            .ok_or(Error::Config(
                "ACTIONS_ID_TOKEN_REQUEST_TOKEN is required",
            ))?;
        Ok(Self::GitHub { url, request_token })
    }
}

pub struct WorkloadIdentityConfig {
    exchange_url: String,
    app_id: String,
    operator_id: String,
    environment: String,
    audience: String,
    action: Option<String>,
    ttl_seconds: Option<u64>,
    source: Source,
}

/// Credentials must travel over HTTPS, except on a loopback test server.
fn checked_url(value: &str) -> Result<Url, Error> {
    let error =
        Error::Config("expected an HTTPS URL without embedded credentials");
    let url =
        Url::parse(value).map_err(|_| Error::Config("malformed URL"))?;
    let loopback = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain("localhost")) => true,
        _ => false,
    };
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(error);
    }
    Ok(url)
}

pub fn validate_api_url(value: &str) -> Result<(), Error> {
    if checked_url(value)?.query().is_some() {
        return Err(Error::Config("API URL must not contain a query"));
    }
    Ok(())
}

// Match the binding registration rules before consuming an OIDC token.
fn valid_name(value: &str, limit: usize) -> bool {
    (1..=limit).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

impl WorkloadIdentityConfig {
    /// Follows the Tachyon CLI environment contract. No ambient OIDC
    /// credential is read unless a workload has been configured.
    pub fn from_env(
        api_url: &str,
        operator_id: &str,
        runtime: Option<Arc<dyn SubjectTokenProvider>>,
    ) -> Result<Option<Self>, Error> {
        Self::from_settings(api_url, operator_id, runtime, |key| {
            std::env::var(key).ok()
        })
    }

    fn from_settings(
        api_url: &str,
        operator_id: &str,
        runtime: Option<Arc<dyn SubjectTokenProvider>>,
        get: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, Error> {
        let setting = |suffix: &str| {
            get(&format!("TACHYON_WORKLOAD_IDENTITY_{suffix}"))
        };
        let Some(app_id) = setting("APP_ID") else {
            if [
                "ENVIRONMENT",
                "SUBJECT_TOKEN_FILE",
                "SUBJECT_TOKEN_ENV",
                "AUDIENCE",
                "ACTION",
                "TTL",
            ]
            .iter()
            .any(|suffix| setting(suffix).is_some())
            {
                return Err(Error::Config(
                    "TACHYON_WORKLOAD_IDENTITY_APP_ID is required",
                ));
            }
            return Ok(None);
        };
        if !valid_name(&app_id, 128) {
            return Err(Error::Config(
                "invalid TACHYON_WORKLOAD_IDENTITY_APP_ID",
            ));
        }
        let environment = setting("ENVIRONMENT")
            .filter(|v| valid_name(v, 64))
            .ok_or(Error::Config(
                "missing or invalid TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT",
            ))?;
        if !operator_id.strip_prefix("tn_").is_some_and(|s| {
            !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric())
        }) {
            return Err(Error::Config("a tenant ID (tn_...) is required"));
        }
        validate_api_url(api_url)?;
        let audience =
            setting("AUDIENCE").unwrap_or_else(|| DEFAULT_AUDIENCE.into());
        if audience.trim().is_empty() {
            return Err(Error::Config(
                "TACHYON_WORKLOAD_IDENTITY_AUDIENCE is empty",
            ));
        }
        let ttl_seconds = match setting("TTL") {
            Some(value) => Some(
                value
                    .parse::<u64>()
                    .ok()
                    .filter(|s| (60..=900).contains(s))
                    .ok_or(Error::Config(
                        "TACHYON_WORKLOAD_IDENTITY_TTL must be 60-900s",
                    ))?,
            ),
            None => None,
        };
        let file = setting("SUBJECT_TOKEN_FILE");
        let variable = setting("SUBJECT_TOKEN_ENV");
        let source =
            match (file, variable) {
                (Some(path), None) if !path.trim().is_empty() => {
                    Source::File(path.into())
                }
                (None, Some(key))
                    if !key.trim().is_empty() && !key.contains('=') =>
                {
                    Source::Environment(key)
                }
                (None, None) => match runtime {
                    Some(provider) => Source::Runtime(provider),
                    None => Source::github(&get, &audience)?,
                },
                _ => return Err(Error::Config(
                    "select one nonempty subject token file or variable",
                )),
            };
        Ok(Some(Self {
            exchange_url: format!(
                "{}{EXCHANGE_PATH}",
                api_url.trim_end_matches('/')
            ),
            app_id,
            operator_id: operator_id.to_owned(),
            environment,
            audience,
            action: setting("ACTION").filter(|a| !a.is_empty()),
            ttl_seconds,
            source,
        }))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Exchange<'a> {
    app_id: &'a str,
    operator_id: &'a str,
    environment: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ttl_seconds: Option<u64>,
    subject_token: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccessToken {
    token_type: String,
    access_token: String,
    expires_in: u64,
}

struct CachedToken {
    token: String,
    // A Lambda can be frozen between requests. Check wall time as well.
    issued: Instant,
    issued_at: SystemTime,
    lifetime: Duration,
}

impl CachedToken {
    fn fresh(&self) -> bool {
        self.issued.elapsed() < self.lifetime
            && self
                .issued_at
                .elapsed()
                .is_ok_and(|age| age < self.lifetime)
    }
}

pub struct WorkloadIdentityCredentials {
    client: reqwest::Client,
    config: WorkloadIdentityConfig,
    cached: Mutex<Option<CachedToken>>,
}

impl std::fmt::Debug for WorkloadIdentityCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WorkloadIdentityCredentials")
            .finish_non_exhaustive()
    }
}

impl WorkloadIdentityCredentials {
    pub fn new(config: WorkloadIdentityConfig) -> Result<Self, Error> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(TIMEOUT)
            .build()
            .map_err(|_| {
                Error::Unavailable("cannot configure HTTP client")
            })?;
        Ok(Self {
            client,
            config,
            cached: Mutex::new(None),
        })
    }

    /// A fresh OIDC token of this workload. Tachyon accepts each one once,
    /// here as the subject of [`Self::access_token`] and elsewhere as the
    /// `actor_token` of a token exchange; never cache or resend it.
    pub async fn subject_token(&self) -> Result<String, Error> {
        #[derive(Deserialize)]
        struct GithubToken {
            value: String,
        }
        let token = match &self.config.source {
            Source::File(path) => {
                tokio::fs::read_to_string(path).await.map_err(|_| {
                    Error::Unavailable("cannot read OIDC token file")
                })?
            }
            Source::Environment(name) => {
                std::env::var(name).map_err(|_| {
                    Error::Unavailable("cannot read OIDC token variable")
                })?
            }
            Source::GitHub { url, request_token } => {
                let request = self
                    .client
                    .get(url.clone())
                    .bearer_auth(request_token)
                    .header("accept", "application/json");
                send::<GithubToken>(request, "GitHub Actions OIDC")
                    .await?
                    .value
            }
            Source::Runtime(provider) => {
                provider.subject_token(&self.config.audience).await?
            }
        };
        if token.trim().is_empty() {
            return Err(Error::Unavailable("empty OIDC subject token"));
        }
        Ok(token)
    }

    /// Serialize renewal so a one-time subject token is never exchanged
    /// concurrently. A failed exchange grants nothing and is never cached.
    pub async fn access_token(&self) -> Result<String, Error> {
        let mut cached = self.cached.lock().await;
        if let Some(entry) = cached.as_ref().filter(|entry| entry.fresh()) {
            return Ok(entry.token.clone());
        }
        let entry = self.renew().await?;
        let token = entry.token.clone();
        *cached = Some(entry);
        Ok(token)
    }

    async fn renew(&self) -> Result<CachedToken, Error> {
        let subject = self.subject_token().await?;
        let gateway_error = match self.exchange(&subject).await {
            Err(error @ Error::Status(_, 502 | 504)) => error,
            result => return result,
        };
        let Source::Runtime(provider) = &self.config.source else {
            return Err(gateway_error);
        };
        let Some(delay) = provider.exchange_retry_delay() else {
            return Err(gateway_error);
        };

        // The gateway may have lost a successful response. Never replay
        // its subject, and bound the entire second attempt, including STS.
        tokio::time::timeout(Duration::from_secs(3), async {
            tokio::time::sleep(delay).await;
            let fresh = self.subject_token().await?;
            if fresh.trim() == subject.trim() {
                return Err(gateway_error);
            }
            self.exchange(&fresh).await
        })
        .await
        .map_err(|_| {
            Error::Unavailable("Tachyon exchange retry timed out")
        })?
    }

    async fn exchange(&self, subject: &str) -> Result<CachedToken, Error> {
        let config = &self.config;
        let request =
            self.client.post(&config.exchange_url).json(&Exchange {
                app_id: &config.app_id,
                operator_id: &config.operator_id,
                environment: &config.environment,
                action: config.action.as_deref(),
                ttl_seconds: config.ttl_seconds,
                subject_token: subject.trim(),
            });
        let issued = Instant::now();
        let issued_at = SystemTime::now();
        let result: AccessToken =
            send(request, "Tachyon token exchange").await?;
        if !result.token_type.eq_ignore_ascii_case("Bearer")
            || result.access_token.is_empty()
            || !result.access_token.bytes().all(|b| b.is_ascii_graphic())
            || !(60..=900).contains(&result.expires_in)
        {
            return Err(Error::Unavailable(
                "invalid Tachyon access token response",
            ));
        }
        let margin = (result.expires_in / 5).min(60);
        let entry = CachedToken {
            token: result.access_token,
            issued,
            issued_at,
            lifetime: Duration::from_secs(result.expires_in - margin),
        };
        if !entry.fresh() {
            return Err(Error::Unavailable(
                "Tachyon access token already expired",
            ));
        }
        Ok(entry)
    }

    /// Do not discard another request's newer credential on a late 401.
    pub async fn invalidate(&self, rejected: &str) {
        let mut cached = self.cached.lock().await;
        if cached.as_ref().is_some_and(|entry| entry.token == rejected) {
            *cached = None;
        }
    }
}

async fn send<T: serde::de::DeserializeOwned>(
    request: reqwest::RequestBuilder,
    call: &'static str,
) -> Result<T, Error> {
    let response =
        request.send().await.map_err(|_| Error::Unavailable(call))?;
    let status = response.status().as_u16();
    if status == 503 {
        // Only the error code is read; the body never reaches the error.
        let body = response.text().await.unwrap_or_default();
        return Err(
            if serde_json::from_str::<serde_json::Value>(&body)
                .is_ok_and(|body| body["code"] == "DATABASE_UNAVAILABLE")
            {
                Error::Unavailable(DATABASE_UNAVAILABLE)
            } else {
                Error::Status(call, status)
            },
        );
    }
    if !response.status().is_success() {
        return Err(Error::Status(call, status));
    }
    response
        .json()
        .await
        .map_err(|_| Error::Unavailable("invalid token response"))
}
