//! Register, list and remove the workloads that reach an organization
//! through Tachyon workload identity federation instead of an API key.

use std::sync::Arc;

use chrono::{DateTime, Utc};
use derive_new::new;
use tachyon_sdk::auth::{
    AttachSaPolicyInput, AuthApp, CheckPolicyInput,
    CreateServiceAccountInput, DeleteServiceAccountInput, ExecutorAction,
    FindAllServiceAccountsInput, MultiTenancy, MultiTenancyAction,
    ServiceAccountId,
};
use value_object::{Identifier, TenantId};

use super::api_key_issuer::grant_api_key_policy;
use super::GetOrganizationByUsernameQuery;
use crate::domain::{
    library_api_key_accounts_policy_id, library_api_key_issuer_policy_id,
    WorkloadConnectionRole, WorkloadTrust, WORKLOAD_CONNECTION_ENVIRONMENT,
};

/// A binding as Tachyon holds it.
#[derive(Debug, Clone)]
pub struct WorkloadBinding {
    pub app_id: String,
    pub environment: String,
    pub service_account_id: ServiceAccountId,
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
}

/// An issuer trusted for a binding.
#[derive(Debug, Clone)]
pub struct WorkloadTrustProvider {
    pub id: String,
    pub app_id: String,
    pub environment: String,
    pub trust: WorkloadTrust,
}

/// Tachyon's workload identity registrations, in one tenant and always
/// as the caller.
#[async_trait::async_trait]
pub trait WorkloadIdentityRegistry: std::fmt::Debug + Send + Sync {
    async fn bind(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
        service_account_id: &ServiceAccountId,
    ) -> errors::Result<WorkloadBinding>;

    async fn trust(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
        trust: &WorkloadTrust,
    ) -> errors::Result<()>;

    async fn bindings(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadBinding>>;

    async fn providers(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadTrustProvider>>;

    /// Stops the binding, tokens already issued for it included.
    /// Succeeds for one that is stopped already.
    async fn revoke(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        app_id: &str,
    ) -> errors::Result<()>;

    async fn delete_provider(
        &self,
        executor: &dyn ExecutorAction,
        scope: &MultiTenancy,
        provider_id: &str,
    ) -> errors::Result<()>;
}

#[derive(Debug, Clone)]
pub struct WorkloadConnection {
    /// The binding's app id, which a workload names to connect.
    pub id: String,
    pub tenant_id: TenantId,
    pub role: WorkloadConnectionRole,
    /// `None` when no issuer is trusted, so nothing can connect.
    pub trust: Option<WorkloadTrust>,
    /// `false` when a removal stopped it but did not finish.
    pub enabled: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy)]
pub struct WorkloadConnectionCaller<'a> {
    pub executor: &'a dyn ExecutorAction,
    pub multi_tenancy: &'a dyn MultiTenancyAction,
    pub org_name: &'a Identifier,
}

#[derive(Debug, Clone, new)]
pub struct WorkloadConnections {
    auth_app: Arc<dyn AuthApp>,
    registry: Arc<dyn WorkloadIdentityRegistry>,
    get_org_by_name: Arc<dyn GetOrganizationByUsernameQuery>,
}

impl WorkloadConnections {
    #[tracing::instrument(name = "WorkloadConnections::list", skip_all)]
    pub async fn list(
        &self,
        caller: WorkloadConnectionCaller<'_>,
    ) -> errors::Result<Vec<WorkloadConnection>> {
        let (tenant_id, scope) = self.organization_scope(&caller).await?;
        // The same rule as listing API keys: a person's permission, or
        // for a key acting as itself, the policy an owner key carries.
        if caller.executor.is_service_account() {
            self.require_owner(&caller, &scope).await?;
        } else {
            self.auth_app
                .check_policy(&CheckPolicyInput {
                    executor: caller.executor,
                    multi_tenancy: &scope,
                    action: "library:ListApiKeys",
                })
                .await?;
        }

        let (bindings, providers) = tokio::try_join!(
            self.registry.bindings(caller.executor, &scope),
            self.registry.providers(caller.executor, &scope),
        )?;
        let mut connections: Vec<_> = bindings
            .into_iter()
            .filter(|binding| {
                binding.environment == WORKLOAD_CONNECTION_ENVIRONMENT
            })
            .filter_map(|binding| {
                let role = WorkloadConnectionRole::from_connection_name(
                    &binding.app_id,
                )?;
                let trust = providers
                    .iter()
                    .find(|provider| belongs_to(provider, &binding.app_id))
                    .map(|provider| provider.trust.clone());
                Some(WorkloadConnection {
                    id: binding.app_id,
                    tenant_id: tenant_id.clone(),
                    role,
                    trust,
                    enabled: binding.enabled,
                    created_at: binding.created_at,
                })
            })
            .collect();
        connections.sort_by_key(|c| std::cmp::Reverse(c.created_at));
        Ok(connections)
    }

