//! Authenticated broker calls. GitHub App/refresh secrets stay in Tachyon.
use super::*;

pub(super) const TOKEN_PATH: &str = "/v1/integrations/github/oauth/token";

pub fn github_oauth_broker_enabled() -> bool {
    std::env::var("LIBRARY_GITHUB_OAUTH_BROKER_ENABLED")
        .is_ok_and(|v| v == "true")
}

#[derive(Deserialize)]
pub struct BrokerAuthorization {
    pub authorization_url: String,
    pub state: String,
}

#[derive(Deserialize)]
pub struct BrokerConnection {
    pub connected: bool,
    pub username: String,
    pub expires_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Deserialize)]
struct BrokerToken {
    provider_user_id: String,
    access_token: String,
    expires_at: chrono::DateTime<chrono::Utc>,
}

impl SdkAuthApp {
    pub(super) fn github_broker_tenant(
        &self,
        tenant: &TenantId,
        bearer: &str,
    ) -> errors::Result<Configuration> {
        let mut headers = reqwest::header::HeaderMap::new();
        for (key, value) in [
            ("authorization", format!("Bearer {bearer}")),
            ("x-operator-id", tenant.to_string()),
            ("x-platform-id", crate::domain::LIBRARY_TENANT.to_string()),
        ] {
            headers.insert(
                key,
                value.parse().map_err(|_| {
                    errors::Error::invalid("Invalid broker request context")
                })?,
            );
        }
        Ok(self.configuration(headers))
    }

    pub(super) async fn github_broker_context(
        &self,
        executor: &dyn auth::ExecutorAction,
        tenancy: &dyn auth::MultiTenancyAction,
    ) -> errors::Result<Configuration> {
        // Preserve the caller; never use SystemUser to bypass consumer
        // policies. An anonymous caller has no credential to send, and
        // the broker's GitHub connection belongs to a signed-in caller.
        let tenant = github_token_tenant(executor, tenancy)?;
        let bearer =
            self.context_bearer(executor).await?.ok_or_else(|| {
                errors::Error::unauthorized(
                    "An authenticated caller is required",
                )
            })?;
        self.github_broker_tenant(&tenant, &bearer)
    }

    pub async fn start_github_oauth(
        &self,
        executor: &dyn auth::ExecutorAction,
        tenancy: &dyn auth::MultiTenancyAction,
        return_url: &str,
        code_challenge: &str,
    ) -> errors::Result<BrokerAuthorization> {
        require_enabled()?;
        let config = self.github_broker_context(executor, tenancy).await?;
        Self::rest_post(
            &config,
            "/v1/integrations/github/oauth/start",
            &serde_json::json!({
                "return_url": return_url, "code_challenge": code_challenge,
            }),
        )
        .await
    }

    pub async fn complete_github_oauth(
        &self,
        executor: &dyn auth::ExecutorAction,
        tenancy: &dyn auth::MultiTenancyAction,
        session: &str,
        code_verifier: &str,
    ) -> errors::Result<BrokerConnection> {
        require_enabled()?;
        let config = self.github_broker_context(executor, tenancy).await?;
        Self::rest_post(
            &config,
            "/v1/integrations/github/oauth/complete",
            &serde_json::json!({
                "session": session, "code_verifier": code_verifier,
            }),
        )
        .await
    }

    pub(super) async fn authorized_github_broker_token(
        &self,
        executor: &dyn auth::ExecutorAction,
        tenancy: &dyn auth::MultiTenancyAction,
    ) -> errors::Result<Option<auth::OAuthTokenDetail>> {
        if !executor.is_user() && !executor.is_service_account() {
            return Err(errors::Error::forbidden(
                "An authenticated caller is required",
            ));
        }
        // First authorize the original caller, failing closed on missing results.
        // The subsequent token read is server work with a separately registered
        // process identity; never replace the caller in policy evaluation.
        let results = self
            .evaluate_policies_batch(&auth::EvaluatePoliciesBatchInput {
                executor,
                multi_tenancy: tenancy,
                actions: &["auth:GetOAuthToken"],
            })
            .await?;
        if !results.iter().any(|result| {
            result.action == "auth:GetOAuthToken" && result.allowed
        }) {
            return Err(errors::Error::forbidden(
                "GitHub token access denied",
            ));
        }
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        Self::github_broker_token(&config, &tenancy.get_operator_id()?)
            .await
    }

