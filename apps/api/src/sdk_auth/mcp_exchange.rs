//! Acting for an external client's user in the companies they chose.
//!
//! A token an MCP client or the CLI holds is addressed to Library. It is
//! never sent to tachyon's APIs. Tachyon trades it, together with proof of
//! this workload, for a per-call token of one company the user chose on the
//! consent screen (tachyon ADR-0166), and answers what the user may do there
//! from their own membership and policies. Where the company sits in the
//! tenant hierarchy and what it has consented to do not enter into it.
//!
//! Which credential asks is decided by [`caller_route`], which is verified.

use std::time::Duration;

use once_cell::sync::Lazy;
use reqwest::header::HeaderMap;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tachyon_sdk::apis::configuration::Configuration;
use tachyon_sdk::auth::{ExecutorAction, MultiTenancyAction, User};
use verified_org_scope::{caller_route, exchange_reusable, CallerRoute};

use super::{
    is_resource_bound_token, unverified_claims, SdkAuthApp, TenantId,
};
use crate::ttl_cache::TtlCache;

const TOKEN_EXCHANGE_GRANT: &str =
    "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE: &str =
    "urn:ietf:params:oauth:token-type:access_token";
const JWT_TOKEN_TYPE: &str = "urn:ietf:params:oauth:token-type:jwt";
const RESOURCE_HEADER: &str = "x-tachyon-resource";
/// The resource external clients sign in to is this path of Library's own
/// resource, the one per-call tokens are addressed to.
const MCP_PATH: &str = "/mcp";
/// Tachyon issues per-call tokens for at most this long.
const MAX_LIFETIME: Duration = Duration::from_secs(300);
/// A per-call token is reused until this long before it expires.
const REUSE_MARGIN_SECS: u32 = 30;
const TIMEOUT: Duration = Duration::from_secs(20);

/// Per-call tokens with their expiry, by external token and company.
static EXCHANGED: Lazy<TtlCache<[u8; 32], (String, i64)>> =
    Lazy::new(|| TtlCache::new(MAX_LIFETIME, 1_024));

/// Who asks tachyon-api what the caller may do.
pub(super) enum PolicyAsker {
    /// The caller, with their own credential.
    Caller(Configuration),
    /// The caller, with a per-call token of the company being acted in.
    Exchanged(Configuration),
    /// Library, about its verified user.
    Service {
        config: Configuration,
        user_id: String,
    },
}

/// The companies `token` was granted at consent, as written in it. A claim
/// that cannot be read still counts as one, naming no company, so that such
/// a token is refused rather than treated as granted nothing.
fn granted(token: &str) -> Vec<Vec<u8>> {
    use serde_json::Value;
    #[derive(Deserialize)]
    struct Claims {
        #[serde(default)]
        operator_id: Value,
        #[serde(default)]
        operator_ids: Value,
    }
    let Some(claims) = unverified_claims::<Claims>(token) else {
        return Vec::new();
    };
    let name = |value: &Value| {
        value.as_str().unwrap_or_default().as_bytes().to_vec()
    };
    let mut granted = match &claims.operator_id {
        Value::Null => Vec::new(),
        one => vec![name(one)],
    };
    match &claims.operator_ids {
        Value::Null => {}
        Value::Array(many) => granted.extend(many.iter().map(name)),
        _ => granted.push(Vec::new()),
    }
    granted
}

/// The companies the holder of `token` chose for this client, or `None` for
/// a credential that was not limited to chosen companies.
pub(crate) fn chosen_companies(token: &str) -> Option<Vec<TenantId>> {
    if !is_resource_bound_token(token) {
        return None;
    }
    let granted = granted(token);
    if granted.is_empty() {
        return None;
    }
    let mut chosen: Vec<TenantId> = Vec::new();
    for id in granted {
        let id =
            std::str::from_utf8(&id).ok().and_then(|id| id.parse().ok());
        if let Some(id) = id.filter(|id| !chosen.contains(id)) {
            chosen.push(id);
        }
    }
    Some(chosen)
}

/// `user` as a member of the companies chosen for this client only. Nothing
/// may be read by membership in one that was not.
pub(super) fn within_grant(mut user: User, token: &str) -> User {
    if let Some(chosen) = chosen_companies(token) {
        user.tenants.retain(|tenant| chosen.contains(tenant));
    }
    user
}

/// Library's own resource, which `token` can be exchanged for.
fn exchange_target(token: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Claims {
        aud: String,
    }
    let aud = unverified_claims::<Claims>(token)?.aud;
    // Both MCP registrations exchange for the same internal API audience.
    let alias = crate::handler::mcp::mcp_resource_alias();
    let primary = crate::handler::mcp::mcp_resource_url();
    target_for_audience(
        &aud,
        &primary,
        alias.as_ref().map(url::Url::as_str),
    )
    .map(str::to_string)
}

fn target_for_audience<'a>(
    aud: &'a str,
    primary: &'a str,
    alias: Option<&str>,
) -> Option<&'a str> {
    let resource = if Some(aud) == alias { primary } else { aud };
    resource.strip_suffix(MCP_PATH)
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

