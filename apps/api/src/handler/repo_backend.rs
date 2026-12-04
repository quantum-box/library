use std::sync::Arc;

use axum::{
    extract::{Extension, Path, Query},
    http::header,
    Json,
};
use errors::{Error, Result};
use serde::Deserialize;
use tachyon_sdk::auth::{CheckPolicyForResourceInput, ExecutorAction};

use crate::{
    app::LibraryApp,
    domain::{Repo, RepoBackend},
    handler::library_executor_extractor::LibraryExecutor,
    repo_backend::{
        artifacts::{
            Artifacts, MarkdownFile, MarkdownHistory, MarkdownTree,
            SaveMarkdown,
        },
        data_platform::{DataPlatform, Dataset, DatasetRows},
    },
    sdk_auth::SdkAuthApp,
    usecase::{authorization_scope_for_org, LibraryOrg, ViewRepoInputData},
};

type NoStore<T> = ([(header::HeaderName, &'static str); 1], Json<T>);

fn no_store<T>(value: T) -> NoStore<T> {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(value))
}

async fn view(
    app: &LibraryApp,
    executor: &LibraryExecutor,
    scope: &LibraryOrg,
    (organization_username, repo_username): (String, String),
) -> Result<Repo> {
    Ok(app
        .view_repo
        .execute(&ViewRepoInputData {
            executor,
            multi_tenancy: scope,
            organization_username,
            repo_username,
        })
        .await?
        .repo)
}

fn artifacts(repo: &Repo) -> Result<Artifacts> {
    match repo.backend() {
        RepoBackend::CloudflareArtifacts => Artifacts::from_env(),
        _ => Err(Error::not_found(
            "This Repo does not use Library Git Server",
        )),
    }
}

fn dataset(repo: &Repo) -> Result<(&str, &str)> {
    match repo.backend() {
        RepoBackend::DataPlatform {
            dataset_id,
            version_id,
        } => Ok((dataset_id, version_id)),
        _ => Err(Error::not_found(
            "This Repo does not use Tachyon Data Platform",
        )),
    }
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/markdown", params(("org" = String, Path), ("repo" = String, Path)), responses((status = 200, body = MarkdownTree)))]
pub(crate) async fn list_markdown(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<MarkdownTree>> {
    let repo = view(&app, &executor, &scope, target).await?;
    Ok(no_store(artifacts(&repo)?.list(repo.id()).await?))
}

#[derive(Deserialize)]
pub(crate) struct FileQuery {
    path: String,
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/markdown/file", params(("org" = String, Path), ("repo" = String, Path), ("path" = String, Query)), responses((status = 200, body = MarkdownFile)))]
pub(crate) async fn read_markdown(
    Path(target): Path<(String, String)>,
    Query(query): Query<FileQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<MarkdownFile>> {
    let repo = view(&app, &executor, &scope, target).await?;
    Ok(no_store(
        artifacts(&repo)?.read(repo.id(), query.path).await?,
    ))
}

#[derive(Deserialize)]
pub(crate) struct HistoryQuery {
    before: Option<String>,
}

/// List the main branch's first-parent commits, starting with the newest.
#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/markdown/commits",
    params(("org" = String, Path), ("repo" = String, Path), ("before" = Option<String>, Query, description = "The next_before cursor from the preceding page")),
    responses((status = 200, body = MarkdownHistory), (status = 409, description = "The commit cursor is no longer in the main branch history")))]
pub(crate) async fn list_markdown_commits(
    Path(target): Path<(String, String)>,
    Query(query): Query<HistoryQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<MarkdownHistory>> {
    if executor.is_none() {
        return Err(Error::unauthorized(
            "A Library session is required to read commit history",
        ));
    }
    let repo = view(&app, &executor, &scope, target).await?;
    Ok(no_store(
        artifacts(&repo)?
            .history(repo.id(), query.before.as_deref())
            .await?,
    ))
}

#[utoipa::path(put, path = "/v1beta/repos/{org}/{repo}/markdown/file", params(("org" = String, Path), ("repo" = String, Path)), request_body = SaveMarkdown,
    responses((status = 200, body = MarkdownFile), (status = 409, description = "Branch changed or the file path is occupied")))]
pub(crate) async fn save_markdown(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
    Json(change): Json<SaveMarkdown>,
) -> Result<NoStore<MarkdownFile>> {
    let repo = view(&app, &executor, &scope, target).await?;
    let scope =
        authorization_scope_for_org(&scope, repo.organization_id())?;
    let auth = executor.caller_auth_app(&sdk)?.auth_app();
    auth.check_policy_for_resource(&CheckPolicyForResourceInput {
        executor: &executor,
        multi_tenancy: &scope,
        action: "library:UpdateRepo",
        resource_trn: &format!("trn:library:repo:{}", repo.id()),
    })
    .await?;
    Ok(no_store(artifacts(&repo)?.save(repo.id(), change).await?))
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/dataset", params(("org" = String, Path), ("repo" = String, Path)), responses((status = 200, body = Dataset)))]
pub(crate) async fn describe_dataset(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<Dataset>> {
    let repo = view(&app, &executor, &scope, target).await?;
    let (id, version) = dataset(&repo)?;
    let scope =
        authorization_scope_for_org(&scope, repo.organization_id())?;
    if executor.is_none() {
        return Err(Error::unauthorized(
            "A Tachyon session is required to read this dataset",
        ));
    }
    Ok(no_store(
        DataPlatform::new(&sdk, &scope)
            .describe(id, version)
            .await?,
    ))
}

#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/dataset/preview", params(("org" = String, Path), ("repo" = String, Path)), responses((status = 200, body = DatasetRows)))]
pub(crate) async fn preview_dataset(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<DatasetRows>> {
    let repo = view(&app, &executor, &scope, target).await?;
    let (id, version) = dataset(&repo)?;
    let scope =
        authorization_scope_for_org(&scope, repo.organization_id())?;
    if executor.is_none() {
        return Err(Error::unauthorized(
            "A Tachyon session is required to preview this dataset",
        ));
    }
    Ok(no_store(
        DataPlatform::new(&sdk, &scope).rows(id, version).await?,
    ))
}
