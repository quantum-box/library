use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Instant;

use axum::{
    extract::{Extension, Form, Query},
    http::{
        header::{AUTHORIZATION, LOCATION, WWW_AUTHENTICATE},
        HeaderMap, HeaderValue, StatusCode,
    },
    response::{Html, IntoResponse, Response},
    Json,
};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use hmac::{Hmac, Mac};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tachyon_sdk::auth::{ExecutorAction, MultiTenancyAction, OperatorId};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::app::LibraryApp;
use crate::handler::image::{self, ImageObjectStore};
use crate::handler::library_executor_extractor::{
    CallerAuthApp, LibraryExecutor, LibraryExecutorKind,
};
use crate::sdk_auth::SdkAuthApp;
use crate::usecase::library_client_url::{data_url, share_url};
use crate::usecase::markdown_composer::compose_markdown;
use crate::usecase::markdown_mutation;
use crate::usecase::{
    AddDataInputData, AddPropertyInputData, ChangeRepoUsernameInputData,
    CreateOrganizationInputData, CreateRepoInputData,
    CreateShareLinkInputData, CreateSourceInputData, DeleteDataInputData,
    DeletePropertyInputData, DeleteRepoInputData, DeleteSourceInputData,
    FindSourcesInputData, GetPropertiesInputData, GetSourceInputData,
    LibraryOrg, ListShareLinksInputData, PropertyDataInputData,
    PropertyDataValueInputData, RevokeShareLinkInputData,
    SearchDataInputData, SearchRepoInputData, ShareLinkRepoTarget,
    UpdateDataInputData, UpdateOrganizationInputData,
    UpdatePropertyInputData, UpdateRepoInputData, UpdateSourceInputData,
    UpsertDataInputData, ViewDataInputData, ViewDataListInputData,
    ViewOrgInputData, ViewRepoInputData,
};
use database_manager::domain::{
    Data, Property, PropertyDataValue, PropertyType,
};
use value_object::{LongText, OffsetPage, OffsetPaginator, Text, Url};

mod branches;
mod oauth_resource;
pub(crate) use oauth_resource::Scopes as OAuthScopes;

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MCP_WEBSITE_URL: &str = "https://app.txlibrary.com";
/// Sent to every client on `initialize`, including anonymous ones on
/// `/mcp/public`, so it must not promise tools that need a sign-in.
const MCP_INSTRUCTIONS: &str = "Library stores a team's documents and structured records. \
An organization (org) owns repositories (repo); a repository holds data records, \
each with a Markdown body and typed properties. \
Tools take org and repo as slugs, not display names. \
When signed in, call list_orgs first if the org is unknown, then list_repos or \
search_repos. Call list_properties before writing records. \
search_data matches record names exactly and is not full-text search; use \
list_data to browse. Before updating a record, read it with get_data and pass its \
record_version as expected_record_version. \
Without a sign-in, only public repositories are readable.";
const MCP_DEFAULT_SCOPES: &[&str] = &["openid", "email", "profile"];
type HmacSha256 = Hmac<Sha256>;

static MCP_OAUTH_STORE: Lazy<Mutex<McpOAuthStore>> =
    Lazy::new(|| Mutex::new(McpOAuthStore::default()));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    pub(crate) id: Option<Value>,
    pub(crate) method: String,
    params: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ToolCallParams {
    name: String,
    #[serde(default)]
    arguments: Value,
}

#[derive(Debug, Deserialize)]
struct OrgRepoArgs {
    org: String,
    repo: String,
}

#[derive(Debug, Deserialize)]
struct OrgArgs {
    org: String,
}

