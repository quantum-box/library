//! Exercise the installed CLI without mutating the test runner's environment.
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    path::Path,
    process::Output,
    sync::{Arc, Mutex},
};
use tokio::{net::TcpListener, process::Command};

type Log = Arc<Mutex<Vec<String>>>;
const EXCHANGE: &str = "/v1/auth/workload-identities/token/exchange";

async fn serve(router: Router) -> String {
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
    url
}

fn cli(profile: &Path, tachyon: &str, library: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_library"));
    command
        .env_clear()
        .env("LIBRARY_CONFIG", profile)
        .env("LIBRARY_API_BASE_URL", library)
        .env("TACHYON_API_URL", tachyon)
        .env("TACHYON_TENANT_ID", "tn_job")
        .env("TACHYON_WORKLOAD_IDENTITY_APP_ID", "job")
        .env("TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT", "ci")
        .env("TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_ENV", "JOB_TOKEN")
        .env("JOB_TOKEN", "external-subject")
        .arg("--json");
    command
}

fn check_output(output: Output, success: bool) -> Value {
    let stderr = String::from_utf8(output.stderr).unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    for secret in [
        "external-subject",
        "access-secret",
        "pk_from_disk",
        "runner-secret",
    ] {
        assert!(!stdout.contains(secret) && !stderr.contains(secret));
    }
    assert_eq!(output.status.success(), success, "{stdout}\n{stderr}");
    if success {
        serde_json::from_str(&stdout).unwrap()
    } else {
        Value::String(stderr)
    }
}

#[tokio::test]
async fn manual_workload_bearers_stay_out_of_static_credentials() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("config.json");
    let payload =
        URL_SAFE_NO_PAD.encode(r#"{"token_use":"workload_identity"}"#);
    let token = format!("test.{payload}.access-secret");
    let command = || {
        cli(
            &profile,
            "https://tachyon.example",
            "https://library.example",
        )
    };
    let error = check_output(
        command()
            .args(["auth", "login", "--api-key", &token, "--no-verify"])
            .output()
            .await
            .unwrap(),
        false,
    );
    assert!(error.as_str().unwrap().contains("cannot be saved"));
    assert!(!profile.exists());
    let config = check_output(
        command()
            .args(["--api-key", &token, "mcp", "config"])
            .output()
            .await
            .unwrap(),
        true,
    );
    assert!(config["mcpServers"]["library"].get("headers").is_none());
}

