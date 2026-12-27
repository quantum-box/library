//! A real Library HTTP router against the test databases and a local policy server.
//! Shared by the REST, GraphQL and MCP database regression suites.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use inbound_sync::interface_adapter::InMemoryOAuthTokenRepository;
use library_api::handler::types::{CreateRepoRequest, RepoResponse};
use reqwest::{Client, Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::{net::TcpListener, sync::oneshot};
use value_object::{DatabaseUrl, TenantId};

pub const TOKEN: &str = "caller-user-token";
pub const REVIEWER_TOKEN: &str = "second-editor-token";
pub const REVIEWER_ID: &str = "us_01hs2yepy5hw4rz8pdq2wywnwv";
const BASE_AUTH_TOKEN: &str = "base-service-token";
pub const DENIED_TOKEN: &str = "mcp-denied-token";
pub const OUTSIDER_TOKEN: &str = "mcp-outsider-token";
/// May edit, but its token names only Library's own tenant, as the token of
/// an MCP connection does (tachyon ADR-0104).
pub const CONNECTOR_TOKEN: &str = "mcp-connector-token";
pub const USER_ID: &str = "us_01hs2yepy5hw4rz8pdq2wywnwt";
pub const LIBRARY_TENANT_ID: &str = "tn_01j702qf86pc2j35s0kv0gv3gy";
pub const WORKLOAD_ID: &str = "sa_01hs2yepy5hw4rz8pdq2wywnwt";

pub fn workload_token() -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    // Deliberately disagree with the trusted caller response.
    let claims = json!({
        "token_use":"workload_identity", "tenant_id":LIBRARY_TENANT_ID,
        "sub":"sa_unverified", "allowed_actions":["*"]
    });
    format!("test.{}.test", URL_SAFE_NO_PAD.encode(claims.to_string()))
}

#[derive(Clone)]
pub struct FakeAuthState {
    library_tenant: String,
    operators: Arc<Mutex<HashMap<String, String>>>,
    pub policy_checks: Arc<Mutex<Vec<PolicyCheck>>>,
    pub denied_resource: Arc<Mutex<Option<String>>>,
    pub workload: Arc<Mutex<Option<WorkloadBinding>>>,
    pub grants: Arc<Mutex<ScopedGrants>>,
}

/// Owner grants on single repositories. By default the caller manages every
/// repository already, so that none are requested.
#[derive(Default)]
pub struct ScopedGrants {
    pub required: bool,
    /// Refuse to attach more than this many.
    pub limit: Option<usize>,
    pub attached: Vec<String>,
    pub detached: Vec<String>,
}

