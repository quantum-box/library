//! Repository identity and saved views through the Library REST API.

#[path = "util/ga_server.rs"]
pub mod ga_server;

use database_manager::domain::DatabaseId;
use ga_server::{
    create_database_repo, create_organization, create_test_client,
    get_json, library_dsn, post_json, request_text, setup_test_server,
    ScopedGrants, LIBRARY_TENANT_ID, TOKEN,
};
use library_api::handler::types::RepoResponse;
use reqwest::{Method, StatusCode};
use serde_json::json;
use sqlx::MySqlPool;
use std::time::Duration;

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

#[tokio::test]
async fn private_git_transfer_binds_both_organizations_before_touching_git(
) -> anyhow::Result<()> {
    use ga_server::{library_dsn, LIBRARY_TENANT_ID};
    use library_api::domain::RepoId;

    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let src = create_organization(&client, &server).await?;
    let dst = create_organization(&client, &server).await?;
    let from = get_json(
        &client,
        &format!("{server}/v1beta/orgs/{src}"),
        StatusCode::OK,
    )
    .await?;
    let to = get_json(
        &client,
        &format!("{server}/v1beta/orgs/{dst}"),
        StatusCode::OK,
    )
    .await?;
    let url = format!("{server}/v1beta/repos/{src}/notes/git/transfer");
    let preview = format!("{url}/preview");
    let pool =
        sqlx::MySqlPool::connect(&library_dsn()?.to_string()).await?;
    let id = RepoId::default().to_string();
    let dest = RepoId::default().to_string();
    // Occupy the destination so an authorized attempt stops before any
    // remote operation. These tests never need Artifacts credentials.
    for (org, repo_id) in [(&from, &id), (&to, &dest)] {
        sqlx::query(
            "INSERT INTO repos (id, platform_id, org_id, org_username, name, username, is_public, backend) \
             VALUES (?, ?, ?, ?, 'Notes', 'notes', 0, JSON_OBJECT('kind','cloudflare_artifacts'))",
        )
        .bind(repo_id).bind(LIBRARY_TENANT_ID)
        .bind(org["id"].as_str().unwrap())
        .bind(org["username"].as_str().unwrap())
        .execute(&pool).await?;
    }
    let mut plan = json!({
        "operation":"move", "expected_repo_id":id, "expected_org_id":from["id"],
        "destination_org":dst, "destination_org_id":to["id"], "username":"notes"
    });
    let anon = client.post(&preview).json(&plan).send().await?;
    assert_eq!(anon.status(), StatusCode::UNAUTHORIZED);
    auth.policy_checks.lock().unwrap().clear();
    request_text(
        &client,
        &preview,
        Method::POST,
        Some(plan.clone()),
        StatusCode::CONFLICT,
    )
    .await?;
    {
        let checks = auth.policy_checks.lock().unwrap();
        for (org, action) in [
            (&from, "library:ManageRepoPolicy"),
            (&from, "library:DeleteRepo"),
            (&to, "library:CreateRepo"),
        ] {
            assert!(
                checks.iter().any(|check| check.operator_id.as_deref()
                    == org["id"].as_str()
                    && check
                        .actions
                        .iter()
                        .any(|checked| checked == action)
                    && check.authorization.as_deref()
                        == Some("Bearer caller-user-token")),
                "{action}: {checks:?}"
            );
        }
    }
    let mut wrong_org = plan.clone();
    wrong_org["destination_org_id"] = from["id"].clone();
    request_text(
        &client,
        &preview,
        Method::POST,
        Some(wrong_org),
        StatusCode::CONFLICT,
    )
    .await?;
    let mut stale = plan.clone();
    stale["expected_repo_id"] = json!(dest);
    request_text(
        &client,
        &url,
        Method::POST,
        Some(json!({"transfer":stale,"expected_head":null})),
        StatusCode::CONFLICT,
    )
    .await?;
    request_text(
        &client,
        &url,
        Method::POST,
        Some(json!({"transfer":plan})),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await?;

    plan["operation"] = json!("fork");
    auth.policy_checks.lock().unwrap().clear();
    request_text(
        &client,
        &preview,
        Method::POST,
        Some(plan.clone()),
        StatusCode::CONFLICT,
    )
    .await?;
    assert!(!auth
        .policy_checks
        .lock()
        .unwrap()
        .iter()
        .any(|c| c.actions.iter().any(|a| a == "library:DeleteRepo")));
    // Revoking owner access after preview must block both operations.
    auth.grants.lock().unwrap().required = true;
    for operation in ["move", "fork"] {
        plan["operation"] = json!(operation);
        request_text(
            &client,
            &url,
            Method::POST,
            Some(json!({"transfer":plan,"expected_head":null})),
            StatusCode::FORBIDDEN,
        )
        .await?;
    }
    assert!(auth.grants.lock().unwrap().attached.is_empty());
    assert_eq!(
        get_json(
            &client,
            &format!("{server}/v1beta/repos/{src}/notes"),
            StatusCode::OK
        )
        .await?["id"],
        id
    );
    assert_eq!(
        get_json(
            &client,
            &format!("{server}/v1beta/repos/{dst}/notes"),
            StatusCode::OK
        )
        .await?["id"],
        dest
    );

    // An outsider names the v1 platform tenant in GraphQL. It is a
    // possible grant source for the untouched repo only. The destination
    // fixture has the same stored grant boundary as a committed move.
    sqlx::query(
        "UPDATE repos SET backend = JSON_SET(backend, '$.org_grants_only', CAST('true' AS JSON)) WHERE id = ?",
    )
    .bind(&dest)
    .execute(&pool)
    .await?;
    for (org, expect_legacy) in [(&from, true), (&to, false)] {
        auth.policy_checks.lock().unwrap().clear();
        let body: serde_json::Value = client
            .post(format!("{server}/v1/graphql"))
            .bearer_auth(ga_server::OUTSIDER_TOKEN)
            .header("x-platform-id", LIBRARY_TENANT_ID)
            .header("x-operator-id", LIBRARY_TENANT_ID)
            .header("x-user-id", ga_server::USER_ID)
            .json(&json!({
                "query": r#"query($org:String!){repo(orgUsername:$org,repoUsername:"notes"){id}}"#,
                "variables": {"org":org["username"]},
            }))
            .send()
            .await?
            .json()
            .await?;
        assert!(
            body["data"]["repo"].is_null() && body["errors"].is_array()
        );
        let checks = auth.policy_checks.lock().unwrap();
        let checked = |tenant: &str| {
            checks.iter().any(|c| {
                c.operator_id.as_deref() == Some(tenant)
                    && c.actions.iter().any(|a| a == "library:ViewRepo")
            })
        };
        assert!(checked(org["id"].as_str().unwrap()), "{checks:?}");
        assert_eq!(checked(LIBRARY_TENANT_ID), expect_legacy);
    }
    let _ = shutdown.send(());
    Ok(())
}

/// The databases of an organization, with or without a repository.
async fn database_ids(
    pool: &MySqlPool,
    tenant: &str,
) -> anyhow::Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM tachyon_apps_database_manager.objects WHERE tenant_id = ? ORDER BY id",
    )
    .bind(tenant)
    .fetch_all(pool)
    .await?)
}

