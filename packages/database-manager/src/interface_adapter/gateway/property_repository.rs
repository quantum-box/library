use super::relation_schema_repository::lock_endpoints;
use super::*;
use sqlx::{pool::PoolConnection, Connection, MySql, Transaction};
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct PropertyRepositoryImpl {
    pub db: Arc<Db>,
    pub value_mode: crate::property_value_rollout::PropertyValueStorageMode,
    pub definition_mode:
        crate::property_definition_rollout::PropertyDefinitionStorageMode,
}

impl PropertyRepositoryImpl {
    pub fn new(db: Arc<Db>) -> Arc<Self> {
        Self::new_with_definition_mode(db, Default::default())
    }

    pub fn new_with_definition_mode(
        db: Arc<Db>,
        definition_mode: crate::property_definition_rollout::PropertyDefinitionStorageMode,
    ) -> Arc<Self> {
        Self::new_with_storage_modes(
            db,
            Default::default(),
            definition_mode,
        )
    }

    pub fn new_with_storage_modes(
        db: Arc<Db>,
        value_mode: crate::property_value_rollout::PropertyValueStorageMode,
        definition_mode: crate::property_definition_rollout::PropertyDefinitionStorageMode,
    ) -> Arc<Self> {
        Arc::new(Self {
            db,
            value_mode,
            definition_mode,
        })
    }

    /// A connection whose next transaction runs at READ COMMITTED. Every
    /// schema writer locks its database rows first and must then see what
    /// the previous lock holder committed.
    ///
    /// At the default level TiDB fixes the snapshot when the transaction
    /// begins, so a plain read after waiting for a lock misses that commit.
    /// MySQL also locks the index gap of a database without properties,
    /// which other new databases share, and adding their first properties
    /// at once then deadlocks.
    pub(super) async fn schema_write_connection(
        &self,
    ) -> errors::Result<PoolConnection<MySql>> {
        let mut connection = self.db.pool().acquire().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            .execute(&mut *connection)
            .await?;
        Ok(connection)
    }

    pub(super) fn records(&self) -> Arc<DataRepositoryImpl> {
        DataRepositoryImpl::new_with_storage_modes(
            self.db.clone(),
            self.value_mode,
            self.definition_mode,
        )
    }

    /// The preliminary relation lookup only chooses the lock order. The
    /// relation and target must both be checked again after acquiring locks.
    async fn schema_target(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        editing: Option<&PropertyId>,
        requested: Option<&PropertyType>,
    ) -> errors::Result<DatabaseId> {
        Ok(match requested {
            Some(PropertyType::Relation(relation)) if editing.is_none() => {
                relation.database_id.clone()
            }
            Some(PropertyType::Rollup(config)) => {
                config.validate()?;
                let id = PropertyId::new(&config.relation_property_id)?;
                let relation = self
                    .find_by_id(&id, database_id, tenant_id)
                    .await?
                    .ok_or_else(|| {
                        errors::Error::invalid("unknown rollup relation")
                    })?;
                config.target_database(&relation)?.clone()
            }
            _ => database_id.clone(),
        })
    }