pub struct WorkloadBinding {
    pub tenant: String,
    pub actions: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PolicyCheck {
    pub authorization: Option<String>,
    pub operator_id: Option<String>,
    pub actions: Vec<String>,
}

pub fn library_dsn() -> anyhow::Result<DatabaseUrl> {
    dotenvy::dotenv().ok();
    Ok(std::env::var("LIBRARY_DATABASE_URL")
        .or_else(|_| {
            std::env::var("DEV_DATABASE_URL")
                .map(|url| format!("{}/library", url))
        })
        .or_else(|_| std::env::var("DATABASE_URL"))
        .unwrap_or_else(|_| {
            "mysql://root:@localhost:15000/library".to_string()
        })
        .parse()?)
}

/// Set `LIBRARY_TEST_SETTINGS=production` to run a suite with the feature
/// switches and storage modes production runs with. They are read from
/// `tachyon.yaml`, so a switch turned on there is covered by the next CI run.
fn apply_production_settings() -> anyhow::Result<()> {
    if std::env::var("LIBRARY_TEST_SETTINGS").as_deref() != Ok("production")
    {
        return Ok(());
    }
    let mut api = None;
    for document in serde_yaml::Deserializer::from_str(include_str!(
        "../../../../tachyon.yaml"
    )) {
        let manifest = Value::deserialize(document)?;
        let apps = manifest["spec"]["apps"].as_array();
        if let Some(app) = apps.and_then(|apps| {
            apps.iter().find(|app| app["name"] == "library-api")
        }) {
            api = Some(app.clone());
        }
    }
    let app =
        api.ok_or_else(|| anyhow::anyhow!("library-api is not declared"))?;
    let mut names = Vec::new();
    for list in [
        &app["envVars"],
        &app["environments"]["production"]["envVars"],
    ] {
        for variable in list.as_array().into_iter().flatten() {
            let (Some(name), Some(value)) =
                (variable["name"].as_str(), variable["value"].as_str())
            else {
                continue;
            };
            let switch = name.starts_with("LIBRARY_")
                && ["true", "false"].contains(&value);
            if switch || name.ends_with("_STORAGE_MODE") {
                std::env::set_var(name, value);
                names.push(name);
            }
        }
    }
    // A renamed key must not quietly bring the default settings back.
    for name in [
        "LIBRARY_EXTERNAL_SYNC_ENGINE_ENABLED",
        "PROPERTY_VALUE_STORAGE_MODE",
    ] {
        anyhow::ensure!(names.contains(&name), "{name} is not declared");
    }
    Ok(())
}

/// Link edits are not offered in drafts and restores while the external sync
/// engine is on, because its writer does not maintain their projection yet.
pub fn sync_engine_enabled() -> bool {
    std::env::var("LIBRARY_EXTERNAL_SYNC_ENGINE_ENABLED").as_deref()
        == Ok("true")
}

fn storage_mode<T>(name: &str) -> anyhow::Result<T>
where
    T: Default + std::str::FromStr<Err = errors::Error>,
{
    match std::env::var(name) {
        Ok(value) => {
            value.parse().map_err(|error| anyhow::anyhow!("{error}"))
        }
        Err(_) => Ok(T::default()),
    }
}

pub async fn setup_test_server(
) -> anyhow::Result<(String, oneshot::Sender<()>, FakeAuthState)> {
    std::env::set_var("ENVIRONMENT", "test");
    // The docs read path caches a repo's published languages for a
    // minute. Tests publish and read in the same breath, so the cache
    // is switched off rather than have assertions depend on its timing.
    std::env::set_var("DOCS_REPO_CACHE_TTL_SECS", "0");
    std::env::set_var("SKIP_MINIO_SETUP", "1");
    std::env::set_var("AWS_EC2_METADATA_DISABLED", "true");
    std::env::set_var("ROOT_ID", LIBRARY_TENANT_ID);
    std::env::set_var("LIBRARY_TENANT_ID", LIBRARY_TENANT_ID);
    apply_production_settings()?;
    let dsn = library_dsn()?;

    let (fake_auth_url, fake_auth_state) = spawn_fake_auth_server().await?;
    let library_tenant = LIBRARY_TENANT_ID.parse::<TenantId>()?;
    let sdk = Arc::new(library_api::sdk_auth::SdkAuthApp::new(
        fake_auth_url,
        &library_tenant,
        BASE_AUTH_TOKEN,
    ));
    let database_app = Arc::new(
        database_manager::factory_client_with_storage_modes(
            dsn.use_database("tachyon_apps_database_manager"),
            storage_mode("PROPERTY_VALUE_STORAGE_MODE")?,
            storage_mode("PROPERTY_DEFINITION_STORAGE_MODE")?,
        )
        .await?,
    );
    let github = Arc::new(github_provider::GitHub::new(None));
    let oauth_service: Arc<dyn inbound_sync_domain::OAuthService> =
        Arc::new(MockOAuthService);
    let oauth_token_repo: Arc<
        dyn inbound_sync_domain::OAuthTokenRepository,
    > = Arc::new(InMemoryOAuthTokenRepository::default());
    let provider_secrets =
        Arc::new(inbound_sync::WebhookSecretStore::new());
    let database_layout =
        library_api::DatabaseLayout::resolve(&dsn, Some("test"))?;

    let app = library_api::router(
        database_layout.open_pools(),
        sdk.clone(),
        database_app,
        github,
        oauth_service,
        oauth_token_repo,
        provider_secrets,
        Arc::new(library_api::oauth_bootstrap::OAuthBootstrap::new(
            sdk.clone(),
            library_tenant.clone(),
        )),
    )
    .await
    .map_err(|error| anyhow::anyhow!("{error}"))?;

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let server_url = format!("http://{addr}");
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                shutdown_rx.await.ok();
            })
            .await
            .unwrap();
    });

    Ok((server_url, shutdown_tx, fake_auth_state))
}

