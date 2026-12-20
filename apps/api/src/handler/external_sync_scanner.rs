use std::sync::Arc;

use axum::{
    extract::State,
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    routing::head,
    Json, Router,
};
use chrono::{DateTime, Utc};
use tachyon_sdk::auth::ServiceAccountId;

use crate::sdk_auth::SdkAuthApp;
use crate::usecase::ExternalSyncOutboxDispatch;

const ENGINE_ENABLED_ENV: &str = "LIBRARY_EXTERNAL_SYNC_ENGINE_ENABLED";
const SCANNER_ACCOUNT_ENV: &str =
    "LIBRARY_EXTERNAL_SYNC_SCANNER_ACCOUNT_ID";
const SCAN_AFTER_ENV: &str = "LIBRARY_EXTERNAL_SYNC_OUTBOX_SCAN_AFTER";
const SCAN_ACTION: &str = "library_sync:ScanOutbound";
const PATH: &str = "/internal/external-sync/outbound-scan";

#[derive(Clone)]
struct ScannerIdentity {
    sdk: Arc<SdkAuthApp>,
    account: ServiceAccountId,
}

impl ScannerIdentity {
    async fn authorize(
        &self,
        headers: &HeaderMap,
    ) -> Result<(), StatusCode> {
        let mut credentials = headers.get_all(AUTHORIZATION).iter();
        let bearer = credentials
            .next()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|_| credentials.next().is_none())
            .ok_or(StatusCode::UNAUTHORIZED)?;
        self.sdk
            .authorize_workload(bearer, &self.account, &[SCAN_ACTION])
            .await
            .map_err(|error| {
                if error.is_forbidden() {
                    StatusCode::FORBIDDEN
                } else {
                    StatusCode::UNAUTHORIZED
                }
            })
    }
}

pub fn create_router(
    scanner: Arc<ExternalSyncOutboxDispatch>,
    sdk: Arc<SdkAuthApp>,
) -> errors::Result<Router> {
    // The engine can be enabled without admitting a scheduled caller, e.g.
    // in a PR preview. No identity configured means no scanner endpoint.
    let Ok(id) = std::env::var(SCANNER_ACCOUNT_ENV) else {
        return Ok(Router::new());
    };
    let identity = ScannerIdentity {
        sdk,
        account: id.parse().map_err(|_| {
            errors::Error::service_unavailable(format!(
                "Invalid {SCANNER_ACCOUNT_ENV}"
            ))
        })?,
    };
    let mut routes = head(probe_identity);
    if std::env::var(ENGINE_ENABLED_ENV)
        .is_ok_and(|value| value.trim().eq_ignore_ascii_case("true"))
    {
        let scan_after = std::env::var(SCAN_AFTER_ENV)
            .map_err(|_| errors::Error::service_unavailable(format!(
                "{SCAN_AFTER_ENV} is required when {ENGINE_ENABLED_ENV}=true"
            )))?
            .parse::<DateTime<Utc>>()
            .map_err(|error| errors::Error::service_unavailable(format!(
                "{SCAN_AFTER_ENV} must be RFC3339: {error}"
            )))?;
        routes = routes.post(move |State(identity): State<ScannerIdentity>, headers: HeaderMap| async move {
            identity.authorize(&headers).await?;
            scanner.scan_due(scan_after, 25, 3).await.map(Json).map_err(|error| {
                tracing::error!(%error, "external sync outbox scan failed");
                StatusCode::INTERNAL_SERVER_ERROR
            })
        });
    }
    Ok(Router::new().route(PATH, routes).with_state(identity))
}

/// The deployment probe verifies exactly the authorization used by POST.
/// It never opens the outbox or dispatches a job.
async fn probe_identity(
    State(identity): State<ScannerIdentity>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    identity.authorize(&headers).await?;
    tracing::info!(account = %identity.account, "Library sync Worker identity verified");
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::{get, post};
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use serde_json::json;

    #[tokio::test]
    async fn scanner_requires_the_configured_workload_and_live_policy() {
        const TENANT: &str = "tn_01j702qf86pc2j35s0kv0gv3gy";
        const ACCOUNT: &str = "sa_01hs2yepy5hw4rz8pdq2wywnwt";
        let bearer = format!(
            "Bearer test.{}.test",
            URL_SAFE_NO_PAD.encode(r#"{"token_use":"workload_identity"}"#)
        );
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let sdk = Arc::new(SdkAuthApp::new(
            format!("http://{}", listener.local_addr().unwrap()),
            &TENANT.parse().unwrap(),
            "never-use-this-credential",
        ));
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, bearer.parse().unwrap());
        let allowed = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let policy = allowed.clone();
        let server = Router::new()
            .route("/v1/auth/caller", get(|| async {Json(json!({
                "operatorId":TENANT,
                "executor":{"id":ACCOUNT, "kind":"workload_identity",
                    "tenantIds":[TENANT], "workloadAllowedActions":[SCAN_ACTION]}
            }))}))
            .route("/v1/auth/policies/check", post(move |headers: HeaderMap, Json(input): Json<serde_json::Value>| async move {
                assert_eq!(headers[AUTHORIZATION], bearer);
                assert_eq!(headers["x-operator-id"], TENANT);
                assert_eq!(input, json!({"actions":[SCAN_ACTION]}));
                Json(json!({"results":[{"action":SCAN_ACTION,"allowed":policy.load(std::sync::atomic::Ordering::SeqCst)}]}))
            }));
        tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap()
        });
        let identity = ScannerIdentity {
            sdk,
            account: ACCOUNT.parse().unwrap(),
        };
        assert_eq!(
            probe_identity(State(identity.clone()), headers.clone())
                .await
                .unwrap(),
            StatusCode::NO_CONTENT
        );
        let other = ScannerIdentity {
            account: "sa_01hs2yepy5hw4rz8pdq2wywnwx".parse().unwrap(),
            ..identity.clone()
        };
        assert_eq!(
            other.authorize(&headers).await,
            Err(StatusCode::FORBIDDEN)
        );
        let mut ambiguous = headers.clone();
        ambiguous.append(AUTHORIZATION, "Bearer other".parse().unwrap());
        assert_eq!(
            identity.authorize(&ambiguous).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        allowed.store(false, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            identity.authorize(&headers).await,
            Err(StatusCode::FORBIDDEN)
        );
        headers.insert(
            AUTHORIZATION,
            "Bearer a-retired-static-secret".parse().unwrap(),
        );
        assert_eq!(
            identity.authorize(&headers).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        assert_eq!(
            identity.authorize(&HeaderMap::new()).await,
            Err(StatusCode::UNAUTHORIZED)
        );
    }
}
