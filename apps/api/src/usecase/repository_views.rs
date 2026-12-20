//! Shared views follow repository grants, not the visibility of its public pages.
use super::{
    authorize_private_repo_read, record_context::authorize_editor,
    GetOrganizationByUsernameQuery, GetRepoByUsernameQuery,
};
use crate::domain::{
    repository_view::{RepositoryView, RepositoryViewDefinition},
    RepoId,
};
use errors::{Error, Result};
use serde::Serialize;
use std::sync::Arc;
use tachyon_sdk::auth::{AuthApp, ExecutorAction, MultiTenancyAction};
use utoipa::ToSchema;
use uuid::Uuid;

#[cfg_attr(test, mockall::automock)]
#[async_trait::async_trait]
pub trait ViewStore: Send + Sync + std::fmt::Debug {
    async fn list(&self, repo: &RepoId) -> Result<Vec<RepositoryView>>;
    async fn create(
        &self,
        repo: &RepoId,
        view: &RepositoryView,
    ) -> Result<()>;
    async fn update(
        &self,
        repo: &RepoId,
        view: &RepositoryView,
        expected: u32,
    ) -> Result<()>;
    async fn delete(
        &self,
        repo: &RepoId,
        id: &str,
        expected: u32,
    ) -> Result<()>;
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryViewList {
    pub can_edit: bool,
    pub items: Vec<RepositoryView>,
}

#[derive(Debug, derive_new::new)]
pub struct RepositoryViews {
    orgs: Arc<dyn GetOrganizationByUsernameQuery>,
    repos: Arc<dyn GetRepoByUsernameQuery>,
    store: Arc<dyn ViewStore>,
}

pub struct ViewAccess<'a> {
    repo: RepoId,
    can_edit: bool,
    store: &'a dyn ViewStore,
}

impl RepositoryViews {
    pub async fn open(
        &self,
        auth: &dyn AuthApp,
        executor: &dyn ExecutorAction,
        tenancy: &dyn MultiTenancyAction,
        org: &str,
        repo: &str,
    ) -> Result<ViewAccess<'_>> {
        if executor.is_none() {
            return Err(Error::unauthorized("Sign in to use shared views"));
        }
        let tenant = self
            .orgs
            .execute(&org.parse()?)
            .await?
            .ok_or_else(|| Error::not_found("organization"))?;
        let repo = self
            .repos
            .execute(tenant.username(), &repo.parse()?)
            .await?
            .ok_or_else(|| Error::not_found("repo"))?;
        if repo.organization_id() != tenant.id()
            || (executor.is_service_account()
                && !executor.has_tenant_id(tenant.id()))
        {
            return Err(Error::forbidden(
                "Repository outside the active organization",
            ));
        }
        // Apply the member check even for public repositories. A public
        // document URL must never grant access to the team's saved filters.
        authorize_private_repo_read(
            auth,
            executor,
            tenancy,
            tenant.id(),
            repo.id().as_ref(),
        )
        .await?;
        let can_edit =
            match authorize_editor(auth, executor, tenancy, &repo).await {
                Ok(()) => true,
                Err(e) if e.is_forbidden() => false,
                Err(e) => return Err(e),
            };
        Ok(ViewAccess {
            repo: repo.id().clone(),
            can_edit,
            store: self.store.as_ref(),
        })
    }
}

