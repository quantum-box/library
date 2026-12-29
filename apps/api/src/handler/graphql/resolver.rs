use std::sync::Arc;

use super::input::{
    DataListFilterInput, DataListViewInput, GetMarkdownPreviewsInput,
    ListGitHubDirectoryInput,
};
use super::model::*;
use crate::app::LibraryApp;
use crate::sdk_auth::SdkAuthApp;
use crate::usecase::{
    self, FindGlobalIdMappingsInputData, FindSourcesInputData,
    GetGlobalIdMappingInputData, GetMarkdownPreviewsInputData,
    GetRepoMembersInputPort, GetRepoPoliciesInputPort, GetSourceInputData,
    ListGitHubDirectoryInputData,
};
use async_graphql::{
    ComplexObject, Context, ErrorExtensions, Object, Result,
};
use futures_util::future::join_all;
use inbound_sync::providers::linear::LinearClient;
use tachyon_sdk::auth::ExecutorAction;
use tachyon_sdk::auth::MultiTenancyAction;
use value_object::{self, TenantId};

async fn resolve_data_list(
    ctx: &Context<'_>,
    org_username: String,
    repo_username: String,
    page_size: Option<u32>,
    page: Option<u32>,
    filters: Option<Vec<DataListFilterInput>>,
    view: Option<DataListViewInput>,
) -> Result<DataList> {
    let input = usecase::ViewDataListInputData {
        executor: ctx.data::<tachyon_sdk::auth::Executor>()?,
        multi_tenancy: ctx.data::<tachyon_sdk::auth::MultiTenancy>()?,
        org_username,
        repo_username,
        page_size,
        page,
    };
    let app = ctx.data::<Arc<LibraryApp>>()?;
    let filters = filters.unwrap_or_default();
    let (items, paginator, resolved) = if filters.is_empty()
        && view.is_none()
    {
        app.view_data_list
            .execute(&input)
            .await
            .map(|(rows, _, paginator)| (rows, paginator, vec![]))
    } else {
        let filters = filters
            .into_iter()
            .map(|filter| usecase::data_search::ListOptionFilter {
                property_id: filter.property_id,
                value: filter.value,
            })
            .collect::<Vec<_>>();
        let view = view.map(Into::into).unwrap_or_default();
        app.data_search
            .list_filtered_rows(&input, &filters, &view)
            .await
            .map(|output| (output.items, output.paginator, output.resolved))
    }
    .map_err(|e| {
        super::log_graphql_operation_error("library_query", &e);
        e.extend()
    })?;
    Ok(DataList {
        resolved,
        items: items.into_iter().map(Into::into).collect(),
        paginator: paginator.into(),
    })
}

#[derive(Default)]
pub struct LibraryQuery;

fn err_test() -> errors::Result<String> {
    Err(errors::permission_denied!("test-message"))
}

#[Object]
impl LibraryQuery {
    async fn err_test(&self, _ctx: &Context<'_>) -> Result<String> {
        err_test()?;
        Ok("test".to_string())
    }