    /// Lock both databases, then the properties of the first. Every writer
    /// of properties locks the database row first, so that row alone keeps
    /// others from adding one.
    async fn lock_schema(
        &self,
        transaction: &mut Transaction<'_, MySql>,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        target_id: &DatabaseId,
        editing: Option<&PropertyId>,
        requested: Option<&PropertyType>,
    ) -> errors::Result<Vec<PropertyDefinition>> {
        lock_endpoints(transaction, tenant_id, database_id, target_id)
            .await?;
        let definitions = sqlx::query_as::<_, FieldRow>(
            super::LOCK_FIELDS_SQL,
        )
        .bind(tenant_id.as_str())
        .bind(database_id.as_str())
        .fetch_all(&mut **transaction)
        .await?
        .into_iter()
        .map(|row| {
            self.value_mode.has_legacy_column(row.field_num)?;
            let edited = editing.is_some_and(|id| id.as_str() == row.id);
            let relation = matches!(requested, Some(PropertyType::Rollup(config))
                if config.relation_property_id == row.id);
            if edited || relation {
                row.definition_for_schema_write(self.definition_mode)
            } else {
                row.definition(self.definition_mode)
            }
        })
        .collect::<errors::Result<Vec<_>>>()?;

        if let Some(PropertyType::Rollup(config)) = requested {
            let relation = definitions
                .iter()
                .find(|def| {
                    def.id().as_str() == config.relation_property_id
                })
                .ok_or_else(|| {
                    errors::Error::invalid("unknown rollup relation")
                })?
                .to_property()?;
            let target = sqlx::query_as::<_, FieldRow>(
                "SELECT * FROM fields WHERE tenant_id = ? AND object_id = ? AND id = ? FOR UPDATE",
            )
            .bind(tenant_id.as_str())
            .bind(target_id.as_str())
            .bind(&config.target_property_id)
            .fetch_optional(&mut **transaction)
            .await?
            .ok_or_else(|| errors::Error::invalid("unknown rollup target property"))?
            .definition_for_schema_write(self.definition_mode)?
            .to_property()?;
            config.validate_target(&relation, &target)?;
        }
        Ok(definitions)
    }

    /// All writers of a dependent rollup lock its target database. Read the
    /// dependent schemas after that lock, without locking unrelated fields.
    /// The transaction must come from `schema_write_connection`: at a level
    /// with a fixed snapshot this read can miss a rollup just committed.
    async fn clear_removed_values(
        &self,
        transaction: &mut Transaction<'_, MySql>,
        removed: &[PropertyDefinition],
    ) -> errors::Result<()> {
        let Some(first) = removed.first() else {
            return Ok(());
        };
        let tenant_id = first.tenant_id();
        let database_id = first.database_id();
        let mut ids = Vec::with_capacity(removed.len());
        let mut assignments = Vec::with_capacity(removed.len());
        for definition in removed {
            if definition.tenant_id() != tenant_id
                || definition.database_id() != database_id
            {
                return Err(errors::Error::conflict(
                    "invalid Property deletion scope or slot",
                ));
            }
            ids.push(definition.id().clone());
            if self
                .value_mode
                .has_legacy_column(definition.property_num())?
            {
                assignments.push(format!(
                    "value{} = NULL",
                    definition.property_num()
                ));
            }
        }
        let dependents = sqlx::query_as::<_, FieldRow>(
            r#"
            SELECT * FROM fields
            WHERE tenant_id = ? AND (
                (object_id = ? AND (datatype = 'FORMULA' OR type_key = 'formula'))
                OR ((datatype = 'ROLLUP' OR type_key = 'rollup') AND (
                    object_id = ?
                    OR object_id IN (
                        SELECT object_id FROM relationships
                        WHERE tenant_id = ? AND target_object_id = ?
                    )
                    OR object_id IN (
                        SELECT target_object_id FROM relationships
                        WHERE tenant_id = ? AND object_id = ? AND inverse_field_id IS NOT NULL
                    )
                ))
            )
            "#,
        )
        .bind(tenant_id.as_str())
        .bind(database_id.as_str())
        .bind(database_id.as_str())
        .bind(tenant_id.as_str())
        .bind(database_id.as_str())
        .bind(tenant_id.as_str())
        .bind(database_id.as_str())
        .fetch_all(&mut **transaction)
        .await?
        .into_iter()
        .map(|row| row.definition(self.definition_mode))
        .collect::<errors::Result<Vec<_>>>()?;
        PropertySchema::validate_removal(
            tenant_id,
            database_id,
            &ids,
            &dependents,
        )?;

        // Canonical values cascade when the field is deleted. The reusable
        // legacy slots must also be cleared before a new field can claim
        // them. Archive and advance once per batch, even for multiple slots.
        self.records()
            .archive_before_schema_change(
                transaction,
                tenant_id,
                database_id,
                None,
            )
            .await?;
        assignments.push("record_version = record_version + 1".to_string());
        sqlx::query(&format!(
            "UPDATE data SET {}
             WHERE tenant_id = ? AND object_id = ?",
            assignments.join(", ")
        ))
        .bind(tenant_id.as_str())
        .bind(database_id.as_str())
        .execute(&mut **transaction)
        .await?;
        Ok(())
    }