async fn spawn_fake_auth_server() -> anyhow::Result<(String, FakeAuthState)>
{
    let state = FakeAuthState {
        library_tenant: LIBRARY_TENANT_ID.to_string(),
        operators: Arc::new(Mutex::new(HashMap::new())),
        policy_checks: Arc::new(Mutex::new(Vec::new())),
        denied_resource: Arc::new(Mutex::new(None)),
        workload: Arc::default(),
        grants: Arc::default(),
    };
    let app = Router::new()
        .route("/auth/v1beta/verify", post(fake_verify))
        .route("/v1/auth/caller", get(fake_caller))
        .route("/v1/auth/policies/check", post(fake_check_policy))
        .route(
            "/v1/auth/policies/check-for-resource",
            post(fake_check_policy_for_resource),
        )
        .route("/v1/auth/operators", post(fake_create_operator))
        .route(
            "/v1/auth/operators/by-alias",
            get(fake_get_operator_by_alias),
        )
        .route("/v1/auth/operators/{id}", get(fake_get_operator))
        .route("/v1/auth/users/{id}", get(fake_get_user))
        .route("/v1/auth/user-policies/attach", post(fake_ok))
        .route(
            "/v1/auth/user-policies/attach-with-scope",
            post(fake_attach),
        )
        .route(
            "/v1/auth/user-policies/detach-with-scope",
            post(fake_detach),
        )
        .with_state(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    Ok((format!("http://{addr}"), state))
}

async fn fake_caller(
    State(state): State<FakeAuthState>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let workload = state.workload.lock().unwrap();
    if let Some(WorkloadBinding { tenant, actions }) = workload.as_ref() {
        if headers.get("authorization").and_then(|v| v.to_str().ok())
            == Some(format!("Bearer {}", workload_token()).as_str())
            && headers.get("x-operator-id").and_then(|v| v.to_str().ok())
                == Some(tenant)
            && !headers.contains_key("x-user-id")
        {
            return (
                StatusCode::OK,
                Json(json!({
                    "operatorId": tenant, "platformId": null,
                    "executor": {
                        "kind": "workload_identity", "id": WORKLOAD_ID,
                        "tenantIds": [tenant],
                        "workloadAllowedActions": actions
                    }
                })),
            );
        }
    }
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error":"invalid workload"})),
    )
}

async fn fake_check_policy(
    State(state): State<FakeAuthState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    let actions = body["actions"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|action| action.as_str().map(ToOwned::to_owned))
        .collect::<Vec<_>>();
    state.policy_checks.lock().unwrap().push(PolicyCheck {
        authorization: headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .map(ToOwned::to_owned),
        operator_id: headers
            .get("x-operator-id")
            .and_then(|value| value.to_str().ok())
            .map(ToOwned::to_owned),
        actions: actions.clone(),
    });
    // The outsider belongs to no organization, so delegated evaluation
    // refuses it like the denied caller.
    let allowed = !matches!(
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok()),
        Some("Bearer mcp-denied-token" | "Bearer mcp-outsider-token")
    );
    let results = body["actions"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|action| {
            json!({
                "action": action.as_str().unwrap_or_default(),
                "allowed": allowed
            })
        })
        .collect::<Vec<_>>();
    Json(json!({ "results": results }))
}

async fn fake_check_policy_for_resource(
    State(state): State<FakeAuthState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    let authorization = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .map(ToOwned::to_owned);
    let allowed = !matches!(
        authorization.as_deref(),
        Some("Bearer mcp-denied-token" | "Bearer mcp-outsider-token")
    ) && !state
        .denied_resource
        .lock()
        .unwrap()
        .as_deref()
        .is_some_and(|resource| body["resourceTrn"] == resource)
        && !(body["action"] == "library:ManageRepoPolicy"
            && state.grants.lock().unwrap().required);
    state.policy_checks.lock().unwrap().push(PolicyCheck {
        authorization,
        operator_id: headers
            .get("x-operator-id")
            .and_then(|value| value.to_str().ok())
            .map(ToOwned::to_owned),
        actions: vec![body["action"]
            .as_str()
            .unwrap_or_default()
            .to_string()],
    });
    Json(json!({ "allowed": allowed }))
}

