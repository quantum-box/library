use crate::usecase::database_scope::DatabaseScope;
use crate::{
    domain::{Data, DataListOrder, DataRepository, Database, DatabaseId},
    SearchDataInputData, SearchDataInputPort,
};
use errors;
use value_object::{OffsetPage, OffsetPaginator, RepositoryV1, TenantId};

use std::fmt::Debug;
use std::sync::Arc;

#[async_trait::async_trait]
pub trait DataQuery: Debug + Send + Sync + 'static {
    async fn search_by_name(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        page: OffsetPage,
    ) -> anyhow::Result<(Vec<Data>, OffsetPaginator)>;

    async fn search_by_name_fragment(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        page: OffsetPage,
    ) -> anyhow::Result<(Vec<Data>, OffsetPaginator)>;
}

#[derive(Debug, Clone)]
pub struct SearchData {
    database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
    data_repo: Arc<dyn DataRepository>,
    data_query: Arc<dyn DataQuery>,
}

impl SearchData {
    pub fn new(
        database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
        data_repo: Arc<dyn DataRepository>,
        data_query: Arc<dyn DataQuery>,
    ) -> Arc<Self> {
        Arc::new(Self {
            database_repo,
            data_repo,
            data_query,
        })
    }
}

#[async_trait::async_trait]
impl SearchDataInputPort for SearchData {
    async fn execute_with_name_fragment(
        &self,
        input: &SearchDataInputData,
    ) -> errors::Result<(Vec<Data>, OffsetPaginator)> {
        if input.query.is_empty() {
            return self
                .execute_with_list_order(input, DataListOrder::NewestFirst)
                .await;
        }
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        let id = input.database_id.as_ref().ok_or_else(|| {
            errors::Error::bad_request("database is required")
        })?;
        DatabaseScope::new(input.tenant_id, id)
            .require_database(self.database_repo.as_ref())
            .await?;
        Ok(self
            .data_query
            .search_by_name_fragment(input.tenant_id, id, input.query, page)
            .await?)
    }

    #[tracing::instrument(skip_all)]
    async fn execute_with_list_order(
        &self,
        input: &SearchDataInputData,
        order: DataListOrder,
    ) -> errors::Result<(Vec<Data>, OffsetPaginator)> {
        let page = OffsetPage::from_options(input.page, input.page_size)?;
        if let Some(database_id) = input.database_id.clone() {
            let scope = DatabaseScope::new(input.tenant_id, &database_id);
            let database =
                scope.require_database(self.database_repo.as_ref()).await?;
            if input.query.is_empty() {
                let (data, paginator) = self
                    .data_repo
                    .find_all_with_paging(
                        database.tenant_id(),
                        database.id(),
                        page,
                        order,
                    )
                    .await?;
                return Ok((data.value().to_vec(), paginator));
            }
            let (data, paginator) = self
                .data_query
                .search_by_name(
                    database.tenant_id(),
                    database.id(),
                    input.query,
                    page,
                )
                .await?;
            return Ok((data, paginator));
        }

        Err(errors::Error::not_supported(
            "search_data without database_id is not available in Library GA",
        ))
    }
}