    pub(super) async fn delete_locked_property(
        &self,
        transaction: &mut Transaction<'_, MySql>,
        definition: &PropertyDefinition,
    ) -> errors::Result<()> {
        self.clear_removed_values(
            transaction,
            std::slice::from_ref(definition),
        )
        .await?;
        let result = sqlx::query(
            "DELETE FROM fields WHERE tenant_id = ? AND object_id = ? AND id = ?",
        )
        .bind(definition.tenant_id().as_str())
        .bind(definition.database_id().as_str())
        .bind(definition.id().as_str())
        .execute(&mut **transaction)
        .await?;
        if result.rows_affected() != 1 {
            return Err(errors::Error::not_found("resource not found"));
        }
        Ok(())
    }
}

pub(super) fn encoded_definition(
    definition: &PropertyDefinition,
) -> errors::Result<(Property, String, u16, String)> {
    definition.config().ensure_writable()?;
    let property = definition.to_property()?;
    Ok((
        property,
        definition.type_ref().key.as_str().to_string(),
        definition.type_ref().version.get(),
        serde_json::to_string(&definition.raw_config()?)
            .map_err(errors::Error::invalid)?,
    ))
}

pub(super) fn map_schema_insert_error(
    error: sqlx::Error,
    property_type: &PropertyType,
) -> errors::Error {
    if let sqlx::Error::Database(database_error) = &error {
        if database_error.is_unique_violation() {
            let message = if matches!(property_type, PropertyType::Id(_)) {
                ID_PROPERTY_ALREADY_EXISTS
            } else {
                "Property slot already exists"
            };
            return errors::Error::conflict(message);
        }
    }

    error.into()
}

