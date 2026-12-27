//! Location, filter and text search over one repo's records.
//!
//! The design, and when to replace it, is in
//! `docs/specs/decisions/ADR-0011-data-search-index.md`.

mod cache;
mod index;
mod listing;
mod summary;
pub use listing::{ListView, ListedRows};
pub use summary::{IncomingRelation, SummarySelection};
mod query;

pub use query::DataSearchQuery;

/// A repository listing searches the same rich-text preview it renders.
pub const RICH_TEXT_PREVIEW_LIMIT: usize = 200;

use cache::SearchIndexCache;
use index::{ComputedText, SearchIndex, Visibility};

use std::fmt::Debug;
use std::sync::Arc;

use database_manager::{
    domain::{Data, DataId, Property, PropertyId, PropertyType},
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
        view: &ListView,
    ) -> errors::Result<ListedRows>;

    async fn incoming_relations(
        &self,
        input: &super::ViewDataListInputData<'_>,
        selection: Option<SummarySelection>,
    ) -> errors::Result<Vec<IncomingRelation>>;

    async fn list_data_tree(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeEntry>, OffsetPaginator)>;

    async fn list_data_tree_rows(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(Vec<DataTreeRow>, OffsetPaginator)>;
}

/// A listing only needs identity, order, parent edges and view options.
/// Never let a projected entry serve full-text or location search.
#[derive(Debug, Clone, Copy)]
enum IndexKind<'a> {
    Search,
    Listing,
    View,
    /// `View` without the bodies.
    Properties,
    Projection(&'a [PropertyId]),
}

fn listing_columns(properties: &[Property]) -> Vec<PropertyId> {
    properties
        .iter()
        .filter(|property| {
            let kind = property.property_type();
            kind.is_parent()
                || matches!(
                    kind,
                    PropertyType::Member
                        | PropertyType::Select(_)
                        | PropertyType::Boolean
                )
        })
        .map(|property| property.id().clone())
        .collect()
}

/// A batched IN query has no defined order. Do not attach a page's child
/// flags or filters to the wrong row when a record moved or disappeared.
fn ordered_page(selection: &[&Data], rows: Vec<Data>) -> Option<Vec<Data>> {
    if rows.len() != selection.len() {
        return None;
    }
    let mut by_id = rows
        .into_iter()
        .map(|row| (row.id().clone(), row))
        .collect::<std::collections::HashMap<_, _>>();
    selection
        .iter()
        .map(|selected| {
            let row = by_id.remove(selected.id())?;
            (row.tenant_id() == selected.tenant_id()
                && row.database_id() == selected.database_id()
                && row.record_version() == selected.record_version()
                && row.updated_at() == selected.updated_at())
            .then_some(row)
        })
        .collect()
}

/// One page of complete rows, and the index and fingerprint it was
/// selected from.
struct ListingPage<T> {
    rows: Vec<Data>,
    meta: T,
    index: Arc<SearchIndex>,
    fingerprint: String,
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
        kind: IndexKind<'_>,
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
        let cache_key = format!("{tenant_id}/{database_id}/{kind:?}");

