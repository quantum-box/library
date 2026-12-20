//! Location, filter and text search over one repo's records.
//!
//! The design, and when to replace it, is in
//! `docs/specs/decisions/ADR-0011-data-search-index.md`.

mod cache;
mod index;
mod query;

pub use query::DataSearchQuery;

use cache::SearchIndexCache;
use index::{SearchIndex, Visibility};

use std::fmt::Debug;
use std::sync::Arc;

use database_manager::{
    domain::{Data, DataId, Property},
    usecase::FindAllPropertiesInputData,
};
use sha2::{Digest, Sha256};
use tachyon_sdk::auth::{
    AuthApp, CheckPolicyInput, ExecutorAction, MultiTenancyAction,
};
use value_object::{OffsetPage, OffsetPaginator, TenantId};

use crate::{
    domain::{Repo, VisibilityService},
    usecase::authorize_private_repo_read,
};

#[derive(Debug, Clone)]
pub struct DataSearchInputData<'a> {
    pub executor: &'a dyn ExecutorAction,
    pub multi_tenancy: &'a dyn MultiTenancyAction,
    pub org_username: &'a str,
    pub repo_username: &'a str,
    pub query: DataSearchQuery,
    /// Return drafts too. Only editors of the repo may ask.
    pub include_unpublished: bool,
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct DataSearchHit {
    pub data: Data,
    /// Meters from the query point, when the query has one.
    pub distance_meters: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct DataSearchOutput {
    pub hits: Vec<DataSearchHit>,
    pub properties: Vec<Property>,
    pub paginator: OffsetPaginator,
    /// Identifies the data the results were computed from and who could
    /// see it. Equal fingerprints and equal queries give equal results, so
    /// it can back an HTTP validator.
    pub fingerprint: String,
    /// Whether anyone at all may read these results: a public repo, drafts
    /// excluded. Only such responses belong in a shared cache.
    pub publicly_cacheable: bool,
}

/// An exact, ID-based option chosen in a saved table or list view.
#[derive(Debug, Clone)]
pub struct ListOptionFilter {
    pub property_id: String,
    pub value: String,
}

#[derive(Debug)]
pub struct DataTreeInputData<'a> {
    pub executor: &'a dyn ExecutorAction,
    pub multi_tenancy: &'a dyn MultiTenancyAction,
    pub org_username: &'a str,
    pub repo_username: &'a str,
    pub parent_id: Option<&'a DataId>,
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}

#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DataTreeEntry {
    pub id: String,
    pub name: String,
    pub has_children: bool,
    pub created_at: String,
}

#[derive(Debug)]
pub struct DataTreeRow {
    pub item: Data,
    pub has_children: bool,
}

#[async_trait::async_trait]
pub trait DataSearchInputPort: Debug + Send + Sync {
    async fn execute(
        &self,
        input: &DataSearchInputData,
    ) -> errors::Result<DataSearchOutput>;

    async fn list_filtered_rows(
        &self,
        input: &super::ViewDataListInputData<'_>,
        filters: &[ListOptionFilter],
    ) -> errors::Result<(Vec<Data>, OffsetPaginator)>;

    async fn list_data_tree(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeEntry>, OffsetPaginator)>;

    async fn list_data_tree_rows(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeRow>, OffsetPaginator)>;
}

#[derive(Debug)]
pub struct DataSearch {
    database: Arc<database_manager::App>,
    get_org_by_username:
        Arc<dyn crate::usecase::GetOrganizationByUsernameQuery>,
    get_repo_by_username: Arc<dyn crate::usecase::GetRepoByUsernameQuery>,
    auth_app: Arc<dyn AuthApp>,
    cache: SearchIndexCache,
}

