use super::{
    library_executor_extractor::LibraryExecutor,
    record_context::private_json,
};
use crate::{
    app::LibraryApp,
    sdk_auth::{caller_token_scope, SdkAuthApp},
    usecase::{
        install_repo_template::{InstallTemplate, InstalledTemplateRepo},
        repo_templates::{
            ListTemplates, TemplateCaller, TemplateCard, TemplateContent,
            TemplateDetail, TemplateDraft, TemplatePage,
        },
        LibraryOrg,
    },
};
use axum::{
    extract::{
        rejection::JsonRejection, DefaultBodyLimit, Extension, Path, Query,
    },
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tracing::Instrument;
use utoipa::ToSchema;

/// Leaves room around the 1 MiB that a manifest itself may have.
const MAX_REQUEST_BYTES: usize = 3 * 512 * 1024;

pub fn template_body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(MAX_REQUEST_BYTES)
}

#[derive(Debug, Deserialize)]
pub struct TemplateListParams {
    category: Option<String>,
    q: Option<String>,
    org: Option<String>,
    lang: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct TemplateRevision {
    revision: u32,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TemplateDraftRequest {
    /// Usernames of repositories in the organization.
    repos: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TemplateInstallResponse {
    repos: Vec<InstalledTemplateRepo>,
}

/// axum answers 422 or 413 to a body it cannot use, and with plain text.
fn body<T>(payload: Result<Json<T>, JsonRejection>) -> errors::Result<T> {
    payload
        .map(|Json(value)| value)
        .map_err(|error| errors::Error::bad_request(error.body_text()))
}

fn caller(
    executor: &LibraryExecutor,
    sdk: &SdkAuthApp,
    org: LibraryOrg,
) -> errors::Result<TemplateCaller> {
    Ok(TemplateCaller {
        auth: executor.caller_auth_app(sdk)?.auth_app(),
        executor: Arc::new(executor.clone()),
        tenancy: org,
    })
}

// The two reads take no executor, so that a stale credential cannot stand
// in the way of a public page.

#[utoipa::path(
    get, path = "/v1beta/templates",
    params(
        ("category" = Option<String>, Query, description = "project, sales, meetings, knowledge, operations or other"),
        ("q" = Option<String>, Query, description = "Text in the title, description or repository names"),
        ("org" = Option<String>, Query, description = "Username of the publishing organization"),
        ("lang" = Option<String>, Query, description = "Language of the official templates, such as ja. English when there is none"),
        ("cursor" = Option<String>, Query, description = "nextCursor of the previous page"),
        ("limit" = Option<u32>, Query, description = "1 to 50")
    ),
    responses((status = 200, description = "Published repository templates, newest first", body = TemplatePage),
        (status = 400, description = "Invalid filter"))
)]
pub async fn list_repo_templates(
    Query(params): Query<TemplateListParams>,
    Extension(app): Extension<Arc<LibraryApp>>,
) -> errors::Result<Json<TemplatePage>> {
    let TemplateListParams {
        category,
        q,
        org,
        lang,
        cursor,
        limit,
    } = params;
    Ok(Json(
        app.repo_templates
            .list(ListTemplates {
                category,
                q,
                org,
                lang,
                cursor,
                limit,
            })
            .await?,
    ))
}

#[utoipa::path(
    get, path = "/v1beta/templates/{template_id}",
    params(("template_id" = String, Path)),
    responses((status = 200, description = "A repository template with its content", body = TemplateDetail),
        (status = 404, description = "Unknown or no longer available"))
)]
pub async fn get_repo_template(
    Path(id): Path<String>,
    Extension(app): Extension<Arc<LibraryApp>>,
) -> errors::Result<Json<TemplateDetail>> {
    Ok(Json(app.repo_templates.get(&id).await?))
}

