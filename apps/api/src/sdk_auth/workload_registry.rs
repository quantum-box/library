//! Tachyon's workload identity registrations. The generated client does
//! not cover these endpoints, so the paths are spelled out.

use std::collections::BTreeMap;

use tachyon_sdk::auth::{ExecutorAction, MultiTenancy, MultiTenancyAction};

use super::*;
use crate::domain::{WorkloadTrust, WORKLOAD_CONNECTION_ENVIRONMENT};
use crate::usecase::{
    WorkloadBinding, WorkloadIdentityRegistry, WorkloadTrustProvider,
};

const BINDINGS: &str = "/v1/auth/workload-identities";
const REVOKE: &str = "/v1/auth/workload-identities/revoke";
const PROVIDERS: &str = "/v1/auth/workload-identities/federation-providers";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BindingResponse {
    app_id: String,
    environment: String,
    service_account_id: String,
    enabled: bool,
    created_at: chrono::DateTime<chrono::Utc>,
}

impl From<BindingResponse> for WorkloadBinding {
    fn from(value: BindingResponse) -> Self {
        Self {
            app_id: value.app_id,
            environment: value.environment,
            service_account_id: value.service_account_id.into(),
            enabled: value.enabled,
            created_at: value.created_at,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProviderResponse {
    id: String,
    app_id: String,
    environment: String,
    issuer: String,
    audience: String,
    subject_pattern: String,
    #[serde(default)]
    claim_conditions: BTreeMap<String, Vec<String>>,
}

impl From<ProviderResponse> for WorkloadTrustProvider {
    fn from(value: ProviderResponse) -> Self {
        Self {
            id: value.id,
            app_id: value.app_id,
            environment: value.environment,
            trust: WorkloadTrust {
                issuer: value.issuer,
                audience: value.audience,
                subject_pattern: value.subject_pattern,
                claim_conditions: value.claim_conditions,
            },
        }
    }
}

impl SdkAuthApp {
    async fn rest_put<B: Serialize, T: serde::de::DeserializeOwned>(
        config: &Configuration,
        path: &str,
        body: &B,
    ) -> errors::Result<T> {
        let resp = config
            .client
            .put(format!("{}{}", config.base_path, path))
            .json(body)
            .send_with(config)
            .await
            .map_err(|error| SdkRequestError::transport(&error))?;
        handle_rest_response(resp).await.map_err(Into::into)
    }
}

#[async_trait::async_trait]
impl WorkloadIdentityRegistry for SdkAuthApp {
    async fn bind(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
        service_account_id: &ServiceAccountId,
    ) -> errors::Result<WorkloadBinding> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        let binding: BindingResponse = Self::rest_put(
            &config,
            BINDINGS,
            &serde_json::json!({
                "appId": app_id,
                "operatorId": scope.get_operator_id()?.to_string(),
                "environment": WORKLOAD_CONNECTION_ENVIRONMENT,
                "serviceAccountId": service_account_id.as_str(),
                // The account serves this binding alone, so its role is
                // the whole of what the workload may do.
                "allowedActions": ["*"],
            }),
        )
        .await?;
        Ok(binding.into())
    }

    async fn trust(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
        trust: &WorkloadTrust,
    ) -> errors::Result<()> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        let _: serde_json::Value = Self::rest_put(
            &config,
            PROVIDERS,
            &serde_json::json!({
                "appId": app_id,
                "operatorId": scope.get_operator_id()?.to_string(),
                "environment": WORKLOAD_CONNECTION_ENVIRONMENT,
                "issuer": trust.issuer,
                "audience": trust.audience,
                "subjectPattern": trust.subject_pattern,
                "claimConditions": trust.claim_conditions,
                "replayProtectionMode": "required",
            }),
        )
        .await?;
        Ok(())
    }

    async fn bindings(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadBinding>> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        let bindings: Vec<BindingResponse> =
            Self::rest_get(&config, BINDINGS).await?;
        Ok(bindings.into_iter().map(Into::into).collect())
    }

    async fn providers(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadTrustProvider>> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        let providers: Vec<ProviderResponse> =
            Self::rest_get(&config, PROVIDERS).await?;
        Ok(providers.into_iter().map(Into::into).collect())
    }

    async fn revoke(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
    ) -> errors::Result<()> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        Self::rest_post_no_content(
            &config,
            REVOKE,
            &serde_json::json!({
                "appId": app_id,
                "operatorId": scope.get_operator_id()?.to_string(),
                "environment": WORKLOAD_CONNECTION_ENVIRONMENT,
            }),
        )
        .await
    }