#[derive(Debug, Default, Deserialize)]
struct PaginationArgs {
    page: Option<u32>,
    page_size: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct ListReposArgs {
    org: String,
    #[serde(flatten)]
    pagination: PaginationArgs,
}

#[derive(Debug, Deserialize)]
struct RenameRepoArgs {
    org: String,
    repo: String,
    new_username: String,
}

#[derive(Debug, Deserialize)]
struct CreateOrgArgs {
    name: String,
    username: String,
    description: Option<String>,
    website: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateOrgArgs {
    org: String,
    name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    description: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    website: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
struct GetPropertyArgs {
    org: String,
    repo: String,
    property_id: String,
}

#[derive(Debug, Deserialize)]
struct SearchReposArgs {
    org: String,
    query: Option<String>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct CreateRepoArgs {
    org: String,
    name: String,
    username: String,
    is_public: bool,
    description: Option<String>,
    #[serde(default)]
    skip_sample_data: bool,
}

#[derive(Debug, Deserialize)]
struct UpdateRepoArgs {
    org: String,
    repo: String,
    name: Option<String>,
    description: Option<String>,
    is_public: Option<bool>,
    tags: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
struct ListDataArgs {
    org: String,
    repo: String,
    page: Option<u32>,
    page_size: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct SearchDataArgs {
    org: String,
    repo: String,
    query: String,
    page: Option<u32>,
    page_size: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct GetDataArgs {
    org: String,
    repo: String,
    data_id: String,
    #[serde(default)]
    include_relations: bool,
    relations_cursor: Option<String>,
    #[serde(default)]
    include_versions: bool,
    versions_before: Option<String>,
    compare_version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CreateDataArgs {
    org: String,
    repo: String,
    #[serde(default)]
    name: Option<String>,
    /// A Markdown document with YAML frontmatter, in the shape `get_data`
    /// returns.
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    property_data: Vec<CreateDataPropertyArgs>,
}

#[derive(Debug, Deserialize)]
struct CreateDataPropertyArgs {
    property_id: String,
    value: Value,
    #[serde(default)]
    value_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateDataArgs {
    org: String,
    repo: String,
    data_id: String,
    #[serde(default)]
    expected_record_version: Option<String>,
    restore_version: Option<String>,
    #[serde(default)]
    name: Option<String>,
    /// A Markdown document with YAML frontmatter, in the shape `get_data`
    /// returns.
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    property_data: Vec<CreateDataPropertyArgs>,
}

#[derive(Debug, Deserialize)]
struct UpsertDataArgs {
    org: String,
    repo: String,
    data_id: String,
    #[serde(default)]
    name: Option<String>,
    /// A Markdown document with YAML frontmatter, in the shape `get_data`
    /// returns.
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    property_data: Vec<CreateDataPropertyArgs>,
    #[serde(default)]
    append_child_page_block: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct DeleteDataArgs {
    org: String,
    repo: String,
    data_id: String,
}

#[derive(Debug, Deserialize)]
struct CreateShareLinkArgs {
    org: String,
    repo: String,
    data_id: String,
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RevokeShareLinkArgs {
    org: String,
    repo: String,
    share_link_id: String,
}

#[derive(Debug, Deserialize)]
struct CreatePropertyArgs {
    org: String,
    repo: String,
    name: String,
    #[serde(default)]
    display_name: Option<String>,
    property_type: String,
    #[serde(default)]
    meta: Value,
}

#[derive(Debug, Deserialize)]
struct UpdatePropertyArgs {
    org: String,
    repo: String,
    property_id: String,
    name: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    property_type: Option<String>,
    #[serde(default)]
    meta: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct DeletePropertyArgs {
    org: String,
    repo: String,
    property_id: String,
}

#[derive(Debug, Deserialize)]
struct GetSourceArgs {
    org: String,
    repo: String,
    source_id: String,
}

#[derive(Debug, Deserialize)]
struct CreateSourceArgs {
    org: String,
    repo: String,
    name: String,
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateSourceArgs {
    org: String,
    repo: String,
    source_id: String,
    name: Option<String>,
    #[serde(default, deserialize_with = "deserialize_nullable")]
    url: Option<Option<String>>,
}

/// Preserve the difference between an omitted patch field and explicit null.
fn deserialize_nullable<'de, D, T>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
struct UploadImageArgs {
    org: String,
    repo: String,
    /// Base64 image bytes, or a `data:image/...;base64,` URL.
    data: String,
    #[serde(default)]
    content_type: Option<String>,
    #[serde(default)]
    filename: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DeleteSourceArgs {
    org: String,
    repo: String,
    source_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct McpOAuthClientRegistrationRequest {
    redirect_uris: Vec<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
    #[serde(default)]
    grant_types: Vec<String>,
    #[serde(default)]
    response_types: Vec<String>,
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    client_uri: Option<String>,
    #[serde(default)]
    scope: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct McpOAuthAuthorizeQuery {
    response_type: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    resource: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct McpOAuthAuthorizeForm {
    response_type: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    resource: Option<String>,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    /// Set by the authenticator app step, which carries these three instead
    /// of the username and password.
    #[serde(default)]
    mfa_session: Option<String>,
    #[serde(default)]
    mfa_username: Option<String>,
    #[serde(default)]
    mfa_code: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct McpOAuthTokenRequest {
    grant_type: String,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    code_verifier: Option<String>,
    #[serde(default)]
    redirect_uri: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
}

#[derive(Debug, Default)]
struct McpOAuthStore {
    clients: HashMap<String, McpOAuthClient>,
    codes: HashMap<String, McpOAuthCode>,
}

#[derive(Debug, Clone)]
struct McpOAuthClient {
    redirect_uris: Vec<String>,
    token_endpoint_auth_method: String,
    grant_types: Vec<String>,
    response_types: Vec<String>,
}

#[derive(Debug, Clone)]
struct McpOAuthCode {
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    scope: Option<String>,
    access_token: String,
    expires_in: i64,
    created_at: Instant,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CognitoAuthResponse {
    authentication_result: Option<CognitoAuthenticationResult>,
    challenge_name: Option<String>,
    challenge_parameters: Option<HashMap<String, String>>,
    session: Option<String>,
}

/// Where a Cognito sign-in step ended up.
#[derive(Debug)]
enum CognitoSignIn {
    Tokens(CognitoAuthenticationResult),
    /// The password was accepted; the authenticator app's code is next.
    MfaRequired(CognitoMfaChallenge),
}

#[derive(Debug)]
struct CognitoMfaChallenge {
    session: String,
    /// The name Cognito expects the answer under; an email alias is not
    /// always it.
    username: String,
}

#[derive(Debug)]
struct CognitoFailure {
    message: String,
    /// The code was wrong but the challenge session can still be answered.
    code_mismatch: bool,
}

impl From<String> for CognitoFailure {
    fn from(message: String) -> Self {
        Self {
            message,
            code_mismatch: false,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CognitoAuthenticationResult {
    access_token: Option<String>,
    expires_in: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CognitoErrorResponse {
    #[serde(rename = "__type")]
    error_type: Option<String>,
    #[serde(alias = "message", alias = "Message")]
    message: Option<String>,
}

#[derive(Debug, Serialize)]
struct McpDataSummary {
    id: String,
    title: String,
    url: String,
}

#[derive(Debug, Serialize)]
struct McpData {
    id: String,
    title: String,
    markdown: String,
    url: String,
    record_version: String,
    property_data: Vec<McpPropertyData>,
}

#[derive(Debug, Serialize)]
struct McpPropertyData {
    property_id: String,
    value_type: String,
    value: Value,
}

#[derive(Debug, Serialize)]
struct McpRepo {
    id: String,
    databases: Vec<String>,
    org: String,
    username: String,
    name: String,
    is_public: bool,
    description: Option<String>,
    tags: Vec<String>,
}

#[derive(Debug, Serialize)]
struct McpProperty {
    id: String,
    name: String,
    display_name: String,
    property_type: String,
    meta: Option<Value>,
}

#[derive(Debug, Serialize)]
struct McpSource {
    id: String,
    repo_id: String,
    name: String,
    url: Option<String>,
}

#[derive(Debug, Serialize)]
struct McpOrganization {
    id: String,
    username: String,
    name: String,
    description: Option<String>,
    website: Option<String>,
}

/// Largest JSON-RPC request the MCP routes accept. `upload_image` carries a
/// whole image as base64 (4 bytes per 3), plus a little JSON around it; the
/// default 2 MB limit would refuse most screenshots.
pub const MCP_MAX_REQUEST_BYTES: usize =
    image::MAX_IMAGE_BYTES / 3 * 4 + 1024 * 1024;

#[axum::debug_handler]
pub async fn mcp_handler(
    headers: HeaderMap,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    Extension(image_store): Extension<Arc<dyn ImageObjectStore>>,
    Json(request): Json<JsonRpcRequest>,
) -> Response {
    into_http_response(
        dispatch_rpc(&headers, library_app, sdk, image_store, request)
            .await,
    )
}

/// `POST /mcp/public`: read-only access to public repositories, never asking
/// for credentials.
///
/// A client decides from its first `initialize` whether a server uses OAuth,
/// so one URL cannot both advertise OAuth and accept anonymous connections.
/// `/mcp` does the former; this endpoint does the latter. Credentials are
/// ignored, so it can never reveal more than an anonymous caller may read.
pub async fn mcp_public_handler(
    headers: HeaderMap,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    Extension(image_store): Extension<Arc<dyn ImageObjectStore>>,
    Json(request): Json<JsonRpcRequest>,
) -> Response {
    let is_notification = request.id.is_none();
    let response = if request.method == "tools/list" {
        json!({
            "jsonrpc": "2.0",
            "id": request.id,
            "result": public_tools_list(),
        })
    } else if let Some(refusal) =
        public_endpoint_refusal(&headers, &request)
    {
        refusal
    } else {
        crate::sdk_auth::caller_token_scope(
            None,
            handle_rpc(
                library_app,
                McpImages {
                    store: image_store,
                    base_url: image::api_base_url(
                        &headers,
                        std::env::var("LIBRARY_API_BASE_URL").ok(),
                    ),
                },
                McpAuthContext::anonymous(),
                request,
            ),
        )
        .await
    };
    into_http_response(Ok((!is_notification).then_some(response)))
}

/// Tools that work without an identity, and only read.
fn is_public_tool(name: &str) -> bool {
    is_read_tool(name) && !requires_auth_tool(name)
}

fn public_tools_list() -> Value {
    let mut result = tools_list_result(false);
    if let Some(tools) = result["tools"].as_array_mut() {
        tools.retain(|tool| {
            is_public_tool(tool["name"].as_str().unwrap_or_default())
        });
    }
    result
}

/// The answer for a tool `/mcp/public` does not offer. A JSON-RPC error, not
/// a `401`: signing in here would change nothing.
fn public_endpoint_refusal(
    headers: &HeaderMap,
    request: &JsonRpcRequest,
) -> Option<Value> {
    if request.method != "tools/call" {
        return None;
    }
    let name = request.params.as_ref()?.get("name")?.as_str()?;
    if is_public_tool(name) {
        return None;
    }
    Some(json!({
        "jsonrpc": "2.0",
        "id": request.id,
        "error": json_rpc_error(
            -32001,
            format!(
                "{name} is not available on this read-only endpoint. \
                 Connect to {} and sign in.",
                request_alias(headers).unwrap_or_else(mcp_resource_url)
            ),
        ),
    }))
}

fn into_http_response(result: Result<Option<Value>, Response>) -> Response {
    match result {
        // Streamable HTTP acknowledges accepted notifications without a
        // JSON-RPC response body.
        Ok(None) => StatusCode::ACCEPTED.into_response(),
        Ok(Some(response)) => Json(response).into_response(),
        Err(challenge) => challenge,
    }
}

/// Authenticate one JSON-RPC request and run it, independent of the
/// transport that carried it. Both `POST /mcp` and the SSE pair
/// (`GET /sse` + `POST /messages`) go through here, so the two transports
/// cannot drift apart on which tools demand credentials.
///
/// `Ok(None)` means the request was a notification and owes no response.
/// `Err` carries the ready-made `401` challenge.
pub(crate) async fn dispatch_rpc(
    headers: &HeaderMap,
    library_app: Arc<LibraryApp>,
    sdk: Arc<SdkAuthApp>,
    image_store: Arc<dyn ImageObjectStore>,
    request: JsonRpcRequest,
) -> Result<Option<Value>, Response> {
    if should_challenge(headers, &request) {
        return Err(auth_challenge_response(headers));
    }

    let org_hint = request_org_hint(&request);
    let auth = resolve_auth_context(
        headers,
        sdk,
        library_app.clone(),
        org_hint.as_deref(),
    )
    .await;
    if (bearer_token(headers).is_some() || mcp_auth_required())
        && !auth.is_authenticated()
    {
        return Err(auth_challenge_response(headers));
    }
    if request_requires_auth(&request) && auth.executor.is_none() {
        return Err(auth_challenge_response(headers));
    }

    if let Some(scope) = missing_oauth_scope(&auth, &request) {
        return Err(insufficient_scope_response(headers, scope));
    }

    let is_notification = request.id.is_none();
    let was_authenticated = auth.executor.is_some();
    // The SSE transport can supply credentials from its session rather than
    // the POST header. Scope the verified token for every downstream policy
    // evaluation, on both transports.
    let caller_token = auth
        .executor
        .as_ref()
        .and_then(|executor| executor.original_token.clone());
    let response = crate::sdk_auth::caller_token_scope(
        caller_token,
        handle_rpc(
            library_app,
            McpImages {
                store: image_store,
                base_url: image::api_base_url(
                    headers,
                    std::env::var("LIBRARY_API_BASE_URL").ok(),
                ),
            },
            auth,
            request,
        ),
    )
    .await;
    // Public tools can also address private resources. Let a client begin
    // OAuth when an anonymous read reaches a protected resource.
    if !was_authenticated && response["error"]["code"] == -32001 {
        return Err(auth_challenge_response(headers));
    }
    if is_notification {
        return Ok(None);
    }
    Ok(Some(response))
}

/// Whether a stream opened without credentials must be refused. The SSE
/// transport checks this at `GET /sse` so a client learns it needs to
/// authenticate before it holds an open session it can never use.
pub(crate) fn sse_requires_auth(headers: &HeaderMap) -> bool {
    mcp_auth_required() && bearer_token(headers).is_none()
}

pub(crate) fn unauthorized_response(headers: &HeaderMap) -> Response {
    auth_challenge_response(headers)
}

/// Where `upload_image` puts bytes, and the origin its URLs name.
struct McpImages {
    store: Arc<dyn ImageObjectStore>,
    base_url: String,
}

async fn handle_rpc(
    library_app: Arc<LibraryApp>,
    images: McpImages,
    auth: McpAuthContext,
    request: JsonRpcRequest,
) -> Value {
    let id = request.id.clone().unwrap_or(Value::Null);
    let result = match request.method.as_str() {
        "initialize" => Ok(initialize_result()),
        "notifications/initialized" => Ok(json!({})),
        "tools/list" => Ok(scoped_tools_list(&auth)),
        "tools/call" => {
            call_tool(library_app, images, auth, request.params).await
        }
        _ => Err(json_rpc_error(
            -32601,
            format!("Method not found: {}", request.method),
        )),
    };

    match result {
        Ok(result) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }),
        Err(error) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": error,
        }),
    }
}

async fn call_tool(
    library_app: Arc<LibraryApp>,
    images: McpImages,
    auth: McpAuthContext,
    params: Option<Value>,
) -> Result<Value, Value> {
    let params: ToolCallParams = serde_json::from_value(
        params.ok_or_else(|| json_rpc_error(-32602, "Missing params"))?,
    )
    .map_err(|err| json_rpc_error(-32602, err.to_string()))?;

    if let Some(refusal) = auth.refusal(&params.name) {
        return Err(refusal);
    }
    match params.name.as_str() {
        "get_me" => Ok(tool_text_result(get_me(auth)?)),
        "list_orgs" => {
            let args: PaginationArgs = parse_tool_args(params.arguments)?;
            let output = list_orgs(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "list_repos" => {
            let args: ListReposArgs = parse_tool_args(params.arguments)?;
            let output = list_repos(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "rename_repo" => {
            let args: RenameRepoArgs = parse_tool_args(params.arguments)?;
            let output = rename_repo(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "upsert_data" => {
            let args: UpsertDataArgs = parse_tool_args(params.arguments)?;
            let output = upsert_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_share_link" => {
            let args: CreateShareLinkArgs =
                parse_tool_args(params.arguments)?;
            let output = create_share_link(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "list_share_links" => {
            let args: DeleteDataArgs = parse_tool_args(params.arguments)?;
            let output = list_share_links(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "revoke_share_link" => {
            let args: RevokeShareLinkArgs =
                parse_tool_args(params.arguments)?;
            let output = revoke_share_link(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "get_org" => {
            let args: OrgArgs = parse_tool_args(params.arguments)?;
            let output = get_org(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "get_property" => {
            let args: GetPropertyArgs = parse_tool_args(params.arguments)?;
            let output = get_property(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_org" => {
            let args: CreateOrgArgs = parse_tool_args(params.arguments)?;
            let output = create_org(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "update_org" => {
            let args: UpdateOrgArgs = parse_tool_args(params.arguments)?;
            let output = update_org(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "search_repos" => {
            let args: SearchReposArgs = parse_tool_args(params.arguments)?;
            let output = search_repos(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "get_repo" => {
            let args: OrgRepoArgs = parse_tool_args(params.arguments)?;
            let output = get_repo(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "list_data" => {
            let args: ListDataArgs = parse_tool_args(params.arguments)?;
            let output = list_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "search_data" => {
            let args: SearchDataArgs = parse_tool_args(params.arguments)?;
            let output = search_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "get_data" => {
            let args: GetDataArgs = parse_tool_args(params.arguments)?;
            let output = get_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        name @ ("list_record_branches"
        | "get_record_branch"
        | "create_record_branch"
        | "edit_record_branch"
        | "review_record_branch") => {
            let output =
                branches::call(&library_app, auth, name, params.arguments)
                    .await?;
            Ok(tool_text_result(output))
        }
        "list_properties" => {
            let args: OrgRepoArgs = parse_tool_args(params.arguments)?;
            let output = list_properties(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "list_sources" => {
            let args: OrgRepoArgs = parse_tool_args(params.arguments)?;
            let output = list_sources(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "get_source" => {
            let args: GetSourceArgs = parse_tool_args(params.arguments)?;
            let output = get_source(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_repo" => {
            let args: CreateRepoArgs = parse_tool_args(params.arguments)?;
            let output = create_repo(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "update_repo" => {
            let args: UpdateRepoArgs = parse_tool_args(params.arguments)?;
            let output = update_repo(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "delete_repo" => {
            let args: OrgRepoArgs = parse_tool_args(params.arguments)?;
            let output = delete_repo(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_data" => {
            let args: CreateDataArgs = parse_tool_args(params.arguments)?;
            let output = create_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "update_data" => {
            let args: UpdateDataArgs = parse_tool_args(params.arguments)?;
            let output = update_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "delete_data" => {
            let args: DeleteDataArgs = parse_tool_args(params.arguments)?;
            let output = delete_data(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_property" => {
            let args: CreatePropertyArgs =
                parse_tool_args(params.arguments)?;
            let output = create_property(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "update_property" => {
            let args: UpdatePropertyArgs =
                parse_tool_args(params.arguments)?;
            let output = update_property(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "delete_property" => {
            let args: DeletePropertyArgs =
                parse_tool_args(params.arguments)?;
            let output = delete_property(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "create_source" => {
            let args: CreateSourceArgs = parse_tool_args(params.arguments)?;
            let output = create_source(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "update_source" => {
            let args: UpdateSourceArgs = parse_tool_args(params.arguments)?;
            let output = update_source(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "delete_source" => {
            let args: DeleteSourceArgs = parse_tool_args(params.arguments)?;
            let output = delete_source(library_app, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "upload_image" => {
            let args: UploadImageArgs = parse_tool_args(params.arguments)?;
            let output =
                upload_image(library_app, images, auth, args).await?;
            Ok(tool_text_result(output))
        }
        "upload_media" => {
            let args: UploadMediaArgs = parse_tool_args(params.arguments)?;
            let output =
                upload_media(library_app, images, auth, args).await?;
            Ok(tool_text_result(output))
        }
        name => {
            Err(json_rpc_error(-32602, format!("Unknown tool: {name}")))
        }
    }
}

fn get_me(auth: McpAuthContext) -> Result<Value, Value> {
    let executor = require_executor(auth, "get_me")?;
    match executor.inner {
        LibraryExecutorKind::User(user) => Ok(json!({
            "id": user.id(), "type": "user", "name": user.name(),
            "username": user.username(),
        })),
        LibraryExecutorKind::ServiceAccount(account) => Ok(json!({
            "id": account.id(), "type": "service_account", "name": account.name(),
        })),
        LibraryExecutorKind::WorkloadIdentity(identity) => Ok(json!({
            "id": identity.service_account_id, "type": "workload_identity",
            "tenantId": identity.tenant_id,
        })),
        LibraryExecutorKind::None => Err(json_rpc_error(
            -32001,
            "Authentication required for get_me",
        )),
    }
}

async fn member_organizations(
    repository: &dyn crate::domain::OrganizationRepository,
    executor: &LibraryExecutor,
) -> Result<Vec<McpOrganization>, Value> {
    // Enumerate only verified memberships. Never use find_all(): a Tachyon
    // account may belong to other products' tenants as well as Library.
    let tenants: BTreeSet<String> = match &executor.inner {
        LibraryExecutorKind::User(user) => {
            user.tenants().iter().map(ToString::to_string).collect()
        }
        LibraryExecutorKind::ServiceAccount(account) => {
            BTreeSet::from([account.tenant_id().to_string()])
        }
        LibraryExecutorKind::WorkloadIdentity(identity) => {
            BTreeSet::from([identity.tenant_id.to_string()])
        }
        LibraryExecutorKind::None => {
            return Err(json_rpc_error(
                -32001,
                "Authentication required for list_orgs",
            ))
        }
    };
    let mut organizations = Vec::new();
    for tenant in tenants {
        if let Some(organization) = repository
            .get_by_id(&tenant.parse().map_err(invalid_tool_arg)?)
            .await
            .map_err(tool_execution_error)?
        {
            organizations.push(organization_to_mcp(&organization));
        }
    }
    organizations.sort_by(|a, b| {
        a.username.cmp(&b.username).then_with(|| a.id.cmp(&b.id))
    });
    Ok(organizations)
}

fn paginate<T>(
    items: Vec<T>,
    page: OffsetPage,
) -> (Vec<T>, OffsetPaginator) {
    let paginator = OffsetPaginator::new(page, items.len() as u32);
    let items = items
        .into_iter()
        .skip(page.offset() as usize)
        .take(page.items_per_page() as usize)
        .collect();
    (items, paginator)
}

async fn list_orgs(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: PaginationArgs,
) -> Result<Value, Value> {
    let page = OffsetPage::from_options(args.page, args.page_size)
        .map_err(invalid_tool_arg)?;
    let executor = require_executor(auth, "list_orgs")?;
    let mut organizations = member_organizations(
        library_app.organization_repo.as_ref(),
        &executor,
    )
    .await?;
    // A token issued for Library carries at most its client's tenant. List
    // the companies the caller chose for this client or, for a connection
    // from before they were chosen, the memberships Library looks up; of
    // those, the ones whose private repositories the caller may read.
    if let LibraryExecutorKind::User(user) = &executor.inner {
        let listed: BTreeSet<String> =
            organizations.iter().map(|org| org.id.clone()).collect();
        let chosen = executor
            .original_token
            .as_deref()
            .and_then(crate::sdk_auth::chosen_companies);
        let companies = match chosen {
            Some(chosen) => chosen,
            None => library_app
                .org_scopes
                .service_sdk()
                .memberships_as_service(user.id().as_ref())
                .await
                .map_err(tool_execution_error)?,
        };
        let others: Vec<value_object::TenantId> = companies
            .into_iter()
            .filter(|tenant| !listed.contains(&tenant.to_string()))
            .collect();
        let reached =
            crate::usecase::delegated_visibility::organizations_reached(
                library_app.auth_app.as_ref(),
                &library_app.org_scopes,
                library_app.organization_repo.as_ref(),
                &executor,
                others,
            )
            .await
            .map_err(tool_execution_error)?;
        organizations.extend(reached.iter().map(organization_to_mcp));
        organizations.sort_by(|a, b| {
            a.username.cmp(&b.username).then_with(|| a.id.cmp(&b.id))
        });
    }
    let (organizations, paginator) = paginate(organizations, page);
    Ok(json!({ "organizations": organizations, "paginator": paginator }))
}

async fn list_repos(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: ListReposArgs,
) -> Result<Value, Value> {
    let page = OffsetPage::from_options(
        args.pagination.page,
        args.pagination.page_size,
    )
    .map_err(invalid_tool_arg)?;
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let (_, repos) =
        view_org_repos(&library_app, &executor, &library_org, args.org)
            .await?;
    let repos = repos.iter().map(repo_to_mcp).collect();
    let (repos, paginator) = paginate(repos, page);
    Ok(json!({ "repos": repos, "paginator": paginator }))
}

async fn rename_repo(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: RenameRepoArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "rename_repo")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let repo = library_app
        .change_repo_username
        .execute(ChangeRepoUsernameInputData {
            executor: &executor,
            multi_tenancy: &library_org,
            org_username: args.org,
            old_repo_username: args.repo,
            new_repo_username: args.new_username,
        })
        .await
        .map_err(tool_execution_error)?;
    Ok(json!({ "repo": repo_to_mcp(&repo) }))
}

async fn upsert_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpsertDataArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "upsert_data")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let write = data_write_input(
        &library_app,
        &executor,
        &library_org,
        DataWriteRequest {
            org: &args.org,
            repo: &args.repo,
            name: args.name,
            markdown: args.markdown,
            property_args: args.property_data,
        },
    )
    .await?;
    let (data, properties, outcome) = library_app
        .upsert_data
        .execute(UpsertDataInputData {
            executor: &executor,
            multi_tenancy: &library_org,
            actor: executor.get_id(),
            org_username: &args.org,
            repo_username: &args.repo,
            data_id: &args.data_id,
            data_name: &write.name,
            property_data: write.property_data,
            append_child_page_block: args
                .append_child_page_block
                .unwrap_or(true),
        })
        .await
        .map_err(tool_execution_error)?;
    let outcome = match outcome {
        database_manager::usecase::UpsertOutcome::Created => "created",
        database_manager::usecase::UpsertOutcome::Updated => "updated",
    };
    let data = data_to_mcp(&data, &properties, &args.org, &args.repo);
    let url = data.url.clone();
    Ok(json!({
        "data": data,
        "url": url,
        "outcome": outcome,
        "warnings": write.warnings,
    }))
}

/// The one place a share token is ever visible.
///
/// library-api stores only its SHA-256, so a caller that loses this
/// response cannot recover the link -- it has to mint another and revoke
/// this one.
async fn create_share_link(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreateShareLinkArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "create_share_link")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let created = library_app
        .share_links
        .create(&CreateShareLinkInputData {
            target: ShareLinkRepoTarget {
                executor: &executor,
                multi_tenancy: &library_org,
                org_username: &args.org,
                repo_username: &args.repo,
            },
            data_id: &args.data_id,
            name: args.name.as_deref(),
        })
        .await
        .map_err(tool_execution_error)?;

    let token = created.token.as_str();
    Ok(json!({
        "share_link": share_link_to_mcp(&created.link),
        "url": share_url(token),
        "token": token,
    }))
}

async fn list_share_links(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: DeleteDataArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "list_share_links")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let links = library_app
        .share_links
        .list(&ListShareLinksInputData {
            target: ShareLinkRepoTarget {
                executor: &executor,
                multi_tenancy: &library_org,
                org_username: &args.org,
                repo_username: &args.repo,
            },
            data_id: &args.data_id,
        })
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({
        "share_links": links.iter().map(share_link_to_mcp).collect::<Vec<_>>(),
    }))
}

async fn revoke_share_link(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: RevokeShareLinkArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "revoke_share_link")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let link = library_app
        .share_links
        .revoke(&RevokeShareLinkInputData {
            target: ShareLinkRepoTarget {
                executor: &executor,
                multi_tenancy: &library_org,
                org_username: &args.org,
                repo_username: &args.repo,
            },
            share_link_id: &args.share_link_id,
        })
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "share_link": share_link_to_mcp(&link) }))
}

/// A link without its secret -- the shape every response but the create
/// one can carry.
fn share_link_to_mcp(link: &crate::domain::ShareLink) -> Value {
    json!({
        "id": link.id().to_string(),
        "name": link.name().as_ref().map(|name| name.to_string()),
        "data_id": link.data_id(),
        "created_at": link.created_at().to_rfc3339(),
        "revoked_at": link.revoked_at().map(|at| at.to_rfc3339()),
        "active": !link.is_revoked(),
    })
}

async fn list_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: ListDataArgs,
) -> Result<Value, Value> {
    OffsetPage::from_options(args.page, args.page_size)
        .map_err(invalid_tool_arg)?;
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = ViewDataListInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org.clone(),
        repo_username: args.repo.clone(),
        page: Some(args.page.unwrap_or(1)),
        page_size: Some(args.page_size.unwrap_or(20)),
    };

    let (data_list, _properties, paginator) = library_app
        .view_data_list
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;

    let data_list = data_list
        .iter()
        .map(|data| McpDataSummary {
            id: data.id().to_string(),
            title: data.name().to_string(),
            url: data_url(&args.org, &args.repo, data.id().as_str()),
        })
        .collect::<Vec<_>>();

    Ok(json!({
        "data": data_list,
        "paginator": paginator,
    }))
}

/// An organization and the repositories the caller may see in it: what the
/// organization view shows, plus the private ones a read of each would
/// allow when the token carries no membership of the organization.
async fn view_org_repos(
    library_app: &LibraryApp,
    executor: &LibraryExecutor,
    library_org: &LibraryOrg,
    org: String,
) -> Result<(crate::domain::Organization, Vec<crate::domain::Repo>), Value>
{
    let output = library_app
        .view_org
        .execute(&ViewOrgInputData {
            executor,
            multi_tenancy: library_org,
            organization_username: org,
        })
        .await
        .map_err(tool_execution_error)?;
    let organization_id = output.organization.id().clone();
    let repos =
        crate::usecase::delegated_visibility::with_readable_private_repos(
            library_app.auth_app.as_ref(),
            executor,
            library_org,
            &organization_id,
            output.repos,
            || library_app.repo_repo.find_all(&organization_id),
        )
        .await
        .map_err(tool_execution_error)?;
    Ok((output.organization, repos))
}

async fn get_org(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: OrgArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let (organization, repos) =
        view_org_repos(&library_app, &executor, &library_org, args.org)
            .await?;
    let repos = repos.iter().map(repo_to_mcp).collect::<Vec<_>>();

    Ok(json!({
        "organization": organization_to_mcp(&organization),
        "repos": repos,
    }))
}

async fn create_org(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreateOrgArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "create_org")?;
    // A new organization has no tenancy of its own yet, so it is created
    // against the Library platform tenant the same way `POST /v1beta/orgs`
    // does.
    let multi_tenancy = tachyon_sdk::auth::MultiTenancy::new_platform(
        crate::LIBRARY_TENANT.clone(),
    );
    let input = CreateOrganizationInputData {
        executor: &executor,
        multi_tenancy: &multi_tenancy,
        name: args.name,
        username: args.username,
        description: args.description,
        website: args.website,
        personal_owner_user_id: None,
    };
    let organization = library_app
        .create_organization
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "organization": organization_to_mcp(&organization) }))
}

async fn update_org(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpdateOrgArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "update_org")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let current = library_app
        .organization_repo
        .get_by_username(&args.org.parse().map_err(invalid_tool_arg)?)
        .await
        .map_err(tool_execution_error)?
        .ok_or_else(|| json_rpc_error(-32000, "Organization not found"))?;
    let input = UpdateOrganizationInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        username: args.org,
        name: args.name.unwrap_or_else(|| current.name().to_string()),
        description: args.description.unwrap_or_else(|| {
            current.description().as_ref().map(ToString::to_string)
        }),
        website: args.website.unwrap_or_else(|| {
            current.website().as_ref().map(ToString::to_string)
        }),
    };
    let output = library_app
        .update_organization
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({
        "organization": organization_to_mcp(&output.organization),
    }))
}

async fn get_property(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: GetPropertyArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = GetPropertiesInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
    };
    let properties = library_app
        .get_properties
        .execute(input)
        .await
        .map_err(tool_execution_error)?;
    let property = properties
        .iter()
        .find(|property| *property.id() == args.property_id)
        .ok_or_else(|| {
            json_rpc_error(
                -32000,
                format!("Property not found: {}", args.property_id),
            )
        })?;

    Ok(json!({ "property": property_to_mcp(property) }))
}

async fn search_repos(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: SearchReposArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    if args.limit.is_some_and(|limit| !(1..=100).contains(&limit)) {
        return Err(invalid_tool_arg("limit must be between 1 and 100"));
    }
    let input = SearchRepoInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: Some(args.org),
        name: args.query,
        limit: Some(args.limit.unwrap_or(20)),
    };
    let repos = library_app
        .search_repo
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;
    let repos = repos.iter().map(repo_to_mcp).collect::<Vec<_>>();

    Ok(json!({ "repos": repos }))
}

async fn get_repo(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: OrgRepoArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = ViewRepoInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        organization_username: args.org,
        repo_username: args.repo,
    };
    let output = library_app
        .view_repo
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "repo": repo_to_mcp(&output.repo) }))
}

async fn search_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: SearchDataArgs,
) -> Result<Value, Value> {
    OffsetPage::from_options(args.page, args.page_size)
        .map_err(invalid_tool_arg)?;
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = SearchDataInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: &args.org,
        repo_username: &args.repo,
        name: &args.query,
        page: Some(args.page.unwrap_or(1)),
        page_size: Some(args.page_size.unwrap_or(20)),
    };

    let (data_list, _properties, paginator) = library_app
        .search_data
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;

    let data_list = data_list
        .iter()
        .map(|data| McpDataSummary {
            id: data.id().to_string(),
            title: data.name().to_string(),
            url: data_url(&args.org, &args.repo, data.id().as_str()),
        })
        .collect::<Vec<_>>();

    Ok(json!({
        "data": data_list,
        "paginator": paginator,
    }))
}

async fn get_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: GetDataArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = ViewDataInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org.clone(),
        repo_username: args.repo.clone(),
        data_id: args.data_id,
    };

    let (data, properties) = library_app
        .view_data
        .execute(&input)
        .await
        .map_err(tool_execution_error)?;
    let mut output = json!({ "data": data_to_mcp(&data, &properties, &args.org, &args.repo) });
    if args.include_relations || args.relations_cursor.is_some() {
        let caller = auth.caller_auth.as_ref().map(CallerAuthApp::auth_app);
        let links = library_app
            .view_data
            .relations(
                &input,
                caller.as_deref(),
                args.relations_cursor.as_deref(),
                false,
            )
            .await
            .map_err(tool_execution_error)?;
        if links.record_version != data.record_version().to_string() {
            return Err(json_rpc_error(
                -32000,
                "Record changed, retry get_data",
            ));
        }
        output["relations"] = json!(links);
    }
    if args.include_versions
        || args.versions_before.is_some()
        || args.compare_version.is_some()
    {
        let caller = auth
            .caller_auth
            .as_ref()
            .ok_or_else(|| {
                json_rpc_error(
                    -32001,
                    "Record history requires authentication",
                )
            })?
            .auth_app();
        if args.include_versions || args.versions_before.is_some() {
            let before = args
                .versions_before
                .as_deref()
                .map(crate::usecase::parse_record_version)
                .transpose()
                .map_err(tool_execution_error)?;
            let page = library_app
                .view_data
                .versions(&input, caller.as_ref(), before)
                .await
                .map_err(tool_execution_error)?;
            if page.current.version != *data.record_version() {
                return Err(json_rpc_error(
                    -32000,
                    "Record changed, retry get_data",
                ));
            }
            output["versions"] =
                json!(super::record_context::RecordVersions::from(page));
        }
        if let Some(version) = args.compare_version {
            let comparison = library_app
                .view_data
                .compare_version(
                    &input,
                    caller.as_ref(),
                    crate::usecase::parse_record_version(&version)
                        .map_err(tool_execution_error)?,
                )
                .await
                .map_err(tool_execution_error)?;
            if comparison.scope.data.record_version()
                != data.record_version()
            {
                return Err(json_rpc_error(
                    -32000,
                    "Record changed, retry get_data",
                ));
            }
            output["comparison"] = json!(
                super::record_context::RecordVersionDetail::try_from(
                    comparison
                )
                .map_err(tool_execution_error)?
            );
        }
    }
    Ok(output)
}

async fn list_properties(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: OrgRepoArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = GetPropertiesInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
    };
    let properties = library_app
        .get_properties
        .execute(input)
        .await
        .map_err(tool_execution_error)?;
    let properties =
        properties.iter().map(property_to_mcp).collect::<Vec<_>>();

    Ok(json!({ "properties": properties }))
}

async fn list_sources(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: OrgRepoArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let repo = library_app
        .view_repo
        .execute(&ViewRepoInputData {
            executor: &executor,
            multi_tenancy: &library_org,
            organization_username: args.org.clone(),
            repo_username: args.repo.clone(),
        })
        .await
        .map_err(tool_execution_error)?
        .repo;
    let input = FindSourcesInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        repo_id: repo.id(),
        org_username: args.org,
        repo_username: args.repo,
    };
    let sources = library_app
        .find_sources
        .execute(input)
        .await
        .map_err(tool_execution_error)?;
    let sources = sources.iter().map(source_to_mcp).collect::<Vec<_>>();

    Ok(json!({ "sources": sources }))
}

async fn get_source(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: GetSourceArgs,
) -> Result<Value, Value> {
    let executor = read_executor(&auth);
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let source_id = args.source_id.parse().map_err(invalid_tool_arg)?;
    let input = GetSourceInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        source_id: &source_id,
        org_username: args.org,
        repo_username: args.repo,
    };
    let source = library_app
        .get_source
        .execute(input)
        .await
        .map_err(tool_execution_error)?
        .ok_or_else(|| json_rpc_error(-32004, "source not found"))?;

    Ok(json!({ "source": source_to_mcp(&source) }))
}

async fn create_repo(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreateRepoArgs,
) -> Result<Value, Value> {
    let caller_auth = auth
        .caller_auth
        .as_ref()
        .ok_or_else(|| {
            json_rpc_error(
                -32001,
                "Authentication required for create_repo",
            )
        })?
        .auth_app();
    let executor = require_executor(auth, "create_repo")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = CreateRepoInputData {
        auth: caller_auth,
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_name: args.name,
        repo_username: args.username,
        user_id: executor.get_id().to_string(),
        is_public: args.is_public,
        description: args.description,
        database_id: None,
        skip_sample_data: args.skip_sample_data,
        backend: Default::default(),
    };
    let repo = library_app
        .create_repo
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "repo": repo_to_mcp(&repo) }))
}

async fn update_repo(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpdateRepoArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "update_repo")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let name = parse_optional::<Text>(args.name)?;
    let description = parse_optional::<LongText>(args.description)?;
    let tags = args
        .tags
        .map(|tags| {
            tags.into_iter()
                .map(|tag| tag.parse::<Text>().map_err(invalid_tool_arg))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let input = UpdateRepoInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
        name,
        description,
        is_public: args.is_public,
        tags,
        public_docs_navigation_property_id: None,
    };
    let repo = library_app
        .update_repo
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "repo": repo_to_mcp(&repo) }))
}

async fn delete_repo(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: OrgRepoArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "delete_repo")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = DeleteRepoInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
    };
    library_app
        .delete_repo
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "deleted": true }))
}

async fn create_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreateDataArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "create_data")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let write = data_write_input(
        &library_app,
        &executor,
        &library_org,
        DataWriteRequest {
            org: &args.org,
            repo: &args.repo,
            name: args.name,
            markdown: args.markdown,
            property_args: args.property_data,
        },
    )
    .await?;

    let input = AddDataInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        actor: executor.get_id(),
        org_username: &args.org,
        repo_username: &args.repo,
        data_name: &write.name,
        property_data: write.property_data,
    };

    let (data, properties) = library_app
        .save_data
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    updated_data_response(
        &data,
        &properties,
        &args.org,
        &args.repo,
        write.warnings,
    )
}

async fn update_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpdateDataArgs,
) -> Result<Value, Value> {
    let caller_auth = auth.caller_auth.clone();
    let executor = require_executor(auth, "update_data")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    if let Some(version) = args.restore_version {
        if args.name.is_some()
            || args.markdown.is_some()
            || !args.property_data.is_empty()
        {
            return Err(invalid_tool_arg(
                "restore_version cannot be combined with new values",
            ));
        }
        let expected =
            args.expected_record_version.as_deref().ok_or_else(|| {
                invalid_tool_arg(
                    "restore_version requires expected_record_version",
                )
            })?;
        let caller = caller_auth
            .ok_or_else(|| {
                json_rpc_error(-32001, "Restore requires authentication")
            })?
            .auth_app();
        let (data, properties) = super::record_context::restore(
            &library_app,
            &ViewDataInputData {
                executor: &executor,
                multi_tenancy: &library_org,
                org_username: args.org.clone(),
                repo_username: args.repo.clone(),
                data_id: args.data_id,
            },
            caller.as_ref(),
            &version,
            expected,
        )
        .await
        .map_err(tool_execution_error)?;
        return updated_data_response(
            &data,
            &properties,
            &args.org,
            &args.repo,
            vec![],
        );
    }
    let write = data_write_input(
        &library_app,
        &executor,
        &library_org,
        DataWriteRequest {
            org: &args.org,
            repo: &args.repo,
            name: args.name,
            markdown: args.markdown,
            property_args: args.property_data,
        },
    )
    .await?;
    let input = UpdateDataInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        actor: executor.get_id(),
        org_username: &args.org,
        repo_username: &args.repo,
        data_id: &args.data_id,
        edit: crate::usecase::DataEdit::Patch {
            name: &write.name,
            property_data: write.property_data,
            expected_version: args
                .expected_record_version
                .as_deref()
                .map(crate::usecase::parse_record_version)
                .transpose()
                .map_err(tool_execution_error)?,
        },
    };
    let (data, properties) = library_app
        .update_data
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    updated_data_response(
        &data,
        &properties,
        &args.org,
        &args.repo,
        write.warnings,
    )
}

fn updated_data_response(
    data: &Data,
    properties: &[Property],
    org: &str,
    repo: &str,
    warnings: Vec<Value>,
) -> Result<Value, Value> {
    let data = data_to_mcp(data, properties, org, repo);
    let url = data.url.clone();
    let mut response = serde_json::to_value(data)
        .map_err(|err| json_rpc_error(-32603, err.to_string()))?;
    response["property_count"] = json!(properties.len());
    Ok(json!({ "data": response, "url": url, "warnings": warnings }))
}

async fn delete_data(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: DeleteDataArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "delete_data")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = DeleteDataInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        actor: executor.get_id().to_string(),
        org_username: args.org,
        repo_username: args.repo,
        data_id: args.data_id,
    };
    library_app
        .delete_data
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "deleted": true }))
}

async fn create_property(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreatePropertyArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "create_property")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let property_type =
        if args.property_type.trim().eq_ignore_ascii_case("parent") {
            if !args.meta.is_null() {
                return Err(invalid_tool_arg(
                    "a Parent Property always targets its own repository",
                ));
            }
            crate::usecase::AddPropertyType::Parent
        } else {
            property_type_from_value(&args.property_type, args.meta)?.into()
        };
    let input = AddPropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
        property_display_name: args.display_name,
        property_name: args.name,
        property_type,
    };
    let property = library_app
        .add_property
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "property": property_to_mcp(&property) }))
}

async fn update_property(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpdatePropertyArgs,
) -> Result<Value, Value> {
    if args.name.is_none()
        && args.display_name.is_none()
        && args.property_type.is_none()
        && args.meta.is_none()
    {
        return Err(invalid_tool_arg(
            "provide a Property key, display name, type, or meta to update",
        ));
    }
    let executor = require_executor(auth, "update_property")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let property_type = args
        .property_type
        .as_deref()
        .map(|typ| {
            property_type_from_value(
                typ,
                args.meta.clone().unwrap_or(Value::Null),
            )
        })
        .transpose()?;
    let meta_json = args
        .meta
        .map(|meta| {
            if meta.is_null() {
                Ok(None)
            } else {
                serde_json::to_string(&meta)
                    .map(Some)
                    .map_err(invalid_tool_arg)
            }
        })
        .transpose()?;
    let input = UpdatePropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
        property_id: args.property_id,
        property_name: args.name,
        property_display_name: args.display_name,
        property_type: property_type.as_ref(),
        meta_json,
    };
    let property = library_app
        .update_property
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "property": property_to_mcp(&property) }))
}

async fn delete_property(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: DeletePropertyArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "delete_property")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let input = DeletePropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
        property_id: args.property_id,
    };
    let property = library_app
        .delete_property
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "deleted": true, "property": property_to_mcp(&property) }))
}

async fn create_source(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: CreateSourceArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "create_source")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let name = args.name.parse::<Text>().map_err(invalid_tool_arg)?;
    let url = parse_optional::<Url>(args.url)?;
    let input = CreateSourceInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: args.org,
        repo_username: args.repo,
        name: &name,
        url,
    };
    let source = library_app
        .create_source
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "source": source_to_mcp(&source) }))
}

