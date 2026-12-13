//! A branch pins the revision of each record when it is added. Its stored
//! values are sparse, keyed by stable Property IDs. The approved head is
//! protected by a single compare-and-swap for the whole review thread.
use crate::domain::*;
use chrono::{DateTime, Utc};
use errors::{Error, Result};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Debug,
};
use value_object::TenantId;

#[derive(Debug, Clone)]
pub struct BranchScope {
    pub tenant_id: TenantId,
    pub database_id: DatabaseId,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum BranchStatus {
    Draft,
    Open,
    ChangesRequested,
    Approved,
    Merged,
    Closed,
}

impl BranchStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Open => "open",
            Self::ChangesRequested => "changes_requested",
            Self::Approved => "approved",
            Self::Merged => "merged",
            Self::Closed => "closed",
        }
    }

    pub fn from_storage(raw: &str) -> Result<Self> {
        match raw {
            "draft" => Ok(Self::Draft),
            "open" => Ok(Self::Open),
            "changes_requested" => Ok(Self::ChangesRequested),
            "approved" => Ok(Self::Approved),
            "merged" => Ok(Self::Merged),
            "closed" => Ok(Self::Closed),
            _ => Err(Error::internal_server_error("unknown branch state")),
        }
    }

    pub fn active(self) -> bool {
        !matches!(self, Self::Merged | Self::Closed)
    }
}

#[derive(Debug, Clone)]
pub struct BranchHead {
    pub id: String,
    pub name: String,
    pub author_id: String,
    pub revision: u64,
    pub status: BranchStatus,
    pub title: Option<String>,
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug)]
pub struct BranchListItem {
    pub head: BranchHead,
    pub databases: BTreeSet<DatabaseId>,
    pub record_count: usize,
}

#[derive(Debug)]
pub struct VersionProposal {
    pub root: DatabaseId,
    pub branch_id: String,
    pub title: String,
    pub databases: BTreeSet<DatabaseId>,
}

#[derive(Debug, Clone)]
pub struct BranchReview {
    pub revision: u64,
    pub actor_id: String,
    pub action: String,
    pub message: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BranchValue {
    pub type_ref: PropertyTypeRef,
    pub encoding: ValueEncodingVersion,
    pub raw: Option<Value>,
}

impl BranchValue {
    pub fn from_input(
        property: &Property,
        input: Option<Value>,
    ) -> Result<Self> {
        let mut result = Self {
            type_ref: property.property_type().canonical_type_ref(),
            encoding: VALUE_ENCODING_VERSION_V1,
            raw: input,
        };
        // Canonicalize through the same typed command and registry as ordinary
        // edits. This also rejects duplicate Relation targets.
        let value = result.decode(property)?;
        result.raw = value
            .value()
            .as_ref()
            .map(|v| v.encode_canonical(property.property_type()))
            .transpose()?;
        Ok(result)
    }

