use crate::domain::{Repo, RepoRepository};
use crate::usecase::{
    GetOrganizationByUsernameQuery, GetRepoByUsernameQuery,
    UpdateRepoInputData, UpdateRepoInputPort,
};
use database_manager::domain::PropertyType;
use database_manager::usecase::GetDatabaseDefinitionInputData;
use std::sync::Arc;
use tachyon_sdk::auth::{AuthApp, CheckPolicyForResourceInput};

#[derive(Debug, Clone)]
pub struct UpdateRepo {
    get_org_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn GetRepoByUsernameQuery>,
    auth: Arc<dyn AuthApp>,
    repo_repository: Arc<dyn RepoRepository>,
    database: Arc<database_manager::App>,
}

impl UpdateRepo {
    pub fn new(
        get_org_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
        get_repo_by_username: Arc<dyn GetRepoByUsernameQuery>,
        auth: Arc<dyn AuthApp>,
        repo_repository: Arc<dyn RepoRepository>,
        database: Arc<database_manager::App>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            repo_repository,
            database,
        })
    }
}

#[async_trait::async_trait]
impl UpdateRepoInputPort for UpdateRepo {
    /// Update repository settings with resource-level permission check.
    ///
    /// This method checks for write access using resource-based policy:
    /// 1. First tries resource-specific access (for invited repo members)
    /// 2. Falls back to org-wide access (for org owners with
    ///    pol_01libraryrepoowner)
    #[tracing::instrument(name = "UpdateRepo::execute", skip(self))]
    async fn execute<'a>(
        &self,
        input: UpdateRepoInputData<'a>,
    ) -> errors::Result<Repo> {
        if input.executor.is_none() {
            return Err(errors::permission_denied!(
                "execute user is required"
            ));
        }

        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::not_found!("organization"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::not_found!("repo"))?;

        let scope = super::authorization_scope_for_org(
            input.multi_tenancy,
            repo.organization_id(),
        )?;

        // Check resource-based write permission
        // - pol_01libraryrepoowner has resource_pattern "trn:library:repo:*"
        // - pol_01libraryrepowriter has specific repo resource_scope
        // - pol_01libraryuserpolicy has no resource pattern → won't match
        let resource_trn = format!("trn:library:repo:{}", repo.id());
        self.auth
            .check_policy_for_resource(&CheckPolicyForResourceInput {
                executor: input.executor,
                multi_tenancy: &scope,
                action: "library:UpdateRepo",
                resource_trn: &resource_trn,
            })
            .await?;

        let repo = repo.update(
            input.name.clone(),
            input.description.clone(),
            input.is_public,
            input.tags.clone(),
        );

        if let Some(property_id) = input.public_docs_navigation_property_id
        {
            if let Some(id) = &property_id {
                let (_, properties) = self
                    .database
                    .get_database_definition_usecase()
                    .execute(GetDatabaseDefinitionInputData {
                        executor: input.executor,
                        multi_tenancy: &scope,
                        tenant_id: org.id(),
                        database_id: repo.first_database_id()?,
                    })
                    .await?;
                if !properties.iter().any(|property| {
                    property.id() == id
                        && (matches!(
                            property.property_type(),
                            PropertyType::Select(_)
                                | PropertyType::MultiSelect(_)
                        ) || property.property_type().is_parent())
                }) {
                    return Err(errors::Error::invalid(
                        "Choose a Select, MultiSelect, or Parent property in this repository",
                    ));
                }
            }
            let repo =
                repo.with_public_docs_navigation_property(property_id);
            self.repo_repository
                .save_with_public_docs_navigation(&repo)
                .await?;
            return Ok(repo);
        }

        self.repo_repository.save(&repo).await?;
        Ok(repo)
    }
}