    pub(super) async fn github_broker_token(
        config: &Configuration,
        tenant: &TenantId,
    ) -> errors::Result<Option<auth::OAuthTokenDetail>> {
        // The broker may rotate a near-expiry token. Allow its bounded provider
        // request to finish and do not retry an uncertain rotation from here.
        let response = config
            .client
            .get(format!("{}{}", config.base_path, TOKEN_PATH))
            .query(&[("tenant_id", tenant.as_str())])
            .timeout(Duration::from_secs(25))
            .send_with(config)
            .await
            .map_err(|_| {
                errors::Error::service_unavailable(
                    "GitHub OAuth broker is unavailable",
                )
            })?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let token: BrokerToken = handle_rest_response(response)
            .await
            .map_err(errors::Error::from)?;
        Ok(Some(auth::OAuthTokenDetail {
            provider: "github".into(),
            provider_user_id: token.provider_user_id,
            access_token: token.access_token,
            refresh_token: None,
            expires_at: token.expires_at,
        }))
    }
}

/// The tenant whose GitHub connection a call for `executor` reads or
/// writes.
///
/// GitHub tokens are stored per tenant, not per user. Library's platform
/// tenant is the tenant every signed-in user can act in, so a token kept
/// there was one connection shared by all of them: any user could read,
/// replace or delete whoever connected last. A connection therefore
/// belongs to an organization (a personal space is one too) that the
/// caller is a member of, named by `x-operator-id`, and an anonymous
/// caller has none.
pub(crate) fn github_token_tenant(
    executor: &dyn auth::ExecutorAction,
    tenancy: &dyn auth::MultiTenancyAction,
) -> errors::Result<TenantId> {
    if executor.is_none() {
        return Err(errors::Error::unauthorized(
            "Sign in to use a GitHub connection",
        ));
    }
    let tenant = tenancy.get_operator_id().map_err(|_| {
        errors::Error::bad_request(
            "A GitHub connection belongs to an organization: send its tenant as x-operator-id",
        )
    })?;
    if tenant == *crate::domain::LIBRARY_TENANT {
        return Err(errors::Error::forbidden(
            "A GitHub connection belongs to an organization, not to Library's platform tenant: send the organization's tenant as x-operator-id",
        ));
    }
    if !executor.has_tenant_id(&tenant) {
        return Err(errors::Error::forbidden(
            "The caller does not belong to the requested tenant",
        ));
    }
    Ok(tenant)
}

fn require_enabled() -> errors::Result<()> {
    if github_oauth_broker_enabled() {
        Ok(())
    } else {
        Err(errors::Error::service_unavailable(
            "GitHub OAuth broker is not enabled for this deployment",
        ))
    }
}

#[async_trait::async_trait]
impl inbound_sync::usecase::GitHubWebhookControl for SdkAuthApp {
    async fn ensure(
        &self,
        tenant: &TenantId,
        repository: &str,
        url: &str,
        secret: &str,
    ) -> errors::Result<inbound_sync::usecase::GitHubManagedWebhook> {
        require_enabled()?;
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        let response = config
            .client
            .put(format!(
                "{}/v1/integrations/github/webhooks",
                config.base_path.trim_end_matches('/')
            ))
            .query(&[("tenant_id", tenant.as_str())])
            .json(&serde_json::json!({
                "repository": repository,
                "url": url,
                "secret": secret,
            }))
            .timeout(Duration::from_secs(25))
            .send_with(&config)
            .await
            .map_err(|_| {
                errors::Error::service_unavailable(
                    "GitHub webhook broker is unavailable",
                )
            })?;
        handle_rest_response(response).await.map_err(Into::into)
    }

