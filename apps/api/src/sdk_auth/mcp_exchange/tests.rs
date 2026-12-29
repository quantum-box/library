use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use axum::extract::{Form, State};
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::{routing::post, Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};
use tachyon_sdk::auth::{
    self, AuthApp, CheckPolicyForResourceInput, CheckPolicyInput,
    EvaluatePoliciesBatchInput, Executor, FindUsersByTenantInput,
    MultiTenancy,
};
use tachyon_sdk::workload_identity::{Error, SubjectTokenProvider};

use super::*;
use crate::sdk_auth::caller_token_scope;
use crate::usecase::record_context::RecordAuth;

const USER: &str = "us_01hs2yepy5hw4rz8pdq2wywnwt";
const MCP: &str = "https://library-api.txcloud.app/mcp";
const TARGET: &str = "https://library-api.txcloud.app";
const CREATE: &str = "library:CreateRepo";
const VIEW: &str = "library:ViewRepo";

const TACHYON: &str = "tn_01hjjn348rn3t49zz6hvmfq67p";
/// Library's own tenant, under tachyon.
pub(crate) const LIBRARY: &str = "tn_01j91h09tpj5ehwbwfwfxpak2b";
/// An organization made in Library, under Library.
const NATIVE: &str = "tn_01kshr165k3wwr8xyk0e6vy36c";
/// A company beside Library, under tachyon.
pub(crate) const SIBLING: &str = "tn_01kxz0000000000000000000aa";
/// A company under the one beside Library: where the consent Library
/// used to depend on did not reach.
pub(crate) const NESTED: &str = "tn_01kxz0000000000000000000bb";
/// A company of another platform.
pub(crate) const FOREIGN: &str = "tn_01hjryxysgey07h5jz5wagqj0m";
const EVERY: [&str; 6] =
    [TACHYON, LIBRARY, NATIVE, SIBLING, NESTED, FOREIGN];

/// What tachyon exchanges for: companies under tachyon, at any depth.
fn under_tachyon(company: &str) -> bool {
    ![TACHYON, FOREIGN].contains(&company)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Role {
    /// Holds LibraryUserPolicy.
    Member,
    /// Edits every repository, but does not administer the organization.
    Writer,
    /// May only read one repository.
    Reader,
    /// Belongs to the company with no policy there.
    Bare,
}

/// Tachyon as Library sees it: the exchange and the two endpoints that
/// accept its tokens, over live memberships.
#[derive(Default)]
pub(crate) struct Tachyon {
    pub(crate) members: Mutex<HashMap<String, Role>>,
    proofs: Mutex<HashSet<String>>,
    issued: Mutex<HashMap<String, String>>,
    requests: Mutex<Vec<String>>,
    outage: Mutex<Option<StatusCode>>,
    lifetime: Mutex<i64>,
    /// Anything the external token or a missing check let through.
    pub(crate) violations: Mutex<Vec<String>>,
}

impl Tachyon {
    pub(crate) fn calls(&self) -> Vec<String> {
        std::mem::take(&mut *self.requests.lock().unwrap())
    }

    fn allows(&self, company: &str, action: &str, trn: &str) -> bool {
        match self.members.lock().unwrap().get(company) {
            Some(Role::Member) => action.starts_with("library:"),
            Some(Role::Writer) => {
                [VIEW, "library:ViewPrivateRepo", "library:UpdateRepo"]
                    .contains(&action)
            }
            Some(Role::Reader) => action == VIEW && trn == "trn:one",
            _ => false,
        }
    }

    /// The company a per-call token acts in, as its two endpoints
    /// resolve it.
    fn admit(&self, headers: &HeaderMap) -> Result<String, StatusCode> {
        let header = |name: &str| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string()
        };
        let token = header("authorization");
        let company = token
            .strip_prefix("Bearer ")
            .and_then(|t| self.issued.lock().unwrap().get(t).cloned());
        let Some(company) = company else {
            self.violations
                .lock()
                .unwrap()
                .push(format!("credential {token}"));
            return Err(StatusCode::UNAUTHORIZED);
        };
        if header("x-tachyon-resource") != TARGET
            || header("x-operator-id") != company
            || headers.contains_key("x-platform-id")
        {
            self.violations.lock().unwrap().push("headers".into());
            return Err(StatusCode::UNAUTHORIZED);
        }
        if !self.members.lock().unwrap().contains_key(&company) {
            return Err(StatusCode::FORBIDDEN);
        }
        Ok(company)
    }
}