impl PropertyRepositoryImpl {
    /// None means InnoDB has rolled back the entire attempt. Never retry
    /// a transport failure or commit with an unknown result.
    async fn try_add_property(
        &self,
        command: &AddPropertyCommand,
    ) -> errors::Result<Option<Property>> {
        let target_id = self
            .schema_target(
                command.tenant_id(),
                command.database_id(),
                None,
                Some(command.property_type()),
            )
            .await?;
        let mut connection = self.schema_write_connection().await?;
        let mut transaction = connection.begin().await?;
        let existing_properties = self
            .lock_schema(
                &mut transaction,
                command.tenant_id(),
                command.database_id(),
                &target_id,
                None,
                Some(command.property_type()),
            )
            .await?;

        // Match the database collation when reserving a key. This catches
        // legacy spellings whose case or accents compare equal in SQL even
        // though the domain key validator accepts only ASCII identifiers.
        let duplicate_key = sqlx::query_scalar::<_, bool>(
            r#"
            SELECT EXISTS(
                SELECT 1 FROM fields
                WHERE tenant_id = ? AND object_id = ? AND field_name = ?
            )
            "#,
        )
        .bind(command.tenant_id().to_string())
        .bind(command.database_id().to_string())
        .bind(command.name())
        .fetch_one(&mut *transaction)
        .await?;
        if duplicate_key {
            return Err(errors::Error::conflict(format!(
                "Property key `{}` is already in use",
                command.name()
            )));
        }

        let mutation = PropertySchema::plan_addition_with_capacity(
            &existing_properties,
            command,
            self.value_mode.capacity(),
        )?;
        let (definition, relation_definition) = mutation.into_parts();
        let (property, type_key, type_version, type_config) =
            encoded_definition(&definition)?;

        let field_insert = sqlx::query(
            r#"
            INSERT INTO fields
                (id, tenant_id, object_id, field_name,
                 field_display_name, datatype,
                 datatype_meta, is_indexed, field_num, meta_json,
                 type_key, type_version, type_config)
            VALUES
                (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            "#,
        )
        .bind(property.id().to_string())
        .bind(property.tenant_id().to_string())
        .bind(property.database_id().to_string())
        .bind(property.name())
        .bind(property.display_name())
        .bind(property.property_type().to_string())
        .bind(property.property_type().get_meta()?)
        .bind(property.is_indexed())
        .bind(property.property_num())
        .bind(property.meta_json())
        .bind(type_key)
        .bind(type_version)
        .bind(type_config)
        .execute(&mut *transaction)
        .await;
        if let Err(error) = field_insert {
            // Even distinct tenant ranges can share the same gap when the
            // table is empty. Both writers may try to insert there at once.
            if error
                .as_database_error()
                .and_then(|e| {
                    e.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>()
                })
                .is_some_and(|e| e.number() == 1213)
            {
                transaction.rollback().await?;
                return Ok(None);
            }
            return Err(map_schema_insert_error(
                error,
                property.property_type(),
            ));
        }

        if let Some(definition) = relation_definition {
            sqlx::query(
                r#"
                INSERT INTO relationships
                    (id, tenant_id, object_id, field_id, relation_id,
                     target_object_id, forward_cardinality,
                     reverse_cardinality, inverse_field_id,
                     inverse_owned, on_target_delete,
                     definition_version, generation)
                VALUES
                    (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?);
                "#,
            )
            .bind(definition.id().to_string())
            .bind(definition.tenant_id().to_string())
            .bind(definition.source_database_id().to_string())
            .bind(definition.source_property_id().to_string())
            .bind(definition.target_database_id().to_string())
            .bind(definition.forward_cardinality().to_string())
            .bind(definition.reverse_cardinality().to_string())
            .bind(
                definition
                    .inverse_property_id()
                    .as_ref()
                    .map(ToString::to_string),
            )
            .bind(*definition.inverse_property_owned())
            .bind(definition.on_target_delete().to_string())
            .bind(definition.definition_version().get())
            .bind(definition.generation().get())
            .execute(&mut *transaction)
            .await?;
        }

        transaction.commit().await?;
        Ok(Some(property))
    }
}

#[async_trait::async_trait]
impl PropertySchemaMutationPort for PropertyRepositoryImpl {
    async fn add_property_atomically(
        &self,
        command: &AddPropertyCommand,
    ) -> errors::Result<Property> {
        // After a confirmed rollback, let the other writer advance past
        // the shared index gap. Immediate retries can deadlock on the same
        // insert repeatedly. Errors with an unknown outcome still propagate.
        for delay_ms in [0, 10, 25, 50, 100, 200, 400] {
            if delay_ms != 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            if let Some(property) = self.try_add_property(command).await? {
                return Ok(property);
            }
        }
        Err(errors::Error::service_unavailable(
            "concurrent schema writes, retry later",
        ))
    }