    async fn find(
        &self,
        tenant: &TenantId,
        repository: &str,
        url: &str,
    ) -> errors::Result<Option<inbound_sync::usecase::GitHubManagedWebhook>>
    {
        require_enabled()?;
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        let response = config
            .client
            .get(format!(
                "{}/v1/integrations/github/webhooks",
                config.base_path.trim_end_matches('/')
            ))
            .query(&[
                ("tenant_id", tenant.as_str()),
                ("repository", repository),
                ("url", url),
            ])
            .timeout(Duration::from_secs(25))
            .send_with(&config)
            .await
            .map_err(|_| {
                errors::Error::service_unavailable(
                    "GitHub webhook broker is unavailable",
                )
            })?;
        handle_rest_response(response).await.map_err(Into::into)
    }

    async fn remove(
        &self,
        tenant: &TenantId,
        repository: &str,
        url: &str,
        hook_id: u64,
    ) -> errors::Result<()> {
        require_enabled()?;
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        let response = config
            .client
            .delete(format!(
                "{}/v1/integrations/github/webhooks/{hook_id}",
                config.base_path.trim_end_matches('/')
            ))
            .query(&[
                ("tenant_id", tenant.as_str()),
                ("repository", repository),
                ("url", url),
            ])
            .timeout(Duration::from_secs(25))
            .send_with(&config)
            .await
            .map_err(|_| {
                errors::Error::service_unavailable(
                    "GitHub webhook broker is unavailable",
                )
            })?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(SdkRequestError::http_status(response.status()).into())
        }
    }

    async fn deliveries(
        &self,
        tenant: &TenantId,
        repository: &str,
        url: &str,
        hook_id: u64,
    ) -> errors::Result<Vec<inbound_sync::usecase::GitHubWebhookDelivery>>
    {
        require_enabled()?;
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        let response = config
            .client
            .get(format!(
                "{}/v1/integrations/github/webhooks/{hook_id}",
                config.base_path.trim_end_matches('/')
            ))
            .query(&[
                ("tenant_id", tenant.as_str()),
                ("repository", repository),
                ("url", url),
            ])
            .timeout(Duration::from_secs(25))
            .send_with(&config)
            .await
            .map_err(|_| {
                errors::Error::service_unavailable(
                    "GitHub webhook broker is unavailable",
                )
            })?;
        handle_rest_response(response).await.map_err(Into::into)
    }

    async fn redeliver(
        &self,
        tenant: &TenantId,
        repository: &str,
        url: &str,
        hook_id: u64,
        delivery_id: u64,
    ) -> errors::Result<()> {
        require_enabled()?;
        let config = self.github_broker_tenant(
            &crate::domain::LIBRARY_TENANT,
            &self.service.token().await?,
        )?;
        let response = config.client
            .post(format!("{}/v1/integrations/github/webhooks/{hook_id}/deliveries/{delivery_id}/redeliver", config.base_path.trim_end_matches('/')))
            .query(&[("tenant_id", tenant.as_str()), ("repository", repository), ("url", url)])
            .timeout(Duration::from_secs(25))
            .send_with(&config)
            .await
            .map_err(|_| errors::Error::service_unavailable("GitHub webhook broker is unavailable"))?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(SdkRequestError::http_status(response.status()).into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct User;
    impl auth::ExecutorAction for User {
        fn get_id(&self) -> &str {
            "us_01hs2yepy5hw4rz8pdq2wywnwt"
        }
        fn has_tenant_id(&self, _: &TenantId) -> bool {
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
    async fn broker_authorizes_caller_before_using_the_registered_server_identity(
    ) {
        let operator: TenantId =
            "tn_01hy91qw3362djx6z9jerr34v4".parse().unwrap();
        for allowed in [Some(true), Some(false), None] {
            let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
            let policy_capture = requests.clone();
            let token_capture = requests.clone();
            let router = axum::Router::new()
                .route("/v1/auth/policies/check", axum::routing::post(move |headers: axum::http::HeaderMap| {
                    let capture = policy_capture.clone();
                    async move {
                        capture.lock().unwrap().push(headers);
                        axum::Json(serde_json::json!({"results":allowed.map(|value| vec![serde_json::json!({"action":"auth:GetOAuthToken","allowed":value,"error":null})]).unwrap_or_default()}))
                    }
                }))
                .route(TOKEN_PATH, axum::routing::get(move |headers: axum::http::HeaderMap, axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>| {
                    let capture = token_capture.clone();
                    async move {
                        assert_eq!(query.get("tenant_id").map(String::as_str), Some("tn_01hy91qw3362djx6z9jerr34v4"));
                        capture.lock().unwrap().push(headers);
                        axum::Json(serde_json::json!({"provider_user_id":"octocat","access_token":"test-access","refresh_token":"must-not-forward","expires_at":"2030-01-01T00:00:00Z"}))
                    }
                }));
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                axum::serve(listener, router).await.unwrap();
            });
            let sdk = SdkAuthApp::new(
                format!("http://{addr}"),
                &operator,
                "process-secret",
            )
            .with_caller_token("caller-jwt");
            let tenancy = auth::MultiTenancy::new(
                Some(operator.clone()),
                Some(operator.clone()),
            );
            let result =
                caller_token_scope(Some("caller-jwt".into()), async {
                    sdk.authorized_github_broker_token(&User, &tenancy)
                        .await
                })
                .await;
            server.abort();
            let seen = requests.lock().unwrap();
            assert_eq!(seen[0]["authorization"], "Bearer caller-jwt");
            if allowed == Some(true) {
                let token = result.unwrap().unwrap();
                assert_eq!(seen.len(), 2);
                assert_eq!(
                    seen[1]["authorization"],
                    "Bearer process-secret"
                );
                assert_eq!(seen[0]["x-operator-id"], operator.as_str());
                assert_eq!(
                    seen[1]["x-operator-id"],
                    crate::domain::LIBRARY_TENANT.as_str()
                );
                assert_eq!(
                    seen[1]["x-platform-id"],
                    crate::domain::LIBRARY_TENANT.as_str()
                );
                assert_eq!(token.access_token, "test-access");
                assert!(token.refresh_token.is_none());
            } else {
                assert!(result.is_err());
                assert_eq!(
                    seen.len(),
                    1,
                    "denied caller must never trigger a service token read"
                );
            }
        }
    }

    #[tokio::test]
    async fn broker_distinguishes_disconnection_and_does_not_retry_uncertain_rotation(
    ) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        for status in [
            axum::http::StatusCode::NOT_FOUND,
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
        ] {
            let requests = Arc::new(AtomicUsize::new(0));
            let captured = requests.clone();
            let router = axum::Router::new().route(
                TOKEN_PATH,
                axum::routing::get(move || {
                    let captured = captured.clone();
                    async move {
                        captured.fetch_add(1, Ordering::SeqCst);
                        (status, "sensitive-provider-body")
                    }
                }),
            );
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                axum::serve(listener, router).await.unwrap();
            });
            let config = Configuration {
                base_path: format!("http://{addr}"),
                client: reqwest::Client::new(),
                ..Default::default()
            };
            let result = SdkAuthApp::github_broker_token(
                &config,
                &crate::domain::LIBRARY_TENANT,
            )
            .await;
            server.abort();
            assert_eq!(requests.load(Ordering::SeqCst), 1);
            if status == axum::http::StatusCode::NOT_FOUND {
                assert!(result.unwrap().is_none());
            } else {
                assert!(!result
                    .err()
                    .unwrap()
                    .to_string()
                    .contains("sensitive-provider-body"));
            }
        }
    }
}
