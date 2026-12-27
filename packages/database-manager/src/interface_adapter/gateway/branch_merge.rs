//! Merge a reviewed set of record edits in the same transaction as its
//! terminal review event. Never use the ordinary one-record commit boundary.
use super::*;
use crate::usecase::branches::*;
use errors::{Error, Result};
use sqlx::{Acquire, MySql, Transaction};
use std::collections::{BTreeMap, BTreeSet};

impl DataRepositoryImpl {
    pub(super) async fn apply_branch_writes(
        &self,
        tx: &mut Transaction<'_, MySql>,
        scope: &BranchScope,
        branch_id: &str,
        actor: &RecordActor,
        mut writes: Vec<BranchWrite>,
        versioned: bool,
    ) -> Result<Vec<(RecordReference, RecordVersion)>> {
        // Lock all endpoints in schema-writer order, including references to
        // records outside the proposal. Keep these locks until the final CAS.
        let mut databases = BTreeSet::new();
        for write in &writes {
            let record = &write.record;
            if record.tenant_id() != &scope.tenant_id
                || write.draft.target.database_id() != record.database_id()
                || write.draft.target.data_id() != record.id()
                || write.draft.base.is_some()
                    != write.expected_version.is_some()
                || (write.rename || write.expected_version.is_none())
                    && record.name().to_string() != write.draft.name
            {
                return Err(Error::conflict(
                    "invalid branch record identity",
                ));
            }
            databases.insert(record.database_id().clone());
            for change in &write.changes {
                if let PropertyValueChange::Set { value, .. } = change {
                    if let PropertyDataValue::Relation(db, _) =
                        value.value()
                    {
                        databases.insert(db.clone());
                    }
                }
            }
        }
        let mut schemas = BTreeMap::new();
        for db in databases {
            let fields = self
                .lock_database_and_fields(tx, &scope.tenant_id, &db)
                .await?;
            schemas.insert(db, fields);
        }

        // Reserve every new row first so an inserted recipe can point to
        // an ingredient created by this proposal, independent of ID order.
        for write in &mut writes {
            let record = &write.record;
            let fields = &schemas[record.database_id()];
            Self::validate_changes(&write.changes)?;
            for change in &write.changes {
                let (current, _) =
                    self.persisted_property(fields, change.property())?;
                let proposed =
                    write.draft.values.get(current.id()).ok_or_else(
                        || Error::conflict("unreviewed change"),
                    )?;
                proposed.decode(&current)?;
                let actual = match change {
                    PropertyValueChange::Set { value, .. } => Some(
                        value
                            .value()
                            .encode_canonical(current.property_type())?,
                    ),
                    PropertyValueChange::Clear { .. } => None,
                };
                if current.property_type().get_meta()?
                    != change.property().property_type().get_meta()?
                    || actual != proposed.raw
                {
                    return Err(Error::conflict(
                        "branch property changed during merge",
                    ));
                }
            }
            if let Some(base) = &write.draft.base {
                let locked = sqlx::query_as::<_, (u64, chrono::DateTime<chrono::Utc>, String)>(
                    "SELECT record_version, created_at, name FROM data
                     WHERE tenant_id = ? AND object_id = ? AND id = ? FOR UPDATE",
                ).bind(scope.tenant_id.as_str()).bind(record.database_id().as_str())
                    .bind(record.id().as_str()).fetch_optional(&mut **tx).await?;
                let Some((version, created, name)) = locked else {
                    return Err(Error::conflict(
                        "branch record was removed",
                    ));
                };
                if Some(RecordVersion::new(version)?)
                    != write.expected_version
                    || created != base.created_at
                    || (!write.rename && name != record.name().to_string())
                {
                    return Err(Error::conflict(
                        "branch record changed during merge",
                    ));
                }
                if write.changes.len() != write.draft.values.len() {
                    self.verify_convergent_values(tx, write, fields)
                        .await?;
                }
            } else {
                if write.changes.len() != write.draft.values.len() {
                    return Err(Error::conflict(
                        "missing new record values",
                    ));
                }
                let properties = fields
                    .iter()
                    .map(|f| {
                        f.definition(self.property_definition_mode)?
                            .to_property()
                    })
                    .collect::<Result<Vec<_>>>()?;
                for property in &properties {
                    if property.property_type().is_auto_generated_id() {
                        write.changes.push(
                            PropertyValueChange::for_create(
                                property,
                                record.id(),
                                PropertyValueCommand::Clear,
                            )?,
                        );
                    }
                }
                Self::validate_changes(&write.changes)?;
                Self::insert_record_header(tx, record).await?;
            }
        }

        let mut merged = Vec::with_capacity(writes.len());
        for write in &writes {
            let changed = write.changed();
            let fields = &schemas[write.record.database_id()];
            self.lock_relation_targets(tx, &write.record, &write.changes)
                .await?;
            let version = match write.expected_version {
                None => {
                    for change in &write.changes {
                        self.apply_change(
                            tx,
                            &write.record,
                            fields,
                            change,
                        )
                        .await?;
                    }
                    RecordVersion::INITIAL
                }
                Some(current) if !changed => current,
                Some(current) if versioned => {
                    match self
                        .merge_versioned_patch(tx, actor, write, current)
                        .await?
                    {
                        Some(version) => version,
                        None => {
                            self.patch_before_parent_validation(
                                tx,
                                &write.record,
                                &write.changes,
                                Some(current),
                                fields,
                            )
                            .await?
                        }
                    }
                }
                Some(current) => {
                    self.patch_before_parent_validation(
                        tx,
                        &write.record,
                        &write.changes,
                        Some(current),
                        fields,
                    )
                    .await?
                }
            };
            let target = write.draft.target.clone();
            if changed {
                sqlx::query("INSERT INTO record_version_proposals
                    (tenant_id,database_id,data_id,record_version,branch_database_id,branch_id)
                    VALUES (?,?,?,?,?,?)")
                    .bind(scope.tenant_id.as_str()).bind(target.database_id().as_str())
                    .bind(target.data_id().as_str()).bind(version.get())
                    .bind(scope.database_id.as_str()).bind(branch_id)
                    .execute(&mut **tx).await?;
            }
            merged.push((target, version));
        }
        // Reversing A <- B can temporarily contain both A -> B and B -> A.
        // Only the final graph is observable. Under the same database locks,
        // every new cycle must pass through at least one changed Parent edge.
        for write in &writes {
            let fields = &schemas[write.record.database_id()];
            for change in &write.changes {
                self.validate_parent_change(
                    tx,
                    write.record.id(),
                    fields,
                    change,
                )
                .await?;
            }
        }
        Ok(merged)
    }

    /// A reviewed override can be absent from a patch only if main already
    /// contains it. Recheck under the same locks as the branch revision CAS.
    async fn verify_convergent_values(
        &self,
        tx: &mut Transaction<'_, MySql>,
        write: &BranchWrite,
        fields: &[FieldRow],
    ) -> Result<()> {
        let record = &write.record;
        let row = sqlx::query_as::<_, DataRow>(
            "SELECT * FROM data WHERE tenant_id=? AND object_id=? AND id=? FOR UPDATE",
        ).bind(record.tenant_id().as_str()).bind(record.database_id().as_str())
            .bind(record.id().as_str()).fetch_one(&mut **tx).await?;
        let canonical = self
            .load_locked_canonical_values(
                tx,
                &row.tenant_id,
                &row.object_id,
                &row.id,
            )
            .await?;
        let current = hydrate_data_row(
            row,
            fields,
            &canonical,
            self.property_value_mode,
            self.property_definition_mode,
        )?;
        for (id, proposed) in &write.draft.values {
            if write
                .changes
                .iter()
                .any(|change| change.property().id() == id)
            {
                continue;
            }
            let field =
                fields.iter().find(|f| f.id == id.as_str()).ok_or_else(
                    || Error::conflict("branch field no longer exists"),
                )?;
            field.ensure_canonical_definition_writable()?;
            let property = field
                .definition(self.property_definition_mode)?
                .to_property()?;
            let actual = current
                .get_property_data(id)
                .ok_or_else(|| Error::conflict("missing field on main"))?;
            if matches!(actual.envelope(), Some(PropertyValue::Opaque(_)))
                || proposed.decode(&property)?.value() != actual.value()
            {
                return Err(Error::conflict(
                    "branch values changed during merge",
                ));
            }
        }
        Ok(())
    }

    /// `None` means the versioned writer stored nothing because it does not
    /// maintain a link or index projection yet. The compatibility writer
    /// stores that record instead, as it does for an ordinary edit.
    async fn merge_versioned_patch(
        &self,
        tx: &mut Transaction<'_, MySql>,
        actor: &RecordActor,
        write: &BranchWrite,
        current: RecordVersion,
    ) -> Result<Option<RecordVersion>> {
        let properties = write
            .changes
            .iter()
            .map(|change| {
                let command = match change {
                    PropertyValueChange::Set { value, .. } => {
                        PropertyValueCommand::try_from(
                            value.value().clone(),
                        )?
                    }
                    PropertyValueChange::Clear { .. } => {
                        PropertyValueCommand::Clear
                    }
                };
                Ok(RecordPropertyPatch::new(
                    change.property().id(),
                    command,
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        let record = &write.record;
        let patch = RecordPatch::new(
            write.rename.then(|| record.name().clone()),
            properties,
        );
        let command = DecideRecordPatchCommand::new(
            record.tenant_id(),
            record.database_id(),
            record.id(),
            &RecordOperationId::default(),
            current,
            actor.clone(),
            patch,
        )?;
        let savepoint = tx.begin().await?;
        match self
            .decide_patch_in_transaction(savepoint, &command)
            .await?
        {
            RecordMutationDecision::Accepted { record_version, .. } => {
                Ok(Some(record_version))
            }
            RecordMutationDecision::Rejected {
                code:
                    RecordRejectionCode::RelationProjectionRequired
                    | RecordRejectionCode::IndexProjectionRequired,
                ..
            } => Ok(None),
            _ => Err(Error::conflict("versioned record merge rejected")),
        }
    }
}
