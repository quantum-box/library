//! Repository templates: a frozen copy of the structure of one or more
//! repositories, with every id replaced by a local one.
//!
//! - publishing: [`export_manifest`] turns source repositories into a
//!   manifest and a list of what was left out
//! - checking: [`TemplateManifest::plan`] accepts or rejects any manifest,
//!   and gives the order in which its properties can be created
//! - installing: [`TemplateManifest::allocate_ids`], then
//!   [`TemplateManifest::remap_property`] and [`TemplateManifest::add_created`]
//!   for each step, then [`TemplateManifest::remap_views`]
use serde::{Deserialize, Serialize};
use util::macros::*;
use utoipa::ToSchema;

use super::repository_view::RepositoryViewDefinition;

mod builtin;
mod export;
mod plan;
mod remap;
mod rich_text;
#[cfg(test)]
mod tests;

pub use builtin::*;
pub use export::*;
pub use plan::*;
pub use remap::*;
pub use rich_text::*;

def_id!(RepoTemplateId, "tpl_");

pub const TEMPLATE_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateManifest {
    pub schema_version: u32,
    pub repos: Vec<TemplateRepo>,
}

/// A repository and its database.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateRepo {
    /// `db_1`. Also what a relation to this repository names.
    pub id: String,
    pub name: String,
    pub slug: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub properties: Vec<TemplateProperty>,
    #[serde(default)]
    pub views: Vec<RepositoryViewDefinition>,
    #[serde(default)]
    pub rich_text_templates: Vec<TemplateBody>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateProperty {
    /// `prop_1_3`
    pub id: String,
    /// The API key.
    pub name: String,
    pub display_name: String,
    /// `SELECT`, `RELATION`, ...
    #[serde(rename = "type")]
    pub typ: String,
    /// The configuration of the type, in the encoding of the property API.
    #[serde(default)]
    pub meta: serde_json::Value,
}

/// A starting document for new records.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateBody {
    pub name: String,
    pub rich_text: serde_json::Value,
}

#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    ToSchema,
    strum::Display,
    strum::EnumString,
)]
#[serde(rename_all = "snake_case")]
#[strum(serialize_all = "snake_case")]
pub enum TemplateCategory {
    Project,
    Sales,
    Meetings,
    Knowledge,
    Operations,
    Other,
}
