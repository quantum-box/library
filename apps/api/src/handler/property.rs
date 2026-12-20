use std::sync::Arc;

use axum::{
    extract::{Extension, Path as AxumPath},
    Json,
};

use crate::app::LibraryApp;
use crate::handler::library_executor_extractor::LibraryExecutor;
use crate::handler::types::{
    AddPropertyRequest, PropertyResponse, UpdatePropertyRequest,
};
use crate::usecase::{
    AddPropertyInputData, AddPropertyType, DeletePropertyInputData,
    GetPropertiesInputData, GetPropertyInputData, LibraryOrg,
};
use database_manager::domain::{
    DateFormat, Property as DomainProperty, PropertyType, TimeFormat,
    TypeDate, TypeId, TypeRelation,
};

fn property_type_from_request(
    payload: &AddPropertyRequest,
) -> errors::Result<AddPropertyType> {
    if payload.config.is_some()
        && !matches!(
            payload.property_type.as_str(),
            "decimal" | "quantity" | "formula" | "rollup"
        )
    {
        return Err(errors::Error::invalid(
            "config is only supported for numeric property types",
        ));
    }
    if payload.property_type != "id" && payload.auto_generate.is_some() {
        return Err(errors::Error::invalid(
            "auto_generate is only valid for an Id property",
        ));
    }
    if payload.property_type != "relation" && payload.database_id.is_some()
    {
        return Err(errors::Error::invalid(
            "database_id is only valid for a Relation property",
        ));
    }
    if payload.property_type != "date"
        && (payload.include_time.is_some()
            || payload.date_format.is_some()
            || payload.time_format.is_some())
    {
        return Err(errors::Error::invalid(
            "date options are only valid for a Date property",
        ));
    }

    match payload.property_type.as_str() {
        "parent" => return Ok(AddPropertyType::Parent),
        "decimal" | "quantity" | "formula" | "rollup" => {
            let config = payload
                .config
                .clone()
                .unwrap_or_else(|| serde_json::json!({}));
            let typ = PropertyType::from_meta(
                &payload.property_type.to_ascii_uppercase(),
                config,
            )?;
            typ.canonical_config()
                .handler()
                .validate_config(&typ.canonical_config())?;
            Ok(typ)
        }
        "string" => Ok(PropertyType::String),
        "integer" => Ok(PropertyType::Integer),
        "html" => Ok(PropertyType::Html),
        "markdown" => Ok(PropertyType::Markdown),
        "relation" => {
            let database_id = payload
                .database_id
                .as_deref()
                .ok_or_else(|| {
                    errors::Error::invalid(
                        "database_id is required for a Relation property",
                    )
                })?
                .parse()
                .map_err(|_| {
                    errors::Error::invalid("invalid database_id")
                })?;
            Ok(PropertyType::Relation(TypeRelation::new(database_id)))
        }
        "select" => Ok(PropertyType::Select(Default::default())),
        "multi_select" => Ok(PropertyType::MultiSelect(Default::default())),
        "id" => Ok(PropertyType::Id(TypeId::new(
            payload.auto_generate.ok_or_else(|| {
                errors::Error::invalid(
                    "auto_generate is required for an Id property",
                )
            })?,
        ))),
        "location" => Ok(PropertyType::Location(Default::default())),
        "date" => Ok(PropertyType::Date(TypeDate {
            include_time: payload.include_time.unwrap_or(false),
            date_format: payload
                .date_format
                .as_deref()
                .unwrap_or("locale")
                .parse::<DateFormat>()
                .map_err(errors::Error::invalid)?,
            time_format: payload
                .time_format
                .as_deref()
                .unwrap_or("twenty_four_hour")
                .parse::<TimeFormat>()
                .map_err(errors::Error::invalid)?,
        })),
        "image" => Ok(PropertyType::Image),
        "rich_text" => Ok(PropertyType::RichText),
        "boolean" => Ok(PropertyType::Boolean),
        "member" => Ok(PropertyType::Member),
        _ => Err(errors::Error::invalid("Invalid property type")),
    }
    .map(AddPropertyType::Defined)
}

#[utoipa::path(
    get,
    path = "/v1beta/repos/{org}/{repo}/properties",
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username")
    ),
    responses(
        (status = 200, description = "Properties found", body = Vec<PropertyResponse>),
        (status = 404, description = "Repository not found")
    )
)]
#[axum::debug_handler]
pub async fn get_properties(
    AxumPath((org, repo)): AxumPath<(String, String)>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    library_org: LibraryOrg,
) -> errors::Result<Json<Vec<PropertyResponse>>> {
    let input = GetPropertiesInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: org,
        repo_username: repo,
    };

    let properties = library_app.get_properties.execute(input).await?;
    let response: Vec<PropertyResponse> = properties
        .into_iter()
        .map(|property| to_property_response(&property))
        .collect();
    Ok(Json(response))
}

