//! Credentials for work Library performs on its own behalf. Clones made
//! for requests, storage and background tasks share one renewal lock.

use std::sync::Arc;
use std::time::Duration;

use tachyon_sdk::workload_identity::{
    Error, SubjectTokenProvider, WorkloadIdentityConfig,
    WorkloadIdentityCredentials,
    DATABASE_UNAVAILABLE as TACHYON_DATABASE_UNAVAILABLE,
};
use tokio::sync::OnceCell;

use super::{SdkAuthApp, ServiceAccountId, TenantId};
use crate::{config::Config, LIBRARY_TENANT};

#[derive(Clone)]
pub struct ServiceEndpoint {
    pub base_url: String,
    pub operator_id: String,
    credential: Credential,
    /// The service account the credential authenticates as. Known only for
    /// workload identity, the only credential a deployment may use.
    account: Option<ServiceAccountId>,
    #[cfg(test)]
    proof: Option<Arc<dyn SubjectTokenProvider>>,
}

#[derive(Clone)]
enum Credential {
    Static(String),
    Workload(Arc<WorkloadIdentityCredentials>),
}

impl ServiceEndpoint {
    pub(crate) fn new(
        base_url: String,
        operator: &TenantId,
        token: String,
    ) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            operator_id: operator.to_string(),
            credential: Credential::Static(token),
            account: None,
            #[cfg(test)]
            proof: None,
        }
    }

    /// The account Library asks tachyon-api about its users as. `None` for
    /// a static key, which only local development uses.
    pub(crate) fn account(
        &self,
    ) -> errors::Result<Option<ServiceAccountId>> {
        match (&self.account, &self.credential) {
            (Some(account), _) => Ok(Some(account.clone())),
            (None, Credential::Static(_)) => Ok(None),
            (None, Credential::Workload(_)) => {
                Err(errors::Error::service_unavailable(
                    "Missing or invalid LIBRARY_WIF_SERVICE_ACCOUNT_ID",
                ))
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn with_account(
        mut self,
        account: ServiceAccountId,
    ) -> Self {
        self.account = Some(account);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_proof(
        mut self,
        proof: Arc<dyn SubjectTokenProvider>,
    ) -> Self {
        self.proof = Some(proof);
        self
    }

    /// A fresh proof that this is Library's workload, for one token
    /// exchange. A static key cannot give one.
    pub(crate) async fn workload_proof(&self) -> errors::Result<String> {
        #[cfg(test)]
        if let Some(proof) = &self.proof {
            return Ok(proof.subject_token("test").await.unwrap());
        }
        match &self.credential {
            Credential::Static(_) => {
                Err(errors::Error::service_unavailable(
                    "Token exchange requires workload identity",
                ))
            }
            Credential::Workload(credentials) => {
                credentials.subject_token().await.map_err(|error| {
                    let message =
                        "Library's workload identity is unavailable";
                    tracing::warn!(%error, "{message}");
                    errors::Error::service_unavailable(message)
                })
            }
        }
    }

    pub(crate) async fn token(&self) -> errors::Result<String> {
        match &self.credential {
            Credential::Static(token) => Ok(token.clone()),
            Credential::Workload(credentials) => {
                credentials.access_token().await.map_err(|error| {
                    let message = "Tachyon service credential unavailable";
                    tracing::warn!(%error, "{message}");
                    if matches!(
                        error,
                        Error::Unavailable(TACHYON_DATABASE_UNAVAILABLE)
                    ) {
                        return errors::Error::database_unavailable();
                    }
                    errors::Error::service_unavailable(message)
                })
            }
        }
    }
}

impl SdkAuthApp {
    /// The candidate alias must authenticate as the intended account before
    /// running migrations or being promoted to serve requests.
    pub async fn check_deployment_identity(&self) -> errors::Result<()> {
        // The internal Lambda hook is the last checkpoint before promotion.
        // A stale Compute environment must not reintroduce a static secret.
        if !matches!(self.service.credential, Credential::Workload(_))
            || std::env::var_os("SERVICE_AUTH_TOKEN").is_some()
            || std::env::var_os("EXTERNAL_SYNC_SCANNER_TOKEN").is_some()
        {
            return Err(errors::Error::service_unavailable(
                "Candidate requires keyless workload identity",
            ));
        }
        let expected = self.service.account()?.ok_or_else(|| {
            errors::Error::service_unavailable(
                "Candidate requires keyless workload identity",
            )
        })?;
        let environment =
            std::env::var("TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT")
                .unwrap_or_default();
        let required = deployment_actions(&environment)?;
        self.authorize_workload(
            &self.service.token().await?,
            &expected,
            &required,
        )
        .await?;
        tracing::info!(account = %expected, %environment, "Library candidate workload identity verified");
        Ok(())
    }

    pub fn from_config(config: &Config) -> std::io::Result<Self> {
        let Some(workload) = config.service_workload()? else {
            return Ok(Self::new(
                &config.tachyon_api_url,
                &LIBRARY_TENANT,
                &config.service_auth_token,
            ));
        };
        let credentials = WorkloadIdentityCredentials::new(workload)
            .map_err(std::io::Error::other)?;
        Ok(Self {
            service: ServiceEndpoint {
                base_url: config
                    .tachyon_api_url
                    .trim_end_matches('/')
                    .to_owned(),
                operator_id: LIBRARY_TENANT.to_string(),
                credential: Credential::Workload(Arc::new(credentials)),
                account: std::env::var("LIBRARY_WIF_SERVICE_ACCOUNT_ID")
                    .ok()
                    .and_then(|id| id.parse().ok()),
                #[cfg(test)]
                proof: None,
            },
            caller_token: None,
        })
    }
}

fn deployment_actions(
    environment: &str,
) -> errors::Result<Vec<&'static str>> {
    let mut required = vec![
        "auth:GetOperatorByAlias",
        "auth:GetOperatorById",
        "auth:EvaluatePoliciesForUser",
    ];
    if environment == "production" {
        required.extend([
            "auth:GetUserById",
            "auth:AttachUserPolicy",
            "auth:CreateOperator",
            "auth:GetOAuthToken",
            "auth:SaveOAuthToken",
            "auth:DeleteOAuthToken",
            "iac:GetOAuthProviderCredentials",
            "storage:GeneratePresignedPutUrl",
            "storage:ConfirmObject",
            "storage:GeneratePresignedGetUrl",
        ]);
    } else if environment != "preview" {
        return Err(errors::Error::service_unavailable(
            "Unknown Lambda workload environment",
        ));
    }
    Ok(required)
}

impl Config {
    /// Build the same settings at startup validation and at construction.
    /// No network request or credential lookup takes place here.
    pub(crate) fn service_workload(
        &self,
    ) -> std::io::Result<Option<WorkloadIdentityConfig>> {
        let configured = |key| std::env::var_os(key).is_some();
        let runtime = if configured("AWS_LAMBDA_FUNCTION_NAME")
            && configured("TACHYON_WORKLOAD_IDENTITY_APP_ID")
            && !configured("TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_FILE")
            && !configured("TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_ENV")
        {
            let region = std::env::var("AWS_REGION")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "Lambda workload identity requires AWS_REGION",
                    )
                })?;
            Some(Arc::new(LambdaIdentity {
                region,
                client: OnceCell::new(),
            }) as Arc<dyn SubjectTokenProvider>)
        } else {
            None
        };
        // Never exchange a workload token in the implicit development
        // tenant. The SDK only requires the ID when WIF is configured.
        let tenant = std::env::var("LIBRARY_TENANT_ID").unwrap_or_default();
        WorkloadIdentityConfig::from_env(
            &self.tachyon_api_url,
            &tenant,
            runtime,
        )
        .map_err(|e| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, e)
        })
    }
}

