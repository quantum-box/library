use std::collections::HashSet;

use database_manager::domain::{
    DatabaseId, Property, PropertyDefinition, PropertyId, PropertyType,
    TypeRelation,
};
use serde_json::{json, Value};
use value_object::TenantId;

use super::*;
use crate::domain::{RepoId, RichTextTemplate, RichTextTemplateId};

/// Two repositories that point at each other, with every kind of id. All ids
/// are local, so that the fixture can be installed like any manifest.
fn manifest() -> TemplateManifest {
    let status = json!({"items": [
        {"id": "op_1_3_1", "key": "todo", "name": "Todo"},
        {"id": "op_1_3_2", "key": "done", "name": "Done"}]});
    let filters = json!({"options": {}, "labels": []});
    serde_json::from_value(json!({"schemaVersion": 1, "repos": [
        {"id": "db_1", "name": "Issues", "slug": "issues", "description": "Work",
         "properties": [
            {"id": "prop_1_1", "name": "id", "displayName": "ID", "type": "ID", "meta": {"auto_generate": true}},
            {"id": "prop_1_2", "name": "content", "displayName": "Content", "type": "RICH_TEXT", "meta": null},
            {"id": "prop_1_3", "name": "status", "displayName": "Status", "type": "SELECT", "meta": status},
            {"id": "prop_1_4", "name": "cycle", "displayName": "Cycle", "type": "RELATION", "meta": {"database_id": "db_2"}},
            {"id": "prop_1_5", "name": "parent", "displayName": "Parent", "type": "RELATION", "meta": {"database_id": "db_1", "parent": true}},
            {"id": "prop_1_6", "name": "related", "displayName": "Related", "type": "RELATION", "meta": {"database_id": "db_1"}},
            // The client uses `name` for the title column.
            {"id": "prop_1_7", "name": "name", "displayName": "Name", "type": "STRING", "meta": null},
            {"id": "prop_1_8", "name": "budget", "displayName": "Budget", "type": "ROLLUP", "meta": {
                "relation_property_id": "prop_1_4", "target_property_id": "prop_2_5",
                "function": "sum", "decimal": {"precision": 28, "scale": 2}}},
            {"id": "prop_1_9", "name": "assignee", "displayName": "Assignee", "type": "MEMBER", "meta": null},
            {"id": "prop_1_10", "name": "urgent", "displayName": "Urgent", "type": "BOOLEAN", "meta": null},
            {"id": "prop_1_11", "name": "due", "displayName": "Due", "type": "DATE", "meta": null},
            {"id": "prop_1_12", "name": "labels", "displayName": "Labels", "type": "MULTI_SELECT",
             "meta": {"items": [{"id": "op_1_12_1", "key": "bug", "name": "Bug"}]}},
            {"id": "prop_1_13", "name": "place", "displayName": "Place", "type": "LOCATION",
             "meta": {"default_latitude": null, "default_longitude": null}}],
         "views": [
            {"name": "Board", "type": "board",
             "filters": {"options": {"prop_1_3": "op_1_3_1", "prop_1_9": "unassigned", "prop_1_10": "true"}, "labels": []},
             "board": {"compact": false, "groupPropertyId": "prop_1_3"}},
            {"name": "This cycle", "type": "list", "filters": {"options": {}, "labels": [], "status": "todo", "matchAny": true,
              "conditions": [
                {"propertyId": "prop_1_4", "op": "currentPeriod", "startId": "prop_2_3", "endId": "prop_2_4"},
                {"propertyId": "prop_1_12", "op": "is", "values": ["op_1_12_1"]},
                {"propertyId": "prop_1_10", "op": "isNot", "values": ["false"]},
                {"propertyId": "prop_1_9", "op": "me"}]}},
            {"name": "Table", "type": "table", "filters": filters, "sorting": {"id": "title", "desc": true},
             "visibleProperties": ["status", "updatedAt"],
             "layout": {"order": ["name", "prop_1_7", "prop_1_3"], "hidden": ["prop_1_1", "updatedAt"],
                "widths": {"name": 200, "prop_1_3": 100}, "hierarchy": true, "showUpdatedAt": false,
                "sort": {"id": "property:prop_1_11", "desc": true}}},
            {"name": "Timeline", "type": "timeline", "filters": filters,
             "timeline": {"startField": "createdAt", "scale": "week", "startPropertyId": "prop_1_11"}},
            {"name": "Map", "type": "workflow", "filters": filters,
             "canvas": {"selectedTemplateId": "tree", "nodes": [], "edges": [], "settings": {
                "visiblePropertyIds": ["prop_1_3"], "relationPropertyId": "prop_1_6", "collapsedNodeIds": [],
                "overlayRelationPropertyIds": ["prop_1_5"], "hiddenStatusOptionIds": ["op_1_3_2"],
                "maintenance": {"statusPropertyId": "prop_1_3", "replacesPropertyId": "prop_1_6",
                    "replacedOptionIds": ["op_1_3_2"], "draftOptionIds": ["op_1_3_1"], "staleDays": 30}}}}],
         "richTextTemplates": [
            {"name": "Bug report", "richText": [{"type": "heading", "props": {"level": 2},
                "content": [{"type": "text", "text": "Steps", "styles": {}}], "children": []}]}]},
        {"id": "db_2", "name": "Cycles", "slug": "cycles",
         "properties": [
            {"id": "prop_2_1", "name": "id", "displayName": "ID", "type": "ID", "meta": {"auto_generate": true}},
            {"id": "prop_2_2", "name": "issue", "displayName": "Main issue", "type": "RELATION", "meta": {"database_id": "db_1"}},
            {"id": "prop_2_3", "name": "start", "displayName": "Start", "type": "DATE", "meta": null},
            {"id": "prop_2_4", "name": "end", "displayName": "End", "type": "DATE", "meta": null},
            {"id": "prop_2_5", "name": "cost", "displayName": "Cost", "type": "DECIMAL", "meta": {"precision": 28, "scale": 2}},
            {"id": "prop_2_6", "name": "double", "displayName": "Double", "type": "FORMULA", "meta": {
                "expression": {"op": "multiply", "left": {"op": "property", "id": "prop_2_5"}, "right": {"op": "literal", "value": "2"}},
                "decimal": {"precision": 28, "scale": 2}}}],
         "views": [
            {"name": "Progress", "type": "table", "filters": filters,
             "layout": {"order": [], "hidden": [], "widths": {}, "summary": {
                "databaseId": "db_1", "relationId": "prop_1_4", "groupId": "prop_1_3", "completeId": "op_1_3_2"}}}]}]}))
    .unwrap()
}

