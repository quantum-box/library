use database_manager::usecase::branches::{BranchHead, BranchReview};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use utoipa::ToSchema;

#[derive(Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateBranchRequest {
    pub name: String,
    /// Optionally start from a record in the repository owning the branch.
    pub data_id: Option<String>,
    /// Defaults to the current version. Historical versions must be readable.
    pub base_version: Option<String>,
}

#[derive(Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchFieldInput {
    pub property_id: String,
    /// Canonical property value. Explicit null clears the field.
    pub value: Value,
}

#[derive(Deserialize, JsonSchema, ToSchema, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConflictChoice {
    Main,
    Branch,
}

#[derive(Deserialize, JsonSchema, ToSchema, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BranchEdit {
    Edit,
    Remove,
    Resolve,
}

#[derive(Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchRecordRequest {
    pub expected_revision: String,
    pub operation: BranchEdit,
    /// A sibling database repository in this organization. Defaults to the root.
    pub repo: Option<String>,
    /// Omit on edit to reserve a new record in the branch.
    pub data_id: Option<String>,
    pub base_version: Option<String>,
    pub name: Option<String>,
    #[serde(default)]
    pub values: Vec<BranchFieldInput>,
    /// Resolving pins the main version the editor actually compared.
    pub expected_main_version: Option<String>,
    pub name_choice: Option<ConflictChoice>,
    #[serde(default)]
    pub choices: BTreeMap<String, ConflictChoice>,
}

#[derive(Deserialize, JsonSchema, ToSchema, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProposalAction {
    Submit,
    Comment,
    Approve,
    RequestChanges,
    Merge,
    Close,
}

#[derive(Deserialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchActionRequest {
    pub expected_revision: String,
    pub action: ProposalAction,
    pub title: Option<String>,
    pub description: Option<String>,
    pub message: Option<String>,
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchSummary {
    pub id: String,
    pub name: String,
    pub author_id: String,
    pub is_author: bool,
    pub revision: String,
    pub status: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub record_count: usize,
    pub created_at: String,
    pub updated_at: String,
}

impl BranchSummary {
    pub(super) fn from_head(
        head: BranchHead,
        count: usize,
        viewer: &str,
    ) -> Self {
        Self {
            is_author: head.author_id == viewer,
            author_id: head.author_id,
            id: head.id,
            name: head.name,
            revision: head.revision.to_string(),
            status: head.status.as_str().to_owned(),
            title: head.title,
            description: head.description,
            record_count: count,
            created_at: head.created_at.to_rfc3339(),
            updated_at: head.updated_at.to_rfc3339(),
        }
    }
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchPage {
    pub items: Vec<BranchSummary>,
    pub next_page: Option<u32>,
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchReviewItem {
    pub revision: String,
    pub actor_id: String,
    pub action: String,
    pub message: Option<String>,
    pub created_at: String,
}

impl From<BranchReview> for BranchReviewItem {
    fn from(event: BranchReview) -> Self {
        Self {
            revision: event.revision.to_string(),
            actor_id: event.actor_id,
            action: event.action,
            message: event.message,
            created_at: event.created_at.to_rfc3339(),
        }
    }
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchField {
    pub property_id: String,
    pub key: String,
    pub label: String,
    pub type_key: String,
    pub relation_database_id: Option<String>,
    pub base: Option<Value>,
    pub main: Option<Value>,
    pub proposed: Option<Value>,
    pub changed: bool,
    pub conflict: bool,
    pub editable: bool,
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchRecordDetail {
    pub repo: String,
    pub repo_id: String,
    pub repo_name: String,
    pub database_id: String,
    pub data_id: String,
    pub base_version: Option<String>,
    pub main_version: Option<String>,
    pub merged_version: Option<String>,
    pub name: String,
    pub base_name: Option<String>,
    pub main_name: Option<String>,
    pub name_changed: bool,
    pub name_conflict: bool,
    pub fields: Vec<BranchField>,
    pub issue: Option<String>,
}

impl BranchRecordDetail {
    pub(super) fn conflicted(&self) -> bool {
        self.issue.is_some()
            || self.name_conflict
            || self.fields.iter().any(|f| f.conflict)
    }

    pub(super) fn changed(&self) -> bool {
        self.name_changed || self.fields.iter().any(|f| f.changed)
    }
}

#[derive(Serialize, JsonSchema, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchDetail {
    pub branch: BranchSummary,
    pub records: Vec<BranchRecordDetail>,
    pub reviews: Vec<BranchReviewItem>,
    pub has_changes: bool,
    pub has_conflicts: bool,
    /// Only names visible to this viewer, grouped by target database ID.
    pub relation_names: BTreeMap<String, BTreeMap<String, String>>,
}