    pub fn decode(&self, property: &Property) -> Result<PropertyData> {
        if self.type_ref != property.property_type().canonical_type_ref()
            || self.encoding != VALUE_ENCODING_VERSION_V1
        {
            return Err(Error::conflict("branch field type changed"));
        }
        if matches!(
            property.property_type(),
            PropertyType::Id(_)
                | PropertyType::Formula(_)
                | PropertyType::Rollup(_)
        ) {
            return Err(Error::invalid("branch field is read-only"));
        }
        let command = match &self.raw {
            None => PropertyValueCommand::Clear,
            Some(raw_value) => {
                let decoded = PropertyData::from_envelope(
                    property,
                    EncodedPropertyValue {
                        type_ref: self.type_ref.clone(),
                        encoding_version: self.encoding,
                        raw_value: raw_value.clone(),
                    },
                )?;
                let value = decoded.value().clone().ok_or_else(|| {
                    Error::conflict("unsupported branch value")
                })?;
                if let PropertyDataValue::Relation(db, _) = &value {
                    if !matches!(property.property_type(), PropertyType::Relation(config) if db == &config.database_id)
                    {
                        return Err(Error::conflict(
                            "branch relation was redirected",
                        ));
                    }
                }
                PropertyValueCommand::from_value(value)
            }
        };
        PropertyData::from_command(property, command)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BranchBase {
    pub version: RecordVersion,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BranchRecord {
    pub target: RecordReference,
    pub base: Option<BranchBase>,
    pub name: String,
    pub values: BTreeMap<PropertyId, BranchValue>,
    pub merged_version: Option<RecordVersion>,
    /// Only for a new record still linked to the version this branch created.
    /// A deleted and recreated record can reuse both its ID and version 1.
    pub merged_creation: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct RecordBranch {
    pub head: BranchHead,
    pub records: BTreeMap<RecordReference, BranchRecord>,
    pub reviews: Vec<BranchReview>,
}

/// Three-way comparison is at Property granularity. A main-only edit is
/// preserved. Convergent edits do not cause a conflict or a second version.
pub fn branch_conflict<T: PartialEq>(
    base: &T,
    main: &T,
    proposed: &T,
) -> bool {
    base != main && base != proposed && main != proposed
}

#[derive(Debug)]
pub struct BranchWrite {
    pub draft: BranchRecord,
    pub record: Data,
    pub expected_version: Option<RecordVersion>,
    pub changes: Vec<PropertyValueChange>,
    pub rename: bool,
}

impl BranchWrite {
    pub fn changed(&self) -> bool {
        self.expected_version.is_none()
            || self.rename
            || !self.changes.is_empty()
    }
}

#[derive(Debug)]
pub enum BranchAction {
    Save(BranchRecord),
    Remove(RecordReference),
    Submit {
        title: String,
        description: Option<String>,
    },
    Comment(String),
    RequestChanges(String),
    Approve(Option<String>),
    Merge {
        writes: Vec<BranchWrite>,
        versioned: bool,
    },
    Close,
}

impl BranchAction {
    pub fn review(&self) -> (&'static str, Option<String>) {
        match self {
            Self::Save(_) | Self::Remove(_) => ("edit", None),
            Self::Submit { title, description } => (
                "submit",
                Some(match description {
                    None => title.clone(),
                    Some(text) => format!("{title}\n{text}"),
                }),
            ),
            Self::Comment(text) => ("comment", Some(text.clone())),
            Self::RequestChanges(text) => {
                ("request_changes", Some(text.clone()))
            }
            Self::Approve(text) => ("approve", text.clone()),
            Self::Merge { .. } => ("merge", None),
            Self::Close => ("close", None),
        }
    }
}

impl BranchHead {
    pub fn check_revision(&self, revision: u64) -> Result<()> {
        if self.revision != revision || !self.status.active() {
            return Err(Error::conflict(
                "branch is closed or changed; reload the proposal",
            ));
        }
        Ok(())
    }

    pub fn transition(
        &self,
        actor: &str,
        action: &BranchAction,
    ) -> Result<BranchStatus> {
        use BranchAction::*;
        use BranchStatus::*;
        let author = self.author_id == actor;
        if !self.status.active() {
            return Err(Error::conflict("branch is already closed"));
        }
        match action {
            Save(_) | Remove(_) | Submit { .. } | Close if !author => {
                Err(Error::forbidden(
                    "only the branch author may edit the proposal",
                ))
            }
            Approve(_) | RequestChanges(_) if author => {
                Err(Error::forbidden(
                    "a proposal needs an independent reviewer",
                ))
            }
            Save(_) | Remove(_) => Ok(Draft),
            Submit { .. }
                if matches!(self.status, Draft | ChangesRequested) =>
            {
                Ok(Open)
            }
            Comment(_) if self.title.is_some() => Ok(self.status),
            Approve(_) if self.status == Open => Ok(Approved),
            RequestChanges(_) if matches!(self.status, Open | Approved) => {
                Ok(ChangesRequested)
            }
            Merge { .. } if self.status == Approved => Ok(Merged),
            Close => Ok(Closed),
            _ => Err(Error::conflict("invalid proposal transition")),
        }
    }
}

#[async_trait::async_trait]
pub trait BranchStore: Debug + Send + Sync {
    async fn version_proposals(
        &self,
        scope: &BranchScope,
        record: &DataId,
        versions: &[RecordVersion],
    ) -> Result<BTreeMap<RecordVersion, VersionProposal>>;

    async fn list(
        &self,
        scope: &BranchScope,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<BranchListItem>>;
    async fn get(
        &self,
        scope: &BranchScope,
        id: &str,
    ) -> Result<RecordBranch>;
    async fn create(
        &self,
        scope: &BranchScope,
        id: &str,
        name: &str,
        actor: &RecordActor,
        first_record: Option<BranchRecord>,
    ) -> Result<()>;
    async fn apply(
        &self,
        scope: &BranchScope,
        id: &str,
        revision: u64,
        actor: &RecordActor,
        action: BranchAction,
    ) -> Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proposal(status: BranchStatus) -> BranchHead {
        BranchHead {
            id: "b".into(),
            name: "draft".into(),
            author_id: "editor".into(),
            status,
            revision: 2,
            title: Some("Updates".into()),
            description: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        }
    }

    #[test]
    fn only_an_independent_review_can_approve_the_current_proposal() {
        let open = proposal(BranchStatus::Open);
        let approve = BranchAction::Approve(None);
        assert!(open.transition("editor", &approve).is_err());
        assert!(open.check_revision(1).is_err());
        assert_eq!(
            open.transition("peer", &approve).unwrap(),
            BranchStatus::Approved
        );
        let merge = BranchAction::Merge {
            writes: vec![],
            versioned: false,
        };
        assert!(open.transition("editor", &merge).is_err());
        let approved = proposal(BranchStatus::Approved);
        let edit = BranchAction::Remove(RecordReference::new(
            &DatabaseId::default(),
            &DataId::default(),
        ));
        assert!(approved.transition("peer", &edit).is_err());
        assert_eq!(
            approved.transition("editor", &edit).unwrap(),
            BranchStatus::Draft
        );
        assert_eq!(
            approved.transition("editor", &merge).unwrap(),
            BranchStatus::Merged
        );
        assert!(proposal(BranchStatus::Merged)
            .transition("editor", &merge)
            .is_err());
    }

    #[test]
    fn conflicts_only_when_both_sides_edit_one_value_differently() {
        assert!(!branch_conflict(&1, &2, &1));
        assert!(!branch_conflict(&1, &1, &2));
        assert!(!branch_conflict(&1, &2, &2));
        assert!(branch_conflict(&1, &2, &3));
        assert!(branch_conflict(&Some(1), &None, &Some(2)));
    }
}
