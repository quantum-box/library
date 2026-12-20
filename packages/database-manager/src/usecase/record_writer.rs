use std::sync::Arc;

use crate::domain::{
    CreateRecordCommand, Data, DataId, Database, PatchRecordCommand,
    PropertyRepository, PropertyValueChange, RecordPropertyPatch,
    RecordUnitOfWork, RecordVersion,
};
use crate::usecase::RelationTargetValidationPort;

/// Shared orchestration for Add, Update and both branches of Upsert. The
/// domain plans the write before any external Relation checks or persistence.
#[derive(Debug, Clone)]
pub(super) struct RecordWriter {
    pub properties: Arc<dyn PropertyRepository>,
    pub records: Arc<dyn RecordUnitOfWork>,
    pub targets: Arc<dyn RelationTargetValidationPort>,
}

impl RecordWriter {
    pub async fn create(
        &self,
        database: &Database,
        id: &DataId,
        name: &str,
        inputs: Vec<RecordPropertyPatch>,
    ) -> errors::Result<Data> {
        let properties = self
            .properties
            .find_all(database.id(), database.tenant_id())
            .await?;
        let command = CreateRecordCommand::plan(
            database,
            id,
            name,
            &properties,
            inputs,
        )?;
        self.validate_targets(command.record(), command.changes())
            .await?;
        self.records.create_atomically(&command).await?;
        Ok(command.into_record())
    }

    pub async fn patch(
        &self,
        record: Data,
        name: &str,
        inputs: Vec<RecordPropertyPatch>,
        expected_version: Option<RecordVersion>,
    ) -> errors::Result<Data> {
        // Only project the requested definitions. An unrelated opaque
        // sibling can be preserved without understanding its type.
        let ids = inputs
            .iter()
            .map(RecordPropertyPatch::property_id)
            .collect::<Vec<_>>();
        let properties = self
            .properties
            .find_by_ids(&ids, record.database_id(), record.tenant_id())
            .await?;
        let command = PatchRecordCommand::plan(
            record,
            name,
            &properties,
            inputs,
            expected_version,
        )?;
        self.validate_targets(command.record(), command.changes())
            .await?;
        let version = self.records.patch_atomically(&command).await?;
        Ok(command.into_persisted_record(version))
    }

    async fn validate_targets(
        &self,
        record: &Data,
        changes: &[PropertyValueChange],
    ) -> errors::Result<()> {
        for change in changes {
            self.targets
                .validate(record.tenant_id(), &change.property_data())
                .await?;
        }
        Ok(())
    }
}
