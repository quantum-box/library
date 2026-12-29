use crate::{
    ArchivedRecord, Backlink, Data, DataId, DatabaseId, OffsetPage,
    OffsetPaginator, PropertyId, RecordMutationDecision, RecordOperationId,
    RecordPropertyPatch, RecordReference, RecordVersion, Result, Session,
    UpsertOutcome, VersionSummary,
};
use database_manager::{
    AddDataInputData, DeleteDataInputData, GetDataInputData,
    PatchRecordInputData, SearchDataInputData, UpdateDataInputData,
    UpsertDataInputData,
};

impl Session<'_> {
    pub async fn create_record(
        &self,
        database_id: &DatabaseId,
        name: &str,
        properties: Vec<RecordPropertyPatch>,
    ) -> Result<Data> {
        self.app
            .add_data_usecase()
            .execute(AddDataInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
                name,
                property_data: properties,
            })
            .await
    }

    pub async fn get_record(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
    ) -> Result<Data> {
        self.app
            .get_data_usecase()
            .execute(&GetDataInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
                data_id,
            })
            .await
    }

    /// Match the entire record name, or use an empty query to page by ID.
    /// The counts cover the entire tenant/database scope of this query.
    pub async fn search_records(
        &self,
        database_id: &DatabaseId,
        query: &str,
        page: OffsetPage,
    ) -> Result<(Vec<Data>, OffsetPaginator)> {
        self.app
            .search_data()
            .execute(&SearchDataInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id: Some(database_id.clone()),
                query,
                page: Some(page.current_page()),
                page_size: Some(page.items_per_page()),
            })
            .await
    }

    /// Match a literal name fragment. Blank queries list all rows, newest first.
    pub async fn find_records(
        &self,
        database_id: &DatabaseId,
        query: &str,
        page: OffsetPage,
    ) -> Result<(Vec<Data>, OffsetPaginator)> {
        self.app
            .search_data()
            .execute_with_name_fragment(&SearchDataInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id: Some(database_id.clone()),
                query,
                page: Some(page.current_page()),
                page_size: Some(page.items_per_page()),
            })
            .await
    }

    /// Resolve labels in an authorized target database in batches of at most 256.
    pub async fn related_records(
        &self,
        database_id: &DatabaseId,
        ids: &[DataId],
    ) -> Result<Vec<crate::RelatedRecord>> {
        self.app
            .record_context()
            .related_records(self.tenant, database_id, ids)
            .await
    }

    /// Reject a stale version. Omitted properties keep their current values.
    /// Send [`crate::PropertyValueCommand::Clear`] to remove an individual value.
    pub async fn update_record(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
        expected_version: RecordVersion,
        name: &str,
        properties: Vec<RecordPropertyPatch>,
    ) -> Result<Data> {
        self.app
            .update_data_usecase()
            .execute_with_version(
                UpdateDataInputData {
                    executor: self.actor,
                    multi_tenancy: &self.tenancy,
                    tenant_id: self.tenant,
                    database_id,
                    data_id,
                    name,
                    data: properties,
                },
                Some(expected_version),
            )
            .await
    }

    /// Apply an edit with a stable operation ID. An identical retry returns
    /// the persisted decision, including the original version and event IDs.
    /// Check the decision for conflicts and rejections even on `Ok`.
    pub async fn patch_record(
        &self,
        record: &RecordReference,
        operation_id: &RecordOperationId,
        expected_version: RecordVersion,
        name: Option<&str>,
        properties: Vec<RecordPropertyPatch>,
    ) -> Result<RecordMutationDecision> {
        self.app
            .patch_record_usecase()
            .execute(PatchRecordInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id: record.database_id(),
                data_id: record.data_id(),
                operation_id,
                expected_version,
                name,
                properties,
            })
            .await
    }

    /// Create or update a client-assigned ID without checking a prior version.
    /// Use [`Self::update_record`] for edits that must detect concurrent writers.
    pub async fn upsert_record(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
        name: &str,
        properties: Vec<RecordPropertyPatch>,
    ) -> Result<(Data, UpsertOutcome)> {
        self.app
            .upsert_data_usecase()
            .execute(UpsertDataInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
                data_id,
                name,
                data: properties,
            })
            .await
    }

    pub async fn delete_record(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
    ) -> Result<Data> {
        self.delete_at_version(database_id, data_id, None).await
    }

    /// Delete the reviewed revision only. The engine checks it again under lock.
    pub async fn delete_record_at_version(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
        expected_version: RecordVersion,
    ) -> Result<Data> {
        self.delete_at_version(database_id, data_id, Some(expected_version))
            .await
    }

    async fn delete_at_version(
        &self,
        database_id: &DatabaseId,
        data_id: &DataId,
        version: Option<RecordVersion>,
    ) -> Result<Data> {
        self.app
            .delete_data_usecase()
            .execute_with_version(
                &DeleteDataInputData {
                    executor: self.actor,
                    multi_tenancy: &self.tenancy,
                    tenant_id: self.tenant.as_str(),
                    database_id: database_id.as_str(),
                    data_id: data_id.as_str(),
                },
                version,
            )
            .await
    }

    /// List databases with relation fields targeting this database, in ID
    /// order. Authorize each source before calling [`Self::backlinks`] for
    /// a specific record.
    pub async fn source_databases(
        &self,
        target: &DatabaseId,
    ) -> Result<Vec<DatabaseId>> {
        self.app
            .record_context()
            .source_databases(self.tenant, target)
            .await
    }

    /// Retrieve incoming relations from a caller-authorized source database.
    pub async fn backlinks(
        &self,
        source: &DatabaseId,
        target: &RecordReference,
        after: Option<(&PropertyId, &DataId)>,
        limit: u32,
    ) -> Result<Vec<Backlink>> {
        self.app
            .record_context()
            .backlinks(self.tenant, source, target, after, limit)
            .await
    }

    pub async fn versions(
        &self,
        record: &RecordReference,
        before: RecordVersion,
        limit: u32,
    ) -> Result<Vec<VersionSummary>> {
        self.app
            .record_context()
            .versions(self.tenant, record, before, limit)
            .await
    }

    pub async fn archived_record(
        &self,
        record: &RecordReference,
        version: RecordVersion,
    ) -> Result<ArchivedRecord> {
        self.app
            .record_context()
            .archived_record(self.tenant, record, version)
            .await
    }
}