#[utoipa::path(
    post,
    path = "/v1beta/repos/{org}/{repo}/properties",
    request_body = AddPropertyRequest,
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username")
    ),
    responses(
        (status = 201, description = "Property created", body = PropertyResponse),
        (status = 400, description = "Invalid request"),
        (status = 404, description = "Repository not found")
    )
)]
#[axum::debug_handler]
pub async fn add_property(
    executor: LibraryExecutor,
    library_org: LibraryOrg,
    AxumPath((org, repo)): AxumPath<(String, String)>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    Json(payload): Json<AddPropertyRequest>,
) -> errors::Result<Json<PropertyResponse>> {
    let property_type = property_type_from_request(&payload)?;

    let input = AddPropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: org,
        repo_username: repo,
        property_display_name: payload.display_name,
        property_name: payload.name,
        property_type,
    };

    let property = library_app.add_property.execute(input).await?;
    let response = to_property_response(&property);
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rest_relation_requires_an_explicit_database_id() {
        let mut request: AddPropertyRequest = serde_json::from_value(
            serde_json::json!({"name":"owner", "property_type":"relation"}),
        )
        .unwrap();
        assert!(property_type_from_request(&request).is_err());
        let target = database_manager::domain::DatabaseId::default();
        request.database_id = Some(target.to_string());
        assert!(matches!(property_type_from_request(&request).unwrap(),
            AddPropertyType::Defined(PropertyType::Relation(r)) if r.database_id == target && !r.parent
        ));
        request.property_type = "parent".into();
        assert!(property_type_from_request(&request).is_err());
    }

    #[test]
    fn rest_parent_property_derives_its_target_from_the_repository() {
        let property_type =
            property_type_from_request(&AddPropertyRequest {
                database_id: None,
                config: None,
                name: "parent".to_string(),
                display_name: None,
                property_type: "parent".to_string(),
                auto_generate: None,
                include_time: None,
                date_format: None,
                time_format: None,
            })
            .unwrap();
        assert!(matches!(property_type, AddPropertyType::Parent));
        assert!(matches!(
            crate::handler::types::convert_property_value(serde_json::json!({"relation": []})).unwrap(),
            crate::usecase::PropertyDataValueInputData::Relation(ids) if ids.is_empty()
        ));
    }

    #[test]
    fn rest_id_property_preserves_auto_generate() {
        let property_type =
            property_type_from_request(&AddPropertyRequest {
                database_id: None,
                config: None,
                name: "id".to_string(),
                display_name: None,
                property_type: "id".to_string(),
                auto_generate: Some(true),
                include_time: None,
                date_format: None,
                time_format: None,
            })
            .expect("Id must be supported by the REST adapter");

        assert!(matches!(
            property_type,
            AddPropertyType::Defined(PropertyType::Id(TypeId {
                auto_generate: true
            }))
        ));
    }

    #[test]
    fn rest_id_property_requires_auto_generate() {
        let error = property_type_from_request(&AddPropertyRequest {
            database_id: None,
            config: None,
            name: "id".to_string(),
            display_name: None,
            property_type: "id".to_string(),
            auto_generate: None,
            include_time: None,
            date_format: None,
            time_format: None,
        })
        .expect_err("Id metadata must not silently default");

        assert!(error.is_bad_request());
        assert!(error.to_string().contains("auto_generate is required"));
    }

    /// `date` is a first-class property type — the MCP adapter accepts it
    /// and repositories store it — but the REST adapter had no arm for
    /// it, so `POST /properties` answered "Invalid property type".
    #[test]
    fn rest_date_property_is_accepted() {
        let property_type =
            property_type_from_request(&AddPropertyRequest {
                database_id: None,
                config: None,
                name: "published".to_string(),
                display_name: None,
                property_type: "date".to_string(),
                auto_generate: None,
                include_time: None,
                date_format: None,
                time_format: None,
            })
            .expect("Date must be supported by the REST adapter");

        assert!(matches!(
            property_type,
            AddPropertyType::Defined(PropertyType::Date(_))
        ));
    }

    #[test]
    fn rest_non_id_property_rejects_auto_generate() {
        let error = property_type_from_request(&AddPropertyRequest {
            database_id: None,
            config: None,
            name: "title".to_string(),
            display_name: None,
            property_type: "string".to_string(),
            auto_generate: Some(true),
            include_time: None,
            date_format: None,
            time_format: None,
        })
        .expect_err("Id metadata must not leak into other property types");

        assert!(error.is_bad_request());
        assert!(error.to_string().contains("only valid for an Id"));
    }
}

#[utoipa::path(
    get,
    path = "/v1beta/repos/{org}/{repo}/properties/{property_id}",
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username"),
        ("property_id" = String, Path, description = "Property ID")
    ),
    responses(
        (status = 200, description = "Property found", body = PropertyResponse),
        (status = 404, description = "Property not found")
    )
)]
#[axum::debug_handler]
pub async fn get_property(
    AxumPath((org, repo, property_id)): AxumPath<(String, String, String)>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    library_org: LibraryOrg,
) -> errors::Result<Json<PropertyResponse>> {
    let input = GetPropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: org,
        repo_username: repo,
        property_id: property_id.clone(),
    };

    let properties = library_app
        .get_properties
        .execute(GetPropertiesInputData {
            executor: &executor,
            multi_tenancy: &library_org,
            org_username: input.org_username,
            repo_username: input.repo_username,
        })
        .await?;

    let property = properties
        .into_iter()
        .find(|p| *p.id() == input.property_id)
        .ok_or_else(|| errors::Error::not_found("Property not found"))?;

    let response = to_property_response(&property);
    Ok(Json(response))
}