async fn record_count(
    pool: &MySqlPool,
    tenant: &str,
) -> anyhow::Result<i64> {
    Ok(sqlx::query_scalar(
        "SELECT COUNT(*) FROM tachyon_apps_database_manager.data WHERE tenant_id = ?",
    )
    .bind(tenant)
    .fetch_one(pool)
    .await?)
}

#[tokio::test]
async fn a_repository_that_is_not_created_leaves_no_database(
) -> anyhow::Result<()> {
    const AT_ONCE: usize = 8;
    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let pool = MySqlPool::connect(&library_dsn()?.to_string()).await?;
    let org = create_organization(&client, &server).await?;
    let tenant: String = sqlx::query_scalar(
        "SELECT id FROM organizations WHERE username = ?",
    )
    .bind(&org)
    .fetch_one(&pool)
    .await?;
    let base = format!("{server}/v1beta/repos/{org}");
    let request =
        json!({"name": "Notes", "username": "notes", "is_public": false});

    // Holding the organization makes every request reach the save, instead
    // of finding out early that the username is taken. The next one starts
    // when the sample records are written, which is the step before.
    let mut holder = pool.begin().await?;
    sqlx::query("SELECT id FROM organizations WHERE id = ? FOR UPDATE")
        .bind(&tenant)
        .fetch_one(&mut *holder)
        .await?;
    let mut requests = tokio::task::JoinSet::new();
    for started in 1..=AT_ONCE {
        requests.spawn(
            client
                .post(&base)
                .bearer_auth(TOKEN)
                .header("x-platform-id", LIBRARY_TENANT_ID)
                .json(&request)
                .send(),
        );
        tokio::time::timeout(Duration::from_secs(30), async {
            while record_count(&pool, &tenant).await? < 2 * started as i64 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            anyhow::Ok(())
        })
        .await??;
    }
    assert_eq!(database_ids(&pool, &tenant).await?.len(), AT_ONCE);
    holder.rollback().await?;
    let mut statuses = vec![];
    while let Some(response) = requests.join_next().await {
        statuses.push(response??.status());
    }
    statuses.sort();
    let mut expected = vec![StatusCode::CONFLICT; AT_ONCE];
    expected[0] = StatusCode::OK;
    assert_eq!(statuses, expected);
    let created: RepoResponse = serde_json::from_value(
        get_json(&client, &format!("{base}/notes"), StatusCode::OK).await?,
    )?;
    assert_eq!(created.databases.len(), 1);
    assert_eq!(database_ids(&pool, &tenant).await?, created.databases);
    assert_eq!(record_count(&pool, &tenant).await?, 2);

    // A failure before the save cleans up too, but never removes a database
    // that the caller named.
    *auth.grants.lock().unwrap() = ScopedGrants {
        required: true,
        limit: Some(0),
        ..Default::default()
    };
    let mut refused = json!({
        "name": "Other", "username": "other", "is_public": false,
    });
    post_json(&client, &base, refused.clone(), StatusCode::FORBIDDEN)
        .await?;
    assert_eq!(database_ids(&pool, &tenant).await?, created.databases);
    let named = DatabaseId::default().to_string();
    sqlx::query(
        "INSERT INTO tachyon_apps_database_manager.objects (id, tenant_id, object_name) VALUES (?, ?, 'Mine')",
    )
    .bind(&named)
    .bind(&tenant)
    .execute(&pool)
    .await?;
    refused["database_id"] = json!(named);
    post_json(&client, &base, refused, StatusCode::FORBIDDEN).await?;
    let left = database_ids(&pool, &tenant).await?;
    assert_eq!(left.len(), 2);
    assert!(left.contains(&named));

    let _ = shutdown.send(());
    Ok(())
}
