//! Reads the narrow copy of each record in `record_projections`.
//!
//! The copy is refreshed by whoever reads it. Some writers (upserts, link
//! edits) leave no outbox event, so an event consumer would miss them; a
//! comparison with `data` cannot.

use std::collections::BTreeMap;

use super::*;

/// Below this many records, reading `data` itself is fast enough.
const MIN_RECORDS: i64 = 500;
const REFRESH_BATCH: u32 = 1_000;
/// Refreshes one read may do. A larger Database catches up over a few reads,
/// each of which falls back to `data`.
const MAX_REFRESH_BATCHES: usize = 5;

const JOIN_AND_STALE: &str = "
    FROM data d
    LEFT JOIN record_projections p
      ON p.tenant_id = d.tenant_id
     AND p.database_id = d.object_id
     AND p.data_id = d.id
    WHERE d.tenant_id = ? AND d.object_id = ?
      AND (p.data_id IS NULL
           OR p.record_version <> d.record_version
           OR p.record_updated_at <> d.updated_at
           OR p.document_slots <> ?)";

#[derive(sqlx::FromRow)]
struct ProjectionRow {
    data_id: String,
    name: String,
    record_version: u64,
    record_created_at: chrono::DateTime<chrono::Utc>,
    record_updated_at: chrono::DateTime<chrono::Utc>,
    slot_values: String,
}

impl ProjectionRow {
    fn into_data_row(
        self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        fields: &[FieldRow],
    ) -> errors::Result<DataRow> {
        let mut values: BTreeMap<u32, Option<String>> =
            serde_json::from_str(&self.slot_values)
                .map_err(errors::Error::invalid)?;
        let mut row = DataRow {
            id: self.data_id,
            tenant_id: tenant_id.to_string(),
            object_id: database_id.to_string(),
            name: self.name,
            record_version: self.record_version,
            created_at: self.record_created_at,
            updated_at: self.record_updated_at,
            ..Default::default()
        };
        for field in fields {
            // A slot added after the copy was made has no value until a
            // write moves the record version.
            if let Some(value) = values.remove(&field.field_num).flatten() {
                row.update_field(field.field_num, value)?;
            }
        }
        Ok(row)
    }
}

fn is_document(field: &FieldRow) -> errors::Result<bool> {
    Ok(matches!(
        PropertyType::from_meta(
            &field.datatype,
            field.datatype_meta.clone()
        )?,
        PropertyType::Html
            | PropertyType::RichText
            | PropertyType::Markdown
    ))
}

struct Slots {
    documents: String,
    copied: Vec<u32>,
}

impl Slots {
    fn of(fields: &[FieldRow]) -> errors::Result<Self> {
        let (mut documents, mut copied) = (vec![], vec![]);
        for field in fields {
            // Slot numbers become column names below.
            if field.field_num > MAX_PROPERTY_NUM {
                return Err(errors::Error::invalid(
                    "Invalid property slot",
                ));
            }
            if is_document(field)? {
                documents.push(field.field_num.to_string());
            } else {
                copied.push(field.field_num);
            }
        }
        Ok(Self {
            documents: documents.join(","),
            copied,
        })
    }

    /// The values never leave the database, and a row's version is copied
    /// in the same statement as its values.
    fn refresh_sql(&self) -> String {
        let pairs = self
            .copied
            .iter()
            .map(|slot| format!("'{slot}', d.value{slot}"))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "INSERT INTO record_projections (
                tenant_id, database_id, data_id, name, record_version,
                record_created_at, record_updated_at, document_slots,
                slot_values)
             SELECT d.tenant_id, d.object_id, d.id, d.name,
                d.record_version, d.created_at, d.updated_at, ?,
                JSON_OBJECT({pairs})
             {JOIN_AND_STALE}
             LIMIT {REFRESH_BATCH}
             ON DUPLICATE KEY UPDATE
                name = VALUES(name),
                record_version = VALUES(record_version),
                record_created_at = VALUES(record_created_at),
                record_updated_at = VALUES(record_updated_at),
                document_slots = VALUES(document_slots),
                slot_values = VALUES(slot_values)"
        )
    }
}

