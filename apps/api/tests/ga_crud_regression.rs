extern crate library_api;

#[path = "util/ga_server.rs"]
pub mod ga_server;

use ga_server::{
    create_test_client, delete, get_json, post_json, put_json,
    request_text, setup_test_server, string_field, unique_suffix,
    DENIED_TOKEN, LIBRARY_TENANT_ID, OUTSIDER_TOKEN, TOKEN, USER_ID,
};
use reqwest::{Client, Method, StatusCode};
use serde_json::{json, Value};
use value_object::DatabaseUrl;

#[tokio::test]
async fn workload_identity_checks_scope_and_revocation(
) -> anyhow::Result<()> {
    let (server, shutdown, auth) = setup_test_server().await?;
    let client = create_test_client();
    let org = ga_server::create_organization(&client, &server).await?;
    let org_url = format!("{server}/v1beta/orgs/{org}");
    let repo = "private-docs";
    let created = post_json(
        &client,
        &format!("{server}/v1beta/repos/{org}"),
        json!({"name":"Private docs","username":repo,"is_public":false}),
        StatusCode::OK,
    )
    .await?;
    let tenant = string_field(&created, "organization_id")?;
    let repo_url = format!("{server}/v1beta/repos/{org}/{repo}");
    let bind = |actions: &[&str]| {
        *auth.workload.lock().unwrap() = Some(ga_server::WorkloadBinding {
            tenant: tenant.to_string(),
            actions: actions.iter().map(|a| a.to_string()).collect(),
        });
    };
    let token = ga_server::workload_token();
    let read = || client.get(&repo_url).bearer_auth(&token);
    let write = || {
        let body = json!({
            "name": "Published by CI",
            "description": "updated",
            "is_public": false,
            "tags": []
        });
        client.put(&repo_url).bearer_auth(&token).json(&body)
    };
    bind(&["library:ViewRepo"]);
    auth.policy_checks.lock().unwrap().clear();

    // REST resolves the target tenant from the organization in the path.
    let private: Value =
        read().send().await?.error_for_status()?.json().await?;
    assert_eq!(private["id"], created["id"]);
    assert_eq!(
        read()
            .header("x-operator-id", LIBRARY_TENANT_ID)
            .send()
            .await?
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        read()
            .header("x-operator-id", &tenant)
            .header("x-operator-id", &tenant)
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    // A valid account policy cannot broaden the binding's action ceiling.
    assert_eq!(write().send().await?.status(), StatusCode::FORBIDDEN);

    let graphql = || {
        let query = r#"query($org:String!, $repo:String!) {
            repo(orgUsername:$org, repoUsername:$repo) { id username }
        }"#;
        client
            .post(format!("{server}/v1/graphql"))
            .bearer_auth(&token)
            .json(&json!({
                "query":query, "variables":{"org":org,"repo":repo}
            }))
    };
    assert_eq!(graphql().send().await?.status(), StatusCode::UNAUTHORIZED);
    let data: Value = graphql()
        .header("x-operator-id", &tenant)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(data["data"]["repo"]["id"], created["id"], "{data}");

    let mcp = |tool: &str, arguments: Value| {
        client
            .post(format!("{server}/mcp"))
            .bearer_auth(&token)
            .json(&json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": tool, "arguments": arguments}
            }))
    };
    let content = |response: Value| -> anyhow::Result<Value> {
        Ok(serde_json::from_str(
            response["result"]["content"][0]["text"]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("MCP failed: {response}"))?,
        )?)
    };
    let me = content(
        mcp("get_me", json!({}))
            .header("x-operator-id", &tenant)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?,
    )?;
    assert_eq!(me["type"], "workload_identity");
    assert_eq!(me["id"], ga_server::WORKLOAD_ID);
    assert_eq!(me["tenantId"], tenant);
    let list = content(
        mcp("list_repos", json!({"org":org}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?,
    )?;
    assert_eq!(list["repos"][0]["id"], created["id"], "{list}");
    {
        let checks = auth.policy_checks.lock().unwrap();
        assert!(checks.len() >= 3, "{checks:?}");
        for check in checks.iter() {
            assert_eq!(
                check.authorization,
                Some(format!("Bearer {token}"))
            );
            assert_eq!(check.operator_id.as_deref(), Some(tenant.as_str()));
            assert_eq!(check.actions, ["library:ViewRepo"]);
        }
    }

    // Shared views require the same grant as their repository. A read-only
    // workload must neither see editing controls nor be able to save a view.
    let views = format!("{repo_url}/views");
    let get_views = || client.get(&views).bearer_auth(&token);
    let save_view = || {
        client
            .post(&views)
            .bearer_auth(&token)
            .json(&json!({"type":"list","name":"Published by CI"}))
    };
    let listed: Value =
        get_views().send().await?.error_for_status()?.json().await?;
    assert_eq!(listed["canEdit"], false);
    assert_eq!(save_view().send().await?.status(), StatusCode::FORBIDDEN);

    // An actual resource denial also removes private metadata from lists.
    *auth.denied_resource.lock().unwrap() = Some(format!(
        "trn:library:repo:{}",
        string_field(&created, "id")?
    ));
    let hidden: Value = client
        .get(&org_url)
        .bearer_auth(&token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(hidden["repos"], json!([]));
    let search = content(
        mcp("search_repos", json!({"org":org,"query":"Private"}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?,
    )?;
    assert_eq!(search["repos"], json!([]));
    assert_eq!(read().send().await?.status(), StatusCode::FORBIDDEN);
    *auth.denied_resource.lock().unwrap() = None;

    let args = json!({
        "org": org, "repo": repo, "name": "CI output", "property_data": []
    });
    let refused: Value = mcp("create_data", args.clone())
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert!(
        refused["error"].is_object()
            || refused["result"]["isError"] == true,
        "{refused}"
    );
    bind(&["library:UpdateRepo", "library:ViewRepo"]);
    assert_eq!(save_view().send().await?.status(), StatusCode::OK);
    let updated: Value =
        write().send().await?.error_for_status()?.json().await?;
    assert_eq!(updated["name"], "Published by CI");
    let record = content(
        mcp("create_data", args)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?,
    )?;
    assert_eq!(record["data"]["title"], "CI output", "{record}");
    let id = string_field(&record["data"], "id")?;
    let args = json!({"org": org, "repo": repo, "data_id": id});
    let saved = content(
        mcp("get_data", args)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?,
    )?;
    assert_eq!(saved["data"]["id"], id);
    assert_eq!(saved["data"]["title"], "CI output");
    assert!(auth
        .policy_checks
        .lock()
        .unwrap()
        .iter()
        .any(|check| check.actions == ["library:UpdateRepo"]
            && check.authorization == Some(format!("Bearer {token}"))));

    // Simulate binding revocation without waiting for the JWT to expire.
    *auth.workload.lock().unwrap() = None;
    assert_eq!(read().send().await?.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        get_views().send().await?.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        graphql()
            .header("x-operator-id", &tenant)
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        mcp("list_repos", json!({"org":org})).send().await?.status(),
        StatusCode::UNAUTHORIZED
    );
    shutdown.send(()).ok();
    Ok(())
}

/// Exercise the same HTTP transport a plugin uses, including authentication,
/// tenant discovery, private reads, structured patches and retries.
#[tokio::test]
async fn mcp_authenticated_core_workflow_is_stable() -> anyhow::Result<()> {
    std::env::set_var("LIBRARY_MCP_SSE_ENABLED", "true");
    let (server, shutdown, auth_state) = setup_test_server().await?;
    std::env::remove_var("LIBRARY_MCP_SSE_ENABLED");
    let client = create_test_client();
    let suffix = unique_suffix();
    let org = format!("ga-mcp-org-{suffix}");
    let repo = format!("ga-mcp-repo-{suffix}");

    let catalog: Value =
        mcp_rpc(&client, &server, Some(TOKEN), "tools/list", json!({}))
            .await?
            .json()
            .await?;
    for tool in catalog["result"]["tools"].as_array().unwrap() {
        let name = tool["name"].as_str().unwrap();
        if tool["annotations"]["readOnlyHint"] == false
            || ["get_me", "list_orgs", "search_repos"].contains(&name)
        {
            let response = mcp_rpc(
                &client,
                &server,
                None,
                "tools/call",
                json!({"name":name,"arguments":{}}),
            )
            .await?;
            assert_eq!(
                response.status(),
                StatusCode::UNAUTHORIZED,
                "auth challenge for {name}"
            );
            assert!(response
                .headers()
                .get("www-authenticate")
                .unwrap()
                .to_str()?
                .contains("resource_metadata="));
        }
    }
    let expired = mcp_rpc(
        &client,
        &server,
        Some("invalid-token"),
        "tools/list",
        json!({}),
    )
    .await?;
    assert_eq!(expired.status(), StatusCode::UNAUTHORIZED);

    let me = mcp_call(&client, &server, "get_me", json!({})).await?;
    assert_eq!(me["id"], USER_ID);
    assert_eq!(me["type"], "user");
    let created_org = mcp_call(&client, &server, "create_org", json!({
        "name":"MCP test organization", "username":org, "description":"keep this", "website":"https://example.com/mcp"
    })).await?;
    let org_id = created_org["organization"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let orgs = mcp_call(&client, &server, "list_orgs", Value::Null).await?;
    assert!(orgs["organizations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["id"] == org_id));

    let changed_org = mcp_call(
        &client,
        &server,
        "update_org",
        json!({"org":org,"name":"Renamed org"}),
    )
    .await?;
    assert_eq!(changed_org["organization"]["description"], "keep this");
    assert_eq!(
        changed_org["organization"]["website"],
        "https://example.com/mcp"
    );
    let cleared_org = mcp_call(
        &client,
        &server,
        "update_org",
        json!({"org":org,"website":null}),
    )
    .await?;
    assert_eq!(cleared_org["organization"]["name"], "Renamed org");
    assert!(cleared_org["organization"]["website"].is_null());

    mcp_call(&client, &server, "create_repo", json!({
        "org":org,"name":"MCP private repository","username":repo,"is_public":false,"skip_sample_data":true
    })).await?;
    let repos =
        mcp_call(&client, &server, "list_repos", json!({"org":org}))
            .await?;
    assert_eq!(repos["repos"].as_array().unwrap().len(), 1);
    let member_org =
        mcp_call(&client, &server, "get_org", json!({"org":org})).await?;
    assert_eq!(
        member_org["repos"], repos["repos"],
        "get_org lists what list_repos lists"
    );
    for token in [None, Some(OUTSIDER_TOKEN)] {
        let response: Value = mcp_rpc(
            &client,
            &server,
            token,
            "tools/call",
            json!({"name":"get_org","arguments":{"org":org}}),
        )
        .await?
        .json()
        .await?;
        let content: Value = serde_json::from_str(
            response["result"]["content"][0]["text"].as_str().unwrap(),
        )?;
        assert!(
            content["repos"].as_array().unwrap().is_empty(),
            "private repo metadata must not leak"
        );
    }
    let search = mcp_call(
        &client,
        &server,
        "search_repos",
        json!({"org":org,"query":"MCP"}),
    )
    .await?;
    assert_eq!(search["repos"].as_array().unwrap().len(), 1);

    let body = mcp_call(&client, &server, "create_property", json!({"org":org,"repo":repo,"name":"body","property_type":"markdown"})).await?;
    let body_id = body["property"]["id"].as_str().unwrap();
    let flag = mcp_call(&client, &server, "create_property", json!({"org":org,"repo":repo,"name":"published","property_type":"boolean"})).await?;
    let flag_id = flag["property"]["id"].as_str().unwrap();
    let location = mcp_call(&client, &server, "create_property", json!({"org":org,"repo":repo,"name":"place","property_type":"location","meta":{}})).await?;
    let location_id = location["property"]["id"].as_str().unwrap();
    let created = mcp_call(&client, &server, "create_data", json!({
        "org":org,"repo":repo,"name":"MCP test record","property_data":[
            {"property_id":body_id,"value_type":"markdown","value":"# Original"},
            {"property_id":flag_id,"value_type":"boolean","value":false},
            {"property_id":location_id,"value_type":"location","value":{"latitude":35.0,"longitude":139.0}}
        ]
    })).await?;
    let data_id = created["data"]["id"].as_str().unwrap();
    assert_eq!(created["data"]["record_version"], "1");
    assert_eq!(created["url"], created["data"]["url"]);
    assert!(created["url"].as_str().unwrap().contains(data_id));

    for name in ["get_data", "list_data", "search_data"] {
        let arguments = json!({"org":org,"repo":repo,"data_id":data_id,"query":"MCP test record"});
        let anonymous = mcp_rpc(
            &client,
            &server,
            None,
            "tools/call",
            json!({"name":name,"arguments":arguments}),
        )
        .await?;
        assert_eq!(
            anonymous.status(),
            StatusCode::UNAUTHORIZED,
            "anonymous private {name}"
        );
        // The public endpoint ignores credentials, so even the owner's
        // token must not open a private repository there.
        for token in [None, Some(TOKEN)] {
            let response = mcp_rpc_at(
                &client,
                &format!("{server}/mcp/public"),
                token,
                "tools/call",
                json!({"name":name,"arguments":arguments}),
            )
            .await?;
            assert_eq!(response.status(), StatusCode::OK);
            let body: Value = response.json().await?;
            assert_eq!(
                body["error"]["code"], -32001,
                "public endpoint, private {name}: {body}"
            );
        }
        let denied: Value = mcp_rpc(
            &client,
            &server,
            Some(DENIED_TOKEN),
            "tools/call",
            json!({"name":name,"arguments":arguments}),
        )
        .await?
        .json()
        .await?;
        assert_eq!(
            denied["error"]["code"], -32001,
            "denied private {name}: {denied}"
        );
        let allowed = mcp_call(&client, &server, name, arguments).await?;
        assert!(
            allowed["data"].is_object()
                || !allowed["data"].as_array().unwrap().is_empty()
        );
    }
    let updated = mcp_call(&client, &server, "update_data", json!({
        "org":org,"repo":repo,"data_id":data_id,"name":"MCP test record",
        "expected_record_version": "1",
        "property_data":[{"property_id":body_id,"value_type":"markdown","value":"# Updated"}]
    })).await?;
    assert_eq!(updated["data"]["record_version"], "2");
    let stale: Value = mcp_rpc(
        &client,
        &server,
        Some(TOKEN),
        "tools/call",
        json!({"name":"update_data","arguments":{
            "org":org,"repo":repo,"data_id":data_id,"name":"stale",
            "expected_record_version":"1"
        }}),
    )
    .await?
    .json()
    .await?;
    assert!(
        stale["error"].is_object() || stale["result"]["isError"] == true,
        "{stale}"
    );
    assert_eq!(updated["url"], updated["data"]["url"]);
    assert!(updated["url"].as_str().unwrap().contains(data_id));
    let read = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org,"repo":repo,"data_id":data_id}),
    )
    .await?;
    assert!(read["data"]["url"].as_str().unwrap().contains(data_id));
    assert_eq!(
        read["data"]["record_version"],
        updated["data"]["record_version"]
    );
    let values = read["data"]["property_data"].as_array().unwrap();
    assert_eq!(
        values.iter().find(|v| v["property_id"] == flag_id).unwrap()
            ["value"],
        false
    );
    assert_eq!(
        values
            .iter()
            .find(|v| v["property_id"] == location_id)
            .unwrap()["value"],
        json!({"latitude":35.0,"longitude":139.0})
    );
    assert_eq!(
        values.iter().find(|v| v["property_id"] == body_id).unwrap()
            ["value"],
        "# Updated"
    );
    assert!(read.get("versions").is_none());
    assert!(read.get("relations").is_none());
    assert!(read.get("comparison").is_none());
    let comparison = mcp_call(&client, &server, "get_data", json!({
        "org":org, "repo":repo, "data_id":data_id,
        "include_relations":true, "include_versions":true, "compare_version":"1"
    })).await?;
    assert_eq!(comparison["relations"]["items"], json!([]));
    assert_eq!(comparison["versions"]["items"][0]["recordVersion"], "1");
    assert_eq!(comparison["comparison"]["current"]["recordVersion"], "2");
    assert_eq!(comparison["comparison"]["compatible"], true);
    let original_body = comparison["comparison"]["properties"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["propertyId"] == body_id)
        .unwrap();
    assert_eq!(original_body["value"], "# Original");
    assert_eq!(original_body["currentValue"], "# Updated");
    for invalid in [
        json!({"restore_version":"1"}),
        json!({"restore_version":"1","expected_record_version":"2","name":"unexpected"}),
    ] {
        let mut args = json!({"org":org,"repo":repo,"data_id":data_id});
        args.as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        let rejected: Value = mcp_rpc(
            &client,
            &server,
            Some(TOKEN),
            "tools/call",
            json!({"name":"update_data","arguments":args}),
        )
        .await?
        .json()
        .await?;
        assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
    }
    let restored = mcp_call(
        &client,
        &server,
        "update_data",
        json!({
            "org":org,"repo":repo,"data_id":data_id,
            "restore_version":"1","expected_record_version":"2"
        }),
    )
    .await?;
    assert_eq!(restored["data"]["record_version"], "3");
    assert!(
        restored["data"]["property_data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["property_id"] == body_id
                && v["value"] == "# Original")
    );

    // Older clients authenticate on the GET stream and omit credentials on
    // POST /messages. Private reads must still use that caller's token.
    let mut stream = client
        .get(format!("{server}/sse"))
        .bearer_auth(TOKEN)
        .send()
        .await?;
    assert_eq!(stream.status(), StatusCode::OK);
    let endpoint_event = read_sse_event(&mut stream).await?;
    let endpoint = endpoint_event
        .lines()
        .find_map(|line| line.strip_prefix("data: "))
        .ok_or_else(|| anyhow::anyhow!("missing SSE endpoint"))?;
    let posted = client
        .post(format!("{server}{endpoint}"))
        .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{
            "name":"get_data","arguments":{"org":org,"repo":repo,"data_id":data_id}
        }}))
        .send()
        .await?;
    assert_eq!(posted.status(), StatusCode::ACCEPTED);
    let event = read_sse_event(&mut stream).await?;
    let response: Value = serde_json::from_str(
        event
            .lines()
            .find_map(|line| line.strip_prefix("data: "))
            .ok_or_else(|| anyhow::anyhow!("missing SSE result"))?,
    )?;
    assert!(response.get("error").is_none(), "{response}");
    let content: Value = serde_json::from_str(
        response["result"]["content"][0]["text"].as_str().unwrap(),
    )?;
    assert_eq!(content["data"]["id"], data_id);
    drop(stream);

    let source = mcp_call(&client, &server, "create_source", json!({"org":org,"repo":repo,"name":"Reference","url":"https://example.com/source"})).await?;
    let source_id = source["source"]["id"].as_str().unwrap();
    let retained = mcp_call(&client, &server, "update_source", json!({"org":org,"repo":repo,"source_id":source_id,"name":"Renamed reference"})).await?;
    assert_eq!(retained["source"]["url"], "https://example.com/source");
    let cleared = mcp_call(
        &client,
        &server,
        "update_source",
        json!({"org":org,"repo":repo,"source_id":source_id,"url":null}),
    )
    .await?;
    assert!(cleared["source"]["url"].is_null());

    let stable_id = database_manager::domain::DataId::default().to_string();
    let upsert_args = json!({"org":org,"repo":repo,"data_id":stable_id,"name":"Stable record","property_data":[]});
    let first =
        mcp_call(&client, &server, "upsert_data", upsert_args.clone())
            .await?;
    let retried =
        mcp_call(&client, &server, "upsert_data", upsert_args).await?;
    assert_eq!(first["outcome"], "created");
    assert_eq!(retried["outcome"], "updated");
    // A retried upsert is a second write, even with identical content.
    assert_eq!(first["data"]["record_version"], "1");
    assert_eq!(retried["data"]["record_version"], "2");
    assert_eq!(first["data"]["id"], retried["data"]["id"]);
    assert_eq!(first["url"], first["data"]["url"]);
    assert_eq!(retried["url"], retried["data"]["url"]);
    assert_eq!(first["url"], retried["url"]);
    let listed = mcp_call(
        &client,
        &server,
        "list_data",
        json!({"org":org,"repo":repo}),
    )
    .await?;
    assert_eq!(listed["paginator"]["total_items"], 2);

    for args in [
        json!({"org":org,"repo":repo,"page":0}),
        json!({"org":org,"repo":repo,"page_size":101}),
    ] {
        let invalid: Value = mcp_rpc(
            &client,
            &server,
            Some(TOKEN),
            "tools/call",
            json!({"name":"list_data","arguments":args}),
        )
        .await?
        .json()
        .await?;
        assert_eq!(invalid["error"]["code"], -32602);
    }
    let renamed_repo = format!("ga-mcp-renamed-{suffix}");
    let renamed = mcp_call(
        &client,
        &server,
        "rename_repo",
        json!({"org":org,"repo":repo,"new_username":renamed_repo}),
    )
    .await?;
    assert_eq!(renamed["repo"]["username"], renamed_repo);
    let after_rename = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org,"repo":renamed_repo,"data_id":data_id}),
    )
    .await?;
    assert_eq!(after_rename["data"]["id"], data_id);

    // The actual HTTP middleware must forward the caller credential and the
    // resolved org id to the permission service, not a synthetic tenant id.
    let checks = auth_state.policy_checks.lock().unwrap();
    let private_reads: Vec<_> = checks
        .iter()
        .filter(|check| {
            check
                .actions
                .iter()
                .any(|action| action == "library:ViewRepo")
        })
        .collect();
    assert!(!private_reads.is_empty());
    assert!(private_reads
        .iter()
        .any(|check| check.authorization.as_deref()
            == Some("Bearer mcp-denied-token")));
    assert!(
        private_reads
            .iter()
            .all(|check| check.operator_id.as_deref()
                == Some(org_id.as_str()))
    );
    assert!(private_reads
        .iter()
        .all(|check| check.authorization.as_deref()
            != Some("Bearer base-service-token")));
    drop(checks);

    mcp_call(
        &client,
        &server,
        "update_repo",
        json!({
            "org":org,"repo":renamed_repo,"is_public":true
        }),
    )
    .await?;
    let public: Value = mcp_rpc(
        &client, &server, None, "tools/call",
        json!({"name":"get_data","arguments":{"org":org,"repo":renamed_repo,"data_id":data_id}}),
    ).await?.json().await?;
    assert!(public.get("error").is_none(), "{public}");
    let public_data: Value = serde_json::from_str(
        public["result"]["content"][0]["text"].as_str().unwrap(),
    )?;
    assert_eq!(public_data["data"]["id"], data_id);
    let public_url = format!("{server}/mcp/public");
    let initialized =
        mcp_rpc_at(&client, &public_url, None, "initialize", json!({}))
            .await?;
    assert_eq!(initialized.status(), StatusCode::OK);
    let public: Value = mcp_rpc_at(
        &client, &public_url, None, "tools/call",
        json!({"name":"get_data","arguments":{"org":org,"repo":renamed_repo,"data_id":data_id}}),
    ).await?.json().await?;
    let public_data: Value = serde_json::from_str(
        public["result"]["content"][0]["text"].as_str().unwrap(),
    )?;
    assert_eq!(public_data["data"]["id"], data_id);
    for id in [data_id, stable_id.as_str()] {
        mcp_call(
            &client,
            &server,
            "delete_data",
            json!({"org":org,"repo":renamed_repo,"data_id":id}),
        )
        .await?;
    }
    mcp_call(
        &client,
        &server,
        "delete_repo",
        json!({"org":org,"repo":renamed_repo}),
    )
    .await?;
    shutdown.send(()).ok();
    Ok(())
}

