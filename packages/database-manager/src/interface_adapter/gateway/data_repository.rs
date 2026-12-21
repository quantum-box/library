use super::*;
use crate::property_definition_rollout::PropertyDefinitionStorageMode;
use crate::property_value_rollout::PropertyValueStorageMode;
use crate::relation_edge_rollout::RelationEdgeWriteMode;
use chrono::Utc;
use std::collections::{BTreeMap, HashSet};

const CREATE_DATA_SCOPED_SQL: &str = r#"
    INSERT INTO data (
        id,
        tenant_id,
        object_id,
        name,
        created_at,
        updated_at
    )
    SELECT
        ?,
        ?,
        scoped_database.id,
        ?,
        ?,
        ?
    FROM objects AS scoped_database
    WHERE scoped_database.tenant_id = ?
      AND scoped_database.id = ?
"#;

const FIND_DATA_BY_ID_SQL: &str = r#"
    SELECT
        *
    FROM
        data
    WHERE
        tenant_id = ? and object_id = ? and id = ?
"#;

#[derive(Clone, Debug)]
pub struct DataRepositoryImpl {
    pub db: Arc<Db>,
    pub property_value_mode: PropertyValueStorageMode,
    pub property_definition_mode: PropertyDefinitionStorageMode,
    pub(super) relation_edge_mode: RelationEdgeWriteMode,
}

impl DataRepositoryImpl {
    pub fn new(db: Arc<Db>) -> Arc<Self> {
        Self::new_with_storage_modes(
            db,
            Default::default(),
            Default::default(),
        )
    }

    pub fn new_with_property_value_mode(
        db: Arc<Db>,
        property_value_mode: PropertyValueStorageMode,
    ) -> Arc<Self> {
        Self::new_with_storage_modes(
            db,
            property_value_mode,
            Default::default(),
        )
    }

    pub fn new_with_storage_modes(
        db: Arc<Db>,
        property_value_mode: PropertyValueStorageMode,
        property_definition_mode: PropertyDefinitionStorageMode,
    ) -> Arc<Self> {
        Arc::new(Self {
            db,
            property_value_mode,
            property_definition_mode,
            relation_edge_mode: Default::default(),
        })
    }

    /// Test/internal constructor for the dormant RelationEdge writer.
    ///
    /// Normal application factories intentionally use `new_with_storage_modes`
    /// and therefore cannot enable edge writes in this rollout slice.
    #[cfg(test)]
    pub(super) fn new_with_all_storage_modes(
        db: Arc<Db>,
        property_value_mode: PropertyValueStorageMode,
        property_definition_mode: PropertyDefinitionStorageMode,
        relation_edge_mode: RelationEdgeWriteMode,
    ) -> Arc<Self> {
        Arc::new(Self {
            db,
            property_value_mode,
            property_definition_mode,
            relation_edge_mode,
        })
    }
}

