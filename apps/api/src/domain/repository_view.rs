//! The shared part of a repository view. In particular this is not a
//! serialized user document: no searches, snapshots, draft ids or cache keys.
use super::repo_template::{IdKind, Ids};
use database_manager::domain::PropertyKind;
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use utoipa::ToSchema;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryView {
    pub id: String,
    pub revision: u32,
    pub definition: RepositoryViewDefinition,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum RepositoryViewKind {
    Table,
    List,
    Board,
    Timeline,
    Workflow,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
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

#[derive(
    Clone, Debug, PartialEq, Default, Serialize, Deserialize, ToSchema,
)]
#[serde(default, deny_unknown_fields)]
struct ViewFilters {
    options: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    conditions: Vec<ViewCondition>,
    #[serde(
        rename = "matchAny",
        skip_serializing_if = "std::ops::Not::not"
    )]
    match_any: bool,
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

/// A saved rule holds only references and operators. Today's date, the
/// reader and the matching period records are resolved afresh at read time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewCondition {
    pub property_id: String,
    pub op: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_id: Option<String>,
}

impl ViewCondition {
    pub fn is_period(&self) -> bool {
        matches!(self.op.as_str(), "currentPeriod" | "nextPeriod")
    }

    pub fn validate_all(rules: &[Self]) -> Result<()> {
        let valid = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && !s.chars().any(char::is_control)
        };
        if rules.len() > 32
            || rules.iter().filter(|c| c.is_period()).count() > 4
        {
            return Err(Error::invalid("Too many view conditions"));
        }
        for rule in rules {
            let values_valid = match rule.op.as_str() {
                "is" | "isNot" => {
                    (1..=64).contains(&rule.values.len())
                        && rule.values.iter().all(|s| valid(s))
                }
                "empty" | "notEmpty" | "me" | "today" | "overdue"
                | "thisWeek" | "nextWeek" | "currentPeriod"
                | "nextPeriod" => rule.values.is_empty(),
                _ => false,
            };
            let period_valid = if rule.is_period() {
                rule.start_id.as_deref().is_some_and(valid)
                    && rule.end_id.as_deref().is_some_and(valid)
            } else {
                rule.start_id.is_none() && rule.end_id.is_none()
            };
            if !valid(&rule.property_id) || !values_valid || !period_valid {
                return Err(Error::invalid("Invalid view condition"));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ViewSort {
    id: String,
    desc: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewBoard {
    compact: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_empty: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewTimeline {
    start_field: String,
    scale: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_property_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_property_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewLayout {
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<SummaryColumn>,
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

/// Only schema references travel with the view. Source names and totals
/// are looked up using the reader's permissions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SummaryColumn {
    database_id: String,
    relation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    complete_id: Option<String>,
}

impl SummaryColumn {
    fn valid(&self) -> bool {
        let valid = |v: &String| {
            !v.is_empty()
                && v.len() <= 128
                && !v.chars().any(char::is_control)
        };
        valid(&self.database_id)
            && valid(&self.relation_id)
            && self.group_id.as_ref().is_none_or(valid)
            && self
                .complete_id
                .as_ref()
                .is_none_or(|id| self.group_id.is_some() && valid(id))
    }
}

// Node positions and relationships can be shared. The records themselves
// must always be fetched through the reader's repository permissions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewCanvas {
    selected_template_id: String,
    nodes: Vec<ViewNode>,
    edges: Vec<ViewEdge>,
    settings: ViewCanvasSettings,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewNode {
    id: String,
    record_id: String,
    template_id: String,
    position: ViewPosition,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
struct ViewPosition {
    x: f64,
    y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, ToSchema)]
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

#[derive(
    Clone, Debug, PartialEq, Default, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct ViewCanvasSettings {
    visible_property_ids: Vec<String>,
    relation_property_id: String,
    collapsed_node_ids: Vec<String>,
    overlay_relation_property_ids: Vec<String>,
    hidden_status_option_ids: Vec<String>,
    maintenance: ViewMaintenance,
}

#[derive(
    Clone, Debug, PartialEq, Default, Serialize, Deserialize, ToSchema,
)]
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
        ViewCondition::validate_all(&self.filters.conditions)?;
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
                || layout.summary.as_ref().is_some_and(|s| !s.valid())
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

/// Column keys the client uses next to property ids.
const FIXED_COLUMNS: [&str; 2] = ["name", "updatedAt"];
const FIXED_SORTS: [&str; 3] = ["name", "updatedAt", "createdAt"];
/// The client's `RecordPropertyKey`.
const RECORD_KEYS: [&str; 8] = [
    "identifier",
    "status",
    "priority",
    "title",
    "assignee",
    "labels",
    "project",
    "updatedAt",
];
const START_FIELDS: [&str; 2] = ["createdAt", "updatedAt"];
const TIMELINE_SCALES: [&str; 3] = ["day", "week", "month"];
const CANVAS_TEMPLATES: [&str; 2] = ["business-flow", "tree"];

/// A setting that did not survive [`RepositoryViewDefinition::remap`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewDrop {
    pub setting: &'static str,
    /// Leftovers of deleted columns and the like, which already had no
    /// effect. Not worth telling the publisher about.
    pub quiet: bool,
}

/// The view belongs to `database`; every id is looked up in `ids`.
struct ViewMapper<'a> {
    ids: &'a Ids,
    database: &'a str,
    drops: Vec<ViewDrop>,
}

impl ViewMapper<'_> {
    fn dropped(&mut self, setting: &'static str) {
        self.drops.push(ViewDrop {
            setting,
            quiet: false,
        });
    }

    fn dropped_quietly(&mut self, setting: &'static str) {
        self.drops.push(ViewDrop {
            setting,
            quiet: true,
        });
    }

    fn property_kind(
        &self,
        database: &str,
        id: &str,
    ) -> Option<PropertyKind> {
        match self.ids.get(id)?.kind() {
            IdKind::Property {
                database: owner,
                kind,
                ..
            } if owner == database => Some(*kind),
            _ => None,
        }
    }

    /// A property of `database`, optionally of one type only.
    fn property(
        &self,
        database: &str,
        id: &str,
        kind: Option<PropertyKind>,
    ) -> Option<String> {
        let actual = self.property_kind(database, id)?;
        if kind.is_some_and(|kind| kind != actual) {
            return None;
        }
        self.ids.get(id).map(|mapped| mapped.id().to_owned())
    }

    fn own(&self, id: &str, kind: Option<PropertyKind>) -> Option<String> {
        self.property(self.database, id, kind)
    }

    fn option(&self, property: &str, id: &str) -> Option<String> {
        let mapped = self.ids.get(id)?;
        match mapped.kind() {
            IdKind::Option { property: owner } if owner == property => {
                Some(mapped.id().to_owned())
            }
            _ => None,
        }
    }

    fn relation_target(&self, id: &str) -> Option<&str> {
        match self.ids.get(id)?.kind() {
            IdKind::Property { target, .. } => target.as_deref(),
            _ => None,
        }
    }

    /// An option of any property of this view's own repository.
    fn own_option(&self, id: &str) -> Option<String> {
        let IdKind::Option { property } = self.ids.get(id)?.kind() else {
            return None;
        };
        self.property_kind(self.database, property)?;
        self.option(property, id)
    }

    fn optional_property(
        &mut self,
        id: Option<String>,
        kind: PropertyKind,
        setting: &'static str,
    ) -> Option<String> {
        // The client stores an empty string when nothing is chosen.
        let id = id.filter(|id| !id.is_empty())?;
        let mapped = self.own(&id, Some(kind));
        if mapped.is_none() {
            self.dropped(setting);
        }
        mapped
    }

    fn keep_all(
        &mut self,
        ids: Vec<String>,
        setting: &'static str,
        map: impl Fn(&Self, &str) -> Option<String>,
    ) -> Vec<String> {
        ids.iter()
            .filter_map(|id| {
                let mapped = map(self, id);
                if mapped.is_none() {
                    self.dropped_quietly(setting);
                }
                mapped
            })
            .collect()
    }

    fn fixed_or(
        &mut self,
        value: String,
        allowed: &[&str],
        fallback: &str,
        setting: &'static str,
    ) -> String {
        if allowed.contains(&value.as_str()) {
            return value;
        }
        self.dropped_quietly(setting);
        fallback.to_owned()
    }

    fn column(&self, id: &str) -> Option<String> {
        if FIXED_COLUMNS.contains(&id) {
            return Some(id.to_owned());
        }
        self.own(id, None)
    }

    /// Values never include people or records.
    fn filter_value(&self, property: &str, value: &str) -> Option<String> {
        match self.property_kind(self.database, property)? {
            PropertyKind::Select | PropertyKind::MultiSelect => {
                self.option(property, value)
            }
            PropertyKind::Boolean if matches!(value, "true" | "false") => {
                Some(value.to_owned())
            }
            _ => None,
        }
    }

    fn filters(&mut self, filters: ViewFilters) -> ViewFilters {
        let ViewFilters {
            options,
            conditions,
            match_any,
            status,
            priority,
            assignee,
            project,
            labels,
        } = filters;
        let options = options
            .into_iter()
            .filter_map(|(property, value)| {
                let mapped = self.own(&property, None).and_then(|mapped| {
                    let unassigned = value == "unassigned"
                        && self.property_kind(self.database, &property)
                            == Some(PropertyKind::Member);
                    let value = if unassigned {
                        Some(value)
                    } else {
                        self.filter_value(&property, &value)
                    };
                    Some((mapped, value?))
                });
                if mapped.is_none() {
                    self.dropped("filters");
                }
                mapped
            })
            .collect();
        let conditions = conditions
            .into_iter()
            .filter_map(|rule| self.condition(rule))
            .collect();
        // Display names of people, repositories and labels, not ids.
        if assignee.is_some() || project.is_some() || !labels.is_empty() {
            self.dropped("filters");
        }
        ViewFilters {
            options,
            conditions,
            match_any,
            status,
            priority,
            assignee: None,
            project: None,
            labels: vec![],
        }
    }

    fn condition(&mut self, rule: ViewCondition) -> Option<ViewCondition> {
        let period = rule.is_period();
        let ViewCondition {
            property_id,
            op,
            values,
            start_id,
            end_id,
        } = rule;
        let Some(mapped) = self.own(&property_id, None) else {
            self.dropped("filters");
            return None;
        };
        let wanted = values.len();
        let values: Vec<_> = values
            .iter()
            .filter_map(|value| self.filter_value(&property_id, value))
            .collect();
        if values.len() != wanted {
            self.dropped("filters");
            if values.is_empty() {
                return None;
            }
        }
        // Boundaries are Date properties of the related repository.
        let boundary = |id: Option<String>| {
            self.property(
                self.relation_target(&property_id)?,
                id.as_deref()?,
                Some(PropertyKind::Date),
            )
        };
        let bounded = start_id.is_some() || end_id.is_some();
        let (start_id, end_id) = (boundary(start_id), boundary(end_id));
        if (period || bounded) && (start_id.is_none() || end_id.is_none()) {
            self.dropped("filters");
            return None;
        }
        Some(ViewCondition {
            property_id: mapped,
            op,
            values,
            start_id,
            end_id,
        })
    }

    fn timeline(&mut self, timeline: ViewTimeline) -> ViewTimeline {
        let ViewTimeline {
            start_field,
            scale,
            start_property_id,
            end_property_id,
        } = timeline;
        let start_property_id = self.optional_property(
            start_property_id,
            PropertyKind::Date,
            "timeline",
        );
        let mut end_property_id = self.optional_property(
            end_property_id,
            PropertyKind::Date,
            "timeline",
        );
        // The client ignores an end without a start.
        if start_property_id.is_none() && end_property_id.is_some() {
            end_property_id = None;
            self.dropped("timeline");
        }
        ViewTimeline {
            start_field: self.fixed_or(
                start_field,
                &START_FIELDS,
                "createdAt",
                "timeline",
            ),
            scale: self.fixed_or(
                scale,
                &TIMELINE_SCALES,
                "day",
                "timeline",
            ),
            start_property_id,
            end_property_id,
        }
    }

    fn layout(&mut self, layout: ViewLayout) -> ViewLayout {
        let ViewLayout {
            summary,
            order,
            hidden,
            widths,
            hierarchy,
            show_updated_at,
            sort,
        } = layout;
        let summary = summary.and_then(|summary| {
            let mapped = self.summary(summary);
            if mapped.is_none() {
                self.dropped("summary");
            }
            mapped
        });
        let sort = sort.and_then(|ViewSort { id, desc }| {
            let mapped = if FIXED_SORTS.contains(&id.as_str()) {
                Some(id)
            } else {
                id.strip_prefix("property:")
                    .and_then(|id| self.own(id, None))
                    .map(|id| format!("property:{id}"))
            };
            if mapped.is_none() {
                self.dropped("sorting");
            }
            Some(ViewSort { id: mapped?, desc })
        });
        ViewLayout {
            summary,
            order: self.keep_all(order, "columns", Self::column),
            hidden: self.keep_all(hidden, "columns", Self::column),
            widths: widths
                .into_iter()
                .filter_map(|(id, width)| {
                    let mapped = self.column(&id);
                    if mapped.is_none() {
                        self.dropped_quietly("columns");
                    }
                    Some((mapped?, width))
                })
                .collect(),
            hierarchy,
            show_updated_at,
            sort,
        }
    }

    /// All four ids live in the repository whose records are counted.
    fn summary(&self, summary: SummaryColumn) -> Option<SummaryColumn> {
        let SummaryColumn {
            database_id,
            relation_id,
            group_id,
            complete_id,
        } = summary;
        let database = self.ids.get(&database_id)?;
        if !matches!(database.kind(), IdKind::Database)
            || self.relation_target(&relation_id) != Some(self.database)
        {
            return None;
        }
        let complete_id = match (&group_id, complete_id) {
            (_, None) => None,
            (None, Some(_)) => return None,
            (Some(group), Some(id)) => Some(self.option(group, &id)?),
        };
        let group_id = match group_id {
            None => None,
            Some(id) => Some(self.property(
                &database_id,
                &id,
                Some(PropertyKind::Select),
            )?),
        };
        Some(SummaryColumn {
            relation_id: self.property(
                &database_id,
                &relation_id,
                Some(PropertyKind::Relation),
            )?,
            database_id: database.id().to_owned(),
            group_id,
            complete_id,
        })
    }

    /// Nodes are records, so only the settings travel.
    fn canvas(&mut self, canvas: ViewCanvas) -> ViewCanvas {
        let ViewCanvas {
            selected_template_id,
            nodes,
            edges,
            settings,
        } = canvas;
        let ViewCanvasSettings {
            visible_property_ids,
            relation_property_id,
            collapsed_node_ids,
            overlay_relation_property_ids,
            hidden_status_option_ids,
            maintenance,
        } = settings;
        let ViewMaintenance {
            status_property_id,
            replaces_property_id,
            replaced_option_ids,
            draft_option_ids,
            stale_days,
        } = maintenance;
        if !nodes.is_empty() || !edges.is_empty() {
            self.dropped("canvas");
        }
        if !collapsed_node_ids.is_empty() {
            self.dropped_quietly("canvas");
        }
        let relation = Some(PropertyKind::Relation);
        ViewCanvas {
            selected_template_id: self.fixed_or(
                selected_template_id,
                &CANVAS_TEMPLATES,
                "business-flow",
                "canvas",
            ),
            nodes: vec![],
            edges: vec![],
            settings: ViewCanvasSettings {
                visible_property_ids: self.keep_all(
                    visible_property_ids,
                    "canvas",
                    |mapper, id| mapper.own(id, None),
                ),
                relation_property_id: self
                    .optional_property(
                        Some(relation_property_id),
                        PropertyKind::Relation,
                        "canvas",
                    )
                    .unwrap_or_default(),
                collapsed_node_ids: vec![],
                overlay_relation_property_ids: self.keep_all(
                    overlay_relation_property_ids,
                    "canvas",
                    |mapper, id| mapper.own(id, relation),
                ),
                hidden_status_option_ids: self.keep_all(
                    hidden_status_option_ids,
                    "canvas",
                    Self::own_option,
                ),
                maintenance: ViewMaintenance {
                    status_property_id: self.optional_property(
                        status_property_id,
                        PropertyKind::Select,
                        "canvas",
                    ),
                    replaces_property_id: self.optional_property(
                        replaces_property_id,
                        PropertyKind::Relation,
                        "canvas",
                    ),
                    replaced_option_ids: replaced_option_ids.map(|ids| {
                        self.keep_all(ids, "canvas", Self::own_option)
                    }),
                    draft_option_ids: draft_option_ids.map(|ids| {
                        self.keep_all(ids, "canvas", Self::own_option)
                    }),
                    stale_days,
                },
            },
        }
    }
}

impl RepositoryViewDefinition {
    /// Rewrite every id of a view of `database` for another set of
    /// repositories. Anything that cannot be mapped is left out and
    /// reported. Structs are taken apart without `..` on purpose: a new
    /// field must be given a rule here before it compiles.
    pub fn remap(self, ids: &Ids, database: &str) -> (Self, Vec<ViewDrop>) {
        let Self {
            name,
            kind,
            filters,
            sorting,
            visible_properties,
            board,
            timeline,
            layout,
            canvas,
        } = self;
        let mut mapper = ViewMapper {
            ids,
            database,
            drops: vec![],
        };
        let known = |id: &str| RECORD_KEYS.contains(&id);
        let view = Self {
            name,
            kind,
            filters: mapper.filters(filters),
            sorting: sorting.and_then(|ViewSort { id, desc }| {
                if !known(&id) {
                    mapper.dropped_quietly("sorting");
                    return None;
                }
                Some(ViewSort { id, desc })
            }),
            visible_properties: mapper.keep_all(
                visible_properties,
                "visibleProperties",
                |_, id| known(id).then(|| id.to_owned()),
            ),
            board: board.map(
                |ViewBoard {
                     compact,
                     group_property_id,
                     show_empty,
                 }| ViewBoard {
                    compact,
                    group_property_id: mapper.optional_property(
                        group_property_id,
                        PropertyKind::Select,
                        "board",
                    ),
                    show_empty,
                },
            ),
            timeline: timeline.map(|timeline| mapper.timeline(timeline)),
            layout: layout.map(|layout| mapper.layout(layout)),
            canvas: canvas.map(|canvas| mapper.canvas(canvas)),
        };
        (view, mapper.drops)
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
                "showUpdatedAt":false, "sort":{"id":"name","desc":true},
                "summary":{"databaseId":"db","relationId":"related","groupId":"state","completeId":"finished"}}
        })).unwrap();
        view.validate().unwrap();
        let stored = serde_json::to_value(view).unwrap();
        assert_eq!(stored["name"], "確認待ち");
        assert_eq!(stored["filters"]["options"]["property"], "value");
        assert_eq!(stored["layout"]["sort"]["desc"], true);
        assert_eq!(stored["layout"]["summary"]["completeId"], "finished");
        assert!(stored["filters"].get("search").is_none());
    }

    #[test]
    fn shared_rules_store_references_and_never_derived_dates_or_people() {
        let filters = json!({"conditions":[{"propertyId":"a","op":"me"},
            {"propertyId":"b","op":"currentPeriod","startId":"from","endId":"to"},
            {"propertyId":"c","op":"isNot","values":["closed","paused"]}],"matchAny":true});
        let mut view: RepositoryViewDefinition = serde_json::from_value(
            json!({"type":"table","name":"View","filters":filters}),
        )
        .unwrap();
        view.validate().unwrap();
        let saved = serde_json::to_value(view).unwrap();
        assert_eq!(saved["filters"]["conditions"], filters["conditions"]);
        assert_eq!(saved["filters"]["matchAny"], true);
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
            json!({"type":"list","name":"A","filters":{"conditions":[{"op":"me","propertyId":"owner","values":["us_1"]}]}}),
            json!({"type":"list","name":"A","filters":{"conditions":[{"op":"currentPeriod","propertyId":"period","endId":"end"}]}}),
            json!({"type":"list","name":"A","filters":{"conditions":[{"op":"unknown","propertyId":"status"}]}}),
            json!({"type":"list","name":"A","filters":{"conditions":[{"op":"isNot","propertyId":"status","values":[]}]}}),
            json!({"type":"table","name":"A","layout":{"order":[],"hidden":[],"widths":{},"summary":{"databaseId":"x","relationId":"y","records":[{"count":42}]}}}),
            json!({"type":"table","name":"A","layout":{"order":[],"hidden":[],"widths":{},"summary":{"databaseId":"x","relationId":"y","completeId":"z"}}}),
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
