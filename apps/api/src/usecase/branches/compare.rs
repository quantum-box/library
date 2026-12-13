use super::*;
use chrono::Utc;
use database_manager::{
    domain::{EncodedPropertyValue, VALUE_ENCODING_VERSION_V1},
    usecase::{ArchivedProperty, ArchivedRecord, VersionSummary},
};
use serde_json::Value;

type RelationNames = BTreeMap<String, BTreeMap<String, String>>;

fn snapshot(data: &Data, schema: &[Property]) -> Result<ArchivedRecord> {
    let mut properties = BTreeMap::new();
    for property in schema {
        let Some(stored) = data.get_property_data(property.id()) else {
            continue;
        };
        if matches!(stored.envelope(), Some(PropertyValue::Opaque(_))) {
            continue;
        }
        let typ = property.property_type();
        let type_ref = typ.canonical_type_ref();
        let value = stored
            .value()
            .as_ref()
            .map(|v| v.encode_canonical(typ))
            .transpose()?
            .map(|raw_value| EncodedPropertyValue {
                type_ref: type_ref.clone(),
                encoding_version: VALUE_ENCODING_VERSION_V1,
                raw_value,
            });
        properties.insert(
            property.id().clone(),
            ArchivedProperty {
                key: property.name().clone(),
                label: property.display_name().clone(),
                type_ref,
                value,
            },
        );
    }
    Ok(ArchivedRecord {
        summary: VersionSummary {
            version: *data.record_version(),
            name: data.name().to_string(),
            updated_at: *data.updated_at(),
        },
        properties,
    })
}

fn field_value(
    record: Option<&ArchivedRecord>,
    property: &Property,
) -> Option<Value> {
    record?
        .properties
        .get(property.id())?
        .value
        .as_ref()
        .map(|v| v.raw_value.clone())
}

fn supports(record: &ArchivedRecord, property: &Property) -> bool {
    let Some(old) = record.properties.get(property.id()) else {
        return false;
    };
    let expected = property.property_type().canonical_type_ref();
    old.type_ref == expected
        && old.value.as_ref().is_none_or(|v| {
            v.type_ref == expected
                && v.encoding_version == VALUE_ENCODING_VERSION_V1
        })
}

