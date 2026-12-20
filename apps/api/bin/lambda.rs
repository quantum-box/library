use clap::Parser;
use lambda_http::{
    lambda_runtime, request::LambdaRequest, Adapter, Error, LambdaEvent,
    Service,
};
use library_api::LIBRARY_TENANT;
use std::env::set_var;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use library_api::sdk_auth::{SdkAuthApp, SdkOAuthTokenRepository};

/// Marks the synthetic event Tachyon sends to the candidate alias before it
/// promotes stable traffic. All three must match, so nothing that can reach
/// the public Function URL is able to start a migration.
const MIGRATION_GATE_ROUTE_KEY: &str = "LIBRARY_MIGRATION_GATE";
const MIGRATION_GATE_PATH: &str = "/";
const MIGRATION_GATE_DOMAIN: &str = "library-api-migration-gate.internal";

/// The tracing filter for this Lambda.
///
/// The shared default ends in `DEBUG`, which in production wrote a debug
/// line per property per record (hundreds for one list request) to
/// CloudWatch and the OpenTelemetry exporter on the request path.
/// Production keeps the shared target switches and stops at `INFO`.
fn lambda_log_filter(environment: &str) -> Vec<&'static str> {
    let environment = environment.to_ascii_lowercase();
    let production = environment == "prod" || environment == "production";
    telemetry::DEFAULT_FILTER
        .iter()
        .map(|directive| {
            if production && *directive == "DEBUG" {
                "INFO"
            } else {
                *directive
            }
        })
        .collect()
}

fn main() -> Result<(), Error> {
    // PLT-6022: before config, tracing, Sentry and any HTTP client.
    // provided.al2023 still trusts the compromised eMudhra (emSign) roots
    // through its CA bundle and /etc/ssl/certs hash links, and native-tls
    // caches the OpenSSL probe the first time a connector is built.
    // `#[tokio::main]` would start the worker threads before this line,
    // and install() mutates SSL_CERT_FILE / SSL_CERT_DIR, so it runs
    // while the process is still single-threaded.
    os_trust::install();

    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run())
}

