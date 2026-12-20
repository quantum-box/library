use std::sync::Arc;

use crate::domain::{
    Data, DataId, DataRepository, Database, DatabaseId, PropertyRepository,
    RecordUnitOfWork,
};
use crate::usecase::database_scope::DatabaseScope;
use crate::usecase::record_writer::RecordWriter;
use crate::usecase::{
    AddDataInputData, AddDataInputPort, RelationTargetPolicy,
    RelationTargetValidationPort,
};
use value_object::RepositoryV1;

#[derive(Debug, Clone)]
pub struct AddDataInteractorImpl {
    database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
    writer: RecordWriter,
}

impl AddDataInteractorImpl {
    pub fn new(
        database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
        property_repo: Arc<dyn PropertyRepository>,
        data_repo: Arc<dyn DataRepository>,
        record_uow: Arc<dyn RecordUnitOfWork>,
    ) -> Arc<Self> {
        let relation_target_validator =
            RelationTargetPolicy::new(database_repo.clone(), data_repo);
        Self::new_with_relation_target_validator(
            database_repo,
            property_repo,
            record_uow,
            relation_target_validator,
        )
    }

    pub fn new_with_relation_target_validator(
        database_repo: Arc<dyn RepositoryV1<DatabaseId, Database>>,
        property_repo: Arc<dyn PropertyRepository>,
        record_uow: Arc<dyn RecordUnitOfWork>,
        relation_target_validator: Arc<dyn RelationTargetValidationPort>,
    ) -> Arc<Self> {
        Arc::new(Self {
            database_repo,
            writer: RecordWriter {
                properties: property_repo,
                records: record_uow,
                targets: relation_target_validator,
            },
        })
    }
}

#[async_trait::async_trait]
impl AddDataInputPort for AddDataInteractorImpl {
    async fn execute(
        &self,
        input: AddDataInputData<'_>,
    ) -> errors::Result<Data> {
        let scope = DatabaseScope::new(input.tenant_id, input.database_id);
        let database =
            scope.require_database(self.database_repo.as_ref()).await?;
        self.writer
            .create(
                &database,
                &DataId::default(),
                input.name,
                input.property_data,
            )
            .await
    }
}