async fn exchange(
    State(log): State<Log>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Json<Value> {
    assert!(!headers.contains_key("authorization"));
    assert_eq!(
        body,
        json!({
            "appId": "job", "operatorId": "tn_job",
            "environment": "ci", "subjectToken": "external-subject"
        })
    );
    log.lock().unwrap().push("exchange".into());
    Json(json!({
        "accessToken": "access-secret", "tokenType": "Bearer",
        "expiresIn": 300
    }))
}

async fn library_api(
    State(log): State<Log>,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> Json<Value> {
    let path = uri.path();
    if headers["authorization"] == "Bearer pk_explicit" {
        log.lock().unwrap().push("explicit".into());
    } else {
        assert_eq!(headers["authorization"], "Bearer access-secret");
        assert_eq!(headers["x-operator-id"], "tn_job");
        log.lock().unwrap().push(path.into());
    }
    Json(match path {
        "/v1beta/orgs/team" => json!({"repos":[{"id":"rp_private"}]}),
        "/v1/graphql" => json!({"data":{"apiKeys":[]}}),
        "/mcp" => json!({"jsonrpc":"2.0","id":1,"result":{"tools":[]}}),
        _ => panic!("unexpected Library request {path}"),
    })
}

#[tokio::test]
async fn keyless_rest_graphql_and_mcp_do_not_read_or_persist_a_login() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("config.json");
    let stored = r#"{"api_key":"pk_from_disk","operator_id":"tn_disk"}"#;
    std::fs::write(&profile, stored).unwrap();
    let log = Log::default();
    let tachyon = serve(
        Router::new()
            .route(EXCHANGE, post(exchange))
            .with_state(log.clone()),
    )
    .await;
    let library =
        serve(Router::new().fallback(library_api).with_state(log.clone()))
            .await;
    let command = || cli(&profile, &tachyon, &library);
    let status = check_output(
        command().args(["auth", "status"]).output().await.unwrap(),
        true,
    );
    assert_eq!(status["credential"], "workload_identity");
    assert_eq!(status["exchange_pending"], true);
    let config = check_output(
        command().args(["mcp", "config"]).output().await.unwrap(),
        true,
    );
    assert!(config["mcpServers"]["library"].get("headers").is_none());
    assert!(log.lock().unwrap().is_empty());

    let list = ["repo", "list", "team"];
    let repos =
        check_output(command().args(list).output().await.unwrap(), true);
    assert_eq!(repos[0]["id"], "rp_private");
    check_output(
        command()
            .args(["api-key", "list", "team"])
            .output()
            .await
            .unwrap(),
        true,
    );
    check_output(
        command().args(["mcp", "tools"]).output().await.unwrap(),
        true,
    );
    check_output(
        command()
            .env("LIBRARY_API_KEY", "pk_explicit")
            .args(list)
            .output()
            .await
            .unwrap(),
        true,
    );
    check_output(
        command()
            .env_remove("JOB_TOKEN")
            .args(list)
            .output()
            .await
            .unwrap(),
        false,
    );
    check_output(
        command()
            .env_remove("TACHYON_TENANT_ID")
            .args(list)
            .output()
            .await
            .unwrap(),
        false,
    );
    assert_eq!(
        *log.lock().unwrap(),
        [
            "exchange",
            "/v1beta/orgs/team",
            "exchange",
            "/v1/graphql",
            "exchange",
            "/mcp",
            "explicit"
        ]
    );
    assert_eq!(std::fs::read_to_string(&profile).unwrap(), stored);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn a_401_renews_one_read_but_never_replays_a_write() {
    let dir = tempfile::tempdir().unwrap();
    let log = Log::default();
    async fn oidc(State(log): State<Log>, h: HeaderMap) -> Json<Value> {
        assert_eq!(h["authorization"], "Bearer runner-secret");
        let count = log.lock().unwrap().len();
        Json(json!({"value":format!("subject-{count}")}))
    }
    async fn rotate(Json(body): Json<Value>) -> Json<Value> {
        let sub = body["subjectToken"].as_str().unwrap();
        Json(json!({
            "tokenType": "Bearer", "expiresIn": 300,
            "accessToken": format!("access-secret-{sub}")
        }))
    }
    async fn expire(
        State(log): State<Log>,
        method: axum::http::Method,
        h: HeaderMap,
    ) -> (StatusCode, Json<Value>) {
        let mut log = log.lock().unwrap();
        let token = format!("Bearer access-secret-subject-{}", log.len());
        assert_eq!(h["authorization"], token);
        log.push(method.to_string());
        if log.len() == 2 {
            (StatusCode::OK, Json(json!({"repos":[]})))
        } else {
            (StatusCode::UNAUTHORIZED, Json(json!({"message":"expired"})))
        }
    }
    let server = serve(
        Router::new()
            .route("/oidc", get(oidc))
            .route(EXCHANGE, post(rotate))
            .fallback(expire)
            .with_state(log.clone()),
    )
    .await;
    let command = || {
        let mut job =
            cli(&dir.path().join("config.json"), &server, &server);
        job.env_remove("TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_ENV")
            .env("ACTIONS_ID_TOKEN_REQUEST_URL", format!("{server}/oidc"))
            .env("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "runner-secret");
        job
    };
    check_output(
        command()
            .args(["repo", "list", "team"])
            .output()
            .await
            .unwrap(),
        true,
    );
    check_output(
        command()
            .args(["repo", "create", "team/docs"])
            .output()
            .await
            .unwrap(),
        false,
    );
    assert_eq!(*log.lock().unwrap(), ["GET", "GET", "POST"]);
}
