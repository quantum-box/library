use super::*;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{collections::HashMap, io::Write};
use tokio::net::TcpListener;

const TENANT: &str = "tn_test";

fn settings(
    url: &str,
    items: &[(&str, &str)],
) -> Result<Option<WorkloadIdentityConfig>, Error> {
    WorkloadIdentityConfig::from_settings(url, TENANT, None, |name| {
        let key = name
            .strip_prefix("TACHYON_WORKLOAD_IDENTITY_")
            .unwrap_or(name);
        items
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v.to_string())
    })
}

fn credentials(
    url: &str,
    extra: &[(&str, &str)],
) -> WorkloadIdentityCredentials {
    let mut items = vec![("APP_ID", "build"), ("ENVIRONMENT", "ci")];
    items.extend_from_slice(extra);
    WorkloadIdentityCredentials::new(
        settings(url, &items).unwrap().unwrap(),
    )
    .unwrap()
}

#[test]
fn opt_in_and_fail_closed() {
    // Ordinary jobs can have permission to get OIDC tokens for other purposes.
    assert!(settings(
        DEFAULT_API_URL,
        &[("ACTIONS_ID_TOKEN_REQUEST_URL", "ignored")]
    )
    .unwrap()
    .is_none());
    for partial in [
        "APP_ID",
        "ENVIRONMENT",
        "SUBJECT_TOKEN_FILE",
        "SUBJECT_TOKEN_ENV",
        "AUDIENCE",
        "TTL",
        "ACTION",
    ] {
        assert!(settings(DEFAULT_API_URL, &[(partial, "value")]).is_err());
    }
    let base = [("APP_ID", "build"), ("ENVIRONMENT", "ci")];
    assert!(settings(DEFAULT_API_URL, &base).is_err());
    let binding = |app: &str, env: &str| {
        settings(
            DEFAULT_API_URL,
            &[
                ("APP_ID", app),
                ("ENVIRONMENT", env),
                ("SUBJECT_TOKEN_FILE", "subject"),
            ],
        )
    };
    assert!(binding(&"a".repeat(128), &"b".repeat(64)).is_ok());
    assert!(binding(&"a".repeat(129), "ci").is_err());
    assert!(binding("app_build", &"b".repeat(65)).is_err());
    assert!(binding("app/name", "ci").is_err());
    assert!(binding("app_build", "pre view").is_err());
    assert!(binding("app_build", "preview-1").is_ok());
    for invalid in [
        ("SUBJECT_TOKEN_ENV", "another"),
        ("AUDIENCE", ""),
        ("TTL", "59"),
        ("TTL", "901"),
        ("TTL", "ten"),
    ] {
        let mut items = base.to_vec();
        items.extend([("SUBJECT_TOKEN_FILE", "subject"), invalid]);
        assert!(settings(DEFAULT_API_URL, &items).is_err());
    }
    assert!(WorkloadIdentityConfig::from_settings(
        DEFAULT_API_URL,
        "not-a-tenant",
        None,
        |_| Some("v".into())
    )
    .is_err());
    for url in [
        "http://issuer.example",
        "https://name:pw@issuer.example",
        "https://issuer.example?token=redacted",
        "https://issuer.example#fragment",
    ] {
        assert!(validate_api_url(url).is_err());
    }
}

async fn serve(router: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(
        async move { axum::serve(listener, router).await.unwrap() },
    );
    url
}

type Exchanges = Arc<Mutex<Vec<Value>>>;

async fn exchange(
    State(log): State<Exchanges>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    assert!(!headers.contains_key("authorization"));
    let mut requests = log.lock().await;
    requests.push(body);
    Json(json!({
        "accessToken": format!("issued-{}", requests.len()),
        "tokenType": "Bearer", "expiresIn": 300
    }))
}