    /// Whether this caller may delete Library data in the active tenant.
    /// Keep this decision aligned with the policy checked by `delete_data`.
    #[tracing::instrument(
        name = "library_can_delete_data",
        skip(self, ctx)
    )]
    async fn can_delete_data(&self, ctx: &Context<'_>) -> bool {
        let executor = match ctx.data::<tachyon_sdk::auth::Executor>() {
            Ok(executor) => executor,
            Err(_) => return false,
        };
        let multi_tenancy =
            match ctx.data::<tachyon_sdk::auth::MultiTenancy>() {
                Ok(multi_tenancy) => multi_tenancy,
                Err(_) => return false,
            };
        let auth_app =
            match ctx.data::<Arc<dyn tachyon_sdk::auth::AuthApp>>() {
                Ok(auth_app) => auth_app,
                Err(_) => return false,
            };
        let outcomes = match auth_app
            .evaluate_policies_batch(
                &tachyon_sdk::auth::EvaluatePoliciesBatchInput {
                    executor,
                    multi_tenancy,
                    actions: &[crate::usecase::DELETE_DATA_ACTION],
                },
            )
            .await
        {
            Ok(outcomes) => outcomes,
            Err(error) => {
                super::log_graphql_operation_error(
                    "library_can_delete_data",
                    &error,
                );
                return false;
            }
        };

        outcomes.iter().any(|outcome| {
            outcome.action == crate::usecase::DELETE_DATA_ACTION
                && outcome.allowed
        })
    }

    #[tracing::instrument(name = "library_me", skip(self, ctx))]
    async fn me(&self, ctx: &Context<'_>) -> Result<User> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let sdk = ctx.data::<Arc<SdkAuthApp>>()?;

        // Resolve operator_id from multi_tenancy
        let operator_id =
            multi_tenancy.get_operator_id().map_err(|e| e.extend())?;

        let user_id = executor.get_id();
        let user = sdk
            .get_user_by_id_full(&operator_id, user_id)
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?
            .ok_or_else(|| async_graphql::Error::new("User not found"))?;

        Ok(user.into())
    }

    #[tracing::instrument(
        name = "library_tenant_seed_candidates",
        skip(self, ctx)
    )]
    async fn tenant_seed_candidates(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Vec<TenantSeedCandidate>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let sdk = ctx.data::<Arc<SdkAuthApp>>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        // Use /v1/me (no x-operator-id) to retrieve all tenant
        // memberships across every platform, not just the Library
        // platform. A user with tachyon tenants but no Library
        // membership would get an empty list from get_user_by_id_full
        // with the Library operator, causing the wizard to never show.
        let user = sdk.get_caller_user().await.map_err(|e| e.extend())?;

        // Each tenant costs a database lookup and three upstream
        // calls. Walking the tenants one at a time made the resolver
        // as slow as the caller has memberships, so they are resolved
        // side by side; the results are sorted below either way.
        let resolved: Vec<Result<Option<TenantSeedCandidate>>> =
            join_all(user.tenants().iter().map(|tenant| async move {
                if app
                    .organization_repo
                    .get_by_id(tenant)
                    .await
                    .map_err(|e| e.extend())?
                    .is_some()
                {
                    return Ok(None);
                }

                let Some(operator) = sdk
                    .get_operator(tenant.as_ref())
                    .await
                    .map_err(|e| e.extend())?
                else {
                    return Ok(None);
                };

                let tenant_id = TenantId::new(tenant.as_ref())
                    .map_err(|e| e.extend())?;
                if !super::caller_can_seed_tenant(
                    app.auth_app.as_ref(),
                    executor,
                    &tenant_id,
                )
                .await
                .map_err(|e| e.extend())?
                {
                    return Ok(None);
                }
                let staff_count = super::count_tenant_staff(
                    app.auth_app.as_ref(),
                    executor,
                    &tenant_id,
                )
                .await;

                Ok(Some(TenantSeedCandidate {
                    tenant_id: operator.id,
                    name: operator.name,
                    username: operator.operator_name,
                    staff_count,
                    can_import_to_library: true,
                }))
            }))
            .await;

        let mut candidates = Vec::new();
        for candidate in resolved {
            if let Some(candidate) = candidate? {
                candidates.push(candidate);
            }
        }

        candidates.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.username.cmp(&b.username))
                .then_with(|| a.tenant_id.cmp(&b.tenant_id))
        });

        Ok(candidates)
    }

    /// [LIBRARY-API] All Tachyon tenants the caller can access, with Library org flag.
    #[tracing::instrument(
        name = "library_accessible_tenants",
        skip(self, ctx)
    )]
    async fn accessible_tenants(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Vec<AccessibleTenant>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let sdk = ctx.data::<Arc<SdkAuthApp>>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let user = sdk.get_caller_user().await.map_err(|e| e.extend())?;

        // Resolved side by side for the same reason as the seed
        // candidates above: the per-tenant work is independent, and
        // the output is sorted before it is returned.
        let resolved: Vec<Result<Option<AccessibleTenant>>> =
            join_all(user.tenants().iter().map(|tenant| async move {
                let has_library_org = app
                    .organization_repo
                    .get_by_id(tenant)
                    .await
                    .map_err(|e| e.extend())?
                    .is_some();

                let Some(operator) = sdk
                    .get_operator(tenant.as_ref())
                    .await
                    .map_err(|e| e.extend())?
                else {
                    return Ok(None);
                };

                let tenant_id = TenantId::new(tenant.as_ref())
                    .map_err(|e| e.extend())?;
                // A failed evaluation is a transport problem rather than
                // a denial, and it must not take the whole list down with
                // it: the tenant is still listed, just not offered for
                // import, and the mutation re-checks before it seeds.
                let can_import_to_library = match super::caller_can_seed_tenant(
                    app.auth_app.as_ref(),
                    executor,
                    &tenant_id,
                )
                .await
                {
                    Ok(allowed) => allowed,
                    Err(error) => {
                        tracing::warn!(
                            tenant = %tenant_id,
                            error = ?error,
                            "could not evaluate tenant import permission"
                        );
                        false
                    }
                };
                let staff_count = super::count_tenant_staff(
                    app.auth_app.as_ref(),
                    executor,
                    &tenant_id,
                )
                .await;

                Ok(Some(AccessibleTenant {
                    tenant_id: operator.id,
                    name: operator.name,
                    username: operator.operator_name,
                    staff_count,
                    has_library_org,
                    can_import_to_library,
                }))
            }))
            .await;

        let mut tenants = Vec::new();
        for tenant in resolved {
            if let Some(tenant) = tenant? {
                tenants.push(tenant);
            }
        }

        tenants.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.username.cmp(&b.username))
                .then_with(|| a.tenant_id.cmp(&b.tenant_id))
        });

        Ok(tenants)
    }

    #[tracing::instrument(name = "library_organization", skip(self, ctx))]
    async fn organization(
        &self,
        ctx: &Context<'_>,
        username: String,
    ) -> Result<Organization> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let ctx = ctx.data::<Arc<LibraryApp>>()?;
        let output = ctx
            .view_org
            .execute(&crate::usecase::ViewOrgInputData {
                executor,
                multi_tenancy,
                organization_username: username,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        let org = output.organization.into();
        Ok(Organization {
            repos: output.repos.into_iter().map(|r| r.into()).collect(),
            ..org
        })
    }

    #[tracing::instrument(name = "library_repo", skip(self, ctx))]
    async fn repo(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
    ) -> Result<Repo> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let ctx = ctx.data::<Arc<LibraryApp>>()?;
        let output = ctx
            .view_repo
            .execute(&crate::usecase::ViewRepoInputData {
                executor,
                multi_tenancy,
                organization_username: org_username,
                repo_username,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        Ok(output.repo.into())
    }

    #[tracing::instrument(
        name = "library_rich_text_templates",
        skip(self, ctx)
    )]
    async fn rich_text_templates(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
    ) -> Result<Vec<RichTextTemplate>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;
        app.list_rich_text_templates
            .execute(&usecase::ListRichTextTemplatesInputData {
                executor,
                multi_tenancy,
                org_username,
                repo_username,
            })
            .await
            .map(|templates| {
                templates.into_iter().map(Into::into).collect()
            })
            .map_err(|error| {
                super::log_graphql_operation_error("library_query", &error);
                error.extend()
            })
    }

    /// Check repository visibility without making one authorization failure
    /// null out sibling results in a batched GraphQL query.
    #[tracing::instrument(name = "library_can_view_repo", skip(self, ctx))]
    async fn can_view_repo(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
    ) -> bool {
        let executor = match ctx.data::<tachyon_sdk::auth::Executor>() {
            Ok(executor) => executor,
            Err(_) => return false,
        };
        let app = match ctx.data::<Arc<LibraryApp>>() {
            Ok(app) => app,
            Err(_) => return false,
        };
        let org_username =
            match org_username.parse::<value_object::Identifier>() {
                Ok(username) => username,
                Err(_) => return false,
            };
        let organization = match app
            .organization_repo
            .get_by_username(&org_username)
            .await
        {
            Ok(Some(organization)) => organization,
            Ok(None) => return false,
            Err(error) => {
                super::log_graphql_operation_error("library_query", &error);
                return false;
            }
        };
        let tenant_scope = org_scope(&organization);

        match app
            .view_repo
            .execute(&crate::usecase::ViewRepoInputData {
                executor,
                multi_tenancy: &tenant_scope,
                organization_username: org_username.to_string(),
                repo_username,
            })
            .await
        {
            Ok(_) => true,
            Err(error) => {
                super::log_graphql_operation_error("library_query", &error);
                false
            }
        }
    }

    #[tracing::instrument(name = "library_data", skip(self, ctx))]
    async fn data(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
        data_id: String,
    ) -> Result<Data> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let ctx = ctx.data::<Arc<LibraryApp>>()?;
        let output = ctx
            .view_data
            .execute(&crate::usecase::ViewDataInputData {
                executor,
                multi_tenancy,
                org_username,
                repo_username,
                data_id,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        Ok(output.0.into())
    }

    #[allow(clippy::too_many_arguments)]
    #[tracing::instrument(
        name = "library_data_list",
        skip(self, ctx, filters, view)
    )]
    async fn data_list(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
        page_size: Option<u32>,
        page: Option<u32>,
        filters: Option<Vec<DataListFilterInput>>,
        view: Option<DataListViewInput>,
    ) -> Result<DataList> {
        resolve_data_list(
            ctx,
            org_username,
            repo_username,
            page_size,
            page,
            filters,
            view,
        )
        .await
    }

    #[tracing::instrument(name = "library_properties", skip(self, ctx))]
    async fn properties(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
    ) -> Result<Vec<Property>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let ctx = ctx.data::<Arc<LibraryApp>>()?;
        Ok(ctx
            .get_properties
            .execute(crate::usecase::GetPropertiesInputData {
                executor,
                multi_tenancy,
                org_username,
                repo_username,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?
            .into_iter()
            .map(|p| p.into())
            .collect())
    }

    #[tracing::instrument(name = "library_source", skip(self, ctx))]
    async fn source(
        &self,
        ctx: &Context<'_>,
        org_username: String,
        repo_username: String,
        source_id: String,
    ) -> Result<Source> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        // TODO: add English comment
        let source = app
            .get_source
            .execute(GetSourceInputData {
                executor,
                multi_tenancy,
                source_id: &source_id
                    .parse()
                    .map_err(|e| errors::Error::from(e).extend())?,
                org_username,
                repo_username,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?
            .ok_or(errors::not_found!("Source not found"))?;

        Ok(source.into())
    }

    /// PLT-942: Look up a `global_id_mapping` by `(system, system_code)`
    /// within the caller's tenant. Returns `null` when not found.
    #[tracing::instrument(
        name = "library_global_id_mapping",
        skip(self, ctx)
    )]
    async fn global_id_mapping(
        &self,
        ctx: &Context<'_>,
        system: String,
        system_code: String,
    ) -> Result<Option<GlobalIdMapping>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let mapping = app
            .get_global_id_mapping
            .execute(GetGlobalIdMappingInputData {
                executor,
                multi_tenancy,
                system,
                system_code,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        Ok(mapping.map(|m| m.into()))
    }

    /// PLT-942: List `global_id_mapping` rows for the caller's tenant,
    /// optionally filtered by `system`.
    #[tracing::instrument(
        name = "library_global_id_mappings",
        skip(self, ctx)
    )]
    async fn global_id_mappings(
        &self,
        ctx: &Context<'_>,
        system: Option<String>,
    ) -> Result<Vec<GlobalIdMapping>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let mappings = app
            .find_global_id_mappings
            .execute(FindGlobalIdMappingsInputData {
                executor,
                multi_tenancy,
                system,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        Ok(mappings.into_iter().map(|m| m.into()).collect())
    }

    /// [LIBRARY-API] List the API keys issued for an organization.
    ///
    /// Key values are not included: they are readable only in the response
    /// that created them.
    #[tracing::instrument(name = "library_api_keys", skip(self, ctx))]
    async fn api_keys(
        &self,
        ctx: &Context<'_>,
        org_username: String,
    ) -> Result<Vec<PublicApiKey>> {
        let executor = ctx.data_unchecked::<tachyon_sdk::auth::Executor>();
        let multi_tenancy =
            ctx.data_unchecked::<tachyon_sdk::auth::MultiTenancy>();
        let app = ctx.data_unchecked::<Arc<LibraryApp>>();

        // TODO: add English comment
        let api_keys = app
            .list_api_keys
            .execute(&crate::usecase::ListApiKeysInputData {
                executor,
                multi_tenancy,
                org_name: &org_username.parse()?,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        Ok(api_keys
            .into_iter()
            .map(|listed| {
                PublicApiKey::with_role(listed.api_key, listed.role)
            })
            .collect())
    }

    /// [LIBRARY-API] List the workloads that reach an organization
    /// without an API key.
    #[tracing::instrument(name = "workload_connections", skip(self, ctx))]
    async fn workload_connections(
        &self,
        ctx: &Context<'_>,
        org_username: String,
    ) -> Result<Vec<super::model::WorkloadConnection>> {
        let connections = ctx
            .data::<Arc<LibraryApp>>()?
            .workload_connections
            .list(crate::usecase::WorkloadConnectionCaller {
                executor: ctx.data::<tachyon_sdk::auth::Executor>()?,
                multi_tenancy: ctx
                    .data::<tachyon_sdk::auth::MultiTenancy>()?,
                org_name: &org_username.parse()?,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        Ok(connections.into_iter().map(Into::into).collect())
    }

    /// [LIBRARY-API] Get GitHub connection status
    #[tracing::instrument(name = "github_connection", skip(self, ctx))]
    async fn github_connection(
        &self,
        ctx: &Context<'_>,
    ) -> Result<GitHubConnection> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let auth_app = ctx.data::<Arc<dyn tachyon_sdk::auth::AuthApp>>()?;

        let token = auth_app
            .get_oauth_token_by_provider(
                &tachyon_sdk::auth::GetOAuthTokenByProviderInput {
                    executor,
                    multi_tenancy,
                    provider: "github",
                },
            )
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        match token {
            Some(t) => Ok(GitHubConnection {
                connected: true,
                username: Some(t.provider_user_id.clone()),
                // Note: connected_at is not stored in the database, so we return None
                // The token record doesn't have a created_at field to determine actual connection time
                connected_at: None,
                expires_at: Some(t.expires_at),
            }),
            None => Ok(GitHubConnection {
                connected: false,
                username: None,
                connected_at: None,
                expires_at: None,
            }),
        }
    }

    /// [LIBRARY-API] List GitHub repositories accessible to the user
    #[tracing::instrument(
        name = "github_list_repositories",
        skip(self, ctx)
    )]
    async fn github_list_repositories(
        &self,
        ctx: &Context<'_>,
        #[graphql(desc = "Search query to filter repositories")]
        search: Option<String>,
        #[graphql(desc = "Number of repositories per page (max 100)")]
        per_page: Option<i32>,
        #[graphql(desc = "Page number (1-indexed)")] page: Option<i32>,
    ) -> Result<Vec<GitHubRepository>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let auth_app = ctx.data::<Arc<dyn tachyon_sdk::auth::AuthApp>>()?;

        // Get the OAuth token
        let token = auth_app
            .get_oauth_token_by_provider(
                &tachyon_sdk::auth::GetOAuthTokenByProviderInput {
                    executor,
                    multi_tenancy,
                    provider: "github",
                },
            )
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        let token = token.ok_or_else(|| {
            errors::Error::unauthorized(
                "GitHub is not connected. Please connect your GitHub account first.",
            )
        })?;

        // Validate pagination parameters to prevent integer underflow
        let per_page_value = per_page.unwrap_or(30).clamp(1, 100) as u32;
        let page_value = page.unwrap_or(1).max(1) as u32;

        // List repositories using the GitHub API
        let repos = github_provider::GitHub::list_repositories(
            &token.access_token,
            search.as_deref(),
            per_page_value,
            page_value,
        )
        .await
        .map_err(|e| {
            tracing::error!("Failed to list GitHub repositories: {:?}", e);
            e.extend()
        })?;

        Ok(repos.into_iter().map(GitHubRepository::from).collect())
    }

    /// [LIBRARY-API] List directory contents from a GitHub repository
    #[tracing::instrument(
        name = "github_list_directory_contents",
        skip(self, ctx)
    )]
    async fn github_list_directory_contents(
        &self,
        ctx: &Context<'_>,
        input: ListGitHubDirectoryInput,
    ) -> Result<GitHubDirectoryContents> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let output = app
            .list_github_directory
            .execute(ListGitHubDirectoryInputData {
                executor,
                multi_tenancy,
                github_repo: input.github_repo,
                path: input.path,
                ref_name: input.ref_name,
            })
            .await
            .map_err(|e| {
                tracing::error!(
                    "Failed to list GitHub directory contents: {:?}",
                    e
                );
                e.extend()
            })?;

        let files: Vec<GitHubFileInfo> = output
            .files
            .into_iter()
            .map(|f| GitHubFileInfo {
                name: f.name,
                path: f.path,
                sha: f.sha,
                size: f.size,
                file_type: f.file_type,
                html_url: f.html_url,
            })
            .collect();

        Ok(GitHubDirectoryContents {
            files,
            truncated: output.truncated,
        })
    }

    /// [LIBRARY-API] Get previews of Markdown files for import
    #[tracing::instrument(
        name = "github_get_markdown_previews",
        skip(self, ctx)
    )]
    async fn github_get_markdown_previews(
        &self,
        ctx: &Context<'_>,
        input: GetMarkdownPreviewsInput,
    ) -> Result<Vec<MarkdownImportPreview>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let previews = app
            .get_markdown_previews
            .execute(GetMarkdownPreviewsInputData {
                executor,
                multi_tenancy,
                github_repo: input.github_repo,
                paths: input.paths,
                ref_name: input.ref_name,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to get markdown previews: {:?}", e);
                e.extend()
            })?;

        Ok(previews
            .into_iter()
            .map(|p| MarkdownImportPreview {
                path: p.path,
                sha: p.sha,
                frontmatter_json: p.frontmatter_json,
                frontmatter_keys: p.frontmatter_keys,
                suggested_name: p.suggested_name,
                body_preview: p.body_preview,
                parse_error: p.parse_error,
            })
            .collect())
    }

    /// [LIBRARY-API] Analyze frontmatter across multiple files
    #[tracing::instrument(
        name = "github_analyze_frontmatter",
        skip(self, ctx)
    )]
    async fn github_analyze_frontmatter(
        &self,
        ctx: &Context<'_>,
        input: GetMarkdownPreviewsInput,
    ) -> Result<FrontmatterAnalysis> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let analysis = app
            .analyze_frontmatter
            .execute(GetMarkdownPreviewsInputData {
                executor,
                multi_tenancy,
                github_repo: input.github_repo,
                paths: input.paths,
                ref_name: input.ref_name,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to analyze frontmatter: {:?}", e);
                e.extend()
            })?;

        let properties: Vec<SuggestedProperty> = analysis
            .properties
            .into_iter()
            .map(|p| {
                let suggested_type = match p.suggested_type.as_str() {
                    "SELECT" => PropertyType::Select,
                    "INTEGER" => PropertyType::Integer,
                    "MARKDOWN" => PropertyType::Markdown,
                    _ => PropertyType::String,
                };
                SuggestedProperty {
                    key: p.key,
                    suggested_type,
                    unique_values: p.unique_values,
                    suggest_select: p.suggest_select,
                }
            })
            .collect();

        Ok(FrontmatterAnalysis {
            properties,
            total_files: analysis.total_files,
            valid_files: analysis.valid_files,
        })
    }

    /// [LIBRARY-API] List all available integrations in the marketplace
    #[tracing::instrument(name = "list_integrations", skip(self, ctx))]
    async fn integrations(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Vec<Integration>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let integration_queries =
            ctx.data::<super::IntegrationQueryState>()?;

        let output = integration_queries
            .list_integrations
            .execute(inbound_sync::usecase::ListIntegrationsInputData {
                executor,
                multi_tenancy,
                filter: inbound_sync::usecase::IntegrationFilter::All,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to list integrations: {:?}", e);
                e.extend()
            })?;

        Ok(output
            .integrations
            .into_iter()
            .map(|i| Integration {
                id: i.id().as_str().to_string(),
                provider: i.provider().to_string(),
                name: i.name().to_string(),
                description: i.description().to_string(),
                icon: i.icon().map(|s| s.to_string()),
                category: format!("{:?}", i.category()),
                sync_capability: format!("{:?}", i.sync_capability()),
                supported_objects: i.supported_objects().to_vec(),
                requires_oauth: i.oauth_config().is_some(),
                is_enabled: i.is_enabled(),
                is_featured: i.is_featured(),
            })
            .collect())
    }

    /// [LIBRARY-API] List tenant's connections to integrations
    #[tracing::instrument(name = "list_connections", skip(self, ctx))]
    async fn connections(
        &self,
        ctx: &Context<'_>,
        #[graphql(
            desc = "Tenant ID (deprecated, uses multi_tenancy context)"
        )]
        _tenant_id: String,
    ) -> Result<Vec<Connection>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let integration_queries =
            ctx.data::<super::IntegrationQueryState>()?;

        let output = integration_queries
            .list_connections
            .execute(inbound_sync::usecase::ListConnectionsInputData {
                executor,
                multi_tenancy,
                active_only: false,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to list connections: {:?}", e);
                e.extend()
            })?;

        Ok(output
            .connections
            .into_iter()
            .map(|c| Connection {
                id: c.id().as_str().to_string(),
                integration_id: c.integration_id().as_str().to_string(),
                provider: c.provider().to_string(),
                status: match c.status() {
                    inbound_sync::ConnectionStatus::Active => {
                        ConnectionStatus::Active
                    }
                    inbound_sync::ConnectionStatus::Expired => {
                        ConnectionStatus::Expired
                    }
                    inbound_sync::ConnectionStatus::Paused => {
                        ConnectionStatus::Paused
                    }
                    inbound_sync::ConnectionStatus::Error => {
                        ConnectionStatus::Error
                    }
                    inbound_sync::ConnectionStatus::Disconnected => {
                        ConnectionStatus::Disconnected
                    }
                },
                external_account_id: c
                    .external_account_id()
                    .map(|s| s.to_string()),
                external_account_name: c
                    .external_account_name()
                    .map(|s| s.to_string()),
                connected_at: c.connected_at(),
                last_synced_at: c.last_synced_at(),
                error_message: c.error_message().map(|s| s.to_string()),
            })
            .collect())
    }

    /// [LIBRARY-API] List Linear teams
    #[tracing::instrument(name = "linear_list_teams", skip(self, ctx))]
    async fn linear_list_teams(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Vec<LinearTeam>> {
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let oauth_token_repo = ctx
            .data::<Arc<dyn inbound_sync_domain::OAuthTokenRepository>>()?;

        let tenant_id = multi_tenancy.operator_id().ok_or_else(|| {
            async_graphql::Error::new(
                "Operator ID required for Linear teams list",
            )
        })?;

        // Get the OAuth token
        let token = oauth_token_repo
            .find_by_tenant_and_provider(
                &tenant_id,
                inbound_sync_domain::OAuthProvider::Linear,
            )
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        let token = token.ok_or_else(|| {
            errors::Error::unauthorized(
                "Linear is not connected. Please connect your Linear account first.",
            )
        })?;

        // Create LinearApiClient
        use inbound_sync::providers::linear::LinearApiClient;
        let linear_client =
            LinearApiClient::new(format!("Bearer {}", token.access_token));

        // List teams using the Linear API
        let teams =
            linear_client.list_teams(&tenant_id).await.map_err(|e| {
                tracing::error!("Failed to list Linear teams: {:?}", e);
                e.extend()
            })?;

        Ok(teams
            .into_iter()
            .map(|t| LinearTeam {
                id: t.id,
                name: t.name,
                key: t.key,
            })
            .collect())
    }

    /// [LIBRARY-API] List Linear projects
    #[tracing::instrument(name = "linear_list_projects", skip(self, ctx))]
    async fn linear_list_projects(
        &self,
        ctx: &Context<'_>,
        team_id: Option<String>,
    ) -> Result<Vec<LinearProject>> {
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let oauth_token_repo = ctx
            .data::<Arc<dyn inbound_sync_domain::OAuthTokenRepository>>()?;

        let tenant_id = multi_tenancy.operator_id().ok_or_else(|| {
            async_graphql::Error::new(
                "Operator ID required for Linear projects list",
            )
        })?;

        let token = oauth_token_repo
            .find_by_tenant_and_provider(
                &tenant_id,
                inbound_sync_domain::OAuthProvider::Linear,
            )
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        let token = token.ok_or_else(|| {
            errors::Error::unauthorized(
                "Linear is not connected. Please connect your Linear account first.",
            )
        })?;

        use inbound_sync::providers::linear::LinearApiClient;
        let linear_client =
            LinearApiClient::new(format!("Bearer {}", token.access_token));

        let projects = linear_client
            .list_projects(&tenant_id, team_id.as_deref())
            .await
            .map_err(|e| {
                tracing::error!("Failed to list Linear projects: {:?}", e);
                e.extend()
            })?;

        Ok(projects
            .into_iter()
            .map(|p| LinearProject {
                id: p.id,
                name: p.name,
            })
            .collect())
    }

    /// [LIBRARY-API] List Linear issues
    #[tracing::instrument(name = "linear_list_issues", skip(self, ctx))]
    async fn linear_list_issues(
        &self,
        ctx: &Context<'_>,
        team_id: Option<String>,
        project_id: Option<String>,
    ) -> Result<Vec<LinearIssue>> {
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let oauth_token_repo = ctx
            .data::<Arc<dyn inbound_sync_domain::OAuthTokenRepository>>()?;

        let tenant_id = multi_tenancy.operator_id().ok_or_else(|| {
            async_graphql::Error::new(
                "Operator ID required for Linear issues list",
            )
        })?;

        let token = oauth_token_repo
            .find_by_tenant_and_provider(
                &tenant_id,
                inbound_sync_domain::OAuthProvider::Linear,
            )
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;

        let token = token.ok_or_else(|| {
            errors::Error::unauthorized(
                "Linear is not connected. Please connect your Linear account first.",
            )
        })?;

        use inbound_sync::providers::linear::LinearApiClient;
        let linear_client =
            LinearApiClient::new(format!("Bearer {}", token.access_token));

        let issues = linear_client
            .list_issues(
                &tenant_id,
                team_id.as_deref(),
                project_id.as_deref(),
            )
            .await
            .map_err(|e| {
                tracing::error!("Failed to list Linear issues: {:?}", e);
                e.extend()
            })?;

        Ok(issues
            .into_iter()
            .map(|issue| {
                let state_name = issue.state.map(|state| state.name);
                let assignee_name =
                    issue.assignee.map(|assignee| assignee.name);
                LinearIssue {
                    id: issue.id,
                    identifier: issue.identifier,
                    title: issue.title,
                    state_name,
                    assignee_name,
                    url: issue.url,
                }
            })
            .collect())
    }
}