    #[tracing::instrument(name = "WorkloadConnections::create", skip_all)]
    pub async fn create(
        &self,
        caller: WorkloadConnectionCaller<'_>,
        role: WorkloadConnectionRole,
        trust: WorkloadTrust,
    ) -> errors::Result<WorkloadConnection> {
        let (tenant_id, scope) = self.organization_scope(&caller).await?;
        self.require_owner(&caller, &scope).await?;
        self.grant_account_policies(&caller, &scope, &tenant_id)
            .await?;

        let name = role.new_connection_name();
        let account = self
            .auth_app
            .create_service_account(&CreateServiceAccountInput {
                executor: caller.executor,
                multi_tenancy: &scope,
                tenant_id: &tenant_id,
                name: &name,
            })
            .await?;

        // The role goes on last. Until then nothing the steps leave
        // behind can reach a repository, however they fail.
        let registered = async {
            let binding = self
                .registry
                .bind(caller.executor, &scope, &name, account.id())
                .await?;
            self.registry
                .trust(caller.executor, &scope, &name, &trust)
                .await?;
            self.auth_app
                .attach_sa_policy(&AttachSaPolicyInput {
                    executor: caller.executor,
                    multi_tenancy: &scope,
                    service_account_id: account.id(),
                    policy_id: &role.policy_id(),
                })
                .await?;
            Ok::<_, errors::Error>(binding)
        }
        .await;

        match registered {
            Ok(binding) => Ok(WorkloadConnection {
                id: name,
                tenant_id,
                role,
                trust: Some(trust),
                enabled: binding.enabled,
                created_at: binding.created_at,
            }),
            Err(error) => {
                if let Err(kept) = self
                    .stop_and_remove(&caller, &scope, &name, account.id())
                    .await
                {
                    tracing::warn!(
                        connection = %name,
                        error = %kept,
                        "a connection that failed to register was not cleaned up"
                    );
                }
                Err(error)
            }
        }
    }

    #[tracing::instrument(name = "WorkloadConnections::remove", skip_all)]
    pub async fn remove(
        &self,
        caller: WorkloadConnectionCaller<'_>,
        id: &str,
    ) -> errors::Result<()> {
        let (tenant_id, scope) = self.organization_scope(&caller).await?;
        self.require_owner(&caller, &scope).await?;
        let not_found = || errors::not_found!("Connection not found");
        if WorkloadConnectionRole::from_connection_name(id).is_none() {
            return Err(not_found());
        }
        self.grant_account_policies(&caller, &scope, &tenant_id)
            .await?;

        let binding = self
            .registry
            .bindings(caller.executor, &scope)
            .await?
            .into_iter()
            .find(|binding| {
                binding.app_id == id
                    && binding.environment
                        == WORKLOAD_CONNECTION_ENVIRONMENT
            })
            .ok_or_else(not_found)?;

        // The account is deleted with the connection. A binding can be
        // pointed at another account outside Library, and that one is
        // not this connection's to delete.
        let own_account = self
            .auth_app
            .find_all_service_accounts(&FindAllServiceAccountsInput {
                executor: caller.executor,
                multi_tenancy: &scope,
                tenant_id: &tenant_id,
            })
            .await?
            .iter()
            .any(|account| {
                account.id() == &binding.service_account_id
                    && account.name() == id
            });
        if !own_account {
            return Err(errors::Error::conflict(
                "This connection was changed outside Library; remove it in Tachyon",
            ));
        }

        self.stop_and_remove(
            &caller,
            &scope,
            id,
            &binding.service_account_id,
        )
        .await?;

        // The issuer is trusted for a binding that is gone by now, so
        // what is left of it opens nothing.
        if let Err(error) = self.forget_trust(&caller, &scope, id).await {
            tracing::warn!(
                connection = %id,
                error = %error,
                "a removed connection's trusted issuer was not removed"
            );
        }
        Ok(())
    }