async fn mcp_rpc(
    client: &Client,
    server: &str,
    token: Option<&str>,
    method: &str,
    params: Value,
) -> anyhow::Result<reqwest::Response> {
    mcp_rpc_at(client, &format!("{server}/mcp"), token, method, params)
        .await
}

async fn mcp_rpc_at(
    client: &Client,
    url: &str,
    token: Option<&str>,
    method: &str,
    params: Value,
) -> anyhow::Result<reqwest::Response> {
    let mut request = client.post(url).json(
        &json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}),
    );
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    Ok(request.send().await?)
}

async fn read_sse_event(
    response: &mut reqwest::Response,
) -> anyhow::Result<String> {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            bytes.extend_from_slice(&chunk);
            if bytes.windows(2).any(|window| window == b"\n\n") {
                return Ok(String::from_utf8(bytes)?);
            }
        }
        anyhow::bail!("SSE stream ended before an event")
    })
    .await?
}

async fn mcp_call(
    client: &Client,
    server: &str,
    name: &str,
    arguments: Value,
) -> anyhow::Result<Value> {
    let response = mcp_rpc(
        client,
        server,
        Some(TOKEN),
        "tools/call",
        json!({"name":name,"arguments":arguments}),
    )
    .await?;
    let status = response.status();
    let value: Value = response.json().await?;
    anyhow::ensure!(
        status == StatusCode::OK && value.get("error").is_none(),
        "MCP {name} failed ({status}): {value}"
    );
    Ok(serde_json::from_str(
        value["result"]["content"][0]["text"].as_str().ok_or_else(
            || anyhow::anyhow!("MCP {name} has no text result"),
        )?,
    )?)
}

