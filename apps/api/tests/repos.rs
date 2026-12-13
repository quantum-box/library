//! The primary Database ID exposed by the REST repo is a stable Relation target.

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