    /// Tachyon refuses to delete an account an active binding uses, and
    /// deleting it takes its policies and the stopped binding along. A
    /// failure in between leaves the connection listed, to be removed
    /// again.
    async fn stop_and_remove(
        &self,
        caller: &WorkloadConnectionCaller<'_>,
        scope: &MultiTenancy,
        id: &str,
        service_account_id: &ServiceAccountId,
    ) -> errors::Result<()> {
        let stopped =
            self.registry.revoke(caller.executor, scope, id).await;
        let deleted = self
            .auth_app
            .delete_service_account(&DeleteServiceAccountInput {
                executor: caller.executor,
                multi_tenancy: scope,
                service_account_id,
            })
            .await;
        // Deleted is gone, whether or not there was a binding to stop.
        match (deleted, stopped) {
            (Ok(()), _) => Ok(()),
            (Err(_), Err(error)) | (Err(error), Ok(())) => Err(error),
        }
    }

    async fn forget_trust(
        &self,
        caller: &WorkloadConnectionCaller<'_>,
        scope: &MultiTenancy,
        id: &str,
    ) -> errors::Result<()> {
        let providers =
            self.registry.providers(caller.executor, scope).await?;
        for provider in providers.iter().filter(|p| belongs_to(p, id)) {
            self.registry
                .delete_provider(caller.executor, scope, &provider.id)
                .await?;
        }
        Ok(())
    }

    async fn organization_scope(
        &self,
        caller: &WorkloadConnectionCaller<'_>,
    ) -> errors::Result<(TenantId, MultiTenancy)> {
        let organization = self
            .get_org_by_name
            .execute(caller.org_name)
            .await?
            .ok_or(errors::not_found!("Organization not found"))?;
        let tenant_id: TenantId = organization.id().to_string().parse()?;
        // Also refuses a caller acting in some other organization.
        let scope = crate::usecase::authorization_scope_for_org(
            caller.multi_tenancy,
            &tenant_id,
        )?;
        Ok((tenant_id, scope))
    }

    /// Letting a workload in is granting repository access, which those
    /// who manage repository policy may do.
    async fn require_owner(
        &self,
        caller: &WorkloadConnectionCaller<'_>,
        scope: &MultiTenancy,
    ) -> errors::Result<()> {
        self.auth_app
            .check_policy(&CheckPolicyInput {
                executor: caller.executor,
                multi_tenancy: scope,
                action: "library:ManageRepoPolicy",
            })
            .await
    }

    /// Tachyon authorizes binding an account with the permissions that
    /// issuing an API key takes, which owners are granted on use.
    async fn grant_account_policies(
        &self,
        caller: &WorkloadConnectionCaller<'_>,
        scope: &MultiTenancy,
        tenant_id: &TenantId,
    ) -> errors::Result<()> {
        for policy_id in [
            library_api_key_issuer_policy_id(),
            library_api_key_accounts_policy_id(),
        ] {
            grant_api_key_policy(
                self.auth_app.as_ref(),
                &policy_id,
                caller.executor,
                scope,
                tenant_id,
            )
            .await?;
        }
        Ok(())
    }
}

fn belongs_to(provider: &WorkloadTrustProvider, app_id: &str) -> bool {
    provider.app_id == app_id
        && provider.environment == WORKLOAD_CONNECTION_ENVIRONMENT
}

#[cfg(test)]
#[path = "workload_connections/tests.rs"]
mod tests;