impl SdkAuthApp {
    /// Whose credential a policy question in `scope` is asked with.
    pub(super) async fn policy_asker(
        &self,
        executor: &dyn ExecutorAction,
        scope: &dyn MultiTenancyAction,
    ) -> errors::Result<PolicyAsker> {
        let bearer = self.caller_bearer().unwrap_or_default();
        let user_id = executor
            .is_user()
            .then(|| executor.get_user_id().ok())
            .flatten()
            .map(|id| id.to_string());
        let company = scope.get_operator_id().ok();
        let route = caller_route(
            user_id.is_some(),
            is_resource_bound_token(&bearer),
            &granted(&bearer),
            &company.as_ref().map(|id| id.as_str().as_bytes().to_vec()),
        );
        match (route, user_id, company) {
            (CallerRoute::Caller, ..) => Ok(PolicyAsker::Caller(
                self.sdk_config_with_context(executor, scope).await?,
            )),
            (CallerRoute::Service, Some(user_id), _) => {
                Ok(PolicyAsker::Service {
                    config: self.sdk_config_as_service().await?,
                    user_id,
                })
            }
            (CallerRoute::Exchange, _, Some(company)) => {
                Ok(PolicyAsker::Exchanged(
                    self.exchanged_config(&bearer, &company).await?,
                ))
            }
            _ => Err(errors::Error::forbidden(
                "This connection was not granted access to that \
                 organization. Reconnect Library and choose it.",
            )),
        }
    }

    async fn exchanged_config(
        &self,
        external: &str,
        company: &TenantId,
    ) -> errors::Result<Configuration> {
        let target = exchange_target(external).ok_or_else(|| {
            errors::Error::unauthenticated(
                "The token is not addressed to Library's MCP resource",
            )
        })?;
        let token =
            self.exchanged_token(external, &target, company).await?;
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("Authorization", format!("Bearer {token}")),
            ("x-operator-id", company.to_string()),
            (RESOURCE_HEADER, target),
        ] {
            headers.insert(
                name,
                value.parse().map_err(super::sdk_internal_err)?,
            );
        }
        Ok(self.configuration(headers))
    }

    async fn exchanged_token(
        &self,
        external: &str,
        target: &str,
        company: &TenantId,
    ) -> errors::Result<String> {
        let mut hasher = Sha256::new();
        for part in [self.base_url(), external, company.as_str()] {
            hasher.update(part.as_bytes());
            hasher.update([0]);
        }
        let key: [u8; 32] = hasher.finalize().into();
        if let Some((token, expires_at)) = EXCHANGED.get(&key) {
            if exchange_reusable(now(), expires_at, REUSE_MARGIN_SECS) {
                return Ok(token);
            }
        }
        let started = now();
        let (token, lifetime) =
            self.exchange(external, target, company).await?;
        EXCHANGED
            .insert(key, (token.clone(), started.saturating_add(lifetime)));
        Ok(token)
    }

    async fn exchange(
        &self,
        external: &str,
        target: &str,
        company: &TenantId,
    ) -> errors::Result<(String, i64)> {
        #[derive(Deserialize)]
        struct Issued {
            access_token: String,
            expires_in: i64,
        }
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Refused {
            error: String,
            error_description: String,
        }
        let unavailable = || {
            errors::Error::service_unavailable(
                "Tachyon token exchange is unavailable",
            )
        };
        // Tachyon accepts each proof once, so it is never cached.
        let proof = self.service.workload_proof().await?;
        let response = super::TACHYON_CLIENT
            .post(format!("{}/oauth2/token", self.base_url()))
            .timeout(TIMEOUT)
            .form(&[
                ("grant_type", TOKEN_EXCHANGE_GRANT),
                ("subject_token", external),
                ("subject_token_type", ACCESS_TOKEN_TYPE),
                ("actor_token", &proof),
                ("actor_token_type", JWT_TOKEN_TYPE),
                ("resource", target),
                ("tenant_id", company.as_str()),
            ])
            .send()
            .await
            .map_err(|error| {
                tracing::warn!(
                    timeout = error.is_timeout(),
                    "Tachyon token exchange failed"
                );
                unavailable()
            })?;
        let status = response.status();
        if !status.is_success() {
            let refused: Refused =
                response.json().await.unwrap_or_default();
            tracing::warn!(
                status = status.as_u16(),
                error = refused.error,
                detail = refused.error_description,
                company = %company,
                "Tachyon refused the token exchange"
            );
            // Consent withdrawn, membership lost or a company outside the
            // resource's platform. Never answered with another credential.
            return Err(match status {
                reqwest::StatusCode::BAD_REQUEST
                | reqwest::StatusCode::FORBIDDEN => {
                    errors::Error::forbidden(
                        "Tachyon refused this connection for that \
                         organization. If you still belong to it, \
                         reconnect Library and choose it.",
                    )
                }
                _ => unavailable(),
            });
        }
        let issued: Issued =
            response.json().await.map_err(|_| unavailable())?;
        if issued.access_token.is_empty()
            || !issued.access_token.bytes().all(|b| b.is_ascii_graphic())
            || issued.expires_in <= 0
        {
            return Err(unavailable());
        }
        Ok((issued.access_token, issued.expires_in))
    }
}

#[cfg(test)]
pub(crate) mod tests;
