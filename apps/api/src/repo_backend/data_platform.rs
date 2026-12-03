use std::{sync::LazyLock, time::Duration};

use errors::{Error, Result};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tachyon_sdk::auth::MultiTenancyAction;
use url::Url;

use crate::sdk_auth::SdkAuthApp;

const ROW_LIMIT: u32 = 50;
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .expect("initialize Tachyon Data HTTP client")
});

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
pub(crate) struct Dataset {
    dataset: DatasetSummary,
    version: String,
    row_count: Option<u64>,
    schema: Schema,
    sql_dialect: Option<serde_json::Value>,
}

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
struct DatasetSummary {
    id: String,
    name: String,
    description: Option<String>,
    updated_at: String,
}

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
struct Schema {
    columns: Vec<Column>,
}

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
struct Column {
    name: String,
    r#type: String,
    nullable: bool,
    description: Option<String>,
}

#[derive(Deserialize, Serialize, utoipa::ToSchema)]
pub(crate) struct DatasetRows {
    schema: Schema,
    rows: Vec<Vec<serde_json::Value>>,
    truncated: bool,
    read_versions: std::collections::BTreeMap<String, String>,
}

pub(crate) struct DataPlatform<'a> {
    sdk: &'a SdkAuthApp,
    scope: &'a dyn MultiTenancyAction,
}

impl<'a> DataPlatform<'a> {
    pub fn new(
        sdk: &'a SdkAuthApp,
        scope: &'a dyn MultiTenancyAction,
    ) -> Self {
        Self { sdk, scope }
    }

    fn request(
        &self,
        method: reqwest::Method,
        segments: &[&str],
    ) -> Result<reqwest::RequestBuilder> {
        let token = crate::sdk_auth::request_caller_token()
            .filter(|token| {
                !crate::sdk_auth::is_resource_bound_token(token)
            })
            .ok_or_else(|| {
                Error::unauthorized(
                    "A Tachyon session is required to read this dataset",
                )
            })?;
        let mut url =
            Url::parse(self.sdk.base_url()).map_err(|_| unavailable())?;
        url.path_segments_mut()
            .map_err(|_| unavailable())?
            .pop_if_empty()
            .extend(["data", "v1"])
            .extend(segments.iter().copied());
        let mut request = HTTP
            .request(method, url)
            .bearer_auth(token)
            .header("x-operator-id", self.scope.get_operator_id()?.as_str())
            .header("x-data-purpose", "tenant_operations");
        if let Some(platform) = self.scope.platform_id() {
            request = request.header("x-platform-id", platform.as_str());
        }
        Ok(request)
    }

    pub async fn describe(
        &self,
        dataset_id: &str,
        version_id: &str,
    ) -> Result<Dataset> {
        validate_id(dataset_id)?;
        validate_id(version_id)?;
        let dataset: Dataset = send(
            self.request(reqwest::Method::GET, &["datasets", dataset_id])?
                .query(&[("version", version_id)]),
        )
        .await?;
        if dataset.dataset.id != dataset_id || dataset.version != version_id
        {
            return Err(unavailable());
        }
        Ok(dataset)
    }

    pub async fn rows(
        &self,
        dataset_id: &str,
        version_id: &str,
    ) -> Result<DatasetRows> {
        // Verify the exact version belongs to the bound dataset. Data also
        // applies the caller's policy and purpose independently to the query.
        self.describe(dataset_id, version_id).await?;
        let rows: DatasetRows =
            send(self.request(reqwest::Method::POST, &["query"])?.json(
                &serde_json::json!({
                    "sql": "SELECT * FROM library_dataset",
                    "bindings": { "library_dataset": version_id },
                    "max_rows": ROW_LIMIT,
                }),
            ))
            .await?;
        if rows.read_versions.len() != 1
            || rows
                .read_versions
                .get("library_dataset")
                .map(String::as_str)
                != Some(version_id)
        {
            return Err(unavailable());
        }
        Ok(rows)
    }
}

fn validate_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 256
        || value.trim() != value
        || matches!(value, "." | "..")
        || value.chars().any(char::is_control)
    {
        return Err(Error::bad_request(
            "Enter a valid Dataset ID and DatasetVersion ID",
        ));
    }
    Ok(())
}

async fn send<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T> {
    let response = request.send().await.map_err(|_| unavailable())?;
    match response.status() {
        reqwest::StatusCode::OK => response.json().await.map_err(|_| unavailable()),
        reqwest::StatusCode::UNAUTHORIZED => Err(Error::unauthorized("Tachyon Data did not accept the caller's session")),
        reqwest::StatusCode::FORBIDDEN => Err(Error::forbidden("You don't have access to this dataset for the declared purpose")),
        reqwest::StatusCode::NOT_FOUND => Err(Error::not_found("The published dataset version was not found")),
        _ => Err(unavailable()),
    }
}

fn unavailable() -> Error {
    Error::service_unavailable(
        "Tachyon Data Platform is temporarily unavailable",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Query, http::HeaderMap, Json, Router};
    use tachyon_sdk::auth::MultiTenancy;

    #[tokio::test]
    async fn describe_carries_the_caller_and_tenant_and_requires_the_pinned_version(
    ) {
        let app = Router::new().route("/data/v1/datasets/example", axum::routing::get(
            |headers: HeaderMap, Query(query): Query<std::collections::HashMap<String, String>>| async move {
                assert_eq!(headers["authorization"], "Bearer caller-token");
                assert_eq!(headers["x-operator-id"], "tn_01hkz3700yt46snfewzpakeyj4");
                assert_eq!(headers["x-data-purpose"], "tenant_operations");
                assert_eq!(query["version"], "v1");
                Json(serde_json::json!({
                    "dataset": {"id":"example", "name":"Example", "updated_at":"2026-12-03T00:00:00Z"},
                    "version":"unexpected",
                    "schema":{"columns":[]},
                }))
            },
        ));
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let local = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap()
        });
        let tenant = "tn_01hkz3700yt46snfewzpakeyj4".parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{local}"),
            &tenant,
            "do-not-forward",
        );
        let scope = MultiTenancy::new(None, Some(tenant));
        let data = DataPlatform::new(&sdk, &scope);
        assert!(matches!(
            data.describe("example", "v1").await,
            Err(Error::Unauthorized { .. })
        ));
        let result = crate::sdk_auth::caller_token_scope(
            Some("caller-token".into()),
            data.describe("example", "v1"),
        )
        .await;
        assert!(matches!(result, Err(Error::ServiceUnavailable { .. })));
        server.abort();
    }
}
