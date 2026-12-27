//! End-to-end database proposal tests using two independently verified
//! editors against the Library HTTP router and a real MySQL transaction.
#[path = "util/ga_server.rs"]
pub mod ga_server;

use ga_server::*;
use inbound_sync::interface_adapter::{
    SqlxExternalObjectLinkRepository, SqlxExternalSyncBindingRepository,
};
use inbound_sync_domain::OAuthProvider;
use integration_domain::{
    ConnectionId, ExternalObjectLink, ExternalObjectLinkRepository,
    ExternalScope, ExternalSyncBinding, ExternalSyncBindingRepository,
    LibraryDataId, LibraryRepoId,
};
use library_api::handler::types::RepoResponse;
use reqwest::{Client, Method, StatusCode};
use serde_json::{json, Value};
use std::sync::Arc;

const OK: StatusCode = StatusCode::OK;
const CONFLICT: StatusCode = StatusCode::CONFLICT;
const FORBIDDEN: StatusCode = StatusCode::FORBIDDEN;

async fn as_editor(
    client: &Client,
    token: &str,
    url: &str,
    body: Option<Value>,
    expected: StatusCode,
) -> anyhow::Result<Value> {
    let request = match body {
        None => client.get(url),
        Some(value) => client.post(url).json(&value),
    };
    let response = request
        .bearer_auth(token)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header(
            "x-user-id",
            if token == REVIEWER_TOKEN {
                REVIEWER_ID
            } else {
                USER_ID
            },
        )
        .send()
        .await?;
    let status = response.status();
    let cache = response.headers().get("cache-control").cloned();
    let text = response.text().await?;
    anyhow::ensure!(
        status == expected,
        "{url} expected {expected}, received {status}: {text}"
    );
    if status != OK {
        return Ok(Value::Null);
    }
    assert_eq!(
        cache.as_ref().and_then(|s| s.to_str().ok()),
        Some("private, no-store")
    );
    Ok(serde_json::from_str(&text)?)
}

fn draft<'a>(view: &'a Value, repo: &str) -> &'a Value {
    view["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["repo"] == repo)
        .unwrap()
}