async fn fake_verify(
    State(state): State<FakeAuthState>,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let token = body["token"].as_str().unwrap_or_default();
    if ![
        TOKEN,
        REVIEWER_TOKEN,
        DENIED_TOKEN,
        OUTSIDER_TOKEN,
        CONNECTOR_TOKEN,
    ]
    .contains(&token)
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "invalid test token"})),
        );
    }
    let mut tenants = vec![LIBRARY_TENANT_ID.to_string()];
    if ![OUTSIDER_TOKEN, CONNECTOR_TOKEN].contains(&token) {
        tenants.extend(state.operators.lock().unwrap().values().cloned());
    }
    (
        StatusCode::OK,
        Json(json!({
            "user": {
                "id": if token == REVIEWER_TOKEN { REVIEWER_ID } else { USER_ID },
                "email": "ga-crud@example.com",
                "name": "GA CRUD Test User",
                "role": "General",
                "tenants": tenants
            }
        })),
    )
}

async fn fake_create_operator(
    State(state): State<FakeAuthState>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let operator_alias = body["operatorAlias"].as_str().unwrap_or("ga-org");
    let operator_name =
        body["operatorName"].as_str().unwrap_or(operator_alias);
    let operator_id = TenantId::default().to_string();
    state
        .operators
        .lock()
        .unwrap()
        .insert(operator_alias.to_string(), operator_id.clone());
    Json(json!({
        "operator": {
            "id": operator_id,
            "name": operator_name,
            "operatorName": operator_alias,
            "platformId": state.library_tenant
        },
        "ownerId": USER_ID
    }))
}

async fn fake_get_user(
    State(state): State<FakeAuthState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Json<Value> {
    let tenant = headers
        .get("x-operator-id")
        .and_then(|value| value.to_str().ok())
        .unwrap_or(&state.library_tenant);
    Json(json!({
        "id": id,
        "email": "ga-crud@example.com",
        "name": "GA CRUD Test User",
        "role": "Owner",
        "tenants": [tenant]
    }))
}

async fn fake_get_operator(
    State(state): State<FakeAuthState>,
    Path(id): Path<String>,
) -> Json<Value> {
    Json(json!({
        "id": id,
        "name": "GA CRUD Operator",
        "operatorName": "ga-crud-operator",
        "platformId": state.library_tenant
    }))
}

async fn fake_get_operator_by_alias(
    State(state): State<FakeAuthState>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let alias = query
        .get("alias")
        .map(String::as_str)
        .unwrap_or("ga-crud-operator");
    let operator_id = state
        .operators
        .lock()
        .unwrap()
        .get(alias)
        .cloned()
        .unwrap_or_else(|| TenantId::default().to_string());
    Json(json!({
        "id": operator_id,
        "name": "GA CRUD Operator",
        "operatorName": alias,
        "platformId": state.library_tenant
    }))
}

async fn fake_attach(
    State(state): State<FakeAuthState>,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let mut grants = state.grants.lock().unwrap();
    if grants
        .limit
        .is_some_and(|limit| grants.attached.len() >= limit)
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "grant refused"})),
        );
    }
    let scope = body["resourceScope"].as_str().unwrap_or_default();
    grants.attached.push(scope.to_owned());
    (StatusCode::OK, Json(json!({})))
}

async fn fake_detach(
    State(state): State<FakeAuthState>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let scope = body["resourceScope"].as_str().unwrap_or_default();
    state.grants.lock().unwrap().detached.push(scope.to_owned());
    Json(json!({}))
}

async fn fake_ok() -> Json<Value> {
    Json(json!({}))
}

#[derive(Debug)]
struct MockOAuthService;

#[async_trait::async_trait]
impl inbound_sync_domain::OAuthService for MockOAuthService {
    async fn init_authorization(
        &self,
        _input: inbound_sync_domain::InitOAuthInput,
    ) -> errors::Result<inbound_sync_domain::InitOAuthOutput> {
        Ok(inbound_sync_domain::InitOAuthOutput {
            authorization_url: "https://example.com/oauth".to_string(),
            state: "mock-state".to_string(),
        })
    }