async fn exchange(
    State(tachyon): State<Arc<Tachyon>>,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let company = form["tenant_id"].clone();
    tachyon
        .requests
        .lock()
        .unwrap()
        .push(format!("exchange {company}"));
    if let Some(status) = *tachyon.outage.lock().unwrap() {
        return status.into_response();
    }
    assert_eq!(form["grant_type"], TOKEN_EXCHANGE_GRANT);
    assert_eq!(form["subject_token_type"], ACCESS_TOKEN_TYPE);
    assert_eq!(form["actor_token_type"], JWT_TOKEN_TYPE);
    assert_eq!(form["resource"], TARGET);
    assert!(form["actor_token"].starts_with("proof-"));
    let fresh = tachyon
        .proofs
        .lock()
        .unwrap()
        .insert(form["actor_token"].clone());
    let chosen = granted(&form["subject_token"]);
    let member = tachyon.members.lock().unwrap().contains_key(&company);
    if !fresh
        || !member
        || !chosen.contains(&company.as_bytes().to_vec())
        || !under_tachyon(&company)
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "invalid_grant",
                "error_description": "refused",
            })),
        )
            .into_response();
    }
    let mut issued = tachyon.issued.lock().unwrap();
    let token = format!("per-call-{}", issued.len());
    issued.insert(token.clone(), company);
    Json(json!({
        "access_token": token,
        "expires_in": *tachyon.lifetime.lock().unwrap(),
    }))
    .into_response()
}

async fn check(
    State(tachyon): State<Arc<Tachyon>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    tachyon.requests.lock().unwrap().push("check".into());
    match tachyon.admit(&headers) {
        Err(status) => status.into_response(),
        Ok(company) => {
            let results: Vec<Value> = body["actions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|action| {
                    let action = action.as_str().unwrap();
                    json!({
                        "action": action,
                        "allowed": tachyon.allows(&company, action, ""),
                    })
                })
                .collect();
            Json(json!({ "results": results })).into_response()
        }
    }
}