/// A record-backed model and a plan go through both transports. The
/// simulated number comes from the accepted snapshot after the live
/// record has been edited.
#[tokio::test]
async fn scenarios_share_pinned_evidence_and_checks_with_mcp(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = format!("scenarios-{}", unique_suffix());
    let repo = "plans";
    mcp_call(
        &client,
        &server,
        "create_org",
        json!({"name":"Scenarios","username":org}),
    )
    .await?;
    mcp_call(&client,&server,"create_repo",json!({"org":org,"name":"Plans","username":repo,"is_public":true,"skip_sample_data":true})).await?;
    let prop = mcp_call(&client,&server,"create_property",json!({"org":org,"repo":repo,"name":"rate","property_type":"integer"})).await?;
    let price = &prop["property"]["id"];
    let rate = mcp_call(
        &client,
        &server,
        "create_data",
        json!({"org":org,"repo":repo,"name":"Original","property_data":[
            {"property_id":price,"value_type":"integer","value":30}
        ]}),
    )
    .await?;
    let data_id = &rate["data"]["id"];
    let url = format!("{server}/v1beta/repos/{org}/{repo}/scenarios");
    let form = mcp_call(
        &client,
        &server,
        "create_data",
        json!({"org":org,"repo":repo,"name":"Travel request form"}),
    )
    .await?;
    let mut collection = json!({
        "model":"manual", "title":"Rate and form", "reason":"April release",
        "base":0, "effectiveOn":"2027-04-01", "values":{},
        "policy":{"name":"Travel handbook", "inputs":[], "formulas":[],
            "constraints":[], "recordIds":[data_id, form["data"]["id"]]}
    });
    let draft = post_json(
        &client,
        &format!("{url}/propose"),
        collection.clone(),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(draft["summary"]["kind"], "records");
    assert_eq!(draft["snapshot"]["records"].as_array().unwrap().len(), 2);
    let manual = post_json(&client, &format!("{url}/review"),
        json!({"id":draft["summary"]["id"],"approve":true,"note":"Review complete"}), StatusCode::OK).await?;
    assert_eq!(manual["summary"]["version"], 1);
    let proposal = json!({
        "model":"trip", "title":"Travel expenses", "reason":"Limit", "base":0, "effectiveOn":"2027-04-01",
        "values":{"days":"1"},
        "policy":{
            "name":"Travel",
            "inputs":[
                {"key":"days","label":"Days","kind":"variable","minimum":"1","integer":true},
                {"key":"price","label":"Price","kind":"source","source":{"dataId":data_id,"propertyId":price}}
            ],
            "formulas":[{"key":"cost","label":"Cost","expression":{"op":"multiply","left":{"op":"property","id":"days"},"right":{"op":"property","id":"price"}}}],
            "constraints":[{"label":"Budget","metric":"cost","operator":"lte","limit":"90"}]
        }
    });
    let created = post_json(
        &client,
        &format!("{url}/propose"),
        proposal.clone(),
        StatusCode::OK,
    )
    .await?;
    let id = created["summary"]["id"].as_str().unwrap();
    assert_eq!(created["snapshot"]["inputs"]["price"], "30");
    assert_eq!(created["snapshot"]["records"][0]["title"], "Original");
    let cells = created["snapshot"]["records"][0]["fields"]
        .as_array()
        .unwrap();
    let cell = cells.iter().find(|c| c["id"] == *price).unwrap();
    assert_eq!(cell["name"], "rate");
    assert_eq!(cell["value"], json!({"Integer":30}));
    for auth in [None, Some(DENIED_TOKEN)] {
        let mut req = client
            .get(format!("{url}/{id}"))
            .header("x-platform-id", LIBRARY_TENANT_ID);
        if let Some(token) = auth {
            req = req.bearer_auth(token);
        }
        let response = req.send().await?;
        assert!(
            matches!(
                response.status(),
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
            ),
            "private draft in public repo: {:?}",
            response.status()
        );
    }
    let v1 = post_json(
        &client,
        &format!("{url}/review"),
        json!({"id":id,"approve":true,"note":"Checked original rate"}),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(v1["summary"]["version"], 1);
    mcp_call(&client,&server,"update_data",json!({"org":org,"repo":repo,"data_id":data_id,"name":"Replacement","property_data":[
        {"property_id":price,"value_type":"integer","value":100}
    ]})).await?;
    let args = json!({"org":org,"repo":repo,"model":"trip","base":1,"values":{"days":"3"}});
    let simulation =
        mcp_call(&client, &server, "simulate_scenario", args.clone())
            .await?;
    assert_eq!(simulation["values"]["cost"], "90");
    assert_eq!(simulation["passed"], true);
    let mut branch = args;
    branch["title"] = json!("Three days");
    branch["reason"] = json!("Within limit");
    branch["effectiveOn"] = json!("2027-05-01");
    let plan =
        mcp_call(&client, &server, "propose_scenario", branch).await?;
    assert_eq!(plan["snapshot"]["result"], simulation);
    let plan_id = plan["summary"]["id"].as_str().unwrap();
    let read =
        get_json(&client, &format!("{url}/{plan_id}"), StatusCode::OK)
            .await?;
    assert_eq!(read["snapshot"], plan["snapshot"]);
    assert_eq!(read["snapshot"]["records"][0]["recordVersion"], "1");
    let reviewed = post_json(
        &client,
        &format!("{url}/review"),
        json!({"id":plan_id,"approve":true,"note":"Checked"}),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(reviewed["summary"]["version"], 2);
    let history = get_json(
        &client,
        &format!("{url}?model=trip&asOf=2027-04-30"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(history["items"][0]["id"], id);
    let latest = mcp_call(
        &client,
        &server,
        "list_scenarios",
        json!({"org":org,"repo":repo,"model":"trip","latest":true}),
    )
    .await?;
    assert_eq!(latest["items"][0]["id"], plan_id);
    let pinned = mcp_call(
        &client,
        &server,
        "get_scenario",
        json!({"org":org,"repo":repo,"id":id}),
    )
    .await?;
    assert_eq!(pinned["snapshot"], created["snapshot"]);
    // The form starts referring to this rate only in the second release.
    let db = &created["snapshot"]["records"][0]["databaseId"];
    let link = mcp_call(
        &client,
        &server,
        "create_property",
        json!({"org":org,"repo":repo,"name":"rate_schedule",
            "property_type":"relation", "meta":{"database_id":db}}),
    )
    .await?;
    mcp_call(
        &client,
        &server,
        "update_data",
        json!({"org":org,"repo":repo,"data_id":form["data"]["id"],
            "name":"Travel request form","property_data":[
                {"property_id":link["property"]["id"],"value_type":"relation","value":[data_id]}
            ]}),
    ).await?;
    // Re-capture only on an explicit policy/collection change. A second
    // release on the same date supersedes the first without erasing it.
    collection["base"] = json!(1);
    collection["reason"] = json!("Correction");
    let correction = post_json(
        &client,
        &format!("{url}/propose"),
        collection,
        StatusCode::OK,
    )
    .await?;
    let v2 = post_json(&client, &format!("{url}/review"),
        json!({"id":correction["summary"]["id"],"approve":true,"note":"Reviewed correction"}), StatusCode::OK).await?;
    let latest = get_json(
        &client,
        &format!("{url}?model=manual&asOf=2027-04-01"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(latest["items"][0]["id"], v2["summary"]["id"]);
    let v1 = get_json(
        &client,
        &format!("{url}/{}", manual["summary"]["id"].as_str().unwrap()),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(v1["snapshot"], manual["snapshot"]);
    let form_links = |revision: &Value| {
        revision["snapshot"]["records"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == form["data"]["id"])
            .unwrap()["relations"]
            .clone()
    };
    assert_eq!(form_links(&v1), json!([]));
    assert_eq!(
        form_links(&v2),
        json!([{"property":"rate_schedule","databaseId":db,"targets":[data_id]}])
    );
    let form_history = mcp_call(
        &client,
        &server,
        "list_scenarios",
        json!({"org":org,"repo":repo,"dataId":form["data"]["id"]}),
    )
    .await?;
    assert_eq!(form_history["items"].as_array().unwrap().len(), 2);
    assert!(form_history["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["model"] == "manual"));
    let rate_history = get_json(
        &client,
        &format!("{url}?dataId={}", data_id.as_str().unwrap()),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(rate_history["items"].as_array().unwrap().len(), 4);
    for (revision, value) in [(&v1, "30"), (&v2, "100")] {
        let record = revision["snapshot"]["records"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == *data_id)
            .unwrap();
        assert_eq!(record["numbers"][price.as_str().unwrap()], value);
    }
    // The proposed trip still uses the original rate. Only an explicit
    // policy revision below may bind it to the edited record.
    let declined = post_json(
        &client,
        &format!("{url}/propose"),
        json!({"model":"trip","base":2,"title":"Two days","reason":"Shorter visit",
            "effectiveOn":"2027-05-01","values":{"days":"2"}}),
        StatusCode::OK,
    )
    .await?;
    let origin = string_field(&declined["summary"], "id")?;
    let paths = format!("{url}/{origin}/branches");
    post_json(
        &client,
        &format!("{url}/review"),
        json!({"id":origin,"approve":false,"note":"Keep the current plan"}),
        StatusCode::OK,
    )
    .await?;
    let fork = json!({"parentId":null,"forkVersion":2,"title":"Longer visit","values":{"days":"4"}});
    for request in [client.get(&paths), client.post(&paths).json(&fork)] {
        let response = request
            .bearer_auth(DENIED_TOKEN)
            .header("x-platform-id", LIBRARY_TENANT_ID)
            .send()
            .await?;
        assert!(matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ));
    }
    let saved = post_json(&client, &paths, fork, StatusCode::OK).await?;
    assert_eq!(saved["variables"]["days"]["value"], "4");
    assert!(saved["variables"].get("price").is_none());
    let head = get_json(
        &client,
        &format!("{url}?model=trip&latest=true"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(head["items"][0]["id"], plan_id);
    let mut update = proposal;
    update["base"] = json!(2);
    update["effectiveOn"] = json!("2027-06-01");
    let policy = post_json(
        &client,
        &format!("{url}/propose"),
        update,
        StatusCode::OK,
    )
    .await?;
    let current = post_json(
        &client,
        &format!("{url}/review"),
        json!({"id":policy["summary"]["id"],"approve":true,"note":"Use new rate"}),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(current["summary"]["version"], 3);
    let follow_up = post_json(
        &client,
        &paths,
        json!({"parentId":saved["id"],"forkVersion":3,"title":"Day trip","values":{"days":"1"}}),
        StatusCode::OK,
    )
    .await?;
    let tree = get_json(&client, &paths, StatusCode::OK).await?;
    assert_eq!(tree["items"], json!([saved, follow_up]));
    assert_eq!(tree["items"][1]["parentId"], saved["id"]);
    for (revision, cost) in [(2, "120"), (3, "400")] {
        let result = post_json(
            &client,
            &format!("{url}/simulate"),
            json!({"model":"trip","base":revision,
                "values":{"days":tree["items"][0]["variables"]["days"]["value"]}}),
            StatusCode::OK,
        )
        .await?;
        assert_eq!(result["values"]["cost"], cost);
    }
    let _ = shutdown.send(());
    Ok(())
}

#[tokio::test]
async fn rest_core_crud_lifecycle_is_stable() -> anyhow::Result<()> {
    let (server_url, shutdown_tx, _) = setup_test_server().await?;
    let client = create_test_client();
    let suffix = unique_suffix();

    let org = format!("ga-rest-org-{suffix}");
    let repo = format!("ga-rest-repo-{suffix}");

    post_json(
        &client,
        &format!("{server_url}/v1beta/orgs"),
        json!({
            "name": format!("GA REST Org {suffix}"),
            "username": org,
            "description": "GA REST org",
            "website": "https://example.com/rest"
        }),
        StatusCode::OK,
    )
    .await?;

    let org_view = get_json(
        &client,
        &format!("{server_url}/v1beta/orgs/{org}"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(org_view["username"], org);
    assert_eq!(org_view["website"], "https://example.com/rest");

    let org_updated = put_json(
        &client,
        &format!("{server_url}/v1beta/orgs/{org}"),
        json!({
            "name": format!("GA REST Org Updated {suffix}"),
            "description": "GA REST org updated",
            "website": "https://example.com/rest-updated"
        }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(org_updated["description"], "GA REST org updated");

    let created_repo = post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}"),
        json!({
            "name": format!("GA REST Repo {suffix}"),
            "username": repo,
            "description": "GA REST repo",
            "is_public": false,
            "database_id": null
        }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(created_repo["username"], repo);

    let repo_updated = put_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}"),
        json!({
            "name": format!("GA REST Repo Updated {suffix}"),
            "description": "GA REST repo updated",
            "is_public": true,
            "tags": ["ga", "rest"]
        }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(repo_updated["is_public"], true);

    let property = post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/properties"),
        json!({"name": "ga_title", "property_type": "string"}),
        StatusCode::OK,
    )
    .await?;
    let property_id = string_field(&property, "id")?;

    let property_updated = put_json(
        &client,
        &format!(
            "{server_url}/v1beta/repos/{org}/{repo}/properties/{property_id}"
        ),
        json!({"name": "ga_title_updated"}),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(property_updated["name"], "ga_title_updated");

    let properties = get_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/properties"),
        StatusCode::OK,
    )
    .await?;
    let id_property = properties
        .as_array()
        .and_then(|properties| {
            properties
                .iter()
                .find(|property| property["property_type"] == "ID")
        })
        .ok_or_else(|| {
            anyhow::anyhow!("default typed Id property is missing")
        })?;
    let id_property_id = string_field(id_property, "id")?;
    assert_eq!(id_property["auto_generate"], true);

    post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/properties"),
        json!({
            "name": "ga_after_id",
            "property_type": "string"
        }),
        StatusCode::OK,
    )
    .await?;

    post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/properties"),
        json!({
            "name": "ga_duplicate_id",
            "property_type": "id",
            "auto_generate": false
        }),
        StatusCode::CONFLICT,
    )
    .await?;

    let data = post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data"),
        json!({
            "name": format!("GA REST Data {suffix}"),
            "property_data": [{
                "property_id": property_id,
                "value": "rest-value"
            }]
        }),
        StatusCode::OK,
    )
    .await?;
    let data_id = string_field(&data, "id")?;
    assert_eq!(data["recordVersion"], "1");
    let generated_id = data["items"]
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|item| item["property_id"] == id_property_id)
        })
        .and_then(|item| item["value"]["id"].as_str())
        .ok_or_else(|| anyhow::anyhow!("generated Id value is missing"))?;
    assert_eq!(generated_id, data_id);

    let data_updated = put_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data/{data_id}"),
        json!({
            "name": format!("GA REST Data Updated {suffix}"),
            "expected_record_version": "1",
            "property_data": [{
                "property_id": property_id,
                "value": "rest-value-updated"
            }]
        }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(
        data_updated["name"],
        format!("GA REST Data Updated {suffix}")
    );
    // REST PUT uses the legacy writer, which advances the version once.
    assert_eq!(data_updated["recordVersion"], "2");

    let data_view = get_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data/{data_id}"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(data_view["recordVersion"], "2");

    let data_list = get_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data-list"),
        StatusCode::OK,
    )
    .await?;
    let listed_data = data_list["data"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("REST data list is not an array"))?
        .iter()
        .find(|item| item["id"] == data_id)
        .ok_or_else(|| {
            anyhow::anyhow!("REST data list is missing record")
        })?;
    assert_eq!(listed_data["recordVersion"], "2");

    let base = format!("{server_url}/v1beta/repos/{org}/{repo}");
    let record_url = format!("{base}/data/{data_id}");
    let history = format!("{record_url}/versions");
    let denied = client
        .get(&history)
        .bearer_auth(DENIED_TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .send()
        .await?;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let list = get_json(&client, &history, StatusCode::OK).await?;
    assert_eq!(list["current"]["recordVersion"], "2");
    assert_eq!(list["items"][0]["recordVersion"], "1");
    assert!(list["items"][0].get("properties").is_none());
    let diff =
        get_json(&client, &format!("{history}/1"), StatusCode::OK).await?;
    assert_eq!(diff["compatible"], true, "{diff}");
    let field = diff["properties"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["propertyId"] == property_id)
        .unwrap();
    assert_eq!(field["value"], "rest-value");
    assert_eq!(field["currentValue"], "rest-value-updated");
    assert_eq!(field["changed"], true);
    request_text(&client, &record_url, Method::PUT,
        Some(json!({"name":"stale", "expectedRecordVersion":"1", "property_data":[]})),
        StatusCode::CONFLICT).await?;
    let restore = format!("{history}/1/restore");
    request_text(
        &client,
        &restore,
        Method::POST,
        Some(json!({"expectedRecordVersion":"1"})),
        StatusCode::CONFLICT,
    )
    .await?;
    let restored = post_json(
        &client,
        &restore,
        json!({"expectedRecordVersion":"2"}),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(restored["recordVersion"], "3");
    assert_eq!(restored["name"], data["name"]);
    let kept =
        get_json(&client, &format!("{history}/2"), StatusCode::OK).await?;
    assert_eq!(kept["version"]["name"], data_updated["name"]);
    assert_eq!(kept["current"]["name"], data["name"]);
    let record = get_json(&client, &record_url, StatusCode::OK).await?;
    let items = record["items"].as_array().unwrap();
    assert!(items.iter().any(|item| item["property_id"] == property_id
        && item["value"]["string"] == "rest-value"));
    assert!(items
        .iter()
        .any(|item| item["property_id"] == id_property_id
            && item["value"]["id"] == data_id));

    // Configure a self-referencing Database, then verify both directions and
    // the delete restriction before removing the link via a history restore.
    let database_id = created_repo["databases"][0].as_str().unwrap();
    request_text(
        &client,
        &format!("{base}/properties"),
        Method::POST,
        Some(json!({"name":"missing_db", "property_type":"relation"})),
        StatusCode::BAD_REQUEST,
    )
    .await?;
    let related = post_json(&client, &format!("{base}/properties"),
        json!({"name":"related", "property_type":"relation","database_id":database_id}), StatusCode::OK).await?;
    assert_eq!(related["database_id"], database_id);
    let source = post_json(
        &client,
        &format!("{base}/data"),
        json!({"name":"source", "property_data":[]}),
        StatusCode::OK,
    )
    .await?;
    let source_url =
        format!("{base}/data/{}", string_field(&source, "id")?);
    put_json(&client, &source_url, json!({"name":"source", "expected_record_version":"1",
        "property_data":[{"property_id":related["id"], "value":{"relation":[data_id]}}]}), StatusCode::OK).await?;
    let incoming = get_json(
        &client,
        &format!("{record_url}/relations"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(incoming["items"][0]["dataId"], source["id"], "{incoming}");
    assert_eq!(incoming["items"][0]["incoming"], true);
    let outgoing = get_json(
        &client,
        &format!("{source_url}/relations"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(outgoing["items"][0]["dataId"], data_id);
    assert_eq!(outgoing["items"][0]["incoming"], false);
    delete(&client, &record_url, StatusCode::CONFLICT).await?;
    post_json(
        &client,
        &format!("{source_url}/versions/1/restore"),
        json!({"expectedRecordVersion":"2"}),
        StatusCode::OK,
    )
    .await?;
    let cleared = get_json(
        &client,
        &format!("{record_url}/relations"),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(cleared["items"], json!([]));
    let linked_version = format!("{source_url}/versions/2");
    let before = get_json(&client, &linked_version, StatusCode::OK).await?;
    assert_eq!(
        before["relationNames"][database_id][data_id.as_str()],
        data["name"]
    );
    assert_eq!(before["compatible"], true);

    delete(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data/{data_id}"),
        StatusCode::NO_CONTENT,
    )
    .await?;
    let after = get_json(&client, &linked_version, StatusCode::OK).await?;
    assert_eq!(after["compatible"], false, "{after}");
    assert!(after["relationNames"][database_id][data_id.as_str()].is_null());
    request_text(
        &client,
        &format!("{linked_version}/restore"),
        Method::POST,
        Some(json!({"expectedRecordVersion":"3"})),
        StatusCode::CONFLICT,
    )
    .await?;
    assert_eq!(
        get_json(&client, &source_url, StatusCode::OK).await?
            ["recordVersion"],
        "3"
    );
    delete(&client, &source_url, StatusCode::NO_CONTENT).await?;
    request_text(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}/data/{data_id}"),
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;

    delete(
        &client,
        &format!(
            "{server_url}/v1beta/repos/{org}/{repo}/properties/{property_id}"
        ),
        StatusCode::OK,
    )
    .await?;
    request_text(
        &client,
        &format!(
            "{server_url}/v1beta/repos/{org}/{repo}/properties/{property_id}"
        ),
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;

    delete(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}"),
        StatusCode::NO_CONTENT,
    )
    .await?;
    request_text(
        &client,
        &format!("{server_url}/v1beta/repos/{org}/{repo}"),
        Method::GET,
        None,
        StatusCode::NOT_FOUND,
    )
    .await?;

    shutdown_tx.send(()).ok();
    Ok(())
}

#[tokio::test]
async fn graphql_core_crud_lifecycle_is_stable() -> anyhow::Result<()> {
    let (server_url, shutdown_tx, _) = setup_test_server().await?;
    let client = create_test_client();
    let suffix = unique_suffix();

    let org = format!("ga-gql-org-{suffix}");
    let repo = format!("ga-gql-repo-{suffix}");

    let created_org = graphql(
        &client,
        &server_url,
        "mutation CreateOrg($input: CreateOrganizationInput!) {
            createOrganization(input: $input) { id username website }
        }",
        json!({
            "input": {
                "name": format!("GA GraphQL Org {suffix}"),
                "username": org,
                "description": "GA GraphQL org",
                "website": "https://example.com/graphql"
            }
        }),
    )
    .await?;
    assert_eq!(created_org["createOrganization"]["username"], org);

    let updated_org = graphql(
        &client,
        &server_url,
        "mutation UpdateOrg($input: UpdateOrganizationInput!) {
            updateOrganization(input: $input) { username description website }
        }",
        json!({
            "input": {
                "username": org,
                "name": format!("GA GraphQL Org Updated {suffix}"),
                "description": "GA GraphQL org updated",
                "website": "https://example.com/graphql-updated"
            }
        }),
    )
    .await?;
    assert_eq!(
        updated_org["updateOrganization"]["description"],
        "GA GraphQL org updated"
    );

    graphql(
        &client,
        &server_url,
        "mutation CreateRepo($input: CreateRepoInput!) {
            createRepo(input: $input) { id username isPublic }
        }",
        json!({
            "input": {
                "orgUsername": org,
                "repoName": format!("GA GraphQL Repo {suffix}"),
                "repoUsername": repo,
                "userId": USER_ID,
                "isPublic": false,
                "description": "GA GraphQL repo"
            }
        }),
    )
    .await?;

    let repo_update = graphql(
        &client,
        &server_url,
        "mutation UpdateRepo($input: UpdateRepoInput!) {
            updateRepo(input: $input) { username isPublic tags }
        }",
        json!({
            "input": {
                "orgUsername": org,
                "repoUsername": repo,
                "name": format!("GA GraphQL Repo Updated {suffix}"),
                "description": "GA GraphQL repo updated",
                "isPublic": true,
                "tags": ["ga", "graphql"]
            }
        }),
    )
    .await?;
    assert_eq!(repo_update["updateRepo"]["isPublic"], true);

    let initial_properties = graphql(
        &client,
        &server_url,
        "query Properties($org: String!, $repo: String!) {
            properties(orgUsername: $org, repoUsername: $repo) {
                id
                typ
                meta { ... on IdType { autoGenerate } }
            }
        }",
        json!({"org": org, "repo": repo}),
    )
    .await?;
    let id_property = initial_properties["properties"]
        .as_array()
        .and_then(|properties| {
            properties.iter().find(|property| property["typ"] == "ID")
        })
        .ok_or_else(|| {
            anyhow::anyhow!("GraphQL typed Id property is missing")
        })?;
    let id_property_id = string_field(id_property, "id")?;
    assert_eq!(id_property["meta"]["autoGenerate"], true);

    let integration_admin = graphql(
        &client,
        &server_url,
        "query IntegrationAdmin($tenantId: String!) {
            integrations { id provider }
            connections(tenantId: $tenantId) { id provider }
        }",
        json!({"tenantId": LIBRARY_TENANT_ID}),
    )
    .await?;
    assert!(integration_admin["integrations"]
        .as_array()
        .is_some_and(|integrations| !integrations.is_empty()));
    assert!(integration_admin["connections"].is_array());

    let property = graphql(
        &client,
        &server_url,
        "mutation AddProperty($input: PropertyInput!) {
            addProperty(input: $input) { id name typ }
        }",
        json!({
            "input": {
                "orgUsername": org,
                "repoUsername": repo,
                "propertyName": "ga_title",
                "propertyType": "STRING"
            }
        }),
    )
    .await?;
    let property_id = string_at(&property, &["addProperty", "id"])?;

    let duplicate_id_response = post_json(
        &client,
        &format!("{server_url}/v1/graphql"),
        json!({
            "query": "mutation AddProperty($input: PropertyInput!) {
                addProperty(input: $input) { id }
            }",
            "variables": {
                "input": {
                    "orgUsername": org,
                    "repoUsername": repo,
                    "propertyName": "ga_duplicate_id",
                    "propertyType": "ID",
                    "meta": {"id": false}
                }
            }
        }),
        StatusCode::OK,
    )
    .await?;
    let duplicate_errors =
        duplicate_id_response["errors"].as_array().ok_or_else(|| {
            anyhow::anyhow!("GraphQL duplicate Id did not return errors")
        })?;
    assert!(!duplicate_errors.is_empty());
    assert!(duplicate_id_response
        .to_string()
        .contains(database_manager::domain::ID_PROPERTY_ALREADY_EXISTS));

    let property_update = graphql(
        &client,
        &server_url,
        "mutation UpdateProperty($id: String!, $input: PropertyInput!) {
            updateProperty(id: $id, input: $input) { id name typ }
        }",
        json!({
            "id": property_id,
            "input": {
                "orgUsername": org,
                "repoUsername": repo,
                "propertyName": "ga_title_updated",
                "propertyType": "STRING"
            }
        }),
    )
    .await?;
    assert_eq!(
        property_update["updateProperty"]["name"],
        "ga_title_updated"
    );

    let data = graphql(
        &client,
        &server_url,
        "mutation AddData($input: AddDataInputData!) {
            addData(input: $input) {
                id
                name
                recordVersion
                propertyData {
                    propertyId
                    value { ... on IdValue { id } }
                }
            }
        }",
        json!({
            "input": {
                "actor": USER_ID,
                "orgUsername": org,
                "repoUsername": repo,
                "dataName": format!("GA GraphQL Data {suffix}"),
                "propertyData": [{
                    "propertyId": property_id,
                    "value": {"string": "graphql-value"}
                }]
            }
        }),
    )
    .await?;
    let data_id = string_at(&data, &["addData", "id"])?;
    assert_eq!(data["addData"]["recordVersion"], "1");
    let generated_id = data["addData"]["propertyData"]
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|item| item["propertyId"] == id_property_id)
        })
        .and_then(|item| item["value"]["id"].as_str())
        .ok_or_else(|| {
            anyhow::anyhow!("GraphQL generated Id value is missing")
        })?;
    assert_eq!(generated_id, data_id);

    let data_update = graphql(
        &client,
        &server_url,
        "mutation UpdateData($input: UpdateDataInputData!) {
            updateData(input: $input) {
                id
                name
                recordVersion
                propertyData {
                    propertyId
                    value { __typename ... on StringValue { string } }
                }
            }
        }",
        json!({
            "input": {
                "actor": USER_ID,
                "orgUsername": org,
                "repoUsername": repo,
                "dataId": data_id,
                "dataName": format!("GA GraphQL Data Updated {suffix}"),
                "expectedRecordVersion": "1",
                "propertyData": [{
                    "propertyId": property_id,
                    "value": {"string": "graphql-value-updated"}
                }]
            }
        }),
    )
    .await?;
    assert_eq!(
        data_update["updateData"]["name"],
        format!("GA GraphQL Data Updated {suffix}")
    );
    // GraphQL updateData uses the same legacy writer as REST PUT.
    assert_eq!(data_update["updateData"]["recordVersion"], "2");
    let stale = post_json(
        &client,
        &format!("{server_url}/v1/graphql"),
        json!({
            "query": "mutation Stale($input: UpdateDataInputData!) { updateData(input: $input) { recordVersion } }",
            "variables": { "input": {
                "actor": USER_ID, "orgUsername": org, "repoUsername": repo,
                "dataId": data_id, "dataName": "stale edit", "propertyData": [],
                "expectedRecordVersion": "1"
            }}
        }),
        StatusCode::OK,
    ).await?;
    assert_eq!(stale["errors"][0]["extensions"]["code"], "CONFLICT");

    let data_list = graphql(
        &client,
        &server_url,
        "query DataList($org: String!, $repo: String!) {
            dataList(orgUsername: $org, repoUsername: $repo, pageSize: 20, page: 1) {
                items { id name recordVersion }
            }
        }",
        json!({"org": org, "repo": repo}),
    )
    .await?;
    let listed_data = data_list["dataList"]["items"]
        .as_array()
        .ok_or_else(|| {
            anyhow::anyhow!("GraphQL data list items is not an array")
        })?
        .iter()
        .find(|item| item["id"] == data_id)
        .ok_or_else(|| {
            anyhow::anyhow!("GraphQL data list is missing record")
        })?;
    assert_eq!(listed_data["recordVersion"], "2");
    assert_eq!(listed_data["name"], data_update["updateData"]["name"]);

    let deleted_data = graphql(
        &client,
        &server_url,
        "mutation DeleteData($org: String!, $repo: String!, $id: String!) {
            deleteData(orgUsername: $org, repoUsername: $repo, dataId: $id)
        }",
        json!({"org": org, "repo": repo, "id": data_id}),
    )
    .await?;
    assert_eq!(deleted_data["deleteData"], data_id);

    let deleted_property = graphql(
        &client,
        &server_url,
        "mutation DeleteProperty($org: String!, $repo: String!, $id: String!) {
            deleteProperty(orgUsername: $org, repoUsername: $repo, propertyId: $id)
        }",
        json!({"org": org, "repo": repo, "id": property_id}),
    )
    .await?;
    assert_eq!(deleted_property["deleteProperty"], property_id);

    let deleted_repo = graphql(
        &client,
        &server_url,
        "mutation DeleteRepo($org: String!, $repo: String!) {
            deleteRepo(orgUsername: $org, repoUsername: $repo)
        }",
        json!({"org": org, "repo": repo}),
    )
    .await?;
    assert_eq!(deleted_repo["deleteRepo"], "ok");

    shutdown_tx.send(()).ok();
    Ok(())
}

