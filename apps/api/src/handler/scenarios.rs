use axum::{
    extract::{Extension, FromRequestParts, Path, Query},
    http::{header, request::Parts},
    Json, RequestPartsExt,
};
use errors::{Error, Result};
use serde::Deserialize;
use std::sync::Arc;
use tachyon_sdk::auth::{CheckPolicyForResourceInput, ExecutorAction};

use crate::{
    app::LibraryApp,
    handler::library_executor_extractor::{CallerAuthApp, LibraryExecutor},
    scenarios::{
        BranchPage, Evaluation, History, NewScenarioBranch, Proposal,
        Review, Scenario, ScenarioBranch, ScenarioBranches,
        ScenarioHistory, Scope, Simulation, Store,
    },
    sdk_auth::SdkAuthApp,
    usecase::{authorization_scope_for_org, LibraryOrg, ViewRepoInputData},
};

type Private<T> = ([(header::HeaderName, &'static str); 1], Json<T>);

fn private<T>(value: T) -> Private<T> {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(value))
}

/// Drafts and snapshots can contain unpublished record text. Even for
/// public repositories, all access requires explicit editing permission.
pub(super) async fn authorize(
    app: &LibraryApp,
    executor: &LibraryExecutor,
    caller: &CallerAuthApp,
    scope: &LibraryOrg,
    organization_username: String,
    repo_username: String,
) -> Result<Scope> {
    if executor.is_none() {
        return Err(Error::unauthorized("Sign in to use scenarios"));
    }
    let repo = app
        .view_repo
        .execute(&ViewRepoInputData {
            executor,
            multi_tenancy: scope,
            organization_username,
            repo_username,
        })
        .await?
        .repo;
    let tenant =
        authorization_scope_for_org(scope, repo.organization_id())?;
    caller
        .auth_app()
        .check_policy_for_resource(&CheckPolicyForResourceInput {
            executor,
            multi_tenancy: &tenant,
            action: "library:UpdateRepo",
            resource_trn: &format!("trn:library:repo:{}", repo.id()),
        })
        .await?;
    // A delegated OAuth caller can act as the user for ordinary writes.
    // It must not be able to promote its own plans via the REST endpoint.
    let delegated = executor
        .original_token
        .as_deref()
        .is_some_and(crate::sdk_auth::is_resource_bound_token);
    Ok(Scope::new(&repo, executor, delegated))
}

#[derive(Deserialize)]
struct Target {
    org: String,
    repo: String,
}

pub(crate) struct Access(Store, Scope);

#[async_trait::async_trait]
impl<S: Send + Sync> FromRequestParts<S> for Access {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        let Path(target) = parts
            .extract::<Path<Target>>()
            .await
            .map_err(Error::invalid)?;
        let Extension(app) = parts
            .extract::<Extension<Arc<LibraryApp>>>()
            .await
            .map_err(Error::internal_server_error)?;
        let Extension(sdk) = parts
            .extract::<Extension<Arc<SdkAuthApp>>>()
            .await
            .map_err(Error::internal_server_error)?;
        let executor = parts.extract::<LibraryExecutor>().await?;
        let org = parts.extract::<LibraryOrg>().await?;
        let caller = executor.caller_auth_app(&sdk)?;
        let scope = authorize(
            &app,
            &executor,
            &caller,
            &org,
            target.org,
            target.repo,
        )
        .await?;
        Ok(Self(app.scenarios.clone(), scope))
    }
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/scenarios",
    params(("org" = String, Path), ("repo" = String, Path), History),
    responses((status = 200, body = ScenarioHistory)))]
pub(crate) async fn list_scenarios(
    Access(store, scope): Access,
    Query(query): Query<History>,
) -> Result<Private<ScenarioHistory>> {
    Ok(private(store.list(&scope, query).await?))
}

#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/scenarios/{id}",
    params(("org" = String, Path), ("repo" = String, Path), ("id" = String, Path)),
    responses((status = 200, body = Scenario)))]
pub(crate) async fn get_scenario(
    Access(store, scope): Access,
    Path((_, _, id)): Path<(String, String, String)>,
) -> Result<Private<Scenario>> {
    Ok(private(store.get(&scope, &id).await?))
}

/// The alternative tree never enters the approval queue or public history.
#[utoipa::path(get, path = "/v1beta/repos/{org}/{repo}/scenarios/{id}/branches",
    params(("org" = String, Path), ("repo" = String, Path), ("id" = String, Path), BranchPage),
    responses((status = 200, body = ScenarioBranches)))]
pub(crate) async fn list_scenario_branches(
    Access(store, scope): Access,
    Path((_, _, id)): Path<(String, String, String)>,
    Query(page): Query<BranchPage>,
) -> Result<Private<ScenarioBranches>> {
    Ok(private(store.list_branches(&scope, &id, page).await?))
}

#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/scenarios/{id}/branches",
    params(("org" = String, Path), ("repo" = String, Path), ("id" = String, Path)),
    request_body = NewScenarioBranch,
    responses((status = 200, body = ScenarioBranch), (status = 409, description = "Still open")))]
pub(crate) async fn create_scenario_branch(
    Access(store, scope): Access,
    Path((_, _, id)): Path<(String, String, String)>,
    Json(input): Json<NewScenarioBranch>,
) -> Result<Private<ScenarioBranch>> {
    Ok(private(store.create_branch(&scope, &id, input).await?))
}

#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/scenarios/simulate",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = Simulation,
    responses((status = 200, body = Evaluation)))]
pub(crate) async fn simulate_scenario(
    Access(store, scope): Access,
    Json(input): Json<Simulation>,
) -> Result<Private<Evaluation>> {
    Ok(private(store.simulate(&scope, input).await?))
}

#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/scenarios/propose",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = Proposal,
    responses((status = 200, body = Scenario), (status = 409, description = "Base changed")))]
pub(crate) async fn propose_scenario(
    Access(store, scope): Access,
    Json(input): Json<Proposal>,
) -> Result<Private<Scenario>> {
    Ok(private(store.propose(&scope, input).await?))
}

#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/scenarios/review",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = Review,
    responses((status = 200, body = Scenario), (status = 409, description = "Stale, already decided or infeasible")))]
pub(crate) async fn review_scenario(
    Access(store, scope): Access,
    Json(input): Json<Review>,
) -> Result<Private<Scenario>> {
    Ok(private(store.review(&scope, input).await?))
}