/// What the use case will do, without a database.
fn install(manifest: &TemplateManifest) -> Vec<SourceRepo> {
    let steps = manifest.plan().unwrap();
    let tenant = TenantId::default();
    let databases: Vec<_> = manifest
        .repos
        .iter()
        .map(|_| DatabaseId::default())
        .collect();
    let mut ids = manifest.allocate_ids(&databases).unwrap();
    let mut properties = vec![vec![]; databases.len()];
    for step in &steps {
        let source = &manifest.repos[step.repo].properties[step.property];
        let property = Property::new_with_display_name(
            &PropertyId::default(),
            &tenant,
            &databases[step.repo],
            &source.name,
            &source.display_name,
            &manifest.remap_property(step, &ids).unwrap(),
            false,
            properties[step.repo].len() as u32,
        );
        manifest.add_created(step, property.id(), &mut ids).unwrap();
        properties[step.repo].push(property);
    }
    manifest
        .repos
        .iter()
        .zip(databases)
        .zip(properties)
        .enumerate()
        .map(|(index, ((repo, database_id), properties))| SourceRepo {
            database_id,
            name: repo.name.clone(),
            description: repo.description.clone(),
            properties,
            views: manifest.remap_views(index, &ids).unwrap(),
            rich_text_templates: repo
                .rich_text_templates
                .iter()
                .map(|body| {
                    RichTextTemplate::new(
                        RichTextTemplateId::default(),
                        RepoId::default(),
                        body.name.clone(),
                        body.rich_text.to_string(),
                    )
                })
                .collect(),
        })
        .collect()
}

fn has_real_id(text: &str) -> bool {
    let words = text
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter_map(|word| word.rsplit_once('_'));
    words.into_iter().any(|(prefix, id)| {
        id.len() == 26
            && [
                "rp", "tn", "us", "data", "src", "rtt", "shr", "db",
                "prop", "op",
            ]
            .iter()
            .any(|known| prefix.ends_with(known))
    })
}

#[test]
fn install_and_export_give_the_same_manifest() {
    let manifest = manifest();
    let installed = install(&manifest);
    let views = serde_json::to_string(&installed[0].views).unwrap();
    assert!(has_real_id(&views));
    assert!(!views.contains("prop_1_") && !views.contains("op_1_"));

    let (exported, warnings) = export_manifest(installed).unwrap();
    assert_eq!(warnings, vec![]);
    assert_eq!(exported, manifest);
    assert!(!has_real_id(&serde_json::to_string(&exported).unwrap()));
}