async fn update_source(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: UpdateSourceArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "update_source")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let source_id = args.source_id.parse().map_err(invalid_tool_arg)?;
    let name = parse_optional::<Text>(args.name)?;
    let url = args
        .url
        .map(|value| match value {
            Some(value) => {
                value.parse::<Url>().map(Some).map_err(invalid_tool_arg)
            }
            None => Ok(None),
        })
        .transpose()?;
    let input = UpdateSourceInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        source_id: &source_id,
        org_username: args.org,
        repo_username: args.repo,
        name,
        url,
    };
    let source = library_app
        .update_source
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "source": source_to_mcp(&source) }))
}

async fn delete_source(
    library_app: Arc<LibraryApp>,
    auth: McpAuthContext,
    args: DeleteSourceArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "delete_source")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let source_id = args.source_id.parse().map_err(invalid_tool_arg)?;
    let input = DeleteSourceInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        source_id: &source_id,
        org_username: args.org,
        repo_username: args.repo,
    };
    library_app
        .delete_source
        .execute(input)
        .await
        .map_err(tool_execution_error)?;

    Ok(json!({ "deleted": true }))
}

async fn upload_image(
    library_app: Arc<LibraryApp>,
    images: McpImages,
    auth: McpAuthContext,
    args: UploadImageArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "upload_image")?;
    let (data_url_type, bytes) = decode_image_data(&args.data)?;
    let declared_type = args
        .content_type
        .as_deref()
        .or(data_url_type.as_deref())
        .unwrap_or_default();
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let id = image::store_image(image::StoreImageInput {
        library_app: &library_app,
        image_store: images.store.as_ref(),
        executor: &executor,
        library_org: &library_org,
        org: &args.org,
        repo: &args.repo,
        declared_type,
        filename: args.filename.as_deref(),
        captions_for: None,
        allow_media: false,
        bytes: bytes.into(),
    })
    .await
    .map_err(tool_execution_error)?;

    let url =
        image::image_url(&images.base_url, &args.org, &args.repo, &id);
    Ok(json!({
        "id": id,
        "url": url,
        "markdown": format!("![]({url})"),
    }))
}

#[derive(Debug, Deserialize)]
struct UploadMediaArgs {
    org: String,
    repo: String,
    source_url: String,
    content_type: Option<String>,
    captions_for: Option<String>,
}

async fn upload_media(
    library_app: Arc<LibraryApp>,
    images: McpImages,
    auth: McpAuthContext,
    args: UploadMediaArgs,
) -> Result<Value, Value> {
    let executor = require_executor(auth, "upload_media")?;
    let library_org = resolve_library_org(&library_app, &args.org)
        .await
        .map_err(tool_execution_error)?;
    let fetched = image::fetch_media(&args.source_url)
        .await
        .map_err(tool_execution_error)?;
    let declared_type = args
        .content_type
        .as_deref()
        .or(fetched.content_type.as_deref())
        .unwrap_or_default();
    let id = image::store_image(image::StoreImageInput {
        library_app: &library_app,
        image_store: images.store.as_ref(),
        executor: &executor,
        library_org: &library_org,
        org: &args.org,
        repo: &args.repo,
        declared_type,
        filename: fetched.filename.as_deref(),
        captions_for: args.captions_for.as_deref(),
        allow_media: true,
        bytes: fetched.bytes,
    })
    .await
    .map_err(tool_execution_error)?;

    let url =
        image::image_url(&images.base_url, &args.org, &args.repo, &id);
    Ok(json!({ "id": id, "url": url }))
}

/// Reads `upload_image`'s `data`: plain base64, or a `data:` URL whose
/// media type is returned so the caller need not repeat it.
fn decode_image_data(
    data: &str,
) -> Result<(Option<String>, Vec<u8>), Value> {
    let (media_type, payload) = match data.strip_prefix("data:") {
        Some(rest) => {
            let (meta, payload) =
                rest.split_once(',').ok_or_else(|| {
                    invalid_tool_arg(
                        "data URL has no comma before its payload",
                    )
                })?;
            let media_type =
                meta.strip_suffix(";base64").ok_or_else(|| {
                    invalid_tool_arg("data URL must be base64-encoded")
                })?;
            (Some(media_type.to_string()), payload)
        }
        None => (None, data),
    };
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let bytes = STANDARD.decode(compact.as_bytes()).map_err(|err| {
        invalid_tool_arg(format!("data is not base64: {err}"))
    })?;
    Ok((media_type, bytes))
}

fn read_executor(auth: &McpAuthContext) -> LibraryExecutor {
    auth.executor.clone().unwrap_or_else(anonymous_executor)
}

fn require_executor(
    auth: McpAuthContext,
    tool_name: &str,
) -> Result<LibraryExecutor, Value> {
    auth.executor.ok_or_else(|| {
        json_rpc_error(
            -32001,
            format!("Authentication required for {tool_name}"),
        )
    })
}

/// What a caller asked a data write to store, before the repository's
/// properties have had a say.
struct DataWriteRequest<'a> {
    org: &'a str,
    repo: &'a str,
    name: Option<String>,
    markdown: Option<String>,
    property_args: Vec<CreateDataPropertyArgs>,
}

/// A data write's record name and property values, once any Markdown
/// document has been read against the repository's properties.
struct DataWriteInput {
    name: String,
    property_data: Vec<PropertyDataInputData>,
    warnings: Vec<Value>,
}

/// Resolve what a `create_data` / `update_data` / `upsert_data` call writes.
///
/// With `markdown`, frontmatter keys name properties and the body goes to
/// the record's body property -- the shape `get_data` returns, so a record
/// can be fetched, edited and written back. A key naming no property is
/// reported in `warnings` and skipped rather than failing the write.
/// Explicit `property_data` still wins, so one value can be corrected in
/// the same call that posts a document.
async fn data_write_input(
    library_app: &LibraryApp,
    executor: &LibraryExecutor,
    library_org: &LibraryOrg,
    request: DataWriteRequest<'_>,
) -> Result<DataWriteInput, Value> {
    let mut property_data = Vec::new();
    let mut warnings = Vec::new();
    let mut title = None;

    if let Some(markdown) = request.markdown {
        let properties = library_app
            .get_properties
            .execute(GetPropertiesInputData {
                executor,
                multi_tenancy: library_org,
                org_username: request.org.to_string(),
                repo_username: request.repo.to_string(),
            })
            .await
            .map_err(tool_execution_error)?;
        let mutation = markdown_mutation::read_markdown_mutation(
            &markdown,
            &properties,
        )
        .map_err(tool_execution_error)?;
        title = mutation.title;
        property_data = mutation.property_data;
        warnings = mutation
            .warnings
            .into_iter()
            .map(|warning| {
                json!({ "key": warning.key, "reason": warning.reason })
            })
            .collect();
    }

    for property in property_data_from_args(request.property_args)? {
        property_data.retain(|existing| {
            existing.property_id != property.property_id
        });
        property_data.push(property);
    }

    let name = request.name.or(title).ok_or_else(|| {
        json_rpc_error(
            -32602,
            "name is required unless markdown frontmatter carries a title",
        )
    })?;

    Ok(DataWriteInput {
        name,
        property_data,
        warnings,
    })
}

fn property_data_from_args(
    properties: Vec<CreateDataPropertyArgs>,
) -> Result<Vec<PropertyDataInputData>, Value> {
    properties
        .into_iter()
        .map(|property| {
            Ok(PropertyDataInputData {
                property_id: property.property_id,
                value: property_data_value(
                    property.value,
                    property.value_type.as_deref(),
                )?,
            })
        })
        .collect()
}

fn property_data_value(
    value: Value,
    value_type: Option<&str>,
) -> Result<PropertyDataValueInputData, Value> {
    let as_string = |value: Value| -> Result<String, Value> {
        match value {
            Value::String(value) => Ok(value),
            Value::Null => Ok(String::new()),
            value => Ok(value.to_string()),
        }
    };
    match value_type.unwrap_or("string") {
        "decimal" => {
            if !value.is_string() && !value.is_null() {
                return Err(invalid_tool_arg("decimal must be a string"));
            }
            Ok(PropertyDataValueInputData::Decimal(as_string(value)?))
        }
        "quantity" => {
            Ok(PropertyDataValueInputData::Quantity(value.to_string()))
        }
        "formula" | "rollup" => {
            Err(invalid_tool_arg("computed properties are read-only"))
        }
        "integer" => {
            Ok(PropertyDataValueInputData::Integer(as_string(value)?))
        }
        "html" => Ok(PropertyDataValueInputData::Html(as_string(value)?)),
        "markdown" => {
            Ok(PropertyDataValueInputData::Markdown(as_string(value)?))
        }
        "rich_text" => {
            Ok(PropertyDataValueInputData::RichText(as_string(value)?))
        }
        "relation" => {
            let values =
                serde_json::from_value::<Vec<String>>(if value.is_null() {
                    json!([])
                } else {
                    value
                })
                .map_err(invalid_tool_arg)?;
            Ok(PropertyDataValueInputData::Relation(values))
        }
        "select" => {
            Ok(PropertyDataValueInputData::Select(as_string(value)?))
        }
        "multi_select" => {
            let values =
                serde_json::from_value::<Vec<String>>(if value.is_null() {
                    json!([])
                } else {
                    value
                })
                .map_err(invalid_tool_arg)?;
            Ok(PropertyDataValueInputData::MultiSelect(values))
        }
        "boolean" => {
            if value.is_null() {
                return Ok(PropertyDataValueInputData::String(
                    String::new(),
                ));
            }
            let flag = match &value {
                Value::Bool(flag) => *flag,
                Value::String(text) => match text.trim() {
                    "true" => true,
                    "false" => false,
                    _ => {
                        return Err(json_rpc_error(
                            -32602,
                            "boolean value must be true or false",
                        ));
                    }
                },
                _ => {
                    return Err(json_rpc_error(
                        -32602,
                        "boolean value must be true or false",
                    ));
                }
            };
            Ok(PropertyDataValueInputData::Boolean(flag))
        }
        "date" => Ok(PropertyDataValueInputData::Date(as_string(value)?)),
        "image" => Ok(PropertyDataValueInputData::Image(as_string(value)?)),
        "location" => {
            let location: value_object::Location =
                serde_json::from_value(value).map_err(invalid_tool_arg)?;
            let location = value_object::Location::new(
                location.latitude(),
                location.longitude(),
            )
            .map_err(invalid_tool_arg)?;
            Ok(PropertyDataValueInputData::Location(location))
        }
        "member" => {
            if !value.is_string() && !value.is_null() {
                return Err(invalid_tool_arg("member must be a user ID"));
            }
            Ok(PropertyDataValueInputData::Member(as_string(value)?))
        }
        "string" | "id" => {
            Ok(PropertyDataValueInputData::String(as_string(value)?))
        }
        other => Err(json_rpc_error(
            -32602,
            format!("Unsupported property value_type: {other}"),
        )),
    }
}

