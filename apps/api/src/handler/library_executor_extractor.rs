use std::env;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::RequestPartsExt;
use axum::{http::request::Parts, Extension};
use axum_extra::{
    headers::{authorization::Bearer, Authorization},
    TypedHeader,
};
use inbound_sync::sdk::SystemExecutor;
use tachyon_sdk::auth::{
    AuthApp, ExecutorAction, ServiceAccount, User, WorkloadIdentity,
};
use value_object::TenantId;

use crate::sdk_auth::SdkAuthApp;
use crate::usecase::ViewOrgOutputData;

use super::extract_org_username;

fn sentry_request_context(
    parts: &Parts,
) -> Option<crate::sentry_context::SentryRequestContext> {
    parts
        .extensions
        .get::<crate::sentry_context::SentryRequestContext>()
        .copied()
}

// ---- Conversion: LibraryExecutor → tachyon_sdk::auth::Executor ----

impl From<LibraryExecutor> for tachyon_sdk::auth::Executor {
    fn from(le: LibraryExecutor) -> Self {
        match le.inner {
            LibraryExecutorKind::User(u) => {
                tachyon_sdk::auth::Executor::User(u)
            }
            LibraryExecutorKind::ServiceAccount(sa) => {
                tachyon_sdk::auth::Executor::ServiceAccount(sa)
            }
            LibraryExecutorKind::WorkloadIdentity(identity) => {
                tachyon_sdk::auth::Executor::WorkloadIdentity(identity)
            }
            LibraryExecutorKind::None => tachyon_sdk::auth::Executor::None,
        }
    }
}

// ---- LibraryMultiTenancy ----
//
// SDK-based replacement for tachyon_sdk::auth::MultiTenancy as an axum
// extractor. The auth crate's FromRequestParts implementation
// requires Extension<Arc<tachyon_sdk::auth::AuthApp>> which library-api does
// not have. This extractor parses x-operator-id / x-platform-id
// headers and optionally validates the operator via SdkAuthApp
// REST calls.

pub struct LibraryMultiTenancy(pub tachyon_sdk::auth::MultiTenancy);

#[async_trait::async_trait]
impl<S> FromRequestParts<S> for LibraryMultiTenancy
where
    S: Send + Sync,
{
    type Rejection = errors::Error;

    async fn from_request_parts(
        parts: &mut Parts,
        _state: &S,
    ) -> Result<Self, Self::Rejection> {
        let operator_id = parts
            .headers
            .get("x-operator-id")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .map(|v| v.to_string());

        let platform_id = parts
            .headers
            .get("x-platform-id")
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty())
            .map(|v| v.to_string());

        let operator =
            operator_id.map(|id| id.parse::<TenantId>()).transpose()?;
        let platform =
            platform_id.map(|id| id.parse::<TenantId>()).transpose()?;
        let platform = organization_platform(parts, operator.as_ref())
            .await?
            .unwrap_or(platform);

        Ok(LibraryMultiTenancy(tachyon_sdk::auth::MultiTenancy::new(
            platform, operator,
        )))
        .inspect(|multi_tenancy| {
            crate::sentry_context::configure_multitenancy_scope(
                &multi_tenancy.0,
            );
        })
    }
}

/// The platform of the organization the request's operator names, which
/// replaces whatever `x-platform-id` the client sent: the client cannot know
/// the platform of an organization adopted from tachyon, and tachyon-api
/// rejects any other. `None` when the operator is not a Library
/// organization, which leaves the header as sent.
async fn organization_platform(
    parts: &Parts,
    operator: Option<&TenantId>,
) -> errors::Result<Option<Option<TenantId>>> {
    use tachyon_sdk::auth::MultiTenancyAction;
    let (Some(operator), Some(app)) = (
        operator,
        parts
            .extensions
            .get::<Arc<crate::app::LibraryApp>>()
            .cloned(),
    ) else {
        return Ok(None);
    };
    let Some(org) = app.organization_repo.get_by_id(operator).await? else {
        return Ok(None);
    };
    Ok(Some(app.org_scopes.scope_for(&org).await.platform_id()))
}