/// Ask regional STS for a fresh outbound OIDC token with the Lambda
/// execution role as subject. Only Tachyon's exchange receives it.
struct LambdaIdentity {
    region: String,
    client: OnceCell<aws_sdk_sts::Client>,
}

#[async_trait::async_trait]
impl SubjectTokenProvider for LambdaIdentity {
    fn exchange_retry_delay(&self) -> Option<Duration> {
        // Stagger concurrent Lambda renewals after a gateway failure.
        tracing::warn!(
            "Retrying Tachyon exchange with a fresh STS assertion"
        );
        Some(Duration::from_millis(100 + rand::random::<u64>() % 301))
    }

    async fn subject_token(&self, audience: &str) -> Result<String, Error> {
        let request = async {
            let client = self
                .client
                .get_or_init(|| async {
                    let config = aws_config::defaults(
                        aws_config::BehaviorVersion::latest(),
                    )
                    .region(aws_config::Region::new(self.region.clone()))
                    .load()
                    .await;
                    aws_sdk_sts::Client::new(&config)
                })
                .await;
            let result = client
                .get_web_identity_token()
                .audience(audience)
                .signing_algorithm("RS256")
                .duration_seconds(300)
                .send()
                .await
                .map_err(|_| {
                    Error::Unavailable("AWS STS GetWebIdentityToken failed")
                })?;
            result.web_identity_token.ok_or(Error::Unavailable(
                "AWS STS returned no web identity token",
            ))
        };
        tokio::time::timeout(Duration::from_secs(8), request)
            .await
            .map_err(|_| Error::Unavailable("AWS STS request timed out"))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_sdk_sts::config::{Credentials, Region};
    use axum::{http::HeaderMap, routing::post, Router};
    use std::collections::HashMap;

    #[tokio::test]
    async fn lambda_candidate_requires_wif_and_the_right_permissions() {
        let sdk = SdkAuthApp::new(
            "http://127.0.0.1:1",
            &LIBRARY_TENANT,
            "legacy-credential",
        );
        assert!(sdk.check_deployment_identity().await.is_err());
        assert!(deployment_actions("prod").is_err());
        assert!(deployment_actions("").is_err());
        let preview = deployment_actions("preview").unwrap();
        assert_eq!(preview.len(), 3);
        let production = deployment_actions("production").unwrap();
        assert!(preview.iter().all(|p| production.contains(p)));
        for permission in [
            "auth:AttachUserPolicy",
            "iac:GetOAuthProviderCredentials",
            "storage:ConfirmObject",
        ] {
            assert!(production.contains(&permission));
            assert!(!preview.contains(&permission));
        }
    }

    async fn sts(headers: HeaderMap, body: String) -> &'static str {
        let signed = headers["authorization"].to_str().unwrap();
        assert!(signed.contains("/ap-northeast-1/sts/aws4_request"));
        assert_eq!(
            headers["x-amz-security-token"],
            "temporary-role-session"
        );
        let query: HashMap<_, _> =
            url::form_urlencoded::parse(body.as_bytes()).collect();
        assert_eq!(query["Action"], "GetWebIdentityToken");
        assert_eq!(
            query["Audience.member.1"],
            "tachyon-api/workload-identity"
        );
        assert_eq!(query["DurationSeconds"], "300");
        assert_eq!(query["SigningAlgorithm"], "RS256");
        r#"<GetWebIdentityTokenResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
            <GetWebIdentityTokenResult>
                <WebIdentityToken>sts-subject</WebIdentityToken>
            </GetWebIdentityTokenResult>
        </GetWebIdentityTokenResponse>"#
    }

    #[tokio::test]
    async fn regional_sts_receives_the_configured_audience() {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = Router::new().route("/", post(sts));
        tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap()
        });
        let region = "ap-northeast-1";
        let config = aws_sdk_sts::Config::builder()
            .behavior_version_latest()
            .region(Region::new(region))
            .credentials_provider(Credentials::new(
                "example",
                "secret",
                Some("temporary-role-session".into()),
                None,
                "test",
            ))
            .endpoint_url(url)
            .build();
        let provider = LambdaIdentity {
            region: region.into(),
            client: OnceCell::new_with(Some(
                aws_sdk_sts::Client::from_conf(config),
            )),
        };
        let delay = provider.exchange_retry_delay().unwrap();
        assert!((100..=400).contains(&delay.as_millis()));
        let subject = provider
            .subject_token(tachyon_sdk::workload_identity::DEFAULT_AUDIENCE)
            .await
            .unwrap();
        assert_eq!(subject, "sts-subject");
    }
}
