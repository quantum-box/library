pub(crate) mod transfer;

use std::{future::Future, sync::Arc};

use axum::{
    extract::{Extension, Path, Query},
    http::header,
    Json,
};
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use tachyon_sdk::auth::{CheckPolicyForResourceInput, ExecutorAction};
use tracing::Instrument;

use crate::{
    app::LibraryApp,
    domain::{Repo, RepoBackend, RepoId},
    handler::library_executor_extractor::LibraryExecutor,
    repo_backend::{
        artifacts::{
            Artifacts, ImportNotebooks, ImportedNotebooks, MarkdownFile,
            MarkdownTree, NotebookFile, SaveMarkdown, SaveNotebook,
        },
        data_platform::{DataPlatform, Dataset, DatasetRows},
    },
    sdk_auth::{caller_token_scope, request_caller_token, SdkAuthApp},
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

// A blocking Git push continues if its caller disconnects. Detach the
// transaction with it so a move cannot take over the remote mid-push.
async fn finish_git_mutation<T: Send + 'static>(
    work: impl Future<Output = Result<T>> + Send + 'static,
) -> Result<T> {
    let work = caller_token_scope(request_caller_token(), work);
    tokio::spawn(work.in_current_span()).await.map_err(|_| {
        Error::service_unavailable("Git operation interrupted")
    })?
}

async fn write_git<T, F>(
    app: &LibraryApp,
    repo: &Repo,
    write: impl FnOnce(Artifacts, RepoId) -> F,
) -> Result<T>
where
    T: Send + 'static,
    F: Future<Output = Result<T>> + Send + 'static,
{
    let git = artifacts(repo)?;
    let lock = app.git_repos.lock_git_write(repo).await?;
    let push = write(git, repo.id().clone());
    finish_git_mutation(async move {
        let saved = push.await?;
        lock.commit().await?;
        Ok(saved)
    })
    .await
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

#[derive(Default, Deserialize)]
pub(crate) struct ListQuery {
    #[serde(default)]
    include_notebooks: bool,
}

// Public repositories pass view_repo for anonymous readers too. Notebooks
// can contain saved output, so both the list and the file require a user.
fn notebook_reader(executor: &LibraryExecutor) -> bool {
    executor.is_user()
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/markdown", params(("org" = String, Path), ("repo" = String, Path), ("include_notebooks" = Option<bool>, Query, description = "Include notebook paths for signed-in users with repository access")), responses((status = 200, body = MarkdownTree)))]
pub(crate) async fn list_markdown(
    Path(target): Path<(String, String)>,
    Query(query): Query<ListQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<MarkdownTree>> {
    let repo = view(&app, &executor, &scope, target).await?;
    let include = query.include_notebooks && notebook_reader(&executor);
    let tree = artifacts(&repo)?.list(repo.id(), include).await?;
    app.git_repos.verify_git_read(&repo).await?;
    Ok(no_store(tree))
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
    let file = artifacts(&repo)?.read(repo.id(), query.path).await?;
    app.git_repos.verify_git_read(&repo).await?;
    Ok(no_store(file))
}

async fn check_update(
    sdk: &SdkAuthApp,
    executor: &LibraryExecutor,
    scope: &LibraryOrg,
    repo: &Repo,
) -> Result<()> {
    let scope = authorization_scope_for_org(scope, repo.organization_id())?;
    executor
        .caller_auth_app(sdk)?
        .auth_app()
        .check_policy_for_resource(&CheckPolicyForResourceInput {
            executor,
            multi_tenancy: &scope,
            action: "library:UpdateRepo",
            resource_trn: &format!("trn:library:repo:{}", repo.id()),
        })
        .await
}

fn require_notebook_user(executor: &LibraryExecutor) -> Result<()> {
    if notebook_reader(executor) {
        Ok(())
    } else {
        Err(Error::unauthorized(
            "Sign in to access notebooks in this repository",
        ))
    }
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct NotebookResponse {
    #[serde(flatten)]
    file: NotebookFile,
    /// A hint for the editor. The server checks the policy again on PUT.
    can_edit: bool,
}

/// Read a passive preview of an nbformat 4 notebook on the main branch.
#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/notebook", params(("org" = String, Path), ("repo" = String, Path), ("path" = String, Query)),
    responses((status = 200, body = NotebookResponse),
        (status = 400, description = "Invalid path, invalid notebook or file over 4 MiB"),
        (status = 401, description = "A signed-in user is required"),
        (status = 403, description = "Repository access denied"),
        (status = 404, description = "Repository or notebook not found")))]
pub(crate) async fn read_notebook(
    Path(target): Path<(String, String)>,
    Query(query): Query<FileQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
) -> Result<NoStore<NotebookResponse>> {
    require_notebook_user(&executor)?;
    let repo = view(&app, &executor, &scope, target).await?;
    let git = artifacts(&repo)?;
    let (file, permission) = tokio::join!(
        git.read_notebook(repo.id(), query.path),
        check_update(&sdk, &executor, &scope, &repo)
    );
    app.git_repos.verify_git_read(&repo).await?;
    // Read access is independent of the optional editing capability.
    Ok(no_store(NotebookResponse {
        file: file?,
        can_edit: permission.is_ok(),
    }))
}

/// Add a batch of new notebook files to a private Git repository in one commit.
#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/notebooks/import",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = ImportNotebooks,
    responses((status = 200, body = ImportedNotebooks),
        (status = 400, description = "Invalid notebook, path, batch or revision"),
        (status = 401, description = "A signed-in user is required"),
        (status = 403, description = "Private repository with update access required"),
        (status = 404, description = "Git repository not found"),
        (status = 409, description = "Destination or branch changed, or path already occupied"),
        (status = 413, description = "Request exceeds 5 MiB")))]