async fn run() -> Result<(), Error> {
    let config = library_api::Config::parse();
    config.validate_for_server_startup()?;
    let property_value_mode = config.property_value_storage_mode.parse()?;
    let property_definition_mode =
        config.property_definition_storage_mode.parse()?;

    telemetry::init_production_tracing(telemetry::TracingConfig {
        environment: config.environment.as_str(),
        crate_name: "library-api",
        filter: Some(lambda_log_filter(config.environment.as_str())),
        otel_endpoint: config.otel_exporter_otlp_endpoint.clone(),
        insi: Some(false),
        // OTel/X-Ray: enabled via OTEL_ENABLED env var, uses ADOT Lambda layer
        otel_enabled: None, // reads from OTEL_ENABLED
        otel_sampling_rate: None, // reads from OTEL_TRACES_SAMPLER_ARG (default 10%)
    });
    tracing::info!(
        mode = ?property_value_mode,
        "configured PropertyValue storage rollout mode"
    );
    tracing::info!(
        mode = ?property_definition_mode,
        "configured PropertyDefinition storage rollout mode"
    );

    // Hold the Sentry guard for the Lambda runtime lifetime so events
    // forwarded by sentry_tracing are flushed before process exit.
    let _sentry_guard = config
        .sentry_dsn
        .as_deref()
        .map(|dsn| telemetry::init_sentry(dsn, sentry::release_name!()));

    // Kept as the raw string the operator configured: the migration gate
    // reconnects with it, and `DatabaseUrl`'s Display masks the password.
    let raw_database_url: Arc<str> = Arc::from(config.database_url.clone());
    let database_url =
        config.database_url.parse::<value_object::DatabaseUrl>()?;
    let database_layout =
        library_api::DatabaseLayout::from_runtime(database_url)?;
    // One pool per physical database, opened here and shared by
    // everything below. The pools connect on first query, so a cold
    // start no longer waits on the database before it can serve.
    let pools = database_layout.open_pools();

    let database_app = Arc::new(database_manager::factory_client_with_db(
        pools.database_manager.clone(),
        property_value_mode,
        property_definition_mode,
    )?);

    set_var("AWS_LAMBDA_HTTP_IGNORE_STAGE_IN_PATH", "true");

    // Create SdkAuthApp for REST-based auth operations
    let sdk = Arc::new(SdkAuthApp::from_config(&config)?);

    // OAuth credentials come from Tachyon's IaC configuration, which
    // means a round trip to tachyon-api. Resolving them on first use
    // keeps that round trip off the startup path.
    use inbound_sync::interface_adapter::gateway::HttpOAuthService;
    use inbound_sync_domain::{
        OAuthCredentialsSource, OAuthTokenRepository,
    };
    use library_api::oauth_bootstrap::OAuthBootstrap;

    let oauth_token_repo: Arc<dyn OAuthTokenRepository> =
        Arc::new(SdkOAuthTokenRepository::new(sdk.clone()));

    let oauth_bootstrap =
        Arc::new(OAuthBootstrap::new(sdk.clone(), LIBRARY_TENANT.clone()));
    // Warm the configuration in the background so the first OAuth
    // flow does not pay for it. Nothing waits on this, and nothing
    // depends on it finishing: a request that arrives first resolves
    // the configuration itself. On Lambda the task may also be frozen
    // mid-flight between invocations, which is equally harmless.
    // Preview has only lookup permissions. Do not request production
    // OAuth secrets on every preview cold start.
    if std::env::var("TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT").as_deref()
        == Ok("production")
    {
        let warm_oauth = oauth_bootstrap.clone();
        tokio::spawn(async move {
            warm_oauth.get().await;
        });
    }

    let oauth_service = Arc::new(
        HttpOAuthService::new(oauth_token_repo.clone())
            .with_credential_source(
                oauth_bootstrap.clone() as Arc<dyn OAuthCredentialsSource>
            ),
    );

    let github = Arc::new(github_provider::GitHub::new(Some(
        oauth_bootstrap.clone()
            as Arc<dyn github_provider::OAuthConfigSource>,
    )));
    let provider_secrets =
        Arc::new(inbound_sync::WebhookSecretStore::new());

    // Kept for the warm-up below; the router takes ownership of both.
    let warm_pools = pools.clone();
    let warm_sdk = sdk.clone();

    let app = library_api::router(
        pools,
        sdk,
        database_app,
        github,
        oauth_service,
        oauth_token_repo,
        provider_secrets,
        oauth_bootstrap,
    )
    .await
    .expect("library api router error");

    warm_start(&warm_pools, &warm_sdk).await;

    tracing::info!("start lambda...");
    // Tachyon invokes the candidate alias with a synthetic API Gateway event
    // before promoting it to stable traffic. Migrations run only for that
    // event; an ordinary cold start just builds serving dependencies, so a
    // poisoned history stops the deployment instead of the live API.
    lambda_runtime::run(DeployMigrationGate::new(
        Adapter::from(app),
        raw_database_url,
        warm_sdk,
    ))
    .await
}

/// How long start-up spends opening connections before it serves anyway.
const WARM_START_BUDGET: std::time::Duration =
    std::time::Duration::from_millis(1_500);

/// Database connections opened per pool at start-up. The data list reads
/// up to three statements at once, so one would leave it waiting on the
/// rest.
const WARM_DB_CONNECTIONS: usize = 3;

/// Open the connections the first request would otherwise open itself.
///
/// The pools connect lazily and the Tachyon client has no connection yet,
/// so the first request after a cold start paid for the database handshakes
/// and a TLS handshake to tachyon-api -- at the execution environment's
/// throttled CPU. Start-up runs with the full CPU, so they are opened here.
/// Nothing depends on this: anything that fails or runs out of time is left
/// for the first request to open, as before, and start-up never fails here.
async fn warm_start(pools: &library_api::DatabasePools, sdk: &SdkAuthApp) {
    let started = std::time::Instant::now();
    let db = async {
        let mut pools_to_warm = vec![pools.library.clone()];
        if !Arc::ptr_eq(&pools.library, &pools.database_manager) {
            pools_to_warm.push(pools.database_manager.clone());
        }
        let acquires = pools_to_warm.iter().flat_map(|db| {
            (0..WARM_DB_CONNECTIONS).map(move |_| async move {
                // Held until every acquire has finished, so each opens a
                // connection of its own; dropped back into the pool after.
                let pool = db.pool();
                pool.acquire().await
            })
        });
        let connections = futures_util::future::join_all(acquires).await;
        connections.iter().filter(|c| c.is_ok()).count()
    };
    let tachyon = sdk.warm_connection(WARM_START_BUDGET);
    match tokio::time::timeout(
        WARM_START_BUDGET,
        futures_util::future::join(db, tachyon),
    )
    .await
    {
        Ok((opened, ())) => tracing::info!(
            db_connections = opened,
            elapsed_ms = started.elapsed().as_millis() as u64,
            "warm start finished"
        ),
        Err(_) => tracing::info!(
            elapsed_ms = started.elapsed().as_millis() as u64,
            "warm start ran out of time; the first request opens the rest"
        ),
    }
}

