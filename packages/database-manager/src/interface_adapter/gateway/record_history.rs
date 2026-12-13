//! A before-image belongs to the transaction replacing it. The current
//! revision needs no copy or backfill. Reads never reconstruct an unobserved
//! revision from the outbox, which deliberately omits compatibility writes.
use super::*;
use crate::usecase::ArchivedProperty;
use sha2::{Digest, Sha256};
use sqlx::{MySql, QueryBuilder, Transaction};
use std::collections::{BTreeMap, HashMap};

/// The exact encoded bytes and both versions are part of value identity.
/// A title edit or Property rename can reuse the same large document. The
/// database key also includes the tenant, database, and record IDs.
fn value_digest(
    type_key: &str,
    version: u16,
    encoding: u16,
    raw: &str,
) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update((type_key.len() as u64).to_be_bytes());
    hash.update(type_key.as_bytes());
    hash.update(version.to_be_bytes());
    hash.update(encoding.to_be_bytes());
    hash.update(raw.as_bytes());
    hash.finalize().into()
}

struct SavedValue {
    type_ref: PropertyTypeRef,
    encoding: u16,
    raw: String,
    digest: [u8; 32],
}

impl TryFrom<EncodedPropertyValue> for SavedValue {
    type Error = errors::Error;
    fn try_from(value: EncodedPropertyValue) -> errors::Result<Self> {
        let raw = serde_json::to_string(&value.raw_value)
            .map_err(errors::Error::invalid)?;
        let type_ref = value.type_ref;
        let encoding = value.encoding_version.get();
        let digest = value_digest(
            type_ref.key.as_str(),
            type_ref.version.get(),
            encoding,
            &raw,
        );
        Ok(Self {
            type_ref,
            encoding,
            raw,
            digest,
        })
    }
}

struct SavedProperty<'a> {
    record: &'a Data,
    id: &'a str,
    key: String,
    label: String,
    type_ref: PropertyTypeRef,
    value: Option<SavedValue>,
}

#[derive(sqlx::FromRow)]
struct ArchivedRow {
    property_id: String,
    property_key: String,
    display_name: String,
    type_key: String,
    type_version: u16,
    value_digest: Option<Vec<u8>>,
    value_type: Option<String>,
    value_version: Option<u16>,
    value_encoding_version: Option<u16>,
    value: Option<String>,
}

fn incomplete_history() -> errors::Error {
    errors::Error::internal_server_error("incomplete record version")
}

pub(super) async fn archived_properties(
    tx: &mut Transaction<'_, MySql>,
    tenant: &TenantId,
    record: &RecordReference,
    version: RecordVersion,
    count: u16,
) -> errors::Result<BTreeMap<PropertyId, ArchivedProperty>> {
    let rows = sqlx::query_as::<_, ArchivedRow>(
        "SELECT p.property_id, p.property_key, p.display_name, p.type_key, p.type_version,
                p.value_digest, v.type_key AS value_type, v.type_version AS value_version,
                v.value_encoding_version, v.value
         FROM record_version_properties p
         LEFT JOIN record_version_values v ON v.tenant_id = p.tenant_id
            AND v.database_id = p.database_id AND v.data_id = p.data_id
            AND v.value_digest = p.value_digest
         WHERE p.tenant_id = ? AND p.database_id = ? AND p.data_id = ? AND p.record_version = ?",
    )
    .bind(tenant.as_str())
    .bind(record.database_id().as_str())
    .bind(record.data_id().as_str())
    .bind(version.get())
    .fetch_all(&mut **tx)
    .await?;
    let mut properties = BTreeMap::new();
    for row in rows {
        let value = match row.value_digest {
            None => None,
            Some(digest) => {
                let key = row.value_type.ok_or_else(incomplete_history)?;
                let version =
                    row.value_version.ok_or_else(incomplete_history)?;
                let encoding = row
                    .value_encoding_version
                    .ok_or_else(incomplete_history)?;
                let raw = row.value.ok_or_else(incomplete_history)?;
                if digest.as_slice()
                    != value_digest(&key, version, encoding, &raw)
                {
                    return Err(incomplete_history());
                }
                Some(EncodedPropertyValue {
                    type_ref: PropertyTypeRef::new(
                        PropertyTypeKey::new(key)?,
                        PropertyTypeVersion::new(version)?,
                    ),
                    encoding_version: ValueEncodingVersion::new(encoding)?,
                    raw_value: serde_json::from_str(&raw)
                        .map_err(errors::Error::internal_server_error)?,
                })
            }
        };
        properties.insert(
            row.property_id.parse()?,
            ArchivedProperty {
                key: row.property_key,
                label: row.display_name,
                type_ref: PropertyTypeRef::new(
                    PropertyTypeKey::new(row.type_key)?,
                    PropertyTypeVersion::new(row.type_version)?,
                ),
                value,
            },
        );
    }
    if properties.len() != usize::from(count) {
        return Err(incomplete_history());
    }
    Ok(properties)
}

