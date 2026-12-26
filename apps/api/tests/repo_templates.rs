//! Repository templates: publishing in one organization, installing in
//! another, and what is left when an install fails.

#[path = "util/ga_server.rs"]
pub mod ga_server;

use ga_server::{
    create_database_repo, create_organization, create_test_client, delete,
    get_json, library_dsn, post_json, put_json, request_text,
    setup_test_server, string_field, unique_suffix, LIBRARY_TENANT_ID,
    OUTSIDER_TOKEN, REVIEWER_TOKEN, TOKEN, USER_ID,
};
use pretty_assertions::assert_eq;
use reqwest::{Client, Method, StatusCode as Code};
use serde_json::{json, Value};
use sqlx::MySqlPool;
use std::{collections::HashSet, time::Duration};

/// What an install creates, counted for one organization.
#[derive(Debug, PartialEq)]
struct Rows {
    repos: i64,
    databases: i64,
    properties: i64,
}

const NOTHING: Rows = Rows {
    repos: 0,
    databases: 0,
    properties: 0,
};

async fn rows(pool: &MySqlPool, org: &str) -> anyhow::Result<Rows> {
    let tenant: String = sqlx::query_scalar(
        "SELECT id FROM organizations WHERE username = ?",
    )
    .bind(org)
    .fetch_one(pool)
    .await?;
    let count = |sql: &'static str| {
        sqlx::query_scalar::<_, i64>(sql)
            .bind(tenant.clone())
            .fetch_one(pool)
    };
    Ok(Rows {
        repos: count("SELECT COUNT(*) FROM repos WHERE org_id = ?").await?,
        databases: count("SELECT COUNT(*) FROM tachyon_apps_database_manager.objects WHERE tenant_id = ?").await?,
        properties: count("SELECT COUNT(*) FROM tachyon_apps_database_manager.fields WHERE tenant_id = ?").await?,
    })
}

async fn library_pool() -> anyhow::Result<MySqlPool> {
    Ok(MySqlPool::connect(&library_dsn()?.to_string()).await?)
}

/// Install with the slugs of the template, after `prefix`.
fn install_request(template: &Value, prefix: &str) -> Value {
    let repos: Vec<_> = template["manifest"]["repos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|repo| {
            json!({
                "id": repo["id"], "name": repo["name"],
                "slug": format!("{prefix}{}", repo["slug"].as_str().unwrap()),
            })
        })
        .collect();
    json!({
        "templateId": template["id"], "revision": template["revision"],
        "repos": repos, "isPublic": false,
    })
}

/// Read a template with a credential that is not valid.
async fn read_template(
    client: &Client,
    server: &str,
    id: &str,
) -> anyhow::Result<Value> {
    let response = client
        .get(format!("{server}/v1beta/templates/{id}"))
        .bearer_auth("expired")
        .send()
        .await?;
    assert_eq!(response.status(), Code::OK);
    Ok(response.json().await?)
}

fn content(title: &str, manifest: &Value) -> Value {
    json!({
        "title": title, "description": "For a small team",
        "category": "project", "manifest": manifest,
    })
}

fn text_manifest(repos: &[&str]) -> Value {
    let repos: Vec<_> = repos
        .iter()
        .enumerate()
        .map(|(index, slug)| {
            json!({
                "id": format!("db_{}", index + 1), "name": slug, "slug": slug,
                "properties": [{
                    "id": format!("prop_{}_1", index + 1), "name": "id",
                    "displayName": "ID", "type": "ID",
                    "meta": {"auto_generate": true},
                }],
            })
        })
        .collect();
    json!({"schemaVersion": 1, "repos": repos})
}

/// Every `db_`, `prop_` and `op_` id anywhere in a value.
fn schema_ids(value: &Value) -> HashSet<String> {
    let text = value.to_string();
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|word| {
            ["db_", "prop_", "op_"].iter().any(|p| word.starts_with(p))
        })
        .map(str::to_owned)
        .collect()
}