/// Request extension set when the caller's OAuth token was consented for
/// reading only (`mcp:read` without `mcp:write`). The GraphQL handler
/// refuses mutations for such a request; every other route has already
/// been held to safe methods by the executor extractor.
#[derive(Clone, Copy, Debug)]
pub struct ReadOnlyToken;

/// What a Library-audience OAuth token may do on this request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TokenAccess {
    /// `mcp:write` was granted, or `mcp:read` on a read-only request.
    Allowed,
    /// `mcp:read` only, on the GraphQL endpoint: queries run, mutations
    /// are refused by the handler.
    ReadOnlyGraphql,
    /// `mcp:read` only, on a REST route with an unsafe method.
    Rejected,
    /// Neither scope: the token grants nothing.
    Anonymous,
}

/// The MCP endpoint is not the only way in: the same Library-audience
/// token is accepted by REST and GraphQL, so the consent the user gave
/// (read only, or read and write) has to hold there too.
fn token_access(
    scopes: crate::handler::mcp::OAuthScopes,
    method: &axum::http::Method,
    path: &str,
) -> TokenAccess {
    if scopes.write {
        return TokenAccess::Allowed;
    }
    if !scopes.read {
        return TokenAccess::Anonymous;
    }
    if path == "/v1/graphql" {
        return TokenAccess::ReadOnlyGraphql;
    }
    if method.is_safe() {
        TokenAccess::Allowed
    } else {
        TokenAccess::Rejected
    }
}

/// The reads a per-call token of a token exchange may make: the ones a
/// product needs to show what a strategy points at. Nothing else, and no
/// write. `resolve` is a POST that only looks a record up.
fn is_exchanged_read(method: &axum::http::Method, path: &str) -> bool {
    let segments: Vec<&str> =
        path.trim_start_matches('/').split('/').collect();
    let ["v1beta", "repos", org, repo, rest @ ..] = segments.as_slice()
    else {
        return false;
    };
    if org.is_empty() || repo.is_empty() {
        return false;
    }
    if method == axum::http::Method::GET {
        matches!(
            rest,
            ["releases", _] | ["pm-projection"] | ["pm-projection", _]
        )
    } else {
        method == axum::http::Method::POST
            && matches!(rest, ["pm-projection", "resolve"])
    }
}

/// Whether `token` is an exchanged per-call token that may make this
/// request as `user_id`: addressed to Library, naming that user and the
/// company in `x-operator-id`, on one of [`is_exchanged_read`].
async fn allows_exchanged_read(
    parts: &Parts,
    token: &str,
    user_id: &str,
) -> bool {
    if !is_exchanged_read(&parts.method, parts.uri.path()) {
        return false;
    }
    let operator = parts
        .headers
        .get("x-operator-id")
        .and_then(|value| value.to_str().ok());
    match crate::handler::mcp::verify_exchanged_library_token(token).await {
        Ok((subject, tenant)) => {
            subject == user_id && operator == Some(tenant.as_str())
        }
        Err(_) => false,
    }
}

/// Executor resolved from the incoming request's
/// Authorization header. Optionally carries the original
/// Bearer token so it can be forwarded to tachyon-api for
/// user-scoped operations.
#[derive(Clone)]
pub struct LibraryExecutor {
    pub inner: LibraryExecutorKind,
    /// The raw Bearer token from the request, if available.
    /// Used by graphql_handler to create a request-scoped
    /// SdkAuthApp that forwards the user's JWT.
    pub original_token: Option<String>,
}

impl std::fmt::Debug for LibraryExecutor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LibraryExecutor")
            .field("inner", &self.inner)
            .finish_non_exhaustive()
    }
}

/// Auth client that is guaranteed to carry the current request's caller
/// credential rather than the process-level fallback credential.
#[derive(Clone)]
pub struct CallerAuthApp(Arc<SdkAuthApp>);

impl std::fmt::Debug for CallerAuthApp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallerAuthApp").finish_non_exhaustive()
    }
}

impl CallerAuthApp {
    pub fn auth_app(&self) -> Arc<dyn AuthApp> {
        self.0.clone()
    }

    pub fn sdk_app(&self) -> Arc<SdkAuthApp> {
        self.0.clone()
    }
}