impl DataRepositoryImpl {
    fn archive_properties<'a>(
        &self,
        record: &'a Data,
        fields: &'a [FieldRow],
    ) -> errors::Result<Vec<SavedProperty<'a>>> {
        let mut result = Vec::with_capacity(fields.len());
        for field in fields {
            let definition =
                field.definition(self.property_definition_mode)?;
            // Rollup and formula results depend on today's inputs and permissions.
            if matches!(
                definition.config(),
                ResolvedPropertyConfig::Known(
                    PropertyConfig::Formula(_) | PropertyConfig::Rollup(_)
                )
            ) {
                continue;
            }
            let data = record
                .get_property_data(definition.id())
                .ok_or_else(|| {
                    errors::Error::internal_server_error(
                        "incomplete record snapshot",
                    )
                })?;
            result.push(SavedProperty {
                record,
                id: &field.id,
                key: definition.name().into(),
                label: definition.display_name().into(),
                type_ref: definition.type_ref(),
                value: self
                    .encoded_snapshot_value(fields, data)?
                    .map(SavedValue::try_from)
                    .transpose()?,
            });
        }
        Ok(result)
    }

    pub(super) async fn archive_current(
        &self,
        tx: &mut Transaction<'_, MySql>,
        record: &Data,
        fields: &[FieldRow],
    ) -> errors::Result<()> {
        self.archive_batch(tx, std::slice::from_ref(record), fields)
            .await
    }

    async fn archive_batch(
        &self,
        tx: &mut Transaction<'_, MySql>,
        records: &[Data],
        fields: &[FieldRow],
    ) -> errors::Result<()> {
        let mut properties = Vec::new();
        let mut headers = Vec::new();
        for record in records {
            let cells = self.archive_properties(record, fields)?;
            headers.push((record, cells.len() as u16));
            properties.extend(cells);
        }
        let mut insert = QueryBuilder::<MySql>::new(
            "INSERT INTO record_versions
             (tenant_id, database_id, data_id, record_version, name, updated_at, property_count) ",
        );
        insert.push_values(headers, |mut row, (record, count)| {
            row.push_bind(record.tenant_id().as_str())
                .push_bind(record.database_id().as_str())
                .push_bind(record.id().as_str())
                .push_bind(record.record_version().get())
                .push_bind(record.name().to_string())
                .push_bind(record.updated_at())
                .push_bind(count);
        });
        insert.build().execute(&mut **tx).await?;
        Self::archive_values(tx, &properties).await?;
        for chunk in properties.chunks(256) {
            let mut insert = QueryBuilder::<MySql>::new(
                "INSERT INTO record_version_properties
                 (tenant_id, database_id, data_id, record_version, property_id,
                  property_key, display_name, type_key, type_version, value_digest) ",
            );
            insert.push_values(chunk, |mut row, p| {
                let record = p.record;
                row.push_bind(record.tenant_id().as_str())
                    .push_bind(record.database_id().as_str())
                    .push_bind(record.id().as_str())
                    .push_bind(record.record_version().get())
                    .push_bind(p.id)
                    .push_bind(&p.key)
                    .push_bind(&p.label)
                    .push_bind(p.type_ref.key.as_str())
                    .push_bind(p.type_ref.version.get())
                    .push_bind(
                        p.value.as_ref().map(|v| v.digest.as_slice()),
                    );
            });
            insert.build().execute(&mut **tx).await?;
        }
        Ok(())
    }

    async fn archive_values(
        tx: &mut Transaction<'_, MySql>,
        properties: &[SavedProperty<'_>],
    ) -> errors::Result<()> {
        let values = properties
            .iter()
            .filter_map(|p| p.value.as_ref().map(|v| (p.record, v)))
            .collect::<Vec<_>>();
        let mut remaining = values.as_slice();
        while !remaining.is_empty() {
            // Bound bulk statements by payload as well as row count. A single
            // larger value still goes through the normal single-value path.
            let mut size = 0;
            let mut count = 0;
            for (_, v) in remaining.iter().take(256) {
                size += v.raw.len();
                if size > 2 * 1024 * 1024 && count > 0 {
                    break;
                }
                count += 1;
            }
            let (chunk, rest) = remaining.split_at(count);
            let mut insert = QueryBuilder::<MySql>::new(
                "INSERT INTO record_version_values
                 (tenant_id, database_id, data_id, value_digest, type_key, type_version,
                  value_encoding_version, value) ",
            );
            insert.push_values(chunk, |mut row, (record, v)| {
                row.push_bind(record.tenant_id().as_str())
                    .push_bind(record.database_id().as_str())
                    .push_bind(record.id().as_str())
                    .push_bind(v.digest.as_slice())
                    .push_bind(v.type_ref.key.as_str())
                    .push_bind(v.type_ref.version.get())
                    .push_bind(v.encoding)
                    .push_bind(&v.raw);
            });
            // Reuse only a matching digest. Do not suppress other SQL errors.
            insert.push(
                " ON DUPLICATE KEY UPDATE value_digest = value_digest",
            );
            insert.build().execute(&mut **tx).await?;
            remaining = rest;
        }
        Ok(())
    }

    pub(super) async fn archive_locked_row(
        &self,
        tx: &mut Transaction<'_, MySql>,
        row: DataRow,
        fields: &[FieldRow],
    ) -> errors::Result<()> {
        let canonical = self
            .load_locked_canonical_values(
                tx,
                &row.tenant_id,
                &row.object_id,
                &row.id,
            )
            .await?;
        let record = hydrate_data_row(
            row,
            fields,
            &canonical,
            self.property_value_mode,
            self.property_definition_mode,
        )?;
        self.archive_current(tx, &record, fields).await
    }

    /// Used by schema changes and the Markdown migration. The caller holds
    /// the Database lock and advances precisely these revisions before commit.
    pub async fn archive_before_schema_change(
        &self,
        tx: &mut Transaction<'_, MySql>,
        tenant: &TenantId,
        database: &DatabaseId,
        selected: Option<&std::collections::BTreeSet<String>>,
    ) -> errors::Result<()> {
        let fields =
            self.lock_database_and_fields(tx, tenant, database).await?;
        let mut after = String::new();
        loop {
            let rows = sqlx::query_as::<_, DataRow>(
                "SELECT * FROM data WHERE tenant_id = ? AND object_id = ? AND id > ?
                 ORDER BY id LIMIT 32 FOR UPDATE",
            )
            .bind(tenant.as_str())
            .bind(database.as_str())
            .bind(&after)
            .fetch_all(&mut **tx)
            .await?;
            let Some(last) = rows.last() else { break };
            after.clone_from(&last.id);
            let rows = rows
                .into_iter()
                .filter(|row| {
                    selected.is_none_or(|ids| ids.contains(&row.id))
                })
                .collect::<Vec<_>>();
            if rows.is_empty() {
                continue;
            }
            let mut canonical = HashMap::new();
            if self.property_value_mode.reads_canonical_first() {
                let mut query = QueryBuilder::<MySql>::new(
                    "SELECT * FROM property_values WHERE tenant_id = ",
                );
                query
                    .push_bind(tenant.as_str())
                    .push(" AND database_id = ")
                    .push_bind(database.as_str())
                    .push(" AND data_id IN (");
                let mut ids = query.separated(", ");
                for row in &rows {
                    ids.push_bind(&row.id);
                }
                query.push(") ORDER BY data_id, property_id FOR UPDATE");
                for row in query
                    .build_query_as::<PropertyValueRow>()
                    .fetch_all(&mut **tx)
                    .await?
                {
                    canonical.insert(
                        (row.data_id.clone(), row.property_id.clone()),
                        row,
                    );
                }
            }
            let records = rows
                .into_iter()
                .map(|row| {
                    hydrate_data_row(
                        row,
                        &fields,
                        &canonical,
                        self.property_value_mode,
                        self.property_definition_mode,
                    )
                })
                .collect::<errors::Result<Vec<_>>>()?;
            self.archive_batch(tx, &records, &fields).await?;
        }
        Ok(())
    }
}