        let index = match self.cache.get(&cache_key, &data_fingerprint) {
            Some(index) => index,
            None => {
                // One request may hold a listing for each column of a board.
                // Build what they share once, not once for each in memory.
                let _building = self.cache.building(&cache_key).await;
                if let Some(index) =
                    self.cache.get(&cache_key, &data_fingerprint)
                {
                    return Ok((index, data_fingerprint));
                }
                let snapshot = self.database.data_snapshot();
                let data = match kind {
                    IndexKind::Search => {
                        snapshot.load_all(tenant_id, &database_id).await?
                    }
                    IndexKind::Listing
                    | IndexKind::View
                    | IndexKind::Properties
                    | IndexKind::Projection(_) => {
                        let columns = match kind {
                            IndexKind::View => {
                                listing::view_columns(&properties, true)
                            }
                            IndexKind::Properties => {
                                listing::view_columns(&properties, false)
                            }
                            IndexKind::Projection(ids) => {
                                let mut fields = listing::view_columns(
                                    &properties,
                                    false,
                                );
                                fields.retain(|id| ids.contains(id));
                                fields
                            }
                            _ => listing_columns(&properties),
                        };
                        snapshot
                            .load_columns(tenant_id, &database_id, &columns)
                            .await?
                    }
                };
                let index = Arc::new(match kind {
                    IndexKind::View | IndexKind::Properties => {
                        SearchIndex::build_index(data, properties, true)
                    }
                    _ => SearchIndex::build(data, properties),
                });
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

    async fn tree_repo(
        &self,
        input: &DataTreeInputData<'_>,
    ) -> errors::Result<(TenantId, Repo)> {
        self.readable_repo(
            input.executor,
            input.multi_tenancy,
            input.org_username,
            input.repo_username,
        )
        .await
    }

    /// Rollup results depend on the reader's permissions and on other
    /// repositories' current revisions. Never add them to the shared index.
    /// Reuse the listing evaluator and its target authorization for each
    /// bounded batch. Ordinary listings and searches without computed
    /// columns do no additional work.
    async fn computed_search_text(
        &self,
        tenant_id: &TenantId,
        index: &SearchIndex,
        input: Option<&super::ViewDataListInputData<'_>>,
    ) -> errors::Result<ComputedText> {
        let mut text = ComputedText::new();
        let Some(input) = input else { return Ok(text) };
        if !index
            .properties()
            .iter()
            .any(|p| p.property_type().is_computed())
        {
            return Ok(text);
        }
        for batch in index.computation_batches() {
            let records = super::computed_properties::evaluate(
                &self.database,
                self.get_repo_by_username.as_ref(),
                self.auth_app.as_ref(),
                (input.executor, input.multi_tenancy),
                tenant_id,
                batch,
                index.properties(),
            )
            .await?;
            for record in records {
                text.insert(
                    record.id().clone(),
                    index::computed_text(&record),
                );
            }
        }
        Ok(text)
    }

    /// Select from the small projection, then load complete values for at
    /// most one page. Retry once on a concurrent edit, including a deletion.
    async fn load_listing_page<T>(
        &self,
        tenant_id: &TenantId,
        repo: &Repo,
        kind: IndexKind<'_>,
        compute: Option<&super::ViewDataListInputData<'_>>,
        select: impl for<'a> Fn(
            &'a SearchIndex,
            &ComputedText,
        ) -> errors::Result<(Vec<&'a Data>, T)>,
    ) -> errors::Result<ListingPage<T>> {
        for _ in 0..2 {
            let (index, fingerprint) =
                self.load_index(tenant_id, repo, kind).await?;
            let computed = self
                .computed_search_text(tenant_id, &index, compute)
                .await?;
            let (selection, meta) = select(&index, &computed)?;
            let Some(first) = selection.first() else {
                return Ok(ListingPage {
                    rows: vec![],
                    meta,
                    index,
                    fingerprint,
                });
            };
            let ids = selection
                .iter()
                .map(|row| row.id().clone())
                .collect::<Vec<_>>();
            let rows = self
                .database
                .data_snapshot()
                .load_ids(tenant_id, first.database_id(), &ids)
                .await?;
            if let Some(rows) = ordered_page(&selection, rows) {
                return Ok(ListingPage {
                    rows,
                    meta,
                    index,
                    fingerprint,
                });
            }
        }
        Err(errors::Error::conflict(
            "Records changed while loading this page",
        ))
    }
}

#[async_trait::async_trait]
impl DataSearchInputPort for DataSearch {
    async fn incoming_relations(
        &self,
        input: &super::ViewDataListInputData<'_>,
        selection: Option<SummarySelection>,
    ) -> errors::Result<Vec<IncomingRelation>> {
        self.summarize(input, selection).await
    }

    #[tracing::instrument(
        name = "DataSearch::list_filtered_rows",
        skip_all
    )]
    async fn list_filtered_rows(
        &self,
        input: &super::ViewDataListInputData<'_>,
        filters: &[ListOptionFilter],
        view: &ListView,
    ) -> errors::Result<ListedRows> {
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        view.validate()?;
        if filters.len()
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
        let projection = view.projection(filters);
        let kind = if !view.search.is_empty() {
            if view.search_properties_only {
                IndexKind::Properties
            } else {
                IndexKind::View
            }
        } else if !view.conditions.is_empty()
            || view.order_by.starts_with("property:")
        {
            IndexKind::Projection(&projection)
        } else {
            IndexKind::Listing
        };
        let resolved = self
            .resolve_conditions(&tenant_id, &repo, input, view)
            .await?;
        let ListingPage {
            rows,
            meta: paginator,
            index,
            ..
        } = self
            .load_listing_page(
                &tenant_id,
                &repo,
                kind,
                (!view.search.trim().is_empty()).then_some(input),
                |index, computed| {
                    index
                        .view_page(filters, page, view, &resolved, computed)
                },
            )
            .await?;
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
        Ok(ListedRows {
            items,
            paginator,
            resolved,
        })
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
        let (mut hits, total, index, data_fingerprint) =
            if input.query.is_plain_listing() {
                // Walking a repository page by page must not hold every body in
                // memory: a large one exhausts the Lambda before answering.
                let found = self
                    .load_listing_page(
                        &tenant_id,
                        &repo,
                        IndexKind::Listing,
                        None,
                        |index, _| {
                            let matches =
                                index.search(&input.query, visibility)?;
                            let total = result_count(matches.len())?;
                            let rows = matches
                                .into_iter()
                                .skip(page.offset() as usize)
                                .take(page.items_per_page() as usize)
                                .map(|hit| hit.data)
                                .collect();
                            Ok((rows, total))
                        },
                    )
                    .await?;
                let hits = found
                    .rows
                    .into_iter()
                    .map(|data| DataSearchHit {
                        data,
                        distance_meters: None,
                    })
                    .collect::<Vec<_>>();
                (hits, found.meta, found.index, found.fingerprint)
            } else {
                let (index, fingerprint) = self
                    .load_index(&tenant_id, &repo, IndexKind::Search)
                    .await?;
                let matches = index.search(&input.query, visibility)?;
                let total = result_count(matches.len())?;
                let hits = matches
                    .into_iter()
                    .skip(page.offset() as usize)
                    .take(page.items_per_page() as usize)
                    .map(|hit| DataSearchHit {
                        data: hit.data.clone(),
                        distance_meters: hit.distance_meters,
                    })
                    .collect::<Vec<_>>();
                (hits, total, index, fingerprint)
            };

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
        let (tenant_id, repo) = self.tree_repo(input).await?;
        let (index, _) = self
            .load_index(&tenant_id, &repo, IndexKind::Listing)
            .await?;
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
        let (tenant_id, repo) = self.tree_repo(input).await?;
        let ListingPage {
            rows,
            meta: (children, paginator),
            index,
            ..
        } = self
            .load_listing_page(
                &tenant_id,
                &repo,
                IndexKind::Listing,
                None,
                |index, _| {
                    let branch = index.tree_page(input.parent_id, page)?;
                    let (rows, flags): (Vec<_>, Vec<_>) =
                        branch.rows.into_iter().unzip();
                    Ok((rows, (flags, branch.paginator)))
                },
            )
            .await?;
        let data = super::computed_properties::evaluate(
            &self.database,
            self.get_repo_by_username.as_ref(),
            self.auth_app.as_ref(),
            (input.executor, input.multi_tenancy),
            &tenant_id,
            rows,
            index.properties(),
        )
        .await?;
        let items = data
            .into_iter()
            .zip(children)
            .map(|(item, has_children)| DataTreeRow { item, has_children })
            .collect();
        Ok((items, paginator))
    }
}

fn result_count(count: usize) -> errors::Result<u32> {
    u32::try_from(count).map_err(|_| {
        errors::Error::internal_server_error(
            "result count exceeds the supported pagination range",
        )
    })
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