    async fn exchange_code(
        &self,
        _input: inbound_sync_domain::ExchangeOAuthCodeInput,
    ) -> errors::Result<inbound_sync_domain::StoredOAuthToken> {
        unimplemented!("mock OAuth exchange is outside CRUD regression")
    }

    async fn refresh_token(
        &self,
        _tenant_id: &TenantId,
        _provider: inbound_sync_domain::OAuthProvider,
    ) -> errors::Result<inbound_sync_domain::StoredOAuthToken> {
        unimplemented!("mock OAuth refresh is outside CRUD regression")
    }

    async fn revoke_token(
        &self,
        _tenant_id: &TenantId,
        _provider: inbound_sync_domain::OAuthProvider,
    ) -> errors::Result<()> {
        Ok(())
    }
}

pub fn create_test_client() -> Client {
    Client::new()
}

pub async fn create_organization(
    client: &Client,
    server: &str,
) -> anyhow::Result<String> {
    let org = format!("org-{}", unique_suffix());
    let created = post_json(client, &format!("{server}/v1beta/orgs"),
        json!({"name": "Editorial team", "username": org, "description": "Test organization"}),
        StatusCode::OK,
    ).await?;
    assert_eq!(created["username"], org);
    Ok(org)
}

pub async fn create_database_repo(
    client: &Client,
    server: &str,
    org: &str,
    username: &str,
) -> anyhow::Result<RepoResponse> {
    let request = CreateRepoRequest {
        backend: None,
        database_id: None,
        name: format!("Test {username}"),
        username: username.to_owned(),
        description: Some("Test repository".into()),
        is_public: true,
    };
    let created: RepoResponse = serde_json::from_value(
        post_json(
            client,
            &format!("{server}/v1beta/repos/{org}"),
            serde_json::to_value(&request)?,
            StatusCode::OK,
        )
        .await?,
    )?;
    assert_eq!(created.name, request.name);
    assert_eq!(created.username, request.username);
    assert_eq!(created.description, request.description);
    assert_eq!(created.is_public, request.is_public);
    assert_eq!(created.databases.len(), 1);
    assert!(created.databases[0].starts_with("db_"));
    Ok(created)
}

pub async fn post_json(
    client: &Client,
    url: &str,
    body: Value,
    expected: StatusCode,
) -> anyhow::Result<Value> {
    request_json(client, Method::POST, url, Some(body), expected).await
}

pub async fn put_json(
    client: &Client,
    url: &str,
    body: Value,
    expected: StatusCode,
) -> anyhow::Result<Value> {
    request_json(client, Method::PUT, url, Some(body), expected).await
}

pub async fn get_json(
    client: &Client,
    url: &str,
    expected: StatusCode,
) -> anyhow::Result<Value> {
    request_json(client, Method::GET, url, None, expected).await
}

async fn request_json(
    client: &Client,
    method: Method,
    url: &str,
    body: Option<Value>,
    expected: StatusCode,
) -> anyhow::Result<Value> {
    let text = request_text(client, url, method, body, expected).await?;
    serde_json::from_str(&text).map_err(Into::into)
}

pub async fn delete(
    client: &Client,
    url: &str,
    expected: StatusCode,
) -> anyhow::Result<()> {
    request_text(client, url, Method::DELETE, None, expected).await?;
    Ok(())
}

pub async fn request_text(
    client: &Client,
    url: &str,
    method: Method,
    body: Option<Value>,
    expected: StatusCode,
) -> anyhow::Result<String> {
    let mut request = client
        .request(method, url)
        .header("Authorization", format!("Bearer {TOKEN}"))
        .header("Content-Type", "application/json")
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header("x-user-id", USER_ID);
    if let Some(body) = body {
        request = request.json(&body);
    }

    let response = request.send().await?;
    let status = response.status();
    let text = response.text().await?;
    if status != expected {
        anyhow::bail!(
            "{url} expected status {expected}, got {status}, response was {text}"
        );
    }
    Ok(text)
}

pub fn string_field(value: &Value, field: &str) -> anyhow::Result<String> {
    value
        .get(field)
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .ok_or_else(|| anyhow::anyhow!("missing string field: {field}"))
}

pub fn unique_suffix() -> String {
    format!(
        "{}-{}",
        chrono::Utc::now().timestamp_millis(),
        rand::random::<u32>()
    )
}