    async fn update_property_atomically(
        &self,
        command: &UpdatePropertyCommand,
    ) -> errors::Result<Property> {
        let target_id = self
            .schema_target(
                command.tenant_id(),
                command.database_id(),
                Some(command.property_id()),
                command.property_type(),
            )
            .await?;
        let mut connection = self.schema_write_connection().await?;
        let mut transaction = connection.begin().await?;
        let definitions = self
            .lock_schema(
                &mut transaction,
                command.tenant_id(),
                command.database_id(),
                &target_id,
                Some(command.property_id()),
                command.property_type(),
            )
            .await?;
        let current = definitions
            .iter()
            .find(|definition| definition.id() == command.property_id())
            .ok_or_else(|| {
                errors::Error::not_found("resource not found")
            })?;

        let generated_inverse_owner = sqlx::query_scalar::<_, bool>(
            r#"
            SELECT EXISTS(
                SELECT 1
                FROM relationships
                WHERE tenant_id = ? AND target_object_id = ?
                  AND inverse_field_id = ? AND inverse_owned = TRUE
            )
            "#,
        )
        .bind(command.tenant_id().to_string())
        .bind(command.database_id().to_string())
        .bind(command.property_id().to_string())
        .fetch_one(&mut *transaction)
        .await?;
        if generated_inverse_owner {
            return Err(errors::Error::conflict(
                "generated inverse Properties are read-only; mutate their RelationDefinition",
            ));
        }

        let relation_target = sqlx::query_scalar::<_, String>(
            r#"
            SELECT target_object_id
            FROM relationships
            WHERE tenant_id = ? AND object_id = ? AND field_id = ?
            LIMIT 1
            "#,
        )
        .bind(command.tenant_id().to_string())
        .bind(command.database_id().to_string())
        .bind(command.property_id().to_string())
        .fetch_optional(&mut *transaction)
        .await?;
        if relation_target.is_some() && command.property_type().is_some() {
            return Err(errors::Error::conflict(
                "Relation source type/config is owned by its RelationDefinition",
            ));
        }

        if let Some(target_database_id) = relation_target {
            let property = current.to_property()?;
            let PropertyType::Relation(relation) = property.property_type()
            else {
                return Err(errors::Error::conflict(
                    "RelationDefinition source is not a Relation Property",
                ));
            };
            if relation.database_id.as_str() != target_database_id {
                return Err(errors::Error::conflict(
                    "RelationDefinition target does not match its source Property",
                ));
            }
        }
        let updated = PropertySchema::plan_update(&definitions, command)?;
        if updated.name() != current.name() {
            let duplicate_key = sqlx::query_scalar::<_, bool>(
                r#"
                SELECT EXISTS(
                    SELECT 1 FROM fields
                    WHERE tenant_id = ? AND object_id = ? AND id <> ?
                      AND LOWER(field_name) = LOWER(?)
                )
                "#,
            )
            .bind(command.tenant_id().to_string())
            .bind(command.database_id().to_string())
            .bind(command.property_id().to_string())
            .bind(updated.name())
            .fetch_one(&mut *transaction)
            .await?;
            if duplicate_key {
                return Err(errors::Error::conflict(format!(
                    "Property key `{}` is already in use",
                    updated.name()
                )));
            }
        }
        let (property, type_key, type_version, type_config) =
            encoded_definition(&updated)?;

        let result = sqlx::query(
            r#"
            UPDATE fields
            SET field_name = ?, field_display_name = ?,
                datatype = ?, datatype_meta = ?,
                is_indexed = ?, meta_json = ?, type_key = ?,
                type_version = ?, type_config = ?
            WHERE tenant_id = ? AND object_id = ? AND id = ?
            "#,
        )
        .bind(property.name())
        .bind(property.display_name())
        .bind(property.property_type().to_string())
        .bind(property.property_type().get_meta()?)
        .bind(property.is_indexed())
        .bind(property.meta_json())
        .bind(type_key)
        .bind(type_version)
        .bind(type_config)
        .bind(property.tenant_id().to_string())
        .bind(property.database_id().to_string())
        .bind(property.id().to_string())
        .execute(&mut *transaction)
        .await?;
        if result.rows_affected() == 0 {
            return Err(errors::Error::not_found("resource not found"));
        }
        transaction.commit().await?;
        Ok(property)
    }

