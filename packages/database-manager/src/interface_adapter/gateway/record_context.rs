use super::*;
use crate::usecase::{
    ArchivedRecord, Backlink, RecordContextQuery, RelatedRecord,
    VersionSummary,
};
use sqlx::{MySql, MySqlConnection, QueryBuilder};
use std::collections::{BTreeMap, BTreeSet};

#[derive(sqlx::FromRow)]
struct Header {
    id: String,
    name: String,
    record_version: u64,
}

impl TryFrom<Header> for RelatedRecord {
    type Error = errors::Error;
    fn try_from(row: Header) -> errors::Result<Self> {
        Ok(Self {
            id: row.id.parse()?,
            name: row.name,
            version: RecordVersion::new(row.record_version)?,
        })
    }
}

impl DataRepositoryImpl {
    /// Serialize compatibility Relation writes with target deletion. The
    /// application-level check alone cannot cover the gap before the write.
    pub(super) async fn lock_relation_targets(
        &self,
        connection: &mut MySqlConnection,
        record: &Data,
        changes: &[PropertyValueChange],
    ) -> errors::Result<()> {
        let mut targets = BTreeMap::<_, BTreeSet<_>>::new();
        for change in changes {
            let PropertyValueChange::Set { value, .. } = change else {
                continue;
            };
            let PropertyDataValue::Relation(db, ids) = value.value() else {
                continue;
            };
            targets.entry(db).or_default().extend(ids.iter());
        }
        if targets.is_empty() {
            return Ok(());
        }
        // Acquire both endpoints in the same order as schema mutations.
        targets.entry(record.database_id()).or_default();
        for db in targets.keys() {
            sqlx::query_scalar::<_, String>(
                "SELECT id FROM objects WHERE tenant_id = ? AND id = ? FOR UPDATE",
            )
            .bind(record.tenant_id().as_str()).bind(db.as_str())
            .fetch_optional(&mut *connection).await?
            .ok_or_else(|| errors::Error::not_found("resource not found"))?;
        }
        for (db, ids) in targets {
            let ids = ids.into_iter().collect::<Vec<&DataId>>();
            for chunk in ids.chunks(256) {
                let mut query = QueryBuilder::<MySql>::new(
                    "SELECT id FROM data WHERE tenant_id = ",
                );
                query
                    .push_bind(record.tenant_id().as_str())
                    .push(" AND object_id = ")
                    .push_bind(db.as_str())
                    .push(" AND id IN (");
                let mut values = query.separated(", ");
                for id in chunk {
                    values.push_bind(id.as_str());
                }
                query.push(") ORDER BY id FOR UPDATE");
                let found = query
                    .build_query_scalar::<String>()
                    .fetch_all(&mut *connection)
                    .await?;
                if found.len() != chunk.len()
                    || found.iter().zip(chunk).any(|(a, b)| a != b.as_str())
                {
                    return Err(errors::Error::not_found(
                        "relation target not found",
                    ));
                }
            }
        }
        Ok(())
    }

