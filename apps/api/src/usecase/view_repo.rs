use std::sync::Arc;

use async_trait::async_trait;
use derive_new::new;
use errors::Result;
use tachyon_sdk::auth::AuthApp;

use crate::domain::VisibilityService;

use super::{
    authorize_private_repo_read, GetOrganizationByUsernameQuery,
    GetRepoByUsernameQuery, ViewRepoInputData, ViewRepoInputPort,
    ViewRepoOutputData,
};

#[derive(Debug, Clone, new)]
pub struct ViewRepo {
    auth_app: Arc<dyn AuthApp>,
    get_org_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn GetRepoByUsernameQuery>,
    visibility_service: Arc<VisibilityService>,
}

#[async_trait]
impl ViewRepoInputPort for ViewRepo {
    #[tracing::instrument(name = "ViewRepo::execute", skip_all)]
    async fn execute<'a>(
        &self,
        input: &ViewRepoInputData<'a>,
    ) -> Result<ViewRepoOutputData> {
        let org = self
            .get_org_by_username
            .execute(&input.organization_username.parse()?)
            .await?
            .ok_or(errors::not_found!("organization not found"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await?
            .ok_or(errors::not_found!("repo not found"))?;

        // Check visibility: public repos are always accessible
        // For private repos, need login + tenant membership
        let need_policy_check = self
            .visibility_service
            .check_access(&repo, input.executor)?;

        if input.executor.is_service_account()
            && !input.executor.has_tenant_id(org.id())
        {
            return Err(errors::permission_denied!(
                "Service accounts can only access repositories in their own organization"
            ));
        }

        // For private repos, check access with resource-based policy
        if need_policy_check && !input.executor.is_none() {
            authorize_private_repo_read(
                self.auth_app.as_ref(),
                input.executor,
                input.multi_tenancy,
                repo.organization_id(),
                repo.id().as_ref(),
            )
            .await?;
        }

        Ok(ViewRepoOutputData { repo })
    }
}
