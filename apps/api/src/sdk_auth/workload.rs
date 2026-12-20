//! Authentication of workloads calling Library. Tachyon alone verifies
//! signatures, expiry, the current binding revision and its service account.

use super::*;
use tachyon_sdk::auth::WorkloadIdentity;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Caller {
    operator_id: Option<String>,
    executor: Principal,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Principal {
    kind: String,
    id: String,
    tenant_ids: Vec<String>,
    workload_allowed_actions: Option<Vec<String>>,
}

fn rejected() -> errors::Error {
    errors::Error::unauthenticated("Invalid Tachyon workload identity")
}

/// A binding can be narrower than the account's policies. Never let
/// a broader policy decision override that restriction.
pub(super) fn require_action(
    executor: &dyn auth::ExecutorAction,
    action: &str,
) -> errors::Result<()> {
    if executor
        .workload_identity()
        .is_some_and(|w| !w.permits(action))
    {
        return Err(errors::Error::forbidden(
            "Action outside workload binding",
        ));
    }
    Ok(())
}

impl SdkAuthApp {
    /// Pin both the workload and its permissions. Check the live policy
    /// using the same bearer that was resolved by the caller endpoint.
    pub(crate) async fn authorize_workload(
        &self,
        token: &str,
        expected: &ServiceAccountId,
        actions: &[&str],
    ) -> errors::Result<()> {
        let tenant = self
            .service
            .operator_id
            .parse::<TenantId>()
            .map_err(|_| rejected())?;
        let identity =
            self.verify_workload_identity(&tenant, token).await?;
        if &identity.service_account_id != expected
            || actions.is_empty()
            || actions.iter().any(|action| !identity.permits(action))
        {
            return Err(errors::Error::forbidden(
                "Unexpected workload or action",
            ));
        }
        let response: tachyon_sdk::models::EvaluatePoliciesBatchResponse =
            Self::rest_post(
                &self.sdk_config_with_token(token),
                "/v1/auth/policies/check",
                &serde_json::json!({ "actions": actions }),
            )
            .await?;
        validate_policy_decisions(actions, &response.results)?;
        if let Some(denied) =
            response.results.iter().find(|result| !result.allowed)
        {
            return Err(errors::Error::forbidden(format!(
                "Workload is not authorized for {}",
                denied.action
            )));
        }
        Ok(())
    }

    /// Resolve every request afresh. The user cache and legacy verify
    /// endpoint cannot detect a revoked or replaced workload binding.
    pub(crate) async fn verify_workload_identity(
        &self,
        operator: &TenantId,
        token: &str,
    ) -> errors::Result<WorkloadIdentity> {
        if !is_workload_token(token) || is_resource_bound_token(token) {
            return Err(rejected());
        }
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            "x-operator-id",
            operator.as_str().parse().map_err(|_| rejected())?,
        );
        insert_bearer(&mut headers, token);
        let caller: Caller =
            Self::rest_get(&self.configuration(headers), "/v1/auth/caller")
                .await?;
        caller.into_workload(operator)
    }
}