async fn authorize(
    State(tachyon): State<Arc<Tachyon>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> StatusCode {
    tachyon.requests.lock().unwrap().push("authorize".into());
    match tachyon.admit(&headers) {
        Err(status) => status,
        Ok(company)
            if tachyon.allows(
                &company,
                body["action"].as_str().unwrap(),
                body["resourceTrn"].as_str().unwrap(),
            ) =>
        {
            StatusCode::NO_CONTENT
        }
        Ok(_) => StatusCode::FORBIDDEN,
    }
}

/// Every other endpoint: what Library asks with its own credential.
async fn service(
    State(tachyon): State<Arc<Tachyon>>,
    uri: Uri,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    tachyon
        .requests
        .lock()
        .unwrap()
        .push(format!("service {}", uri.path()));
    let Some(credential) = headers.get("authorization") else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if credential != "Bearer service-token" {
        tachyon.violations.lock().unwrap().push(uri.to_string());
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if let Some(id) = uri.path().strip_prefix("/v1/auth/users/") {
        return Json(json!({
            "id": id,
            "username": "someone",
            "role": "General",
            "tenants": if id == USER { vec![NESTED] } else { vec![] },
        }))
        .into_response();
    }
    let asked: Value = serde_json::from_slice(&body).unwrap_or_default();
    let results: Vec<Value> = asked["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|action| json!({ "action": action, "allowed": true }))
        .collect();
    Json(json!({
        "results": results,
        "allowed": true,
    }))
    .into_response()
}

#[derive(Default)]
struct Proofs(std::sync::atomic::AtomicUsize);

#[async_trait::async_trait]
impl SubjectTokenProvider for Proofs {
    async fn subject_token(&self, _: &str) -> Result<String, Error> {
        let n = self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(format!("proof-{n}"))
    }
}

pub(crate) async fn tachyon(
    members: &[(&str, Role)],
) -> (Arc<Tachyon>, SdkAuthApp) {
    let state = Arc::new(Tachyon::default());
    *state.lifetime.lock().unwrap() = 300;
    *state.members.lock().unwrap() = members
        .iter()
        .map(|(id, role)| (id.to_string(), *role))
        .collect();
    let app = Router::new()
        .route("/oauth2/token", post(exchange))
        .route("/v1/auth/policies/check", post(check))
        .route("/v1/auth/policies/authorize", post(authorize))
        .fallback(service)
        .with_state(state.clone());
    let listener =
        tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    let mut sdk =
        SdkAuthApp::new(url, &LIBRARY.parse().unwrap(), "service-token");
    sdk.service = sdk.service.with_proof(Arc::new(Proofs::default()));
    (state, sdk)
}

fn token(claims: Value) -> String {
    let mut all = json!({
        "sub": USER, "client_id": "mcp_cli", "aud": MCP,
    });
    all.as_object_mut()
        .unwrap()
        .extend(claims.as_object().unwrap().clone());
    format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(all.to_string()))
}

pub(crate) fn choosing(companies: &[&str]) -> String {
    token(json!({
        "operator_id": companies[0], "operator_ids": companies,
    }))
}

/// A connection made before companies were chosen at consent.
pub(crate) fn older_connection() -> String {
    token(json!({}))
}

pub(crate) fn user(tenants: &[&str]) -> User {
    User {
        id: USER.parse().unwrap(),
        username: "mcp-test-user".into(),
        tenants: tenants.iter().map(|t| t.parse().unwrap()).collect(),
        email: None,
        name: None,
        email_verified: None,
        image: None,
        role: auth::DefaultRole::General,
        metadata: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    }
}

/// The scope Library builds for an organization: its platform, too.
fn scope(company: &str) -> MultiTenancy {
    MultiTenancy::new(
        Some(LIBRARY.parse().unwrap()),
        Some(company.parse().unwrap()),
    )
}

async fn may(
    sdk: &SdkAuthApp,
    token: &str,
    company: &str,
    action: &str,
) -> errors::Result<()> {
    let executor = Executor::User(Box::new(user(&[LIBRARY])));
    caller_token_scope(
        Some(token.to_string()),
        sdk.check_policy(&CheckPolicyInput {
            executor: &executor,
            multi_tenancy: &scope(company),
            action,
        }),
    )
    .await
}

async fn may_on(
    sdk: &SdkAuthApp,
    token: &str,
    company: &str,
    action: &str,
    trn: &str,
) -> errors::Result<()> {
    let executor = Executor::User(Box::new(user(&[LIBRARY])));
    caller_token_scope(
        Some(token.to_string()),
        sdk.check_policy_for_resource(&CheckPolicyForResourceInput {
            executor: &executor,
            multi_tenancy: &scope(company),
            action,
            resource_trn: trn,
        }),
    )
    .await
}

fn forbidden<T: std::fmt::Debug>(result: errors::Result<T>) -> bool {
    matches!(result, Err(errors::Error::Forbidden { .. }))
}

/// Every company around Library, by membership and by whether it was
/// chosen: allowed exactly for a member who chose it, at any depth.
/// Library never answers for the user with its own credential.
#[tokio::test]
async fn a_member_acts_in_the_companies_they_chose_and_no_other() {
    for company in EVERY {
        for role in [
            None,
            Some(Role::Member),
            Some(Role::Writer),
            Some(Role::Reader),
            Some(Role::Bare),
        ] {
            for chosen in [true, false] {
                let members: Vec<_> =
                    role.iter().map(|role| (company, *role)).collect();
                let (tachyon, sdk) = tachyon(&members).await;
                let other =
                    if company == SIBLING { NATIVE } else { SIBLING };
                let token = if chosen {
                    choosing(&[other, company])
                } else {
                    choosing(&[other])
                };
                let reached =
                    chosen && role.is_some() && under_tachyon(company);
                let case = format!("{company} {role:?} {chosen}");

                let write = may(&sdk, &token, company, CREATE).await;
                let allowed = reached && role == Some(Role::Member);
                assert_eq!(write.is_ok(), allowed, "{case}");
                assert!(allowed || forbidden(write), "{case}");

                let read =
                    may_on(&sdk, &token, company, VIEW, "trn:one").await;
                let allowed = reached && role != Some(Role::Bare);
                assert_eq!(read.is_ok(), allowed, "{case}");
                assert!(allowed || forbidden(read), "{case}");

                let calls = tachyon.calls();
                assert!(
                    calls.iter().all(|c| !c.starts_with("service")),
                    "{case}: {calls:?}"
                );
                if !chosen {
                    assert!(calls.is_empty(), "{case}: {calls:?}");
                }
                assert_eq!(
                    *tachyon.violations.lock().unwrap(),
                    Vec::<String>::new(),
                    "{case}"
                );
            }
        }
    }
}

#[tokio::test]
async fn a_reader_of_one_repository_cannot_write_or_read_another() {
    let (_tachyon, sdk) = tachyon(&[(NESTED, Role::Reader)]).await;
    let token = choosing(&[NESTED]);
    may_on(&sdk, &token, NESTED, VIEW, "trn:one").await.unwrap();
    assert!(forbidden(
        may_on(&sdk, &token, NESTED, VIEW, "trn:two").await
    ));
    assert!(forbidden(
        may_on(&sdk, &token, NESTED, "library:UpdateRepo", "trn:one").await
    ));
    assert!(forbidden(may(&sdk, &token, NESTED, CREATE).await));
}

/// A removed member is refused at once, though the per-call token
/// issued before is still unexpired, and a later exchange is refused.
#[tokio::test]
async fn a_removed_member_is_refused_at_once() {
    let (tachyon, sdk) = tachyon(&[(NESTED, Role::Member)]).await;
    let token = choosing(&[NESTED]);
    may(&sdk, &token, NESTED, CREATE).await.unwrap();
    tachyon.members.lock().unwrap().clear();
    assert!(forbidden(may(&sdk, &token, NESTED, CREATE).await));
    let renewed = token.replace(".sig", ".renewed");
    assert!(forbidden(may(&sdk, &renewed, NESTED, CREATE).await));
    assert_eq!(
        tachyon.calls(),
        [
            format!("exchange {NESTED}"),
            "check".into(),
            "check".into(),
            format!("exchange {NESTED}"),
        ]
    );
}

/// One token per company while it lasts, and a fresh proof for each
/// exchange. Tokens about to expire are not reused.
#[tokio::test]
async fn per_call_tokens_are_kept_per_company_until_they_near_expiry() {
    let members = [(NESTED, Role::Member), (SIBLING, Role::Bare)];
    for (lifetime, exchanges) in [(300, 2), (30, 4)] {
        let (tachyon, sdk) = tachyon(&members).await;
        *tachyon.lifetime.lock().unwrap() = lifetime;
        let token = choosing(&[SIBLING, NESTED]);
        for _ in 0..2 {
            may(&sdk, &token, NESTED, CREATE).await.unwrap();
            assert!(forbidden(may(&sdk, &token, SIBLING, CREATE).await));
        }
        assert_eq!(tachyon.issued.lock().unwrap().len(), exchanges);
        assert_eq!(tachyon.proofs.lock().unwrap().len(), exchanges);
    }
}

/// A connection made before companies were chosen keeps working the way
/// it did.
#[tokio::test]
async fn an_older_connection_still_asks_through_the_service() {
    let (tachyon, sdk) = tachyon(&[]).await;
    for older in [
        token(json!({})),
        token(json!({ "operator_id": null, "operator_ids": [] })),
    ] {
        may(&sdk, &older, SIBLING, CREATE).await.unwrap();
        may_on(&sdk, &older, SIBLING, VIEW, "trn:one")
            .await
            .unwrap();
        assert_eq!(chosen_companies(&older), None);
    }
    let calls = tachyon.calls();
    assert_eq!(calls.len(), 4);
    assert!(calls.iter().all(|c| c.starts_with("service")));
    assert!(tachyon.violations.lock().unwrap().is_empty());
}

/// A grant that cannot be read is no grant, and never the older kind
/// of connection.
#[tokio::test]
async fn an_unreadable_grant_is_refused() {
    let (tachyon, sdk) = tachyon(&[(NESTED, Role::Member)]).await;
    for claims in [
        json!({ "operator_id": "" }),
        json!({ "operator_id": 7 }),
        json!({ "operator_ids": NESTED }),
        json!({ "operator_ids": { "0": NESTED } }),
        json!({ "operator_ids": [null] }),
        json!({ "operator_ids": [[NESTED]] }),
    ] {
        let token = token(claims.clone());
        assert!(
            forbidden(may(&sdk, &token, NESTED, CREATE).await),
            "{claims}"
        );
        assert_eq!(chosen_companies(&token), Some(vec![]), "{claims}");
    }
    assert!(tachyon.calls().is_empty());
}

/// An outage says so. It is neither a refusal nor a reason to ask with
/// another credential.
#[tokio::test]
async fn an_outage_is_not_a_refusal() {
    for status in [
        StatusCode::INTERNAL_SERVER_ERROR,
        StatusCode::BAD_GATEWAY,
        StatusCode::TOO_MANY_REQUESTS,
        StatusCode::UNAUTHORIZED,
    ] {
        let (tachyon, sdk) = tachyon(&[(NESTED, Role::Member)]).await;
        *tachyon.outage.lock().unwrap() = Some(status);
        let token = choosing(&[NESTED]);
        assert!(matches!(
            may(&sdk, &token, NESTED, CREATE).await,
            Err(errors::Error::ServiceUnavailable { .. })
        ));
        *tachyon.outage.lock().unwrap() = None;
        may(&sdk, &token, NESTED, CREATE).await.unwrap();
        assert_eq!(
            tachyon.calls(),
            [
                format!("exchange {NESTED}"),
                format!("exchange {NESTED}"),
                "check".into(),
            ]
        );
    }
}

/// Why the MCP server withholds `create_org` from these tokens. The policy
/// is asked of the platform, in no company, so a connection that chose any
/// is refused. Where that question is answered, creating the organization
/// still fails: the token is not sent to tachyon, and nothing stands in for
/// it.
#[tokio::test]
async fn a_client_token_cannot_create_an_organization() {
    let platform = MultiTenancy::new_platform(LIBRARY.parse().unwrap());
    let executor = Executor::User(Box::new(user(&[])));
    let members = [(NESTED, Role::Member), (LIBRARY, Role::Member)];
    for (token, permitted) in [
        (choosing(&[NESTED]), false),
        (choosing(&[LIBRARY]), false),
        (older_connection(), true),
    ] {
        let (tachyon, sdk) = tachyon(&members).await;
        let policy = caller_token_scope(
            Some(token.clone()),
            sdk.check_policy(&CheckPolicyInput {
                executor: &executor,
                multi_tenancy: &platform,
                action: "library:CreateOrganization",
            }),
        )
        .await;
        assert_eq!(policy.is_ok(), permitted, "{policy:?}");
        assert!(permitted || forbidden(policy));
        tachyon.calls();

        let created = caller_token_scope(
            Some(token),
            sdk.create_operator(&auth::CreateOperatorInput {
                executor: &executor,
                multi_tenancy: &platform,
                platform_id: &LIBRARY.parse().unwrap(),
                operator_alias: &"new-org".parse().unwrap(),
                operator_name: "New",
                new_operator_owner_method:
                    auth::NewOperatorOwnerMethod::Inherit,
                new_operator_owner_id: &USER.parse().unwrap(),
                new_operator_owner_password: None,
            }),
        )
        .await;
        assert!(created.is_err());
        assert_eq!(tachyon.calls(), ["service /v1/auth/operators"]);
        assert!(tachyon.violations.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn a_batch_is_answered_for_the_chosen_company_only() {
    let (_tachyon, sdk) = tachyon(&[(NESTED, Role::Member)]).await;
    let executor = Executor::User(Box::new(user(&[])));
    for (company, reached) in [(NESTED, true), (SIBLING, false)] {
        let answer = caller_token_scope(
            Some(choosing(&[NESTED])),
            sdk.evaluate_policies_batch(&EvaluatePoliciesBatchInput {
                executor: &executor,
                multi_tenancy: &scope(company),
                actions: &[CREATE, "auth:FindAllUsers"],
            }),
        )
        .await;
        if reached {
            let allowed: Vec<bool> =
                answer.unwrap().iter().map(|o| o.allowed).collect();
            assert_eq!(allowed, [true, false]);
        } else {
            assert!(forbidden(answer));
        }
    }
}

/// Whether somebody is a member is confirmed only to a caller who may
/// act for the whole organization, never to one who may only edit or read
/// its repositories.
#[tokio::test]
async fn members_are_confirmed_to_organization_members_only() {
    let company: TenantId = NESTED.parse().unwrap();
    let me: auth::UserId = USER.parse().unwrap();
    let stranger: auth::UserId =
        "us_01j702qf86pc2j35s0kv0gv3gy".parse().unwrap();
    for (role, token, answers) in [
        (Role::Member, choosing(&[NESTED]), Some((true, false))),
        (Role::Writer, choosing(&[NESTED]), None),
        (Role::Reader, choosing(&[NESTED]), None),
        (Role::Bare, choosing(&[NESTED]), None),
        (Role::Member, choosing(&[SIBLING]), None),
    ] {
        let (_tachyon, sdk) = tachyon(&[(NESTED, role)]).await;
        let executor = Executor::User(Box::new(user(&[])));
        let scope = scope(NESTED);
        let input = FindUsersByTenantInput {
            executor: &executor,
            multi_tenancy: &scope,
            tenant_id: &company,
        };
        let ask = |id| {
            let (sdk, input) = (&sdk, &input);
            caller_token_scope(Some(token.clone()), async move {
                sdk.contains_members(input, &BTreeSet::from([id])).await
            })
        };
        match answers {
            Some((mine, theirs)) => {
                assert_eq!(ask(&me).await.unwrap(), mine);
                assert_eq!(ask(&stranger).await.unwrap(), theirs);
            }
            None => assert!(forbidden(ask(&me).await)),
        }
    }
}

#[test]
fn membership_counts_in_chosen_companies_only() {
    let everywhere = || user(&[LIBRARY, NESTED]);
    let tenants = |token: &str| {
        within_grant(everywhere(), token)
            .tenants
            .iter()
            .map(|t| t.to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(tenants(&choosing(&[NESTED, SIBLING])), [NESTED]);
    assert!(tenants(&token(json!({ "operator_id": 7 }))).is_empty());
    // Older connections and first-party sessions are unchanged.
    for other in [token(json!({})), "session-jwt".to_string()] {
        assert_eq!(tenants(&other), [LIBRARY, NESTED]);
    }
    assert_eq!(
        chosen_companies(&choosing(&[NESTED, SIBLING, NESTED])).unwrap(),
        [NESTED, SIBLING]
    );
}

/// What is registered with tachyon agrees with what this code asks for and
/// with the workload it runs as. A mismatch refuses every exchange.
#[test]
fn the_registered_resources_match_this_workload() {
    use serde::Deserialize as _;
    let read = |path: &str| {
        std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../..")
                .join(path),
        )
        .unwrap()
    };
    let manifests = read("tachyon.yaml");
    let resources: Vec<Value> =
        serde_yaml::Deserializer::from_str(&manifests)
            .map(|document| Value::deserialize(document).unwrap())
            .filter(|manifest| manifest["kind"] == "OAuth2Resource")
            .collect();
    let [target, mcp, alias] = resources.as_slice() else {
        panic!("the exchange target comes first, then both MCP resources");
    };
    let apps = serde_yaml::Deserializer::from_str(&manifests)
        .next()
        .unwrap();
    let apps = Value::deserialize(apps).unwrap();
    let api = apps["spec"]["apps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|app| app["name"] == "library-api")
        .unwrap();
    let production = &api["environments"]["production"]["envVars"];
    let url = production
        .as_array()
        .unwrap()
        .iter()
        .find(|var| var["name"] == "MCP_RESOURCE_ALIAS_URL")
        .unwrap()["value"]
        .as_str()
        .unwrap();
    assert_eq!(url, "https://api.txlibrary.com/mcp");
    let mut expected = mcp["spec"].clone();
    expected["resource"] = json!(url);
    assert_eq!(alias["spec"], expected);
    for aud in [url, MCP] {
        assert_eq!(target_for_audience(aud, MCP, Some(url)), Some(TARGET));
    }
    assert_eq!(mcp["spec"]["resource"], MCP);
    assert_eq!(target["spec"]["resource"], TARGET);
    assert_eq!(exchange_target(&token(json!({}))).unwrap(), TARGET);
    assert_eq!(target["spec"]["scopes"], json!(["mcp-exchange"]));
    assert!(target["spec"].get("exchange").is_none());

    let exchange = &mcp["spec"]["exchange"];
    assert_eq!(exchange["target"], TARGET);
    assert_eq!(exchange["operatorParents"], json!([TACHYON]));
    let workloads: Value =
        serde_json::from_str(&read(".tachyon/library-wif.json")).unwrap();
    for resource in &resources {
        // The workload is looked up in the resource's own tenant.
        assert_eq!(
            resource["metadata"]["tenantId"],
            workloads["operatorId"]
        );
    }
    let actor = &exchange["actor"];
    assert!(workloads["workloads"].as_array().unwrap().iter().any(|w| {
        w["appId"] == actor["appId"]
            && w["environment"] == actor["environment"]
    }));
}