fn data_to_mcp(
    data: &Data,
    properties: &[Property],
    org: &str,
    repo: &str,
) -> McpData {
    let property_data = data
        .property_data()
        .iter()
        .map(|property| {
            let (value_type, value) = match property.value() {
                Some(value) => property_value_to_mcp(value),
                None => (
                    properties
                        .iter()
                        .find(|p| p.id() == property.property_id())
                        .map(|p| {
                            p.property_type()
                                .to_string()
                                .to_ascii_lowercase()
                        })
                        .unwrap_or_else(|| "unknown".to_string()),
                    Value::Null,
                ),
            };
            McpPropertyData {
                property_id: property.property_id().to_string(),
                value_type,
                value,
            }
        })
        .collect();
    McpData {
        id: data.id().to_string(),
        title: data.name().to_string(),
        markdown: compose_markdown(data, properties),
        url: data_url(org, repo, data.id().as_str()),
        record_version: data.record_version().to_string(),
        property_data,
    }
}

fn property_value_to_mcp(value: &PropertyDataValue) -> (String, Value) {
    let payload = match value {
        PropertyDataValue::String(v)
        | PropertyDataValue::Html(v)
        | PropertyDataValue::Markdown(v)
        | PropertyDataValue::Id(v)
        | PropertyDataValue::Date(v)
        | PropertyDataValue::Image(v)
        | PropertyDataValue::Decimal(v) => json!(v),
        PropertyDataValue::Integer(v) => json!(v),
        PropertyDataValue::Relation(_, ids) => {
            json!(ids.iter().map(ToString::to_string).collect::<Vec<_>>())
        }
        PropertyDataValue::Location(v) => json!(v),
        PropertyDataValue::Select(v) => json!(v.to_string()),
        PropertyDataValue::MultiSelect(v) => {
            json!(v.iter().map(ToString::to_string).collect::<Vec<_>>())
        }
        PropertyDataValue::RichText(v) => v.clone(),
        PropertyDataValue::Boolean(v) => json!(v),
        PropertyDataValue::Member(v) => json!(v),
        PropertyDataValue::Quantity(v) => json!(v),
        PropertyDataValue::Formula(v) | PropertyDataValue::Rollup(v) => {
            json!(v)
        }
    };
    (value.kind().key().to_owned(), payload)
}

fn property_type_from_value(
    typ: &str,
    meta: Value,
) -> Result<PropertyType, Value> {
    let typ = typ.trim().replace('-', "_").to_ascii_uppercase();
    PropertyType::from_input(&typ, meta).map_err(tool_execution_error)
}

fn parse_optional<T>(value: Option<String>) -> Result<Option<T>, Value>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    value
        .map(|value| value.parse::<T>().map_err(invalid_tool_arg))
        .transpose()
}

fn repo_to_mcp(repo: &crate::domain::Repo) -> McpRepo {
    McpRepo {
        id: repo.id().to_string(),
        databases: repo
            .databases()
            .iter()
            .map(ToString::to_string)
            .collect(),
        org: repo.org_username().to_string(),
        username: repo.username().to_string(),
        name: repo.name().to_string(),
        is_public: *repo.is_public(),
        description: repo.description().as_ref().map(ToString::to_string),
        tags: repo.tags().iter().map(ToString::to_string).collect(),
    }
}

fn property_to_mcp(property: &Property) -> McpProperty {
    McpProperty {
        id: property.id().to_string(),
        name: property.name().to_string(),
        display_name: property.display_name().to_string(),
        property_type: super::property::property_type_name(
            property.property_type(),
        ),
        meta: match property.property_type() {
            PropertyType::Relation(_) => {
                property.property_type().get_meta().ok()
            }
            database_manager::domain::PropertyType::Date(_)
            | database_manager::domain::PropertyType::Decimal(_)
            | database_manager::domain::PropertyType::Quantity(_)
            | database_manager::domain::PropertyType::Formula(_)
            | database_manager::domain::PropertyType::Rollup(_) => property
                .property_type()
                .get_meta()
                .ok()
                .filter(|meta| !meta.is_null()),
            _ => property
                .meta_json()
                .as_deref()
                .and_then(|meta| serde_json::from_str(meta).ok()),
        },
    }
}

fn organization_to_mcp(
    organization: &crate::domain::Organization,
) -> McpOrganization {
    McpOrganization {
        id: organization.id().to_string(),
        username: organization.username().to_string(),
        name: organization.name().to_string(),
        description: organization
            .description()
            .as_ref()
            .map(ToString::to_string),
        website: organization.website().as_ref().map(ToString::to_string),
    }
}

fn source_to_mcp(source: &crate::domain::Source) -> McpSource {
    McpSource {
        id: source.id().to_string(),
        repo_id: source.repo_id().to_string(),
        name: source.name().to_string(),
        url: source.url().as_ref().map(ToString::to_string),
    }
}

fn initialize_result() -> Value {
    json!({
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "capabilities": {
            "tools": {}
        },
        "serverInfo": {
            "name": "library-mcp",
            "title": "Library",
            "version": env!("CARGO_PKG_VERSION"),
            "websiteUrl": MCP_WEBSITE_URL,
            "icons": [{
                "src": format!("{MCP_WEBSITE_URL}/apple-touch-icon.png"),
                "mimeType": "image/png",
                "sizes": ["180x180"]
            }]
        },
        "instructions": MCP_INSTRUCTIONS
    })
}

fn scoped_tools_list(auth: &McpAuthContext) -> Value {
    let mut result = tools_list_result(auth.can_use_write_tools());
    if let Some(tools) = result["tools"].as_array_mut() {
        tools.retain(|tool| {
            auth.refusal(tool["name"].as_str().unwrap_or_default())
                .is_none()
        });
    }
    result
}

fn tools_list_result(is_authenticated: bool) -> Value {
    let mut tools = vec![
        json!({
            "name": "get_me",
            "description": "Identify the signed-in Library user or API-key service account. Requires authentication.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "list_orgs",
            "description": "List Library organizations belonging to the signed-in user, or the API key's organization. Requires authentication; no org slug is needed.",
            "inputSchema": pagination_schema()
        }),
        json!({
            "name": "list_repos",
            "description": "List repositories in an organization. Anonymous callers and non-members see only public repositories.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "page": { "type": "integer", "minimum": 1 },
                    "page_size": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "required": ["org"]
            }
        }),
        json!({
            "name": "get_org",
            "description": "Get one Library organization and the repositories it owns.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" }
                },
                "required": ["org"]
            }
        }),
        json!({
            "name": "search_repos",
            "description": "Search Library repositories within one organization you belong to. Requires authentication.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "query": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                },
                "required": ["org"]
            }
        }),
        json!({
            "name": "get_repo",
            "description": "Get one Library repository.",
            "inputSchema": org_repo_schema()
        }),
        json!({
            "name": "list_data",
            "description": "List data records in a public repository or a private repository the caller is authorized to read.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "repo": { "type": "string" },
                    "page": { "type": "integer", "minimum": 1 },
                    "page_size": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 100
                    }
                },
                "required": ["org", "repo"]
            }
        }),
        json!({
            "name": "search_data",
            "description": "Find data records by exact name in a repository the caller is authorized to read. An empty query lists records; this is not full-text search.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "repo": { "type": "string" },
                    "query": { "type": "string" },
                    "page": { "type": "integer", "minimum": 1 },
                    "page_size": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 100
                    }
                },
                "required": ["org", "repo", "query"]
            }
        }),
        json!({
            "name": "get_data",
            "description": "Get Markdown, typed property_data, URL and record_version. Optionally include readable links in both directions. Editors can list previous versions and compare one with the current record. Pass data.record_version to update_data as expected_record_version.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "repo": { "type": "string" },
                    "data_id": { "type": "string" },
                    "include_relations": { "type": "boolean", "description": "Include incoming and outgoing Relation links." },
                    "relations_cursor": { "type": "string", "description": "Continue from relations.nextCursor." },
                    "include_versions": { "type": "boolean", "description": "Include the current and up to 25 earlier version headers. Requires edit access." },
                    "versions_before": { "type": "string", "pattern": "^[1-9][0-9]*$", "description": "Continue from versions.nextBefore." },
                    "compare_version": { "type": "string", "pattern": "^[1-9][0-9]*$", "description": "Compare this earlier version with current inputs before a restore. Requires edit access." }
                },
                "required": ["org", "repo", "data_id"]
            }
        }),
        json!({
            "name": "list_properties",
            "description": "List properties for a Library repository.",
            "inputSchema": org_repo_schema()
        }),
        json!({
            "name": "get_property",
            "description": "Get one property of a Library repository, including its type and meta.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "repo": { "type": "string" },
                    "property_id": { "type": "string" }
                },
                "required": ["org", "repo", "property_id"]
            }
        }),
        json!({
            "name": "list_sources",
            "description": "List sources attached to a Library repository.",
            "inputSchema": org_repo_schema()
        }),
        json!({
            "name": "get_source",
            "description": "Get one source attached to a Library repository.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "org": { "type": "string" },
                    "repo": { "type": "string" },
                    "source_id": { "type": "string" }
                },
                "required": ["org", "repo", "source_id"]
            }
        }),
    ];

    tools.extend(branches::reads());
    if is_authenticated {
        tools.extend(branches::writes());
        tools.extend([
            json!({
                "name": "rename_repo",
                "description": "Change a repository's username (slug), preserving its identity and content. Its URLs change with it.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "new_username": { "type": "string" }
                    },
                    "required": ["org", "repo", "new_username"]
                }
            }),
            json!({
                "name": "upsert_data",
                "description": "Create or update a record at a caller-supplied valid data_id, from typed property_data or from a Markdown document with YAML frontmatter. When property_data sets a Parent relation, a child-page link is appended to the parent's RichText body. Reusing the same id avoids duplicate records on retry; this is not a compare-and-swap operation. In a public repository anyone on the web can read the record.",
                "inputSchema": upsert_data_schema(["org", "repo", "data_id"])
            }),
            json!({
                "name": "create_share_link",
                "description": "Mint a read-only link to one record, openable without a Library account. Made for handing a document in a private repository to someone outside the tenant. The token is returned once and cannot be shown again; reuse the returned url rather than minting a link per message.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "data_id": { "type": "string" },
                        "name": { "type": "string", "description": "Label shown beside the link in the owner's list." }
                    },
                    "required": ["org", "repo", "data_id"]
                }
            }),
            json!({
                "name": "list_share_links",
                "description": "List the share links a record has, without their tokens. Use it to find the link to revoke.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "data_id": { "type": "string" }
                    },
                    "required": ["org", "repo", "data_id"]
                }
            }),
            json!({
                "name": "revoke_share_link",
                "description": "Stop a share link from opening its record. The link stays listed, marked inactive.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "share_link_id": { "type": "string" }
                    },
                    "required": ["org", "repo", "share_link_id"]
                }
            }),
            json!({
                "name": "create_org",
                "description": "Create a Library organization.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string" },
                        "username": { "type": "string" },
                        "description": { "type": "string" },
                        "website": { "type": "string" }
                    },
                    "required": ["name", "username"]
                }
            }),
            json!({
                "name": "update_org",
                "description": "Patch a Library organization. Omitted fields are preserved; null description or website clears that field.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "name": { "type": "string" },
                        "description": { "type": ["string", "null"] },
                        "website": { "type": ["string", "null"] }
                    },
                    "required": ["org"]
                }
            }),
            json!({
                "name": "create_repo",
                "description": "Create a Library repository. With is_public true, anyone on the web can read every record in it without signing in; with false, only people with access can.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "name": { "type": "string" },
                        "username": { "type": "string" },
                        "is_public": { "type": "boolean" },
                        "description": { "type": "string" },
                        "skip_sample_data": { "type": "boolean" }
                    },
                    "required": ["org", "name", "username", "is_public"]
                }
            }),
            json!({
                "name": "update_repo",
                "description": "Update a repository's name, description, tags or visibility. Setting is_public to true publishes every record in it to anyone on the web; false makes it private again. Omitted fields are preserved.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "name": { "type": "string" },
                        "description": { "type": "string" },
                        "is_public": { "type": "boolean" },
                        "tags": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["org", "repo"]
                }
            }),
            json!({
                "name": "delete_repo",
                "description": "Permanently delete a repository with its records, properties and record history. This cannot be undone. Refused while a relation property links it with another repository.",
                "inputSchema": org_repo_schema()
            }),
            json!({
                "name": "create_data",
                "description": "Create a Library data record, from typed property_data or from a Markdown document with YAML frontmatter. When property_data sets a Parent relation, a child-page link is appended to the parent's RichText body. In a public repository anyone on the web can read the record.",
                "inputSchema": data_write_schema(["org", "repo"])
            }),
            json!({
                "name": "update_data",
                "description": "Update a record using Markdown or typed properties. Supply expected_record_version to reject a stale edit. To restore a reviewed version as a new revision, send restore_version and expected_record_version without other edits.",
                "inputSchema": update_data_schema()
            }),
            json!({
                "name": "delete_data",
                "description": "Delete one data record. No tool can undo this.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "data_id": { "type": "string" }
                    },
                    "required": ["org", "repo", "data_id"]
                }
            }),
            json!({
                "name": "create_property",
                "description": "Create a repository Property. name is its stable API key; display_name is its user-facing label. Date properties accept date settings in meta.",
                "inputSchema": property_write_schema(["org", "repo", "name", "property_type"], true)
            }),
            json!({
                "name": "update_property",
                "description": "Update a repository Property key, display name, type, or metadata. A Date property's date-only/date-time mode is fixed at creation.",
                "inputSchema": property_write_schema(["org", "repo", "property_id"], false)
            }),
            json!({
                "name": "delete_property",
                "description": "Delete a repository property together with its value in every record. No tool can undo this.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "property_id": { "type": "string" }
                    },
                    "required": ["org", "repo", "property_id"]
                }
            }),
            json!({
                "name": "create_source",
                "description": "Create a repository source.",
                "inputSchema": source_write_schema(["org", "repo", "name"])
            }),
            json!({
                "name": "update_source",
                "description": "Update a repository source. Set url to null to clear it.",
                "inputSchema": source_write_schema(["org", "repo", "source_id"])
            }),
            json!({
                "name": "upload_image",
                "description": "Store an image (PNG, JPEG, GIF, WebP or AVIF, up to 10 MiB) in a repository and get a URL to embed in a record body. Put the returned markdown, ![alt](url), in the Markdown body of create_data, update_data or upsert_data to show it as an image block; append #w=<pixels> to the url to set its width. Anyone who has the returned url can open the image, even when the repository is private. Requires write access to the repository.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "data": { "type": "string", "description": "The image bytes as base64, or a data:image/...;base64, URL." },
                        "content_type": { "type": "string", "description": "Image media type such as image/png. Optional when data is a data URL or filename has a known extension." },
                        "filename": { "type": "string", "description": "Original file name, used to infer the format when content_type is absent." }
                    },
                    "required": ["org", "repo", "data"]
                }
            }),
            json!({
                "name": "upload_media",
                "description": "Copy a file from a public https URL into a repository and get a URL to embed in a record body: an image, an MP4 video (up to 50 MiB) or WebVTT captions for a video. Use it for files too large to send as base64. Embed a video as a video block whose url is the returned url. To add captions, upload the .vtt with captions_for set to the video's id: it is stored next to the video under the same name with .vtt, which is where players look for it. Anyone who has the returned url can open the file, even when the repository is private. Requires write access to the repository.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "source_url": { "type": "string", "description": "Public https URL of the file. Redirects are not followed." },
                        "content_type": { "type": "string", "description": "Media type such as video/mp4 or text/vtt, when the source does not send the right one. Otherwise the response's Content-Type or the URL's file extension decides." },
                        "captions_for": { "type": "string", "description": "For WebVTT captions only: the id upload_media returned for the video." }
                    },
                    "required": ["org", "repo", "source_url"]
                }
            }),
            json!({
                "name": "delete_source",
                "description": "Delete a repository source. No tool can undo this.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "org": { "type": "string" },
                        "repo": { "type": "string" },
                        "source_id": { "type": "string" }
                    },
                    "required": ["org", "repo", "source_id"]
                }
            }),
        ]);
    }

    for tool in &mut tools {
        let name = tool["name"].as_str().unwrap_or_default().to_owned();
        tool["outputSchema"] = output_schema_for_tool(&name);
        let read_only = is_read_tool(&name);
        let title = tool_title(&name);
        // Clients read the title from either place: `title` on the tool is
        // the newer field, `annotations.title` the one directories require.
        tool["title"] = json!(title);
        tool["annotations"] = json!({
            "title": title,
            "readOnlyHint": read_only,
            "destructiveHint": is_destructive_tool(&name),
            "openWorldHint": is_open_world_tool(&name),
        });
    }
    json!({ "tools": tools })
}

/// Return the JSON Schema for the structured result of one MCP tool.
///
/// Every successful MCP handler returns a JSON object which is currently
/// serialized into `content[0].text` and `structuredContent`. Keeping this
/// mapping beside the tool catalog makes it impossible to advertise a tool
/// without also advertising the shape its handler returns.
fn output_schema_for_tool(name: &str) -> Value {
    match name {
        "list_record_branches"
        | "get_record_branch"
        | "create_record_branch"
        | "edit_record_branch"
        | "review_record_branch" => branches::output(name),
        "get_me" => schema_object(
            json!({
                "id": { "type": "string" },
                "type": {
                    "type": "string",
                    "enum": ["user", "service_account"]
                },
                "name": { "type": "string" },
                "username": { "type": "string" }
            }),
            &["id", "type", "name"],
        ),
        "list_orgs" => schema_object(
            json!({
                "organizations": schema_array(mcp_organization_schema()),
                "paginator": mcp_paginator_schema()
            }),
            &["organizations", "paginator"],
        ),
        "list_repos" => schema_object(
            json!({
                "repos": schema_array(mcp_repo_schema()),
                "paginator": mcp_paginator_schema()
            }),
            &["repos", "paginator"],
        ),
        "get_org" => schema_object(
            json!({
                "organization": mcp_organization_schema(),
                "repos": schema_array(mcp_repo_schema())
            }),
            &["organization", "repos"],
        ),
        "search_repos" => schema_object(
            json!({ "repos": schema_array(mcp_repo_schema()) }),
            &["repos"],
        ),
        "get_repo" | "rename_repo" | "create_repo" | "update_repo" => {
            schema_object(json!({ "repo": mcp_repo_schema() }), &["repo"])
        }
        "list_data" | "search_data" => schema_object(
            json!({
                "data": schema_array(mcp_data_summary_schema()),
                "paginator": mcp_paginator_schema()
            }),
            &["data", "paginator"],
        ),
        "get_data" => mcp_get_data_schema(),
        "list_properties" => schema_object(
            json!({ "properties": schema_array(mcp_property_schema()) }),
            &["properties"],
        ),
        "get_property" | "create_property" | "update_property" => {
            schema_object(
                json!({ "property": mcp_property_schema() }),
                &["property"],
            )
        }
        "list_sources" => schema_object(
            json!({ "sources": schema_array(mcp_source_schema()) }),
            &["sources"],
        ),
        "get_source" | "create_source" | "update_source" => schema_object(
            json!({ "source": mcp_source_schema() }),
            &["source"],
        ),
        "upsert_data" => schema_object(
            json!({
                "data": mcp_data_schema(),
                "url": { "type": "string" },
                "outcome": {
                    "type": "string",
                    "enum": ["created", "updated"]
                },
                "warnings": mcp_write_warnings_schema()
            }),
            &["data", "url", "outcome"],
        ),
        "create_share_link" => schema_object(
            json!({
                "share_link": mcp_share_link_schema(),
                "url": { "type": "string" },
                "token": { "type": "string" }
            }),
            &["share_link", "url", "token"],
        ),
        "list_share_links" => schema_object(
            json!({
                "share_links": schema_array(mcp_share_link_schema())
            }),
            &["share_links"],
        ),
        "revoke_share_link" => schema_object(
            json!({ "share_link": mcp_share_link_schema() }),
            &["share_link"],
        ),
        "create_org" | "update_org" => schema_object(
            json!({ "organization": mcp_organization_schema() }),
            &["organization"],
        ),
        "create_data" | "update_data" => schema_object(
            json!({
                "data": mcp_data_with_property_count_schema(),
                "url": { "type": "string" },
                "warnings": mcp_write_warnings_schema()
            }),
            &["data", "url"],
        ),
        "upload_image" => schema_object(
            json!({
                "id": { "type": "string" },
                "url": { "type": "string" },
                "markdown": { "type": "string" }
            }),
            &["id", "url", "markdown"],
        ),
        "upload_media" => schema_object(
            json!({
                "id": { "type": "string" },
                "url": { "type": "string" }
            }),
            &["id", "url"],
        ),
        "delete_repo" | "delete_data" | "delete_source" => {
            deleted_output_schema()
        }
        "delete_property" => schema_object(
            json!({
                "deleted": { "type": "boolean" },
                "property": mcp_property_schema()
            }),
            &["deleted", "property"],
        ),
        _ => panic!("missing MCP output schema for tool {name}"),
    }
}

