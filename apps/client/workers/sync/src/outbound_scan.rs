use crate::auth;
use library_worker_common::{
    api_request, fetch_timeout, now, response_json, variable,
};
use serde::Deserialize;
use serde_json::json;
use wasm_bindgen::{JsCast, JsValue};
use worker::wasm_bindgen_futures::JsFuture;
use worker::*;

const ENABLED: &str = "EXTERNAL_SYNC_SCANNER_ENABLED";
const TOKEN_URL: &str =
    "https://api.n1.tachy.one/v1/auth/workload-identities/token/exchange";
const API: &str = "https://library-api.txcloud.app";
const ACTION: &str = "library_sync:ScanOutbound";
const PATH: &str = "/internal/external-sync/outbound-scan";
const TOKEN_TTL_SECONDS: u64 = 60;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccessToken {
    access_token: String,
    token_type: String,
    expires_in: u64,
}

// Cloudflare documents signing failures and invalid binding metadata
// separately. Pass only our own static labels to the scheduler's log.
fn issuance_error(error: JsValue, preview: bool) -> &'static str {
    let message = js_sys::Reflect::get(&error, &"message".into())
        .ok()
        .and_then(|s| s.as_string())
        .or_else(|| error.as_string())
        .unwrap_or_default();
    if preview {
        // Temporary preview diagnostic. Emit fixed dictionary entries only.
        let words = "error typeerror invalidstateerror securityerror rangeerror domexception notsupportederror invalidaccesserror networkerror operationerror aborterror referenceerror unauthorized forbidden timedout failed failure fail internal unsupported supported available unavailable disabled enabled missing cannot permitted permission allowed only requires required invalid rejected blocked access authorization authorization_error illegal invocation receiver function call request context scope different behalf scheduled scheduler event handler cron fetch service binding worker workers oidc credentials credential federated token tokens identity subject audience algorithm signing sign keys key metadata configuration deployment deployed version script account environment development runtime local remote mode new compatibility date flag needed limit exceeded timeout deadline network unknown unexpected result status statuscode malformed initialization platform validation operation empty cloudflare type object promise is no not for from in must passed code generate issued issue provided signer processing returning pending resource configured valid parameter data requests active use enterprise feature plan name execution id iam not_allowed error_code unsupported_operation class quota api beta response standard session server trace running connection disconnected time wait i/o io source arguments argument asynchronous async resolved javascript invalid_request other public private gateway deployed_user query bound origin not_found region credentials_only events build currently limited one global task 400 401 403 404 429 500 502 503 504 1101";
        let kind = js_sys::Reflect::get(&error, &"name".into())
            .ok()
            .and_then(|s| s.as_string())
            .unwrap_or_default();
        let text = format!("{kind} {message}").to_ascii_lowercase();
        let tags = text
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .filter(|v| !v.is_empty())
            .take(48)
            .map(|v| {
                words
                    .split_ascii_whitespace()
                    .find(|w| *w == v)
                    .unwrap_or("x")
            })
            .collect::<Vec<_>>();
        console_log!("OIDC diagnostic [{}]", tags.join(" "));
    }
    if message.starts_with("authorization_error") {
        "Worker OIDC metadata rejected"
    } else if message.starts_with("Internal error") {
        "Worker OIDC signing failed"
    } else if message.contains("not supported")
        || message.contains("unsupported")
    {
        "Worker OIDC context unsupported"
    } else {
        "Worker OIDC issuance rejected"
    }
}

// workers-rs 0.8 predates the native getToken() binding. Preserve the
// receiver and never propagate JS exceptions containing upstream data.
async fn subject_token(env: &Env) -> Result<String> {
    let binding =
        js_sys::Reflect::get(env, &JsValue::from_str("TACHYON_WIF"))
            .map_err(|_| "Worker OIDC binding unreadable")?;
    if binding.is_null() || binding.is_undefined() {
        return Err("Worker OIDC binding missing".into());
    }
    let issue =
        js_sys::Reflect::get(&binding, &JsValue::from_str("getToken"))
            .map_err(|_| "Worker OIDC method unreadable")?
            .dyn_into::<js_sys::Function>()
            .map_err(|_| "Worker OIDC method missing")?;
    let result = issue
        .call0(&binding)
        .map_err(|_| "Worker OIDC call failed")?;
    // Match JS `await binding.getToken()`. An RPC thenable or a Promise
    // from a different realm fails the binding code's instanceof check.
    JsFuture::from(js_sys::Promise::resolve(&result))
        .await
        .map_err(|error| {
            issuance_error(
                error,
                variable(env, "LIBRARY_WIF_PREVIEW_PROBE").as_deref()
                    == Some("true"),
            )
        })?
        .as_string()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Worker OIDC response invalid".into())
}