impl DataRepositoryImpl {
    pub(super) async fn lock_database_and_fields(
        &self,
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<Vec<FieldRow>> {
        // Record writes serialize with Property-schema writes at the Database
        // boundary. TiDB does not enforce shared locks by default, so a
        // `FOR SHARE` read could validate one definition and then persist a
        // value after a concurrent writer replaced it.
        let database = sqlx::query_scalar::<_, String>(
            r#"
            SELECT id FROM objects
            WHERE tenant_id = ? AND id = ?
            FOR UPDATE
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .fetch_optional(&mut **transaction)
        .await?;
        if database.is_none() {
            return Err(errors::Error::not_found("resource not found"));
        }

        Ok(sqlx::query_as::<_, FieldRow>(super::LOCK_FIELDS_SQL)
            .bind(tenant_id.to_string())
            .bind(database_id.to_string())
            .fetch_all(&mut **transaction)
            .await?)
    }

    pub(super) fn persisted_property(
        &self,
        fields: &[FieldRow],
        requested: &Property,
    ) -> errors::Result<(Property, u32)> {
        let field = fields
            .iter()
            .find(|field| *requested.id() == field.id)
            .ok_or_else(|| {
                errors::Error::not_found("resource not found")
            })?;
        // A canonical definition owned by a newer binary is read-only even
        // while legacy definitions remain authoritative. Without this guard,
        // an older writer could replace its opaque canonical value with a
        // value encoded from the stale legacy type.
        field.ensure_canonical_definition_writable()?;
        let persisted = field
            .definition(self.property_definition_mode)?
            .to_property()?;
        if persisted.tenant_id() != requested.tenant_id()
            || persisted.database_id() != requested.database_id()
            || persisted.property_type().kind()
                != requested.property_type().kind()
        {
            return Err(errors::Error::conflict(
                "Property definition changed during record mutation",
            ));
        }
        Ok((persisted, field.field_num))
    }

    pub(super) async fn ensure_existing_canonical_is_writable(
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        data_id: &DataId,
        property: &Property,
    ) -> errors::Result<()> {
        let row = sqlx::query_as::<_, PropertyValueRow>(
            r#"
            SELECT tenant_id, database_id, data_id, property_id, type_key,
                   type_version, value_encoding_version, value
            FROM property_values
            WHERE tenant_id = ? AND database_id = ?
              AND data_id = ? AND property_id = ?
            FOR UPDATE
            "#,
        )
        .bind(property.tenant_id().to_string())
        .bind(property.database_id().to_string())
        .bind(data_id.to_string())
        .bind(property.id().to_string())
        .fetch_optional(&mut **transaction)
        .await?;

        if let Some(row) = row {
            BUILTIN_PROPERTY_TYPE_REGISTRY
                .decode_for_type(property.property_type(), row.envelope()?)?
                .ensure_writable()?;
        }
        Ok(())
    }

    async fn clear_property_value(
        &self,
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        data_id: &DataId,
        property: &Property,
        field_num: u32,
    ) -> errors::Result<()> {
        if self.property_value_mode.writes_canonical() {
            sqlx::query(
                r#"
                DELETE FROM property_values
                WHERE tenant_id = ? AND database_id = ?
                  AND data_id = ? AND property_id = ?
                "#,
            )
            .bind(property.tenant_id().to_string())
            .bind(property.database_id().to_string())
            .bind(data_id.to_string())
            .bind(property.id().to_string())
            .execute(&mut **transaction)
            .await?;
        }
        if !self.property_value_mode.has_legacy_column(field_num)? {
            return Ok(());
        }
        sqlx::query(&format!(
            "UPDATE data SET value{field_num} = NULL \
             WHERE tenant_id = ? AND object_id = ? AND id = ?"
        ))
        .bind(property.tenant_id().to_string())
        .bind(property.database_id().to_string())
        .bind(data_id.to_string())
        .execute(&mut **transaction)
        .await?;
        Ok(())
    }

    pub(super) async fn validate_parent_change(
        &self,
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        data_id: &DataId,
        fields: &[FieldRow],
        change: &PropertyValueChange,
    ) -> errors::Result<()> {
        let PropertyValueChange::Set { property, value } = change else {
            return Ok(());
        };
        if !property.property_type().is_parent() {
            return Ok(());
        }
        let (property, field_num) =
            self.persisted_property(fields, property)?;
        let PropertyDataValue::Relation(_, targets) = value.value() else {
            return Err(errors::Error::invalid(
                "invalid Parent Property value",
            ));
        };
        let Some(mut ancestor) = targets.first().cloned() else {
            return Ok(());
        };
        // The caller holds the Database row lock, so simultaneous moves
        // validate against one another's committed ancestry.
        let column =
            if self.property_value_mode.has_legacy_column(field_num)? {
                format!("value{field_num}")
            } else {
                "CAST(NULL AS CHAR)".to_owned()
            };
        let sql = format!(
            "SELECT {column} FROM data \
             WHERE tenant_id = ? AND object_id = ? AND id = ? FOR UPDATE"
        );
        let mut visited = HashSet::from([data_id.clone()]);
        let mut direct_parent = true;
        loop {
            if !visited.insert(ancestor.clone()) {
                return Err(errors::Error::invalid(
                    "a Parent Property cannot create a page cycle",
                ));
            }
            let row = sqlx::query_scalar::<_, Option<String>>(&sql)
                .bind(property.tenant_id().to_string())
                .bind(property.database_id().to_string())
                .bind(ancestor.to_string())
                .fetch_optional(&mut **transaction)
                .await?;
            if row.is_none() && direct_parent {
                return Err(errors::Error::not_found(
                    "parent page not found",
                ));
            }
            let Some(legacy) = row else {
                return Ok(());
            };
            // A missing legacy cell must not hide a canonical ancestor and
            // permit a cycle. An opaque value cannot certify an acyclic path.
            let canonical = if self
                .property_value_mode
                .reads_canonical_first()
            {
                sqlx::query_as::<_, PropertyValueRow>(
                    "SELECT * FROM property_values WHERE tenant_id = ? AND database_id = ?
                     AND data_id = ? AND property_id = ? FOR UPDATE",
                )
                .bind(property.tenant_id().as_str())
                .bind(property.database_id().as_str())
                .bind(ancestor.as_str())
                .bind(property.id().as_str())
                .fetch_optional(&mut **transaction)
                .await?
            } else {
                None
            };
            let parent = match (canonical, legacy) {
                (Some(row), _) => {
                    PropertyData::from_envelope(&property, row.envelope()?)?
                }
                (None, Some(stored)) => {
                    PropertyData::from_storage(&property, stored)?
                }
                (None, None) => return Ok(()),
            };
            if matches!(parent.envelope(), Some(PropertyValue::Opaque(_))) {
                return Err(errors::Error::conflict(
                    "unknown Parent Property value",
                ));
            }
            let Some(PropertyDataValue::Relation(_, targets)) =
                parent.value()
            else {
                return Ok(());
            };
            let Some(next) = targets.first() else {
                return Ok(());
            };
            ancestor = next.clone();
            direct_parent = false;
        }
    }

    pub(super) async fn apply_change(
        &self,
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        record: &Data,
        fields: &[FieldRow],
        change: &PropertyValueChange,
    ) -> errors::Result<()> {
        let (property, field_num) =
            self.persisted_property(fields, change.property())?;
        if self.property_value_mode.writes_canonical() {
            Self::ensure_existing_canonical_is_writable(
                transaction,
                record.id(),
                &property,
            )
            .await?;
        }

        match change {
            PropertyValueChange::Set { value, .. } => {
                value.ensure_writable()?;
                if value.type_ref()
                    != &property.property_type().canonical_type_ref()
                {
                    return Err(errors::Error::invalid(
                        "PropertyValue type does not match Property",
                    ));
                }
                if self.property_value_mode.writes_canonical() {
                    let envelope = BUILTIN_PROPERTY_TYPE_REGISTRY
                        .encode_envelope(
                            property.property_type(),
                            value.value(),
                        )?;
                    sqlx::query(
                        r#"
                        INSERT INTO property_values
                            (tenant_id, database_id, data_id, property_id,
                             type_key, type_version,
                             value_encoding_version, value)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        ON DUPLICATE KEY UPDATE
                            type_key = VALUES(type_key),
                            type_version = VALUES(type_version),
                            value_encoding_version =
                                VALUES(value_encoding_version),
                            value = VALUES(value)
                        "#,
                    )
                    .bind(record.tenant_id().to_string())
                    .bind(record.database_id().to_string())
                    .bind(record.id().to_string())
                    .bind(property.id().to_string())
                    .bind(envelope.type_ref.key.as_str())
                    .bind(envelope.type_ref.version.get())
                    .bind(envelope.encoding_version.get())
                    .bind(
                        serde_json::to_string(&envelope.raw_value)
                            .map_err(errors::Error::invalid)?,
                    )
                    .execute(&mut **transaction)
                    .await?;
                }

                if !self.property_value_mode.has_legacy_column(field_num)? {
                    return Ok(());
                }
                let legacy = LegacyPropertyValueCodec::encode(
                    value.value(),
                    property.property_type(),
                )?;
                sqlx::query(&format!(
                    "UPDATE data SET value{field_num} = ? \
                     WHERE tenant_id = ? AND object_id = ? AND id = ?"
                ))
                .bind(legacy)
                .bind(record.tenant_id().to_string())
                .bind(record.database_id().to_string())
                .bind(record.id().to_string())
                .execute(&mut **transaction)
                .await?;
            }
            PropertyValueChange::Clear { .. } => {
                self.clear_property_value(
                    transaction,
                    record.id(),
                    &property,
                    field_num,
                )
                .await?;
            }
        }
        Ok(())
    }

    pub(super) async fn insert_record_header(
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        record: &Data,
    ) -> errors::Result<()> {
        let result = sqlx::query(CREATE_DATA_SCOPED_SQL)
            .bind(record.id().to_string())
            .bind(record.tenant_id().to_string())
            .bind(record.name().to_string())
            .bind(record.created_at())
            .bind(record.updated_at())
            .bind(record.tenant_id().to_string())
            .bind(record.database_id().to_string())
            .execute(&mut **transaction)
            .await;
        let result = match result {
            Ok(result) => result,
            Err(sqlx::Error::Database(error))
                if error.is_unique_violation() =>
            {
                return Err(errors::Error::conflict(
                    "data id already exists",
                ));
            }
            Err(error) => return Err(error.into()),
        };
        if result.rows_affected() == 0 {
            return Err(errors::Error::not_found("resource not found"));
        }
        Ok(())
    }

    /// The caller must check Parent changes before commit. A branch applies
    /// all of its patches before following any changed Parent chain.
    pub(super) async fn patch_before_parent_validation(
        &self,
        transaction: &mut sqlx::Transaction<'_, sqlx::MySql>,
        record: &Data,
        changes: &[PropertyValueChange],
        expected_version: Option<RecordVersion>,
        fields: &[FieldRow],
    ) -> errors::Result<RecordVersion> {
        // The base version comes from the locked row, not from the
        // caller's earlier read: another legacy writer may have advanced
        // it in between, and reusing a stale base would hand out a version
        // that already exists.
        let locked = sqlx::query_as::<_, DataRow>(
            r#"
            SELECT * FROM data
            WHERE tenant_id = ? AND object_id = ? AND id = ?
            FOR UPDATE
            "#,
        )
        .bind(record.tenant_id().to_string())
        .bind(record.database_id().to_string())
        .bind(record.id().to_string())
        .fetch_optional(&mut **transaction)
        .await?
        .ok_or_else(|| errors::Error::not_found("resource not found"))?;
        let previous_version = RecordVersion::new(locked.record_version)?;
        if expected_version.is_some_and(|v| v != previous_version) {
            return Err(errors::Error::conflict(
                "data was modified concurrently",
            ));
        }
        // Exhaustion surfaces as the domain Conflict (409) before any value
        // is written, rather than as a wrapped version or a CHECK failure.
        let next_version = previous_version.checked_increment()?;
        self.archive_locked_row(transaction, locked, fields).await?;
        // The row lock already excludes other writers; the CAS predicate
        // keeps the increment honest if that locking ever regresses, and
        // matches the versioned boundary's single-increment statement.
        let update = sqlx::query(
            r#"
            UPDATE data
            SET name = ?, updated_at = ?, record_version = ?
            WHERE tenant_id = ? AND object_id = ? AND id = ?
              AND record_version = ?
            "#,
        )
        .bind(record.name().to_string())
        .bind(record.updated_at())
        .bind(next_version.get())
        .bind(record.tenant_id().to_string())
        .bind(record.database_id().to_string())
        .bind(record.id().to_string())
        .bind(previous_version.get())
        .execute(&mut **transaction)
        .await?;
        if update.rows_affected() != 1 {
            return Err(errors::Error::internal_server_error(
                "locked Record version update affected an unexpected row count",
            ));
        }
        for change in changes {
            self.apply_change(transaction, record, fields, change)
                .await?;
        }
        Ok(next_version)
    }

    pub(super) fn validate_changes(
        changes: &[PropertyValueChange],
    ) -> errors::Result<()> {
        let mut property_ids = HashSet::with_capacity(changes.len());
        for change in changes {
            if !property_ids.insert(change.property().id()) {
                return Err(errors::Error::invalid(
                    "record mutation contains a duplicate Property",
                ));
            }
        }
        Ok(())
    }

    async fn delete_record_and_clear_parents(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        data_id: &DataId,
        expected_version: Option<RecordVersion>,
    ) -> errors::Result<bool> {
        let mut transaction = self.db.pool().begin().await?;
        let fields = match self
            .lock_database_and_fields(
                &mut transaction,
                tenant_id,
                database_id,
            )
            .await
        {
            Ok(fields) => fields,
            Err(error) if error.is_not_found() => return Ok(false),
            Err(error) => return Err(error),
        };
        if let Some(expected) = expected_version {
            let actual = sqlx::query_scalar::<_, u64>(
                "SELECT record_version FROM data
                 WHERE tenant_id = ? AND object_id = ? AND id = ? FOR UPDATE",
            )
            .bind(tenant_id.as_str())
            .bind(database_id.as_str())
            .bind(data_id.as_str())
            .fetch_optional(&mut *transaction)
            .await?
            .ok_or_else(|| errors::Error::not_found("resource not found"))?;
            if actual != expected.get() {
                return Err(errors::Error::conflict(
                    "data was modified concurrently",
                ));
            }
        }
        self.guard_referenced_record(
            &mut transaction,
            tenant_id,
            &RecordReference::new(database_id, data_id),
        )
        .await?;
        let deleted = sqlx::query(
            "DELETE FROM data WHERE tenant_id = ? AND object_id = ? AND id = ?",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(data_id.to_string())
        .execute(&mut *transaction)
        .await?
        .rows_affected() != 0;
        if !deleted {
            transaction.commit().await?;
            return Ok(false);
        }

        // Use the same authoritative values for parent cleanup and backlinks.
        // One child can have several Parent fields, but is archived only once.
        let target = RecordReference::new(database_id, data_id);
        let mut children = BTreeMap::new();
        for field in
            fields.iter().filter(|field| field.datatype == "RELATION")
        {
            let property = field
                .definition(self.property_definition_mode)?
                .to_property()?;
            if !property.property_type().is_parent() {
                continue;
            }
            let mut after = None;
            loop {
                let matches = self
                    .lock_referencing_children(
                        &mut transaction,
                        field,
                        &target,
                        after.as_ref(),
                    )
                    .await?;
                let Some(last) = matches.last() else { break };
                after = Some(last.id.parse::<DataId>()?);
                for child in matches {
                    field.ensure_canonical_definition_writable()?;
                    let child_id = child.id.parse::<DataId>()?;
                    if !children.contains_key(&child.id) {
                        children
                            .insert(child.id.clone(), child.record_version);
                        self.archive_locked_row(
                            &mut transaction,
                            child,
                            &fields,
                        )
                        .await?;
                    }
                    if self.property_value_mode.writes_canonical() {
                        Self::ensure_existing_canonical_is_writable(
                            &mut transaction,
                            &child_id,
                            &property,
                        )
                        .await?;
                    }
                    self.clear_property_value(
                        &mut transaction,
                        &child_id,
                        &property,
                        field.field_num,
                    )
                    .await?;
                }
            }
        }

        let updated_at = Utc::now();
        for (child_id, version) in children {
            let next_version =
                RecordVersion::new(version)?.checked_increment()?;
            sqlx::query(
                "UPDATE data SET updated_at = ?, record_version = ? \
                 WHERE tenant_id = ? AND object_id = ? AND id = ?",
            )
            .bind(updated_at)
            .bind(next_version.get())
            .bind(tenant_id.to_string())
            .bind(database_id.to_string())
            .bind(child_id)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(true)
    }
}

#[async_trait::async_trait]
impl RecordUnitOfWork for DataRepositoryImpl {
    async fn create_atomically(
        &self,
        command: &CreateRecordCommand,
    ) -> errors::Result<()> {
        Self::validate_changes(command.changes())?;
        let record = command.record();
        let mut transaction = self.db.pool().begin().await?;
        self.lock_relation_targets(
            &mut transaction,
            record,
            command.changes(),
        )
        .await?;
        let fields = self
            .lock_database_and_fields(
                &mut transaction,
                record.tenant_id(),
                record.database_id(),
            )
            .await?;
        Self::insert_record_header(&mut transaction, record).await?;
        for change in command.changes() {
            self.validate_parent_change(
                &mut transaction,
                record.id(),
                &fields,
                change,
            )
            .await?;
            self.apply_change(&mut transaction, record, &fields, change)
                .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Compatibility patch with an optional client version precondition.
    ///
    /// Without an explicit precondition the caller's snapshot is not compared, but
    /// every accepted write gets a fresh version so versioned readers can
    /// tell that the stored record moved. Without the bump an ordinary save
    /// changed the body while `/live/authorize` kept reporting the old
    /// version, and the Live room treated the new body as an unexplained
    /// divergence at the same version and refused every join.
    ///
    /// This path deliberately writes no `domain_outbox_events` row. Inbound
    /// provider sync writes through it so its changes cannot be re-derived
    /// as outbound deliveries and echo back to the provider; the versioned
    /// boundaries remain the only producers of Record events.
    async fn patch_atomically(
        &self,
        command: &PatchRecordCommand,
    ) -> errors::Result<RecordVersion> {
        Self::validate_changes(command.changes())?;
        let record = command.record();
        let mut transaction = self.db.pool().begin().await?;
        self.lock_relation_targets(
            &mut transaction,
            record,
            command.changes(),
        )
        .await?;
        let fields = self
            .lock_database_and_fields(
                &mut transaction,
                record.tenant_id(),
                record.database_id(),
            )
            .await?;
        let next_version = self
            .patch_before_parent_validation(
                &mut transaction,
                record,
                command.changes(),
                *command.expected_version(),
                &fields,
            )
            .await?;
        for change in command.changes() {
            self.validate_parent_change(
                &mut transaction,
                record.id(),
                &fields,
                change,
            )
            .await?;
        }
        transaction.commit().await?;
        Ok(next_version)
    }

    async fn delete_atomically(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        data_id: &DataId,
    ) -> errors::Result<()> {
        if !self
            .delete_record_and_clear_parents(
                tenant_id,
                database_id,
                data_id,
                None,
            )
            .await?
        {
            return Err(errors::Error::not_found("resource not found"));
        }
        Ok(())
    }
}

/// Preserve DataRow's shape without selecting the bodies in unused slots.
/// Read only physical columns here. Extended properties are resolved from
/// property_values using the same tenant-scoped fields below.
fn snapshot_sql(
    mode: PropertyValueStorageMode,
    slots: impl Iterator<Item = u32>,
) -> errors::Result<String> {
    let mut selected = vec![false; mode.capacity().slots()];
    for slot in slots {
        let entry = selected.get_mut(slot as usize).ok_or_else(|| {
            errors::Error::invalid("Invalid property slot")
        })?;
        if *entry {
            return Err(errors::Error::invalid("Duplicate property slot"));
        }
        *entry = true;
    }
    let mut sql = String::from(
        "SELECT id, tenant_id, object_id, name, record_version, created_at, updated_at",
    );
    for (slot, include) in selected
        .iter()
        .take(MAX_PROPERTY_NUM as usize + 1)
        .enumerate()
    {
        sql.push_str(if *include { ", " } else { ", NULL AS " });
        sql.push_str(&format!("value{slot}"));
    }
    sql.push_str(" FROM data WHERE object_id = ? AND tenant_id = ?");
    Ok(sql)
}

impl DataRepositoryImpl {
    async fn read_snapshot(
        &self,
        id: &DatabaseId,
        tenant_id: &TenantId,
        columns: Option<&[PropertyId]>,
    ) -> errors::Result<DataCollection> {
        let mut fields = sqlx::query_as::<_, FieldRow>(
            r#"
            SELECT
                *
            FROM
                fields
            WHERE
                object_id = ? and tenant_id = ?
            ORDER BY
                field_num ASC
            "#,
        )
        .bind(id.to_string())
        .bind(tenant_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await?;
        // Resolve slot numbers from this tenant's schema, then read records.
        // Never interpolate column names or property IDs from a caller.
        let sql = if let Some(ids) = columns {
            fields.retain(|field| {
                ids.iter().any(|id| id.as_str() == field.id)
            });
            if fields.len() != ids.len() {
                return Err(errors::Error::conflict(
                    "Listing fields changed",
                ));
            }
            snapshot_sql(
                self.property_value_mode,
                fields.iter().map(|field| field.field_num),
            )?
        } else {
            "SELECT * FROM data WHERE object_id = ? AND tenant_id = ?"
                .into()
        };
        let data_rows = sqlx::query_as::<_, DataRow>(&sql)
            .bind(id.to_string())
            .bind(tenant_id.to_string())
            .fetch_all(self.db.pool().as_ref())
            .await?;
        let data_ids = data_rows
            .iter()
            .map(|row| row.id.clone())
            .collect::<Vec<_>>();
        let canonical =
            if self.property_value_mode.reads_or_shadows_canonical() {
                load_canonical_columns(
                    self.db.as_ref(),
                    tenant_id,
                    id,
                    &data_ids,
                    columns.map(|_| fields.as_slice()),
                )
                .await?
            } else {
                Default::default()
            };
        let mut data_vec = vec![];
        for data_row in data_rows {
            let data = hydrate_data_row(
                data_row,
                &fields,
                &canonical,
                self.property_value_mode,
                self.property_definition_mode,
            )?;
            data_vec.push(data);
        }
        Ok(DataCollection::new(data_vec))
    }
}

#[cfg(test)]
mod projection_tests {
    use super::*;

    #[test]
    fn only_requested_slots_read_values_and_the_scope_is_bound() {
        let snapshot_sql = |slots: &[u32]| {
            snapshot_sql(
                PropertyValueStorageMode::LegacyOnly,
                slots.iter().copied(),
            )
        };
        let sql = snapshot_sql(&[3, 0, 50]).unwrap();
        assert!(!sql.contains('*'));
        assert!(sql.contains("updated_at, value0, NULL AS value1, NULL AS value2, value3, NULL AS value4,"));
        assert!(sql.ends_with(
            ", value50 FROM data WHERE object_id = ? AND tenant_id = ?"
        ));
        assert_eq!(sql.matches("NULL AS value").count(), 48);
        let names = snapshot_sql(&[]).unwrap();
        assert_eq!(names.matches("NULL AS value").count(), 51);
        assert!(snapshot_sql(&[51]).is_err());
        assert!(snapshot_sql(&[7, 7]).is_err());
    }

    #[test]
    fn extended_projection_never_interpolates_a_nonexistent_column() {
        let mode = PropertyValueStorageMode::ExtendedCanonicalRead;
        let selected =
            snapshot_sql(mode, [0, 50, 51, 255].into_iter()).unwrap();
        assert_eq!(
            selected,
            snapshot_sql(mode, [0, 50].into_iter()).unwrap()
        );
        assert_eq!(
            snapshot_sql(mode, [51, 255].into_iter())
                .unwrap()
                .matches("NULL AS value")
                .count(),
            51
        );
        assert!(snapshot_sql(mode, [256].into_iter()).is_err());
        assert!(snapshot_sql(mode, [51, 51].into_iter()).is_err());
    }
}

#[async_trait::async_trait]
impl DataRepository for DataRepositoryImpl {
    async fn find_by_ids(
        &self,
        ids: &[DataId],
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Data>> {
        if ids.len() > 256 {
            return Err(errors::Error::invalid(
                "at most 256 related records per request",
            ));
        }
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let fields=sqlx::query_as::<_, FieldRow>("SELECT * FROM fields WHERE tenant_id = ? AND object_id = ? ORDER BY field_num")
            .bind(tenant_id.to_string()).bind(database_id.to_string()).fetch_all(self.db.pool().as_ref()).await?;
        let mut query = sqlx::QueryBuilder::<sqlx::MySql>::new(
            "SELECT * FROM data WHERE tenant_id = ",
        );
        query
            .push_bind(tenant_id.to_string())
            .push(" AND object_id = ")
            .push_bind(database_id.to_string())
            .push(" AND id IN (");
        let mut separated = query.separated(",");
        for id in ids {
            separated.push_bind(id.to_string());
        }
        query.push(")");
        let rows = query
            .build_query_as::<DataRow>()
            .fetch_all(self.db.pool().as_ref())
            .await?;
        let keys =
            rows.iter().map(|row| row.id.clone()).collect::<Vec<_>>();
        let canonical = load_canonical_values_for_mode(
            self.db.as_ref(),
            tenant_id,
            database_id,
            &keys,
            self.property_value_mode,
        )
        .await?;
        rows.into_iter()
            .map(|row| {
                hydrate_data_row(
                    row,
                    &fields,
                    &canonical,
                    self.property_value_mode,
                    self.property_definition_mode,
                )
            })
            .collect()
    }

    async fn find_by_id(
        &self,
        id: &DataId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<Data>> {
        let fields = sqlx::query_as::<_, FieldRow>(
            r#"
            SELECT
                *
            FROM
                fields
            WHERE
                object_id = ? and tenant_id = ?
            "#,
        )
        .bind(database_id.to_string())
        .bind(tenant_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await?;
        let row = sqlx::query_as::<_, DataRow>(FIND_DATA_BY_ID_SQL)
            .bind(tenant_id.to_string())
            .bind(database_id.to_string())
            .bind(id.to_string())
            .fetch_optional(self.db.pool().as_ref())
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let canonical = load_canonical_values_for_mode(
            self.db.as_ref(),
            tenant_id,
            database_id,
            std::slice::from_ref(&row.id),
            self.property_value_mode,
        )
        .await?;
        Ok(Some(hydrate_data_row(
            row,
            &fields,
            &canonical,
            self.property_value_mode,
            self.property_definition_mode,
        )?))
    }

    #[tracing::instrument(skip(self))]
    async fn find_all(
        &self,
        id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<DataCollection> {
        self.read_snapshot(id, tenant_id, None).await
    }

    #[tracing::instrument(skip(self, properties))]
    async fn find_columns(
        &self,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
        properties: &[PropertyId],
    ) -> errors::Result<DataCollection> {
        self.read_snapshot(database_id, tenant_id, Some(properties))
            .await
    }

    #[tracing::instrument(skip(self))]
    async fn delete(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        id: &DataId,
    ) -> errors::Result<()> {
        self.delete_record_and_clear_parents(
            tenant_id,
            database_id,
            id,
            None,
        )
        .await?;
        Ok(())
    }

    async fn delete_at_version(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        id: &DataId,
        version: RecordVersion,
    ) -> errors::Result<()> {
        if !self
            .delete_record_and_clear_parents(
                tenant_id,
                database_id,
                id,
                Some(version),
            )
            .await?
        {
            return Err(errors::Error::not_found("resource not found"));
        }
        Ok(())
    }

    #[tracing::instrument(skip(self))]
    async fn delete_all(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<()> {
        sqlx::query(
            r#"
            DELETE FROM data
            WHERE object_id = ? and tenant_id = ?
            "#,
        )
        .bind(database_id.to_string())
        .bind(tenant_id.to_string())
        .execute(self.db.pool().as_ref())
        .await?;
        Ok(())
    }

    #[tracing::instrument(skip(self))]
    async fn find_all_with_paging(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        page: OffsetPage,
        order: DataListOrder,
    ) -> errors::Result<(DataCollection, OffsetPaginator)> {
        // Reads keep the original fields -> page -> COUNT order (see below);
        // only canonical values overlap them. Every read is still required,
        // so a failure fails the list exactly as the sequential version did.
        let pool = self.db.pool();
        let fields = async {
            Ok::<_, errors::Error>(
                sqlx::query_as::<_, FieldRow>(
                    r#"
                    SELECT
                        *
                    FROM
                        fields
                    WHERE
                        object_id = ? and tenant_id = ?
                    "#,
                )
                .bind(database_id.to_string())
                .bind(tenant_id.to_string())
                .fetch_all(pool.as_ref())
                .await?,
            )
        };
        let data_rows = async {
            let order_by = data_page_order_by(order);
            Ok::<_, errors::Error>(
                sqlx::query_as::<_, DataRow>(&format!(
                    r#"
                    SELECT
                        *
                    FROM
                        data
                    WHERE
                        object_id = ? and tenant_id = ?
                    ORDER BY
                        {order_by}
                    LIMIT ? OFFSET ?
                    "#,
                ))
                .bind(database_id.to_string())
                .bind(tenant_id.to_string())
                .bind(page.items_per_page())
                .bind(page.offset())
                .fetch_all(pool.as_ref())
                .await?,
            )
        };
        let total = async {
            let total: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM data \
                 WHERE object_id = ? AND tenant_id = ?",
            )
            .bind(database_id.as_str())
            .bind(tenant_id.as_str())
            .fetch_one(pool.as_ref())
            .await?;
            Ok::<_, errors::Error>(total)
        };
        // `valueN` slots are interpreted through `fields`. A property can be
        // deleted and its `field_num` reused by a new one, and nothing in a
        // data row says which property wrote a slot, so a page older than
        // the fields would show the old value under the new property. Keep
        // the original fields-then-page order for these two reads.
        let fields_then_rows = async {
            let fields = fields.await?;
            let data_rows = data_rows.await?;
            Ok::<_, errors::Error>((fields, data_rows))
        };
        let (fields, data_rows, total, canonical) = if self
            .property_value_mode
            .reads_canonical_first()
        {
            // Canonical values decide the response here, so read them
            // by the ids this page actually returned, after the page and
            // concurrently with COUNT (which also follows the page).
            let (fields, data_rows) = fields_then_rows.await?;
            let canonical = async {
                let data_ids = data_rows
                    .iter()
                    .map(|row| row.id.clone())
                    .collect::<Vec<_>>();
                load_canonical_values_for_mode(
                    self.db.as_ref(),
                    tenant_id,
                    database_id,
                    &data_ids,
                    self.property_value_mode,
                )
                .await
            };
            let (total, canonical) = tokio::try_join!(total, canonical)?;
            (fields, data_rows, total, canonical)
        } else {
            // Legacy-first reads only shadow canonical values for the
            // parity log, so they may select the page again concurrently.
            let canonical = load_canonical_values_for_page(
                self.db.as_ref(),
                tenant_id,
                database_id,
                page,
                order,
                self.property_value_mode,
            );
            let (((fields, data_rows), total), canonical) = tokio::try_join!(
                page_then_count(fields_then_rows, total),
                canonical
            )?;
            let page_records =
                data_rows.iter().map(PageRecord::from).collect::<Vec<_>>();
            let canonical = canonical_values_for_rows(
                self.db.as_ref(),
                tenant_id,
                database_id,
                &page_records,
                canonical,
                self.property_value_mode,
            )
            .await?;
            (fields, data_rows, total, canonical)
        };
        let mut data_vec = vec![];
        for data_row in data_rows {
            let data = hydrate_data_row(
                data_row,
                &fields,
                &canonical,
                self.property_value_mode,
                self.property_definition_mode,
            )?;
            data_vec.push(data);
        }
        let total = u32::try_from(total).map_err(|_| {
            errors::Error::internal_server_error(
                "data count exceeds the supported pagination range",
            )
        })?;
        let paginator = OffsetPaginator::new(page, total);
        Ok((DataCollection::new(data_vec), paginator))
    }
}

/// Run COUNT only after the page has been read. Futures are lazy, so `count`
/// does not start until `page` has completed: any record the page could see
/// was committed before COUNT ran, and the total is never older than the
/// page (the ordering the sequential implementation had).
async fn page_then_count<T>(
    page: impl std::future::Future<Output = errors::Result<T>>,
    count: impl std::future::Future<Output = errors::Result<i64>>,
) -> errors::Result<(T, i64)> {
    let page = page.await?;
    let count = count.await?;
    Ok((page, count))
}

#[cfg(test)]
mod page_then_count_tests {
    use super::*;
    use std::sync::atomic::{AtomicI64, Ordering};

    #[tokio::test]
    async fn the_count_is_never_older_than_the_page() {
        // An empty database: one record is committed while the page is
        // being read, so the page returns it. COUNT must include it.
        let committed = AtomicI64::new(0);
        let page = async {
            committed.fetch_add(1, Ordering::SeqCst);
            tokio::task::yield_now().await;
            Ok(vec!["record"])
        };
        let count = async { Ok(committed.load(Ordering::SeqCst)) };
        let (rows, total) = page_then_count(page, count).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(total, 1, "items=1 with total=0 must be impossible");
        let paginator = OffsetPaginator::new(
            OffsetPage::new(1, 20).unwrap(),
            u32::try_from(total).unwrap(),
        );
        assert_eq!(paginator.total_pages, 1);
    }

    #[tokio::test]
    async fn an_insert_outside_a_full_page_is_counted() {
        // 20 records; the 21st is committed while page 1 (10 rows) is read.
        let committed = AtomicI64::new(20);
        let page = async {
            committed.fetch_add(1, Ordering::SeqCst);
            Ok(vec![(); 10])
        };
        let count = async { Ok(committed.load(Ordering::SeqCst)) };
        let (_, total) = page_then_count(page, count).await.unwrap();
        assert_eq!(total, 21);
    }

    #[tokio::test]
    async fn a_failed_page_does_not_run_the_count() {
        let counted = AtomicI64::new(0);
        let error = page_then_count(
            async { Err::<(), _>(errors::Error::not_found("page")) },
            async {
                counted.fetch_add(1, Ordering::SeqCst);
                Ok(0)
            },
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("page"));
        assert_eq!(counted.load(Ordering::SeqCst), 0);
    }
}

#[cfg(test)]
mod scope_query_tests {
    use super::*;

    fn normalize(sql: &str) -> String {
        sql.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase()
    }

    #[test]
    fn find_by_id_requires_tenant_database_and_data_predicates() {
        assert!(normalize(FIND_DATA_BY_ID_SQL)
            .contains("where tenant_id = ? and object_id = ? and id = ?"));
    }

    #[test]
    fn create_is_scoped_and_never_upserts_an_existing_data_id() {
        let sql = normalize(CREATE_DATA_SCOPED_SQL);

        assert!(sql.contains("from objects as scoped_database"));
        assert!(sql.contains(
            "where scoped_database.tenant_id = ? and scoped_database.id = ?"
        ));
        assert!(!sql.contains("on duplicate key update"));
    }
}