    // Before RelationEdge cutover a missing edge is not evidence of absence.
    // Only inspect the designated Relation column. Canonical values, including
    // an explicit empty set, win over CSV in canonical-first mode.
    fn referencing_query<'a>(
        &self,
        field: &'a FieldRow,
        target: &'a RecordReference,
        after: Option<&'a DataId>,
        limit: u32,
        scan: ReferenceScan,
    ) -> errors::Result<QueryBuilder<'a, MySql>> {
        let column = field.field_num;
        let has_legacy =
            self.property_value_mode.has_legacy_column(column)?;
        let canonical = self.property_value_mode.reads_canonical_first();
        let mut query = QueryBuilder::<MySql>::new(match scan {
            ReferenceScan::Children => "SELECT d.* FROM data d ",
            _ => "SELECT d.id, d.name, d.record_version FROM data d ",
        });
        if canonical {
            query.push("LEFT JOIN property_values v ON v.tenant_id = d.tenant_id
                AND v.database_id = d.object_id AND v.data_id = d.id AND v.property_id = ")
                .push_bind(&field.id);
        }
        query
            .push(" WHERE d.tenant_id = ")
            .push_bind(&field.tenant_id)
            .push(" AND d.object_id = ")
            .push_bind(&field.object_id);
        if matches!(scan, ReferenceScan::Guard)
            && field.object_id == target.database_id().as_str()
        {
            // A self-loop disappears with the record itself.
            query
                .push(" AND d.id <> ")
                .push_bind(target.data_id().as_str());
        }
        if let Some(id) = after {
            query.push(" AND d.id > ").push_bind(id.as_str());
        }
        if canonical {
            query.push(" AND IF(v.data_id IS NOT NULL, v.type_key = 'relation'
                AND JSON_UNQUOTE(JSON_EXTRACT(v.value, '$.database_id')) = ")
                .push_bind(target.database_id().as_str())
                .push(" AND JSON_CONTAINS(v.value, JSON_QUOTE(")
                .push_bind(target.data_id().as_str())
                .push("), '$.data_ids'), ");
        } else {
            query.push(" AND (");
        }
        if has_legacy {
            query
                .push(format!(
                    "SUBSTRING_INDEX(d.value{column}, ',', 1) = "
                ))
                .push_bind(target.database_id().as_str())
                .push(" AND FIND_IN_SET(")
                .push_bind(target.data_id().as_str())
                .push(format!(", d.value{column}) > 1"));
        } else {
            query.push("FALSE");
        }
        query.push(") ORDER BY d.id LIMIT ").push_bind(limit);
        if matches!(scan, ReferenceScan::Children) {
            query.push(" FOR UPDATE");
        }
        Ok(query)
    }

    pub(super) async fn lock_referencing_children(
        &self,
        connection: &mut MySqlConnection,
        field: &FieldRow,
        target: &RecordReference,
        after: Option<&DataId>,
    ) -> errors::Result<Vec<DataRow>> {
        Ok(self
            .referencing_query(
                field,
                target,
                after,
                32,
                ReferenceScan::Children,
            )?
            .build_query_as::<DataRow>()
            .fetch_all(connection)
            .await?)
    }

    pub(super) async fn guard_referenced_record(
        &self,
        connection: &mut MySqlConnection,
        tenant: &TenantId,
        target: &RecordReference,
    ) -> errors::Result<()> {
        // The target Database is already locked. Writers and schema changes
        // take this same lock, so no new reference can arrive during this read.
        let fields =
            incoming_fields(connection, tenant, target.database_id(), None)
                .await?;
        for field in fields {
            let property = field
                .definition(self.property_definition_mode)?
                .to_property()?;
            if property.property_type().is_parent()
                && property.database_id() == target.database_id()
            {
                // Parent has its own atomic clear + version bump.
                continue;
            }
            if self
                .referencing_query(
                    &field,
                    target,
                    None,
                    1,
                    ReferenceScan::Guard,
                )?
                .build()
                .fetch_optional(&mut *connection)
                .await?
                .is_some()
            {
                return Err(errors::Error::conflict(
                    "record is still referenced by a Relation",
                ));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum ReferenceScan {
    Links,
    Guard,
    Children,
}

async fn incoming_fields(
    connection: &mut MySqlConnection,
    tenant: &TenantId,
    target: &DatabaseId,
    source: Option<&DatabaseId>,
) -> errors::Result<Vec<FieldRow>> {
    Ok(sqlx::query_as::<_, FieldRow>(
        "SELECT f.* FROM relationships r JOIN fields f
         ON f.tenant_id = r.tenant_id AND f.object_id = r.object_id AND f.id = r.field_id
         WHERE r.tenant_id = ? AND r.target_object_id = ?
         AND (? IS NULL OR r.object_id = ?) ORDER BY r.object_id, r.field_id",
    ).bind(tenant.as_str()).bind(target.as_str())
        .bind(source.map(DatabaseId::as_str)).bind(source.map(DatabaseId::as_str))
        .fetch_all(connection).await?)
}

#[async_trait::async_trait]
impl RecordContextQuery for DataRepositoryImpl {
    async fn versions(
        &self,
        tenant: &TenantId,
        record: &RecordReference,
        before: RecordVersion,
        limit: u32,
    ) -> errors::Result<Vec<VersionSummary>> {
        sqlx::query_as::<_, (u64, String, chrono::DateTime<chrono::Utc>)>(
            "SELECT record_version, name, updated_at FROM record_versions
             WHERE tenant_id = ? AND database_id = ? AND data_id = ? AND record_version < ?
             ORDER BY record_version DESC LIMIT ?",
        ).bind(tenant.as_str()).bind(record.database_id().as_str()).bind(record.data_id().as_str())
            .bind(before.get()).bind(limit.min(101)).fetch_all(self.db.pool().as_ref()).await?
            .into_iter().map(|(version, name, updated_at)| Ok(VersionSummary {
                version: RecordVersion::new(version)?, name, updated_at,
            })).collect()
    }

    async fn archived_record(
        &self,
        tenant: &TenantId,
        record: &RecordReference,
        version: RecordVersion,
    ) -> errors::Result<ArchivedRecord> {
        let mut tx = self.db.pool().begin().await?;
        let (name, updated_at, count) = sqlx::query_as::<_, (String, chrono::DateTime<chrono::Utc>, u16)>(
            "SELECT name, updated_at, property_count FROM record_versions
             WHERE tenant_id = ? AND database_id = ? AND data_id = ? AND record_version = ?",
        ).bind(tenant.as_str()).bind(record.database_id().as_str()).bind(record.data_id().as_str())
            .bind(version.get()).fetch_optional(&mut *tx).await?
            .ok_or_else(|| errors::Error::not_found("record version not found"))?;
        let properties = super::record_history::archived_properties(
            &mut tx, tenant, record, version, count,
        )
        .await?;
        tx.commit().await?;
        Ok(ArchivedRecord {
            summary: VersionSummary {
                version,
                name,
                updated_at,
            },
            properties,
        })
    }

    async fn source_databases(
        &self,
        tenant: &TenantId,
        target: &DatabaseId,
    ) -> errors::Result<Vec<DatabaseId>> {
        sqlx::query_scalar::<_, String>(
            "SELECT DISTINCT object_id FROM relationships
             WHERE tenant_id = ? AND target_object_id = ? ORDER BY object_id",
        ).bind(tenant.as_str()).bind(target.as_str()).fetch_all(self.db.pool().as_ref()).await?
            .into_iter().map(|id| Ok(id.parse()?)).collect()
    }

    async fn backlinks(
        &self,
        tenant: &TenantId,
        source: &DatabaseId,
        target: &RecordReference,
        after: Option<(&PropertyId, &DataId)>,
        limit: u32,
    ) -> errors::Result<Vec<Backlink>> {
        let mut tx = self.db.pool().begin().await?;
        let fields = incoming_fields(
            &mut tx,
            tenant,
            target.database_id(),
            Some(source),
        )
        .await?;
        let mut links = Vec::new();
        let mut remaining = limit.min(257);
        for field in fields {
            if remaining == 0 {
                break;
            }
            if after.is_some_and(|(id, _)| field.id.as_str() < id.as_str())
            {
                continue;
            }
            let after_id = after
                .filter(|(id, _)| field.id.as_str() == id.as_str())
                .map(|(_, id)| id);
            let property = field
                .definition(self.property_definition_mode)?
                .to_property()?;
            if !matches!(property.property_type(), PropertyType::Relation(r) if &r.database_id == target.database_id())
            {
                return Err(errors::Error::conflict(
                    "Relation target configuration mismatch",
                ));
            }
            for source in self
                .referencing_query(
                    &field,
                    target,
                    after_id,
                    remaining,
                    ReferenceScan::Links,
                )?
                .build_query_as::<Header>()
                .fetch_all(&mut *tx)
                .await?
            {
                links.push(Backlink {
                    property_id: property.id().clone(),
                    label: property.display_name().clone(),
                    source: source.try_into()?,
                });
                remaining -= 1;
            }
        }
        tx.commit().await?;
        Ok(links)
    }

    async fn related_records(
        &self,
        tenant: &TenantId,
        database_id: &DatabaseId,
        ids: &[DataId],
    ) -> errors::Result<Vec<RelatedRecord>> {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        if ids.len() > 256 {
            return Err(errors::Error::invalid(
                "at most 256 related records per request",
            ));
        }
        let mut query = QueryBuilder::<MySql>::new(
            "SELECT id, name, record_version FROM data WHERE tenant_id = ",
        );
        query
            .push_bind(tenant.as_str())
            .push(" AND object_id = ")
            .push_bind(database_id.as_str())
            .push(" AND id IN (");
        let mut values = query.separated(", ");
        for id in ids {
            values.push_bind(id.as_str());
        }
        query.push(") ORDER BY id");
        query
            .build_query_as::<Header>()
            .fetch_all(self.db.pool().as_ref())
            .await?
            .into_iter()
            .map(TryInto::try_into)
            .collect()
    }
}
