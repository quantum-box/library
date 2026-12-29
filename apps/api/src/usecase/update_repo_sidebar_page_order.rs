use std::{collections::HashSet, sync::Arc};

use crate::{
    domain::{Repo, RepoRepository},
    usecase::{
        GetOrganizationByUsernameQuery, GetRepoByUsernameQuery,
        UpdateRepoSidebarPageOrderInputData,
        UpdateRepoSidebarPageOrderInputPort,
    },
};
use tachyon_sdk::auth::{AuthApp, CheckPolicyForResourceInput};

const MAX_ORDER_BYTES: usize = 2_000_000;
const MAX_PARENT_GROUPS: usize = 10_000;
const MAX_PAGE_IDS: usize = 100_000;

#[derive(Debug, Clone)]
pub struct UpdateRepoSidebarPageOrder {
    get_org_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn GetRepoByUsernameQuery>,
    auth: Arc<dyn AuthApp>,
    repo_repository: Arc<dyn RepoRepository>,
}

impl UpdateRepoSidebarPageOrder {
    pub fn new(
        get_org_by_username: Arc<dyn GetOrganizationByUsernameQuery>,
        get_repo_by_username: Arc<dyn GetRepoByUsernameQuery>,
        auth: Arc<dyn AuthApp>,
        repo_repository: Arc<dyn RepoRepository>,
    ) -> Arc<Self> {
        Arc::new(Self {
            get_org_by_username,
            get_repo_by_username,
            auth,
            repo_repository,
        })
    }
}

fn validate_order(order_json: &str) -> errors::Result<()> {
    if order_json.len() > MAX_ORDER_BYTES {
        return Err(errors::Error::invalid(
            "Sidebar page order is too large",
        ));
    }
    let order: serde_json::Value = serde_json::from_str(order_json)
        .map_err(|error| errors::Error::invalid(error.to_string()))?;
    let Some(groups) = order.as_object() else {
        return Err(errors::Error::invalid(
            "Sidebar page order must be an object",
        ));
    };
    if groups.len() > MAX_PARENT_GROUPS {
        return Err(errors::Error::invalid(
            "Sidebar page order has too many parent groups",
        ));
    }

    let mut total_page_ids = 0;
    for (parent_id, ids) in groups {
        if parent_id != "null" {
            parent_id
                .parse::<database_manager::domain::DataId>()
                .map_err(|error| {
                    errors::Error::invalid(format!(
                        "Invalid sidebar parent id: {error}"
                    ))
                })?;
        }
        let Some(ids) = ids.as_array() else {
            return Err(errors::Error::invalid(
                "Each sidebar parent order must be an array",
            ));
        };
        total_page_ids += ids.len();
        if total_page_ids > MAX_PAGE_IDS {
            return Err(errors::Error::invalid(
                "Sidebar page order has too many pages",
            ));
        }

        let mut unique_ids = HashSet::with_capacity(ids.len());
        for id in ids {
            let Some(id) = id.as_str() else {
                return Err(errors::Error::invalid(
                    "Sidebar page ids must be strings",
                ));
            };
            id.parse::<database_manager::domain::DataId>().map_err(
                |error| {
                    errors::Error::invalid(format!(
                        "Invalid sidebar page id: {error}"
                    ))
                },
            )?;
            if !unique_ids.insert(id) {
                return Err(errors::Error::invalid(
                    "Sidebar page order contains duplicate ids",
                ));
            }
        }
    }
    Ok(())
}

#[async_trait::async_trait]
impl UpdateRepoSidebarPageOrderInputPort for UpdateRepoSidebarPageOrder {
    #[tracing::instrument(
        name = "UpdateRepoSidebarPageOrder::execute",
        skip_all
    )]
    async fn execute<'a>(
        &self,
        input: UpdateRepoSidebarPageOrderInputData<'a>,
    ) -> errors::Result<Repo> {
        if input.executor.is_none() {
            return Err(errors::permission_denied!(
                "execute user is required"
            ));
        }
        validate_order(&input.order_json)?;

        let org = self
            .get_org_by_username
            .execute(&input.org_username.parse()?)
            .await?
            .ok_or(errors::not_found!("organization"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &input.repo_username.parse()?)
            .await?
            .ok_or(errors::not_found!("repo"))?;
        let scope = super::authorization_scope_for_org(
            input.multi_tenancy,
            repo.organization_id(),
        )?;
        let resource_trn = format!("trn:library:repo:{}", repo.id());
        self.auth
            .check_policy_for_resource(&CheckPolicyForResourceInput {
                executor: input.executor,
                multi_tenancy: &scope,
                action: "library:UpdateRepo",
                resource_trn: &resource_trn,
            })
            .await?;

        let order_json =
            serde_json::to_string(
                &serde_json::from_str::<serde_json::Value>(
                    &input.order_json,
                )
                .map_err(|error| {
                    errors::Error::invalid(error.to_string())
                })?,
            )
            .map_err(errors::Error::internal_server_error)?;
        self.repo_repository
            .update_sidebar_page_order(
                repo.organization_id(),
                repo.id(),
                &order_json,
            )
            .await?;
        Ok(repo.with_sidebar_page_order(Some(order_json)))
    }
}