#[tokio::test]
async fn concurrent_calls_share_an_exchange_then_read_the_rotated_file() {
    let log = Exchanges::default();
    let url = serve(
        Router::new()
            .route(EXCHANGE_PATH, post(exchange))
            .with_state(log.clone()),
    )
    .await;
    let mut file = tempfile::NamedTempFile::new().unwrap();
    writeln!(file, "first-subject").unwrap();
    let provider = credentials(
        &url,
        &[("SUBJECT_TOKEN_FILE", file.path().to_str().unwrap())],
    );
    let (a, b) =
        tokio::join!(provider.access_token(), provider.access_token());
    assert_eq!(a.unwrap(), "issued-1");
    assert_eq!(b.unwrap(), "issued-1");
    assert_eq!(
        *log.lock().await,
        [json!({
            "appId": "build", "environment": "ci", "operatorId": TENANT,
            "subjectToken": "first-subject"
        })]
    );
    let debug = format!("{provider:?}");
    assert!(!debug.contains("issued-"));
    assert!(!debug.contains(file.path().to_str().unwrap()));

    std::fs::write(file.path(), "second-subject").unwrap();
    {
        let mut cache = provider.cached.lock().await;
        let old = cache.as_mut().unwrap();
        assert_eq!(old.lifetime, Duration::from_secs(240));
        // Lambda was suspended near expiry while the monotonic clock paused.
        old.issued_at -= old.lifetime;
    }
    assert_eq!(provider.access_token().await.unwrap(), "issued-2");
    provider.invalidate("issued-1").await;
    assert_eq!(provider.access_token().await.unwrap(), "issued-2");
    assert_eq!(log.lock().await[1]["subjectToken"], "second-subject");
    provider.invalidate("issued-2").await;
    std::fs::write(file.path(), "  ").unwrap();
    assert!(provider.access_token().await.is_err());
    assert_eq!(log.lock().await.len(), 2);
}

async fn github_oidc(
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer runner-secret");
    assert_eq!(q["audience"], DEFAULT_AUDIENCE);
    assert_eq!(q["job"], "42");
    Json(json!({"value":"github-subject"}))
}

#[tokio::test]
async fn github_and_tachyon_only_receive_their_own_credentials() {
    let log = Exchanges::default();
    let url = serve(
        Router::new()
            .route("/oidc", get(github_oidc))
            .route(EXCHANGE_PATH, post(exchange))
            .with_state(log.clone()),
    )
    .await;
    let provider = credentials(
        &url,
        &[
            (
                "ACTIONS_ID_TOKEN_REQUEST_URL",
                &format!("{url}/oidc?job=42"),
            ),
            ("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "runner-secret"),
            ("ACTION", "library:ViewRepo"),
            ("TTL", "60"),
        ],
    );
    assert_eq!(provider.access_token().await.unwrap(), "issued-1");
    assert_eq!(
        *log.lock().await,
        [json!({
            "appId": "build", "environment": "ci", "operatorId": TENANT,
            "subjectToken": "github-subject", "action": "library:ViewRepo", "ttlSeconds": 60
        })]
    );
}

#[tokio::test]
async fn errors_are_redacted_and_failures_are_never_cached_or_redirected() {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    writeln!(file, "sensitive-subject").unwrap();
    let secret = "sensitive-subject";
    let invalid = [
        (StatusCode::FORBIDDEN, json!({"message":secret})),
        (StatusCode::TEMPORARY_REDIRECT, json!({"message":secret})),
        (
            StatusCode::OK,
            json!({"tokenType":"Basic","accessToken":secret,"expiresIn":300}),
        ),
        (
            StatusCode::OK,
            json!({"tokenType":"Bearer","accessToken":secret,"expiresIn":0}),
        ),
        (
            StatusCode::OK,
            json!({"tokenType":"Bearer","accessToken":"bad\nheader","expiresIn":300}),
        ),
        (StatusCode::OK, json!({"accessToken":secret})),
    ];
    for (status, body) in invalid {
        let endpoint = post(move || async move {
            (status, [("location", "/other")], Json(body))
        });
        let other = post(|| async {
            Json(json!({
                "tokenType": "Bearer", "accessToken": "redirected",
                "expiresIn": 300
            }))
        });
        let url = serve(
            Router::new()
                .route(EXCHANGE_PATH, endpoint)
                .route("/other", other),
        )
        .await;
        let provider = credentials(
            &url,
            &[("SUBJECT_TOKEN_FILE", file.path().to_str().unwrap())],
        );
        let error = provider.access_token().await.unwrap_err();
        assert!(!format!("{error} {error:?}").contains(secret));
        assert!(provider.cached.lock().await.is_none());
    }
}
