//! The MCP tools over real databases, for the user of a connection that was
//! granted chosen companies. Requires MySQL with both migrations applied:
//! `cargo test -p library-api --lib mcp_exchange_db -- --ignored`.

use super::*;
use crate::domain::{Organization, LIBRARY_TENANT};
use crate::sdk_auth::mcp_exchange::tests::{
    choosing, tachyon, user, Role, Tachyon,
};
use value_object::TenantId;

/// Records are not synced anywhere in these tests.
struct NoSync;

#[async_trait::async_trait]
impl outbound_sync::SyncDataInputPort for NoSync {
    async fn execute<'a>(
        &self,
        _: &outbound_sync::SyncDataInputData<'a>,
    ) -> errors::Result<outbound_sync::SyncDataResult> {
        Err(errors::Error::service_unavailable("no sync"))
    }
    async fn delete<'a>(
        &self,
        _: &outbound_sync::DeleteDataInputData<'a>,
    ) -> errors::Result<outbound_sync::SyncDataResult> {
        Err(errors::Error::service_unavailable("no sync"))
    }
}

struct Images;

#[async_trait::async_trait]
impl ImageObjectStore for Images {
    async fn put(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: axum::body::Bytes,
    ) -> errors::Result<()> {
        Err(errors::Error::service_unavailable("no images"))
    }
    async fn presigned_get(
        &self,
        _: &str,
        _: &str,
    ) -> errors::Result<url::Url> {
        Err(errors::Error::service_unavailable("no images"))
    }
}

struct Fixture {
    library: Arc<LibraryApp>,
    sdk: Arc<SdkAuthApp>,
    tachyon: Arc<Tachyon>,
}

impl Fixture {
    async fn new(members: &[(&str, Role)]) -> Self {
        let (tachyon, sdk) = tachyon(members).await;
        let sdk = Arc::new(sdk);
        let db = persistence::test_helper::setup_test_db("library").await;
        let url = std::env::var("DEV_DATABASE_URL")
            .unwrap_or_else(|_| "mysql://root:@localhost:15000".into());
        let records = database_manager::factory_client(format!(
            "{url}/tachyon_apps_database_manager"
        ))
        .await
        .unwrap();
        let library = LibraryApp::new(
            db.clone(),
            Arc::new(records),
            sdk.clone(),
            Arc::new(NoSync),
            Arc::new(
                inbound_sync::interface_adapter::SqlxWebhookEndpointRepository::new(
                    db.pool(),
                ),
            ),
            Arc::new(
                inbound_sync::interface_adapter::SqlxSyncStateRepository::new(
                    db.pool(),
                ),
            ),
        )
        .await;
        Self {
            library: Arc::new(library),
            sdk,
            tachyon,
        }
    }

    /// An organization imported from tachyon with a repository of its own,
    /// named after the tenant.
    async fn import(&self, id: &TenantId) -> String {
        let name = format!("org-{}", id.as_str().trim_start_matches("tn_"));
        self.library
            .organization_repo
            .insert(&Organization::adopt(
                id,
                &name.parse().unwrap(),
                &name.parse().unwrap(),
                &LIBRARY_TENANT,
            ))
            .await
            .unwrap();
        name
    }