impl Caller {
    fn into_workload(
        self,
        operator: &TenantId,
    ) -> errors::Result<WorkloadIdentity> {
        let principal = self.executor;
        if principal.kind != "workload_identity"
            || self.operator_id.as_deref() != Some(operator.as_str())
            || principal.tenant_ids.as_slice() != [operator.as_str()]
            || !principal.id.strip_prefix("sa_").is_some_and(|s| {
                !s.is_empty()
                    && s.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        {
            return Err(rejected());
        }
        let allowed_actions = principal
            .workload_allowed_actions
            .filter(|actions| {
                !actions.is_empty()
                    && actions.iter().all(|a| !a.trim().is_empty())
            })
            .ok_or_else(rejected)?;
        Ok(WorkloadIdentity {
            service_account_id: principal
                .id
                .parse()
                .map_err(|_| rejected())?,
            tenant_id: operator.clone(),
            allowed_actions,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::HeaderMap, routing::post, Json, Router};
    use serde_json::{json, Value};
    use tachyon_sdk::auth::ExecutorAction;

    const TENANT: &str = "tn_01j702qf86pc2j35s0kv0gv3gy";

    fn token(claims: Value) -> String {
        format!("test.{}.test", URL_SAFE_NO_PAD.encode(claims.to_string()))
    }

    fn caller() -> Value {
        json!({
            "operatorId": TENANT,
            "executor": {
                "kind":"workload_identity", "id":"sa_01hs2yepy5hw4rz8pdq2wywnwt",
                "tenantIds":[TENANT], "workloadAllowedActions":["library:ViewRepo"]
            }
        })
    }

    #[test]
    fn requires_a_single_matching_verified_workload_principal() {
        let tenant = TENANT.parse().unwrap();
        for (path, invalid) in [
            ("/operatorId", json!(null)),
            ("/operatorId", json!("tn_other")),
            ("/executor/kind", json!("user")),
            ("/executor/kind", json!("service_account")),
            ("/executor/kind", json!("none")),
            ("/executor/id", json!("us_someone")),
            ("/executor/id", json!("sa_")),
            ("/executor/tenantIds", json!(["tn_other"])),
            ("/executor/tenantIds", json!([TENANT, "tn_other"])),
            ("/executor/workloadAllowedActions", json!([])),
            ("/executor/workloadAllowedActions", json!(null)),
            ("/executor/workloadAllowedActions", json!([""])),
        ] {
            let mut value = caller();
            *value.pointer_mut(path).unwrap() = invalid;
            let identity = serde_json::from_value::<Caller>(value)
                .unwrap()
                .into_workload(&tenant);
            assert!(
                matches!(identity, Err(errors::Error::Unauthorized { .. })),
                "{path}"
            );
        }
    }

    #[tokio::test]
    async fn workload_cannot_be_a_user_or_borrow_process_authority() {
        let tenant: TenantId = TENANT.parse().unwrap();
        let sdk = SdkAuthApp::new(
            "http://127.0.0.1:1",
            &tenant,
            "process-secret",
        );
        let bearer = token(json!({"token_use":"workload_identity"}));
        assert!(is_workload_token(&bearer));
        for other in [
            "pk_ignored",
            "broken.jwt.",
            &token(json!({"token_use":"access"})),
        ] {
            assert!(!is_workload_token(other));
        }
        let bound = token(
            json!({"token_use":"workload_identity", "client_id":"client", "aud":"library"}),
        );
        assert!(matches!(
            sdk.verify_workload_identity(&tenant, &bound).await,
            Err(errors::Error::Unauthorized { .. })
        ));
        assert!(matches!(
            sdk.verify_token(&bearer).await,
            Err(errors::Error::Unauthorized { .. })
        ));
        assert!(matches!(
            sdk.with_caller_token(&bearer).get_caller_user().await,
            Err(errors::Error::Unauthorized { .. })
        ));

        let identity = serde_json::from_value::<Caller>(caller())
            .unwrap()
            .into_workload(&tenant)
            .unwrap();
        let executor = auth::Executor::WorkloadIdentity(Arc::new(identity));
        assert!(
            executor.is_service_account()
                && executor.has_tenant_id(&tenant)
        );
        assert!(
            !executor.is_user()
                && !executor.is_system_user()
                && !executor.is_none()
        );
        let scope = auth::MultiTenancy::new(None, Some(tenant));
        for app in [&sdk, &sdk.with_caller_token("a-user-credential")] {
            assert!(app
                .sdk_config_with_context(&executor, &scope)
                .await
                .is_err());
        }
        let app = sdk.with_caller_token(&bearer);
        let other = auth::MultiTenancy::new(
            None,
            Some("tn_wrong".parse().unwrap()),
        );
        assert!(matches!(
            app.sdk_config_with_context(&executor, &other).await,
            Err(errors::Error::Forbidden { .. })
        ));
        let config = app
            .sdk_config_with_context(&executor, &scope)
            .await
            .unwrap();
        assert_eq!(
            config.headers["authorization"],
            format!("Bearer {bearer}")
        );
        assert!(!config.headers.contains_key("x-user-id"));
        assert_eq!(config.headers["x-operator-id"], TENANT);
        assert_eq!(
            app.sdk_config_as_service().await.unwrap().headers
                ["authorization"],
            "Bearer process-secret"
        );
    }

    #[tokio::test]
    async fn batch_results_intersect_the_binding_and_account_permissions() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let bearer = token(json!({"token_use":"workload_identity"}));
        let tenant: TenantId = TENANT.parse().unwrap();
        let app = SdkAuthApp::new(url, &tenant, "process-secret")
            .with_caller_token(&bearer);
        let server = Router::new().route(
            "/v1/auth/policies/check",
            post(move |h: HeaderMap| async move {
                assert_eq!(h["authorization"], format!("Bearer {bearer}"));
                assert_eq!(h["x-operator-id"], TENANT);
                Json(json!({"results":[
                    {"action":"library:ViewRepo","allowed":true},
                    {"action":"library:UpdateRepo","allowed":true},
                    {"action":"library:DeleteRepo","allowed":false}
                ]}))
            }),
        );
        tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap()
        });
        let mut identity = serde_json::from_value::<Caller>(caller())
            .unwrap()
            .into_workload(&tenant)
            .unwrap();
        identity.allowed_actions.push("library:DeleteRepo".into());
        let executor = auth::Executor::WorkloadIdentity(Arc::new(identity));
        let scope = auth::MultiTenancy::new(None, Some(tenant));
        let decisions = app
            .evaluate_policies_batch(&auth::EvaluatePoliciesBatchInput {
                executor: &executor,
                multi_tenancy: &scope,
                actions: &[
                    "library:ViewRepo",
                    "library:UpdateRepo",
                    "library:DeleteRepo",
                ],
            })
            .await
            .unwrap();
        assert_eq!(
            decisions.iter().map(|d| d.allowed).collect::<Vec<_>>(),
            [true, false, false]
        );
    }
}
