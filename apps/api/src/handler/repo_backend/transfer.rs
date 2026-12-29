//! Private Library Git repositories. Both endpoints recompute authorization
//! from the caller and the two independently resolved organizations.

use super::{artifacts, finish_git_mutation, no_store, view, NoStore};
use crate::{
    app::LibraryApp,
    domain::{Organization, Repo, RepoBackend, RepoId, LIBRARY_TENANT},
    handler::{
        library_executor_extractor::LibraryExecutor, types::RepoResponse,
    },
    repo_backend::artifacts::GitRevision,
    sdk_auth::{is_resource_bound_token, SdkAuthApp},
    usecase::{
        ensure_creator_owner_access, revoke_creator_owner_access,
        LibraryOrg,
    },
};
use axum::{
    extract::{Extension, Path},
    Json,
};
use errors::{Error, Result};
use serde::Deserialize;
use std::sync::Arc;
use tachyon_sdk::auth::{
    AuthApp, CheckPolicyForResourceInput, CheckPolicyInput, ExecutorAction,
    MultiTenancyAction,
};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Move,
    Fork,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GitTransferRequest {
    operation: Operation,
    expected_repo_id: String,
    expected_org_id: String,
    destination_org: String,
    destination_org_id: String,
    username: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConfirmGitTransfer {
    transfer: GitTransferRequest,
    /// Explicit null confirms an empty repository. Omission is never consent.
    #[schema(required = true)]
    #[serde(deserialize_with = "Deserialize::deserialize")]
    expected_head: Option<String>,
}

impl GitTransferRequest {
    fn destination(
        &self,
        source: &Repo,
        org: &Organization,
    ) -> Result<Repo> {
        if self.destination_org_id != org.id().as_str()
            || &self.destination_org != org.username().value()
            || org.id() == &*LIBRARY_TENANT
        {
            return Err(Error::conflict(
                "Destination organization changed",
            ));
        }
        let username = self.username.parse().map_err(|_| {
            Error::bad_request("Invalid repository username")
        })?;
        let (id, name) = match self.operation {
            Operation::Move => {
                if source.organization_id() == org.id()
                    || &username != source.username()
                {
                    return Err(Error::bad_request(
                        "A move changes only the organization",
                    ));
                }
                (source.id().clone(), source.name().clone())
            }
            Operation::Fork => (RepoId::default(), self.username.parse()?),
        };
        Ok(Repo::new(
            &id,
            org.id(),
            org.username(),
            &name,
            &username,
            false,
            source.description().clone(),
            vec![],
            source.tags().clone(),
        )
        .with_backend(RepoBackend::CloudflareArtifacts)
        .with_org_grants_only(self.operation == Operation::Move))
    }
}

struct Transfer {
    source: Repo,
    dest: Repo,
    auth: Arc<dyn AuthApp>,
    destination_scope: LibraryOrg,
}

impl Transfer {
    async fn authorize(
        app: &LibraryApp,
        sdk: &SdkAuthApp,
        executor: &LibraryExecutor,
        scope: &LibraryOrg,
        target: (String, String),
        request: &GitTransferRequest,
    ) -> Result<Self> {
        if !executor.is_user() {
            return Err(Error::unauthorized(
                "Sign in to transfer a repository",
            ));
        }
        if executor
            .original_token
            .as_deref()
            .is_some_and(is_resource_bound_token)
        {
            return Err(Error::forbidden(
                "Use a signed-in Library session",
            ));
        }
        let auth = executor.caller_auth_app(sdk)?.auth_app();
        let source = view(app, executor, scope, target).await?;
        if !source.is_private()
            || source.backend() != &RepoBackend::CloudflareArtifacts
            || !source.databases().is_empty()
        {
            return Err(Error::forbidden(
                "Only private Library Git repositories can be transferred",
            ));
        }
        if source.id().as_str() != request.expected_repo_id
            || source.organization_id().as_str() != request.expected_org_id
            || source.organization_id() == &*LIBRARY_TENANT
            || scope.operator_id().as_ref()
                != Some(source.organization_id())
        {
            return Err(Error::conflict("Source repository changed"));
        }
        // Even a fork exposes the complete history and saved outputs.
        auth.check_policy_for_resource(&CheckPolicyForResourceInput {
            executor,
            multi_tenancy: scope,
            action: "library:ManageRepoPolicy",
            resource_trn: &format!("trn:library:repo:{}", source.id()),
        })
        .await?;
        if request.operation == Operation::Move {
            auth.check_policy(&CheckPolicyInput {
                executor,
                multi_tenancy: scope,
                action: "library:DeleteRepo",
            })
            .await?;
        }

        let org = app
            .get_organization_by_username
            .execute(&request.destination_org.parse()?)
            .await?
            .ok_or_else(|| {
                Error::not_found("Destination organization not found")
            })?;
        let dest = request.destination(&source, &org)?;
        let destination_scope = app.org_scopes.scope_for(&org).await;
        auth.check_policy(&CheckPolicyInput {
            executor,
            multi_tenancy: &destination_scope,
            action: "library:CreateRepo",
        })
        .await?;
        app.git_repos.check_git_destination(&dest).await?;
        Ok(Self {
            source,
            dest,
            auth,
            destination_scope,
        })
    }

    async fn commit(
        self,
        app: &LibraryApp,
        executor: &LibraryExecutor,
        expected: Option<&str>,
    ) -> Result<RepoResponse> {
        let git = artifacts(&self.source)?;
        let tx = app
            .git_repos
            .stage_git_transfer(&self.source, &self.dest)
            .await?;
        let snapshot = git.verify_main(self.source.id(), expected).await?;
        let user = executor.get_id();
        let granted = ensure_creator_owner_access(
            self.auth.as_ref(),
            executor,
            &self.destination_scope,
            user,
            &self.dest,
        )
        .await?;
        let result: Result<()> = async {
            if self.source.id() != self.dest.id() {
                git.fork_main(snapshot, self.dest.id()).await?;
            }
            tx.commit().await?;
            Ok(())
        }
        .await;
        if let Err(error) = result {
            if granted
                && revoke_creator_owner_access(
                    self.auth.as_ref(),
                    executor,
                    &self.destination_scope,
                    user,
                    &self.dest,
                )
                .await
                .is_err()
            {
                tracing::warn!(repo = %self.dest.id(), "Unable to undo a failed transfer's owner grant");
            }
            return Err(error);
        }
        Ok(RepoResponse::from(&self.dest))
    }
}

/// Check access and name availability and return the current main revision.
#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/git/transfer/preview",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = GitTransferRequest,
    responses((status = 200, body = GitRevision),
        (status = 403, description = "Private Git repository management and destination creation required"),
        (status = 409, description = "Destination occupied or repository changed")))]