#[tokio::test]
async fn create_repo_forwards_general_users_caller_token_and_operator(
) -> anyhow::Result<()> {
    let (server_url, shutdown_tx, auth_state) = setup_test_server().await?;
    let client = create_test_client();
    let suffix = unique_suffix();
    let org = format!("ca-org-{suffix}");
    let repo = format!("ca-repo-{suffix}");

    let created_org = graphql(
        &client,
        &server_url,
        "mutation CreateOrg($input: CreateOrganizationInput!) {
            createOrganization(input: $input) { id username }
        }",
        json!({
            "input": {
                "name": format!("Caller Auth Org {suffix}"),
                "username": org,
                "description": "caller auth regression",
                "website": null
            }
        }),
    )
    .await?;
    let operator_id =
        string_at(&created_org, &["createOrganization", "id"])?;
    assert_ne!(operator_id, LIBRARY_TENANT_ID);

    // An explicit tenant-A header must not authorize creation in tenant B.
    // The normal no-header GraphQL lifecycle above remains supported.
    let mismatched_scope = graphql_for_operator(
        &client,
        &server_url,
        LIBRARY_TENANT_ID,
        "mutation CreateRepo($input: CreateRepoInput!) {
            createRepo(input: $input) { id username }
        }",
        json!({"input": {
            "orgUsername": org,
            "repoName": "Rejected cross-tenant repo",
            "repoUsername": repo,
            "userId": USER_ID,
            "isPublic": false
        }}),
    )
    .await
    .unwrap_err();
    assert!(mismatched_scope.to_string().contains("FORBIDDEN"));
    assert!(!auth_state
        .policy_checks
        .lock()
        .unwrap()
        .iter()
        .any(|check| check.actions == ["library:CreateRepo"]));

    let created_repo = graphql_for_operator(
        &client,
        &server_url,
        &operator_id,
        "mutation CreateRepo($input: CreateRepoInput!) {
            createRepo(input: $input) { id username }
        }",
        json!({
            "input": {
                "orgUsername": org,
                "repoName": format!("Caller Auth Repo {suffix}"),
                "repoUsername": repo,
                "userId": USER_ID,
                "isPublic": false,
                "description": "caller auth regression"
            }
        }),
    )
    .await?;
    assert_eq!(created_repo["createRepo"]["username"], repo);

    let checks = auth_state.policy_checks.lock().unwrap();
    let create_repo_check = checks
        .iter()
        .find(|check| check.actions == ["library:CreateRepo"])
        .ok_or_else(|| {
            anyhow::anyhow!("CreateRepo policy check missing")
        })?;
    assert_eq!(
        create_repo_check.authorization.as_deref(),
        Some("Bearer caller-user-token")
    );
    assert_ne!(
        create_repo_check.authorization.as_deref(),
        Some("Bearer base-service-token")
    );
    assert_eq!(
        create_repo_check.operator_id.as_deref(),
        Some(operator_id.as_str())
    );
    drop(checks);

    shutdown_tx.send(()).ok();
    Ok(())
}

