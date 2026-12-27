//! GraphQL query resolvers for library sync.

use async_graphql::{Context, Object, Result, SimpleObject};
use std::sync::Arc;

use crate::usecase::{
    ProvisionGitHubBindingWebhook, ProvisionGitHubBindingWebhookInput,
};
use inbound_sync_domain::{
    ConnectionRepository, IntegrationRepository, WebhookEndpointId,
    WebhookEndpointRepository, WebhookEventRepository,
};
use integration_domain::{
    ExternalSyncBindingId, ExternalSyncBindingRepository,
    InboundChangeSetRepository, LibraryRepoId, OutboundDeliveryRepository,
};
use tachyon_sdk::auth::AuthApp;
use value_object::TenantId;

use super::types::{
    GqlConnection, GqlExternalSyncBinding, GqlInboundChangeSet,
    GqlInboundChangeSetStatus, GqlIntegration, GqlIntegrationCategory,
    GqlOutboundDelivery, GqlOutboundDeliveryStatus, GqlProvider,
    GqlWebhookEndpoint, GqlWebhookEvent,
};

/// Query resolver for library sync.
#[derive(Default)]
pub struct LibrarySyncQuery;

/// State required for library sync queries.
pub struct LibrarySyncQueryState {
    pub endpoint_repository: Arc<dyn WebhookEndpointRepository>,
    pub event_repository: Arc<dyn WebhookEventRepository>,
    pub operation_repo:
        Arc<dyn inbound_sync_domain::SyncOperationRepository>,
    pub integration_repository: Arc<dyn IntegrationRepository>,
    pub connection_repository: Arc<dyn ConnectionRepository>,
    pub base_url: String,
    pub auth: Arc<dyn AuthApp>,
    pub external_sync_bindings: Arc<dyn ExternalSyncBindingRepository>,
    pub inbound_change_sets: Arc<dyn InboundChangeSetRepository>,
    pub outbound_deliveries: Arc<dyn OutboundDeliveryRepository>,
    pub github_webhook: Arc<ProvisionGitHubBindingWebhook>,
}

#[derive(SimpleObject)]
pub struct GqlGitHubWebhookDelivery {
    id: String,
    guid: String,
    delivered_at: Option<String>,
    status: Option<String>,
    status_code: Option<i32>,
    redelivery: bool,
}

#[derive(SimpleObject)]
pub struct GqlGitHubBindingWebhookStatus {
    endpoint_id: String,
    webhook_url: String,
    hook_id: Option<String>,
    active: Option<bool>,
    last_response_code: Option<i32>,
    last_response_status: Option<String>,
    deliveries: Vec<GqlGitHubWebhookDelivery>,
}

async fn authorized_external_sync_tenant(
    ctx: &Context<'_>,
    state: &LibrarySyncQueryState,
) -> Result<TenantId> {
    super::authorize_sync_tenant(
        ctx,
        state.auth.as_ref(),
        "library:InboundSyncListConnections",
    )
    .await
}

/// Authorize in the tenant named by a `tenantId` argument. The header
/// operator, when present, must name the same tenant.
async fn authorized_tenant_argument(
    ctx: &Context<'_>,
    state: &LibrarySyncQueryState,
    tenant_id: &str,
) -> Result<TenantId> {
    let requested = tenant_id
        .parse::<TenantId>()
        .map_err(|e| async_graphql::Error::new(e.to_string()))?;
    super::authorize_sync_tenant_for(
        ctx,
        state.auth.as_ref(),
        "library:InboundSyncListConnections",
        Some(requested),
    )
    .await
}

/// Whether the endpoint exists and belongs to `tenant`. Events and sync
/// operations carry no tenant of their own; their endpoint decides.
async fn endpoint_belongs_to(
    state: &LibrarySyncQueryState,
    tenant: &TenantId,
    endpoint_id: &WebhookEndpointId,
) -> Result<bool> {
    Ok(state
        .endpoint_repository
        .find_by_id(endpoint_id)
        .await?
        .is_some_and(|endpoint| endpoint.tenant_id() == tenant))
}