#[tokio::test]
async fn proposal_merges_cross_repo_records_and_links_after_independent_review(
) -> anyhow::Result<()> {
    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let root = format!("{server}/v1beta/repos/{org}");
    let recipes = format!("{root}/recipes");
    let ingredients = format!("{root}/ingredients");
    create_database_repo(&client, &server, &org, "recipes").await?;
    let ingredient_repo =
        create_database_repo(&client, &server, &org, "ingredients").await?;
    let db = &ingredient_repo.databases[0];
    let link = post_json(&client, &format!("{recipes}/properties"),
        json!({"name":"ingredients", "property_type":"relation", "database_id":db}), OK).await?;
    let body = post_json(
        &client,
        &format!("{recipes}/properties"),
        json!({"name":"notes", "property_type":"string"}),
        OK,
    )
    .await?;
    let properties =
        get_json(&client, &format!("{ingredients}/properties"), OK).await?;
    let code = properties
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["property_type"] == "ID")
        .unwrap();
    let list = format!("{recipes}/branches");
    let branch =
        post_json(&client, &list, json!({"name":"menu/autumn"}), OK)
            .await?;
    let url = format!("{list}/{}", string_field(&branch["branch"], "id")?);
    let edits = format!("{url}/records");
    let actions = format!("{url}/actions");
    assert_eq!(branch["branch"]["status"], "draft");
    assert_eq!(branch["branch"]["authorId"], USER_ID);
    request_text(
        &client,
        &list,
        Method::POST,
        Some(json!({"name":"menu/autumn"})),
        CONFLICT,
    )
    .await?;
    request_text(&client, &actions, Method::POST, Some(json!({"action":"submit", "title":"Empty", "expectedRevision":"1"})), CONFLICT).await?;
    let ingredient = post_json(
        &client,
        &edits,
        json!({"operation":"edit","repo":"ingredients",
        "expectedRevision":"1","name":"Cinnamon"}),
        OK,
    )
    .await?;
    let item = string_field(draft(&ingredient, "ingredients"), "dataId")?;
    let item_url = format!("{ingredients}/data/{item}");
    request_text(
        &client,
        &item_url,
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;
    let recipe = post_json(&client, &edits, json!({"operation":"edit",
        "expectedRevision":"2","name":"Chai","values":[
        {"propertyId":link["id"],"value":{"database_id":db, "data_ids":[item]}},
        {"propertyId":body["id"],"value":"Brew for five minutes."}
    ]}), OK).await?;
    let tea = string_field(draft(&recipe, "recipes"), "dataId")?;
    assert_eq!(recipe["relationNames"][db][&item], "Cinnamon");
    let recipe_url = format!("{recipes}/data/{tea}");
    request_text(
        &client,
        &recipe_url,
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;
    let page = as_editor(&client, REVIEWER_TOKEN, &list, None, OK).await?;
    assert_eq!(page["items"][0]["recordCount"], 2);
    assert_eq!(page["items"][0]["isAuthor"], false);
    as_editor(&client, DENIED_TOKEN, &url, None, FORBIDDEN).await?;
    as_editor(&client, REVIEWER_TOKEN, &edits, Some(json!({"operation":"edit","expectedRevision":"3","dataId":tea,"name":"Oops"})), FORBIDDEN).await?;
    let opened = post_json(&client, &actions, json!({"expectedRevision":"3","action":"submit",
        "title":"Introduce chai","description":"Review the recipe and its new ingredient together."}), OK).await?;
    assert_eq!(opened["branch"]["status"], "open");
    as_editor(
        &client,
        TOKEN,
        &actions,
        Some(json!({"expectedRevision":"4","action":"approve"})),
        FORBIDDEN,
    )
    .await?;
    let review = as_editor(&client, REVIEWER_TOKEN, &actions, Some(json!({"expectedRevision":"4","action":"request_changes","message":"Include milk."})), OK).await?;
    assert_eq!(review["branch"]["status"], "changes_requested");
    let update = json!({"operation":"edit","dataId":tea,"expectedRevision":"5",
        "values":[{"propertyId":body["id"],"value":"Brew with milk."}]});
    let edited = post_json(&client, &edits, update.clone(), OK).await?;
    assert_eq!(edited["branch"]["status"], "draft");
    request_text(&client, &edits, Method::POST, Some(update), CONFLICT)
        .await?;
    post_json(&client, &actions, json!({"expectedRevision":"6","action":"submit","title":"Chai with milk"}),OK).await?;
    let approved = as_editor(
        &client,
        REVIEWER_TOKEN,
        &actions,
        Some(json!({"expectedRevision":"7","action":"approve"})),
        OK,
    )
    .await?;
    assert_eq!(approved["branch"]["status"], "approved");
    assert_eq!(
        approved["reviews"].as_array().unwrap().last().unwrap()["actorId"],
        REVIEWER_ID
    );
    post_json(&client, &edits, json!({"expectedRevision":"8","operation":"edit","dataId":tea,"name":"Milk tea"}), OK).await?;
    request_text(
        &client,
        &actions,
        Method::POST,
        Some(json!({"expectedRevision":"9","action":"merge"})),
        CONFLICT,
    )
    .await?;
    post_json(&client, &actions, json!({"expectedRevision":"9","action":"submit","title":"Milk tea"}),OK).await?;
    as_editor(&client, REVIEWER_TOKEN, &actions, Some(json!({"expectedRevision":"10","action":"approve","message":"Looks good."})), OK).await?;
    // Losing access to just one member hides the entire diff, including its title.
    *auth.denied_resource.lock().unwrap() =
        Some(format!("trn:library:repo:{}", ingredient_repo.id));
    assert_eq!(
        as_editor(&client, TOKEN, &list, None, OK).await?["items"],
        json!([])
    );
    as_editor(&client, TOKEN, &url, None, FORBIDDEN).await?;
    let merge = json!({"expectedRevision":"11","action":"merge"});
    as_editor(&client, TOKEN, &actions, Some(merge.clone()), FORBIDDEN)
        .await?;
    *auth.denied_resource.lock().unwrap() = None;
    request_text(
        &client,
        &item_url,
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;
    let result = post_json(&client, &actions, merge.clone(), OK).await?;
    assert_eq!(result["branch"]["status"], "merged");
    assert_eq!(draft(&result, "ingredients")["mergedVersion"], "1");
    assert_eq!(draft(&result, "recipes")["mergedVersion"], "1");
    request_text(&client, &actions, Method::POST, Some(merge), CONFLICT)
        .await?;
    let record = get_json(&client, &recipe_url, OK).await?;
    assert_eq!(record["name"], "Milk tea");
    assert!(record["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["property_id"] == body["id"]
            && i["value"]["string"] == "Brew with milk."));
    let record = get_json(&client, &item_url, OK).await?;
    assert!(record["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(
            |i| i["property_id"] == code["id"] && i["value"]["id"] == item
        ));
    let backlinks =
        get_json(&client, &format!("{item_url}/relations"), OK).await?;
    assert_eq!(backlinks["items"][0]["dataId"], tea);
    assert_eq!(backlinks["items"][0]["incoming"], true);
    for record in [&recipe_url, &item_url] {
        let versions =
            get_json(&client, &format!("{record}/versions"), OK).await?;
        assert_eq!(
            versions["current"]["proposal"],
            json!({
                "title": "Milk tea", "branchId": result["branch"]["id"], "repo": "recipes",
            })
        );
    }
    *auth.denied_resource.lock().unwrap() =
        Some(format!("trn:library:repo:{}", ingredient_repo.id));
    let hidden =
        get_json(&client, &format!("{recipe_url}/versions"), OK).await?;
    assert!(hidden["current"].get("proposal").is_none());
    *auth.denied_resource.lock().unwrap() = None;
    // Upsert allows a client to reuse an ID after deletion. A merged proposal
    // must never link to the replacement, even though it is also version 1.
    delete(&client, &recipe_url, StatusCode::NO_CONTENT).await?;
    let deleted = get_json(&client, &url, OK).await?;
    assert_eq!(draft(&deleted, "recipes")["issue"], "record_deleted");
    let upsert = post_json(
        &client,
        &format!("{server}/mcp"),
        json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{
            "name":"upsert_data", "arguments":{
                "org":org, "repo":"recipes", "data_id":tea,
                "name":"A different recipe", "property_data":[]
            }
        }}),
        OK,
    )
    .await?;
    assert!(upsert.get("error").is_none(), "{upsert}");
    let replacement =
        get_json(&client, &format!("{recipe_url}/versions"), OK).await?;
    assert_eq!(replacement["current"]["recordVersion"], "1");
    assert!(replacement["current"].get("proposal").is_none());
    let replaced = get_json(&client, &url, OK).await?;
    assert_eq!(draft(&replaced, "recipes")["issue"], "record_replaced");
    assert!(draft(&replaced, "recipes")["mainName"].is_null());
    assert!(draft(&replaced, "ingredients")["issue"].is_null());
    post_json(&client, &list, json!({"name":"menu/autumn"}), OK).await?;
    let _ = shutdown.send(());
    Ok(())
}