impl LibraryExecutor {
    /// REST paths and MCP tool arguments can name an organization. A
    /// header cannot replace it or switch the principal to another tenant.
    pub(super) async fn from_workload(
        sdk: &SdkAuthApp,
        organizations: &dyn crate::domain::OrganizationRepository,
        headers: &axum::http::HeaderMap,
        org_username: Option<&str>,
        token: String,
    ) -> errors::Result<Self> {
        let invalid = || {
            errors::Error::unauthenticated(
                "Workload requires one organization or x-operator-id",
            )
        };
        if headers.get_all("x-operator-id").iter().count() > 1
            || headers.get_all("authorization").iter().count() > 1
        {
            return Err(invalid());
        }
        let header = headers
            .get("x-operator-id")
            .map(|value| value.to_str().map_err(|_| invalid()))
            .transpose()?;
        let operator = match org_username {
            Some(name) => {
                let username =
                    super::library_org_extractor::parse_org_segment(name)?;
                let org = organizations
                    .get_by_username(&username)
                    .await?
                    .ok_or_else(invalid)?;
                if header.is_some_and(|h| h != org.id().as_str()) {
                    return Err(errors::Error::forbidden(
                        "Workload operator and organization do not match",
                    ));
                }
                org.id().clone()
            }
            None => header
                .filter(|h| h.starts_with("tn_") && h.len() > 3)
                .ok_or_else(invalid)?
                .parse::<TenantId>()
                .map_err(|_| invalid())?,
        };
        let identity =
            sdk.verify_workload_identity(&operator, &token).await?;
        Ok(Self {
            inner: LibraryExecutorKind::WorkloadIdentity(Arc::new(
                identity,
            )),
            original_token: Some(token),
        })
    }

    /// Build an Auth client from the credential verified for this request.
    pub fn caller_auth_app(
        &self,
        base_sdk: &SdkAuthApp,
    ) -> errors::Result<CallerAuthApp> {
        let token = self.original_token.as_deref().ok_or_else(|| {
            errors::Error::unauthorized(
                "Caller credential is required for this operation",
            )
        })?;
        Ok(CallerAuthApp(Arc::new(base_sdk.with_caller_token(token))))
    }
}

#[derive(Debug, Clone)]
pub enum LibraryExecutorKind {
    User(Box<User>),
    ServiceAccount(Box<ServiceAccount>),
    WorkloadIdentity(Arc<WorkloadIdentity>),
    None,
}

#[async_trait::async_trait]
impl ExecutorAction for LibraryExecutor {
    fn get_id(&self) -> &str {
        self.inner.get_id()
    }

    fn has_tenant_id(&self, tenant_id: &TenantId) -> bool {
        self.inner.has_tenant_id(tenant_id)
    }

    fn is_system_user(&self) -> bool {
        self.inner.is_system_user()
    }

    fn is_user(&self) -> bool {
        self.inner.is_user()
    }

    fn is_service_account(&self) -> bool {
        self.inner.is_service_account()
    }

    fn workload_identity(&self) -> Option<Arc<WorkloadIdentity>> {
        self.inner.workload_identity()
    }

    fn is_none(&self) -> bool {
        self.inner.is_none()
    }
}

#[async_trait::async_trait]
impl ExecutorAction for LibraryExecutorKind {
    fn get_id(&self) -> &str {
        match self {
            LibraryExecutorKind::User(user) => user.id().as_str(),
            LibraryExecutorKind::ServiceAccount(sa) => sa.id().as_str(),
            LibraryExecutorKind::WorkloadIdentity(identity) => {
                identity.service_account_id.as_str()
            }
            LibraryExecutorKind::None => "",
        }
    }

    fn has_tenant_id(&self, tenant_id: &TenantId) -> bool {
        match self {
            LibraryExecutorKind::User(us) => {
                us.tenants().contains(tenant_id)
            }
            LibraryExecutorKind::ServiceAccount(sa) => {
                sa.tenant_id() == tenant_id
            }
            LibraryExecutorKind::WorkloadIdentity(identity) => {
                &identity.tenant_id == tenant_id
            }
            LibraryExecutorKind::None => false,
        }
    }

    fn is_system_user(&self) -> bool {
        // This extractor represents external callers only. An anonymous
        // request must never inherit the internal SystemUser privileges.
        false
    }

    fn is_user(&self) -> bool {
        matches!(self, LibraryExecutorKind::User(_))
    }