impl DataSearch {
    pub fn new(
        database: Arc<database_manager::App>,
        get_org_by_username: Arc<
            dyn crate::usecase::GetOrganizationByUsernameQuery,
        >,
        get_repo_by_username: Arc<
            dyn crate::usecase::GetRepoByUsernameQuery,
        >,
        auth_app: Arc<dyn AuthApp>,
    ) -> Arc<Self> {
        Arc::new(Self {
            database,
            get_org_by_username,
            get_repo_by_username,
            auth_app,
            cache: SearchIndexCache::default(),
        })
    }
    async fn readable_repo(
        &self,
        executor: &dyn ExecutorAction,
        multi_tenancy: &dyn MultiTenancyAction,
        org_username: &str,
        repo_username: &str,
    ) -> errors::Result<(TenantId, Repo)> {
        let org = self
            .get_org_by_username
            .execute(&org_username.parse()?)
            .await?
            .ok_or(errors::not_found!("organization not found"))?;
        let repo = self
            .get_repo_by_username
            .execute(org.username(), &repo_username.parse()?)
            .await?
            .ok_or(errors::not_found!("repo not found"))?;

        if VisibilityService::new().check_access(&repo, executor)? {
            authorize_private_repo_read(
                self.auth_app.as_ref(),
                executor,
                multi_tenancy,
                repo.organization_id(),
                repo.id().as_ref(),
            )
            .await?;
        }
        Ok((org.id().clone(), repo))
    }

    async fn load_index(
        &self,
        tenant_id: &TenantId,
        repo: &Repo,
    ) -> errors::Result<(Arc<SearchIndex>, String)> {
        let database_id = repo
            .databases()
            .first()
            .ok_or_else(|| {
                errors::Error::application_logic_error(
                    "Repository has no associated database",
                )
            })?
            .clone();

        // The fingerprint needs the Property definitions as well as the
        // record revision: a new option or a renamed key changes how
        // records match without touching any record.
        let properties = self
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: tenant_id.clone(),
                database_id: database_id.clone(),
            })
            .await?;
        let revision = self
            .database
            .data_snapshot()
            .revision(tenant_id, &database_id)
            .await?;
        let data_fingerprint = format!(
            "{}:{}",
            revision.token(),
            properties_digest(&properties)
        );
        let cache_key = format!("{tenant_id}/{database_id}");

        let index = match self.cache.get(&cache_key, &data_fingerprint) {
            Some(index) => index,
            None => {
                let data = self
                    .database
                    .data_snapshot()
                    .load_all(tenant_id, &database_id)
                    .await?;
                let index = Arc::new(SearchIndex::build(data, properties));
                tracing::info!(
                    records = index.record_count(),
                    %cache_key,
                    "rebuilt data search index"
                );
                self.cache.insert(
                    &cache_key,
                    &data_fingerprint,
                    index.clone(),
                );
                index
            }
        };
        Ok((index, data_fingerprint))
    }

    async fn read_tree_index(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(TenantId, Arc<SearchIndex>)> {
        let (tenant_id, repo) = self
            .readable_repo(
                input.executor,
                input.multi_tenancy,
                input.org_username,
                input.repo_username,
            )
            .await?;
        let (index, _) = self.load_index(&tenant_id, &repo).await?;
        Ok((tenant_id, index))
    }
}