pub(crate) async fn import_notebooks(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
    Json(change): Json<ImportNotebooks>,
) -> Result<NoStore<ImportedNotebooks>> {
    require_notebook_user(&executor)?;
    let repo = view(&app, &executor, &scope, target).await?;
    check_import(&sdk, &executor, &scope, &repo, &change.expected_repo_id)
        .await?;
    let result = write_git(&app, &repo, |git, id| async move {
        git.import_notebooks(&id, change).await
    })
    .await?;
    Ok(no_store(result))
}

async fn check_import(
    sdk: &SdkAuthApp,
    executor: &LibraryExecutor,
    scope: &LibraryOrg,
    repo: &Repo,
    expected_repo_id: &str,
) -> Result<()> {
    if !repo.is_private() {
        return Err(Error::forbidden(
            "Notebook imports require a private repository",
        ));
    }
    if repo.id().as_str() != expected_repo_id {
        return Err(Error::conflict("The destination repository changed"));
    }
    check_update(sdk, executor, scope, repo).await
}

/// Commit source edits to an existing notebook on main.
#[utoipa::path(put, path = "/v1beta/repos/{org}/{repo}/notebook",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = SaveNotebook,
    responses((status = 200, body = NotebookResponse),
        (status = 400, description = "Invalid edits, message, revision or notebook"),
        (status = 401, description = "A signed-in user is required"),
        (status = 403, description = "Repository read and update access required"),
        (status = 404, description = "Repository or notebook not found"),
        (status = 409, description = "The main branch has changed"),
        (status = 413, description = "The request body is too large")))]