struct DeployMigrationGate<S> {
    inner: S,
    database_url: Arc<str>,
    sdk: Arc<SdkAuthApp>,
}

impl<S> DeployMigrationGate<S> {
    fn new(inner: S, database_url: Arc<str>, sdk: Arc<SdkAuthApp>) -> Self {
        Self {
            inner,
            database_url,
            sdk,
        }
    }
}

impl<S> Service<LambdaEvent<LambdaRequest>> for DeployMigrationGate<S>
where
    S: Service<LambdaEvent<LambdaRequest>>,
    S::Future: Send + 'static,
    S::Response: 'static,
    S::Error: Into<Error>,
{
    type Response = S::Response;
    type Error = Error;
    type Future = Pin<
        Box<
            dyn Future<Output = Result<Self::Response, Self::Error>> + Send,
        >,
    >;

    fn poll_ready(
        &mut self,
        context: &mut Context<'_>,
    ) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(context).map_err(Into::into)
    }

    fn call(&mut self, event: LambdaEvent<LambdaRequest>) -> Self::Future {
        let is_migration_gate = is_migration_gate_event(&event.payload);
        let database_url = Arc::clone(&self.database_url);
        let sdk = self.sdk.clone();
        let response = self.inner.call(event);

        Box::pin(async move {
            if is_migration_gate {
                sdk.check_deployment_identity()
                    .await
                    .map_err(|error| Error::from(error.to_string()))?;
                library_api::migrations::run_migration_gate(&database_url)
                    .await
                    .map_err(|error| Error::from(error.to_string()))?;
            }
            response.await.map_err(Into::into)
        })
    }
}