#[test]
fn the_wire_format_survives_a_round_trip() {
    let manifest = manifest();
    let text = serde_json::to_string(&manifest).unwrap();
    let parsed: TemplateManifest = serde_json::from_str(&text).unwrap();
    assert_eq!(parsed, manifest);
    parsed.plan().unwrap();
}

#[test]
fn properties_keep_their_order_when_another_repository_can_go_first() {
    let manifest = manifest();
    let steps = manifest.plan().unwrap();
    for repo in 0..2 {
        let order: Vec<_> = steps
            .iter()
            .filter(|step| step.repo == repo)
            .map(|step| step.property)
            .collect();
        assert!(order.is_sorted(), "{order:?}");
    }
}

/// Replace a part of the fixture's JSON.
fn with(pointer: &str, value: Value) -> Option<TemplateManifest> {
    let mut json = serde_json::to_value(manifest()).unwrap();
    match json.pointer_mut(pointer) {
        Some(target) => *target = value,
        None => {
            let (parent, key) = pointer.rsplit_once('/').unwrap();
            json.pointer_mut(parent).unwrap()[key] = value;
        }
    }
    serde_json::from_value(json).ok()
}

fn property(id: &str, name: &str, typ: &str, meta: Value) -> Value {
    json!({"id": id, "name": name, "displayName": name, "type": typ, "meta": meta})
}