    fn is_service_account(&self) -> bool {
        matches!(self, Self::ServiceAccount(_) | Self::WorkloadIdentity(_))
    }

    fn workload_identity(&self) -> Option<Arc<WorkloadIdentity>> {
        match self {
            Self::WorkloadIdentity(identity) => Some(identity.clone()),
            _ => None,
        }
    }

    fn is_none(&self) -> bool {
        matches!(self, LibraryExecutorKind::None)
    }
}

#[async_trait::async_trait]
impl<S> FromRequestParts<S> for LibraryExecutor
where
    S: Send + Sync,
{
    type Rejection = errors::Error;

    #[tracing::instrument(
        name = "library_executor_from_request_parts",
        level = "trace",
        skip_all
    )]
    async fn from_request_parts(
        parts: &mut Parts,
        state: &S,
    ) -> Result<Self, Self::Rejection> {
        let Extension(sdk) = parts
            .extract::<Extension<Arc<SdkAuthApp>>>()
            .await
            .map_err(|_| {
                errors::Error::internal_server_error(
                    "SdkAuthApp is missing. not initialized",
                )
            })?;
        let Extension(library_app) = parts
            .extract::<Extension<Arc<crate::app::LibraryApp>>>()
            .await
            .map_err(|_| {
                errors::Error::internal_server_error(
                    "library app is missing. not initialized",
                )
            })?;

        let token =
            TypedHeader::<Authorization<Bearer>>::from_request_parts(
                parts, state,
            )
            .await
            .map(|token| token.token().to_string());

        if token.is_err() {
            tracing::debug!("token is missing");
            return Ok(LibraryExecutor {
                inner: LibraryExecutorKind::None,
                original_token: None,
            });
        }
        let token = token.unwrap();

        let environment =
            env::var("ENVIRONMENT").unwrap_or("development".into());

        // For development / test mode with dummy token
        if token == *"dummy-token"
            && (environment == *"development" || environment == *"test")
        {
            let user_id = parts
                .headers
                .get("x-user-id")
                .and_then(|v| v.to_str().ok())
                .filter(|v| !v.is_empty())
                .unwrap_or("us_01hs2yepy5hw4rz8pdq2wywnwt")
                .to_string();

            let org_username = extract_org_username(parts);
            if let Some(org_username) = org_username {
                let ViewOrgOutputData {
                    organization: org, ..
                } = library_app
                    .view_org
                    .execute(&crate::usecase::ViewOrgInputData {
                        executor: &SystemExecutor,
                        multi_tenancy:
                            &tachyon_sdk::auth::MultiTenancy::default(),
                        organization_username: org_username,
                    })
                    .await?;

                match sdk.get_user_by_id_full(org.id(), &user_id).await {
                    Ok(Some(user)) => {
                        let executor = LibraryExecutor {
                            inner: LibraryExecutorKind::User(Box::new(
                                user,
                            )),
                            original_token: Some(token),
                        };
                        crate::sentry_context::configure_executor_scope(
                            &executor,
                            sentry_request_context(parts),
                        );
                        return Ok(executor);
                    }
                    _ => {
                        let executor = LibraryExecutor {
                            inner: LibraryExecutorKind::None,
                            original_token: Some(token),
                        };
                        crate::sentry_context::configure_executor_scope(
                            &executor,
                            sentry_request_context(parts),
                        );
                        return Ok(executor);
                    }
                }
            } else {
                let platform_id = parts
                    .headers
                    .get("x-platform-id")
                    .map(|value| value.to_str().unwrap().to_string())
                    .unwrap_or("tn_01j702qf86pc2j35s0kv0gv3gy".into());

                let tenant_id = TenantId::new(&platform_id)?;

                match sdk.get_user_by_id_full(&tenant_id, &user_id).await {
                    Ok(Some(user)) => {
                        let executor = LibraryExecutor {
                            inner: LibraryExecutorKind::User(Box::new(
                                user,
                            )),
                            original_token: Some(token),
                        };
                        crate::sentry_context::configure_executor_scope(
                            &executor,
                            sentry_request_context(parts),
                        );
                        return Ok(executor);
                    }
                    _ => {
                        let executor = LibraryExecutor {
                            inner: LibraryExecutorKind::None,
                            original_token: Some(token),
                        };
                        crate::sentry_context::configure_executor_scope(
                            &executor,
                            sentry_request_context(parts),
                        );
                        return Ok(executor);
                    }
                }
            }
        }

        // For service account authentication
        if token.starts_with("pk_") {
            // A key is verified against the organization that issued
            // it. Path-based routes name that organization in the URL;
            // /v1/graphql does not, so a caller reaching GraphQL with a
            // key states it through x-operator-id instead. Without
            // either, there is nothing to verify the key against and
            // the request falls through to anonymous.
            let operator_id = match extract_org_username(parts) {
                Some(org_username) => {
                    let ViewOrgOutputData {
                        organization: org, ..
                    } = library_app
                        .view_org
                        .execute(&crate::usecase::ViewOrgInputData {
                            executor: &SystemExecutor,
                            multi_tenancy:
                                &tachyon_sdk::auth::MultiTenancy::default(),
                            organization_username: org_username,
                        })
                        .await?;
                    Some(org.id().clone())
                }
                None => parts
                    .headers
                    .get("x-operator-id")
                    .and_then(|value| value.to_str().ok())
                    .filter(|value| !value.is_empty())
                    .map(TenantId::new)
                    .transpose()?,
            };

            if let Some(operator_id) = operator_id {
                let out = sdk
                    .verify_api_key(&operator_id, token.as_str())
                    .await
                    .map_err(|err| {
                        tracing::error!("middleware error: {:?}", err);
                        errors::Error::unauthenticated(format!(
                            "verify public api key \
                                 failed error: {err}"
                        ))
                    })?;
                let executor = LibraryExecutor {
                    inner: LibraryExecutorKind::ServiceAccount(Box::new(
                        out,
                    )),
                    // pk_* token: keep for forwarding
                    original_token: Some(token),
                };
                crate::sentry_context::configure_executor_scope(
                    &executor,
                    sentry_request_context(parts),
                );
                return Ok(executor);
            }
        }

        if crate::sdk_auth::is_workload_token(&token) {
            let executor = Self::from_workload(
                &sdk,
                library_app.organization_repo.as_ref(),
                &parts.headers,
                extract_org_username(parts).as_deref(),
                token,
            )
            .await?;
            crate::sentry_context::configure_executor_scope(
                &executor,
                sentry_request_context(parts),
            );
            return Ok(executor);
        }

        // JWT token: verify and store for forwarding.
        // If verification fails (e.g. non-JWT token like dummy-token
        // sent from a dev client, or an expired token), treat the
        // request as unauthenticated rather than returning an error.
        // Mutations that require authentication will reject None
        // executor via their own policy checks.
        match sdk.verify_token(&token).await {
            Ok(user) => {
                // tachyon-api verifies who the token belongs to, not which
                // resource it was issued for. A resource-bound token must
                // name Library, or a token issued for another service
                // could be replayed here.
                if crate::sdk_auth::is_resource_bound_token(&token) {
                    let scopes =
                        crate::handler::mcp::verify_library_resource_token(
                            &parts.headers,
                            &token,
                        )
                        .await
                        .ok()
                        .filter(|(subject, _)| user.id == *subject)
                        .map(|(_, scopes)| scopes);
                    let access = match scopes {
                        Some(scopes) => token_access(
                            scopes,
                            &parts.method,
                            parts.uri.path(),
                        ),
                        None if allows_exchanged_read(
                            parts, &token, &user.id,
                        )
                        .await =>
                        {
                            TokenAccess::Allowed
                        }
                        None => TokenAccess::Anonymous,
                    };
                    match access {
                        TokenAccess::Allowed => {}
                        TokenAccess::ReadOnlyGraphql => {
                            parts.extensions.insert(ReadOnlyToken);
                        }
                        TokenAccess::Rejected => {
                            return Err(errors::Error::forbidden(
                                "insufficient_scope: this request needs \
                                 mcp:write",
                            ));
                        }
                        TokenAccess::Anonymous => {}
                    }
                    if access == TokenAccess::Anonymous {
                        tracing::warn!(
                            "resource-bound token not issued for Library, or \
                             without an mcp scope; treating request as \
                             unauthenticated"
                        );
                        let executor = LibraryExecutor {
                            inner: LibraryExecutorKind::None,
                            original_token: None,
                        };
                        crate::sentry_context::configure_executor_scope(
                            &executor,
                            sentry_request_context(parts),
                        );
                        return Ok(executor);
                    }
                }
                let executor = LibraryExecutor {
                    inner: LibraryExecutorKind::User(Box::new(user)),
                    original_token: Some(token),
                };
                crate::sentry_context::configure_executor_scope(
                    &executor,
                    sentry_request_context(parts),
                );
                Ok(executor)
            }
            Err(err) => {
                tracing::warn!(
                    "JWT verification failed, \
                     treating request as unauthenticated: {err}"
                );
                let executor = LibraryExecutor {
                    inner: LibraryExecutorKind::None,
                    original_token: None,
                };
                crate::sentry_context::configure_executor_scope(
                    &executor,
                    sentry_request_context(parts),
                );
                Ok(executor)
            }
        }
    }
}