#[async_trait::async_trait]
impl DataSearchInputPort for DataSearch {
    #[tracing::instrument(
        name = "DataSearch::list_filtered_rows",
        skip_all
    )]
    async fn list_filtered_rows(
        &self,
        input: &super::ViewDataListInputData<'_>,
        filters: &[ListOptionFilter],
    ) -> errors::Result<(Vec<Data>, OffsetPaginator)> {
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        if filters.is_empty()
            || filters.len()
                > database_manager::domain::MAX_PROPERTY_NUM as usize + 1
            || filters
                .iter()
                .any(|f| f.property_id.len() > 128 || f.value.len() > 256)
        {
            return Err(errors::Error::invalid("Invalid list filters"));
        }
        let (tenant_id, repo) = self
            .readable_repo(
                input.executor,
                input.multi_tenancy,
                &input.org_username,
                &input.repo_username,
            )
            .await?;
        let (index, _) = self.load_index(&tenant_id, &repo).await?;
        let (rows, paginator) = index.filtered_page(filters, page)?;
        let items = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth_app.as_ref(),
            (input.executor, input.multi_tenancy),
            &tenant_id,
            rows,
            index.properties(),
        )
        .await?;
        Ok((items, paginator))
    }

    #[tracing::instrument(name = "DataSearch::execute", skip_all)]
    async fn execute(
        &self,
        input: &DataSearchInputData,
    ) -> errors::Result<DataSearchOutput> {
        // Reject a bad page before doing any work.
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        let (tenant_id, repo) = self
            .readable_repo(
                input.executor,
                input.multi_tenancy,
                input.org_username,
                input.repo_username,
            )
            .await?;
        let visibility = if input.include_unpublished {
            if input.executor.is_none() {
                return Err(errors::Error::permission_denied(
                    "include_unpublished requires signing in as an editor",
                ));
            }
            let scope = crate::usecase::authorization_scope_for_org(
                input.multi_tenancy,
                repo.organization_id(),
            )?;
            self.auth_app
                .check_policy(&CheckPolicyInput {
                    executor: input.executor,
                    multi_tenancy: &scope,
                    action: "library:UpdateRepo",
                })
                .await?;
            Visibility::All
        } else {
            Visibility::PublishedOnly
        };
        let (index, data_fingerprint) =
            self.load_index(&tenant_id, &repo).await?;

        let matches = index.search(&input.query, visibility)?;
        let total = u32::try_from(matches.len()).map_err(|_| {
            errors::Error::internal_server_error(
                "result count exceeds the supported pagination range",
            )
        })?;
        let mut hits: Vec<DataSearchHit> = matches
            .into_iter()
            .skip(page.offset() as usize)
            .take(page.items_per_page() as usize)
            .map(|hit| DataSearchHit {
                data: hit.data.clone(),
                distance_meters: hit.distance_meters,
            })
            .collect();

        let has_computed = index.properties().iter().any(|p| {
            matches!(
                p.property_type(),
                database_manager::domain::PropertyType::Formula(_)
                    | database_manager::domain::PropertyType::Rollup(_)
            )
        });
        if has_computed {
            let computed = super::computed_properties::evaluate(
                &self.database,
                self.get_repo_by_username.as_ref(),
                self.auth_app.as_ref(),
                (input.executor, input.multi_tenancy),
                &tenant_id,
                hits.iter().map(|hit| hit.data.clone()).collect(),
                index.properties(),
            )
            .await?;
            for (hit, data) in hits.iter_mut().zip(computed) {
                hit.data = data;
            }
        }
        Ok(DataSearchOutput {
            hits,
            properties: index.properties().to_vec(),
            paginator: OffsetPaginator::new(page, total),
            fingerprint: if has_computed {
                format!(
                    "{data_fingerprint}:{visibility:?}:{}",
                    chrono::Utc::now()
                        .timestamp_nanos_opt()
                        .unwrap_or_default()
                )
            } else {
                format!("{data_fingerprint}:{visibility:?}")
            },
            publicly_cacheable: !has_computed
                && *repo.is_public()
                && visibility == Visibility::PublishedOnly,
        })
    }

    #[tracing::instrument(name = "DataSearch::list_data_tree", skip_all)]
    async fn list_data_tree(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeEntry>, OffsetPaginator)> {
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        let (_, index) = self.read_tree_index(input).await?;
        let branch = index.tree_page(input.parent_id, page)?;
        let items = branch
            .rows
            .into_iter()
            .map(|(data, has_children)| DataTreeEntry {
                id: data.id().to_string(),
                name: data.name().to_string(),
                has_children,
                created_at: data.created_at().to_rfc3339(),
            })
            .collect();
        Ok((items, branch.paginator))
    }

    #[tracing::instrument(
        name = "DataSearch::list_data_tree_rows",
        skip_all
    )]
    async fn list_data_tree_rows(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeRow>, OffsetPaginator)> {
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        let (tenant_id, index) = self.read_tree_index(input).await?;
        let branch = index.tree_page(input.parent_id, page)?;
        let data = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth_app.as_ref(),
            (input.executor, input.multi_tenancy),
            &tenant_id,
            branch
                .rows
                .iter()
                .map(|(item, _)| (*item).clone())
                .collect(),
            index.properties(),
        )
        .await?;
        let items = data
            .into_iter()
            .zip(branch.rows)
            .map(|(item, (_, has_children))| DataTreeRow {
                item,
                has_children,
            })
            .collect();
        Ok((items, branch.paginator))
    }
}

fn properties_digest(properties: &[Property]) -> String {
    let mut hasher = Sha256::new();
    for property in properties {
        hasher.update(property.id().to_string());
        hasher.update([0]);
        hasher.update(property.name());
        hasher.update([0]);
        hasher.update(format!("{:?}", property.property_type()));
        hasher.update([0xff]);
    }
    hex::encode(&hasher.finalize()[..8])
}