#[Object]
impl LibrarySyncQuery {
    async fn github_binding_webhook_status(
        &self,
        ctx: &Context<'_>,
        binding_id: String,
    ) -> Result<Option<GqlGitHubBindingWebhookStatus>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let result = state
            .github_webhook
            .status(ProvisionGitHubBindingWebhookInput {
                executor,
                multi_tenancy,
                binding_id: ExternalSyncBindingId::parse(binding_id)?,
            })
            .await?;
        Ok(result.map(|status| GqlGitHubBindingWebhookStatus {
            endpoint_id: status.endpoint_id.to_string(),
            webhook_url: status.webhook_url,
            hook_id: status.hook.as_ref().map(|hook| hook.id.to_string()),
            active: status.hook.as_ref().map(|hook| hook.active),
            last_response_code: status
                .hook
                .as_ref()
                .and_then(|hook| hook.last_response.as_ref())
                .and_then(|response| response.code)
                .map(i32::from),
            last_response_status: status.hook.and_then(|hook| {
                hook.last_response.and_then(|response| response.status)
            }),
            deliveries: status
                .deliveries
                .into_iter()
                .map(|delivery| GqlGitHubWebhookDelivery {
                    id: delivery.id.to_string(),
                    guid: delivery.guid,
                    delivered_at: delivery.delivered_at,
                    status: delivery.status,
                    status_code: delivery.status_code.map(i32::from),
                    redelivery: delivery.redelivery,
                })
                .collect(),
        }))
    }

    async fn external_sync_bindings(
        &self,
        ctx: &Context<'_>,
        repository_id: String,
    ) -> Result<Vec<GqlExternalSyncBinding>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant_id = authorized_external_sync_tenant(ctx, state).await?;
        let bindings = state
            .external_sync_bindings
            .find_by_repo(&tenant_id, &LibraryRepoId::parse(repository_id)?)
            .await?;
        Ok(bindings.into_iter().map(Into::into).collect())
    }

    async fn inbound_change_sets(
        &self,
        ctx: &Context<'_>,
        binding_id: String,
        status: Option<GqlInboundChangeSetStatus>,
        #[graphql(default = 50)] limit: u32,
    ) -> Result<Vec<GqlInboundChangeSet>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant_id = authorized_external_sync_tenant(ctx, state).await?;
        let binding_id = ExternalSyncBindingId::parse(binding_id)?;
        if state
            .external_sync_bindings
            .find_by_id(&tenant_id, &binding_id)
            .await?
            .is_none()
        {
            return Ok(Vec::new());
        }
        let changes = state
            .inbound_change_sets
            .find_by_binding(
                &tenant_id,
                &binding_id,
                status.map(Into::into),
                limit,
            )
            .await?;
        Ok(changes.into_iter().map(Into::into).collect())
    }

    /// Deliveries of Library revisions, newest first. An undelivered one that
    /// is out of date and can no longer be sent has the status `superseded`.
    /// Filtering by status leaves those out.
    async fn outbound_deliveries(
        &self,
        ctx: &Context<'_>,
        binding_id: String,
        status: Option<GqlOutboundDeliveryStatus>,
        #[graphql(default = 50)] limit: u32,
    ) -> Result<Vec<GqlOutboundDelivery>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant_id = authorized_external_sync_tenant(ctx, state).await?;
        let binding_id = ExternalSyncBindingId::parse(binding_id)?;
        if state
            .external_sync_bindings
            .find_by_id(&tenant_id, &binding_id)
            .await?
            .is_none()
        {
            return Ok(Vec::new());
        }
        let deliveries = state
            .outbound_deliveries
            .find_by_binding(
                &tenant_id,
                &binding_id,
                status.map(Into::into),
                limit,
            )
            .await?;
        let ids: Vec<_> = deliveries
            .iter()
            .map(|delivery| delivery.id().clone())
            .collect();
        let superseded = state
            .outbound_deliveries
            .find_superseded(&tenant_id, &ids)
            .await?;
        Ok(deliveries
            .into_iter()
            .filter_map(|delivery| {
                let is_superseded = superseded.contains(delivery.id());
                if is_superseded && status.is_some() {
                    return None;
                }
                let mut output = GqlOutboundDelivery::from(delivery);
                if is_superseded {
                    output.status = "superseded".into();
                }
                Some(output)
            })
            .collect())
    }

    /// Get a webhook endpoint by ID.
    async fn webhook_endpoint(
        &self,
        ctx: &Context<'_>,
        id: String,
    ) -> Result<Option<GqlWebhookEndpoint>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let endpoint_id = WebhookEndpointId::from(id);

        let endpoint =
            state.endpoint_repository.find_by_id(&endpoint_id).await?;

        Ok(endpoint
            .filter(|e| e.tenant_id() == &tenant)
            .map(|e| GqlWebhookEndpoint::from_domain(e, &state.base_url)))
    }

    /// List webhook endpoints for a tenant.
    async fn webhook_endpoints(
        &self,
        ctx: &Context<'_>,
        tenant_id: String,
        provider: Option<GqlProvider>,
        repository_id: Option<String>,
    ) -> Result<Vec<GqlWebhookEndpoint>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant =
            authorized_tenant_argument(ctx, state, &tenant_id).await?;

        let endpoints = if let Some(p) = provider {
            // Convert GqlProvider -> OAuthProvider -> Provider
            let oauth_provider: inbound_sync_domain::OAuthProvider =
                p.into();
            let provider: inbound_sync_domain::Provider =
                oauth_provider.into();

            state
                .endpoint_repository
                .find_by_tenant_and_provider(&tenant, provider)
                .await?
        } else {
            state.endpoint_repository.find_by_tenant(&tenant).await?
        };

        let filtered = if let Some(repo_id) = repository_id {
            endpoints
                .into_iter()
                .filter(|e| e.repository_id() == Some(repo_id.as_str()))
                .collect::<Vec<_>>()
        } else {
            endpoints
        };

        Ok(filtered
            .into_iter()
            .map(|e| GqlWebhookEndpoint::from_domain(e, &state.base_url))
            .collect())
    }

    /// Get webhook events for an endpoint.
    async fn webhook_events(
        &self,
        ctx: &Context<'_>,
        endpoint_id: String,
        #[graphql(default = 50)] limit: u32,
        #[graphql(default = 0)] offset: u32,
    ) -> Result<Vec<GqlWebhookEvent>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let id = WebhookEndpointId::from(endpoint_id);
        if !endpoint_belongs_to(state, &tenant, &id).await? {
            return Ok(Vec::new());
        }

        let events = state
            .event_repository
            .find_by_endpoint(&id, limit, offset)
            .await?;

        Ok(events.into_iter().map(Into::into).collect())
    }

    /// Get a single webhook event by ID.
    async fn webhook_event(
        &self,
        ctx: &Context<'_>,
        id: String,
    ) -> Result<Option<GqlWebhookEvent>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let event_id = inbound_sync_domain::WebhookEventId::from(id);

        let Some(event) =
            state.event_repository.find_by_id(&event_id).await?
        else {
            return Ok(None);
        };
        if !endpoint_belongs_to(state, &tenant, event.endpoint_id()).await?
        {
            return Ok(None);
        }

        Ok(Some(event.into()))
    }

    // =========================================================================
    // Marketplace Queries
    // =========================================================================

    /// Get all available integrations in the marketplace.
    async fn integrations(
        &self,
        ctx: &Context<'_>,
        category: Option<GqlIntegrationCategory>,
        featured_only: Option<bool>,
    ) -> Result<Vec<GqlIntegration>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;

        let integrations = if featured_only.unwrap_or(false) {
            state.integration_repository.find_featured().await?
        } else if let Some(cat) = category {
            state
                .integration_repository
                .find_by_category(cat.into())
                .await?
        } else {
            state.integration_repository.find_all().await?
        };

        Ok(integrations.into_iter().map(Into::into).collect())
    }

    /// Get a single integration by ID.
    async fn integration(
        &self,
        ctx: &Context<'_>,
        id: String,
    ) -> Result<Option<GqlIntegration>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let integration_id = inbound_sync_domain::IntegrationId::new(id);

        let integration = state
            .integration_repository
            .find_by_id(&integration_id)
            .await?;

        Ok(integration.map(Into::into))
    }

    /// Get an integration by provider.
    async fn integration_by_provider(
        &self,
        ctx: &Context<'_>,
        provider: GqlProvider,
    ) -> Result<Option<GqlIntegration>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;

        let integration = state
            .integration_repository
            .find_by_provider(provider.into())
            .await?;

        Ok(integration.map(Into::into))
    }

    /// Get all connections for a tenant.
    async fn connections(
        &self,
        ctx: &Context<'_>,
        tenant_id: String,
        active_only: Option<bool>,
    ) -> Result<Vec<GqlConnection>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant =
            authorized_tenant_argument(ctx, state, &tenant_id).await?;

        let connections = if active_only.unwrap_or(false) {
            state
                .connection_repository
                .find_active_by_tenant(&tenant)
                .await?
        } else {
            state.connection_repository.find_by_tenant(&tenant).await?
        };

        Ok(connections.into_iter().map(Into::into).collect())
    }

    /// Get a single connection by ID.
    async fn connection(
        &self,
        ctx: &Context<'_>,
        id: String,
    ) -> Result<Option<GqlConnection>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let connection_id = inbound_sync_domain::ConnectionId::new(id);

        let connection = state
            .connection_repository
            .find_by_id(&connection_id)
            .await?;

        Ok(connection
            .filter(|c| c.tenant_id() == &tenant)
            .map(Into::into))
    }

    /// Get a single sync operation by ID.
    async fn sync_operation(
        &self,
        ctx: &Context<'_>,
        id: String,
    ) -> Result<Option<super::types::GqlSyncOperation>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let operation_id = inbound_sync_domain::SyncOperationId::from(id);

        let Some(operation) =
            state.operation_repo.find_by_id(&operation_id).await?
        else {
            return Ok(None);
        };
        if !endpoint_belongs_to(state, &tenant, operation.endpoint_id())
            .await?
        {
            return Ok(None);
        }

        Ok(Some(super::types::GqlSyncOperation::from_domain(operation)))
    }

    /// Get sync operations for an endpoint.
    async fn sync_operations(
        &self,
        ctx: &Context<'_>,
        endpoint_id: String,
        limit: Option<i32>,
        offset: Option<i32>,
    ) -> Result<Vec<super::types::GqlSyncOperation>> {
        let state = ctx.data::<LibrarySyncQueryState>()?;
        let tenant = authorized_external_sync_tenant(ctx, state).await?;
        let endpoint_id =
            inbound_sync_domain::WebhookEndpointId::from(endpoint_id);
        if !endpoint_belongs_to(state, &tenant, &endpoint_id).await? {
            return Ok(Vec::new());
        }

        let operations = state
            .operation_repo
            .find_by_endpoint(
                &endpoint_id,
                limit.unwrap_or(20) as u32,
                offset.unwrap_or(0) as u32,
            )
            .await?;

        Ok(operations
            .into_iter()
            .map(super::types::GqlSyncOperation::from_domain)
            .collect())
    }
}
