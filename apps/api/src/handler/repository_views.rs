use super::{
    library_executor_extractor::LibraryExecutor,
    record_context::private_json,
};
use crate::{
    app::LibraryApp,
    domain::repository_view::{RepositoryView, RepositoryViewDefinition},
    sdk_auth::SdkAuthApp,
    usecase::{repository_views::RepositoryViewList, LibraryOrg},
};
use axum::{
    extract::{Extension, Path, Query},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct ViewRevision {
    revision: u32,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/views",
    params(("org" = String, Path), ("repo" = String, Path)),
    responses((status = 200, description = "Shared views visible to repository members", body = RepositoryViewList),
        (status = 403, description = "Repository access required"))
)]
pub async fn list_repository_views(
    Path((owner, repo)): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let access = app
        .repository_views
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(access.list().await?))
}

#[utoipa::path(
    post, path = "/v1beta/repos/{org}/{repo}/views",
    params(("org" = String, Path), ("repo" = String, Path)),
    request_body = RepositoryViewDefinition,
    responses((status = 200, description = "Save a shared view", body = RepositoryView),
        (status = 403, description = "Repository editing rights required"))
)]
pub async fn create_repository_view(
    Path((owner, repo)): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(definition): Json<RepositoryViewDefinition>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let access = app
        .repository_views
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(access.create(definition).await?))
}

#[utoipa::path(
    put, path = "/v1beta/repos/{org}/{repo}/views/{view_id}",
    params(("org" = String, Path), ("repo" = String, Path), ("view_id" = String, Path), ("revision" = u32, Query, description = "Last seen revision")),
    request_body = RepositoryViewDefinition,
    responses((status = 200, description = "Replace shared view settings", body = RepositoryView),
        (status = 403, description = "Repository editing rights required"),
        (status = 409, description = "View changed or no longer available"))
)]
pub async fn update_repository_view(
    Path((owner, repo, id)): Path<(String, String, String)>,
    Query(query): Query<ViewRevision>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(definition): Json<RepositoryViewDefinition>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let access = app
        .repository_views
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    Ok(private_json(
        access.update(id, query.revision, definition).await?,
    ))
}

#[utoipa::path(
    delete, path = "/v1beta/repos/{org}/{repo}/views/{view_id}",
    params(("org" = String, Path), ("repo" = String, Path), ("view_id" = String, Path), ("revision" = u32, Query, description = "Last seen revision")),
    responses((status = 200, description = "Remove a shared view without deleting its records", body = bool),
        (status = 403, description = "Repository editing rights required"),
        (status = 409, description = "View changed or no longer available"))
)]
pub async fn delete_repository_view(
    Path((owner, repo, id)): Path<(String, String, String)>,
    Query(query): Query<ViewRevision>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let access = app
        .repository_views
        .open(caller.as_ref(), &executor, &org, &owner, &repo)
        .await?;
    access.delete(&id, query.revision).await?;
    Ok(private_json(true))
}