    async fn delete_property_atomically(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_id: &PropertyId,
    ) -> errors::Result<Property> {
        if let Some(property) =
            super::relation_schema_repository::delete_relation_property_if_present(
                self,
                tenant_id,
                database_id,
                property_id,
            )
            .await?
        {
            return Ok(property);
        }

        let mut connection = self.schema_write_connection().await?;
        let mut transaction = connection.begin().await?;
        let database = sqlx::query_scalar::<_, String>(
            r#"
            SELECT id FROM objects
            WHERE tenant_id = ? AND id = ?
            FOR UPDATE
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .fetch_optional(&mut *transaction)
        .await?;
        if database.is_none() {
            return Err(errors::Error::not_found("resource not found"));
        }
        let row = sqlx::query_as::<_, FieldRow>(
            r#"
            SELECT id, tenant_id, object_id, field_name,
                   field_display_name, datatype,
                   datatype_meta, is_indexed, field_num, meta_json,
                   type_key, type_version, type_config
            FROM fields
            WHERE tenant_id = ? AND object_id = ? AND id = ?
            FOR UPDATE
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(property_id.to_string())
        .fetch_optional(&mut *transaction)
        .await?
        .ok_or_else(|| errors::Error::not_found("resource not found"))?;
        let generated_inverse_owner = sqlx::query_scalar::<_, bool>(
            r#"
            SELECT EXISTS(
                SELECT 1
                FROM relationships
                WHERE tenant_id = ? AND target_object_id = ?
                  AND inverse_field_id = ? AND inverse_owned = TRUE
            )
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(property_id.to_string())
        .fetch_one(&mut *transaction)
        .await?;
        if generated_inverse_owner {
            return Err(errors::Error::conflict(
                "generated inverse Properties are read-only; mutate their RelationDefinition",
            ));
        }
        row.ensure_canonical_definition_writable()?;
        let definition = row.definition(self.definition_mode)?;
        let property = definition.to_property()?;

        sqlx::query(
            r#"
            DELETE FROM relationships
            WHERE tenant_id = ? AND object_id = ? AND field_id = ?
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(property_id.to_string())
        .execute(&mut *transaction)
        .await?;
        self.delete_locked_property(&mut transaction, &definition)
            .await?;
        transaction.commit().await?;
        Ok(property)
    }
}

#[async_trait::async_trait]
impl PropertyRepository for PropertyRepositoryImpl {
    async fn find_by_ids(
        &self,
        ids: &[&PropertyId],
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Property>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        if ids.len() > self.value_mode.capacity().slots() {
            return Err(errors::Error::invalid(
                "too many Properties in record patch",
            ));
        }
        let mut query = sqlx::QueryBuilder::<sqlx::MySql>::new(
            "SELECT * FROM fields WHERE tenant_id = ",
        );
        query
            .push_bind(tenant_id.as_str())
            .push(" AND object_id = ")
            .push_bind(database_id.as_str())
            .push(" AND id IN (");
        let mut separated = query.separated(", ");
        for id in ids {
            separated.push_bind(id.as_str());
        }
        query.push(")");
        query
            .build_query_as::<FieldRow>()
            .fetch_all(self.db.pool().as_ref())
            .await?
            .into_iter()
            .map(|row| row.definition(self.definition_mode)?.to_property())
            .collect()
    }

    async fn find_by_id(
        &self,
        id: &PropertyId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<Property>> {
        let row = sqlx::query_as::<_, FieldRow>(
            "SELECT * 
            FROM fields
            WHERE tenant_id = ? AND object_id = ? AND id = ? LIMIT 1;
            ",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await?;
        row.map(|row| row.definition(self.definition_mode)?.to_property())
            .transpose()
    }
    async fn find_all(
        &self,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Property>> {
        sqlx::query_as::<_, FieldRow>(
            "SELECT * 
            FROM fields
            WHERE tenant_id = ? AND object_id = ?;
            ",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await?
        .into_iter()
        .map(|row| row.definition(self.definition_mode)?.to_property())
        .collect()
    }

    async fn delete_all(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<()> {
        let mut connection = self.schema_write_connection().await?;
        let mut transaction = connection.begin().await?;
        let removed = self
            .records()
            .lock_database_and_fields(
                &mut transaction,
                tenant_id,
                database_id,
            )
            .await?
            .into_iter()
            .map(|row| {
                row.definition_for_schema_write(self.definition_mode)
            })
            .collect::<errors::Result<Vec<_>>>()?;
        let read_only_definition = sqlx::query_scalar::<_, String>(
            r#"
            SELECT id
            FROM relationships
            WHERE tenant_id = ? AND object_id = ?
              AND definition_version <> ?
            ORDER BY id
            LIMIT 1
            FOR UPDATE
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(RELATION_DEFINITION_VERSION_V1.get())
        .fetch_optional(&mut *transaction)
        .await?;
        if read_only_definition.is_some() {
            return Err(errors::Error::conflict(
                "bulk Property delete contains a read-only RelationDefinition version",
            ));
        }
        let owned_external_inverse = sqlx::query_scalar::<_, bool>(
            r#"
            SELECT EXISTS(
                SELECT 1
                FROM relationships
                WHERE tenant_id = ? AND inverse_owned = TRUE
                  AND (
                    (object_id = ? AND target_object_id <> ?)
                    OR (target_object_id = ? AND object_id <> ?)
                  )
            )
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(database_id.to_string())
        .bind(database_id.to_string())
        .bind(database_id.to_string())
        .fetch_one(&mut *transaction)
        .await?;
        if owned_external_inverse {
            return Err(errors::Error::conflict(
                "bulk Property delete would orphan an owned inverse; delete Relation schemas first",
            ));
        }
        self.clear_removed_values(&mut transaction, &removed)
            .await?;
        sqlx::query(
            r#"
            DELETE FROM relationships
            WHERE tenant_id = ? AND object_id = ?
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "
            DELETE FROM fields
            WHERE tenant_id = ? AND object_id = ?;
            ",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    async fn delete(
        &self,
        tenant_id: &TenantId,
        id: &PropertyId,
    ) -> errors::Result<()> {
        let database_id = sqlx::query_scalar::<_, String>(
            r#"
            SELECT object_id
            FROM fields
            WHERE tenant_id = ? AND id = ?
            LIMIT 1
            "#,
        )
        .bind(tenant_id.to_string())
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await?
        .ok_or_else(|| errors::Error::not_found("resource not found"))?
        .parse::<DatabaseId>()?;
        self.delete_property_atomically(tenant_id, &database_id, id)
            .await?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl PropertyDefinitionRepository for PropertyRepositoryImpl {
    async fn find_canonical_definition_by_id(
        &self,
        id: &PropertyId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<PropertyDefinition>> {
        let row = sqlx::query_as::<_, FieldRow>(
            "SELECT * FROM fields
             WHERE tenant_id = ? AND object_id = ? AND id = ? LIMIT 1",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let Some(canonical) = row.canonical_definition()? else {
            return Ok(None);
        };

        // Capability-driven consumers must not make schema decisions from an
        // envelope that this binary cannot safely write. During dual-write,
        // parity is also a precondition: accepting either side of a mismatch
        // would make index behavior depend on which read path a caller uses.
        canonical.config().ensure_writable()?;
        let legacy = row.legacy_definition()?;
        if canonical.type_ref() != legacy.type_ref()
            || canonical.raw_config()? != legacy.raw_config()?
        {
            return Err(errors::Error::invalid(
                "canonical PropertyDefinition does not match legacy projection",
            ));
        }

        Ok(Some(canonical))
    }

    async fn find_definition_by_id(
        &self,
        id: &PropertyId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<PropertyDefinition>> {
        let row = sqlx::query_as::<_, FieldRow>(
            "SELECT * FROM fields
             WHERE tenant_id = ? AND object_id = ? AND id = ? LIMIT 1",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await?;
        row.map(|row| row.definition(self.definition_mode))
            .transpose()
    }

    async fn find_all_definitions(
        &self,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<PropertyDefinition>> {
        sqlx::query_as::<_, FieldRow>(
            "SELECT * FROM fields
             WHERE tenant_id = ? AND object_id = ? ORDER BY field_num ASC",
        )
        .bind(tenant_id.to_string())
        .bind(database_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await?
        .into_iter()
        .map(|row| row.definition(self.definition_mode))
        .collect()
    }
}