impl ViewAccess<'_> {
    fn require_editor(&self) -> Result<()> {
        if !self.can_edit {
            return Err(Error::forbidden(
                "Repository editing rights required",
            ));
        }
        Ok(())
    }

    pub async fn list(&self) -> Result<RepositoryViewList> {
        Ok(RepositoryViewList {
            can_edit: self.can_edit,
            items: self.store.list(&self.repo).await?,
        })
    }

    pub async fn create(
        &self,
        mut definition: RepositoryViewDefinition,
    ) -> Result<RepositoryView> {
        self.require_editor()?;
        definition.validate()?;
        let view = RepositoryView {
            id: Uuid::new_v4().to_string(),
            revision: 1,
            definition,
        };
        self.store.create(&self.repo, &view).await?;
        Ok(view)
    }

    pub async fn update(
        &self,
        id: String,
        revision: u32,
        mut definition: RepositoryViewDefinition,
    ) -> Result<RepositoryView> {
        self.require_editor()?;
        definition.validate()?;
        let view = RepositoryView {
            id,
            revision: revision
                .checked_add(1)
                .ok_or_else(|| Error::invalid("Invalid view revision"))?,
            definition,
        };
        self.store.update(&self.repo, &view, revision).await?;
        Ok(view)
    }

    pub async fn delete(&self, id: &str, revision: u32) -> Result<()> {
        self.require_editor()?;
        self.store.delete(&self.repo, id, revision).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{Organization, Repo};
    use tachyon_sdk::auth::{
        test_helper::{create_test_executor, create_test_multi_tenancy},
        Executor, MockAuthApp,
    };
    use value_object::{Identifier, TenantId, Text};

    #[derive(Debug)]
    struct Directory(TenantId, RepoId);

    #[async_trait::async_trait]
    impl GetOrganizationByUsernameQuery for Directory {
        async fn execute(
            &self,
            name: &Identifier,
        ) -> Result<Option<Organization>> {
            Ok(Some(Organization::new(
                &self.0,
                &Text::new("Team").unwrap(),
                name,
                None,
                None,
            )))
        }
    }

    #[async_trait::async_trait]
    impl GetRepoByUsernameQuery for Directory {
        async fn execute(
            &self,
            org: &Identifier,
            repo: &Identifier,
        ) -> Result<Option<Repo>> {
            // Public repository visibility alone must never authorize a view.
            Ok(Some(Repo::new(
                &self.1,
                &self.0,
                org,
                &Text::new("Pages").unwrap(),
                repo,
                true,
                None,
                vec![],
                vec![],
            )))
        }
    }

    fn fixture(
        member: bool,
        editor: bool,
        store: MockViewStore,
    ) -> (RepositoryViews, MockAuthApp) {
        let tenant = create_test_multi_tenancy().get_operator_id().unwrap();
        let directory =
            Arc::new(Directory(tenant.clone(), RepoId::default()));
        let resource = format!("trn:library:repo:{}", directory.1);
        let mut auth = MockAuthApp::new();
        auth.expect_check_policy_for_resource()
            .returning(move |check| {
                assert_eq!(
                    check.multi_tenancy.operator_id().as_ref(),
                    Some(&tenant)
                );
                assert_eq!(check.resource_trn, resource);
                let allowed = match check.action {
                    "library:ViewRepo" => member,
                    "library:UpdateRepo" => editor,
                    _ => panic!("unexpected policy"),
                };
                Box::pin(async move {
                    if allowed {
                        Ok(())
                    } else {
                        Err(Error::forbidden("denied"))
                    }
                })
            });
        auth.expect_check_policy().returning(|_| {
            Box::pin(async { Err(Error::forbidden("denied")) })
        });
        (
            RepositoryViews::new(
                directory.clone(),
                directory,
                Arc::new(store),
            ),
            auth,
        )
    }

    fn definition() -> RepositoryViewDefinition {
        serde_json::from_str(r#"{"name":"  予定  ","type":"table"}"#)
            .unwrap()
    }

    #[tokio::test]
    async fn public_visitors_and_nonmembers_do_not_reach_storage() {
        let tenancy = create_test_multi_tenancy();
        let (views, auth) = fixture(false, false, MockViewStore::new());
        assert!(views
            .open(&auth, &Executor::None, &tenancy, "team", "docs")
            .await
            .is_err());
        assert!(views
            .open(&auth, &create_test_executor(), &tenancy, "team", "docs")
            .await
            .is_err_and(|error| error.is_forbidden()));
    }

    #[tokio::test]
    async fn readers_only_list_shared_views() {
        let mut store = MockViewStore::new();
        store.expect_list().once().returning(|_| Ok(vec![]));
        let (views, auth) = fixture(true, false, store);
        let access = views
            .open(
                &auth,
                &create_test_executor(),
                &create_test_multi_tenancy(),
                "team",
                "docs",
            )
            .await
            .unwrap();
        assert!(!access.list().await.unwrap().can_edit);
        assert!(access
            .create(definition())
            .await
            .unwrap_err()
            .is_forbidden());
        assert!(access
            .update("id".into(), 1, definition())
            .await
            .unwrap_err()
            .is_forbidden());
        assert!(access.delete("id", 1).await.unwrap_err().is_forbidden());
    }

    #[tokio::test]
    async fn editors_create_replace_and_delete_with_expected_revision() {
        let mut store = MockViewStore::new();
        store.expect_create().once().returning(|_, view| {
            assert_eq!(view.definition.name, "予定");
            assert_eq!(view.revision, 1);
            Ok(())
        });
        store.expect_update().once().returning(|_, view, expected| {
            assert_eq!(expected, 1);
            assert_eq!(view.revision, 2);
            Ok(())
        });
        store.expect_delete().once().returning(|_, _, expected| {
            assert_eq!(expected, 2);
            Ok(())
        });
        let (views, auth) = fixture(true, true, store);
        let access = views
            .open(
                &auth,
                &create_test_executor(),
                &create_test_multi_tenancy(),
                "team",
                "docs",
            )
            .await
            .unwrap();
        let saved = access.create(definition()).await.unwrap();
        let next = access
            .update(saved.id, saved.revision, definition())
            .await
            .unwrap();
        access.delete(&next.id, next.revision).await.unwrap();
    }
}