fn price_field(view: &Value) -> &Value {
    view["records"][0]["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|field| field["key"] == "price")
        .unwrap()
}

fn current_price<'a>(view: &'a Value, price: &str) -> &'a Value {
    &view["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|field| field["property_id"] == price)
        .unwrap()["value"]["integer"]
}

async fn submit_and_approve(
    client: &Client,
    url: &str,
    revision: u64,
) -> anyhow::Result<()> {
    post_json(client, url, json!({"expectedRevision": revision.to_string(),"action":"submit","title":"A change"}),OK).await?;
    as_editor(client, REVIEWER_TOKEN, url, Some(json!({"expectedRevision":(revision+1).to_string(),"action":"approve"})),OK).await?;
    Ok(())
}

#[tokio::test]
async fn three_way_merge_preserves_new_main_values_and_resolves_only_overlaps(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    create_database_repo(&client, &server, &org, "inventory").await?;
    let root = format!("{server}/v1beta/repos/{org}/inventory");
    let list = format!("{root}/branches");
    let field = post_json(
        &client,
        &format!("{root}/properties"),
        json!({"name":"price","property_type":"integer"}),
        OK,
    )
    .await?;
    let price = string_field(&field, "id")?;
    let product = post_json(
        &client,
        &format!("{root}/data"),
        json!({"name":"Original","property_data":[]}),
        OK,
    )
    .await?;
    let key = string_field(&product, "id")?;
    let record = format!("{root}/data/{key}");
    let mut branches = Vec::new();
    for (name, proposed) in [("low", 150), ("high", 220), ("same", 220)] {
        let created = post_json(
            &client,
            &list,
            json!({"name":name, "dataId":key, "baseVersion":"1"}),
            OK,
        )
        .await?;
        assert_eq!(created["hasChanges"], false);
        let url =
            format!("{list}/{}", string_field(&created["branch"], "id")?);
        let edit = json!({"operation":"edit","expectedRevision":"1","dataId":key,"values":[{"propertyId":price,"value":proposed}]});
        let saved =
            post_json(&client, &format!("{url}/records"), edit, OK).await?;
        assert_eq!(price_field(&saved)["base"], Value::Null);
        assert_eq!(price_field(&saved)["proposed"], proposed);
        submit_and_approve(&client, &format!("{url}/actions"), 2).await?;
        branches.push(url);
    }
    // Main-only edits pass through, including the name.
    put_json(&client,&record,json!({"name":"Renamed","expected_record_version":"1","property_data":[]}),OK).await?;
    let merge = json!({"action":"merge","expectedRevision":"4"});
    let first = post_json(
        &client,
        &format!("{}/actions", branches[0]),
        merge.clone(),
        OK,
    )
    .await?;
    assert_eq!(first["records"][0]["mergedVersion"], "3");
    let main = get_json(&client, &record, OK).await?;
    assert_eq!(main["name"], "Renamed");
    assert_eq!(*current_price(&main, &price), 150);
    let high = &branches[1];
    let comparison = get_json(&client, high, OK).await?;
    assert_eq!(comparison["hasConflicts"], true);
    let values = price_field(&comparison);
    assert_eq!(values["conflict"], true);
    assert_eq!(values["main"], 150);
    assert_eq!(values["proposed"], 220);
    let actions = format!("{high}/actions");
    request_text(
        &client,
        &actions,
        Method::POST,
        Some(merge.clone()),
        CONFLICT,
    )
    .await?;
    let edits = format!("{high}/records");
    let mut resolution = json!({"operation":"resolve","expectedRevision":"4", "dataId":key,
        "expectedMainVersion":"2","choices":{&price:"branch"}});
    request_text(
        &client,
        &edits,
        Method::POST,
        Some(resolution.clone()),
        CONFLICT,
    )
    .await?;
    resolution["expectedMainVersion"] = json!("3");
    let rebased = post_json(&client, &edits, resolution, OK).await?;
    assert_eq!(rebased["records"][0]["name"], "Renamed");
    assert_eq!(rebased["records"][0]["baseVersion"], "3");
    assert_eq!(rebased["branch"]["status"], "draft");
    assert_eq!(rebased["hasConflicts"], false);
    submit_and_approve(&client, &actions, 5).await?;
    let accepted = post_json(
        &client,
        &actions,
        json!({"action":"merge","expectedRevision":"7"}),
        OK,
    )
    .await?;
    assert_eq!(accepted["records"][0]["mergedVersion"], "4");
    let same =
        post_json(&client, &format!("{}/actions", branches[2]), merge, OK)
            .await?;
    assert_eq!(same["records"][0]["mergedVersion"], "4");
    let main = get_json(&client, &record, OK).await?;
    assert_eq!(*current_price(&main, &price), 220);
    assert_eq!(main["recordVersion"], "4");
    let earlier = get_json(&client, &branches[0], OK).await?;
    assert_eq!(price_field(&earlier)["main"], 150);
    let history =
        get_json(&client, &format!("{record}/versions"), OK).await?;
    assert_eq!(history["items"].as_array().unwrap().len(), 3);
    // The later, convergent proposal did not write v4 and must not own it.
    assert_eq!(
        history["current"]["proposal"]["branchId"],
        accepted["branch"]["id"]
    );
    assert_eq!(
        history["items"][0]["proposal"]["branchId"],
        first["branch"]["id"]
    );
    assert!(history["items"][1].get("proposal").is_none());
    let old = post_json(
        &client,
        &list,
        json!({"name":"from-history","dataId":key,"baseVersion":"3"}),
        OK,
    )
    .await?;
    assert_eq!(price_field(&old)["base"], 150);
    assert_eq!(price_field(&old)["main"], 220);
    assert_eq!(old["hasChanges"], false);
    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn missing_draft_links_block_review_and_a_clear_only_takes_effect_at_merge(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let repo =
        create_database_repo(&client, &server, &org, "notes").await?;
    let db = &repo.databases[0];
    let root = format!("{server}/v1beta/repos/{org}/notes");
    let link = post_json(&client, &format!("{root}/properties"),
        json!({"name":"related","property_type":"relation","database_id":db}), OK).await?;
    let parent = post_json(
        &client,
        &format!("{root}/data"),
        json!({"name":"Reference","property_data":[]}),
        OK,
    )
    .await?;
    let source = post_json(&client, &format!("{root}/data"), json!({
        "name":"Original","property_data":[{"property_id":link["id"],"value":{"relation":[parent["id"]]}}]
    }), OK).await?;
    let data = &source["id"];
    let list = format!("{root}/branches");
    let branch = post_json(
        &client,
        &list,
        json!({"name":"notes/replace","dataId":data}),
        OK,
    )
    .await?;
    let url = format!("{list}/{}", string_field(&branch["branch"], "id")?);
    let edits = format!("{url}/records");
    let actions = format!("{url}/actions");
    let created = post_json(&client, &edits,
        json!({"operation":"edit","expectedRevision":"1","name":"Draft target"}),OK).await?;
    let reserved = created["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["baseVersion"].is_null())
        .unwrap()["dataId"]
        .clone();
    let set = json!({"operation":"edit","expectedRevision":"2", "dataId":data,
        "values":[{"propertyId":link["id"],"value":{"database_id":db,"data_ids":[reserved]}}]});
    post_json(&client, &edits, set, OK).await?;
    let broken = post_json(&client, &edits,
        json!({"operation":"remove","expectedRevision":"3","dataId":reserved}), OK).await?;
    assert_eq!(broken["hasConflicts"], true);
    assert_eq!(broken["records"][0]["issue"], "relation_missing");
    request_text(&client, &actions, Method::POST,
        Some(json!({"action":"submit","title":"Invalid","expectedRevision":"4"})), CONFLICT).await?;
    let clear = json!({"operation":"edit","expectedRevision":"4", "dataId":data,
        "values":[{"propertyId":link["id"],"value":null}]});
    let repaired = post_json(&client, &edits, clear, OK).await?;
    assert_eq!(repaired["hasConflicts"], false);
    assert_eq!(repaired["hasChanges"], true);
    submit_and_approve(&client, &actions, 5).await?;
    let record = format!("{root}/data/{}", string_field(&source, "id")?);
    let backlinks =
        format!("{root}/data/{}/relations", string_field(&parent, "id")?);
    assert_eq!(
        get_json(&client, &backlinks, OK).await?["items"][0]["dataId"],
        *data
    );
    let merged = post_json(
        &client,
        &actions,
        json!({"action":"merge","expectedRevision":"7"}),
        OK,
    )
    .await?;
    assert_eq!(merged["records"][0]["mergedVersion"], "2");
    assert_eq!(
        get_json(&client, &backlinks, OK).await?["items"],
        json!([])
    );
    assert_eq!(
        get_json(&client, &format!("{record}/relations"), OK).await?
            ["items"],
        json!([])
    );
    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn racing_edits_have_one_winner_and_deleted_main_is_never_recreated(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    create_database_repo(&client, &server, &org, "notes").await?;
    let root = format!("{server}/v1beta/repos/{org}/notes");
    let source = post_json(
        &client,
        &format!("{root}/data"),
        json!({"name":"Original","property_data":[]}),
        OK,
    )
    .await?;
    let data = &source["id"];
    let list = format!("{root}/branches");
    let branch = post_json(
        &client,
        &list,
        json!({"name":"draft","dataId":data}),
        OK,
    )
    .await?;
    let url = format!("{list}/{}", string_field(&branch["branch"], "id")?);
    let actions = format!("{url}/actions");
    let edit = |name: &str| {
        client.post(format!("{url}/records"))
        .bearer_auth(TOKEN).header("x-platform-id",LIBRARY_TENANT_ID).header("x-user-id", USER_ID)
        .json(&json!({"operation":"edit","expectedRevision":"1","dataId":data,"name":name})).send()
    };
    let (a, b) = tokio::try_join!(edit("Editor A"), edit("Editor B"))?;
    let mut statuses = [a.status(), b.status()];
    statuses.sort();
    assert_eq!(statuses, [OK, CONFLICT]);
    let view = get_json(&client, &url, OK).await?;
    assert_eq!(view["branch"]["revision"], "2");
    submit_and_approve(&client, &actions, 2).await?;
    let record = format!("{root}/data/{}", string_field(&source, "id")?);
    delete(&client, &record, StatusCode::NO_CONTENT).await?;
    let broken = get_json(&client, &url, OK).await?;
    assert_eq!(broken["records"][0]["issue"], "record_deleted");
    assert_eq!(broken["hasConflicts"], true);
    request_text(
        &client,
        &actions,
        Method::POST,
        Some(json!({"action":"merge","expectedRevision":"4"})),
        CONFLICT,
    )
    .await?;
    request_text(
        &client,
        &record,
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;
    let closed = post_json(
        &client,
        &actions,
        json!({"action":"close","expectedRevision":"4"}),
        OK,
    )
    .await?;
    assert_eq!(closed["branch"]["status"], "closed");
    request_text(&client,&actions,Method::POST,Some(json!({"action":"comment","message":"Too late","expectedRevision":"5"})),CONFLICT).await?;
    let _ = shutdown.send(());
    Ok(())
}

/// Link a record to a GitHub file, as accepting that file would.
async fn link_to_github(
    pool: &sqlx::MySqlPool,
    repo: &RepoResponse,
    data_id: &str,
    path: &str,
) -> anyhow::Result<()> {
    let tenant = repo.organization_id.parse()?;
    let connection = ConnectionId::generate();
    sqlx::query(
        "INSERT INTO integration_connections
         (id, tenant_id, integration_id, provider) VALUES (?, ?, ?, 'github')",
    )
    .bind(connection.as_str())
    .bind(&repo.organization_id)
    .bind(connection.as_str())
    .execute(pool)
    .await?;
    let binding = ExternalSyncBinding::create(
        tenant,
        LibraryRepoId::parse(&repo.id)?,
        OAuthProvider::Github,
        connection,
        ExternalScope::new(
            json!({"repository":"example/docs","ref":"main"}),
        )?,
        "markdown_document",
        json!({"content":"body"}),
    )?;
    let pool = Arc::new(pool.clone());
    SqlxExternalSyncBindingRepository::new(pool.clone())
        .save(&binding)
        .await?;
    let link = ExternalObjectLink::new(
        binding.id().clone(),
        LibraryDataId::parse(data_id)?,
        path,
        None,
        None,
        None,
    )?;
    SqlxExternalObjectLinkRepository::new(pool)
        .save(binding.tenant_id(), &link)
        .await?;
    Ok(())
}

/// A link edit is stored without a Record event, so the scanner never sees
/// it. The merge itself has to send it.
#[tokio::test]
async fn a_merged_link_edit_is_sent_to_github() -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    if !sync_engine_enabled() {
        let _ = shutdown.send(());
        return Ok(());
    }
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let repo =
        create_database_repo(&client, &server, &org, "notes").await?;
    let db = &repo.databases[0];
    let root = format!("{server}/v1beta/repos/{org}/notes");
    let link = post_json(&client, &format!("{root}/properties"),
        json!({"name":"related","property_type":"relation","database_id":db}), OK).await?;
    let mut ids = Vec::new();
    for name in ["Target", "Linked", "Renamed only"] {
        let record = post_json(
            &client,
            &format!("{root}/data"),
            json!({"name":name,"property_data":[]}),
            OK,
        )
        .await?;
        ids.push(string_field(&record, "id")?);
    }
    let [target, linked, renamed] = &ids[..] else {
        unreachable!()
    };
    let pool =
        sqlx::MySqlPool::connect(&library_dsn()?.to_string()).await?;
    link_to_github(&pool, &repo, linked, "docs/linked.md").await?;
    let list = format!("{root}/branches");
    let branch = post_json(
        &client,
        &list,
        json!({"name":"notes/link","dataId":linked}),
        OK,
    )
    .await?;
    let url = format!("{list}/{}", string_field(&branch["branch"], "id")?);
    let edits = format!("{url}/records");
    let actions = format!("{url}/actions");
    post_json(&client, &edits, json!({"operation":"edit","expectedRevision":"1","dataId":linked,
        "values":[{"propertyId":link["id"],"value":{"database_id":db,"data_ids":[target]}}]}), OK).await?;
    post_json(
        &client,
        &edits,
        json!({"operation":"edit","expectedRevision":"2","dataId":renamed,
        "name":"Renamed"}),
        OK,
    )
    .await?;
    submit_and_approve(&client, &actions, 3).await?;
    let sent = async || {
        sqlx::query_as::<_, (String, Value)>(
            "SELECT library_revision, payload FROM outbound_deliveries
             WHERE data_id = ?",
        )
        .bind(linked)
        .fetch_all(&pool)
        .await
    };
    assert!(sent().await?.is_empty());
    let merged = post_json(
        &client,
        &actions,
        json!({"action":"merge","expectedRevision":"5"}),
        OK,
    )
    .await?;
    assert_eq!(merged["branch"]["status"], "merged");

    let sent = sent().await?;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, format!("{linked}@2"));
    let content = sent[0].1["content"].as_str().unwrap();
    assert!(content.contains(target.as_str()), "{content}");
    // The other record of the same merge kept its Record event, which is
    // what the scanner sends.
    let events: Vec<String> = sqlx::query_scalar(
        "SELECT aggregate_id FROM tachyon_apps_database_manager.domain_outbox_events
         WHERE database_id = ? AND aggregate_version = 2",
    )
    .bind(db)
    .fetch_all(&pool)
    .await?;
    assert_eq!(events, [renamed.clone()]);
    let backlinks =
        get_json(&client, &format!("{root}/data/{target}/relations"), OK)
            .await?;
    assert_eq!(backlinks["items"][0]["dataId"], *linked);
    let _ = shutdown.send(());
    Ok(())
}