#[cfg(test)]
mod exchanged_read_tests {
    use super::is_exchanged_read;
    use axum::http::Method;

    #[test]
    fn only_the_strategy_reads_are_open_to_an_exchanged_token() {
        for (method, path) in [
            (Method::GET, "/v1beta/repos/o/r/releases/rel_1"),
            (Method::GET, "/v1beta/repos/o/r/pm-projection"),
            (Method::GET, "/v1beta/repos/o/r/pm-projection/data_1"),
            (Method::POST, "/v1beta/repos/o/r/pm-projection/resolve"),
        ] {
            assert!(is_exchanged_read(&method, path), "{method} {path}");
        }
        for (method, path) in [
            (Method::GET, "/v1beta/repos/o/r/releases"),
            (Method::GET, "/v1beta/repos/o/r/data"),
            (Method::GET, "/v1beta/repos/o/r/data/data_1/md"),
            (Method::GET, "/v1beta/repos/o/r/pm-projection/migrations/p"),
            (Method::POST, "/v1beta/repos/o/r/releases/rel_1/revoke"),
            (Method::POST, "/v1beta/repos/o/r/pm-projection"),
            (
                Method::PUT,
                "/v1beta/repos/o/r/pm-projection/records/data_1",
            ),
            (Method::DELETE, "/v1beta/repos/o/r/pm-projection/data_1"),
            (Method::POST, "/v1/graphql"),
            (Method::GET, "/v1beta/repos//r/pm-projection"),
        ] {
            assert!(!is_exchanged_read(&method, path), "{method} {path}");
        }
    }
}

