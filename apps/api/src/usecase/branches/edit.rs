use super::*;
use serde_json::Value;

impl Workspace<'_> {
    pub(super) async fn pin(
        &self,
        target: RecordReference,
        requested: Option<&str>,
    ) -> Result<BranchRecord> {
        let data = self.current(&target).await?;
        let version = requested
            .map(parse_record_version)
            .transpose()?
            .unwrap_or(*data.record_version());
        let name = if version == *data.record_version() {
            data.name().to_string()
        } else if version < *data.record_version() {
            self.archive(&target, version).await?.summary.name
        } else {
            return Err(Error::conflict(
                "cannot branch from a future version",
            ));
        };
        Ok(BranchRecord {
            target,
            name,
            base: Some(BranchBase {
                version,
                created_at: *data.created_at(),
            }),
            values: BTreeMap::new(),
            merged_version: None,
            merged_creation: None,
        })
    }

    pub async fn edit(
        &self,
        id: &str,
        input: BranchRecordRequest,
    ) -> Result<BranchDetail> {
        let revision =
            parse_record_version(&input.expected_revision)?.get();
        let (branch, members) = self.load(id).await?;
        branch.head.check_revision(revision)?;
        if &branch.head.author_id != self.actor.id() {
            return Err(Error::forbidden(
                "only the author may edit the branch",
            ));
        }
        if input.operation != BranchEdit::Edit
            && (input.base_version.is_some()
                || input.name.is_some()
                || !input.values.is_empty())
        {
            return Err(Error::invalid(
                "only edit accepts draft values or a base version",
            ));
        }
        if input.operation != BranchEdit::Resolve
            && (input.expected_main_version.is_some()
                || input.name_choice.is_some()
                || !input.choices.is_empty())
        {
            return Err(Error::invalid(
                "only resolve accepts conflict choices",
            ));
        }
        let repo = match input.repo.as_deref() {
            Some(name) if name != self.root.username().to_string() => {
                let repo = self
                    .service
                    .repos
                    .execute(self.root.org_username(), &name.parse()?)
                    .await?
                    .ok_or_else(|| Error::not_found("branch repository"))?;
                self.authorize(&repo).await?;
                repo
            }
            _ => self.root.clone(),
        };
        let db = repo.first_database_id()?;
        let key = input
            .data_id
            .as_deref()
            .map(str::parse::<DataId>)
            .transpose()?;
        if key.is_none()
            && (input.operation != BranchEdit::Edit
                || input.base_version.is_some())
        {
            return Err(Error::invalid("record id required"));
        }
        let target =
            RecordReference::new(db, &key.clone().unwrap_or_default());
        let action = if input.operation == BranchEdit::Remove {
            BranchAction::Remove(target)
        } else {
            let saved = branch.records.get(&target);
            let properties = self.properties(db).await?;
            let mut draft = match saved {
                Some(draft) => {
                    if input.base_version.is_some()
                        && draft
                            .base
                            .as_ref()
                            .map(|b| b.version.to_string())
                            != input.base_version
                    {
                        return Err(Error::conflict(
                            "record already pinned at another revision",
                        ));
                    }
                    draft.clone()
                }
                None if input.operation == BranchEdit::Resolve => {
                    return Err(Error::not_found("draft record"))
                }
                None if key.is_some() => {
                    self.pin(target, input.base_version.as_deref()).await?
                }
                None => BranchRecord {
                    target,
                    base: None,
                    name: required_text(input.name.clone(), 255)?,
                    values: BTreeMap::new(),
                    merged_version: None,
                    merged_creation: None,
                },
            };
            let (detail, _) =
                self.compare_record(&draft, &repo, &properties).await?;
            if detail.issue.is_some() {
                return Err(Error::conflict(
                    "unavailable branch base or schema",
                ));
            }
            if input.operation == BranchEdit::Resolve {
                resolve(&mut draft, &detail, input)?;
            } else {
                update(&mut draft, &detail, &properties, input)?;
            }
            if saved == Some(&draft) {
                return Ok(self.compare(branch, &members).await?.0);
            }
            let (mut edited, _) =
                self.compare_record(&draft, &repo, &properties).await?;
            if edited.issue.is_some() {
                return Err(Error::conflict(
                    "branch property is incompatible",
                ));
            }
            self.relation_names(&branch, std::slice::from_mut(&mut edited))
                .await?;
            if edited.issue.is_some() {
                return Err(Error::not_found("relation target"));
            }
            BranchAction::Save(draft)
        };
        self.service
            .database
            .branches()
            .apply(&self.scope, id, revision, &self.actor, action)
            .await?;
        self.detail(id).await
    }
}

fn update(
    draft: &mut BranchRecord,
    detail: &BranchRecordDetail,
    properties: &[Property],
    input: BranchRecordRequest,
) -> Result<()> {
    if input.name.is_some() {
        draft.name = required_text(input.name, 255)?;
    }
    let mut seen = BTreeSet::new();
    for field in input.values {
        let id: PropertyId = field.property_id.parse()?;
        if !seen.insert(id.clone()) {
            return Err(Error::invalid("duplicate branch property"));
        }
        let property = properties
            .iter()
            .find(|p| p.id() == &id)
            .ok_or_else(|| Error::not_found("branch property"))?;
        let view = detail
            .fields
            .iter()
            .find(|f| f.property_id == field.property_id && f.editable)
            .ok_or_else(|| Error::invalid("read-only branch property"))?;
        let raw = match field.value {
            Value::Null => None,
            value => Some(value),
        };
        let value = BranchValue::from_input(property, raw)?;
        if value.raw == view.base {
            draft.values.remove(&id);
        } else {
            draft.values.insert(id, value);
        }
    }
    Ok(())
}

// Choices apply only to competing edits of the same property. Rebase all
// remaining overrides onto the inspected main version in one revision.
fn resolve(
    draft: &mut BranchRecord,
    detail: &BranchRecordDetail,
    mut input: BranchRecordRequest,
) -> Result<()> {
    if input.expected_main_version.is_none()
        || input.expected_main_version != detail.main_version
    {
        return Err(Error::conflict("main changed since comparison"));
    }
    if !detail.conflicted() {
        return Err(Error::invalid("expected conflict choices"));
    }
    let main_name = detail
        .main_name
        .as_ref()
        .ok_or_else(|| Error::conflict("missing main"))?;
    if detail.name_conflict != input.name_choice.is_some() {
        return Err(Error::invalid(
            "name choice must match a name conflict",
        ));
    }
    if !detail.name_changed
        || (detail.name_conflict
            && input.name_choice == Some(ConflictChoice::Main))
    {
        draft.name.clone_from(main_name);
    }
    for field in &detail.fields {
        let keep_main =
            if field.conflict {
                input.choices.remove(&field.property_id).ok_or_else(
                    || Error::invalid("property choice required"),
                )? == ConflictChoice::Main
            } else {
                field.main == field.proposed
            };
        if keep_main {
            draft
                .values
                .remove(&field.property_id.parse::<PropertyId>()?);
        }
    }
    if !input.choices.is_empty() {
        return Err(Error::invalid("unknown conflict choice"));
    }
    let base = draft
        .base
        .as_mut()
        .ok_or_else(|| Error::conflict("missing base"))?;
    base.version = parse_record_version(
        input.expected_main_version.as_deref().unwrap_or_default(),
    )?;
    Ok(())
}