#[test]
fn hostile_manifests_are_rejected_without_a_panic() {
    let ulid = "01hqz0p20x0bkghgzp2ajp7970";
    let rollup = |relation: &str, target: &str| {
        json!({"relation_property_id": relation, "target_property_id": target,
            "function": "sum", "decimal": {"precision": 28, "scale": 2}})
    };
    let formula = |expression: Value| json!({"expression": expression, "decimal": {"precision": 28, "scale": 2}});
    let mut deep = json!({"op": "literal", "value": "1"});
    for _ in 0..40 {
        deep = json!({"op": "round", "value": deep, "scale": 0});
    }
    let many = |count: usize| -> Value {
        (1..=count)
            .map(|n| {
                property(
                    &format!("prop_9_{n}"),
                    &format!("p{n}"),
                    "STRING",
                    Value::Null,
                )
            })
            .collect()
    };
    let options = |count: usize| -> Value {
        json!({"items": (1..=count).map(|n| json!({
            "id": format!("op_1_3_{n}"), "key": format!("key{n}"), "name": "x"})).collect::<Vec<_>>()})
    };
    let body =
        |rich_text: Value| json!([{"name": "Body", "richText": rich_text}]);
    let view = |extra: Value| {
        let mut view = json!({"name": "View", "type": "table"});
        view.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!([view])
    };
    let layout = |extra: Value| {
        let mut layout = json!({"order": [], "hidden": [], "widths": {}});
        layout
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        view(json!({"layout": layout}))
    };
    let filters = |filters: Value| view(json!({"filters": filters}));
    let props = "/repos/0/properties";
    let views = "/repos/0/views";

    let cases = [
        ("/schemaVersion", json!(2)),
        ("/repos", json!([])),
        ("/databaseId", json!("db_1")),
        ("/repos/0/isPublic", json!(true)),
        // Ids
        ("/repos/0/id", json!(format!("db_{ulid}"))),
        ("/repos/0/id", json!("prop_1")),
        ("/repos/0/id", json!("db_1_")),
        ("/repos/0/id", json!("db_１")),
        ("/repos/0/id", json!("db_2")),
        ("/repos/0/properties/0/id", json!("zz_1_1")),
        ("/repos/0/properties/0/id", json!("")),
        ("/repos/0/properties/0/id", json!(format!("prop_{ulid}"))),
        ("/repos/0/properties/0/id", json!("prop_1_2")),
        (
            "/repos/0/properties/2/meta/items/0/id",
            json!(format!("op_{ulid}")),
        ),
        ("/repos/0/properties/2/meta/items/0/id", json!("op_1_12_1")),
        ("/repos/0/properties/2/meta/items/0/id", json!("OP_1_3_1")),
        ("/repos/0/properties/3/meta/database_id", json!("db_9")),
        ("/repos/0/properties/3/meta/database_id", json!("nonsense")),
        (
            "/repos/0/properties/3/meta/database_id",
            json!(format!("db_{ulid}")),
        ),
        // Names
        ("/repos/0/name", json!(" ")),
        ("/repos/0/slug", json!("ab")),
        ("/repos/0/slug", json!("a b c")),
        ("/repos/0/slug", json!("CYCLES")),
        ("/repos/0/description", json!("")),
        ("/repos/0/description", json!("x".repeat(65_536))),
        ("/repos/0/properties/6/name", json!("ext_github")),
        ("/repos/0/properties/6/name", json!("1st")),
        ("/repos/0/properties/6/name", json!("STATUS")),
        ("/repos/0/properties/6/displayName", json!("")),
        ("/repos/0/properties/2/meta/items/0/key", json!("ab")),
        ("/repos/0/properties/2/meta/items/0/key", json!("done")),
        ("/repos/0/properties/2/meta/items/0/name", json!("")),
        (
            "/repos/0/properties/2/meta/items/0/name",
            json!("x".repeat(192)),
        ),
        // Types
        ("/repos/0/properties/6/type", json!("UNKNOWN")),
        ("/repos/0/properties/6/type", json!("string")),
        ("/repos/0/properties/6/type", json!("ID")),
        ("/repos/0/properties/6/meta", json!({"note": "secret"})),
        ("/repos/0/properties/2/meta/note", json!("secret")),
        ("/repos/0/properties/2/meta/items/0/note", json!("secret")),
        ("/repos/0/properties/3/meta/note", json!("secret")),
        ("/repos/0/properties/12/meta/default_latitude", json!(35.5)),
        ("/repos/1/properties/1/meta/parent", json!(true)),
        ("/repos/1/properties/4/meta/precision", json!(99)),
        // Computed properties
        ("/repos/0/properties/7/meta", rollup("prop_1_4", "prop_9_9")),
        ("/repos/0/properties/7/meta", rollup("prop_1_3", "prop_2_5")),
        ("/repos/0/properties/7/meta", rollup("prop_1_4", "prop_2_3")),
        // The target is not in the related repository.
        ("/repos/0/properties/7/meta", rollup("prop_1_6", "prop_2_5")),
        ("/repos/0/properties/7/meta", rollup("db_1", "op_1_3_1")),
        (
            "/repos/1/properties/5/meta",
            formula(json!({"op": "property", "id": "prop_2_6"})),
        ),
        (
            "/repos/1/properties/5/meta",
            formula(json!({"op": "property", "id": "prop_1_8"})),
        ),
        ("/repos/1/properties/5/meta", formula(deep)),
        // Caps
        (props, many(52)),
        ("/repos/0/properties/2/meta", options(201)),
        ("/repos/0/views", {
            let one = view(json!({}));
            vec![one[0].clone(); 21].into()
        }),
        (
            "/repos/0/richTextTemplates",
            (0..21)
                .map(|n| json!({"name": n.to_string(), "richText": []}))
                .collect(),
        ),
        (
            "/repos/0/richTextTemplates",
            body(
                json!([{"type": "paragraph", "content": "x".repeat(MAX_MANIFEST_BYTES)}]),
            ),
        ),
        // Views
        (views, view(json!({"name": " "}))),
        (views, view(json!({"databaseId": "db_1"}))),
        (
            views,
            view(json!({"sorting": {"id": "secret", "desc": true}})),
        ),
        (views, view(json!({"visibleProperties": ["secret"]}))),
        (
            views,
            view(
                json!({"timeline": {"startField": "secret", "scale": "day"}}),
            ),
        ),
        (
            views,
            view(
                json!({"timeline": {"startField": "createdAt", "scale": "secret"}}),
            ),
        ),
        (
            views,
            view(
                json!({"timeline": {"startField": "createdAt", "scale": "day", "startPropertyId": "prop_1_3"}}),
            ),
        ),
        (
            views,
            view(
                json!({"timeline": {"startField": "createdAt", "scale": "day", "endPropertyId": "prop_1_11"}}),
            ),
        ),
        (
            views,
            view(
                json!({"board": {"compact": true, "groupPropertyId": "prop_1_4"}}),
            ),
        ),
        (
            views,
            view(
                json!({"board": {"compact": true, "groupPropertyId": format!("prop_{ulid}")}}),
            ),
        ),
        (views, layout(json!({"order": [format!("prop_{ulid}")]}))),
        (views, layout(json!({"order": ["prop_1_1", "prop_1_1"]}))),
        (views, layout(json!({"hidden": ["prop_2_1"]}))),
        (views, layout(json!({"widths": {"secret": 100}}))),
        (views, layout(json!({"widths": {"name": 0}}))),
        (
            views,
            layout(json!({"sort": {"id": "prop_1_3", "desc": true}})),
        ),
        (
            views,
            layout(
                json!({"summary": {"databaseId": "db_2", "relationId": "prop_1_4"}}),
            ),
        ),
        (
            views,
            layout(
                json!({"summary": {"databaseId": "db_2", "relationId": "prop_2_2", "completeId": "op_1_3_1"}}),
            ),
        ),
        (
            views,
            layout(
                json!({"summary": {"databaseId": "db_2", "relationId": "prop_2_2", "groupId": "prop_1_3"}}),
            ),
        ),
        (views, filters(json!({"assignee": "Aki"}))),
        (views, filters(json!({"project": "Secret"}))),
        (views, filters(json!({"labels": ["Secret"]}))),
        (views, filters(json!({"status": "secret"}))),
        (views, filters(json!({"search": "secret"}))),
        (
            views,
            filters(json!({"options": {"prop_1_9": format!("us_{ulid}")}})),
        ),
        (
            views,
            filters(json!({"options": {"prop_1_3": "op_1_12_1"}})),
        ),
        (
            views,
            filters(
                json!({"conditions": [{"propertyId": "prop_1_9", "op": "is", "values": [format!("us_{ulid}")]}]}),
            ),
        ),
        (
            views,
            filters(
                json!({"conditions": [{"propertyId": "prop_1_4", "op": "is", "values": [format!("data_{ulid}")]}]}),
            ),
        ),
        (
            views,
            filters(
                json!({"conditions": [{"propertyId": "prop_1_4", "op": "currentPeriod", "startId": "prop_1_11", "endId": "prop_2_4"}]}),
            ),
        ),
        (
            views,
            filters(
                json!({"conditions": [{"propertyId": "prop_1_11", "op": "currentPeriod", "startId": "prop_2_3", "endId": "prop_2_4"}]}),
            ),
        ),
        (
            views,
            filters(
                json!({"conditions": [{"propertyId": "prop_1_11", "op": "secret"}]}),
            ),
        ),
        (
            "/repos/0/views/4/canvas/nodes",
            json!([{"id": "n", "recordId": "data_1", "templateId": "tree", "position": {"x": 0.0, "y": 0.0}}]),
        ),
        (
            "/repos/0/views/4/canvas/selectedTemplateId",
            json!("secret"),
        ),
        (
            "/repos/0/views/4/canvas/settings/collapsedNodeIds",
            json!(["n"]),
        ),
        // Bodies
        ("/repos/0/richTextTemplates/0/name", json!("")),
        ("/repos/0/richTextTemplates/0/name", json!(" padded")),
        ("/repos/0/richTextTemplates/0/richText", json!("text")),
        (
            "/repos/0/richTextTemplates/0/richText",
            json!([{"type": "image"}]),
        ),
        (
            "/repos/0/richTextTemplates/0/richText",
            json!([{"type": "paragraph", "id": "secret"}]),
        ),
        (
            "/repos/0/richTextTemplates/0/richText",
            json!([{"type": "paragraph", "content": [
                {"type": "link", "href": "javascript:alert(1)", "content": []}]}]),
        ),
    ];
    let mut wrong = vec![];
    for (pointer, value) in cases {
        let label = format!("{pointer} = {value:.200}");
        // Unknown fields already fail to parse.
        let Some(manifest) = with(pointer, value) else {
            continue;
        };
        match manifest.plan() {
            Err(error)
                if error.is_bad_request()
                    && error.to_string().contains("Invalid template") => {}
            result => wrong.push((label, result.map(|_| "accepted"))),
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn the_caps_themselves_are_allowed() {
    let repo = |n: usize, count: usize| {
        json!({"id": format!("db_{n}"), "name": "Repo", "slug": format!("repo-{n}"),
            "properties": (1..=count).map(|p| property(
                &format!("prop_{n}_{p}"), &format!("p{p}"), "STRING", Value::Null)).collect::<Vec<_>>()})
    };
    let plan = |repos: Vec<Value>| {
        serde_json::from_value::<TemplateManifest>(
            json!({"schemaVersion": 1, "repos": repos}),
        )
        .unwrap()
        .plan()
    };
    assert_eq!(
        plan(vec![repo(1, 51), repo(2, 51), repo(3, 48)])
            .unwrap()
            .len(),
        150
    );
    plan(vec![repo(1, 51), repo(2, 51), repo(3, 49)]).unwrap_err();
    plan((1..=10).map(|n| repo(n, 1)).collect()).unwrap();
    plan((1..=11).map(|n| repo(n, 1)).collect()).unwrap_err();
}

fn codes(
    warnings: &[TemplateWarning],
) -> Vec<(TemplateWarningCode, &str, Option<&str>)> {
    warnings
        .iter()
        .map(|w| (w.code, w.item.as_str(), w.setting.as_deref()))
        .collect()
}

#[test]
fn leaving_a_repository_out_drops_everything_that_needs_it() {
    use TemplateWarningCode as Code;
    let mut sources = install(&manifest());
    let cycles = sources.pop().unwrap().database_id.to_string();

    let (exported, warnings) = export_manifest(sources).unwrap();
    assert_eq!(
        codes(&warnings),
        [
            (Code::RelationOutside, "Cycle", None),
            // The rollup sums a property of the missing repository.
            (Code::ComputedInputMissing, "Budget", None),
            (Code::ViewSettingDropped, "This cycle", Some("filters")),
        ]
    );
    assert_eq!(
        warnings[0].related_database_id.as_deref(),
        Some(cycles.as_str())
    );
    assert_eq!(exported.repos[0].properties.len(), 11);
    assert!(!has_real_id(&serde_json::to_string(&exported).unwrap()));

    let mut sources = install(&manifest());
    let (exported, warnings) =
        export_manifest(vec![sources.pop().unwrap()]).unwrap();
    assert_eq!(
        codes(&warnings),
        [
            (Code::RelationOutside, "Main issue", None),
            (Code::ViewSettingDropped, "Progress", Some("summary")),
        ]
    );
    // The formula only needs its own repository.
    assert_eq!(exported.repos[0].properties.last().unwrap().typ, "FORMULA");
}

#[test]
fn private_content_of_a_source_stays_behind() {
    use TemplateWarningCode as Code;
    let tenant = TenantId::default();
    let mut sources = install(&manifest());
    let issues = &mut sources[0];
    let add = |name: &str, typ: PropertyType| {
        Property::with_display_name_and_meta_json(
            &PropertyId::default(),
            &tenant,
            &issues.database_id,
            name,
            name,
            &typ,
            false,
            40,
            Some(r#"{"token":"private-meta"}"#.into()),
        )
    };
    let github = add("ext_github", PropertyType::String);
    let place = PropertyType::from_meta(
        "LOCATION",
        json!({"default_latitude": 35.6812, "default_longitude": 139.7671}),
    )
    .unwrap();
    let place = add("office", place);
    let field = |name: &str| {
        issues
            .properties
            .iter()
            .find(|p| p.name() == name)
            .unwrap()
            .id()
            .to_string()
    };
    let (assignee, related, urgent) =
        (field("assignee"), field("related"), field("urgent"));
    let member = "us_01hqz0p20x0bkghgzp2ajp7970";
    let record = "data_01hqz0p20x0bkghgzp2ajp7970";
    let view = serde_json::from_value(json!({"name": "Map", "type": "workflow",
        "filters": {"assignee": "Private Member", "project": "private-repo", "labels": ["private-label"],
            "options": {&assignee: member},
            "conditions": [
                {"propertyId": &assignee, "op": "is", "values": [member]},
                {"propertyId": &related, "op": "isNot", "values": [record]},
                {"propertyId": &urgent, "op": "is", "values": ["true"]}]},
        "sorting": {"id": "private-sort", "desc": true},
        "visibleProperties": ["private-column", "status"],
        "layout": {"order": ["prop_01hqz0p20x0bkghgzp2ajp7970"], "hidden": [], "widths": {}},
        "canvas": {"selectedTemplateId": "tree", "edges": [], "settings": {"collapsedNodeIds": ["n"]},
            "nodes": [{"id": "n", "recordId": record, "templateId": "tree", "position": {"x": 1.0, "y": 2.0}}]}}))
    .unwrap();
    issues.properties.extend([github, place]);
    issues.views = vec![view];
    issues.rich_text_templates = vec![
        RichTextTemplate::new(
            RichTextTemplateId::default(),
            RepoId::default(),
            "Body".into(),
            json!([{"id": "private-block", "type": "paragraph", "props": {"childPage": true}, "content": [
                {"type": "userMention", "props": {"userId": member, "name": "Private Member"}},
                {"type": "link", "href": format!("/acme/private-repo/data/{record}"), "content": "Page"}]}])
            .to_string(),
        ),
        RichTextTemplate::new(
            RichTextTemplateId::default(),
            RepoId::default(),
            "Broken".into(),
            "not json".into(),
        ),
    ];

    let (exported, warnings) = export_manifest(sources).unwrap();
    assert_eq!(
        codes(&warnings),
        [
            (Code::IntegrationProperty, "ext_github", None),
            (Code::DefaultLocationCleared, "office", None),
            (Code::ViewSettingDropped, "Map", Some("filters")),
            (Code::ViewSettingDropped, "Map", Some("canvas")),
            (Code::BodyChanged, "Body", None),
            (Code::BodyDropped, "Broken", None),
        ]
    );
    let text = serde_json::to_string(&exported).unwrap();
    assert!(!has_real_id(&text), "{text}");
    for private in ["rivate", "ext_", "35.6812", "139.7671"] {
        assert!(!text.contains(private), "{private}: {text}");
    }
    let view = serde_json::to_value(&exported.repos[0].views[0]).unwrap();
    assert_eq!(
        view["filters"],
        json!({"options": {}, "labels": [], "conditions": [
            {"propertyId": "prop_1_10", "op": "is", "values": ["true"]}]})
    );
    assert_eq!(view["visibleProperties"], json!(["status"]));
}

#[test]
fn keys_from_before_the_current_rules_are_replaced() {
    let tenant = TenantId::default();
    let database = DatabaseId::default();
    let property = |name: &str, label: &str| {
        Property::new_with_display_name(
            &PropertyId::default(),
            &tenant,
            &database,
            name,
            label,
            &PropertyType::String,
            false,
            0,
        )
    };
    let status = property("ステータス", "ステータス");
    let view =
        serde_json::from_value(json!({"name": "View", "type": "table",
        "layout": {"order": [status.id()], "hidden": [], "widths": {}}}))
        .unwrap();
    let source = SourceRepo {
        database_id: database.clone(),
        name: "Tasks".into(),
        description: None,
        properties: vec![
            status,
            property("Due date", "Due date"),
            property("due_date", "Deadline"),
            property("担当", "Owner"),
            property("ext owner", "Ext owner"),
            property("Property", "Property"),
            property("DUE_DATE", "Copy"),
        ],
        views: vec![view],
        rich_text_templates: vec![],
    };
    let (exported, warnings) = export_manifest(vec![source]).unwrap();
    assert_eq!(warnings, vec![]);
    let repo = &exported.repos[0];
    let names: Vec<_> = repo
        .properties
        .iter()
        .map(|p| (p.name.as_str(), p.display_name.as_str()))
        .collect();
    assert_eq!(
        names,
        [
            ("property_2", "ステータス"),
            ("Due_date_2", "Due date"),
            ("due_date", "Deadline"),
            ("Owner", "Owner"),
            ("property_Ext_owner", "Ext owner"),
            ("Property", "Property"),
            ("Copy", "Copy"),
        ]
    );
    let view = serde_json::to_value(&repo.views[0]).unwrap();
    assert_eq!(view["layout"]["order"], json!(["prop_1_1"]));
}

#[test]
fn an_unset_maintenance_setting_is_not_reported_as_lost() {
    let mut sources = install(&manifest());
    sources[0].views = vec![serde_json::from_value(json!({
        "name": "Map", "type": "workflow",
        "canvas": {"selectedTemplateId": "tree", "nodes": [], "edges": [], "settings": {
            "relationPropertyId": "",
            "maintenance": {"statusPropertyId": "", "replacesPropertyId": "", "staleDays": 30}}}}))
    .unwrap()];
    let (exported, warnings) = export_manifest(sources).unwrap();
    assert_eq!(warnings, vec![]);
    let view = serde_json::to_value(&exported.repos[0].views[0]).unwrap();
    assert_eq!(
        view["canvas"]["settings"]["maintenance"],
        json!({"staleDays": 30})
    );
}

#[test]
fn suggested_slugs_are_valid_and_unique() {
    let slugs = |names: &[&str]| {
        let sources = names
            .iter()
            .map(|name| SourceRepo {
                database_id: DatabaseId::default(),
                name: name.to_string(),
                description: Some(" ".into()),
                properties: vec![],
                views: vec![],
                rich_text_templates: vec![],
            })
            .collect();
        let (manifest, _) = export_manifest(sources).unwrap();
        manifest
            .repos
            .into_iter()
            .map(|repo| repo.slug)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        slugs(&["Bug  Reports!", "bug-reports", "課題", "A", "QA 会議"]),
        ["bug-reports", "bug-reports-2", "repo-3", "repo-4", "repo-5"]
    );
    let long = "word ".repeat(30);
    assert_eq!(slugs(&[&long, &long]).len(), 2);
}

#[test]
fn a_source_cannot_be_selected_twice() {
    let mut sources = install(&manifest());
    let again = sources[0].clone();
    sources.push(again);
    assert!(export_manifest(sources).unwrap_err().is_bad_request());
    assert!(export_manifest(vec![]).unwrap_err().is_bad_request());
}

#[test]
fn ids_of_the_wrong_kind_are_not_mapped() {
    let database = DatabaseId::default();
    let mut ids = Ids::default();
    ids.add_property(
        "db_1",
        "prop_1_1",
        &PropertyType::String,
        &PropertyId::default(),
    )
    .unwrap();
    let relation = PropertyType::Relation(TypeRelation::new(database));
    assert!(remap_type(&relation, &ids).is_err());
    assert!(ids
        .add_property(
            "db_1",
            "prop_1_1",
            &PropertyType::String,
            &PropertyId::default()
        )
        .is_err());
}

/// The shape of a template without its words.
fn structure(value: &Value) -> Value {
    match value {
        Value::Object(map) => map
            .iter()
            .filter(|(key, _)| *key != "text")
            .map(|(key, value)| {
                let label = matches!(
                    key.as_str(),
                    "name" | "displayName" | "description"
                );
                let api_key = map.contains_key("displayName");
                let value = if label && !(key == "name" && api_key) {
                    Value::Null
                } else {
                    structure(value)
                };
                (key.clone(), value)
            })
            .collect(),
        Value::Array(items) => items.iter().map(structure).collect(),
        value => value.clone(),
    }
}

#[test]
fn every_builtin_template_can_be_installed_and_published_again() {
    let ja: Vec<_> = builtin_templates(TemplateLanguage::Ja).collect();
    let en: Vec<_> = builtin_templates(TemplateLanguage::En).collect();
    assert_eq!((ja.len(), en.len()), (3, 3));
    let mut seen = HashSet::new();
    for (ja, en) in ja.into_iter().zip(en) {
        let slug = ja.id.strip_suffix("-ja").unwrap();
        assert_eq!(en.id.strip_suffix("-en"), Some(slug));
        assert_eq!((ja.category, ja.revision), (en.category, en.revision));
        let json = |t: &BuiltinTemplate| {
            structure(&serde_json::to_value(&t.manifest).unwrap())
        };
        assert_eq!(json(ja), json(en), "{slug}");
        for template in [ja, en] {
            assert!(seen.insert(&template.id));
            assert!(!template.id.starts_with("tpl_"));
            assert_eq!(
                builtin_template(&template.id).unwrap().title,
                template.title
            );
            let installed = install(&template.manifest);
            for repo in &installed {
                let names: Vec<_> =
                    repo.properties.iter().map(|p| p.name()).collect();
                assert_eq!(names[..2], ["id", "content"]);
                assert!(!repo.views.is_empty());
            }
            let (exported, warnings) = export_manifest(installed).unwrap();
            assert_eq!(warnings, vec![], "{}", template.id);
            for (exported, original) in
                exported.repos.iter().zip(&template.manifest.repos)
            {
                assert_eq!(exported.properties, original.properties);
                assert_eq!(exported.views, original.views);
                assert_eq!(
                    exported.rich_text_templates,
                    original.rich_text_templates
                );
            }
        }
    }
    assert!(builtin_template("unknown").is_none());
}

#[test]
fn languages_fall_back_to_english() {
    for (tag, language) in [
        ("ja", TemplateLanguage::Ja),
        ("JA-jp", TemplateLanguage::Ja),
        ("en-US", TemplateLanguage::En),
        ("jav", TemplateLanguage::En),
        ("", TemplateLanguage::En),
    ] {
        assert_eq!(TemplateLanguage::from_tag(tag), language, "{tag}");
    }
}

#[test]
fn categories_use_the_same_names_everywhere() {
    for name in [
        "project",
        "sales",
        "meetings",
        "knowledge",
        "operations",
        "other",
    ] {
        let category: TemplateCategory = name.parse().unwrap();
        assert_eq!(category.to_string(), name);
        assert_eq!(json!(category), json!(name));
    }
    assert!("secret".parse::<TemplateCategory>().is_err());
}

#[test]
fn definitions_are_known_to_the_property_kernel() {
    // `plan` relies on this projection for rollup targets.
    let source = install(&manifest()).remove(0);
    for property in &source.properties {
        let definition = PropertyDefinition::from_property(property);
        assert_eq!(definition.to_property().unwrap().id(), property.id());
    }
}