/// Frontmatter keys a Markdown write read but did not apply.
fn mcp_write_warnings_schema() -> Value {
    schema_array(schema_object(
        json!({
            "key": { "type": "string" },
            "reason": { "type": "string" }
        }),
        &["key", "reason"],
    ))
}

fn schema_object(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required
    })
}

fn schema_array(items: Value) -> Value {
    json!({ "type": "array", "items": items })
}

fn mcp_paginator_schema() -> Value {
    schema_object(
        json!({
            "current_page": { "type": "integer", "minimum": 1 },
            "items_per_page": {
                "type": "integer",
                "minimum": 1,
                "maximum": 100
            },
            "total_items": { "type": "integer", "minimum": 0 },
            "total_pages": { "type": "integer", "minimum": 0 }
        }),
        &[
            "current_page",
            "items_per_page",
            "total_items",
            "total_pages",
        ],
    )
}

fn mcp_data_summary_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "title": { "type": "string" },
            "url": { "type": "string" }
        }),
        &["id", "title", "url"],
    )
}

fn mcp_get_data_schema() -> Value {
    let header = schema_object(
        json!({
            "recordVersion": { "type": "string" },
            "name": { "type": "string" },
            "updatedAt": { "type": "string" }
        }),
        &["recordVersion", "name", "updatedAt"],
    );
    let link = schema_object(
        json!({
            "incoming": { "type": "boolean" },
            "propertyId": { "type": "string" },
            "propertyLabel": { "type": "string" },
            "databaseId": { "type": "string" },
            "repo": { "type": "string" },
            "repoName": { "type": "string" },
            "dataId": { "type": "string" },
            "name": { "type": ["string", "null"] },
            "recordVersion": { "type": ["string", "null"] }
        }),
        &["incoming", "propertyId", "databaseId", "repo", "dataId"],
    );
    let property = schema_object(
        json!({
            "propertyId": { "type": "string" }, "typeKey": { "type": "string" },
            "label": { "type": "string" }, "key": { "type": "string" },
            "changed": { "type": "boolean" }, "value": {}, "currentValue": {}
        }),
        &["propertyId", "typeKey", "changed", "value", "currentValue"],
    );
    schema_object(
        json!({
            "data": mcp_data_schema(),
            "relations": schema_object(json!({
                "recordVersion": { "type": "string" }, "items": schema_array(link),
                "nextCursor": { "type": ["string", "null"] }
            }), &["recordVersion", "items", "nextCursor"]),
            "versions": schema_object(json!({
                "current": header, "items": schema_array(header.clone()),
                "nextBefore": { "type": ["string", "null"] }
            }), &["current", "items", "nextBefore"]),
            "comparison": schema_object(json!({
                "current": header, "version": header, "properties": schema_array(property),
                "relationNames": { "type": "object" }, "compatible": { "type": "boolean" }
            }), &["current", "version", "properties", "relationNames", "compatible"])
        }),
        &["data"],
    )
}

fn mcp_data_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "title": { "type": "string" },
            "markdown": { "type": "string" },
            "url": { "type": "string" },
            "record_version": { "type": "string" },
            "property_data": schema_array(mcp_property_data_schema())
        }),
        &[
            "id",
            "title",
            "markdown",
            "url",
            "record_version",
            "property_data",
        ],
    )
}

fn mcp_data_with_property_count_schema() -> Value {
    let mut schema = mcp_data_schema();
    schema["properties"]["property_count"] =
        json!({ "type": "integer", "minimum": 0 });
    schema["required"] = json!([
        "id",
        "title",
        "markdown",
        "url",
        "record_version",
        "property_data",
        "property_count"
    ]);
    schema
}

fn mcp_property_data_schema() -> Value {
    schema_object(
        json!({
            "property_id": { "type": "string" },
            "value_type": { "type": "string" },
            "value": {}
        }),
        &["property_id", "value_type", "value"],
    )
}

fn mcp_repo_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "org": { "type": "string" },
            "username": { "type": "string" },
            "name": { "type": "string" },
            "is_public": { "type": "boolean" },
            "description": { "type": ["string", "null"] },
            "tags": schema_array(json!({ "type": "string" }))
        }),
        &[
            "id",
            "org",
            "username",
            "name",
            "is_public",
            "description",
            "tags",
        ],
    )
}

fn mcp_property_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "name": {
                "type": "string",
                "description": "Stable API key for this Property."
            },
            "display_name": {
                "type": "string",
                "description": "Human-readable label shown in the user interface."
            },
            "property_type": { "type": "string" },
            "meta": {
                "type": ["object", "null"],
                "description": "Property type settings. For Date, use include_time (boolean), date_format (locale, month_day_year, day_month_year, or year_month_day), and time_format (twelve_hour or twenty_four_hour). The date-only/date-time mode is fixed after creation."
            }
        }),
        &["id", "name", "display_name", "property_type", "meta"],
    )
}

fn mcp_source_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "repo_id": { "type": "string" },
            "name": { "type": "string" },
            "url": { "type": ["string", "null"] }
        }),
        &["id", "repo_id", "name", "url"],
    )
}

fn mcp_organization_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "username": { "type": "string" },
            "name": { "type": "string" },
            "description": { "type": ["string", "null"] },
            "website": { "type": ["string", "null"] }
        }),
        &["id", "username", "name", "description", "website"],
    )
}

fn mcp_share_link_schema() -> Value {
    schema_object(
        json!({
            "id": { "type": "string" },
            "name": { "type": ["string", "null"] },
            "data_id": { "type": "string" },
            "created_at": { "type": "string" },
            "revoked_at": { "type": ["string", "null"] },
            "active": { "type": "boolean" }
        }),
        &[
            "id",
            "name",
            "data_id",
            "created_at",
            "revoked_at",
            "active",
        ],
    )
}

fn deleted_output_schema() -> Value {
    schema_object(json!({ "deleted": { "type": "boolean" } }), &["deleted"])
}

/// Human-readable tool name shown by clients in place of the identifier.
fn tool_title(name: &str) -> &str {
    match name {
        "get_me" => "Get current user",
        "list_orgs" => "List organizations",
        "get_org" => "Get organization",
        "create_org" => "Create organization",
        "update_org" => "Update organization",
        "list_repos" => "List repositories",
        "search_repos" => "Search repositories",
        "get_repo" => "Get repository",
        "create_repo" => "Create repository",
        "update_repo" => "Update repository",
        "rename_repo" => "Rename repository",
        "delete_repo" => "Delete repository",
        "list_data" => "List records",
        "search_data" => "Find records by name",
        "get_data" => "Get record",
        "create_data" => "Create record",
        "update_data" => "Update record",
        "upsert_data" => "Create or update record",
        "delete_data" => "Delete record",
        "list_record_branches" => "List record branches",
        "get_record_branch" => "Get record branch",
        "create_record_branch" => "Create record branch",
        "edit_record_branch" => "Edit record branch",
        "review_record_branch" => "Review record branch",
        "list_properties" => "List properties",
        "get_property" => "Get property",
        "create_property" => "Create property",
        "update_property" => "Update property",
        "delete_property" => "Delete property",
        "list_sources" => "List sources",
        "get_source" => "Get source",
        "create_source" => "Create source",
        "update_source" => "Update source",
        "delete_source" => "Delete source",
        "list_share_links" => "List share links",
        "create_share_link" => "Create share link",
        "revoke_share_link" => "Revoke share link",
        "upload_image" => "Upload image",
        "upload_media" => "Upload media",
        // A tool without a title fails
        // `every_tool_has_a_unique_human_readable_title`.
        _ => name,
    }
}

fn is_read_tool(name: &str) -> bool {
    matches!(
        name,
        "get_me"
            | "list_orgs"
            | "get_org"
            | "list_repos"
            | "search_repos"
            | "get_repo"
            | "list_data"
            | "search_data"
            | "get_data"
            | "list_record_branches"
            | "get_record_branch"
            | "list_properties"
            | "get_property"
            | "list_sources"
            | "get_source"
            | "list_share_links"
    )
}

fn is_destructive_tool(name: &str) -> bool {
    matches!(
        name,
        "rename_repo"
            | "upsert_data"
            | "revoke_share_link"
            | "update_org"
            | "update_repo"
            | "delete_repo"
            | "update_data"
            | "edit_record_branch"
            | "review_record_branch"
            | "delete_data"
            | "update_property"
            | "delete_property"
            | "update_source"
            | "delete_source"
    )
}

fn is_open_world_tool(name: &str) -> bool {
    !matches!(name, "get_me" | "list_orgs" | "search_repos")
}

fn openai_apps_challenge_response(token: Option<String>) -> Response {
    match token.filter(|value| !value.is_empty()) {
        Some(token) => token.into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub async fn openai_apps_challenge() -> Response {
    openai_apps_challenge_response(
        std::env::var("OPENAI_APPS_CHALLENGE_TOKEN").ok(),
    )
}

fn missing_oauth_scope(
    auth: &McpAuthContext,
    request: &JsonRpcRequest,
) -> Option<&'static str> {
    let scopes = auth.oauth_scopes?;
    if request.method != "tools/call" {
        return None;
    }
    let name = request.params.as_ref()?.get("name")?.as_str()?;
    let read_only = is_read_tool(name);
    if scopes.allows(read_only) {
        None
    } else if read_only {
        Some("mcp:read")
    } else {
        Some("mcp:write")
    }
}

fn insufficient_scope_response(
    headers: &HeaderMap,
    scope: &str,
) -> Response {
    let mut response =
        (StatusCode::FORBIDDEN, "Insufficient OAuth scope").into_response();
    if let Ok(header) = HeaderValue::from_str(&format!(
        "Bearer error=\"insufficient_scope\", scope=\"{scope}\", resource_metadata=\"{}\"",
        mcp_resource_metadata_url(headers)
    )) {
        response.headers_mut().insert(WWW_AUTHENTICATE, header);
    }
    response
}

fn pagination_schema() -> Value {
    json!({ "type": "object", "properties": {
        "page": { "type": "integer", "minimum": 1 },
        "page_size": { "type": "integer", "minimum": 1, "maximum": 100 }
    } })
}

fn org_repo_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "org": { "type": "string" },
            "repo": { "type": "string" }
        },
        "required": ["org", "repo"]
    })
}

fn data_write_schema<const N: usize>(required: [&str; N]) -> Value {
    let required = required.to_vec();
    json!({
        "type": "object",
        "properties": {
            "org": { "type": "string" },
            "repo": { "type": "string" },
            "data_id": { "type": "string" },
            "name": { "type": "string", "description": "Record title. Optional when markdown frontmatter carries a title." },
            "markdown": {
                "type": "string",
                "description": "A Markdown document with YAML frontmatter, in the shape get_data returns: frontmatter keys are property names, the body is the record body. Fetch, edit and send back rather than assembling property_data by hand. A key naming no property is skipped and reported in warnings; an empty body leaves the body property untouched."
            },
            "property_data": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "property_id": { "type": "string" },
                        "value": {},
                        "value_type": {
                            "type": "string",
                            "enum": [
                                "string",
                                "integer",
                                "html",
                                "markdown",
                                "relation",
                                "select",
                                "multi_select",
                                "date",
                                "image",
                                "rich_text",
                                "decimal", "quantity", "formula", "rollup",
                                "boolean",
                                "member",
                                "id",
                                "location"
                            ]
                        }
                    },
                    "required": ["property_id", "value"]
                }
            }
        },
        "required": required
    })
}

fn update_data_schema() -> Value {
    let mut schema = data_write_schema(["org", "repo", "data_id"]);
    schema["properties"]["expected_record_version"] = json!({
        "type": "string", "pattern": "^[1-9][0-9]*$",
        "description": "Decimal record_version returned by get_data."
    });
    schema["properties"]["restore_version"] = json!({
        "type": "string", "pattern": "^[1-9][0-9]*$",
        "description": "Earlier revision reviewed via get_data.compare_version. Requires expected_record_version from the comparison, with no name, markdown, or property changes."
    });
    schema
}

fn upsert_data_schema<const N: usize>(required: [&str; N]) -> Value {
    let mut schema = data_write_schema(required);
    schema["properties"]["append_child_page_block"] = json!({
        "type": "boolean",
        "description": "Append a child-page link to the parent's RichText body when property_data sets a Parent relation. Defaults to true. Set false only when another editor will insert that block."
    });
    schema
}

fn property_write_schema<const N: usize>(
    required: [&str; N],
    create: bool,
) -> Value {
    let required = required.to_vec();
    let mut types = vec![
        "string",
        "integer",
        "html",
        "markdown",
        "relation",
        "select",
        "multi_select",
        "id",
        "location",
        "date",
        "image",
        "rich_text",
        "decimal",
        "quantity",
        "formula",
        "rollup",
        "boolean",
        "member",
    ];
    if create {
        types.push("parent");
    }
    json!({
        "type": "object",
        "properties": {
            "org": { "type": "string" },
            "repo": { "type": "string" },
            "property_id": { "type": "string" },
            "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 64,
                "pattern": "^[A-Za-z][A-Za-z0-9_-]{0,63}$",
                "description": "Stable key: start with an ASCII letter; use ASCII letters, digits, underscores, or hyphens, up to 64 characters."
            },
            "display_name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 255,
                "description": "Human-readable label shown in the user interface. Defaults to name on creation."
            },
            "property_type": {
                "type": "string",
                "enum": types
            },
            "meta": {}
        },
        "required": required
    })
}

fn source_write_schema<const N: usize>(required: [&str; N]) -> Value {
    let required = required.to_vec();
    json!({
        "type": "object",
        "properties": {
            "org": { "type": "string" },
            "repo": { "type": "string" },
            "source_id": { "type": "string" },
            "name": { "type": "string" },
            "url": { "type": ["string", "null"] }
        },
        "required": required
    })
}

fn parse_tool_args<T>(arguments: Value) -> Result<T, Value>
where
    T: for<'de> Deserialize<'de>,
{
    serde_json::from_value(if arguments.is_null() {
        json!({})
    } else {
        arguments
    })
    .map_err(|err| json_rpc_error(-32602, err.to_string()))
}

fn tool_text_result(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value)
        .unwrap_or_else(|_| value.to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "structuredContent": value
    })
}

fn tool_execution_error(err: errors::Error) -> Value {
    let code = match &err {
        errors::Error::Unauthorized { .. }
        | errors::Error::Forbidden { .. } => -32001,
        errors::Error::BadRequest { .. } => -32602,
        _ => -32000,
    };
    json_rpc_error(code, err.to_string())
}

fn invalid_tool_arg(err: impl std::fmt::Display) -> Value {
    json_rpc_error(-32602, err.to_string())
}

fn json_rpc_error(code: i64, message: impl Into<String>) -> Value {
    json!({
        "code": code,
        "message": message.into(),
    })
}

fn anonymous_executor() -> LibraryExecutor {
    LibraryExecutor {
        inner: LibraryExecutorKind::None,
        original_token: None,
    }
}

#[derive(Debug, Clone)]
struct McpAuthContext {
    executor: Option<LibraryExecutor>,
    caller_auth: Option<CallerAuthApp>,
    accepted_credentials: bool,
    write_tools_available: bool,
    oauth_scopes: Option<oauth_resource::Scopes>,
}

impl McpAuthContext {
    fn anonymous() -> Self {
        Self {
            executor: None,
            caller_auth: None,
            accepted_credentials: false,
            write_tools_available: false,
            oauth_scopes: None,
        }
    }

    fn authenticated(
        executor: LibraryExecutor,
        caller_auth: CallerAuthApp,
    ) -> Self {
        Self {
            executor: Some(executor),
            caller_auth: Some(caller_auth),
            accepted_credentials: true,
            write_tools_available: true,
            oauth_scopes: None,
        }
    }

    fn accepted_without_executor(write_tools_available: bool) -> Self {
        Self {
            executor: None,
            caller_auth: None,
            accepted_credentials: true,
            write_tools_available,
            oauth_scopes: None,
        }
    }

    fn is_authenticated(&self) -> bool {
        self.accepted_credentials
    }

    fn can_use_write_tools(&self) -> bool {
        self.write_tools_available
            && self.oauth_scopes.is_none_or(|scopes| scopes.write)
    }

    fn allows_tool(&self, name: &str) -> bool {
        self.oauth_scopes
            .is_none_or(|scopes| scopes.allows(is_read_tool(name)))
    }

    /// Why this connection cannot call `name`. A tool refused here is also
    /// left out of `tools/list`.
    fn refusal(&self, name: &str) -> Option<Value> {
        if !self.allows_tool(name) {
            return Some(json_rpc_error(
                -32001,
                "Insufficient OAuth scope",
            ));
        }
        if name == "create_org" && self.holds_client_token() {
            return Some(json_rpc_error(
                -32000,
                format!(
                    "Organizations cannot be created from this \
                     connection. Ask the user to create it at \
                     {MCP_WEBSITE_URL} and then reconnect Library, \
                     choosing the new organization."
                ),
            ));
        }
        None
    }

    /// Whether the caller signed in through an external client. Tachyon
    /// creates an organization only for its own user's credential, and such
    /// a token is addressed to Library and never sent there. A per-call
    /// token it is exchanged for answers policy questions only.
    fn holds_client_token(&self) -> bool {
        self.executor
            .as_ref()
            .and_then(|executor| executor.original_token.as_deref())
            .is_some_and(crate::sdk_auth::is_resource_bound_token)
    }
}