pub(crate) async fn save_notebook(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
    Json(change): Json<SaveNotebook>,
) -> Result<NoStore<NotebookResponse>> {
    require_notebook_user(&executor)?;
    let repo = view(&app, &executor, &scope, target).await?;
    check_update(&sdk, &executor, &scope, &repo).await?;
    let file = write_git(&app, &repo, |git, id| async move {
        git.save_notebook(&id, change).await
    })
    .await?;
    Ok(no_store(NotebookResponse {
        file,
        can_edit: true,
    }))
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
    check_update(&sdk, &executor, &scope, &repo).await?;
    let file = write_git(&app, &repo, |git, id| async move {
        git.save(&id, change).await
    })
    .await?;
    Ok(no_store(file))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handler::library_executor_extractor::LibraryExecutorKind;
    use tachyon_sdk::auth::{DefaultRole, ServiceAccount, User};

    #[tokio::test]
    async fn cancelled_request_holds_write_lock_until_push_finishes() {
        use tokio::sync::{oneshot, Mutex};

        let repo = Arc::new(Mutex::new(false));
        let mut lock = repo.clone().lock_owned().await;
        let (started, pushing) = oneshot::channel();
        let (finish, done) = oneshot::channel();
        let save = finish_git_mutation(async move {
            assert_eq!(request_caller_token().as_deref(), Some("editor"));
            tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                done.blocking_recv().unwrap();
            })
            .await
            .unwrap();
            *lock = true;
            Ok(())
        });
        let request =
            tokio::spawn(caller_token_scope(Some("editor".into()), save));
        pushing.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert!(repo.try_lock().is_err());
        finish.send(()).unwrap();
        assert!(*repo.lock().await);
    }

    fn user() -> LibraryExecutorKind {
        LibraryExecutorKind::User(Box::new(User {
            id: "us_01hs2yepy5hw4rz8pdq2wywnwt".parse().unwrap(),
            username: "reader".into(),
            tenants: vec![],
            email: None,
            name: None,
            email_verified: None,
            image: None,
            role: DefaultRole::General,
            metadata: None,
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        }))
    }

    #[tokio::test]
    async fn notebook_edits_recheck_the_user_and_target_repo_on_each_save()
    {
        use axum::{http::HeaderMap, routing::post, Router};
        use serde_json::{json, Value};
        use std::sync::atomic::{AtomicUsize, Ordering};

        const ORG: &str = "tn_01hkz3700yt46snfewzpakeyj4";
        const REPO: &str = "rp_01hkz3700yt46snfewzpakeyj4";
        let checks = Arc::new(AtomicUsize::new(0));
        let seen = checks.clone();
        let auth = Router::new().route(
            "/v1/auth/policies/check-for-resource",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let seen = seen.clone();
                async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer editor-test-token");
                    assert_eq!(headers["x-operator-id"], ORG);
                    assert_eq!(body["action"], "library:UpdateRepo");
                    assert_eq!(body["resourceTrn"], format!("trn:library:repo:{REPO}"));
                    // Read hints may go stale. Revoke the grant before the next check.
                    Json(json!({"allowed": seen.fetch_add(1, Ordering::SeqCst) == 0}))
                }
            }),
        );
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, auth).await.unwrap()
        });
        let org = ORG.parse().unwrap();
        let sdk = SdkAuthApp::new(
            format!("http://{address}"),
            &org,
            "process-credential",
        );
        let repo = Repo::new(
            &REPO.parse().unwrap(),
            &org,
            &"example".parse().unwrap(),
            &"Research".parse().unwrap(),
            &"research".parse().unwrap(),
            true,
            None,
            vec![],
            vec![],
        )
        .with_backend(RepoBackend::CloudflareArtifacts);
        let scope = LibraryOrg::library_native("example".into(), org);
        let mut executor = LibraryExecutor {
            inner: user(),
            original_token: Some("editor-test-token".into()),
        };
        let private = repo.update(None, None, Some(false), None);
        assert!(matches!(
            check_import(&sdk, &executor, &scope, &repo, REPO).await,
            Err(Error::Forbidden { .. })
        ));
        assert!(matches!(
            check_import(&sdk, &executor, &scope, &private, "different")
                .await,
            Err(Error::Conflict { .. })
        ));
        assert!(check_import(&sdk, &executor, &scope, &private, REPO)
            .await
            .is_ok());
        assert!(matches!(
            check_import(&sdk, &executor, &scope, &private, REPO).await,
            Err(Error::Forbidden { .. })
        ));
        let other = LibraryOrg::library_native(
            "other".into(),
            "tn_01hjryxysgey07h5jz5wagqj0b".parse().unwrap(),
        );
        assert!(check_update(&sdk, &executor, &other, &repo)
            .await
            .is_err());
        executor.original_token = None;
        assert!(check_update(&sdk, &executor, &scope, &repo)
            .await
            .is_err());
        assert_eq!(checks.load(Ordering::SeqCst), 2);
        server.abort();
    }

    #[test]
    fn notebooks_require_a_user_even_on_a_public_repo() {
        let allowed = |inner| {
            let executor = LibraryExecutor {
                inner,
                original_token: Some("test-only".to_owned()),
            };
            assert_eq!(
                notebook_reader(&executor),
                require_notebook_user(&executor).is_ok()
            );
            notebook_reader(&executor)
        };
        assert!(!allowed(LibraryExecutorKind::None));
        assert!(!allowed(LibraryExecutorKind::ServiceAccount(Box::new(
            ServiceAccount {
                id: Default::default(),
                tenant_id: Default::default(),
                name: "test key".into(),
                created_at: chrono::Utc::now(),
            }
        ))));
        assert!(allowed(user()));
        let query: ListQuery = serde_json::from_str("{}").unwrap();
        assert!(!query.include_notebooks);
        assert_eq!(
            no_store(()).0[0],
            (header::CACHE_CONTROL, "private, no-store")
        );
    }
}
