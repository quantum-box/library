use super::{
    authorize_private_repo_read, ViewDataInputData, ViewDataInputPort,
};
use crate::domain::VisibilityService;
use database_manager::{
    domain::{Data, Property, RecordReference, RecordVersion},
    usecase::{FindAllPropertiesInputData, VersionSummary},
};
use std::sync::Arc;
use tachyon_sdk::auth::AuthApp;

#[derive(Debug, Clone)]
pub struct ViewData {
    auth: Arc<dyn AuthApp>,
    get_org_by_username:
        Arc<dyn crate::usecase::GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn crate::usecase::GetRepoByUsernameQuery>,
    database: Arc<database_manager::App>,
    versioned_record_mutation: bool,
}

impl ViewData {
    pub fn new(
        auth: Arc<dyn AuthApp>,
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        database: Arc<database_manager::App>,
        versioned_record_mutation: bool,
    ) -> Arc<Self> {
        Arc::new(Self {
            auth,
            get_org_by_username,
            get_repo_by_username,
            database,
            versioned_record_mutation,
        })
    }

    // Link traversal and history read only stored inputs. Evaluating a rollup
    // here would load unrelated records and apply today's permissions to an
    // archived value. Authorize the exact repository being read just once.
    async fn stored_record(
        &self,
        input: &ViewDataInputData<'_>,
        auth: &dyn AuthApp,
        require_history_access: bool,
    ) -> errors::Result<(crate::domain::Repo, Data, Vec<Property>)> {
        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await?
            .ok_or(errors::not_found!(
                "organization not found in view data"
            ))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await?
            .ok_or(errors::not_found!("repo not found in view data"))?;
        if repo.organization_id() != org.id()
            || repo.backend().kind()
                != crate::domain::RepoBackendKind::Database
        {
            return Err(errors::Error::not_found("repo"));
        }
        if require_history_access {
            super::record_context::authorize_history(auth, input, &repo)
                .await?;
        }

        let need_policy_check =
            VisibilityService::new().check_access(&repo, input.executor)?;
        if need_policy_check {
            authorize_private_repo_read(
                auth,
                input.executor,
                input.multi_tenancy,
                repo.organization_id(),
                repo.id().as_ref(),
            )
            .await?;
        }

        let properties = self
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: org.id().clone(),
                database_id: repo.first_database_id()?.clone(),
            })
            .await?;
        let data = self
            .database
            .get_data_usecase()
            .execute(&database_manager::GetDataInputData {
                executor: input.executor,
                multi_tenancy: input.multi_tenancy,
                tenant_id: org.id(),
                database_id: repo.first_database_id()?,
                data_id: &input.data_id.parse()?,
            })
            .await?;
        Ok((repo, data, properties))
    }
}

#[async_trait::async_trait]
impl ViewDataInputPort for ViewData {
    #[tracing::instrument(name = "ViewData::execute", skip_all)]
    async fn execute<'a>(
        &self,
        input: &ViewDataInputData<'a>,
    ) -> errors::Result<(Data, Vec<Property>)> {
        let (repo, data, properties) =
            self.stored_record(input, self.auth.as_ref(), false).await?;
        let mut computed = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            repo.organization_id(),
            vec![data],
            &properties,
        )
        .await?;
        Ok((computed.remove(0), properties))
    }

    async fn relations(
        &self,
        input: &ViewDataInputData<'_>,
        caller_auth: Option<&dyn AuthApp>,
        cursor: Option<&str>,
        details: bool,
    ) -> errors::Result<super::record_context::Relations> {
        let auth = caller_auth.unwrap_or(self.auth.as_ref());
        let (_, data, properties) =
            self.stored_record(input, auth, false).await?;
        let mut relations = super::record_context::relations(
            self.database.record_context().as_ref(),
            self.get_repo_by_username.as_ref(),
            auth,
            input,
            &data,
            &properties,
            cursor,
        )
        .await?;
        if details {
            super::record_link_details::describe(
                &self.database,
                self.get_repo_by_username.as_ref(),
                auth,
                (input.executor, input.multi_tenancy),
                data.tenant_id(),
                &mut relations,
            )
            .await?;
        }
        Ok(relations)
    }

    async fn versions(
        &self,
        input: &ViewDataInputData<'_>,
        caller_auth: &dyn AuthApp,
        before: Option<RecordVersion>,
    ) -> errors::Result<super::record_context::VersionPage> {
        const PAGE: usize = 25;
        let (_, data, _) =
            self.stored_record(input, caller_auth, true).await?;
        let current = *data.record_version();
        let mut items = self
            .database
            .record_context()
            .versions(
                data.tenant_id(),
                &RecordReference::new(data.database_id(), data.id()),
                before.unwrap_or(current).min(current),
                (PAGE + 1) as u32,
            )
            .await?;
        let next_before =
            (items.len() > PAGE).then(|| items[PAGE - 1].version);
        items.truncate(PAGE);
        let versions = std::iter::once(current)
            .chain(items.iter().map(|v| v.version))
            .collect::<Vec<_>>();
        let origins = self
            .database
            .branches()
            .version_proposals(
                &database_manager::usecase::branches::BranchScope {
                    tenant_id: data.tenant_id().clone(),
                    database_id: data.database_id().clone(),
                },
                data.id(),
                &versions,
            )
            .await?;
        let proposals = super::record_context::visible_proposals(
            self.get_repo_by_username.as_ref(),
            caller_auth,
            input,
            &data,
            origins,
        )
        .await;
        Ok(super::record_context::VersionPage {
            current: VersionSummary {
                version: current,
                name: data.name().to_string(),
                updated_at: *data.updated_at(),
            },
            items,
            next_before,
            proposals,
        })
    }

    async fn compare_version(
        &self,
        input: &ViewDataInputData<'_>,
        caller_auth: &dyn AuthApp,
        version: RecordVersion,
    ) -> errors::Result<super::record_context::VersionComparison> {
        let (repo, data, properties) =
            self.stored_record(input, caller_auth, true).await?;
        let scope = super::record_context::HistoryScope {
            repo_id: repo.id().clone(),
            data,
            properties,
        };
        super::record_context::compare_version(
            self.database.record_context().as_ref(),
            self.get_repo_by_username.as_ref(),
            caller_auth,
            input,
            scope,
            version,
            self.versioned_record_mutation,
        )
        .await
    }
}