async fn resolve_auth_context(
    headers: &HeaderMap,
    sdk: Arc<SdkAuthApp>,
    library_app: Arc<LibraryApp>,
    org_username: Option<&str>,
) -> McpAuthContext {
    let Some(token) = bearer_token(headers) else {
        return McpAuthContext::anonymous();
    };

    let environment = std::env::var("ENVIRONMENT")
        .unwrap_or_else(|_| "development".into());
    if token == "dummy-token"
        && (environment == "development" || environment == "test")
    {
        return McpAuthContext::accepted_without_executor(false);
    }

    if token.starts_with("pk_") {
        // A key is verified against the organization that issued it, so
        // something has to name that organization. `tools/call` names it
        // in the tool arguments, but every other method names nothing —
        // `tools/list` above all, which is what an operator runs to see
        // whether a key reaches the write tools. Let the caller state it
        // through `x-operator-id`, exactly as the REST routes already
        // allow. With neither, there is nothing to verify the key
        // against and the request stays anonymous.
        let operator_id = match org_username {
            Some(org_username) => {
                resolve_library_org(&library_app, org_username)
                    .await
                    .ok()
                    .and_then(|org| org.operator_id())
            }
            None => operator_id_header(headers),
        };

        if let Some(operator_id) = operator_id {
            if let Ok(service_account) =
                sdk.verify_api_key(&operator_id, &token).await
            {
                let executor = LibraryExecutor {
                    inner: LibraryExecutorKind::ServiceAccount(Box::new(
                        service_account,
                    )),
                    original_token: Some(token),
                };
                let caller_auth = executor
                    .caller_auth_app(&sdk)
                    .expect("authenticated MCP executor has a token");
                return McpAuthContext::authenticated(
                    executor,
                    caller_auth,
                );
            }
        }
        return McpAuthContext::anonymous();
    }

    if crate::sdk_auth::is_workload_token(&token) {
        let Ok(executor) = LibraryExecutor::from_workload(
            &sdk,
            library_app.organization_repo.as_ref(),
            headers,
            org_username,
            token,
        )
        .await
        else {
            return McpAuthContext::anonymous();
        };
        let Ok(caller_auth) = executor.caller_auth_app(&sdk) else {
            return McpAuthContext::anonymous();
        };
        return McpAuthContext::authenticated(executor, caller_auth);
    }

    let oauth_token = if oauth_resource::enabled() {
        let config = match oauth_resource::Config::for_request(headers) {
            Ok(config) => config,
            Err(error) => {
                tracing::warn!(error, "Invalid MCP OAuth configuration");
                return McpAuthContext::anonymous();
            }
        };
        match config.verify(&token).await {
            Ok(verified) => Some(verified),
            Err(error) => {
                tracing::warn!(
                    error,
                    "MCP OAuth token verification failed"
                );
                return McpAuthContext::anonymous();
            }
        }
    } else {
        // A token issued for some resource cannot be checked against
        // Library's resource without the external configuration.
        if crate::sdk_auth::is_resource_bound_token(&token) {
            return McpAuthContext::anonymous();
        }
        None
    };

    match sdk.verify_token(&token).await {
        Ok(user) => {
            if oauth_token
                .as_ref()
                .is_some_and(|verified| user.id != verified.subject)
            {
                return McpAuthContext::anonymous();
            }
            let executor = LibraryExecutor {
                inner: LibraryExecutorKind::User(Box::new(user)),
                original_token: Some(token),
            };
            let caller_auth = executor
                .caller_auth_app(&sdk)
                .expect("authenticated MCP executor has a token");
            let mut auth =
                McpAuthContext::authenticated(executor, caller_auth);
            auth.oauth_scopes = oauth_token.map(|verified| verified.scopes);
            auth
        }
        Err(error) => {
            tracing::warn!("MCP bearer token verification failed: {error}");
            McpAuthContext::anonymous()
        }
    }
}

/// Verify a resource-bound OAuth token (see
/// [`crate::sdk_auth::is_resource_bound_token`]) against Library's own
/// resource: issuer, signature, expiry and `aud` = Library. Returns the
/// subject and the scopes the user consented to. Without external OAuth
/// configured Library names no resource, so every such token is refused
/// rather than trusted by default.
pub(crate) async fn verify_library_resource_token(
    headers: &HeaderMap,
    token: &str,
) -> Result<(String, OAuthScopes), &'static str> {
    if !oauth_resource::enabled() {
        return Err("resource-bound tokens need external OAuth configured");
    }
    let config = oauth_resource::Config::for_request(headers)?;
    let verified = config.verify(token).await?;
    Ok((verified.subject, verified.scopes))
}

/// The user and company of a per-call token addressed to Library's own
/// resource. A product such as Field trades the token it was given for one
/// of these to read on the same user's behalf.
pub(crate) async fn verify_exchanged_library_token(
    token: &str,
) -> Result<(String, String), &'static str> {
    if !oauth_resource::enabled() {
        return Err("resource-bound tokens need external OAuth configured");
    }
    oauth_resource::Config::for_exchanged_token()?
        .verify(token)
        .await?
        .exchange_identity()
}

pub(crate) async fn verify_workflow_context_token(
    token: &str,
) -> Result<(String, String), &'static str> {
    oauth_resource::Config::for_workflow_context()?
        .verify(token)
        .await?
        .workflow_identity()
}

async fn resolve_library_org(
    library_app: &LibraryApp,
    org_username: &str,
) -> errors::Result<LibraryOrg> {
    let org = library_app
        .organization_repo
        .get_by_username(&org_username.parse()?)
        .await?
        .ok_or_else(|| errors::Error::not_found("organization"))?;
    Ok(library_app.org_scopes.scope_for(&org).await)
}

fn should_challenge(headers: &HeaderMap, request: &JsonRpcRequest) -> bool {
    if bearer_token(headers).is_some() {
        return false;
    }

    if mcp_auth_required() {
        return true;
    }

    request_requires_auth(request)
}

fn request_requires_auth(request: &JsonRpcRequest) -> bool {
    request.method == "tools/call"
        && request
            .params
            .as_ref()
            .and_then(|params| {
                serde_json::from_value::<ToolCallParams>(params.clone())
                    .ok()
            })
            .is_some_and(|params| requires_auth_tool(&params.name))
}

fn requires_auth_tool(name: &str) -> bool {
    matches!(
        name,
        "get_me"
            | "list_record_branches"
            | "get_record_branch"
            | "create_record_branch"
            | "edit_record_branch"
            | "review_record_branch"
            | "list_orgs"
            | "search_repos"
            | "create_org"
            | "update_org"
            | "create_repo"
            | "update_repo"
            | "rename_repo"
            | "delete_repo"
            | "create_data"
            | "update_data"
            | "upsert_data"
            | "delete_data"
            | "create_share_link"
            | "list_share_links"
            | "revoke_share_link"
            | "create_property"
            | "update_property"
            | "delete_property"
            | "create_source"
            | "update_source"
            | "delete_source"
            | "upload_image"
            | "upload_media"
    )
}

fn request_org_hint(request: &JsonRpcRequest) -> Option<String> {
    if request.method != "tools/call" {
        return None;
    }
    request
        .params
        .as_ref()
        .and_then(|params| {
            serde_json::from_value::<ToolCallParams>(params.clone()).ok()
        })
        .and_then(|params| {
            params
                .arguments
                .get("org")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
}

/// The organization a caller names when the request itself does not.
/// Mirrors the REST executor extractor so one key behaves the same way
/// on both surfaces.
fn operator_id_header(headers: &HeaderMap) -> Option<OperatorId> {
    headers
        .get("x-operator-id")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<OperatorId>().ok())
}

fn bearer_token(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(char::is_whitespace)?;
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return None;
    }
    let token = token.trim();
    (!token.is_empty()).then(|| token.to_string())
}

fn mcp_auth_required() -> bool {
    std::env::var("MCP_AUTH_REQUIRED")
        .map(|value| matches!(value.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false)
}

pub(crate) fn mcp_resource_url() -> String {
    std::env::var("MCP_RESOURCE_URL").unwrap_or_else(|_| {
        let base_url = std::env::var("LIBRARY_API_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:50053".to_string());
        format!("{}/mcp", base_url.trim_end_matches('/'))
    })
}

/// Only a pre-registered HTTPS origin may be selected by a request.
/// txcloud-proxy overwrites X-Forwarded-Host before forwarding to Lambda.
fn request_alias(headers: &HeaderMap) -> Option<String> {
    if !oauth_resource::enabled() {
        return None;
    }
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("host"))?
        .to_str()
        .ok()?;
    let alias = mcp_resource_alias()?;
    host.eq_ignore_ascii_case(alias.host_str()?)
        .then(|| alias.into())
}

pub(crate) fn mcp_resource_alias() -> Option<url::Url> {
    let alias = std::env::var("MCP_RESOURCE_ALIAS_URL").ok()?;
    let url = url::Url::parse(&alias).ok()?;
    (alias == format!("https://{}/mcp", url.host_str()?)).then_some(url)
}

fn mcp_resource_metadata_url(headers: &HeaderMap) -> String {
    if let Some(alias) = request_alias(headers) {
        return format!(
            "{}/.well-known/oauth-protected-resource/mcp",
            alias.trim_end_matches("/mcp")
        );
    }
    std::env::var("MCP_RESOURCE_METADATA_URL").unwrap_or_else(|_| {
        let base_url = std::env::var("LIBRARY_API_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:50053".to_string());
        format!(
            "{}/.well-known/oauth-protected-resource",
            base_url.trim_end_matches('/')
        )
    })
}

fn auth_challenge_response(headers: &HeaderMap) -> Response {
    let challenge = format!(
        "Bearer resource_metadata=\"{}\"",
        mcp_resource_metadata_url(headers)
    );
    (
        StatusCode::UNAUTHORIZED,
        [(WWW_AUTHENTICATE, HeaderValue::from_str(&challenge).unwrap())],
        "Authentication required",
    )
        .into_response()
}

pub async fn protected_resource_metadata(headers: HeaderMap) -> Response {
    let (resource, authorization_servers) = if oauth_resource::enabled() {
        match oauth_resource::Config::for_request(&headers) {
            Ok(config) => (config.resource, vec![config.issuer]),
            Err(error) => {
                tracing::warn!(error, "Invalid MCP OAuth configuration");
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "MCP OAuth is not configured",
                )
                    .into_response();
            }
        }
    } else if legacy_oauth_server_enabled() {
        (mcp_resource_url(), vec![mcp_oauth_issuer()])
    } else {
        // Never point clients at the retired legacy server.
        (mcp_resource_url(), Vec::new())
    };
    Json(json!({
        "resource": resource,
        "authorization_servers": authorization_servers,
        "scopes_supported": mcp_scopes_supported(),
        "bearer_methods_supported": ["header"],
        "resource_name": "Library MCP"
    }))
    .into_response()
}

/// Whether Library's own `/mcp/oauth/*` authorization server answers.
///
/// It accepts any self-registered redirect URI and hands the client the
/// user's raw Cognito access token, so it is retired unless a deployment
/// asks for it with `LIBRARY_LEGACY_MCP_OAUTH_SERVER=true` (local
/// development). It used to answer wherever `MCP_AUTHORIZATION_SERVERS` was
/// merely forgotten, which is how it stayed live on Preview.
fn legacy_oauth_server_enabled() -> bool {
    !oauth_resource::enabled()
        && std::env::var("LIBRARY_LEGACY_MCP_OAUTH_SERVER")
            .is_ok_and(|value| value == "true")
}

fn retired_oauth_response(headers: &HeaderMap) -> Response {
    (
        StatusCode::GONE,
        Json(json!({
            "error": "authorization_server_moved",
            "resource_metadata": mcp_resource_metadata_url(headers)
        })),
    )
        .into_response()
}

pub async fn mcp_oauth_authorization_server_metadata(
    headers: HeaderMap,
) -> Response {
    if !legacy_oauth_server_enabled() {
        return retired_oauth_response(&headers);
    }
    let issuer = mcp_oauth_issuer();
    let scopes_supported = mcp_scopes_supported();

    Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/authorize"),
        "token_endpoint": format!("{issuer}/token"),
        "registration_endpoint": format!("{issuer}/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": scopes_supported
    }))
    .into_response()
}

pub async fn mcp_oauth_register(
    headers: HeaderMap,
    Json(request): Json<McpOAuthClientRegistrationRequest>,
) -> Response {
    if !legacy_oauth_server_enabled() {
        return retired_oauth_response(&headers);
    }
    if request.redirect_uris.is_empty() {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_client_metadata",
            "redirect_uris is required",
        );
    }

    let client_id = format!("mcp_client_{}", Uuid::new_v4().simple());
    let token_endpoint_auth_method = request
        .token_endpoint_auth_method
        .clone()
        .unwrap_or_else(|| "none".to_string());
    if token_endpoint_auth_method != "none" {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_client_metadata",
            "Only public clients with token_endpoint_auth_method=none are supported",
        );
    }

    let client = McpOAuthClient {
        redirect_uris: request.redirect_uris.clone(),
        token_endpoint_auth_method,
        grant_types: if request.grant_types.is_empty() {
            vec!["authorization_code".to_string()]
        } else {
            request.grant_types.clone()
        },
        response_types: if request.response_types.is_empty() {
            vec!["code".to_string()]
        } else {
            request.response_types.clone()
        },
    };

    MCP_OAUTH_STORE
        .lock()
        .await
        .clients
        .insert(client_id.clone(), client);

    Json(json!({
        "client_id": client_id,
        "client_id_issued_at": chrono::Utc::now().timestamp(),
        "redirect_uris": request.redirect_uris,
        "token_endpoint_auth_method": "none",
        "grant_types": request.grant_types,
        "response_types": request.response_types,
        "client_name": request.client_name,
        "client_uri": request.client_uri,
        "scope": request.scope
    }))
    .into_response()
}

pub async fn mcp_oauth_authorize(
    headers: HeaderMap,
    Query(query): Query<McpOAuthAuthorizeQuery>,
) -> Response {
    if !legacy_oauth_server_enabled() {
        return retired_oauth_response(&headers);
    }
    if let Err(message) = validate_authorize_request(&query).await {
        return Html(render_login_page(&query, Some(&message)))
            .into_response();
    }

    Html(render_login_page(&query, None)).into_response()
}

pub async fn mcp_oauth_authorize_submit(
    headers: HeaderMap,
    Form(form): Form<McpOAuthAuthorizeForm>,
) -> Response {
    if !legacy_oauth_server_enabled() {
        return retired_oauth_response(&headers);
    }
    let query = McpOAuthAuthorizeQuery {
        response_type: form.response_type.clone(),
        client_id: form.client_id.clone(),
        redirect_uri: form.redirect_uri.clone(),
        code_challenge: form.code_challenge.clone(),
        code_challenge_method: form.code_challenge_method.clone(),
        state: form.state.clone(),
        scope: form.scope.clone(),
        resource: form.resource.clone(),
    };

    if let Err(message) = validate_authorize_request(&query).await {
        return Html(render_login_page(&query, Some(&message)))
            .into_response();
    }

    let step = match (&form.mfa_session, &form.mfa_username) {
        (Some(session), Some(username)) => {
            let challenge = CognitoMfaChallenge {
                session: session.clone(),
                username: username.clone(),
            };
            let code = form.mfa_code.as_deref().unwrap_or_default().trim();
            match cognito_software_token_mfa(&challenge, code).await {
                Err(failure) if failure.code_mismatch => {
                    return Html(render_mfa_page(
                        &query,
                        &challenge,
                        Some(&failure.message),
                    ))
                    .into_response()
                }
                result => result,
            }
        }
        _ => {
            cognito_user_password_auth(&form.username, &form.password).await
        }
    };
    let auth = match step {
        Ok(CognitoSignIn::Tokens(auth)) => auth,
        Ok(CognitoSignIn::MfaRequired(challenge)) => {
            return Html(render_mfa_page(&query, &challenge, None))
                .into_response()
        }
        Err(failure) => {
            return Html(render_login_page(&query, Some(&failure.message)))
                .into_response()
        }
    };

    let code = format!("mcp_code_{}", Uuid::new_v4().simple());
    MCP_OAUTH_STORE.lock().await.codes.insert(
        code.clone(),
        McpOAuthCode {
            client_id: form.client_id,
            redirect_uri: form.redirect_uri.clone(),
            code_challenge: form.code_challenge,
            scope: form.scope.clone(),
            access_token: auth
                .access_token
                .expect("cognito auth checked access token"),
            expires_in: auth.expires_in.unwrap_or(3600),
            created_at: Instant::now(),
        },
    );

    match redirect_with_code(
        &form.redirect_uri,
        &code,
        form.state.as_deref(),
    ) {
        Ok(location) => (
            StatusCode::FOUND,
            [(LOCATION, HeaderValue::from_str(&location).unwrap())],
        )
            .into_response(),
        Err(message) => {
            Html(render_login_page(&query, Some(&message))).into_response()
        }
    }
}

pub async fn mcp_oauth_token(
    headers: HeaderMap,
    Form(request): Form<McpOAuthTokenRequest>,
) -> Response {
    if !legacy_oauth_server_enabled() {
        return retired_oauth_response(&headers);
    }
    if request.grant_type != "authorization_code" {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "Only authorization_code is supported",
        );
    }

    let Some(code) = request.code else {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "code is required",
        );
    };
    let Some(code_verifier) = request.code_verifier else {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "code_verifier is required",
        );
    };

    let stored = MCP_OAUTH_STORE.lock().await.codes.remove(&code);
    let Some(stored) = stored else {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "Authorization code is invalid or already used",
        );
    };

    if stored.created_at.elapsed().as_secs() > 600 {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "Authorization code expired",
        );
    }
    if request
        .client_id
        .as_deref()
        .is_some_and(|client_id| client_id != stored.client_id)
    {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "client_id does not match authorization code",
        );
    }
    if request
        .redirect_uri
        .as_deref()
        .is_some_and(|redirect_uri| redirect_uri != stored.redirect_uri)
    {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "redirect_uri does not match authorization code",
        );
    }
    if !verify_pkce(&code_verifier, &stored.code_challenge) {
        return oauth_error_response(
            StatusCode::BAD_REQUEST,
            "invalid_grant",
            "PKCE verification failed",
        );
    }

    Json(json!({
        "access_token": stored.access_token,
        "token_type": "Bearer",
        "expires_in": stored.expires_in,
        "scope": stored.scope.unwrap_or_else(|| mcp_scopes_supported().join(" "))
    }))
    .into_response()
}

fn mcp_oauth_issuer() -> String {
    std::env::var("MCP_OAUTH_ISSUER").unwrap_or_else(|_| {
        let base_url = std::env::var("LIBRARY_API_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:50053".to_string());
        format!("{}/mcp/oauth", base_url.trim_end_matches('/'))
    })
}

fn mcp_scopes_supported() -> Vec<String> {
    if oauth_resource::enabled() {
        // Must match tachyon.yaml library-mcp scopes so DCR clients can request OIDC scopes.
        return vec![
            "openid".into(),
            "profile".into(),
            "email".into(),
            "mcp:read".into(),
            "mcp:write".into(),
        ];
    }
    std::env::var("MCP_SCOPES_SUPPORTED")
        .ok()
        .map(|value| csv_env(&value))
        .filter(|values| !values.is_empty())
        .unwrap_or_else(|| {
            MCP_DEFAULT_SCOPES
                .iter()
                .map(|scope| (*scope).to_string())
                .collect()
        })
}