#[utoipa::path(
    post, path = "/v1beta/orgs/{org}/template-drafts",
    params(("org" = String, Path)),
    request_body = TemplateDraftRequest,
    responses((status = 200, description = "The structure of the repositories, to review before publishing. Nothing is stored", body = TemplateDraft),
        (status = 400, description = "The repositories cannot be made into a template"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Editing rights on every repository required"),
        (status = 404, description = "Repository not found"))
)]
pub async fn draft_repo_template(
    Path(owner): Path<String>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    payload: Result<Json<TemplateDraftRequest>, JsonRejection>,
) -> errors::Result<impl IntoResponse> {
    let caller = caller(&executor, &sdk, org)?;
    let TemplateDraftRequest { repos } = body(payload)?;
    Ok(private_json(
        app.repo_templates.draft(&caller, &owner, &repos).await?,
    ))
}

#[utoipa::path(
    post, path = "/v1beta/orgs/{org}/templates",
    params(("org" = String, Path)),
    request_body = TemplateContent,
    responses((status = 200, description = "Published for everyone", body = TemplateCard),
        (status = 400, description = "Invalid template"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Organization editing rights required"))
)]
pub async fn publish_repo_template(
    Path(owner): Path<String>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    payload: Result<Json<TemplateContent>, JsonRejection>,
) -> errors::Result<impl IntoResponse> {
    let caller = caller(&executor, &sdk, org)?;
    Ok(private_json(
        app.repo_templates
            .publish(&caller, &owner, body(payload)?)
            .await?,
    ))
}

#[utoipa::path(
    put, path = "/v1beta/orgs/{org}/templates/{template_id}",
    params(("org" = String, Path), ("template_id" = String, Path), ("revision" = u32, Query, description = "Last seen revision")),
    request_body = TemplateContent,
    responses((status = 200, description = "Replaced", body = TemplateCard),
        (status = 400, description = "Invalid template"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Organization editing rights required"),
        (status = 409, description = "Template changed or no longer available"))
)]
#[allow(clippy::too_many_arguments)]
pub async fn update_repo_template(
    Path((owner, id)): Path<(String, String)>,
    Query(query): Query<TemplateRevision>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    payload: Result<Json<TemplateContent>, JsonRejection>,
) -> errors::Result<impl IntoResponse> {
    let caller = caller(&executor, &sdk, org)?;
    Ok(private_json(
        app.repo_templates
            .update(&caller, &owner, &id, query.revision, body(payload)?)
            .await?,
    ))
}

#[utoipa::path(
    delete, path = "/v1beta/orgs/{org}/templates/{template_id}",
    params(("org" = String, Path), ("template_id" = String, Path), ("revision" = u32, Query, description = "Last seen revision")),
    responses((status = 204, description = "No longer published. Repositories made from it stay"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Organization editing rights required"),
        (status = 409, description = "Template changed or no longer available"))
)]
pub async fn unpublish_repo_template(
    Path((owner, id)): Path<(String, String)>,
    Query(query): Query<TemplateRevision>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<StatusCode> {
    let caller = caller(&executor, &sdk, org)?;
    app.repo_templates
        .unpublish(&caller, &owner, &id, query.revision)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post, path = "/v1beta/orgs/{org}/template-installs",
    params(("org" = String, Path)),
    request_body = InstallTemplate,
    responses((status = 200, description = "Every repository of the template was created", body = TemplateInstallResponse),
        (status = 400, description = "Invalid names, slugs or template"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Repository creation rights required"),
        (status = 404, description = "Template not found"),
        (status = 409, description = "The template changed, or the message lists the slugs that are taken"))
)]
pub async fn install_repo_template(
    Path(owner): Path<String>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    payload: Result<Json<InstallTemplate>, JsonRejection>,
) -> errors::Result<impl IntoResponse> {
    let caller = caller(&executor, &sdk, org)?;
    let input = body(payload)?;
    // A client that disconnects cancels this handler. On its own task the
    // install still finishes or cleans up. A task does not inherit the
    // request's credential, so it is passed on.
    let install = async move {
        app.install_repo_template
            .execute(&caller, &owner, input)
            .await
    };
    let repos = tokio::spawn(
        caller_token_scope(executor.original_token.clone(), install)
            .in_current_span(),
    )
    .await
    .map_err(errors::Error::internal_server_error)??;
    Ok(private_json(TemplateInstallResponse { repos }))
}
