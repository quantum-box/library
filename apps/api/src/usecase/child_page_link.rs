use database_manager::{
    domain::{
        Data, DataId, Property, PropertyDataValue, PropertyType,
        PropertyValueCommand, RecordMutationDecision, RecordOperationId,
    },
    usecase::{
        FindAllPropertiesInputData, GetDataInputData, PatchRecordInputData,
    },
};
use serde_json::{json, Value};
use tachyon_sdk::auth::{ExecutorAction, MultiTenancyAction};
use value_object::TenantId;

/// Return the first parent selected by the same priority as the Library data tree.
pub(crate) fn parent_data_id(
    data: &Data,
    properties: &[Property],
) -> Option<DataId> {
    let mut parent_properties = properties
        .iter()
        .filter(|property| property.property_type().is_parent())
        .collect::<Vec<_>>();
    parent_properties.sort_by_key(|property| {
        !property.name().eq_ignore_ascii_case("parent")
    });

    parent_properties.iter().find_map(|property| {
        match data
            .get_property_data(property.id())
            .and_then(|property_data| property_data.value())
        {
            Some(PropertyDataValue::Relation(_, ids)) => {
                ids.first().cloned()
            }
            _ => None,
        }
    })
}

/// Add a child-page link to the parent's RichText body without replacing edits
/// made by another writer since the parent was read. The caller must already
/// have been allowed to edit the organization's repository.
pub(crate) struct ChildPageLinkContext<'a> {
    pub(crate) database: &'a database_manager::App,
    pub(crate) executor: &'a dyn ExecutorAction,
    pub(crate) multi_tenancy: &'a dyn MultiTenancyAction,
    pub(crate) tenant_id: &'a TenantId,
    pub(crate) database_id: &'a database_manager::domain::DatabaseId,
    pub(crate) org_username: &'a str,
    pub(crate) repo_username: &'a str,
}

pub(crate) async fn append_child_page_link(
    context: ChildPageLinkContext<'_>,
    parent_id: &DataId,
    child: &Data,
) -> errors::Result<()> {
    let ChildPageLinkContext {
        database,
        executor,
        multi_tenancy,
        tenant_id,
        database_id,
        org_username,
        repo_username,
    } = context;
    // The caller has already been allowed to edit this organization.
    let scope =
        super::authorization_scope_for_org(multi_tenancy, tenant_id)?;
    let editor = super::AuthorizedEditor::new(executor, tenant_id);
    let properties = database
        .find_all_properties()
        .execute(FindAllPropertiesInputData {
            tenant_id: tenant_id.clone(),
            database_id: database_id.clone(),
        })
        .await?;
    let Some(body_property) = properties.iter().find(|property| {
        matches!(property.property_type(), PropertyType::RichText)
    }) else {
        return Ok(());
    };

    let href =
        format!("/{org_username}/{repo_username}/data/{}", child.id());
    for _ in 0..3 {
        let parent = database
            .get_data_usecase()
            .execute(&GetDataInputData {
                executor,
                multi_tenancy,
                tenant_id,
                database_id,
                data_id: parent_id,
            })
            .await?;

        let document = parent
            .get_property_data(body_property.id())
            .and_then(|property_data| property_data.value())
            .and_then(|value| match value {
                PropertyDataValue::RichText(document) => {
                    Some(document.clone())
                }
                _ => None,
            })
            .unwrap_or_else(|| json!([]));
        let document = if document.is_null() {
            json!([])
        } else {
            document
        };
        if contains_child_page_link(&document, &href) {
            return Ok(());
        }
        let child_name = child.name().to_string();
        let Some(updated_document) =
            append_block(document, &href, &child_name)
        else {
            return Ok(());
        };

        let operation_id = RecordOperationId::default();
        let decision = database
            .patch_record_usecase()
            .execute(PatchRecordInputData {
                executor: &editor,
                multi_tenancy: &scope,
                tenant_id,
                database_id,
                data_id: parent_id,
                operation_id: &operation_id,
                expected_version: *parent.record_version(),
                name: None,
                properties: vec![database_manager::PropertyDataInputData {
                    property_id: body_property.id().clone(),
                    value: PropertyValueCommand::RichText(updated_document),
                }],
            })
            .await?;

        match decision {
            RecordMutationDecision::Accepted { .. } => return Ok(()),
            RecordMutationDecision::Conflict { .. } => continue,
            RecordMutationDecision::Rejected { code, .. } => {
                return Err(errors::Error::business_logic(format!(
                    "parent child-page update was rejected: {code:?}"
                )));
            }
        }
    }

    Err(errors::Error::conflict(
        "parent page changed repeatedly while adding the child-page link",
    ))
}

fn document_blocks(document: &Value) -> Option<&Vec<Value>> {
    match document {
        Value::Array(blocks) => Some(blocks),
        Value::Object(object) => object.get("blocks")?.as_array(),
        _ => None,
    }
}

fn document_blocks_mut(document: &mut Value) -> Option<&mut Vec<Value>> {
    match document {
        Value::Array(blocks) => Some(blocks),
        Value::Object(object) => object.get_mut("blocks")?.as_array_mut(),
        _ => None,
    }
}

fn contains_child_page_link(document: &Value, href: &str) -> bool {
    document_blocks(document).is_some_and(|blocks| {
        blocks.iter().any(|block| {
            let direct_match = block.get("type").and_then(Value::as_str)
                == Some("paragraph")
                && block
                    .get("props")
                    .and_then(|props| props.get("childPage"))
                    .and_then(Value::as_bool)
                    == Some(true)
                && block
                    .get("content")
                    .and_then(Value::as_array)
                    .is_some_and(|content| {
                        content.iter().any(|inline| {
                            inline.get("type").and_then(Value::as_str)
                                == Some("link")
                                && inline
                                    .get("href")
                                    .and_then(Value::as_str)
                                    == Some(href)
                        })
                    });
            direct_match
                || block.get("children").is_some_and(|children| {
                    contains_child_page_link(children, href)
                })
        })
    })
}

fn append_block(
    mut document: Value,
    href: &str,
    child_name: &str,
) -> Option<Value> {
    let blocks = document_blocks_mut(&mut document)?;
    blocks.push(json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "type": "paragraph",
        "props": { "childPage": true },
        "content": [{
            "type": "link",
            "href": href,
            "content": [{ "type": "text", "text": child_name, "styles": {} }]
        }],
        "children": []
    }));
    Some(document)
}