fn csv_env(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

async fn validate_authorize_request(
    request: &McpOAuthAuthorizeQuery,
) -> Result<(), String> {
    if request.response_type != "code" {
        return Err("Only response_type=code is supported.".to_string());
    }
    if request.code_challenge_method != "S256" {
        return Err("Only PKCE S256 is supported.".to_string());
    }

    let store = MCP_OAUTH_STORE.lock().await;
    let client = store
        .clients
        .get(&request.client_id)
        .ok_or_else(|| "OAuth client is not registered.".to_string())?;
    if !client.redirect_uris.contains(&request.redirect_uri) {
        return Err(
            "redirect_uri is not registered for this client.".to_string()
        );
    }
    if client.token_endpoint_auth_method != "none" {
        return Err("Only public OAuth clients are supported.".to_string());
    }
    if !client
        .grant_types
        .iter()
        .any(|grant| grant == "authorization_code")
    {
        return Err(
            "OAuth client does not allow authorization_code.".to_string()
        );
    }
    if !client
        .response_types
        .iter()
        .any(|response| response == "code")
    {
        return Err(
            "OAuth client does not allow response_type=code.".to_string()
        );
    }

    Ok(())
}

struct CognitoConfig {
    client_id: String,
    client_secret: Option<String>,
    region: String,
}

fn cognito_config() -> Result<CognitoConfig, String> {
    let client_id = env_first(&[
        "MCP_COGNITO_CLIENT_ID",
        "COGNITO_CLIENT_ID",
        "VITE_COGNITO_CLIENT_ID",
    ])
    .ok_or_else(|| {
        "MCP_COGNITO_CLIENT_ID is not configured.".to_string()
    })?;
    let client_secret =
        env_first(&["MCP_COGNITO_CLIENT_SECRET", "COGNITO_CLIENT_SECRET"]);
    let region = env_first(&[
        "MCP_COGNITO_REGION",
        "COGNITO_REGION",
        "VITE_COGNITO_REGION",
    ])
    .unwrap_or_else(|| "ap-northeast-1".to_string());

    Ok(CognitoConfig {
        client_id,
        client_secret,
        region,
    })
}

/// Adds `SECRET_HASH` for app clients that have a secret.
fn add_secret_hash(
    parameters: &mut Value,
    username: &str,
    config: &CognitoConfig,
) -> Result<(), String> {
    if let Some(secret) = config
        .client_secret
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        parameters["SECRET_HASH"] = json!(cognito_secret_hash(
            username,
            &config.client_id,
            secret
        )?);
    }
    Ok(())
}

async fn cognito_user_password_auth(
    username: &str,
    password: &str,
) -> Result<CognitoSignIn, CognitoFailure> {
    let config = cognito_config()?;
    let mut auth_parameters = json!({
        "USERNAME": username,
        "PASSWORD": password
    });
    add_secret_hash(&mut auth_parameters, username, &config)?;

    let response = cognito_request(
        &config.region,
        "InitiateAuth",
        json!({
            "AuthFlow": "USER_PASSWORD_AUTH",
            "ClientId": config.client_id,
            "AuthParameters": auth_parameters
        }),
    )
    .await?;
    Ok(cognito_sign_in_step(response, username)?)
}

async fn cognito_software_token_mfa(
    challenge: &CognitoMfaChallenge,
    code: &str,
) -> Result<CognitoSignIn, CognitoFailure> {
    let config = cognito_config()?;
    let mut challenge_responses = json!({
        "USERNAME": challenge.username,
        "SOFTWARE_TOKEN_MFA_CODE": code
    });
    add_secret_hash(
        &mut challenge_responses,
        &challenge.username,
        &config,
    )?;

    let response = cognito_request(
        &config.region,
        "RespondToAuthChallenge",
        json!({
            "ChallengeName": "SOFTWARE_TOKEN_MFA",
            "ClientId": config.client_id,
            "Session": challenge.session,
            "ChallengeResponses": challenge_responses
        }),
    )
    .await?;
    Ok(cognito_sign_in_step(response, &challenge.username)?)
}

async fn cognito_request(
    region: &str,
    target: &str,
    request: Value,
) -> Result<CognitoAuthResponse, CognitoFailure> {
    let endpoint = format!("https://cognito-idp.{region}.amazonaws.com/");
    let response = reqwest::Client::new()
        .post(endpoint)
        .header(
            "X-Amz-Target",
            format!("AWSCognitoIdentityProviderService.{target}"),
        )
        .header("Content-Type", "application/x-amz-json-1.1")
        .json(&request)
        .send()
        .await
        .map_err(|error| format!("Cognito request failed: {error}"))?;

    let status = response.status();
    let body = response.text().await.map_err(|error| {
        format!("Cognito response read failed: {error}")
    })?;
    if !status.is_success() {
        return Err(cognito_failure(&body));
    }

    serde_json::from_str(&body).map_err(|error| {
        format!("Cognito response parse failed: {error}").into()
    })
}