/// The scope for asking tachyon about an organization, on the platform
/// the organization actually sits on.
///
/// An organization imported from another platform (CourseBoard, for
/// example) must not claim Library's platform: tachyon answers 403
/// "x-platform-id does not match the operator's platform". An
/// organization with no recorded platform keeps the Library scope it
/// had before.
fn org_scope(
    organization: &crate::domain::Organization,
) -> usecase::LibraryOrg {
    usecase::LibraryOrg::for_member_listing(organization)
}

#[ComplexObject]
impl Organization {
    #[tracing::instrument(skip(ctx))]
    async fn users(&self, ctx: &Context<'_>) -> Result<Vec<User>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;

        if executor.is_none() {
            return Ok(vec![]);
        }
        let auth_app = ctx.data::<Arc<dyn tachyon_sdk::auth::AuthApp>>()?;
        let tenant_id: value_object::TenantId =
            value_object::TenantId::new(&self.id)
                .map_err(|e| e.extend())?;
        // List the members in the organization's own scope: tachyon
        // rejects a user listing whose operator differs from the tenant it
        // asks about, and an x-platform-id other than that tenant's
        // platform. The request may run under another operator (for
        // example the platform tenant).
        let app = ctx.data::<Arc<LibraryApp>>()?;
        let organization = app
            .organization_repo
            .get_by_id(&tenant_id)
            .await
            .map_err(|e| e.extend())?;
        let tenant_scope = match &organization {
            Some(organization) => org_scope(organization),
            None => usecase::LibraryOrg::library_native(
                self.username.clone(),
                tenant_id.clone(),
            ),
        };
        let users = tachyon_sdk::auth::AuthApp::find_users_by_tenant(
            auth_app.as_ref(),
            &tachyon_sdk::auth::FindUsersByTenantInput {
                executor,
                multi_tenancy: &tenant_scope,
                tenant_id: &tenant_id,
            },
        )
        .await
        .map_err(|e| {
            super::log_graphql_operation_error("library_query", &e);
            e.extend()
        })?;

        Ok(users.into_iter().map(Into::into).collect())
    }
}

