//! Exercise REST field definitions and values against actual Database records.

#[path = "util/ga_server.rs"]
pub mod ga_server;

use ga_server::{
    create_database_repo, create_organization, create_test_client,
    get_json, post_json, request_text, setup_test_server, string_field,
};
use library_api::handler::types::{
    AddDataRequest, AddPropertyRequest, PropertyDataRequest,
};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};

fn field_value<'a>(
    record: &'a Value,
    property_id: &str,
) -> anyhow::Result<&'a Value> {
    record["items"]
        .as_array()
        .and_then(|items| {
            items.iter().find(|item| item["property_id"] == property_id)
        })
        .and_then(|item| item.get("value"))
        .ok_or_else(|| anyhow::anyhow!("missing property {property_id}"))
}

#[tokio::test]
async fn test_properties_api_all() -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let repos = format!("{server}/v1beta/repos/{org}");
    let people =
        create_database_repo(&client, &server, &org, "people").await?;
    let articles =
        create_database_repo(&client, &server, &org, "articles").await?;
    assert_ne!(people.databases, articles.databases);
    let database_id = &people.databases[0];
    let reviewer = post_json(
        &client,
        &format!("{repos}/people/data"),
        json!({
            "name":"Aoi", "property_data":[],
        }),
        StatusCode::OK,
    )
    .await?;
    let reviewer_id = string_field(&reviewer, "id")?;

    let properties_url = format!("{repos}/articles/properties");
    let data_url = format!("{repos}/articles/data");
    let mut fields = std::collections::HashMap::new();
    for kind in [
        "string",
        "integer",
        "html",
        "relation",
        "select",
        "multi_select",
        "location",
    ] {
        let request = AddPropertyRequest {
            name: format!("test_{kind}"),
            display_name: Some(format!("Test {kind}")),
            property_type: kind.to_owned(),
            database_id: (kind == "relation").then(|| database_id.clone()),
            config: None,
            auto_generate: None,
            include_time: None,
            date_format: None,
            time_format: None,
        };
        let created = post_json(
            &client,
            &properties_url,
            serde_json::to_value(&request)?,
            StatusCode::OK,
        )
        .await?;
        let id = string_field(&created, "id")?;
        let fetched = get_json(
            &client,
            &format!("{properties_url}/{id}"),
            StatusCode::OK,
        )
        .await?;
        for field in [&created, &fetched] {
            assert_eq!(field["id"], id);
            assert_eq!(field["name"], request.name);
            assert_eq!(field["display_name"], json!(request.display_name));
            assert_eq!(field["property_type"], kind.to_uppercase());
            if kind == "relation" {
                assert_eq!(field["database_id"], *database_id);
                assert_eq!(field["config"]["database_id"], *database_id);
            }
        }
        fields.insert(kind, id);
    }
    let listed: Vec<Value> = serde_json::from_value(
        get_json(&client, &properties_url, StatusCode::OK).await?,
    )?;
    for id in fields.values() {
        assert!(listed.iter().any(|field| field["id"] == *id));
    }

    let location =
        json!({"location": {"latitude": 35.5, "longitude": 139.75}});
    let html = json!({"html": "<p>Review</p>"});
    let values = [
        ("string", json!("Draft"), json!({"string":"Draft"})),
        ("integer", json!(42), json!({"integer":42})),
        ("html", html.clone(), html),
        ("location", location.clone(), location),
        (
            "relation",
            json!({"relation":[reviewer_id]}),
            json!({"relation":{"database_id":database_id,"data_id":[reviewer_id]}}),
        ),
    ];
    let article = AddDataRequest {
        name: "Release notes".into(),
        property_data: values
            .iter()
            .map(|(kind, input, _)| PropertyDataRequest {
                property_id: fields[*kind].clone(),
                value: input.clone(),
            })
            .collect(),
    };
    let created = post_json(
        &client,
        &data_url,
        serde_json::to_value(article)?,
        StatusCode::OK,
    )
    .await?;
    let article_id = string_field(&created, "id")?;
    let article_url = format!("{data_url}/{article_id}");

    // All invalid requests must leave both the stored set and its version intact.
    for (kind, value) in [
        ("relation", json!([{"id":reviewer_id}])),
        ("relation", json!({"relation":[reviewer_id,null]})),
        ("relation", json!({"relation":[reviewer_id,reviewer_id]})),
        ("select", json!({"select":"op_missing"})),
        ("multi_select", json!(["op_missing"])),
    ] {
        request_text(&client, &article_url, Method::PUT, Some(json!({
            "name":"Invalid write",
            "expected_record_version":"1",
            "property_data":[{"property_id":fields[kind], "value":value}],
        })), StatusCode::BAD_REQUEST).await?;
    }
    let fetched = get_json(&client, &article_url, StatusCode::OK).await?;
    for record in [&created, &fetched] {
        assert_eq!(record["name"], "Release notes");
        assert_eq!(record["recordVersion"], "1");
        for (kind, _, expected) in &values {
            assert_eq!(
                field_value(record, &fields[*kind])?,
                expected,
                "{kind}"
            );
        }
    }
    let backlinks = get_json(
        &client,
        &format!("{repos}/people/data/{reviewer_id}/relations"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(backlinks["items"].as_array().unwrap().len(), 1);
    assert_eq!(backlinks["items"][0]["dataId"], article_id);
    assert_eq!(backlinks["items"][0]["incoming"], true);

    let _ = shutdown.send(());
    Ok(())
}