pub(crate) async fn preview_git_transfer(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
    Json(request): Json<GitTransferRequest>,
) -> Result<NoStore<GitRevision>> {
    let plan = Transfer::authorize(
        &app, &sdk, &executor, &scope, target, &request,
    )
    .await?;
    let revision =
        artifacts(&plan.source)?.revision(plan.source.id()).await?;
    app.git_repos.verify_git_read(&plan.source).await?;
    Ok(no_store(revision))
}

/// Move a private Git repository in place or fork main with its history.
#[utoipa::path(post, path = "/v1beta/repos/{org}/{repo}/git/transfer",
    params(("org" = String, Path), ("repo" = String, Path)), request_body = ConfirmGitTransfer,
    responses((status = 200, body = RepoResponse),
        (status = 400, description = "Invalid transfer"),
        (status = 401, description = "Sign in required"),
        (status = 403, description = "Transfer not permitted"),
        (status = 404, description = "Repository or organization not found"),
        (status = 409, description = "Destination occupied or repository changed")))]
pub(crate) async fn transfer_git_repository(
    Path(target): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    scope: LibraryOrg,
    Json(request): Json<ConfirmGitTransfer>,
) -> Result<NoStore<RepoResponse>> {
    let plan = Transfer::authorize(
        &app,
        &sdk,
        &executor,
        &scope,
        target,
        &request.transfer,
    )
    .await?;
    // Retain the staged transaction and any owner-grant compensation
    // through completion even when the requester disconnects.
    let repo = finish_git_mutation(async move {
        plan.commit(&app, &executor, request.expected_head.as_deref())
            .await
    })
    .await?;
    Ok(no_store(repo))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use value_object::TenantId;

    fn request() -> GitTransferRequest {
        GitTransferRequest {
            operation: Operation::Move,
            expected_repo_id: RepoId::default().to_string(),
            expected_org_id: TenantId::default().to_string(),
            destination_org: "lab".into(),
            destination_org_id: TenantId::default().to_string(),
            username: "notes".into(),
        }
    }

    #[test]
    fn only_a_move_preserves_identity_and_neither_mode_can_change_privacy()
    {
        let mut transfer = request();
        let org = Organization::new(
            &transfer.destination_org_id.parse().unwrap(),
            &"Lab".parse().unwrap(),
            &"lab".parse().unwrap(),
            None,
            None,
        );
        let source = Repo::new(
            &transfer.expected_repo_id.parse().unwrap(),
            &transfer.expected_org_id.parse().unwrap(),
            &"workspace".parse().unwrap(),
            &"Personal notes".parse().unwrap(),
            &"notes".parse().unwrap(),
            false,
            Some("History".parse().unwrap()),
            vec![],
            vec![],
        )
        .with_backend(RepoBackend::CloudflareArtifacts);
        let dest = transfer.destination(&source, &org).unwrap();
        assert_eq!(dest.id(), source.id());
        assert_eq!(dest.name(), source.name());
        assert_eq!(dest.organization_id(), org.id());
        assert!(dest.is_private());
        transfer.username = "renamed".into();
        assert!(transfer.destination(&source, &org).is_err());
        transfer.operation = Operation::Fork;
        let fork = transfer.destination(&source, &org).unwrap();
        assert_ne!(fork.id(), source.id());
        assert_eq!(fork.username().value(), "renamed");
        assert_eq!(fork.description(), source.description());
        assert_eq!(fork.backend(), source.backend());
        assert!(fork.is_private());
        transfer.destination_org_id = source.organization_id().to_string();
        assert!(transfer.destination(&source, &org).is_err());
    }

    #[test]
    fn confirmation_needs_an_explicit_head_and_cannot_set_visibility() {
        let mut payload = json!({"transfer":{
            "operation":"move", "expected_org_id":"old", "expected_repo_id":"repo",
            "destination_org_id":"target", "destination_org":"lab", "username":"notes"
        }});
        let decode =
            |value| serde_json::from_value::<ConfirmGitTransfer>(value);
        assert!(decode(payload.clone()).is_err());
        payload["expected_head"] = json!(null);
        assert!(decode(payload.clone()).unwrap().expected_head.is_none());
        payload["transfer"]["is_public"] = json!(true);
        assert!(decode(payload).is_err());
    }
}
