use std::{fmt::Debug, sync::Arc};

use super::{
    ViewOrgInputData, ViewOrgOutputData, ViewOrganizationInputPort,
};
use crate::{
    domain::RepoRepository, usecase::GetOrganizationByUsernameQuery,
};

#[derive(Debug, Clone)]
pub struct ViewOrganization {
    get_organization_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
    repo_repo: Arc<dyn RepoRepository>,
    auth_app: Arc<dyn tachyon_sdk::auth::AuthApp>,
}

impl ViewOrganization {
    pub fn new(
        get_organization_by_username: Arc<
            dyn GetOrganizationByUsernameQuery,
        >,
        repo_repo: Arc<dyn RepoRepository>,
        auth_app: Arc<dyn tachyon_sdk::auth::AuthApp>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_organization_by_username,
            repo_repo,
            auth_app,
        })
    }
}

#[async_trait::async_trait]
impl ViewOrganizationInputPort for ViewOrganization {
    #[tracing::instrument(name = "ViewOrganization::execute", skip(self))]
    async fn execute<'a>(
        &self,
        input: &ViewOrgInputData<'a>,
    ) -> errors::Result<ViewOrgOutputData> {
        let org = self
            .get_organization_by_username
            .execute(&input.organization_username.parse()?)
            .await?
            .ok_or(errors::not_found!("organization is not found"))?;
        let repos = self.repo_repo.find_all(org.id()).await?;
        let repos = super::delegated_visibility::filter_workload_repos(
            self.auth_app.as_ref(),
            input.executor,
            input.multi_tenancy,
            org.id(),
            repos,
        )
        .await?;

        // A signed-in caller is not automatically a member of this org.
        // Keep private repository metadata out of cross-org discovery.
        if input.executor.is_none()
            || (!input.executor.is_system_user()
                && !input.executor.has_tenant_id(org.id()))
        {
            return Ok(ViewOrgOutputData {
                organization: org,
                repos: repos
                    .into_iter()
                    .filter(|r| *r.is_public())
                    .collect(),
            });
        }

        Ok(ViewOrgOutputData {
            organization: org,
            repos,
        })
    }
}