#[ComplexObject]
impl Repo {
    async fn data_list(
        &self,
        ctx: &Context<'_>,
        page_size: Option<u32>,
        page: Option<u32>,
        filters: Option<Vec<DataListFilterInput>>,
        view: Option<DataListViewInput>,
    ) -> Result<DataList> {
        resolve_data_list(
            ctx,
            self.org_username.clone(),
            self.username.clone(),
            page_size,
            page,
            filters,
            view,
        )
        .await
    }

    /// Identity and last change of every record, for incremental sync.
    async fn record_stamps(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Vec<RecordStamp>> {
        let app = ctx.data::<Arc<LibraryApp>>()?;
        let input = usecase::ViewDataListInputData {
            executor: ctx.data::<tachyon_sdk::auth::Executor>()?,
            multi_tenancy: ctx.data::<tachyon_sdk::auth::MultiTenancy>()?,
            org_username: self.org_username.clone(),
            repo_username: self.username.clone(),
            page: None,
            page_size: None,
        };
        let records =
            app.view_data_list.record_stamps(&input).await.map_err(
                |e| {
                    super::log_graphql_operation_error("library_query", &e);
                    e.extend()
                },
            )?;
        Ok(records
            .iter()
            .map(|record| RecordStamp {
                id: record.id().to_string(),
                updated_at: *record.updated_at(),
            })
            .collect())
    }

    /// Discover readable incoming relations or summarize a page of records.
    async fn incoming_relations(
        &self,
        ctx: &Context<'_>,
        selection: Option<super::input::RelationSummaryInput>,
    ) -> Result<Vec<IncomingRelation>> {
        let app = ctx.data::<Arc<LibraryApp>>()?;
        let input = usecase::ViewDataListInputData {
            executor: ctx.data::<tachyon_sdk::auth::Executor>()?,
            multi_tenancy: ctx.data::<tachyon_sdk::auth::MultiTenancy>()?,
            org_username: self.org_username.clone(),
            repo_username: self.username.clone(),
            page: None,
            page_size: None,
        };
        let selection =
            selection.map(|s| usecase::data_search::SummarySelection {
                database_id: s.database_id,
                relation_id: s.relation_id,
                group_id: s.group_id,
                record_ids: s.record_ids,
            });
        app.data_search
            .incoming_relations(&input, selection)
            .await
            .map(|sources| sources.into_iter().map(Into::into).collect())
            .map_err(|e| e.extend())
    }

    /// The repository's top-level records or one page's immediate children.
    async fn data_tree(
        &self,
        ctx: &Context<'_>,
        parent_id: Option<String>,
        page_size: Option<u32>,
        page: Option<u32>,
    ) -> Result<DataTreePage> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;
        let parent_id = parent_id
            .as_deref()
            .map(str::parse::<database_manager::domain::DataId>)
            .transpose()
            .map_err(|e| errors::Error::from(e).extend())?;
        let (items, paginator) = app
            .data_search
            .list_data_tree_rows(&usecase::data_search::DataTreeInputData {
                executor,
                multi_tenancy,
                org_username: &self.org_username,
                repo_username: &self.username,
                parent_id: parent_id.as_ref(),
                page,
                page_size,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        Ok(DataTreePage {
            items: items
                .into_iter()
                .map(|row| DataTreeItem {
                    item: row.item.into(),
                    has_children: row.has_children,
                })
                .collect(),
            paginator: paginator.into(),
        })
    }

    #[tracing::instrument(name = "library_properties", skip(self, ctx))]
    async fn properties(&self, ctx: &Context<'_>) -> Result<Vec<Property>> {
        let org_username = self.org_username.clone();
        let repo_username = self.username.clone();
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let ctx = ctx.data::<Arc<LibraryApp>>()?;
        Ok(ctx
            .get_properties
            .execute(crate::usecase::GetPropertiesInputData {
                executor,
                multi_tenancy,
                org_username,
                repo_username,
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?
            .into_iter()
            .map(|p| p.into())
            .collect())
    }

    #[tracing::instrument(name = "library_sources", skip(self, ctx))]
    async fn sources(&self, ctx: &Context<'_>) -> Result<Vec<Source>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        // TODO: add English comment
        let sources = app
            .find_sources
            .execute(FindSourcesInputData {
                executor,
                multi_tenancy,
                repo_id: &self
                    .id
                    .parse()
                    .map_err(|e| errors::Error::from(e).extend())?,
                org_username: self.org_username.clone(),
                repo_username: self.username.clone(),
            })
            .await
            .map_err(|e| {
                super::log_graphql_operation_error("library_query", &e);
                e.extend()
            })?;
        Ok(sources.into_iter().map(|s| s.into()).collect())
    }

    /// Get policies for this repository
    ///
    /// Returns resource-based policies scoped to this repository. A
    /// private repository's are listed only to those who may read it.
    ///
    /// For authenticated requests the handler injects a
    /// request-scoped `AuthApp` carrying the caller's JWT,
    /// so we build a fresh `GetRepoPolicies` with it instead
    /// of using the schema-level one (which may hold a
    /// placeholder token that production tachyon-api rejects).
    #[tracing::instrument(name = "library_repo_policies", skip(self, ctx))]
    async fn policies(&self, ctx: &Context<'_>) -> Result<Vec<RepoPolicy>> {
        tracing::info!("[Repo::policies] Called for repo_id: {}", self.id);

        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        // Build TRN for this repository
        let resource_trn = format!("trn:library:repo:{}", self.id);
        tracing::info!("[Repo::policies] Resource TRN: {}", resource_trn);

        // Use repository's organization_id as tenant_id
        // This is the operator ID that owns the repository
        let tenant_id = value_object::TenantId::new(&self.organization_id)
            .map_err(|e| {
                async_graphql::Error::new(format!(
                    "Invalid organization_id: {e}"
                ))
            })?;
        tracing::info!(
            "[Repo::policies] Tenant ID (from org_id): {}",
            tenant_id
        );

        // Use request-scoped AuthApp (carries caller's JWT) when
        // available; fall back to the schema-level one otherwise.
        let auth_app: Arc<dyn tachyon_sdk::auth::AuthApp> = ctx
            .data::<Arc<dyn tachyon_sdk::auth::AuthApp>>()
            .cloned()
            .unwrap_or_else(|_| {
                ctx.data::<Arc<SdkAuthApp>>()
                    .cloned()
                    .expect("SdkAuthApp must be in context")
            });

        crate::usecase::authorize_repo_policy_listing(
            auth_app.as_ref(),
            executor,
            multi_tenancy,
            crate::domain::RepoGrantTarget {
                organization_id: &tenant_id,
                repo_id: &self.id,
                org_grants_only: self.org_grants_only,
            },
            self.is_public,
        )
        .await
        .map_err(|e| e.extend())?;

        let get_repo_policies = crate::usecase::GetRepoPolicies::new(
            app.user_policy_mapping_repo.clone(),
            auth_app,
        );

        // Get policies using usecase
        let policy_infos = get_repo_policies
            .execute(usecase::GetRepoPoliciesInputData {
                executor,
                multi_tenancy,
                resource_trn: &resource_trn,
                tenant_id: &tenant_id,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to get repo policies: {:?}", e);
                e.extend()
            })?;

        // Convert to GraphQL model
        let policies: Vec<RepoPolicy> = policy_infos
            .into_iter()
            .map(|info| {
                let permission_source = match info.permission_source {
                    usecase::PermissionSource::Repo => {
                        PermissionSource::Repo
                    }
                    usecase::PermissionSource::Org => PermissionSource::Org,
                };
                RepoPolicy {
                    user_id: info.user_id,
                    role: info.role,
                    user: info.user.map(Into::into),
                    permission_source,
                }
            })
            .collect();

        Ok(policies)
    }

    /// Get members who have access to this repository
    ///
    /// Returns users with resource-based policies scoped to this repository,
    /// including org owners who have implicit owner access. Listed only to
    /// a member of the organization or a holder of a grant on the
    /// repository.
    #[tracing::instrument(name = "library_repo_members", skip(self, ctx))]
    async fn members(&self, ctx: &Context<'_>) -> Result<Vec<RepoMember>> {
        let executor = ctx.data::<tachyon_sdk::auth::Executor>()?;
        let multi_tenancy =
            ctx.data::<tachyon_sdk::auth::MultiTenancy>()?;
        let app = ctx.data::<Arc<LibraryApp>>()?;

        let resource_trn = format!("trn:library:repo:{}", self.id);
        // Members are granted in the tenant of the organization that owns
        // the repository, so that is where they are listed.
        let tenant_id = value_object::TenantId::new(&self.organization_id)
            .map_err(|e| {
                async_graphql::Error::new(format!(
                    "Invalid organization_id: {e}"
                ))
            })?;
        let scope = crate::usecase::authorization_scope_for_org(
            multi_tenancy,
            &tenant_id,
        )
        .map_err(|e| e.extend())?;

        // Use request-scoped AuthApp for the same reason as
        // policies() above.
        let auth_app: Arc<dyn tachyon_sdk::auth::AuthApp> = ctx
            .data::<Arc<dyn tachyon_sdk::auth::AuthApp>>()
            .cloned()
            .unwrap_or_else(|_| {
                ctx.data::<Arc<SdkAuthApp>>()
                    .cloned()
                    .expect("SdkAuthApp must be in context")
            });

        crate::usecase::authorize_repo_member_listing(
            auth_app.as_ref(),
            executor,
            multi_tenancy,
            crate::domain::RepoGrantTarget {
                organization_id: &tenant_id,
                repo_id: &self.id,
                org_grants_only: self.org_grants_only,
            },
        )
        .await
        .map_err(|e| e.extend())?;

        let get_repo_members = crate::usecase::GetRepoMembers::new(
            app.user_policy_mapping_repo.clone(),
            auth_app,
        );

        let member_infos = get_repo_members
            .execute(usecase::GetRepoMembersInputData {
                executor,
                multi_tenancy: &scope,
                resource_trn: &resource_trn,
                tenant_id: &tenant_id,
            })
            .await
            .map_err(|e| {
                tracing::error!("Failed to get repo members: {:?}", e);
                e.extend()
            })?;

        let members = member_infos
            .into_iter()
            .map(|info| {
                let permission_source = match info.permission_source {
                    usecase::PermissionSource::Repo => {
                        PermissionSource::Repo
                    }
                    usecase::PermissionSource::Org => PermissionSource::Org,
                };
                RepoMember {
                    user_id: info.user_id.to_string(),
                    policy_id: info.policy_id,
                    policy_name: info.policy_name,
                    resource_scope: info.resource_scope,
                    assigned_at: info.assigned_at,
                    user: info.user.map(Into::into),
                    permission_source,
                }
            })
            .collect();

        Ok(members)
    }
}

#[cfg(test)]
mod tenant_seed_candidate_tests {

    /// Regression guard for PLT-1692: Field / other platform tenants must appear
    /// in the onboarding wizard when they lack a Library organization.
    #[test]
    fn tenant_seed_candidates_does_not_filter_by_library_platform_id() {
        let source = include_str!("resolver.rs");
        let marker = "#[cfg(test)]";
        let impl_source = source.split(marker).next().unwrap_or(source);
        assert!(
            !impl_source.contains("if operator.platform_id != LIBRARY_TENANT.to_string()"),
            "tenant_seed_candidates must not skip tenants by Library platform_id"
        );
    }

    /// PLT-1734: org creation page lists every membership with import state.
    #[test]
    fn accessible_tenants_exposes_has_library_org_flag() {
        let source = include_str!("resolver.rs");
        assert!(source.contains("async fn accessible_tenants"));
        assert!(source.contains("has_library_org"));
        assert!(source.contains("can_import_to_library"));
        assert!(source.contains("get_caller_user"));
        assert!(source.contains("tenants.sort_by"));
    }

    /// Tachyon rejects a user listing whose operator scope differs from
    /// the tenant it asks about, and the request's scope is whatever
    /// operator the client app runs under. Listing with the request
    /// scope failed the organization members field outright; the staff
    /// counts go through `count_tenant_staff`, which builds the tenant
    /// scope itself.
    #[test]
    fn user_listings_are_scoped_to_the_tenant_they_ask_about() {
        let source = include_str!("resolver.rs");
        let impl_source =
            source.split("#[cfg(test)]").next().unwrap_or(source);
        let mut listings = 0;
        for listing in impl_source.split("find_users_by_tenant(").skip(1) {
            let call = listing.split(".await").next().unwrap_or(listing);
            assert!(
                call.contains("multi_tenancy: &tenant_scope"),
                "every user listing must be scoped to the tenant it asks about"
            );
            listings += 1;
        }
        assert_eq!(
            listings, 1,
            "the organization members field is expected to list users; \
             staff counts must go through count_tenant_staff instead"
        );
        assert_eq!(
            impl_source.matches("count_tenant_staff(").count(),
            2,
            "both staff counts are expected to use the scoped helper"
        );
    }

    /// Tachyon decides permissions by policy, and the `role` field on a
    /// user record does not carry that decision. Importing must ask the
    /// auth service for the action the seed performs.
    #[test]
    fn tenant_import_permission_is_evaluated_by_policy_not_by_role() {
        let source = include_str!("resolver.rs");
        let impl_source =
            source.split("#[cfg(test)]").next().unwrap_or(source);
        assert!(
            impl_source.contains("caller_can_seed_tenant"),
            "import permission must come from the policy evaluation helper"
        );
        assert!(
            !impl_source.contains("DefaultRole::Owner"),
            "import permission must not be decided by the user role field"
        );
    }
}

#[cfg(test)]
mod org_scope_tests {
    use super::org_scope;
    use crate::domain::{Organization, LIBRARY_TENANT};
    use tachyon_sdk::auth::MultiTenancyAction;
    use value_object::{PlatformId, TenantId};

    fn tenant() -> TenantId {
        "tn_01kshr165k3wwr8xyk0e6vy36c".parse().unwrap()
    }

    /// An organization imported from another platform must not send
    /// Library's platform: tachyon answers 403 for a mismatched
    /// x-platform-id, which hid the members of such organizations and
    /// denied their repositories.
    #[test]
    fn an_imported_organization_is_asked_about_on_its_own_platform() {
        let other: PlatformId =
            "tn_01hjryxysgey07h5jz5wagqj0m".parse().unwrap();
        let adopted = Organization::adopt(
            &tenant(),
            &value_object::Text::new("courseboard").unwrap(),
            &"courseboard".parse().unwrap(),
            &other,
        );

        let scope = org_scope(&adopted);
        assert_eq!(scope.platform_id(), None);
        assert_eq!(scope.get_operator_id().unwrap(), tenant());
    }

    /// An organization with no recorded platform keeps the Library
    /// scope it had before.
    #[test]
    fn an_unrecorded_organization_keeps_the_library_scope() {
        let unrecorded = Organization::reconstruct(
            &tenant(),
            &value_object::Text::new("old").unwrap(),
            &"old".parse().unwrap(),
            None,
            None,
            None,
            None,
        );

        let scope = org_scope(&unrecorded);
        assert_eq!(scope.platform_id(), Some(LIBRARY_TENANT.clone()));
        assert_eq!(scope.get_operator_id().unwrap(), tenant());
    }
}