    async fn delete_provider(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        provider_id: &str,
    ) -> errors::Result<()> {
        let config = self.sdk_config_with_context(executor, scope).await?;
        Self::rest_delete(&config, &format!("{PROVIDERS}/{provider_id}"))
            .await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use axum::{
        extract::Request, http::StatusCode, response::IntoResponse, Json,
        Router,
    };
    use serde_json::{json, Value};

    use super::*;

    const TENANT: &str = "tn_01j702qf86pc2j35s0kv0gv3gy";
    const APP_ID: &str =
        "library-wif-reader-0123456789abcdef0123456789abcdef";

    fn binding() -> Value {
        json!({
            "id": "wid_1", "appId": APP_ID, "operatorId": TENANT,
            "environment": "library", "serviceAccountId": "sa_01own",
            "allowedActions": ["*"], "enabled": true, "revision": 1,
            "createdAt": "2026-12-26T00:00:00Z",
            "updatedAt": "2026-12-26T00:00:00Z"
        })
    }

    fn provider() -> Value {
        json!({
            "id": "wif_1", "appId": APP_ID, "operatorId": TENANT,
            "environment": "library",
            "issuer": "https://token.actions.githubusercontent.com",
            "audience": "tachyon-api/workload-identity",
            "subjectPattern": "repo:*",
            "claimConditions": {"repository": ["acme/publisher"]},
            "replayProtectionMode": "required", "enabled": true,
            "createdAt": "2026-12-26T00:00:00Z",
            "updatedAt": "2026-12-26T00:00:00Z"
        })
    }

    /// Every call goes to Tachyon's documented path as the caller, in
    /// the organization's tenant.
    #[tokio::test]
    async fn speaks_tachyons_workload_identity_api_as_the_caller() {
        type Seen = Arc<Mutex<Vec<(String, Value)>>>;
        let seen = Seen::default();
        let log = seen.clone();
        let server = Router::new().fallback(move |request: Request| {
            let log = log.clone();
            async move {
                let (parts, body) = request.into_parts();
                assert_eq!(
                    parts.headers["authorization"],
                    "Bearer callers-token"
                );
                assert_eq!(parts.headers["x-operator-id"], TENANT);
                let body = axum::body::to_bytes(body, usize::MAX)
                    .await
                    .unwrap();
                let route = format!("{} {}", parts.method, parts.uri);
                log.lock().unwrap().push((
                    route.clone(),
                    serde_json::from_slice(&body).unwrap_or_default(),
                ));
                match route.as_str() {
                    "PUT /v1/auth/workload-identities"
                    | "POST /v1/auth/workload-identities/revoke" => {
                        Json(binding()).into_response()
                    }
                    "GET /v1/auth/workload-identities" => {
                        Json(json!([binding()])).into_response()
                    }
                    "PUT /v1/auth/workload-identities/federation-providers" => {
                        Json(provider()).into_response()
                    }
                    "GET /v1/auth/workload-identities/federation-providers" => {
                        Json(json!([provider()])).into_response()
                    }
                    "DELETE /v1/auth/workload-identities/federation-providers/wif_1" => {
                        StatusCode::NO_CONTENT.into_response()
                    }
                    _ => StatusCode::NOT_FOUND.into_response(),
                }
            }
        });
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap()
        });

        let tenant: TenantId = TENANT.parse().unwrap();
        let app = SdkAuthApp::new(url, &tenant, "process-secret")
            .with_caller_token("callers-token");
        let executor =
            auth::Executor::ServiceAccount(Box::new(ServiceAccount {
                id: "sa_01caller".to_string().into(),
                tenant_id: tenant.clone(),
                name: "owner-key".to_string(),
                created_at: chrono::Utc::now(),
            }));
        let scope = MultiTenancy::new(None, Some(tenant));
        let trust =
            WorkloadTrust::github("acme/publisher", Some("main")).unwrap();

        let account = "sa_01own".to_string().into();
        let bound =
            app.bind(&executor, &scope, APP_ID, &account).await.unwrap();
        assert_eq!(bound.app_id, APP_ID);
        app.trust(&executor, &scope, APP_ID, &trust).await.unwrap();
        let bindings = app.bindings(&executor, &scope).await.unwrap();
        assert_eq!(bindings[0].service_account_id, account);
        let providers = app.providers(&executor, &scope).await.unwrap();
        assert_eq!(
            providers[0].trust.github_repository(),
            Some("acme/publisher")
        );
        app.revoke(&executor, &scope, APP_ID).await.unwrap();
        app.delete_provider(&executor, &scope, "wif_1")
            .await
            .unwrap();

        let seen = seen.lock().unwrap();
        assert_eq!(
            seen[0].1,
            json!({
                "appId": APP_ID, "operatorId": TENANT,
                "environment": "library", "serviceAccountId": "sa_01own",
                "allowedActions": ["*"]
            })
        );
        assert_eq!(
            seen[1].1,
            json!({
                "appId": APP_ID, "operatorId": TENANT,
                "environment": "library",
                "issuer": "https://token.actions.githubusercontent.com",
                "audience": "tachyon-api/workload-identity",
                "subjectPattern": "repo:*",
                "claimConditions": {
                    "ref": ["refs/heads/main"],
                    "repository": ["acme/publisher"]
                },
                "replayProtectionMode": "required"
            })
        );
        assert_eq!(
            seen[4].1,
            json!({
                "appId": APP_ID, "operatorId": TENANT,
                "environment": "library"
            })
        );
    }
}