/// The records of a large Database with the values of `requested`, or
/// `None` when the caller should read `data`: the Database is small, a
/// document was asked for, or the copy could not be brought up to date.
pub(super) async fn read(
    db: &Db,
    tenant_id: &TenantId,
    database_id: &DatabaseId,
    fields: &[FieldRow],
    requested: &[FieldRow],
) -> errors::Result<Option<Vec<DataRow>>> {
    for field in requested {
        if is_document(field)? {
            return Ok(None);
        }
    }
    let records = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM (
            SELECT 1 FROM data
            WHERE tenant_id = ? AND object_id = ? LIMIT ?
         ) AS counted",
    )
    .bind(tenant_id.to_string())
    .bind(database_id.to_string())
    .bind(MIN_RECORDS)
    .fetch_one(db.pool().as_ref())
    .await?;
    if records < MIN_RECORDS {
        return Ok(None);
    }
    let copy =
        read_copy(db, tenant_id, database_id, fields, requested).await;
    // The copy only saves time. Never fail a listing because of it.
    Ok(copy.unwrap_or_else(|error| {
        tracing::warn!(
            %tenant_id, %database_id, %error,
            "record projection is unavailable; reading data"
        );
        None
    }))
}

async fn read_copy(
    db: &Db,
    tenant_id: &TenantId,
    database_id: &DatabaseId,
    fields: &[FieldRow],
    requested: &[FieldRow],
) -> errors::Result<Option<Vec<DataRow>>> {
    if !refresh(db, tenant_id, database_id, &Slots::of(fields)?).await? {
        return Ok(None);
    }
    let rows = sqlx::query_as::<_, ProjectionRow>(
        "SELECT data_id, name, record_version, record_created_at,
            record_updated_at, slot_values
         FROM record_projections
         WHERE tenant_id = ? AND database_id = ?",
    )
    .bind(tenant_id.to_string())
    .bind(database_id.to_string())
    .fetch_all(db.pool().as_ref())
    .await?;
    rows.into_iter()
        .map(|row| row.into_data_row(tenant_id, database_id, requested))
        .collect::<errors::Result<Vec<_>>>()
        .map(Some)
}

/// Whether every record's copy is current.
async fn refresh(
    db: &Db,
    tenant_id: &TenantId,
    database_id: &DatabaseId,
    slots: &Slots,
) -> errors::Result<bool> {
    let stale = format!("SELECT d.id {JOIN_AND_STALE} LIMIT 1");
    let refresh = slots.refresh_sql();
    for batch in 0..=MAX_REFRESH_BATCHES {
        let behind = sqlx::query_scalar::<_, String>(&stale)
            .bind(tenant_id.to_string())
            .bind(database_id.to_string())
            .bind(&slots.documents)
            .fetch_optional(db.pool().as_ref())
            .await?
            .is_some();
        if !behind {
            return Ok(true);
        }
        if batch < MAX_REFRESH_BATCHES {
            sqlx::query(&refresh)
                .bind(&slots.documents)
                .bind(tenant_id.to_string())
                .bind(database_id.to_string())
                .bind(&slots.documents)
                .execute(db.pool().as_ref())
                .await?;
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(slot: u32, kind: PropertyType) -> FieldRow {
        FieldRow {
            id: PropertyId::default().to_string(),
            tenant_id: TenantId::default().to_string(),
            object_id: DatabaseId::default().to_string(),
            field_name: "value".into(),
            field_display_name: "Value".into(),
            datatype: kind.to_string(),
            datatype_meta: kind.get_meta().expect("meta"),
            is_indexed: false,
            field_num: slot,
            meta_json: None,
            type_key: None,
            type_version: None,
            type_config: None,
        }
    }

    #[test]
    fn documents_are_named_and_not_copied() {
        let slots = Slots::of(&[
            field(0, PropertyType::String),
            field(1, PropertyType::RichText),
            field(7, PropertyType::Markdown),
            field(50, PropertyType::Integer),
        ])
        .unwrap();
        assert_eq!(slots.documents, "1,7");
        let sql = slots.refresh_sql();
        assert!(sql.contains("JSON_OBJECT('0', d.value0, '50', d.value50)"));
        assert!(!sql.contains("value1,") && !sql.contains("value7"));
        assert!(sql.contains("d.tenant_id = ? AND d.object_id = ?"));
        assert!(Slots::of(&[field(51, PropertyType::String)]).is_err());
    }
}