async fn scanner_token(env: &Env) -> Result<String> {
    let app = variable(env, "TACHYON_WORKLOAD_IDENTITY_APP_ID")
        .ok_or("Missing scanner workload app")?;
    let tenant = variable(env, "LIBRARY_TENANT_ID")
        .ok_or("Missing scanner workload tenant")?;
    let headers = Headers::new();
    headers.set("content-type", "application/json")?;
    // One fresh subject per exchange. The token only lives for this tick.
    let request = api_request(
        TOKEN_URL,
        Method::Post,
        headers,
        Some(&json!({
            "appId": app, "operatorId": tenant, "environment": "production",
            "action": ACTION, "ttlSeconds": TOKEN_TTL_SECONDS,
            "subjectToken": subject_token(env).await?,
        })),
    )?;
    let mut response = fetch_timeout(request, 10_000)
        .await
        .map_err(|_| "Tachyon WIF exchange unavailable")?;
    if response.status_code() != 200 {
        return Err(format!(
            "Tachyon WIF exchange returned HTTP {}",
            response.status_code()
        )
        .into());
    }
    let token: AccessToken = response_json(&mut response, 16 * 1024)
        .await
        .map_err(|_| "Invalid Tachyon WIF response")?;
    if !token.token_type.eq_ignore_ascii_case("Bearer")
        || !(1..=TOKEN_TTL_SECONDS).contains(&token.expires_in)
        || token.access_token.is_empty()
        || !token.access_token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("Invalid Tachyon WIF response".into());
    }
    Ok(token.access_token)
}

#[derive(Deserialize)]
struct Version {
    timestamp: String,
}

/// Limit readiness checks to the start of a deployment.
/// No public route can trigger a token exchange. HEAD never scans records.
fn deployment_probe(env: &Env, minutes: u32) -> bool {
    let Ok(version) = env.object_var::<Version>("LIBRARY_WORKER_VERSION")
    else {
        return false;
    };
    let age = now() as f64 - js_sys::Date::parse(&version.timestamp);
    (0.0..f64::from(minutes) * 60_000.0).contains(&age)
}

pub async fn run(env: &Env) -> Result<()> {
    let enabled = variable(env, ENABLED)
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("true"));
    if variable(env, "LIBRARY_WIF_PREVIEW_PROBE").as_deref() == Some("true")
    {
        // Never exchange or forward a preview assertion, even if the
        // scanner or the production app ID was accidentally configured.
        // A new preview cron can take 15 minutes to propagate.
        if deployment_probe(env, 20) {
            drop(subject_token(env).await?);
            console_log!("Library preview OIDC issuance verified");
        }
        return Ok(());
    }
    if !enabled
        && (variable(env, "TACHYON_WORKLOAD_IDENTITY_APP_ID").is_none()
            || !deployment_probe(env, 5))
    {
        return Ok(());
    }
    // A preview or a local dev server must never receive the production bearer.
    if auth::api_base(env) != API {
        return Err("Unexpected scanner API origin".into());
    }
    let token = scanner_token(env).await?;
    let headers = Headers::new();
    headers
        .set("authorization", &format!("Bearer {token}"))
        .map_err(|_| "Invalid scanner bearer")?;
    let url = format!("{API}{PATH}");
    let request = if enabled {
        headers.set("content-type", "application/json")?;
        api_request(&url, Method::Post, headers, Some(&json!({})))?
    } else {
        api_request(&url, Method::Head, headers, None)?
    };
    let mut response = fetch_timeout(request, 55_000)
        .await
        .map_err(|_| "Scanner API unavailable")?;
    if !enabled && response.status_code() == 204 {
        console_log!("Library sync Worker identity verified");
        return Ok(());
    }
    if !enabled || !(200..300).contains(&response.status_code()) {
        return Err(format!(
            "scanner API returned HTTP {}",
            response.status_code()
        )
        .into());
    }
    let summary: serde_json::Value =
        response_json(&mut response, 16 * 1024).await?;
    console_log!("external sync scanner completed: {summary}");
    Ok(())
}
