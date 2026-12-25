use std::sync::Arc;

use crate::domain::{
    Data, DataRepository, Database, DatabaseId, PropertyRepository,
    RecordUnitOfWork,
};
use crate::usecase::database_scope::DatabaseScope;
use crate::usecase::record_writer::RecordWriter;
use crate::usecase::{
    RelationTargetPolicy, RelationTargetValidationPort,
    UpdateDataInputData, UpdateDataInputPort,
};
use value_object::RepositoryV1;

#[derive(Debug)]
pub struct UpdateDataInteractorImpl {
    database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
    data_repo: Arc<dyn DataRepository>,
    writer: RecordWriter,
}

impl UpdateDataInteractorImpl {
    pub fn new(
        database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
        property_repo: Arc<dyn PropertyRepository>,
        data_repo: Arc<dyn DataRepository>,
        record_uow: Arc<dyn RecordUnitOfWork>,
    ) -> Arc<Self> {
        let relation_target_validator = RelationTargetPolicy::new(
            database_repo.clone(),
            data_repo.clone(),
        );
        Self::new_with_relation_target_validator(
            database_repo,
            property_repo,
            data_repo,
            record_uow,
            relation_target_validator,
        )
    }

    pub fn new_with_relation_target_validator(
        database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
        property_repo: Arc<dyn PropertyRepository>,
        data_repo: Arc<dyn DataRepository>,
        record_uow: Arc<dyn RecordUnitOfWork>,
        relation_target_validator: Arc<dyn RelationTargetValidationPort>,
    ) -> Arc<Self> {
        Arc::new(Self {
            database_repo,
            data_repo,
            writer: RecordWriter {
                properties: property_repo,
                records: record_uow,
                targets: relation_target_validator,
            },
        })
    }
}

#[async_trait::async_trait]
impl UpdateDataInputPort for UpdateDataInteractorImpl {
    #[tracing::instrument(skip(self))]
    async fn execute_with_version(
        &self,
        input: UpdateDataInputData<'_>,
        expected_version: Option<crate::domain::RecordVersion>,
    ) -> errors::Result<Data> {
        let scope = DatabaseScope::new(input.tenant_id, input.database_id);
        scope.require_database(self.database_repo.as_ref()).await?;
        let data = scope
            .require_data(self.data_repo.as_ref(), input.data_id)
            .await?;
        self.writer
            .patch(data, input.name, input.data, expected_version)
            .await
    }
}