impl Workspace<'_> {
    pub(super) async fn archive(
        &self,
        target: &RecordReference,
        version: RecordVersion,
    ) -> Result<ArchivedRecord> {
        self.service
            .database
            .record_context()
            .archived_record(&self.scope.tenant_id, target, version)
            .await
    }

    pub(super) async fn compare(
        &self,
        branch: RecordBranch,
        members: &BTreeMap<DatabaseId, Repo>,
    ) -> Result<(BranchDetail, Vec<BranchWrite>)> {
        let mut records = Vec::new();
        let mut writes = Vec::new();
        let mut schemas = BTreeMap::new();
        for (target, draft) in &branch.records {
            let db = target.database_id();
            if !schemas.contains_key(db) {
                schemas.insert(db.clone(), self.properties(db).await?);
            }
            let (detail, write) = self
                .compare_record(draft, &members[db], &schemas[db])
                .await?;
            records.push(detail);
            writes.extend(write);
        }
        let relation_names =
            self.relation_names(&branch, &mut records).await?;
        let view = BranchDetail {
            has_changes: records.iter().any(BranchRecordDetail::changed),
            has_conflicts: branch.head.status.active()
                && records.iter().any(BranchRecordDetail::conflicted),
            branch: BranchSummary::from_head(
                branch.head,
                records.len(),
                self.actor.id(),
            ),
            records,
            reviews: branch.reviews.into_iter().map(Into::into).collect(),
            relation_names,
        };
        Ok((view, writes))
    }

    pub(super) async fn compare_record(
        &self,
        draft: &BranchRecord,
        repo: &Repo,
        schema: &[Property],
    ) -> Result<(BranchRecordDetail, Option<BranchWrite>)> {
        let target = &draft.target;
        let mut detail = BranchRecordDetail {
            repo: repo.username().to_string(),
            repo_id: repo.id().to_string(),
            repo_name: repo.name().to_string(),
            database_id: target.database_id().to_string(),
            data_id: target.data_id().to_string(),
            base_version: draft
                .base
                .as_ref()
                .map(|b| b.version.to_string()),
            merged_version: draft.merged_version.map(|v| v.to_string()),
            name: draft.name.clone(),
            main_version: None,
            base_name: None,
            main_name: None,
            name_changed: draft.base.is_none(),
            name_conflict: false,
            fields: Vec::new(),
            issue: None,
        };
        let now = Utc::now();
        let mut created = now;
        let mut main = None;
        if draft.base.is_some() || draft.merged_version.is_some() {
            let expected_creation = draft
                .base
                .as_ref()
                .map(|base| base.created_at)
                .or(draft.merged_creation);
            let current = match self.current(target).await {
                Ok(record)
                    if expected_creation == Some(*record.created_at()) =>
                {
                    record
                }
                Ok(_) => {
                    detail.issue = Some("record_replaced".into());
                    return Ok((detail, None));
                }
                Err(e) if e.is_not_found() => {
                    detail.issue = Some("record_deleted".into());
                    return Ok((detail, None));
                }
                Err(e) => return Err(e),
            };
            created = *current.created_at();
            // A merged proposal keeps showing its result after subsequent edits.
            let version =
                draft.merged_version.unwrap_or(*current.record_version());
            main = Some(if version == *current.record_version() {
                snapshot(&current, schema)?
            } else {
                match self.archive(target, version).await {
                    Ok(record) => record,
                    Err(e) if e.is_not_found() => {
                        detail.issue = Some("history_missing".into());
                        return Ok((detail, None));
                    }
                    Err(e) => return Err(e),
                }
            });
            detail.main_version = Some(version.to_string());
            detail.main_name =
                main.as_ref().map(|m| m.summary.name.clone());
        }
        let main = main.as_ref();
        let archived;
        let base = match &draft.base {
            None => None,
            Some(b)
                if main.is_some_and(|m| m.summary.version == b.version) =>
            {
                main
            }
            Some(b) => {
                archived = match self.archive(target, b.version).await {
                    Ok(value) => value,
                    Err(e) if e.is_not_found() => {
                        detail.issue = Some("history_missing".into());
                        return Ok((detail, None));
                    }
                    Err(e) => return Err(e),
                };
                Some(&archived)
            }
        };
        detail.base_name = base.map(|b| b.summary.name.clone());
        detail.name_changed =
            detail.base_name.as_ref() != Some(&draft.name);
        detail.name_conflict = branch_conflict(
            &detail.base_name,
            &detail.main_name,
            &Some(draft.name.clone()),
        );
        let mut changes = Vec::new();
        if draft
            .values
            .keys()
            .any(|key| !schema.iter().any(|p| p.id() == key))
        {
            detail.issue = Some("schema_changed".into());
        }
        for property in schema {
            let typ = property.property_type();
            if matches!(
                typ,
                PropertyType::Id(_)
                    | PropertyType::Formula(_)
                    | PropertyType::Rollup(_)
            ) {
                if draft.values.contains_key(property.id()) {
                    detail.issue = Some("schema_changed".into());
                }
                continue;
            }
            let id = property.id();
            let saved = draft.values.get(id);
            let before = field_value(base, property);
            let current = field_value(main, property);
            let proposed = saved
                .map_or_else(|| before.clone(), |value| value.raw.clone());
            let changed = saved.is_some() && proposed != before;
            let conflict = branch_conflict(&before, &current, &proposed);
            let relation_database_id = match typ {
                PropertyType::Relation(config) => {
                    Some(config.database_id.to_string())
                }
                _ => None,
            };
            let supported = main.is_none_or(|m| supports(m, property))
                && base.is_none_or(|b| {
                    !b.properties.contains_key(id) || supports(b, property)
                });
            let gated = self.service.versioned
                && draft.base.is_some()
                && draft.merged_version.is_none()
                && relation_database_id.is_some();
            if let Some(value) = saved {
                match value.decode(property) {
                    Ok(decoded) if supported && !gated => {
                        if changed && current != proposed {
                            changes.push(
                                PropertyValueChange::from_property_data(
                                    property, &decoded,
                                )?,
                            );
                        }
                    }
                    _ => {
                        detail.issue = Some(
                            if gated {
                                "relation_sync"
                            } else {
                                "schema_changed"
                            }
                            .into(),
                        )
                    }
                }
            }
            detail.fields.push(BranchField {
                property_id: id.to_string(),
                key: property.name().clone(),
                label: property.display_name().clone(),
                type_key: typ.canonical_type_ref().key.to_string(),
                relation_database_id,
                base: before,
                main: current,
                proposed,
                changed,
                conflict,
                editable: supported && !gated,
            });
        }
        if detail.conflicted() || draft.merged_version.is_some() {
            return Ok((detail, None));
        }
        let rename = detail.name_changed
            && detail.main_name.as_ref() != Some(&draft.name);
        let name = if rename {
            &draft.name
        } else {
            detail.main_name.as_ref().unwrap_or(&draft.name)
        };
        let record = Data::new(
            target.data_id(),
            &self.scope.tenant_id,
            target.database_id(),
            name,
            vec![],
            created,
            now,
        )?;
        Ok((
            detail,
            Some(BranchWrite {
                draft: draft.clone(),
                record,
                expected_version: main.map(|m| m.summary.version),
                changes,
                rename,
            }),
        ))
    }

    // Batch visible names by repository. A draft target exists only for
    // members of this exact branch. Never publish its label in main.
    pub(super) async fn relation_names(
        &self,
        branch: &RecordBranch,
        records: &mut [BranchRecordDetail],
    ) -> Result<RelationNames> {
        let mut lookups = BTreeMap::<DatabaseId, BTreeSet<DataId>>::new();
        let mut required = Vec::new();
        let mut names = RelationNames::new();
        for (index, record) in records.iter().enumerate() {
            for field in &record.fields {
                let Some(target) = &field.relation_database_id else {
                    continue;
                };
                let db: DatabaseId = target.parse()?;
                for (raw, needed) in [
                    (&field.base, false),
                    (&field.main, false),
                    (&field.proposed, field.changed),
                ] {
                    let Some(value) = raw else { continue };
                    if value.get("database_id").and_then(Value::as_str)
                        != Some(target.as_str())
                    {
                        continue;
                    }
                    let Some(ids) =
                        value.get("data_ids").and_then(Value::as_array)
                    else {
                        continue;
                    };
                    for id in ids.iter().filter_map(Value::as_str) {
                        let id: DataId = id.parse()?;
                        if let Some(other) = branch
                            .records
                            .get(&RecordReference::new(&db, &id))
                        {
                            if other.base.is_none() {
                                names
                                    .entry(target.clone())
                                    .or_default()
                                    .insert(
                                        id.to_string(),
                                        other.name.clone(),
                                    );
                                continue;
                            }
                        }
                        lookups
                            .entry(db.clone())
                            .or_default()
                            .insert(id.clone());
                        if needed {
                            required.push((
                                index,
                                target.clone(),
                                id.to_string(),
                            ));
                        }
                    }
                }
            }
        }
        let tenant = &self.scope.tenant_id;
        for (db, ids) in lookups {
            if db != self.scope.database_id
                && readable_database_repo(
                    self.service.repos.as_ref(),
                    self.auth,
                    self.executor,
                    self.tenancy,
                    tenant,
                    &db,
                )
                .await
                .is_none()
            {
                continue;
            }
            let map = names.entry(db.to_string()).or_default();
            for chunk in ids.into_iter().collect::<Vec<_>>().chunks(256) {
                for related in self
                    .service
                    .database
                    .record_context()
                    .related_records(tenant, &db, chunk)
                    .await?
                {
                    map.insert(related.id.to_string(), related.name);
                }
            }
        }
        if branch.head.status.active() {
            for (index, db, id) in required {
                if !names.get(&db).is_some_and(|m| m.contains_key(&id)) {
                    records[index]
                        .issue
                        .get_or_insert_with(|| "relation_missing".into());
                }
            }
        }
        Ok(names)
    }
}