fn is_migration_gate_event(event: &LambdaRequest) -> bool {
    matches!(
        event,
        LambdaRequest::ApiGatewayV2(request)
            if request.route_key.as_deref() == Some(MIGRATION_GATE_ROUTE_KEY)
                && request.raw_path.as_deref() == Some(MIGRATION_GATE_PATH)
                && request.request_context.domain_name.as_deref()
                    == Some(MIGRATION_GATE_DOMAIN)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(payload: serde_json::Value) -> LambdaRequest {
        serde_json::from_value(payload)
            .expect("deserialize Lambda HTTP event")
    }

    fn gate_payload(route_key: &str, domain: &str) -> serde_json::Value {
        serde_json::json!({
            "version": "2.0",
            "routeKey": route_key,
            "rawPath": MIGRATION_GATE_PATH,
            "rawQueryString": "",
            "headers": { "host": domain },
            "requestContext": {
                "domainName": domain,
                "http": { "method": "GET", "path": MIGRATION_GATE_PATH }
            },
            "isBase64Encoded": false
        })
    }

    #[test]
    fn lambda_runtime_environments_match_the_registered_identities() {
        use serde::Deserialize;
        use serde_json::Value;
        let manifest = serde_yaml::Deserializer::from_str(include_str!(
            "../../../tachyon.yaml"
        ))
        .next()
        .unwrap();
        let apps = Value::deserialize(manifest).unwrap();
        let trust: Value = serde_json::from_str(include_str!(
            "../../../.tachyon/library-wif.json"
        ))
        .unwrap();
        let api = apps["spec"]["apps"]
            .as_array()
            .unwrap()
            .iter()
            .find(|app| app["name"] == "library-api")
            .unwrap();
        let binding = |app: &str, environment: &str| {
            trust["workloads"]
                .as_array()
                .unwrap()
                .iter()
                .find(|w| {
                    w["appId"] == app && w["environment"] == environment
                })
                .unwrap()
        };
        let mut accounts = std::collections::BTreeSet::new();
        // Compute reconciles production Lambda runtime settings from the
        // base list, and preview settings from the explicit overlay.
        for (env, variables) in [
            ("production", &api["envVars"]),
            ("preview", &api["environments"]["preview"]["envVars"]),
        ] {
            let vars = variables.as_array().unwrap();
            let val = |name: &str| {
                vars.iter()
                    .find(|v| v["name"] == name)
                    .map(|v| &v["value"])
                    .unwrap_or(&Value::Null)
            };
            for retired in
                ["SERVICE_AUTH_TOKEN", "EXTERNAL_SYNC_SCANNER_TOKEN"]
            {
                assert!(!vars.iter().any(|v| v["name"] == retired));
            }
            assert_eq!(val("LIBRARY_TENANT_ID"), &trust["operatorId"]);
            assert_eq!(val("TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT"), env);
            assert_eq!(
                val("TACHYON_WORKLOAD_IDENTITY_AUDIENCE"),
                &trust["audience"]
            );
            let entry = binding(
                val("TACHYON_WORKLOAD_IDENTITY_APP_ID").as_str().unwrap(),
                env,
            );
            let account = val("LIBRARY_WIF_SERVICE_ACCOUNT_ID");
            assert_eq!(account, &entry["serviceAccountId"]);
            assert!(accounts.insert(account.as_str().unwrap()));
            let scanner = val("LIBRARY_EXTERNAL_SYNC_SCANNER_ACCOUNT_ID");
            if env == "production" {
                let worker = trust["workloads"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|w| {
                        w["allowedActions"]
                            == serde_json::json!([
                                "library_sync:ScanOutbound"
                            ])
                    })
                    .unwrap();
                assert_eq!(scanner, &worker["serviceAccountId"]);
                assert!(accounts.insert(scanner.as_str().unwrap()));
            } else {
                assert!(scanner.is_null());
            }
        }
    }

    #[test]
    fn only_the_internal_candidate_hook_selects_the_migration_gate() {
        // The manifest is the other half of the contract: rename either side
        // and deploys would stop migrating without ever failing.
        let manifest = include_str!("../../../tachyon.yaml");
        assert!(manifest.lines().any(|line| line.trim()
            == format!("routeKey: {MIGRATION_GATE_ROUTE_KEY}")));
        assert!(manifest
            .lines()
            .any(|line| line.trim()
                == format!("rawPath: {MIGRATION_GATE_PATH}")));
        assert!(manifest.lines().any(|line| line.trim()
            == format!("domainName: {MIGRATION_GATE_DOMAIN}")));
        assert!(
            manifest.contains("name: migration-gate-before-activation"),
            "the migration gate hook must stay wired"
        );

        assert!(is_migration_gate_event(&request(gate_payload(
            MIGRATION_GATE_ROUTE_KEY,
            MIGRATION_GATE_DOMAIN
        ))));

        // A public request that merely hits the same path must not migrate,
        // and neither may one that spoofs the route key from outside.
        assert!(!is_migration_gate_event(&request(gate_payload(
            "$default",
            "library-api.txcloud.app"
        ))));
        assert!(!is_migration_gate_event(&request(gate_payload(
            MIGRATION_GATE_ROUTE_KEY,
            "library-api.txcloud.app"
        ))));
    }

    #[test]
    fn production_logs_stop_at_info() {
        for environment in ["production", "prod", "Production"] {
            let filter = lambda_log_filter(environment);
            assert!(filter.contains(&"INFO"), "{environment}");
            assert!(!filter.contains(&"DEBUG"), "{environment}");
            // The per-target switches still apply.
            assert!(filter.contains(&"sqlx=off"), "{environment}");
        }
    }

    #[test]
    fn non_production_keeps_the_shared_default() {
        assert_eq!(
            lambda_log_filter("development"),
            telemetry::DEFAULT_FILTER.to_vec()
        );
    }
}
