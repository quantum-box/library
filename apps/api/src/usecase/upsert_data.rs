use database_manager::usecase::{
    FindAllPropertiesInputData, UpsertOutcome,
};

use super::record_context::RecordAuth;
use crate::usecase::{UpsertDataInputData, UpsertDataInputPort};
use std::sync::Arc;
use tachyon_sdk::auth::CheckPolicyInput;

use super::property_value_adapter::property_value_command;

/// Create-or-update a record at a caller-supplied id.
///
/// The org/repo resolution, the policy check and the Property mapping are
/// `UpdateData`'s; only the missing-record case differs, and that difference
/// lives in the Database bounded context. Authorization is deliberately the
/// same `library:UpdateRepo` this endpoint's neighbours use: an upsert is a
/// write to an existing repository either way, and giving it its own action
/// would let a caller hold one and not the other.
#[derive(Clone)]
pub struct UpsertData {
    get_org_by_username:
        Arc<dyn crate::usecase::GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn crate::usecase::GetRepoByUsernameQuery>,
    auth: Arc<dyn RecordAuth>,
    database: Arc<database_manager::App>,
}

impl std::fmt::Debug for UpsertData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UpsertData").finish_non_exhaustive()
    }
}

impl UpsertData {
    pub fn new(
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        auth: Arc<dyn RecordAuth>,
        database: Arc<database_manager::App>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            database,
        })
    }
}

#[async_trait::async_trait]
impl UpsertDataInputPort for UpsertData {
    #[tracing::instrument(name = "UpsertData::execute", skip(self))]
    async fn execute<'a>(
        &self,
        input: UpsertDataInputData<'a>,
    ) -> errors::Result<(
        database_manager::domain::Data,
        Vec<database_manager::domain::Property>,
        UpsertOutcome,
    )> {
        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("organization"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await
            .map_err(|e| {
                errors::Error::application_logic_error(e.to_string())
            })?
            .ok_or(errors::Error::not_found("repo"))?;

        let scope = crate::usecase::authorization_scope_for_org(
            input.multi_tenancy,
            repo.organization_id(),
        )?;
        self.auth
            .check_policy(&CheckPolicyInput {
                executor: input.executor,
                multi_tenancy: &scope,
                action: "library:UpdateRepo",
            })
            .await?;

        let database_id = repo
            .databases()
            .first()
            .ok_or_else(|| {
                errors::Error::application_logic_error(
                    "Repository has no associated database",
                )
            })?
            .clone();

        let properties = self
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: org.id().clone(),
                database_id: database_id.clone(),
            })
            .await?;
        let property_data = input
            .property_data
            .iter()
            .map(|data| {
                let property = properties
                    .iter()
                    .find(|property| {
                        property.id().as_str() == data.property_id
                    })
                    .ok_or_else(|| errors::Error::not_found("property"))?;
                Ok(database_manager::PropertyDataInputData {
                    property_id: property.id().clone(),
                    value: property_value_command(property, &data.value)?,
                })
            })
            .collect::<errors::Result<Vec<_>>>()?;
        super::record_context::authorize_members(
            self.auth.as_ref(),
            input.executor,
            &org,
            &property_data,
        )
        .await?;
        super::record_context::authorize_links(
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            &properties,
            &property_data,
        )
        .await?;

        let (data, outcome) = self
            .database
            .upsert_data_usecase()
            .execute(database_manager::UpsertDataInputData {
                executor: input.executor,
                multi_tenancy: input.multi_tenancy,
                tenant_id: org.id(),
                database_id: &database_id,
                data_id: &input.data_id.parse()?,
                name: input.data_name,
                data: property_data,
            })
            .await?;

        let mut computed = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth.as_ref(),
            (input.executor, input.multi_tenancy),
            org.id(),
            vec![data],
            &properties,
        )
        .await?;
        let data = computed.remove(0);
        if input.append_child_page_block {
            if let Some(parent_id) =
                super::child_page_link::parent_data_id(&data, &properties)
            {
                if let Err(error) =
                    super::child_page_link::append_child_page_link(
                        super::child_page_link::ChildPageLinkContext {
                            database: &self.database,
                            executor: input.executor,
                            multi_tenancy: input.multi_tenancy,
                            tenant_id: org.id(),
                            database_id: &database_id,
                            org_username: input.org_username,
                            repo_username: input.repo_username,
                        },
                        &parent_id,
                        &data,
                    )
                    .await
                {
                    tracing::warn!(
                        child_id = %data.id(),
                        parent_id = %parent_id,
                        error = %error,
                        "could not append child-page link to the parent body"
                    );
                }
            }
        }
        Ok((data, properties, outcome))
    }
}

#[cfg(test)]
mod architecture_tests {
    /// The generic record commands must not reach for GitHub write-back
    /// themselves; that is the decorator's job, and mixing the two would make
    /// an upsert push to GitHub even where the caller composed it without one.
    #[test]
    fn upsert_data_has_no_github_writeback_dependency() {
        let source = include_str!("upsert_data.rs");
        let implementation =
            source.split("#[cfg(test)]").next().unwrap_or(source);

        assert!(!implementation.contains("outbound_sync"));
        assert!(!implementation.contains("ext_github"));
    }
}
