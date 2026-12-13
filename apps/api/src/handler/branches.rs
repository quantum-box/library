use super::{
    library_executor_extractor::LibraryExecutor,
    record_context::private_json,
};
use crate::{
    app::LibraryApp,
    sdk_auth::SdkAuthApp,
    usecase::{branches::*, LibraryOrg},
};
use axum::{
    extract::{Extension, Path, Query},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct BranchQuery {
    page: Option<u32>,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/branches",
    params(("org" = String, Path), ("repo" = String, Path), ("page" = Option<u32>, Query, description = "One-based page")),
    responses((status = 200, description = "Editor-visible branches and proposals", body = BranchPage),
        (status = 403, description = "Editing rights required in every repository"))
)]
pub async fn list_record_branches(
    Path((owner, repo)): Path<(String, String)>,
    Query(params): Query<BranchQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(
        workspace.list(params.page.unwrap_or(1)).await?,
    ))
}

#[utoipa::path(
    post, path = "/v1beta/repos/{org}/{repo}/branches",
    params(("org" = String, Path), ("repo" = String, Path)),
    request_body = CreateBranchRequest,
    responses((status = 200, description = "Create a private branch", body = BranchDetail),
        (status = 403, description = "Editing rights required in every repository"),
        (status = 409, description = "Stale revision, conflict or invalid transition"))
)]
pub async fn create_record_branch(
    Path((owner, repo)): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(input): Json<CreateBranchRequest>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(workspace.create(input).await?))
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/branches/{branch_id}",
    params(("org" = String, Path), ("repo" = String, Path), ("branch_id" = String, Path)),
    responses((status = 200, description = "Three-way comparison and review thread", body = BranchDetail),
        (status = 403, description = "Editing rights required in every repository"))
)]
pub async fn get_record_branch(
    Path((owner, repo, id)): Path<(String, String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(workspace.detail(&id).await?))
}

#[utoipa::path(
    post, path = "/v1beta/repos/{org}/{repo}/branches/{branch_id}/records",
    params(("org" = String, Path), ("repo" = String, Path), ("branch_id" = String, Path)),
    request_body = BranchRecordRequest,
    responses((status = 200, description = "Edit, remove or resolve a draft record", body = BranchDetail),
        (status = 403, description = "Editing rights required in every repository"),
        (status = 409, description = "Stale revision, conflict or invalid transition"))
)]
pub async fn edit_record_branch(
    Path((owner, repo, id)): Path<(String, String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(input): Json<BranchRecordRequest>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(workspace.edit(&id, input).await?))
}

#[utoipa::path(
    post, path = "/v1beta/repos/{org}/{repo}/branches/{branch_id}/actions",
    params(("org" = String, Path), ("repo" = String, Path), ("branch_id" = String, Path)),
    request_body = BranchActionRequest,
    responses((status = 200, description = "Submit, comment, request changes, approve, merge or close", body = BranchDetail),
        (status = 403, description = "Editing rights required in every repository"),
        (status = 409, description = "Stale revision, conflict or invalid transition"))
)]
pub async fn review_record_branch(
    Path((owner, repo, id)): Path<(String, String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(input): Json<BranchActionRequest>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(workspace.act(&id, input).await?))
}