    /// Call a tool as a client holding `token`. The error is its text.
    async fn call(
        &self,
        token: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<Value, String> {
        let executor = LibraryExecutor {
            inner: LibraryExecutorKind::User(Box::new(user(&[]))),
            original_token: Some(token.to_string()),
        };
        let mut auth = McpAuthContext::authenticated(
            executor.clone(),
            executor.caller_auth_app(&self.sdk).unwrap(),
        );
        auth.oauth_scopes = Some(OAuthScopes {
            read: true,
            write: true,
        });
        let response = crate::sdk_auth::caller_token_scope(
            Some(token.to_string()),
            handle_rpc(
                self.library.clone(),
                McpImages {
                    store: Arc::new(Images),
                    base_url: "http://localhost".into(),
                },
                auth,
                serde_json::from_value(json!({
                    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                    "params": { "name": tool, "arguments": arguments },
                }))
                .unwrap(),
            ),
        )
        .await;
        let result = &response["result"];
        let text = result["content"][0]["text"].as_str();
        if response.get("error").is_some() || result["isError"] == true {
            return Err(response.to_string());
        }
        Ok(serde_json::from_str(text.unwrap()).unwrap())
    }

    async fn listed(&self, token: &str) -> Vec<String> {
        let orgs = self.call(token, "list_orgs", json!({})).await.unwrap();
        orgs["organizations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|org| org["username"].as_str().unwrap().to_string())
            .collect()
    }
}

fn repo(org: &str, username: &str) -> Value {
    json!({
        "org": org, "name": "Artifacts", "username": username,
        "is_public": false, "skip_sample_data": true,
    })
}

/// The whole of putting a page into an organization over MCP, in a company
/// chosen at consent. Every request to tachyon for the user carries a
/// per-call token, and none asks Library to answer for them.
#[tokio::test]
#[ignore = "requires MySQL with the library migrations applied"]
async fn mcp_exchange_db_a_member_works_in_a_chosen_company() {
    let (chosen, unchosen) = (TenantId::default(), TenantId::default());
    let members = [
        (chosen.as_str(), Role::Member),
        (unchosen.as_str(), Role::Member),
    ];
    let fixture = Fixture::new(&members).await;
    let org = fixture.import(&chosen).await;
    let other = fixture.import(&unchosen).await;
    let token = choosing(&[chosen.as_str()]);

    assert_eq!(fixture.listed(&token).await, [org.as_str()]);
    fixture
        .call(&token, "create_repo", repo(&org, "artifacts"))
        .await
        .unwrap();
    let property = fixture
        .call(
            &token,
            "create_property",
            json!({
                "org": org, "repo": "artifacts", "name": "body",
                "property_type": "html",
            }),
        )
        .await
        .unwrap();
    let page = "<!doctype html><p>図解</p>";
    let created = fixture
        .call(
            &token,
            "create_data",
            json!({
                "org": org, "repo": "artifacts", "name": "Diagram",
                "property_data": [{
                    "property_id": property["property"]["id"],
                    "value_type": "html", "value": page,
                }],
            }),
        )
        .await
        .unwrap();
    let read = json!({
        "org": org, "repo": "artifacts", "data_id": created["data"]["id"],
    });
    let stored = fixture
        .call(&token, "get_data", read.clone())
        .await
        .unwrap();
    assert!(stored.to_string().contains("図解"), "{stored}");
    let repos = fixture
        .call(&token, "list_repos", json!({ "org": org }))
        .await
        .unwrap();
    assert_eq!(repos["repos"].as_array().unwrap().len(), 1);

    // A company the user belongs to but did not choose stays closed, and
    // so does this one for a connection that chose only the other.
    let refused = fixture
        .call(&token, "create_repo", repo(&other, "artifacts"))
        .await
        .unwrap_err();
    assert!(refused.contains("Reconnect Library"), "{refused}");
    let elsewhere = choosing(&[unchosen.as_str()]);
    assert_eq!(fixture.listed(&elsewhere).await, [other.as_str()]);
    fixture
        .call(&elsewhere, "get_data", read.clone())
        .await
        .unwrap_err();
    let hidden = fixture
        .call(&elsewhere, "list_repos", json!({ "org": org }))
        .await
        .unwrap();
    assert_eq!(hidden["repos"], json!([]));

    // Removed from the company, the same connection loses all of it.
    fixture
        .tachyon
        .members
        .lock()
        .unwrap()
        .remove(chosen.as_str());
    assert!(fixture.listed(&token).await.is_empty());
    fixture.call(&token, "get_data", read).await.unwrap_err();
    fixture
        .call(&token, "create_repo", repo(&org, "later"))
        .await
        .unwrap_err();
    assert_eq!(
        *fixture.tachyon.violations.lock().unwrap(),
        Vec::<String>::new()
    );
}

/// Choosing a company grants nothing the user does not hold there.
#[tokio::test]
#[ignore = "requires MySQL with the library migrations applied"]
async fn mcp_exchange_db_a_choice_grants_no_permission() {
    for role in [Some(Role::Bare), Some(Role::Reader), None] {
        let company = TenantId::default();
        let members: Vec<_> =
            role.iter().map(|role| (company.as_str(), *role)).collect();
        let fixture = Fixture::new(&members).await;
        let org = fixture.import(&company).await;
        let token = choosing(&[company.as_str()]);
        assert!(fixture.listed(&token).await.is_empty());
        fixture
            .call(&token, "create_repo", repo(&org, "artifacts"))
            .await
            .unwrap_err();
        assert_eq!(
            *fixture.tachyon.violations.lock().unwrap(),
            Vec::<String>::new()
        );
    }
}

/// Creating an organization is refused before anything is asked of
/// tachyon, with the way to do it instead.
#[tokio::test]
#[ignore = "requires MySQL with the library migrations applied"]
async fn mcp_exchange_db_create_org_says_where_to_create_it() {
    let company = TenantId::default();
    let fixture = Fixture::new(&[(company.as_str(), Role::Member)]).await;
    let refused = fixture
        .call(
            &choosing(&[company.as_str()]),
            "create_org",
            json!({ "name": "New", "username": "new-org" }),
        )
        .await
        .unwrap_err();
    assert!(refused.contains(MCP_WEBSITE_URL), "{refused}");
    assert!(fixture.tachyon.calls().is_empty());
}

/// With the external sync engine on, an edit goes through the versioned
/// writer. The policy alone decides who may edit: neither a connection
/// without a membership list nor a request naming Library's own tenant, as
/// the apps send by default, may be answered "resource not found".
#[tokio::test]
#[ignore = "requires MySQL with the library migrations applied"]
async fn mcp_exchange_db_versioned_edits_follow_the_policy() {
    use crate::usecase::{
        DataEdit, UpdateData, UpdateDataInputData, UpdateDataInputPort,
    };
    use tachyon_sdk::auth::MultiTenancy;

    let company = TenantId::default();
    let fixture = Fixture::new(&[(company.as_str(), Role::Member)]).await;
    let org = fixture.import(&company).await;
    let token = choosing(&[company.as_str()]);
    fixture
        .call(&token, "create_repo", repo(&org, "notes"))
        .await
        .unwrap();
    let created = fixture
        .call(
            &token,
            "create_data",
            json!({
                "org": org, "repo": "notes", "name": "before",
                "property_data": [],
            }),
        )
        .await
        .unwrap();
    let data_id = created["data"]["id"].as_str().unwrap().to_string();

    let url = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@localhost:15000".into());
    // The storage mode production runs with.
    let records = database_manager::factory_client_with_property_value_mode(
        format!("{url}/tachyon_apps_database_manager"),
        database_manager::property_value_rollout::PropertyValueStorageMode::DualWriteLegacyRead,
    )
    .await
    .unwrap();
    let update = UpdateData::new_with_versioned_record_mutation(
        fixture.library.get_organization_by_username.clone(),
        crate::interface_adapter::GetRepoByUsernameQueryImpl::new(
            persistence::test_helper::setup_test_db("library").await,
        ),
        fixture.sdk.clone(),
        Arc::new(records),
    );
    let edit = |scope: MultiTenancy, name: &'static str| {
        let (update, token) = (update.clone(), token.clone());
        let (org, data_id) = (org.clone(), data_id.clone());
        async move {
            let executor = LibraryExecutor {
                inner: LibraryExecutorKind::User(Box::new(user(&[]))),
                original_token: Some(token.clone()),
            };
            crate::sdk_auth::caller_token_scope(
                Some(token),
                update.execute(UpdateDataInputData {
                    executor: &executor,
                    multi_tenancy: &scope,
                    actor: "",
                    org_username: &org,
                    repo_username: "notes",
                    data_id: &data_id,
                    edit: DataEdit::Patch {
                        name,
                        property_data: vec![],
                        expected_version: None,
                    },
                }),
            )
            .await
        }
    };
    let platform = Some(LIBRARY_TENANT.clone());
    for (operator, name) in [
        (Some(company.clone()), "named the organization"),
        (platform.clone(), "named the platform"),
        (None, "named nothing"),
    ] {
        let scope = MultiTenancy::new(platform.clone(), operator);
        let (data, _) = edit(scope, name).await.unwrap();
        assert_eq!(data.name().to_string(), name);
    }

    // Still refused without the permission, and across organizations.
    let scope = |id: &TenantId| {
        MultiTenancy::new(platform.clone(), Some(id.clone()))
    };
    edit(scope(&TenantId::default()), "elsewhere")
        .await
        .unwrap_err();
    fixture
        .tachyon
        .members
        .lock()
        .unwrap()
        .insert(company.to_string(), Role::Reader);
    edit(scope(&company), "reader").await.unwrap_err();
}
