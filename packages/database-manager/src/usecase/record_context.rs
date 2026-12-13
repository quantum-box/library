use crate::domain::{
    DataId, DatabaseId, EncodedPropertyValue, PropertyId, PropertyTypeRef,
    RecordReference, RecordVersion,
};
use chrono::{DateTime, Utc};
use std::{collections::BTreeMap, fmt::Debug};
use value_object::TenantId;

#[derive(Debug, Clone)]
pub struct VersionSummary {
    pub version: RecordVersion,
    pub name: String,
    pub updated_at: DateTime<Utc>,
}

/// Keep the label at the time of the edit. Neither a key rename nor reuse
/// of a legacy column may redirect a restore to a different Property.
#[derive(Debug, Clone)]
pub struct ArchivedProperty {
    pub key: String,
    pub label: String,
    pub type_ref: PropertyTypeRef,
    pub value: Option<EncodedPropertyValue>,
}

#[derive(Debug, Clone)]
pub struct ArchivedRecord {
    pub summary: VersionSummary,
    pub properties: BTreeMap<PropertyId, ArchivedProperty>,
}

#[derive(Debug, Clone)]
pub struct RelatedRecord {
    pub id: DataId,
    pub name: String,
    pub version: RecordVersion,
}

#[derive(Debug, Clone)]
pub struct Backlink {
    pub property_id: PropertyId,
    pub label: String,
    pub source: RelatedRecord,
}

/// Library resolves and authorizes each endpoint before requesting its rows.
/// Database Manager only sees tenant-scoped, stable database and record IDs.
#[async_trait::async_trait]
pub trait RecordContextQuery: Debug + Send + Sync {
    async fn versions(
        &self,
        tenant: &TenantId,
        record: &RecordReference,
        before: RecordVersion,
        limit: u32,
    ) -> errors::Result<Vec<VersionSummary>>;

    async fn archived_record(
        &self,
        tenant: &TenantId,
        record: &RecordReference,
        version: RecordVersion,
    ) -> errors::Result<ArchivedRecord>;

    async fn source_databases(
        &self,
        tenant: &TenantId,
        target: &DatabaseId,
    ) -> errors::Result<Vec<DatabaseId>>;

    async fn backlinks(
        &self,
        tenant: &TenantId,
        source: &DatabaseId,
        target: &RecordReference,
        after: Option<(&PropertyId, &DataId)>,
        limit: u32,
    ) -> errors::Result<Vec<Backlink>>;

    async fn related_records(
        &self,
        tenant: &TenantId,
        database_id: &DatabaseId,
        ids: &[DataId],
    ) -> errors::Result<Vec<RelatedRecord>>;
}