/// The published-language allow-list is what gates the whole
/// translation feature, so it is exercised end to end: normalization on
/// write, anonymous readability for a public repo, and rejection of a
/// list that would cost money to honour.
#[tokio::test]
async fn published_languages_round_trip_and_normalize() -> anyhow::Result<()>
{
    let (server_url, shutdown_tx, _) = setup_test_server().await?;
    let client = create_test_client();
    let suffix = unique_suffix();

    let org = format!("lang-org-{suffix}");
    let repo = format!("lang-repo-{suffix}");

    post_json(
        &client,
        &format!("{server_url}/v1beta/orgs"),
        json!({
            "name": format!("Lang Org {suffix}"),
            "username": org,
            "description": "published language org",
            "website": "https://example.com/lang"
        }),
        StatusCode::OK,
    )
    .await?;

    post_json(
        &client,
        &format!("{server_url}/v1beta/repos/{org}"),
        json!({
            "name": format!("Lang Repo {suffix}"),
            "username": repo,
            "description": "published language repo",
            // Public, so the docs route can be read without a token.
            "is_public": true,
            "database_id": null
        }),
        StatusCode::OK,
    )
    .await?;

    let languages_url =
        format!("{server_url}/v1beta/repos/{org}/{repo}/languages");

    // Nothing is published until someone says so.
    let initial = get_json(&client, &languages_url, StatusCode::OK).await?;
    assert_eq!(initial["languages"], json!([]));

    // Three spellings of two languages collapse into two normalized
    // entries in a deterministic order.
    let set = put_json(
        &client,
        &languages_url,
        json!({ "languages": ["EN", "en", "zh-hans"] }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(set["languages"], json!(["en", "zh-Hans"]));

    let read_back =
        get_json(&client, &languages_url, StatusCode::OK).await?;
    assert_eq!(read_back["languages"], json!(["en", "zh-Hans"]));

    // A public repo exposes the same list without any credentials, so a
    // docs page can render a language switcher for anonymous readers.
    let anonymous = Client::new()
        .get(format!("{server_url}/docs/{org}/{repo}/languages"))
        .send()
        .await?;
    assert_eq!(anonymous.status(), StatusCode::OK);
    let anonymous: Value = anonymous.json().await?;
    assert_eq!(anonymous["languages"], json!(["en", "zh-Hans"]));

    // A tag that is not a language is refused rather than skipped, so a
    // typo cannot silently publish less than the caller asked for.
    put_json(
        &client,
        &languages_url,
        json!({ "languages": ["en", "not a language"] }),
        StatusCode::BAD_REQUEST,
    )
    .await?;
    let unchanged =
        get_json(&client, &languages_url, StatusCode::OK).await?;
    assert_eq!(unchanged["languages"], json!(["en", "zh-Hans"]));

    // Replacing with a subset drops the missing language.
    let narrowed = put_json(
        &client,
        &languages_url,
        json!({ "languages": ["en"] }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(narrowed["languages"], json!(["en"]));

    // An empty list unpublishes everything.
    let cleared = put_json(
        &client,
        &languages_url,
        json!({ "languages": [] }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(cleared["languages"], json!([]));

    // Re-publish so the docs routes have something to negotiate over.
    put_json(
        &client,
        &languages_url,
        json!({ "languages": ["en", "zh-Hans"] }),
        StatusCode::OK,
    )
    .await?;

    let docs_url = format!("{server_url}/docs/{org}/{repo}");
    let no_redirect = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;

    // A published language is served as a translation, declares itself
    // in `<html lang>`, and advertises its siblings to search engines.
    let english = no_redirect
        .get(format!("{docs_url}?lang=en"))
        .send()
        .await?;
    assert_eq!(english.status(), StatusCode::OK);
    assert_eq!(
        english
            .headers()
            .get("x-library-translation")
            .and_then(|v| v.to_str().ok()),
        Some("fresh")
    );
    assert_eq!(
        english
            .headers()
            .get("content-language")
            .and_then(|v| v.to_str().ok()),
        Some("en")
    );
    let body = english.text().await?;
    assert!(body.contains(r#"<html lang="en">"#), "{body}");
    assert!(
        body.contains(r#"hreflang="zh-Hans""#),
        "the other published language must be advertised"
    );
    assert!(
        body.contains(r#"hreflang="x-default""#),
        "the source must be the x-default target"
    );
    assert!(
        body.contains("Machine translated"),
        "a translated page must say so and link to the original"
    );

    // An unpublished language degrades to the source instead of 404ing,
    // so a stale or hand-edited link never breaks a public page.
    let unpublished = no_redirect
        .get(format!("{docs_url}?lang=ko"))
        .send()
        .await?;
    assert_eq!(unpublished.status(), StatusCode::OK);
    assert_eq!(
        unpublished
            .headers()
            .get("x-library-translation")
            .and_then(|v| v.to_str().ok()),
        Some("source")
    );

    // `Accept-Language` picks a URL, not a body: the reader is sent to
    // the canonical address for their language.
    let negotiated = no_redirect
        .get(&docs_url)
        .header("Accept-Language", "en-GB,en;q=0.9")
        .send()
        .await?;
    assert_eq!(negotiated.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(
        negotiated
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok()),
        Some(format!("/docs/{org}/{repo}?lang=en").as_str())
    );

    // A language nobody published is not redirected to.
    let unmatched = no_redirect
        .get(&docs_url)
        .header("Accept-Language", "ko")
        .send()
        .await?;
    assert_eq!(unmatched.status(), StatusCode::OK);

    put_json(
        &client,
        &languages_url,
        json!({ "languages": [] }),
        StatusCode::OK,
    )
    .await?;

    // ── Glossary ──────────────────────────────────────────────────
    let glossary_url =
        format!("{server_url}/v1beta/repos/{org}/{repo}/glossary");

    let empty = get_json(&client, &glossary_url, StatusCode::OK).await?;
    assert_eq!(empty["terms"], json!([]));

    // An every-language entry and a language-specific override of the
    // same term coexist; entries come back sorted so the prompt they
    // feed is stable between runs.
    let saved = put_json(
        &client,
        &glossary_url,
        json!({ "terms": [
            { "term": "Repository", "translation": "Repository" },
            { "term": "Library", "translation": "Library" },
            { "term": "Library", "target_lang": "ja",
              "translation": "ライブラリ" }
        ]}),
        StatusCode::OK,
    )
    .await?;
    let terms = saved["terms"].as_array().unwrap();
    assert_eq!(terms.len(), 3);
    assert_eq!(terms[0]["term"], "Library");
    assert!(terms[0].get("target_lang").is_none(), "{:?}", terms[0]);
    assert_eq!(terms[1]["target_lang"], "ja");
    assert_eq!(terms[2]["term"], "Repository");

    let read_back =
        get_json(&client, &glossary_url, StatusCode::OK).await?;
    assert_eq!(read_back["terms"], saved["terms"]);

    // The same term twice for one language has no defensible winner.
    put_json(
        &client,
        &glossary_url,
        json!({ "terms": [
            { "term": "Library", "target_lang": "ja", "translation": "A" },
            { "term": "Library", "target_lang": "ja", "translation": "B" }
        ]}),
        StatusCode::BAD_REQUEST,
    )
    .await?;

    // An empty translation is refused, and the error says how to keep a
    // term untranslated instead.
    let refusal = client
        .put(&glossary_url)
        .header("Authorization", format!("Bearer {TOKEN}"))
        .json(&json!({ "terms": [
            { "term": "Library", "translation": "" }
        ]}))
        .send()
        .await?;
    assert_eq!(refusal.status(), StatusCode::BAD_REQUEST);
    let refusal = refusal.text().await?;
    assert!(
        refusal.contains("repeat the term itself"),
        "the error must say how to leave a term alone: {refusal}"
    );

    // The rejected writes changed nothing.
    let unchanged =
        get_json(&client, &glossary_url, StatusCode::OK).await?;
    assert_eq!(unchanged["terms"], saved["terms"]);

    let cleared = put_json(
        &client,
        &glossary_url,
        json!({ "terms": [] }),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(cleared["terms"], json!([]));

    // With no model configured, an explicit run says so rather than
    // reporting a successful no-op. The message has to name the setting
    // the operator needs to change.
    let refused = client
        .post(format!(
            "{server_url}/v1beta/repos/{org}/{repo}/translations/run"
        ))
        .header("Authorization", format!("Bearer {TOKEN}"))
        .send()
        .await?;
    assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    let body = refused.text().await?;
    assert!(
        body.contains("LIBRARY_TRANSLATION_MODEL"),
        "the refusal must name the setting to change, got: {body}"
    );

    let _ = shutdown_tx.send(());
    Ok(())
}

async fn graphql(
    client: &Client,
    server_url: &str,
    query: &str,
    variables: Value,
) -> anyhow::Result<Value> {
    graphql_with_optional_operator(
        client, server_url, None, query, variables,
    )
    .await
}

async fn graphql_for_operator(
    client: &Client,
    server_url: &str,
    operator_id: &str,
    query: &str,
    variables: Value,
) -> anyhow::Result<Value> {
    graphql_with_optional_operator(
        client,
        server_url,
        Some(operator_id),
        query,
        variables,
    )
    .await
}

async fn graphql_with_optional_operator(
    client: &Client,
    server_url: &str,
    operator_id: Option<&str>,
    query: &str,
    variables: Value,
) -> anyhow::Result<Value> {
    let mut request = client
        .post(format!("{server_url}/v1/graphql"))
        .header("Authorization", format!("Bearer {TOKEN}"))
        .header("Content-Type", "application/json")
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header("x-user-id", USER_ID)
        .json(&json!({"query": query, "variables": variables}));
    if let Some(operator_id) = operator_id {
        request = request.header("x-operator-id", operator_id);
    }
    let response = request.send().await?;
    let status = response.status();
    let text = response.text().await?;
    if status != StatusCode::OK {
        anyhow::bail!("expected 200 OK, got {status}; response: {text}");
    }
    let response: Value = serde_json::from_str(&text)?;

    if let Some(errors) = response.get("errors") {
        anyhow::bail!("GraphQL errors: {errors}");
    }

    response
        .get("data")
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("GraphQL response missing data"))
}

fn string_at(value: &Value, path: &[&str]) -> anyhow::Result<String> {
    let mut current = value;
    for segment in path {
        current = current.get(segment).ok_or_else(|| {
            anyhow::anyhow!("missing path segment: {segment}")
        })?;
    }
    current
        .as_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| anyhow::anyhow!("path is not a string: {path:?}"))
}

#[tokio::test]
#[ignore = "requires isolated NUMERIC_TEST_DATABASE_URL and LIBRARY_DATABASE_URL"]
async fn numeric_recipe_mcp_rest_graphql_round_trip() -> anyhow::Result<()>
{
    let admin: DatabaseUrl =
        std::env::var("NUMERIC_TEST_DATABASE_URL")?.parse()?;
    library_api::migrations::run_library_migrations(&admin).await?;
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = format!("numeric-{}", unique_suffix());
    let created = mcp_call(
        &client,
        &server,
        "create_org",
        json!({"name":"Numeric test","username":org}),
    )
    .await?;
    let org_id = created["organization"]["id"].as_str().unwrap();
    for (repo, public) in [("lines", false), ("recipes", true)] {
        mcp_call(&client,&server,"create_repo",json!({"org":org,"username":repo,"name":repo,"is_public":public,"skip_sample_data":true})).await?;
    }
    let target=graphql_for_operator(&client,&server,org_id,"query($org:String!){repo(orgUsername:$org,repoUsername:\"lines\"){databases}}",json!({"org":org})).await?;
    let target_db = target["repo"]["databases"][0].as_str().unwrap();
    async fn prop(
        client: &Client,
        server: &str,
        org: &str,
        repo: &str,
        name: &str,
        typ: &str,
        meta: Value,
    ) -> anyhow::Result<String> {
        let p=mcp_call(client,server,"create_property",json!({"org":org,"repo":repo,"name":name,"property_type":typ,"meta":meta})).await?;
        Ok(p["property"]["id"].as_str().unwrap().into())
    }
    let numeric = json!({"precision":28,"scale":12});
    let cost = prop(
        &client,
        &server,
        &org,
        "lines",
        "cost",
        "decimal",
        numeric.clone(),
    )
    .await?;
    let quantity=prop(&client,&server,&org,"lines","amount","quantity",json!({"decimal":numeric,"allowed_units":["g","kg"],"default_unit":"g","unit_version":1})).await?;
    let relation = prop(
        &client,
        &server,
        &org,
        "recipes",
        "lines",
        "relation",
        json!({"database_id":target_db}),
    )
    .await?;
    let servings = prop(
        &client,
        &server,
        &org,
        "recipes",
        "servings",
        "integer",
        Value::Null,
    )
    .await?;
    let total=prop(&client,&server,&org,"recipes","total_cost","rollup",json!({"relation_property_id":relation,"target_property_id":cost,"function":"sum","decimal":numeric})).await?;
    let portion=prop(&client,&server,&org,"recipes","cost_per_serving","formula",json!({"expression":{"op":"divide","left":{"op":"property","id":total},"right":{"op":"property","id":servings}},"decimal":numeric})).await?;
    let rate=prop(&client,&server,&org,"recipes","cost_rate","formula",json!({"expression":{"op":"multiply","left":{"op":"divide","left":{"op":"property","id":portion},"right":{"op":"literal","value":"1000"}},"right":{"op":"literal","value":"100"}},"decimal":numeric})).await?;
    let mut ids = vec![];
    for (price, amount, unit) in
        [("150.5", "150", "g"), ("224.5", "1.5", "kg")]
    {
        let line=mcp_call(&client,&server,"create_data",json!({"org":org,"repo":"lines","name":"Ingredient","property_data":[{"property_id":cost,"value_type":"decimal","value":price},{"property_id":quantity,"value_type":"quantity","value":{"value":amount,"unit":unit}}]})).await?;
        ids.push(line["data"]["id"].as_str().unwrap().to_string());
    }
    let created=mcp_call(&client,&server,"create_data",json!({"org":org,"repo":"recipes","name":"Recipe fixture","property_data":[{"property_id":relation,"value_type":"relation","value":ids},{"property_id":servings,"value_type":"integer","value":3}]})).await?;
    let recipe = created["data"]["id"].as_str().unwrap().to_string();
    // A public recipe can reference private ingredients. Resolve their names
    // only for readers of that repository, in either traversal direction.
    let links_url = format!(
        "{server}/v1beta/repos/{org}/recipes/data/{recipe}/relations"
    );
    let links = get_json(&client, &links_url, StatusCode::OK).await?;
    let outgoing = links["items"].as_array().unwrap();
    assert_eq!(outgoing.len(), 2);
    assert!(outgoing.iter().all(|link| {
        link["repo"] == "lines"
            && link["incoming"] == false
            && link["name"] == "Ingredient"
            && link["propertyId"] == relation
    }));
    let private_links = get_json(
        &client,
        &format!(
            "{server}/v1beta/repos/{org}/lines/data/{}/relations",
            ids[0]
        ),
        StatusCode::OK,
    )
    .await?;
    assert_eq!(private_links["items"][0]["incoming"], true);
    assert_eq!(private_links["items"][0]["dataId"], recipe);
    let denied = client
        .get(&links_url)
        .bearer_auth(DENIED_TOKEN)
        .header("x-platform-id", LIBRARY_TENANT_ID)
        .header("x-user-id", USER_ID)
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    assert_eq!(denied["items"], json!([]));
    let value = |data: &Value, id: &str| {
        data["data"]["property_data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["property_id"] == id)
            .unwrap()["value"]
            .clone()
    };
    assert_eq!(
        value(&created, &total),
        json!({"status":"ready","value":"375"})
    );
    assert_eq!(
        value(&created, &portion),
        json!({"status":"ready","value":"125"})
    );
    assert_eq!(
        value(&created, &rate),
        json!({"status":"ready","value":"12.5"})
    );
    let rest = get_json(
        &client,
        &format!("{server}/v1beta/repos/{org}/lines/data/{}", ids[1]),
        StatusCode::OK,
    )
    .await?;
    assert!(rest["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["value"]["quantity"]
            == json!({"value":"1.5","unit":"kg"})));
    let gql=graphql_for_operator(&client,&server,org_id,"query($org:String!,$id:String!){data(orgUsername:$org,repoUsername:\"recipes\",dataId:$id){propertyData{propertyId value{... on FormulaValue {formula} ... on RollupValue {rollup}}}}}",json!({"org":org,"id":recipe})).await?;
    assert!(gql.to_string().contains("12.5"));
    mcp_call(&client,&server,"update_data",json!({"org":org,"repo":"lines","data_id":ids[0],"name":"Ingredient","property_data":[{"property_id":cost,"value_type":"decimal","value":"375.5"}]})).await?;
    let updated = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org,"repo":"recipes","data_id":recipe}),
    )
    .await?;
    assert_eq!(
        value(&updated, &total),
        json!({"status":"ready","value":"600"})
    );
    assert_eq!(
        value(&updated, &portion),
        json!({"status":"ready","value":"200"})
    );
    let anonymous: Value = client
        .get(format!("{server}/v1beta/repos/{org}/recipes/data/{recipe}"))
        .send()
        .await?
        .json()
        .await?;
    assert!(anonymous["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["value"]["rollup"]
            == json!({"status":"error","code":"access_denied"})));
    mcp_call(&client,&server,"update_data",json!({"org":org,"repo":"recipes","data_id":recipe,"name":"Recipe fixture","property_data":[{"property_id":servings,"value_type":"integer","value":0}]})).await?;
    let zero = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org,"repo":"recipes","data_id":recipe}),
    )
    .await?;
    assert_eq!(
        value(&zero, &portion),
        json!({"status":"error","code":"division_by_zero"})
    );
    let denied=mcp_rpc(&client,&server,Some(TOKEN),"tools/call",json!({"name":"update_data","arguments":{"org":org,"repo":"recipes","data_id":recipe,"name":"Recipe fixture","property_data":[{"property_id":total,"value_type":"rollup","value":"999"}]}})).await?;
    let denied: Value = denied.json().await?;
    assert!(
        denied.get("error").is_some()
            || denied["result"]["isError"] == true
    );
    mcp_call(&client,&server,"update_data",json!({"org":org,"repo":"recipes","data_id":recipe,"name":"Recipe fixture","property_data":[{"property_id":relation,"value_type":"relation","value":[]}]})).await?;
    let empty = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org,"repo":"recipes","data_id":recipe}),
    )
    .await?;
    assert_eq!(value(&empty, &total), json!({"status":"null"}));
    let history = mcp_call(
        &client,
        &server,
        "get_data",
        json!({"org":org, "repo":"recipes", "data_id":recipe, "compare_version":"1"}),
    ).await?;
    let comparison = &history["comparison"];
    assert_eq!(
        comparison["relationNames"][target_db][&ids[0]],
        "Ingredient"
    );
    assert_eq!(comparison["compatible"], true);
    // Computed values depend on the current records and are never persisted.
    let inputs = comparison["properties"].as_array().unwrap();
    assert!(inputs
        .iter()
        .any(|p| p["propertyId"] == relation && p["changed"] == true));
    assert!(inputs.iter().all(|p| p["propertyId"] != total
        && p["propertyId"] != portion
        && p["propertyId"] != rate));
    let invalid=mcp_rpc(&client,&server,Some(TOKEN),"tools/call",json!({"name":"update_data","arguments":{"org":org,"repo":"lines","data_id":ids[0],"name":"Ingredient","property_data":[{"property_id":quantity,"value_type":"quantity","value":{"value":"1","unit":"mL"}}]}})).await?;
    let invalid: Value = invalid.json().await?;
    assert!(
        invalid.get("error").is_some()
            || invalid["result"]["isError"] == true
    );
    shutdown.send(()).ok();
    Ok(())
}

#[tokio::test]
async fn mcp_database_proposal_uses_the_same_approval_and_revision_as_rest(
) -> anyhow::Result<()> {
    let (server, shutdown, _) = setup_test_server().await?;
    let client = create_test_client();
    let org = ga_server::create_organization(&client, &server).await?;
    let repo = "articles";
    ga_server::create_database_repo(&client, &server, &org, repo).await?;
    for name in ["list_record_branches", "get_record_branch"] {
        let response = mcp_rpc(
            &client,
            &server,
            None,
            "tools/call",
            json!({
                "name": name, "arguments": {"org": org, "repo": repo}
            }),
        )
        .await?;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let created = mcp_call(
        &client,
        &server,
        "create_record_branch",
        json!({
            "org":org, "repo":repo, "input": {"name":"release-notes"}
        }),
    )
    .await?;
    let branch = &created["branch"]["id"];
    let edited = mcp_call(&client, &server, "edit_record_branch", json!({
        "org":org, "repo":repo, "branch_id":branch,
        "input": {"operation":"edit", "expectedRevision":"1", "name":"Release notes"}
    })).await?;
    let data = &edited["records"][0]["dataId"];
    let opened = mcp_call(&client, &server, "review_record_branch", json!({
        "org":org, "repo":repo, "branch_id":branch,
        "input": {"action":"submit", "expectedRevision":"2", "title":"Publish the notes"}
    })).await?;
    let list = mcp_call(
        &client,
        &server,
        "list_record_branches",
        json!({"org":org,"repo":repo}),
    )
    .await?;
    assert_eq!(list["items"][0], opened["branch"]);
    let args = json!({
        "name":"review_record_branch",
        "arguments": { "org":org, "repo":repo, "branch_id":branch,
            "input": {"action":"approve", "expectedRevision":"3"} }
    });
    let denied: Value =
        mcp_rpc(&client, &server, Some(TOKEN), "tools/call", args.clone())
            .await?
            .json()
            .await?;
    assert_eq!(denied["error"]["code"], -32001);
    let approved: Value = mcp_rpc(
        &client,
        &server,
        Some(ga_server::REVIEWER_TOKEN),
        "tools/call",
        args,
    )
    .await?
    .json()
    .await?;
    assert_eq!(
        approved["result"]["structuredContent"]["branch"]["status"],
        "approved",
        "{approved}"
    );
    let view = mcp_call(
        &client,
        &server,
        "get_record_branch",
        json!({
            "org":org, "repo":repo, "branch_id":branch
        }),
    )
    .await?;
    let url = format!(
        "{server}/v1beta/repos/{org}/{repo}/branches/{}",
        branch.as_str().unwrap()
    );
    assert_eq!(get_json(&client, &url, StatusCode::OK).await?, view);
    let merged = mcp_call(&client, &server, "review_record_branch", json!({
        "org":org, "repo":repo, "branch_id":branch,
        "input": {"action":"merge", "expectedRevision":view["branch"]["revision"]}
    })).await?;
    assert_eq!(merged["branch"]["status"], "merged");
    let record = mcp_call(
        &client,
        &server,
        "get_data",
        json!({
            "org":org, "repo":repo, "data_id":data, "include_versions":true
        }),
    )
    .await?;
    assert_eq!(
        record["versions"]["current"]["proposal"]["branchId"],
        *branch
    );
    let _ = shutdown.send(());
    Ok(())
}