#[utoipa::path(
    delete,
    path = "/v1beta/repos/{org}/{repo}/properties/{property_id}",
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username"),
        ("property_id" = String, Path, description = "Property ID")
    ),
    responses(
        (status = 204, description = "Property deleted"),
        (status = 404, description = "Property not found")
    )
)]
pub async fn delete_property(
    AxumPath((org, repo, property_id)): AxumPath<(String, String, String)>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    executor: LibraryExecutor,
    library_org: LibraryOrg,
) -> errors::Result<()> {
    let input = DeletePropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: org,
        repo_username: repo,
        property_id,
    };

    library_app.delete_property.execute(input).await?;
    Ok(())
}

#[utoipa::path(
    put,
    path = "/v1beta/repos/{org}/{repo}/properties/{property_id}",
    request_body = UpdatePropertyRequest,
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username"),
        ("property_id" = String, Path, description = "Property ID")
    ),
    responses(
        (status = 200, description = "Property updated", body = PropertyResponse),
        (status = 400, description = "Invalid request"),
        (status = 404, description = "Property not found")
    )
)]
#[axum::debug_handler]
pub async fn update_property(
    executor: LibraryExecutor,
    library_org: LibraryOrg,
    AxumPath((org, repo, property_id)): AxumPath<(String, String, String)>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    Json(payload): Json<UpdatePropertyRequest>,
) -> errors::Result<Json<PropertyResponse>> {
    if payload.name.is_none()
        && payload.display_name.is_none()
        && payload.config.is_none()
    {
        return Err(errors::Error::invalid(
            "provide a Property key or display name to update",
        ));
    }
    let numeric_type =
        match (payload.property_type.as_deref(), payload.config) {
            (
                Some(typ @ ("decimal" | "quantity" | "formula" | "rollup")),
                Some(config),
            ) => Some(PropertyType::from_meta(
                &typ.to_ascii_uppercase(),
                config,
            )?),
            (None, None) => None,
            _ => return Err(errors::Error::invalid(
                "numeric config update requires property_type and config",
            )),
        };
    let input = crate::usecase::UpdatePropertyInputData {
        executor: &executor,
        multi_tenancy: &library_org,
        org_username: org,
        repo_username: repo,
        property_id,
        property_name: payload.name,
        property_display_name: payload.display_name,
        property_type: numeric_type.as_ref(),
        meta_json: None,
    };

    let property = library_app.update_property.execute(input).await?;
    let response = to_property_response(&property);
    Ok(Json(response))
}
pub(super) fn property_type_name(property_type: &PropertyType) -> String {
    if property_type.is_parent() {
        "PARENT".to_string()
    } else {
        property_type.to_string()
    }
}

fn to_property_response(property: &DomainProperty) -> PropertyResponse {
    PropertyResponse {
        config: Some(
            property
                .property_type()
                .get_meta()
                .unwrap_or(serde_json::Value::Null),
        ),
        id: property.id().to_string(),
        name: property.name().to_string(),
        display_name: property.display_name().to_string(),
        property_type: property_type_name(property.property_type()),
        auto_generate: match property.property_type() {
            PropertyType::Id(type_id) => Some(type_id.auto_generate),
            _ => None,
        },
        database_id: match property.property_type() {
            PropertyType::Relation(relation) => {
                Some(relation.database_id.to_string())
            }
            _ => None,
        },
        options: crate::handler::types::property_select_options(
            property.property_type(),
        ),
        include_time: match property.property_type() {
            PropertyType::Date(date) => Some(date.include_time),
            _ => None,
        },
        date_format: match property.property_type() {
            PropertyType::Date(date) => Some(date.date_format.to_string()),
            _ => None,
        },
        time_format: match property.property_type() {
            PropertyType::Date(date) => Some(date.time_format.to_string()),
            _ => None,
        },
    }
}

#[cfg(test)]
mod relation_response_tests {
    use super::to_property_response;
    use database_manager::domain::{
        DatabaseId, Property, PropertyId, PropertyType, TypeRelation,
    };
    use value_object::TenantId;

    #[test]
    fn relation_response_includes_its_target_database_id() {
        let relation_database_id: DatabaseId =
            "db_01hmp05xtq6fs5mmk8fg125cy7".parse().unwrap();
        let property = Property::new(
            &PropertyId::default(),
            &TenantId::default(),
            &DatabaseId::default(),
            "Related people",
            &PropertyType::Relation(TypeRelation::new(
                relation_database_id.clone(),
            )),
            false,
            0,
        );

        assert_eq!(
            to_property_response(&property).database_id,
            Some(relation_database_id.to_string())
        );
    }
}
