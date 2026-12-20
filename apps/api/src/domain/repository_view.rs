//! The shared part of a repository view. In particular this is not a
//! serialized user document: no searches, snapshots, draft ids or cache keys.
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use utoipa::ToSchema;

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryView {
    pub id: String,
    pub revision: u32,
    pub definition: RepositoryViewDefinition,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum RepositoryViewKind {
    Table,
    List,
    Board,
    Timeline,
    Workflow,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepositoryViewDefinition {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: RepositoryViewKind,
    #[serde(default)]
    filters: ViewFilters,
    #[serde(skip_serializing_if = "Option::is_none")]
    sorting: Option<ViewSort>,
    #[serde(default)]
    visible_properties: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    board: Option<ViewBoard>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeline: Option<ViewTimeline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layout: Option<ViewLayout>,
    #[serde(skip_serializing_if = "Option::is_none")]
    canvas: Option<ViewCanvas>,
}

#[derive(Debug, Default, Serialize, Deserialize, ToSchema)]
#[serde(default, deny_unknown_fields)]
struct ViewFilters {
    options: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    assignee: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    labels: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ViewSort {
    id: String,
    desc: bool,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewBoard {
    compact: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_empty: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewTimeline {
    start_field: String,
    scale: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_property_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewLayout {
    order: Vec<String>,
    hidden: Vec<String>,
    widths: BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hierarchy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_updated_at: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sort: Option<ViewSort>,
}

// Node positions and relationships can be shared. The records themselves
// must always be fetched through the reader's repository permissions.
#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewCanvas {
    selected_template_id: String,
    nodes: Vec<ViewNode>,
    edges: Vec<ViewEdge>,
    settings: ViewCanvasSettings,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewNode {
    id: String,
    record_id: String,
    template_id: String,
    position: ViewPosition,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ViewPosition {
    x: f64,
    y: f64,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewEdge {
    id: String,
    source: String,
    target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_handle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_handle: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct ViewCanvasSettings {
    visible_property_ids: Vec<String>,
    relation_property_id: String,
    collapsed_node_ids: Vec<String>,
    overlay_relation_property_ids: Vec<String>,
    hidden_status_option_ids: Vec<String>,
    maintenance: ViewMaintenance,
}

#[derive(Debug, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct ViewMaintenance {
    #[serde(skip_serializing_if = "Option::is_none")]
    status_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replaces_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replaced_option_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    draft_option_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stale_days: Option<u32>,
}

impl RepositoryViewDefinition {
    pub fn validate(&mut self) -> Result<()> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty()
            || self.name.chars().count() > 255
            || self.name.chars().any(char::is_control)
        {
            return Err(Error::invalid("Invalid repository view name"));
        }
        if self.filters.status.as_deref().is_some_and(|v| {
            !matches!(
                v,
                "backlog"
                    | "todo"
                    | "in_progress"
                    | "in_review"
                    | "done"
                    | "cancelled"
            )
        }) || self.filters.priority.as_deref().is_some_and(|v| {
            !matches!(v, "urgent" | "high" | "medium" | "low" | "none")
        }) {
            return Err(Error::invalid("Invalid view filter"));
        }
        if let Some(layout) = &self.layout {
            if layout.order.iter().collect::<HashSet<_>>().len()
                != layout.order.len()
                || layout.widths.values().any(|w| !(1..=10000).contains(w))
            {
                return Err(Error::invalid("Invalid column arrangement"));
            }
        }
        if let Some(canvas) = &self.canvas {
            let ids =
                canvas.nodes.iter().map(|n| &n.id).collect::<HashSet<_>>();
            if !matches!(self.kind, RepositoryViewKind::Workflow)
                || ids.len() != canvas.nodes.len()
                || canvas.edges.iter().any(|e| {
                    !ids.contains(&e.source) || !ids.contains(&e.target)
                })
            {
                return Err(Error::invalid("Invalid view canvas"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shared_settings_round_trip_without_private_fields() {
        let mut view: RepositoryViewDefinition = serde_json::from_value(json!({
            "type":"list", "name":"  確認待ち  ", "filters":{"options":{"property":"value"}},
            "layout":{"order":["one","two"],"hidden":["two"],"widths":{"one":180},
                "showUpdatedAt":false, "sort":{"id":"name","desc":true}}
        })).unwrap();
        view.validate().unwrap();
        let stored = serde_json::to_value(view).unwrap();
        assert_eq!(stored["name"], "確認待ち");
        assert_eq!(stored["filters"]["options"]["property"], "value");
        assert_eq!(stored["layout"]["sort"]["desc"], true);
        assert!(stored["filters"].get("search").is_none());
    }

    #[test]
    fn rejects_private_metadata_searches_snapshots_and_invalid_settings() {
        for bad in [
            json!({"type":"list","name":"A","databaseId":"private"}),
            json!({"type":"list","name":"A","filters":{"search":"private"}}),
            json!({"type":"workflow","name":"A","canvas":{
                "selectedTemplateId":"tree","settings":{},"edges":[],
                "nodes":[{"id":"n","recordId":"r","position":{"x":0,"y":0},
                    "templateId":"tree","recordSnapshot":{"title":"secret"}}]}}),
            json!({"type":"unknown","name":"A"}),
            json!({"type":"list","name":"  "}),
            json!({"type":"board","name":"A","filters":{"status":"other"}}),
            json!({"type":"table","name":"A","layout":{"order":["a","a"],"hidden":[],"widths":{}}}),
        ] {
            if let Ok(mut view) =
                serde_json::from_value::<RepositoryViewDefinition>(bad)
            {
                assert!(view.validate().is_err());
            }
        }
    }
}