#[tokio::test]
async fn a_template_goes_from_one_organization_to_another(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let pool = library_pool().await?;
    let publisher = create_organization(&client, &server).await?;
    let publisher_url = format!("{server}/v1beta/orgs/{publisher}");
    let source_repos = format!("{server}/v1beta/repos/{publisher}");

    // The official template gives the publisher something to start with.
    let official =
        read_template(&client, &server, "issue-management-en").await?;
    assert_eq!(official["publisher"], Value::Null);
    let installed = post_json(
        &client,
        &format!("{publisher_url}/template-installs"),
        install_request(&official, ""),
        Code::OK,
    )
    .await?;
    let slugs: Vec<_> = installed["repos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|repo| string_field(repo, "username").unwrap())
        .collect();
    assert_eq!(slugs, ["issues", "projects", "cycles", "initiatives"]);

    // Installing and exporting are each other's inverse: every column,
    // option, relation, view and body arrived, in the same order.
    let drafts = format!("{publisher_url}/template-drafts");
    let draft =
        post_json(&client, &drafts, json!({"repos": slugs}), Code::OK)
            .await?;
    assert_eq!(draft["warnings"], json!([]));
    assert_eq!(draft["manifest"], official["manifest"]);

    // A record, and a relation to a repository that is not published.
    let secret =
        create_database_repo(&client, &server, &publisher, "secret-notes")
            .await?;
    post_json(
        &client,
        &format!("{source_repos}/issues/properties"),
        json!({
            "name": "notes", "property_type": "relation",
            "database_id": secret.databases[0],
        }),
        Code::OK,
    )
    .await?;
    let without_cycles =
        json!({"repos": ["issues", "projects", "initiatives"]});
    let partial =
        post_json(&client, &drafts, without_cycles, Code::OK).await?;
    let warnings = partial["warnings"].as_array().unwrap();
    let relations: Vec<_> = warnings
        .iter()
        .filter(|w| w["code"] == "relation_outside_selection")
        .map(|w| (&w["repo"], &w["name"], &w["targetRepo"]))
        .collect();
    assert_eq!(
        relations,
        [
            (&json!("issues"), &json!("Cycle"), &json!("cycles")),
            (&json!("issues"), &json!("notes"), &json!("secret-notes")),
        ]
    );
    assert!(warnings.iter().any(|w| w["code"] == "view_changed"
        && w["repo"] == "issues"
        && w["name"] == "This cycle"));
    let text = partial.to_string();
    assert!(!text.contains(&secret.databases[0]), "{text}");

    // The publisher reviews the draft, renames a column and publishes.
    let draft =
        post_json(&client, &drafts, json!({"repos": slugs}), Code::OK)
            .await?;
    let mut manifest = draft["manifest"].clone();
    manifest["repos"][0]["properties"][2]["displayName"] = json!("State");
    let title = format!("Team tasks {}", unique_suffix());
    let card = post_json(
        &client,
        &format!("{publisher_url}/templates"),
        content(&title, &manifest),
        Code::OK,
    )
    .await?;
    let id = string_field(&card, "id")?;
    assert!(id.starts_with("tpl_"));
    assert_eq!(card["revision"], 1);
    assert_eq!(card["publisher"]["username"], json!(publisher));
    assert_eq!(
        card["repoNames"],
        json!(["Issues", "Projects", "Cycles", "Initiatives"])
    );

    // Anyone can find it, and learns nothing about who made it.
    let template = read_template(&client, &server, &id).await?;
    assert_eq!(template["manifest"], manifest);
    let text = template.to_string();
    let tenant: String = sqlx::query_scalar(
        "SELECT id FROM organizations WHERE username = ?",
    )
    .bind(&publisher)
    .fetch_one(&pool)
    .await?;
    for private in [USER_ID, &tenant, "secret-notes", &secret.databases[0]]
    {
        assert!(!text.contains(private), "{private}");
    }
    let page: Value = client
        .get(format!("{server}/v1beta/templates"))
        .query(&[("q", &title.to_uppercase()), ("org", &publisher)])
        .send()
        .await?
        .json()
        .await?;
    assert_eq!(
        page,
        json!({"featured": [], "items": [card], "nextCursor": null})
    );

    // The template is a copy: it outlives the repositories it came from.
    for slug in &slugs {
        delete(
            &client,
            &format!("{source_repos}/{slug}"),
            Code::NO_CONTENT,
        )
        .await?;
    }

    let installer = create_organization(&client, &server).await?;
    let installed = post_json(
        &client,
        &format!("{server}/v1beta/orgs/{installer}/template-installs"),
        install_request(&template, "team-"),
        Code::OK,
    )
    .await?;
    let repos = format!("{server}/v1beta/repos/{installer}");
    let mut properties = vec![];
    let mut views = vec![];
    let mut databases = HashSet::new();
    for (index, repo) in
        installed["repos"].as_array().unwrap().iter().enumerate()
    {
        let slug = string_field(repo, "username")?;
        assert_eq!(
            repo["templateRepoId"],
            json!(format!("db_{}", index + 1))
        );
        let stored =
            get_json(&client, &format!("{repos}/{slug}"), Code::OK).await?;
        assert_eq!(stored["id"], repo["id"]);
        assert_eq!(stored["is_public"], false);
        databases.extend(schema_ids(&stored["databases"]));
        properties.push(
            get_json(
                &client,
                &format!("{repos}/{slug}/properties"),
                Code::OK,
            )
            .await?,
        );
        views.push(
            get_json(&client, &format!("{repos}/{slug}/views"), Code::OK)
                .await?["items"]
                .clone(),
        );
    }
    let state = &properties[0][2];
    assert_eq!(
        (&state["name"], &state["display_name"]),
        (&json!("status"), &json!("State"))
    );
    let names: Vec<_> = views[0]
        .as_array()
        .unwrap()
        .iter()
        .map(|view| view["definition"]["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Board", "This cycle", "My issues", "All issues"]);

    // Relations and views refer to the new organization's ids only.
    let mut known = schema_ids(&json!(properties));
    assert!(known
        .iter()
        .filter(|id| id.starts_with("db_"))
        .all(|id| databases.contains(id)));
    known.extend(databases);
    let used = schema_ids(&json!(views));
    assert!(used.len() > 10);
    assert_eq!(used.difference(&known).collect::<Vec<_>>(), [""; 0]);
    // Deleting the organization takes its templates with it.
    delete(&client, &publisher_url, Code::NO_CONTENT).await?;
    get_json(
        &client,
        &format!("{server}/v1beta/templates/{id}"),
        Code::NOT_FOUND,
    )
    .await?;
    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn publishing_needs_rights_and_the_current_revision(
) -> anyhow::Result<()> {
    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let pool = library_pool().await?;
    let org = create_organization(&client, &server).await?;
    let other = create_organization(&client, &server).await?;
    let private =
        create_database_repo(&client, &server, &org, "ledger").await?;
    create_database_repo(&client, &server, &org, "people").await?;
    let base = format!("{server}/v1beta/orgs/{org}");
    let drafts = format!("{base}/template-drafts");
    let both = json!({"repos": ["people", "ledger"]});

    // Editing rights are needed on every repository, not on most of them.
    *auth.denied_resource.lock().unwrap() =
        Some(format!("trn:library:repo:{}", private.id));
    post_json(&client, &drafts, both.clone(), Code::FORBIDDEN).await?;
    *auth.denied_resource.lock().unwrap() = None;
    post_json(&client, &drafts, both, Code::OK).await?;
    for (repos, status) in [
        (json!([]), Code::BAD_REQUEST),
        (json!(["people", "people"]), Code::BAD_REQUEST),
        (json!(["people", "nobody"]), Code::NOT_FOUND),
    ] {
        post_json(&client, &drafts, json!({"repos": repos}), status)
            .await?;
    }

    let templates = format!("{base}/templates");
    let valid = content("People", &text_manifest(&["people"]));
    let mut unknown_category = valid.clone();
    unknown_category["category"] = json!("secret");
    let mut extra_field = valid.clone();
    extra_field["manifest"]["repos"][0]["isPublic"] = json!(true);
    let mut real_id = valid.clone();
    real_id["manifest"]["repos"][0]["id"] = json!(private.databases[0]);
    let mut too_long = valid.clone();
    too_long["title"] = json!("x".repeat(101));
    for invalid in [unknown_category, extra_field, real_id, too_long] {
        post_json(&client, &templates, invalid, Code::BAD_REQUEST).await?;
    }
    let too_large = json!({"title": "x".repeat(2 * 1024 * 1024)});
    post_json(&client, &templates, too_large, Code::BAD_REQUEST).await?;

    let install = json!({
        "templateId": "crm-en", "revision": 1, "repos": [],
    });
    for (path, body) in [
        ("templates", valid.clone()),
        ("template-drafts", json!({"repos": ["people"]})),
        ("template-installs", install),
    ] {
        for (token, status) in [
            (None, Code::UNAUTHORIZED),
            (Some(OUTSIDER_TOKEN), Code::FORBIDDEN),
        ] {
            let mut request =
                client.post(format!("{base}/{path}")).json(&body);
            if let Some(token) = token {
                request = request
                    .bearer_auth(token)
                    .header("x-platform-id", LIBRARY_TENANT_ID);
            }
            assert_eq!(request.send().await?.status(), status, "{path}");
        }
    }

    let first =
        post_json(&client, &templates, valid.clone(), Code::OK).await?;
    let id = string_field(&first, "id")?;
    let public = format!("{server}/v1beta/templates/{id}");

    // Only the current revision can be replaced, by any editor of the
    // organization and by nobody else.
    let mut next = valid.clone();
    next["title"] = json!("People and teams");
    let item = |org: &str, revision: u32| {
        format!(
            "{server}/v1beta/orgs/{org}/templates/{id}?revision={revision}"
        )
    };
    put_json(&client, &item(&other, 1), next.clone(), Code::CONFLICT)
        .await?;
    let updated =
        put_json(&client, &item(&org, 1), next.clone(), Code::OK).await?;
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["title"], "People and teams");
    put_json(&client, &item(&org, 1), next.clone(), Code::CONFLICT).await?;
    delete(&client, &item(&org, 1), Code::CONFLICT).await?;
    delete(&client, &item(&other, 2), Code::CONFLICT).await?;

    // A takedown looks like an unknown template, also after an update.
    let list = format!("{server}/v1beta/templates?org={org}");
    let listed = |page: &Value| page["items"].as_array().unwrap().len();
    assert_eq!(listed(&get_json(&client, &list, Code::OK).await?), 1);
    sqlx::query(
        "UPDATE repo_templates SET hidden_at = CURRENT_TIMESTAMP(6) WHERE id = ?",
    )
    .bind(&id)
    .execute(&pool)
    .await?;
    let hidden = get_json(&client, &public, Code::NOT_FOUND).await?;
    let unknown = get_json(
        &client,
        &format!(
            "{server}/v1beta/templates/tpl_01jxxxxxxxxxxxxxxxxxxxxxxx"
        ),
        Code::NOT_FOUND,
    )
    .await?;
    assert_eq!(hidden, unknown);
    put_json(&client, &item(&org, 2), next, Code::OK).await?;
    get_json(&client, &public, Code::NOT_FOUND).await?;
    assert_eq!(listed(&get_json(&client, &list, Code::OK).await?), 0);
    post_json(
        &client,
        &format!("{base}/template-installs"),
        json!({
            "templateId": id, "revision": 3,
            "repos": [{"id": "db_1", "name": "People", "slug": "people2"}],
        }),
        Code::NOT_FOUND,
    )
    .await?;
    delete(&client, &item(&org, 3), Code::NO_CONTENT).await?;

    // Another member of the organization may publish as well.
    let response = client
        .post(&templates)
        .bearer_auth(REVIEWER_TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .json(&valid)
        .send()
        .await?;
    assert_eq!(response.status(), Code::OK);

    // Up to 50 for each organization.
    sqlx::query("INSERT INTO repo_templates (id, org_id, created_by, title, description, category, repo_names, manifest) WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 49) SELECT CONCAT('tpl_', LEFT(MD5(CONCAT(UUID(), i)), 26)), org_id, 'test', 'Copy', '', category, repo_names, manifest FROM repo_templates JOIN n WHERE org_id = (SELECT id FROM organizations WHERE username = ?)")
        .bind(&org)
        .execute(&pool)
        .await?;
    post_json(&client, &templates, valid, Code::BAD_REQUEST).await?;

    // Pages neither repeat nor skip a template.
    let mut seen = HashSet::new();
    let mut cursor = String::new();
    loop {
        let page = get_json(
            &client,
            &format!("{list}&limit=20&cursor={cursor}"),
            Code::OK,
        )
        .await?;
        for card in page["items"].as_array().unwrap() {
            assert!(seen.insert(string_field(card, "id")?));
        }
        match page["nextCursor"].as_str() {
            Some(next) => cursor = next.to_owned(),
            None => break,
        }
    }
    assert_eq!(seen.len(), 50);

    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn the_gallery_lists_official_templates_in_the_readers_language(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let list = format!("{server}/v1beta/templates");
    let featured = |page: Value| -> Vec<String> {
        page["featured"]
            .as_array()
            .unwrap()
            .iter()
            .map(|card| string_field(card, "id").unwrap())
            .collect()
    };
    for (query, expected) in [
        ("lang=ja-JP&category=sales", vec!["crm-ja"]),
        ("lang=pt-BR&q=INITIATIVES", vec!["issue-management-en"]),
        ("lang=en&q=&category=knowledge", vec![]),
        ("lang=en&cursor=tpl_0", vec![]),
    ] {
        let page =
            get_json(&client, &format!("{list}?{query}"), Code::OK).await?;
        assert_eq!(featured(page), expected, "{query}");
    }
    for query in ["category=secret", "limit=0", "limit=51", "cursor=rp_1"] {
        get_json(&client, &format!("{list}?{query}"), Code::BAD_REQUEST)
            .await?;
    }
    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn a_failed_install_leaves_nothing_behind() -> anyhow::Result<()> {
    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let pool = library_pool().await?;
    let org = create_organization(&client, &server).await?;
    let base = format!("{server}/v1beta/orgs/{org}");
    let installs = format!("{base}/template-installs");
    let official =
        read_template(&client, &server, "issue-management-en").await?;
    let request = install_request(&official, "");
    let message = |body: &Value| string_field(body, "message").unwrap();

    // A changed template names none of the requested slugs, even one that
    // is an ordinary word.
    let mut stale = request.clone();
    stale["revision"] = json!(99);
    stale["repos"][0]["slug"] = json!("template");
    let changed =
        post_json(&client, &installs, stale, Code::CONFLICT).await?;
    let changed = message(&changed);
    for slug in ["template", "projects", "cycles", "initiatives"] {
        assert!(!changed.contains(slug), "{changed}");
    }

    let mut incomplete = request.clone();
    incomplete["repos"].as_array_mut().unwrap().pop();
    post_json(&client, &installs, incomplete, Code::BAD_REQUEST).await?;
    let mut repeated = request.clone();
    repeated["repos"][1]["slug"] = json!("ISSUES");
    post_json(&client, &installs, repeated, Code::BAD_REQUEST).await?;
    assert_eq!(rows(&pool, &org).await?, NOTHING);

    // The third of four grants is refused.
    {
        let mut grants = auth.grants.lock().unwrap();
        grants.required = true;
        grants.limit = Some(2);
    }
    post_json(&client, &installs, request.clone(), Code::FORBIDDEN).await?;
    assert_eq!(rows(&pool, &org).await?, NOTHING);
    {
        let mut grants = auth.grants.lock().unwrap();
        assert_eq!(grants.attached.len(), 2);
        // The refused one too: a refusal can also be a lost answer.
        assert_eq!(grants.detached.len(), 3);
        assert_eq!(grants.detached[..2], grants.attached);
        *grants = ga_server::ScopedGrants {
            required: true,
            ..Default::default()
        };
    }

    // The database treats these two names as equal, which only the final
    // transaction finds out, after it wrote the first repository.
    let mut manifest = text_manifest(&["alpha", "beta"]);
    manifest["repos"][1]["richTextTemplates"] = json!([
        {"name": "ブログ", "richText": []},
        {"name": "ぶろぐ", "richText": []},
    ]);
    manifest["repos"][0]["properties"].as_array_mut().unwrap().extend([
        json!({"id": "prop_1_2", "name": "beta", "displayName": "Beta",
               "type": "RELATION", "meta": {"database_id": "db_2"}}),
        json!({"id": "prop_1_3", "name": "total", "displayName": "Total",
               "type": "ROLLUP", "meta": rollup("prop_1_2", "prop_2_2")}),
    ]);
    manifest["repos"][1]["properties"].as_array_mut().unwrap().extend([
        json!({"id": "prop_2_2", "name": "points", "displayName": "Points",
               "type": "INTEGER", "meta": null}),
        json!({"id": "prop_2_3", "name": "alpha", "displayName": "Alpha",
               "type": "RELATION", "meta": {"database_id": "db_1"}}),
    ]);
    let card = post_json(
        &client,
        &format!("{base}/templates"),
        content("Two of a kind", &manifest),
        Code::OK,
    )
    .await?;
    let id = string_field(&card, "id")?;
    let template = read_template(&client, &server, &id).await?;
    let failed = post_json(
        &client,
        &installs,
        install_request(&template, ""),
        Code::BAD_REQUEST,
    )
    .await?;
    assert!(message(&failed).contains("body templates"), "{failed}");
    assert_eq!(rows(&pool, &org).await?, NOTHING);
    {
        let grants = auth.grants.lock().unwrap();
        assert_eq!(grants.attached.len(), 2);
        assert_eq!(grants.detached, grants.attached);
    }

    // Nothing in the way of trying again. Of several at once, one wins and
    // the others leave nothing.
    let send = || {
        client
            .post(&installs)
            .bearer_auth(TOKEN)
            .header("x-platform-id", LIBRARY_TENANT_ID)
            .json(&request)
            .send()
    };
    let (a, b, c) = tokio::join!(send(), send(), send());
    let mut statuses = [a?.status(), b?.status(), c?.status()];
    statuses.sort();
    assert_eq!(statuses, [Code::OK, Code::CONFLICT, Code::CONFLICT]);
    let before = rows(&pool, &org).await?;
    assert_eq!((before.repos, before.databases), (4, 4));
    let mut second = request;
    second["repos"][0]["slug"] = json!("new-issues");
    second["repos"][2]["slug"] = json!("CYCLES");
    let taken =
        post_json(&client, &installs, second, Code::CONFLICT).await?;
    let taken = message(&taken);
    let words: HashSet<_> = taken
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
        .collect();
    for slug in ["projects", "CYCLES", "initiatives"] {
        assert!(words.contains(slug), "{taken}");
    }
    assert!(!words.contains("new-issues"), "{taken}");
    assert_eq!(rows(&pool, &org).await?, before);

    let _ = shutdown.send(());
    Ok(())
}

fn rollup(relation: &str, target: &str) -> Value {
    json!({
        "relation_property_id": relation, "target_property_id": target,
        "function": "sum", "decimal": {"precision": 28, "scale": 2},
    })
}

/// The largest template that is allowed: 10 repositories with 15 columns
/// each, a third of them relations or computed.
#[tokio::test]
async fn the_largest_template_can_be_installed() -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let pool = library_pool().await?;
    let org = create_organization(&client, &server).await?;
    let base = format!("{server}/v1beta/orgs/{org}");
    let slugs: Vec<_> = (1..=10).map(|n| format!("repo-{n}")).collect();
    let mut manifest = text_manifest(
        &slugs.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    for (index, repo) in manifest["repos"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        let number = index + 1;
        let next = number % 10 + 1;
        let properties = repo["properties"].as_array_mut().unwrap();
        for column in 2..=15 {
            let (typ, meta) = match column {
                2 => ("RICH_TEXT", Value::Null),
                3 => ("INTEGER", Value::Null),
                4 | 5 => {
                    let items: Vec<_> = (1..=20)
                        .map(|n| {
                            json!({
                                "id": format!("op_{number}_{column}_{n}"),
                                "key": format!("option-{n}"),
                                "name": format!("Option {n}"),
                            })
                        })
                        .collect();
                    ("SELECT", json!({"items": items}))
                }
                6..=8 => (
                    "RELATION",
                    json!({"database_id": format!("db_{next}")}),
                ),
                9 | 10 => (
                    "ROLLUP",
                    rollup(
                        &format!("prop_{number}_6"),
                        &format!("prop_{next}_3"),
                    ),
                ),
                _ => ("STRING", Value::Null),
            };
            properties.push(json!({
                "id": format!("prop_{number}_{column}"),
                "name": format!("column-{column}"),
                "displayName": format!("Column {column}"),
                "type": typ, "meta": meta,
            }));
        }
    }
    let card = post_json(
        &client,
        &format!("{base}/templates"),
        content("Largest", &manifest),
        Code::OK,
    )
    .await?;
    let id = string_field(&card, "id")?;
    let template = read_template(&client, &server, &id).await?;
    let questions = || async {
        sqlx::query_as::<_, (String, String)>(
            "SHOW GLOBAL STATUS LIKE 'Questions'",
        )
        .fetch_one(&pool)
        .await
        .map(|(_, count)| count.parse::<u64>().unwrap())
    };
    let before = questions().await?;
    let started = std::time::Instant::now();
    post_json(
        &client,
        &format!("{base}/template-installs"),
        install_request(&template, ""),
        Code::OK,
    )
    .await?;
    eprintln!(
        "150 properties installed in {:?} with {} statements",
        started.elapsed(),
        questions().await? - before
    );
    assert_eq!(
        rows(&pool, &org).await?,
        Rows {
            repos: 10,
            databases: 10,
            properties: 150
        }
    );
    // A client that gives up does not stop an install half way.
    let sent = client
        .post(format!("{base}/template-installs"))
        .bearer_auth(TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .timeout(Duration::from_millis(250))
        .json(&install_request(&template, "again-"))
        .send()
        .await;
    assert!(sent.is_err_and(|error| error.is_timeout()));
    let mut waited = 0;
    while rows(&pool, &org).await?.repos == 10 && waited < 60 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        waited += 1;
    }
    assert_eq!(
        rows(&pool, &org).await?,
        Rows {
            repos: 20,
            databases: 20,
            properties: 300
        }
    );

    let page = request_text(
        &client,
        &format!("{server}/v1beta/repos/{org}/repo-10/properties"),
        Method::GET,
        None,
        Code::OK,
    )
    .await?;
    assert!(page.contains("Column 15"));
    let _ = shutdown.send(());
    Ok(())
}