#[cfg(test)]
mod token_access_tests {
    use super::{token_access, TokenAccess};
    use crate::handler::mcp::OAuthScopes;
    use axum::http::Method;

    const READ: OAuthScopes = OAuthScopes {
        read: true,
        write: false,
    };

    #[test]
    fn a_write_scope_allows_every_request() {
        let scopes = OAuthScopes {
            read: true,
            write: true,
        };
        assert_eq!(
            token_access(scopes, &Method::DELETE, "/v1/repos/x"),
            TokenAccess::Allowed
        );
        assert_eq!(
            token_access(scopes, &Method::POST, "/v1/graphql"),
            TokenAccess::Allowed
        );
    }

    #[test]
    fn a_read_scope_refuses_unsafe_rest_methods() {
        for method in
            [Method::POST, Method::PUT, Method::PATCH, Method::DELETE]
        {
            assert_eq!(
                token_access(READ, &method, "/v1beta/repos/org/repo/data"),
                TokenAccess::Rejected
            );
        }
        assert_eq!(
            token_access(READ, &Method::GET, "/v1beta/repos/org/repo/data"),
            TokenAccess::Allowed
        );
    }

    #[test]
    fn a_read_scope_leaves_graphql_to_the_handler() {
        assert_eq!(
            token_access(READ, &Method::POST, "/v1/graphql"),
            TokenAccess::ReadOnlyGraphql
        );
    }

    #[test]
    fn no_mcp_scope_grants_nothing() {
        let scopes = OAuthScopes {
            read: false,
            write: false,
        };
        assert_eq!(
            token_access(scopes, &Method::GET, "/v1/graphql"),
            TokenAccess::Anonymous
        );
    }
}
