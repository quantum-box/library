//! Repository identity and saved views through the Library REST API.

#[path = "util/ga_server.rs"]
pub mod ga_server;

use ga_server::{
    create_database_repo, create_organization, create_test_client,
    get_json, request_text, setup_test_server,
};
use library_api::handler::types::RepoResponse;
use reqwest::{Method, StatusCode};
use serde_json::json;

#[tokio::test]
async fn test_repository_api_all() -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let base = format!("{server}/v1beta/repos/{org}");
    let created =
        create_database_repo(&client, &server, &org, "people").await?;
    let fetched: RepoResponse = serde_json::from_value(
        get_json(&client, &format!("{base}/people"), StatusCode::OK)
            .await?,
    )?;
    assert_eq!(fetched.id, created.id);
    assert_eq!(fetched.databases, created.databases);
    assert_eq!(fetched.name, created.name);
    assert_eq!(fetched.username, created.username);
    assert_eq!(fetched.description, created.description);
    assert_eq!(fetched.is_public, created.is_public);
    assert_eq!(fetched.org_username, org);

    let organization = get_json(
        &client,
        &format!("{server}/v1beta/orgs/{org}"),
        StatusCode::OK,
    )
    .await?;
    let listed: Vec<RepoResponse> =
        serde_json::from_value(organization["repos"].clone())?;
    let repo = listed
        .iter()
        .find(|repo| repo.id == created.id)
        .ok_or_else(|| {
            anyhow::anyhow!("repository missing from its organization")
        })?;
    assert_eq!(repo.databases, created.databases);

    request_text(
        &client,
        &format!("{base}/nonexistent-repo"),
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;
    request_text(
        &client,
        &base,
        Method::POST,
        Some(json!({
            "name":"Test Repository", "username":"", "is_public":true,
        })),
        StatusCode::BAD_REQUEST,
    )
    .await?;

    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn shared_views_are_scoped_to_repository_grants_and_revision(
) -> anyhow::Result<()> {
    use ga_server::{
        delete, post_json, put_json, string_field, LIBRARY_TENANT_ID,
        OUTSIDER_TOKEN, REVIEWER_ID, REVIEWER_TOKEN,
    };
    use reqwest::StatusCode as Code;

    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let org = create_organization(&client, &server).await?;
    let repo =
        create_database_repo(&client, &server, &org, "notes").await?;
    create_database_repo(&client, &server, &org, "library").await?;
    let base = format!("{server}/v1beta/repos/{org}");
    let views = format!("{base}/notes/views");
    let definition = json!({
        "type":"list", "name":"  今週の予定  ",
        "filters":{"options":{"state":"ready"},"labels":[]},
        "layout":{"order":["state","date"],"hidden":["state"],"widths":{"date":170},
                   "showUpdatedAt":false, "sort":{"id":"property:date","desc":true}}
    });
    let saved =
        post_json(&client, &views, definition.clone(), Code::OK).await?;
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["definition"]["name"], "今週の予定");
    let id = string_field(&saved, "id")?;
    let path = format!("{views}/{id}?revision=1");
    let other = format!("{base}/library/views");
    assert_eq!(
        get_json(&client, &other, Code::OK).await?["items"],
        json!([])
    );
    delete(&client, &format!("{other}/{id}?revision=1"), Code::CONFLICT)
        .await?;

    // Even in a public repository only members can read the saved settings.
    let response = client
        .get(&views)
        .bearer_auth(OUTSIDER_TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header("x-user-id", ga_server::USER_ID)
        .send()
        .await?;
    assert_eq!(response.status(), Code::FORBIDDEN);
    let response = client
        .get(&views)
        .bearer_auth(REVIEWER_TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header("x-user-id", REVIEWER_ID)
        .send()
        .await?;
    assert_eq!(response.status(), Code::OK);
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    let listed: serde_json::Value = response.json().await?;
    assert_eq!(listed["canEdit"], true);
    assert_eq!(listed["items"], json!([saved]));

    // This user retains organization-wide read access only.
    *auth.denied_resource.lock().unwrap() =
        Some(format!("trn:library:repo:{}", repo.id));
    let readable = get_json(&client, &views, Code::OK).await?;
    assert_eq!(readable["canEdit"], false);
    assert_eq!(readable["items"], listed["items"]);
    request_text(
        &client,
        &views,
        Method::POST,
        Some(definition.clone()),
        Code::FORBIDDEN,
    )
    .await?;
    request_text(
        &client,
        &path,
        Method::PUT,
        Some(definition.clone()),
        Code::FORBIDDEN,
    )
    .await?;
    delete(&client, &path, Code::FORBIDDEN).await?;
    *auth.denied_resource.lock().unwrap() = None;

    let mut changed = definition.clone();
    changed["name"] = json!("来週の予定");
    let next = put_json(&client, &path, changed, Code::OK).await?;
    assert_eq!(next["revision"], 2);
    request_text(
        &client,
        &path,
        Method::PUT,
        Some(definition),
        Code::CONFLICT,
    )
    .await?;
    delete(&client, &path, Code::CONFLICT).await?;
    assert_eq!(
        get_json(&client, &views, Code::OK).await?["items"],
        json!([next])
    );
    delete(&client, &format!("{views}/{id}?revision=2"), Code::OK).await?;
    assert_eq!(
        get_json(&client, &views, Code::OK).await?["items"],
        json!([])
    );
    let _ = shutdown.send(());
    Ok(())
}