fn cognito_failure(body: &str) -> CognitoFailure {
    let error = serde_json::from_str::<CognitoErrorResponse>(body).ok();
    let code_mismatch = error
        .as_ref()
        .and_then(|error| error.error_type.as_deref())
        .is_some_and(|kind| kind.ends_with("CodeMismatchException"));
    let message = error
        .and_then(|error| {
            error
                .message
                .or(error.error_type)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| "Cognito authentication failed.".to_string());
    CognitoFailure {
        message,
        code_mismatch,
    }
}

fn cognito_sign_in_step(
    response: CognitoAuthResponse,
    username: &str,
) -> Result<CognitoSignIn, String> {
    if let Some(auth) = response.authentication_result {
        if auth.access_token.is_none() {
            return Err(
                "Cognito did not return an access token.".to_string()
            );
        }
        return Ok(CognitoSignIn::Tokens(auth));
    }
    match (response.challenge_name.as_deref(), response.session) {
        (Some("SOFTWARE_TOKEN_MFA"), Some(session)) => {
            let username = response
                .challenge_parameters
                .and_then(|mut parameters| {
                    parameters.remove("USER_ID_FOR_SRP")
                })
                .unwrap_or_else(|| username.to_string());
            Ok(CognitoSignIn::MfaRequired(CognitoMfaChallenge {
                session,
                username,
            }))
        }
        (Some(challenge), _) => Err(format!(
            "Cognito returned unsupported challenge: {challenge}"
        )),
        (None, _) => Err("Cognito did not return tokens.".to_string()),
    }
}

fn env_first(names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .filter(|value| !value.is_empty())
}

fn cognito_secret_hash(
    username: &str,
    client_id: &str,
    client_secret: &str,
) -> Result<String, String> {
    let mut mac = HmacSha256::new_from_slice(client_secret.as_bytes())
        .map_err(|error| {
            format!("Invalid Cognito client secret: {error}")
        })?;
    mac.update(format!("{username}{client_id}").as_bytes());
    Ok(STANDARD.encode(mac.finalize().into_bytes()))
}

fn verify_pkce(code_verifier: &str, expected_challenge: &str) -> bool {
    let digest = Sha256::digest(code_verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest) == expected_challenge
}

fn redirect_with_code(
    redirect_uri: &str,
    code: &str,
    state: Option<&str>,
) -> Result<String, String> {
    let mut url = url::Url::parse(redirect_uri)
        .map_err(|error| format!("Invalid redirect_uri: {error}"))?;
    url.query_pairs_mut().append_pair("code", code);
    if let Some(state) = state {
        url.query_pairs_mut().append_pair("state", state);
    }
    Ok(url.to_string())
}

fn oauth_error_response(
    status: StatusCode,
    error: &str,
    description: &str,
) -> Response {
    (
        status,
        Json(json!({
            "error": error,
            "error_description": description
        })),
    )
        .into_response()
}

fn render_login_page(
    query: &McpOAuthAuthorizeQuery,
    error: Option<&str>,
) -> String {
    render_authorize_page(
        query,
        error,
        "Sign in with your Library account to authorize this MCP client.",
        r#"<label for="username">Username or email</label>
      <input id="username" name="username" type="text" autocomplete="username" required autofocus>
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required>
      <button type="submit">Sign in</button>"#,
    )
}

fn render_mfa_page(
    query: &McpOAuthAuthorizeQuery,
    challenge: &CognitoMfaChallenge,
    error: Option<&str>,
) -> String {
    let fields = format!(
        r#"<input type="hidden" name="mfa_session" value="{}">
      <input type="hidden" name="mfa_username" value="{}">
      <label for="mfa_code">Authentication code</label>
      <input id="mfa_code" name="mfa_code" type="text" inputmode="numeric" pattern="[0-9]{{6}}" maxlength="6" autocomplete="one-time-code" required autofocus>
      <button type="submit">Verify</button>"#,
        html_escape(&challenge.session),
        html_escape(&challenge.username),
    );
    render_authorize_page(
        query,
        error,
        "Enter the 6-digit code from your authenticator app.",
        &fields,
    )
}

fn render_authorize_page(
    query: &McpOAuthAuthorizeQuery,
    error: Option<&str>,
    lead: &str,
    fields: &str,
) -> String {
    let error_html = error
        .map(|message| {
            format!("<p class=\"error\">{}</p>", html_escape(message))
        })
        .unwrap_or_default();
    let hidden = |name: &str, value: &str| {
        format!(
            "<input type=\"hidden\" name=\"{}\" value=\"{}\">",
            html_escape(name),
            html_escape(value)
        )
    };
    let optional_hidden = |name: &str, value: &Option<String>| {
        value
            .as_deref()
            .map(|value| hidden(name, value))
            .unwrap_or_default()
    };

    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Library MCP Login</title>
  <style>
    :root {{ color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
    body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f7f9; color: #17181c; }}
    main {{ width: min(420px, calc(100vw - 32px)); background: #fff; border: 1px solid #d9dde5; border-radius: 8px; padding: 28px; box-shadow: 0 16px 40px rgba(20, 28, 40, .08); }}
    h1 {{ font-size: 22px; margin: 0 0 6px; letter-spacing: 0; }}
    p {{ margin: 0 0 20px; color: #596070; line-height: 1.5; }}
    label {{ display: block; font-size: 13px; font-weight: 650; margin: 16px 0 6px; }}
    input[type="text"], input[type="password"] {{ box-sizing: border-box; width: 100%; height: 42px; border: 1px solid #c9ced8; border-radius: 6px; padding: 0 12px; font-size: 15px; }}
    button {{ width: 100%; height: 42px; margin-top: 22px; border: 0; border-radius: 6px; background: #17181c; color: #fff; font-weight: 700; font-size: 15px; cursor: pointer; }}
    .error {{ margin: 0 0 16px; color: #b42318; background: #fff1f0; border: 1px solid #ffccc7; border-radius: 6px; padding: 10px 12px; }}
  </style>
</head>
<body>
  <main>
    <h1>Library MCP</h1>
    <p>{lead}</p>
    {error_html}
    <form method="post" action="/mcp/oauth/authorize">
      {}
      {}
      {}
      {}
      {}
      {}
      {}
      {}
      {fields}
    </form>
  </main>
</body>
</html>"#,
        hidden("response_type", &query.response_type),
        hidden("client_id", &query.client_id),
        hidden("redirect_uri", &query.redirect_uri),
        hidden("code_challenge", &query.code_challenge),
        hidden("code_challenge_method", &query.code_challenge_method),
        optional_hidden("state", &query.state),
        optional_hidden("scope", &query.scope),
        optional_hidden("resource", &query.resource),
    )
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cognito_response(body: Value) -> CognitoAuthResponse {
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn a_software_token_challenge_asks_for_the_authenticator_code() {
        let step = cognito_sign_in_step(
            cognito_response(json!({
                "ChallengeName": "SOFTWARE_TOKEN_MFA",
                "Session": "cognito\"session",
                "ChallengeParameters": { "USER_ID_FOR_SRP": "person" }
            })),
            "person@example.test",
        )
        .unwrap();
        let CognitoSignIn::MfaRequired(challenge) = step else {
            panic!("expected an MFA challenge, got {step:?}");
        };
        assert_eq!(challenge.username, "person");

        let query: McpOAuthAuthorizeQuery = serde_json::from_value(json!({
            "response_type": "code",
            "client_id": "client",
            "redirect_uri": "https://client.example.test/callback",
            "code_challenge": "challenge",
            "code_challenge_method": "S256"
        }))
        .unwrap();
        let page = render_mfa_page(&query, &challenge, None);
        assert!(page.contains(
            "name=\"mfa_session\" value=\"cognito&quot;session\""
        ));
        assert!(page.contains("name=\"mfa_code\""));
        assert!(page.contains("name=\"client_id\" value=\"client\""));
        assert!(!page.contains("name=\"password\""));
    }

    #[test]
    fn other_challenges_stay_unsupported() {
        let error = cognito_sign_in_step(
            cognito_response(json!({
                "ChallengeName": "NEW_PASSWORD_REQUIRED",
                "Session": "session"
            })),
            "person",
        )
        .unwrap_err();
        assert!(error.contains("NEW_PASSWORD_REQUIRED"));
    }

    #[test]
    fn only_a_wrong_code_keeps_the_challenge_open() {
        assert!(
            cognito_failure(r#"{"__type":"CodeMismatchException"}"#)
                .code_mismatch
        );
        assert!(
            !cognito_failure(r#"{"__type":"NotAuthorizedException"}"#)
                .code_mismatch
        );
    }

    #[tokio::test]
    async fn notification_http_response_is_accepted_without_body() {
        use axum::body::to_bytes;

        let response = into_http_response(Ok(None));

        assert_eq!(response.status(), StatusCode::ACCEPTED);
        assert!(to_bytes(response.into_body(), 1)
            .await
            .unwrap()
            .is_empty());
    }

    #[test]
    fn oauth_read_scope_hides_writes_and_rejects_direct_write_calls() {
        let mut auth = McpAuthContext::accepted_without_executor(true);
        auth.oauth_scopes = Some(oauth_resource::Scopes {
            read: true,
            write: false,
        });
        assert!(!auth.can_use_write_tools());
        let list = scoped_tools_list(&auth);
        let names = list["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert!(names.contains(&"get_data"));
        assert!(!names.contains(&"create_data"));
        assert!(names.contains(&"list_record_branches"));
        assert!(names.contains(&"get_record_branch"));
        for name in [
            "create_record_branch",
            "edit_record_branch",
            "review_record_branch",
        ] {
            assert!(!names.contains(&name));
            assert!(!auth.allows_tool(name));
        }
        for tool in tools_list_result(true)["tools"].as_array().unwrap() {
            let name = tool["name"].as_str().unwrap();
            let request = JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(1)),
                method: "tools/call".into(),
                params: Some(json!({"name":name})),
            };
            assert_eq!(
                auth.allows_tool(name),
                tool["annotations"]["readOnlyHint"] == true,
                "{name}"
            );
            assert_eq!(
                missing_oauth_scope(&auth, &request),
                if is_read_tool(name) {
                    None
                } else {
                    Some("mcp:write")
                },
                "{name}"
            );
        }
        let response =
            insufficient_scope_response(&HeaderMap::new(), "mcp:write");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(response.headers()[WWW_AUTHENTICATE]
            .to_str()
            .unwrap()
            .contains("insufficient_scope"));
        assert!(McpAuthContext::accepted_without_executor(true)
            .can_use_write_tools());
    }

    /// `create_org` is offered exactly where it can succeed. A client's
    /// token is addressed to Library, whichever companies it was granted,
    /// and tachyon creates an organization for its holder only.
    #[test]
    fn create_org_is_offered_only_with_a_credential_tachyon_accepts() {
        use crate::sdk_auth::mcp_exchange::tests::{
            choosing, older_connection, user, LIBRARY, NESTED,
        };
        let sdk = SdkAuthApp::new(
            "http://localhost".to_string(),
            &LIBRARY.parse().unwrap(),
            "service-token",
        );
        for (token, offered) in [
            (choosing(&[NESTED]), false),
            (choosing(&[LIBRARY]), false),
            (older_connection(), false),
            ("session-jwt".to_string(), true),
        ] {
            let executor = LibraryExecutor {
                inner: LibraryExecutorKind::User(Box::new(user(&[]))),
                original_token: Some(token.clone()),
            };
            let caller_auth = executor.caller_auth_app(&sdk).unwrap();
            let auth = McpAuthContext::authenticated(executor, caller_auth);
            let listed = scoped_tools_list(&auth);
            let names: Vec<&str> = listed["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap())
                .collect();
            assert_eq!(names.contains(&"create_org"), offered, "{token}");
            // Nothing else is withheld.
            for name in ["update_org", "create_repo", "list_orgs"] {
                assert!(names.contains(&name), "{token} {name}");
                assert!(auth.refusal(name).is_none(), "{token} {name}");
            }
            let refusal = auth.refusal("create_org");
            assert_eq!(refusal.is_none(), offered, "{token}");
            if let Some(refusal) = refusal {
                let message = refusal["message"].as_str().unwrap();
                assert!(message.contains(MCP_WEBSITE_URL), "{message}");
            }
        }
    }

    #[test]
    fn every_tool_has_a_unique_human_readable_title() {
        let result = tools_list_result(true);
        let mut titles = std::collections::HashSet::new();
        for tool in result["tools"].as_array().unwrap() {
            let name = tool["name"].as_str().unwrap();
            let title = tool["title"].as_str().unwrap();
            assert_ne!(title, name, "{name} has no title");
            assert_eq!(tool["annotations"]["title"], title, "{name}");
            assert!(titles.insert(title), "duplicate title: {title}");
        }
    }

    #[test]
    fn tool_annotations_distinguish_creation_from_destructive_writes() {
        let tools = tools_list_result(true);
        let annotations = |name: &str| {
            tools["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|tool| tool["name"] == name)
                .unwrap()["annotations"]
                .clone()
        };

        assert_eq!(annotations("get_data")["readOnlyHint"], true);
        assert_eq!(annotations("get_data")["destructiveHint"], false);
        assert_eq!(annotations("get_data")["openWorldHint"], true);
        assert_eq!(annotations("get_me")["openWorldHint"], false);
        assert_eq!(annotations("list_orgs")["openWorldHint"], false);
        assert_eq!(annotations("search_repos")["openWorldHint"], false);
        assert_eq!(annotations("create_data")["readOnlyHint"], false);
        assert_eq!(annotations("create_data")["destructiveHint"], false);
        assert_eq!(
            annotations("create_share_link")["destructiveHint"],
            false
        );
        assert_eq!(annotations("list_share_links")["readOnlyHint"], true);
        assert_eq!(
            annotations("list_share_links")["destructiveHint"],
            false
        );
        assert_eq!(annotations("update_data")["destructiveHint"], true);
        assert_eq!(annotations("delete_data")["destructiveHint"], true);
        assert_eq!(
            annotations("revoke_share_link")["destructiveHint"],
            true
        );
    }

    /// Connector directories refuse a publish, share or permanent delete that
    /// reads like a routine edit, and people approve a call by this text.
    #[test]
    fn tools_that_publish_or_delete_say_so() {
        let tools = tools_list_result(true);
        let tools = tools["tools"].as_array().unwrap();
        for tool in tools {
            let name = tool["name"].as_str().unwrap();
            let description = tool["description"].as_str().unwrap();
            if tool["inputSchema"]["properties"]["is_public"].is_object() {
                assert!(
                    description.contains("anyone on the web"),
                    "{name}"
                );
            }
            if name.starts_with("delete_") {
                assert!(description.contains("undo"), "{name}");
            }
            if name.starts_with("upload_") {
                assert!(description.contains("Anyone who has"), "{name}");
            }
        }
    }

    #[test]
    fn authenticated_tools_list_describes_all_outputs() {
        let expected = [
            "get_me",
            "list_orgs",
            "list_repos",
            "get_org",
            "search_repos",
            "get_repo",
            "list_data",
            "search_data",
            "get_data",
            "list_record_branches",
            "get_record_branch",
            "create_record_branch",
            "edit_record_branch",
            "review_record_branch",
            "list_properties",
            "get_property",
            "list_sources",
            "get_source",
            "rename_repo",
            "upsert_data",
            "create_share_link",
            "list_share_links",
            "revoke_share_link",
            "create_org",
            "update_org",
            "create_repo",
            "update_repo",
            "delete_repo",
            "create_data",
            "update_data",
            "delete_data",
            "create_property",
            "update_property",
            "delete_property",
            "create_source",
            "update_source",
            "delete_source",
            "upload_image",
            "upload_media",
        ];
        let result = tools_list_result(true);
        let tools = result["tools"].as_array().expect("tools list");

        assert_eq!(tools.len(), expected.len());
        for name in expected {
            let tool = tools
                .iter()
                .find(|tool| tool["name"] == name)
                .unwrap_or_else(|| panic!("missing tool {name}"));
            let schema = &tool["outputSchema"];
            assert_eq!(schema["type"], "object", "{name}");
            assert!(schema["properties"].is_object(), "{name}");
            assert!(
                schema["required"]
                    .as_array()
                    .is_some_and(|required| !required.is_empty()),
                "{name}"
            );
        }
    }

    #[test]
    fn representative_tool_results_match_their_output_schemas() {
        let organization = json!({
            "id": "tn_01example",
            "username": "example",
            "name": "Example",
            "description": null,
            "website": null
        });
        let repo = json!({
            "id": "repo_01example",
            "org": "example",
            "username": "notes",
            "name": "Notes",
            "is_public": false,
            "description": null,
            "tags": ["demo"]
        });
        let paginator = json!({
            "current_page": 1,
            "items_per_page": 20,
            "total_items": 1,
            "total_pages": 1
        });
        let data_summary = json!({
            "id": "data_01example",
            "title": "Example data",
            "url": "https://library.example.test/example/notes/data_01example"
        });
        let property = json!({
            "id": "prop_01example",
            "name": "Status",
            "display_name": "Status",
            "property_type": "SELECT",
            "meta": null
        });
        let source = json!({
            "id": "src_01example",
            "repo_id": "repo_01example",
            "name": "Reference",
            "url": "https://example.test/reference"
        });
        let share_link = json!({
            "id": "sl_01example",
            "name": "Reviewer",
            "data_id": "data_01example",
            "created_at": "2026-09-11T00:00:00Z",
            "revoked_at": null,
            "active": true
        });
        let data = json!({
            "id": "data_01example",
            "title": "Example data",
            "markdown": "# Example data",
            "url": "https://library.example.test/example/notes/data_01example",
            "record_version": "1",
            "property_data": [{
                "property_id": "prop_01example",
                "value_type": "string",
                "value": "value"
            }]
        });
        let data_with_property_count = json!({
            "id": "data_01example",
            "title": "Example data",
            "markdown": "# Example data",
            "url": "https://library.example.test/example/notes/data_01example",
            "record_version": "1",
            "property_data": [{
                "property_id": "prop_01example",
                "value_type": "string",
                "value": "value"
            }],
            "property_count": 1
        });

        let representative_results = vec![
            (
                "get_me",
                json!({
                    "id": "us_01example",
                    "type": "user",
                    "name": "Example User",
                    "username": "example"
                }),
            ),
            (
                "list_orgs",
                json!({
                    "organizations": [organization.clone()],
                    "paginator": paginator.clone()
                }),
            ),
            (
                "list_repos",
                json!({
                    "repos": [repo.clone()],
                    "paginator": paginator.clone()
                }),
            ),
            (
                "get_org",
                json!({
                    "organization": organization.clone(),
                    "repos": [repo.clone()]
                }),
            ),
            ("search_repos", json!({ "repos": [repo.clone()] })),
            ("get_repo", json!({ "repo": repo.clone() })),
            (
                "list_data",
                json!({
                    "data": [data_summary.clone()],
                    "paginator": paginator.clone()
                }),
            ),
            (
                "search_data",
                json!({
                    "data": [data_summary.clone()],
                    "paginator": paginator.clone()
                }),
            ),
            ("get_data", json!({ "data": data.clone() })),
            (
                "list_properties",
                json!({ "properties": [property.clone()] }),
            ),
            ("get_property", json!({ "property": property.clone() })),
            ("list_sources", json!({ "sources": [source.clone()] })),
            ("get_source", json!({ "source": source.clone() })),
            ("rename_repo", json!({ "repo": repo.clone() })),
            (
                "upsert_data",
                json!({
                    "data": data.clone(),
                    "url": "https://library.example.test/example/notes/data_01example",
                    "outcome": "updated",
                    "warnings": [{
                        "key": "reviewer",
                        "reason": "no property with this name; value skipped"
                    }]
                }),
            ),
            (
                "create_share_link",
                json!({
                    "share_link": share_link.clone(),
                    "url": "https://library.example.test/s/share-token",
                    "token": "share-token"
                }),
            ),
            (
                "list_share_links",
                json!({ "share_links": [share_link.clone()] }),
            ),
            (
                "revoke_share_link",
                json!({ "share_link": share_link.clone() }),
            ),
            (
                "create_org",
                json!({ "organization": organization.clone() }),
            ),
            (
                "update_org",
                json!({ "organization": organization.clone() }),
            ),
            ("create_repo", json!({ "repo": repo.clone() })),
            ("update_repo", json!({ "repo": repo.clone() })),
            ("delete_repo", json!({ "deleted": true })),
            (
                "create_data",
                json!({
                    "data": data_with_property_count.clone(),
                    "url": "https://library.example.test/example/notes/data_01example",
                    "warnings": []
                }),
            ),
            (
                "update_data",
                json!({
                    "data": data_with_property_count.clone(),
                    "url": "https://library.example.test/example/notes/data_01example",
                    "warnings": []
                }),
            ),
            ("delete_data", json!({ "deleted": true })),
            ("create_property", json!({ "property": property.clone() })),
            ("update_property", json!({ "property": property.clone() })),
            (
                "delete_property",
                json!({ "deleted": true, "property": property.clone() }),
            ),
            ("create_source", json!({ "source": source.clone() })),
            ("update_source", json!({ "source": source.clone() })),
            ("delete_source", json!({ "deleted": true })),
            (
                "upload_image",
                json!({
                    "id": "0123456789abcdef0123456789abcdef.png",
                    "url": "https://api.example.test/v1beta/repos/example/notes/images/0123456789abcdef0123456789abcdef.png",
                    "markdown": "![](https://api.example.test/v1beta/repos/example/notes/images/0123456789abcdef0123456789abcdef.png)"
                }),
            ),
            (
                "upload_media",
                json!({
                    "id": "0123456789abcdef0123456789abcdef.mp4",
                    "url": "https://api.example.test/v1beta/repos/example/notes/images/0123456789abcdef0123456789abcdef.mp4"
                }),
            ),
        ];
        let result = tools_list_result(true);
        let tools = result["tools"].as_array().expect("tools list");

        for (name, result) in representative_results {
            let schema = &tools
                .iter()
                .find(|tool| tool["name"] == name)
                .unwrap_or_else(|| panic!("missing tool {name}"))
                ["outputSchema"];
            assert_json_matches_schema(schema, &result, name);
        }
    }

    fn assert_json_matches_schema(
        schema: &Value,
        value: &Value,
        context: &str,
    ) {
        if let Some(types) = schema["type"].as_array() {
            assert!(
                types.iter().any(|typ| type_matches(typ, value)),
                "{context}: value {value} does not match {schema}"
            );
        } else if schema["type"].is_string() {
            assert!(
                type_matches(&schema["type"], value),
                "{context}: value {value} does not match {schema}"
            );
        }

        if let Some(enums) = schema["enum"].as_array() {
            assert!(
                enums.iter().any(|candidate| candidate == value),
                "{context}: value {value} is outside {enums:?}"
            );
        }

        if schema["type"] == "object" {
            let object = value
                .as_object()
                .unwrap_or_else(|| panic!("{context}: expected object"));
            let properties = schema["properties"]
                .as_object()
                .expect("object schema properties");
            for required in schema["required"]
                .as_array()
                .expect("object schema required")
            {
                let required = required.as_str().expect("required field");
                assert!(
                    object.contains_key(required),
                    "{context}: missing required field {required}"
                );
            }
            for (name, property_schema) in properties {
                if let Some(property) = object.get(name) {
                    assert_json_matches_schema(
                        property_schema,
                        property,
                        &format!("{context}.{name}"),
                    );
                }
            }
        } else if schema["type"] == "array" {
            let items = value
                .as_array()
                .unwrap_or_else(|| panic!("{context}: expected array"));
            for item in items {
                assert_json_matches_schema(
                    &schema["items"],
                    item,
                    &format!("{context}[]"),
                );
            }
        }
    }

    fn type_matches(schema_type: &Value, value: &Value) -> bool {
        match schema_type.as_str() {
            Some("object") => value.is_object(),
            Some("array") => value.is_array(),
            Some("string") => value.is_string(),
            Some("integer") => value.is_i64() || value.is_u64(),
            Some("number") => value.is_number(),
            Some("boolean") => value.is_boolean(),
            Some("null") => value.is_null(),
            _ => false,
        }
    }

    #[tokio::test]
    async fn openai_apps_challenge_returns_exact_token_or_not_found() {
        use axum::body::to_bytes;

        let response = openai_apps_challenge_response(None);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        let response =
            openai_apps_challenge_response(Some("challenge-token".into()));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            to_bytes(response.into_body(), 1024).await.unwrap(),
            "challenge-token"
        );
    }

    #[test]
    fn oauth_write_scope_does_not_grant_read_access() {
        let mut auth = McpAuthContext::accepted_without_executor(true);
        auth.oauth_scopes = Some(oauth_resource::Scopes {
            read: false,
            write: true,
        });
        assert!(auth.can_use_write_tools());
        assert!(!auth.allows_tool("get_data"));
        assert!(!auth.allows_tool("get_me"));
        assert!(auth.allows_tool("create_data"));
        assert!(!McpAuthContext::anonymous().can_use_write_tools());
    }

    // Run environment-dependent handlers in a subprocess so parallel tests
    // never observe a temporary production-like OAuth configuration.
    #[test]
    fn external_oauth_http_contract_subprocess() {
        let result =
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "handler::mcp::tests::external_oauth_http_contract",
                    "--nocapture",
                ])
                .env("PLT4366_HTTP_TEST", "1")
                .env_remove("MCP_AUTHORIZATION_SERVERS")
                .env(
                    "MCP_AUTHORIZATION_SERVER",
                    "https://issuer.example.test",
                )
                .env(
                    "MCP_OAUTH_JWKS_URL",
                    "https://issuer.example.test/oauth2/jwks",
                )
                .env("MCP_RESOURCE_URL", "https://library.example.test/mcp")
                .env(
                    "MCP_RESOURCE_ALIAS_URL",
                    "https://api.example.test/mcp",
                )
                .env("MCP_AUTH_REQUIRED", "true")
                .output()
                .unwrap();
        assert!(
            result.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
    }

    #[tokio::test]
    async fn external_oauth_http_contract() {
        if std::env::var("PLT4366_HTTP_TEST").as_deref() != Ok("1") {
            return;
        }
        use axum::{
            body::{to_bytes, Body},
            http::Request,
            routing::{get, post},
            Router,
        };
        use tower::ServiceExt;
        // Clients decide whether a server uses OAuth from the very first
        // request, so discovery itself must be challenged.
        let mut with_bearer = HeaderMap::new();
        with_bearer.insert(
            AUTHORIZATION,
            HeaderValue::from_static("Bearer token"),
        );
        for method in ["initialize", "tools/list"] {
            let request = JsonRpcRequest {
                jsonrpc: Some("2.0".into()),
                id: Some(json!(1)),
                method: method.into(),
                params: None,
            };
            assert!(
                should_challenge(&HeaderMap::new(), &request),
                "anonymous {method}"
            );
            assert!(
                !should_challenge(&with_bearer, &request),
                "bearer {method}"
            );
        }
        let router = Router::new()
            .route("/metadata", get(protected_resource_metadata))
            .route(
                "/discovery",
                get(mcp_oauth_authorization_server_metadata),
            )
            .route("/register", post(mcp_oauth_register))
            .route(
                "/authorize",
                get(mcp_oauth_authorize).post(mcp_oauth_authorize_submit),
            )
            .route("/token", post(mcp_oauth_token));
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/metadata")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let metadata: Value = serde_json::from_slice(
            &to_bytes(response.into_body(), 8192).await.unwrap(),
        )
        .unwrap();
        assert_eq!(
            metadata["authorization_servers"],
            json!(["https://issuer.example.test"])
        );
        assert_eq!(
            metadata["resource"],
            "https://library.example.test/mcp"
        );
        assert_eq!(
            metadata["scopes_supported"],
            json!(["openid", "profile", "email", "mcp:read", "mcp:write"])
        );
        let alias = "https://api.example.test/mcp";
        let primary = "https://library.example.test/mcp";
        for (host, expected) in [
            ("api.example.test", alias),
            ("API.EXAMPLE.TEST", alias),
            ("library.example.test", primary),
            ("api.example.test.attacker.test", primary),
            ("api.example.test, other.example.test", primary),
        ] {
            let request = Request::builder()
                .uri("/metadata")
                .header("host", "origin.example.test")
                .header("x-forwarded-host", host)
                .body(Body::empty())
                .unwrap();
            let headers = request.headers();
            assert_eq!(
                oauth_resource::Config::for_request(headers)
                    .unwrap()
                    .resource,
                expected
            );
            if expected == alias {
                for response in [
                    auth_challenge_response(headers),
                    insufficient_scope_response(headers, "mcp:write"),
                ] {
                    assert!(response.headers()[WWW_AUTHENTICATE].to_str().unwrap()
                        .contains("https://api.example.test/.well-known/oauth-protected-resource/mcp"));
                }
            }
            let response = router.clone().oneshot(request).await.unwrap();
            let body = to_bytes(response.into_body(), 8192).await.unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&body).unwrap()["resource"],
                expected
            );
        }
        assert_eq!(
            oauth_resource::Config::for_exchanged_token()
                .unwrap()
                .resource,
            "https://library.example.test"
        );
        let mut direct = HeaderMap::new();
        direct.insert("host", "api.example.test".parse().unwrap());
        assert_eq!(request_alias(&direct).as_deref(), Some(alias));
        std::env::set_var(
            "MCP_RESOURCE_ALIAS_URL",
            "https://user@api.example.test/mcp",
        );
        assert!(request_alias(&direct).is_none());
        std::env::remove_var("MCP_RESOURCE_ALIAS_URL");
        assert!(request_alias(&direct).is_none());
        let query = "response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fclient.example.test%2Fcallback&code_challenge=test&code_challenge_method=S256";
        for (method, uri, content_type, body) in [
            ("GET", "/discovery".to_string(), "application/json", String::new()),
            ("POST", "/register".to_string(), "application/json", "{\"redirect_uris\":[\"https://client.example.test/callback\"]}".to_string()),
            ("GET", format!("/authorize?{query}"), "application/json", String::new()),
            ("POST", "/authorize".to_string(), "application/x-www-form-urlencoded", format!("{query}&username=test&password=test")),
            ("POST", "/token".to_string(), "application/x-www-form-urlencoded", "grant_type=authorization_code&code=test".to_string()),
        ] {
            let response = router.clone().oneshot(Request::builder().method(method).uri(&uri).header("content-type", content_type).body(Body::from(body)).unwrap()).await.unwrap();
            assert_eq!(response.status(), StatusCode::GONE, "{method} {uri}");
        }
        std::env::set_var("MCP_AUTHORIZATION_SERVER", "");
        let response = router
            .oneshot(
                Request::builder()
                    .uri("/metadata")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    /// A `pk_` key is verified against the organization that issued it,
    /// and only `tools/call` names one in its arguments. Without this
    /// header there is nothing for `tools/list` to verify against, so an
    /// operator checking a key's reach saw the anonymous tool list no
    /// matter how privileged the key was.
    #[test]
    fn an_operator_id_header_names_the_organization_to_verify_against() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-operator-id",
            "tn_01kxz0ytmhnab5vh53011cwctj".parse().unwrap(),
        );

        let operator_id = operator_id_header(&headers);

        assert_eq!(
            operator_id.map(|id| id.to_string()).as_deref(),
            Some("tn_01kxz0ytmhnab5vh53011cwctj")
        );
    }

    #[test]
    fn a_missing_or_blank_operator_id_header_names_nothing() {
        assert!(operator_id_header(&HeaderMap::new()).is_none());

        let mut headers = HeaderMap::new();
        headers.insert("x-operator-id", "   ".parse().unwrap());
        assert!(operator_id_header(&headers).is_none());
    }

    #[test]
    fn request_org_hint_only_reads_tool_call_arguments() {
        // `tools/list` carries no arguments, which is precisely why the
        // header fallback above exists.
        let list = JsonRpcRequest {
            jsonrpc: Some("2.0".to_string()),
            id: Some(json!(1)),
            method: "tools/list".to_string(),
            params: None,
        };

        assert_eq!(request_org_hint(&list), None);
    }

    #[test]
    fn tools_list_includes_library_data_tools() {
        let result = tools_list_result(false);
        let tools = result["tools"].as_array().expect("tools list");
        let names = tools
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect::<Vec<_>>();

        assert!(names.contains(&"list_data"));
        assert!(names.contains(&"search_data"));
        assert!(names.contains(&"get_data"));
        assert!(!names.contains(&"create_data"));
    }

    #[test]
    fn authenticated_tools_list_includes_write_tool() {
        let result = tools_list_result(true);
        let tools = result["tools"].as_array().expect("tools list");
        let names = tools
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect::<Vec<_>>();

        assert!(names.contains(&"create_data"));
    }

    /// A record fetched as Markdown has to be writable the same way, and
    /// its title comes from the document, so `name` cannot be required.
    #[test]
    fn data_writes_accept_a_markdown_document_instead_of_typed_values() {
        let result = tools_list_result(true);
        let tools = result["tools"].as_array().expect("tools list");

        for name in ["create_data", "update_data", "upsert_data"] {
            let schema = &tools
                .iter()
                .find(|tool| tool["name"] == name)
                .unwrap_or_else(|| panic!("missing tool {name}"))
                ["inputSchema"];
            assert_eq!(
                schema["properties"]["markdown"]["type"], "string",
                "{name}"
            );
            let required = schema["required"]
                .as_array()
                .unwrap_or_else(|| panic!("{name} required"));
            assert!(!required.contains(&json!("name")), "{name}");
        }
    }

    #[test]
    fn upload_image_reads_plain_base64_and_data_urls() {
        let (media_type, bytes) =
            decode_image_data("iVBO\nRw==").expect("plain base64");
        assert_eq!(media_type, None);
        assert_eq!(bytes, STANDARD.decode("iVBORw==").unwrap());

        let (media_type, bytes) =
            decode_image_data("data:image/webp;base64,UklGRg==")
                .expect("data url");
        assert_eq!(media_type.as_deref(), Some("image/webp"));
        assert_eq!(bytes, b"RIFF");

        assert!(decode_image_data("data:image/png,raw").is_err());
        assert!(decode_image_data("not base64!").is_err());
    }

    #[test]
    fn upload_image_is_a_write_tool_that_requires_auth() {
        assert!(!is_read_tool("upload_image"));
        assert!(requires_auth_tool("upload_image"));
        assert!(!tools_list_result(false)["tools"]
            .as_array()
            .expect("tools")
            .iter()
            .any(|tool| tool["name"] == "upload_image"));
    }

    #[test]
    fn initialize_advertises_tools_capability() {
        let result = initialize_result();

        assert_eq!(result["serverInfo"]["name"], "library-mcp");
        assert_eq!(result["serverInfo"]["title"], "Library");
        assert_eq!(
            result["serverInfo"]["icons"][0]["src"],
            "https://app.txlibrary.com/apple-touch-icon.png"
        );
        assert!(!result["instructions"]
            .as_str()
            .expect("instructions")
            .is_empty());
        assert!(result["capabilities"]["tools"].is_object());
    }

    #[test]
    fn tool_text_result_serializes_pretty_json() {
        let result = tool_text_result(json!({ "ok": true }));

        assert_eq!(result["content"][0]["type"], "text");
        assert!(result["content"][0]["text"]
            .as_str()
            .expect("text")
            .contains("\"ok\": true"));
        assert_eq!(result["structuredContent"], json!({ "ok": true }));
    }
}

#[cfg(test)]
#[path = "mcp_tests.rs"]
mod workflow_tests;

#[cfg(test)]
#[path = "mcp_exchange_db_tests.rs"]
mod mcp_exchange_db_tests;
