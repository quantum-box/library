//! What a caller whose token does not carry a membership may still list.
//!
//! A token issued for a resource server carries only its client's tenant
//! (tachyon ADR-0104), so an MCP caller belongs, by the token alone, to
//! Library's platform and nothing else. Reading one repository already asks
//! tachyon, through delegated evaluation, whether the caller may read it;
//! these listings ask the same question, so a list shows exactly what a read
//! would allow.
use futures_util::{StreamExt, TryStreamExt};
use tachyon_sdk::auth::{
    AuthApp, CheckPolicyForResourceInput, CheckPolicyInput, ExecutorAction,
    MultiTenancyAction,
};
use value_object::TenantId;

use super::{LibraryOrg, OrgScopes};
use crate::domain::{Organization, OrganizationRepository, Repo};

/// How many organizations one listing asks tachyon about at a time.
const CONCURRENT_ORGANIZATIONS: usize = 8;

/// A refusal leaves the item out, and so does a caller tachyon does not
/// know in that tenant (delegated evaluation answers 404 rather than reveal
/// a membership). Anything else is a failure of the check.
fn admitted(result: errors::Result<()>) -> errors::Result<bool> {
    match result {
        Ok(()) => Ok(true),
        Err(errors::Error::Forbidden { .. })
        | Err(errors::Error::NotFound { .. }) => Ok(false),
        Err(error) => Err(error),
    }
}

async fn reads_every_private_repo(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    scope: &dyn MultiTenancyAction,
) -> errors::Result<bool> {
    admitted(
        auth.check_policy(&CheckPolicyInput {
            executor,
            multi_tenancy: scope,
            action: "library:ViewPrivateRepo",
        })
        .await,
    )
}

/// The private repositories among `repos` the caller may read, by the rule
/// `authorize_private_repo_read` applies to one: the organization-wide
/// `library:ViewPrivateRepo`, else `library:ViewRepo` on the repository.
pub async fn readable_private_repos(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    scope: &dyn MultiTenancyAction,
    repos: Vec<Repo>,
) -> errors::Result<Vec<Repo>> {
    let private: Vec<Repo> = repos
        .into_iter()
        .filter(|repo| !*repo.is_public())
        .collect();
    if private.is_empty() || executor.is_none() {
        return Ok(Vec::new());
    }
    filter_readable_repos(auth, executor, scope, private).await
}

/// A workload belongs to its service account's tenant, but its binding can
/// restrict repository reads further. Apply the same checks to metadata
/// that a direct read would make, preserving the query's ordering.
pub(super) async fn filter_workload_repos(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    scope: &dyn MultiTenancyAction,
    organization_id: &TenantId,
    repos: Vec<Repo>,
) -> errors::Result<Vec<Repo>> {
    let Some(identity) = executor.workload_identity() else {
        return Ok(repos);
    };
    if &identity.tenant_id != organization_id {
        return Err(errors::Error::forbidden("Workload tenant mismatch"));
    }
    let scope = super::authorization_scope_for_org(scope, organization_id)?;
    filter_readable_repos(auth, executor, &scope, repos).await
}

async fn filter_readable_repos(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    scope: &dyn MultiTenancyAction,
    repos: Vec<Repo>,
) -> errors::Result<Vec<Repo>> {
    if repos.iter().all(|repo| *repo.is_public())
        || reads_every_private_repo(auth, executor, scope).await?
    {
        return Ok(repos);
    }
    let mut visible = Vec::new();
    for repo in repos {
        if *repo.is_public() {
            visible.push(repo);
            continue;
        }
        let resource_trn = format!("trn:library:repo:{}", repo.id());
        if admitted(
            auth.check_policy_for_resource(&CheckPolicyForResourceInput {
                executor,
                multi_tenancy: scope,
                action: "library:ViewRepo",
                resource_trn: &resource_trn,
            })
            .await,
        )? {
            visible.push(repo);
        }
    }
    Ok(visible)
}

/// The repositories of an organization the caller sees: `visible`, as the
/// organization view gave them, and, for a user whose token does not make
/// them a member of `organization_id`, the private ones a read of each would
/// allow. The organization view shows such a caller public repositories
/// only, so every listing of an organization's repositories goes through
/// here to show what a read would allow. `load_all` is called only then.
pub async fn with_readable_private_repos<F, Fut>(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    scope: &dyn MultiTenancyAction,
    organization_id: &TenantId,
    mut visible: Vec<Repo>,
    load_all: F,
) -> errors::Result<Vec<Repo>>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = errors::Result<Vec<Repo>>>,
{
    if !executor.is_user() || executor.has_tenant_id(organization_id) {
        return Ok(visible);
    }
    visible.extend(
        readable_private_repos(auth, executor, scope, load_all().await?)
            .await?,
    );
    visible.sort_by(|a, b| a.username().value().cmp(b.username().value()));
    Ok(visible)
}

/// The Library organizations among `tenants` whose private repositories the
/// caller may read through delegated evaluation.
pub async fn organizations_reached(
    auth: &dyn AuthApp,
    org_scopes: &OrgScopes,
    organizations: &dyn OrganizationRepository,
    executor: &dyn ExecutorAction,
    tenants: impl IntoIterator<Item = TenantId>,
) -> errors::Result<Vec<Organization>> {
    // Each company costs a round trip or two to tachyon. The order given
    // is kept, and the first failure ends the listing.
    futures_util::stream::iter(tenants)
        .map(|tenant| async move {
            let Some(org) = organizations.get_by_id(&tenant).await? else {
                return Ok(None);
            };
            let scope: LibraryOrg = org_scopes.scope_for(&org).await;
            let reads =
                reads_every_private_repo(auth, executor, &scope).await?;
            Ok(reads.then_some(org))
        })
        .buffered(CONCURRENT_ORGANIZATIONS)
        .try_filter_map(|org| async move { Ok(org) })
        .try_collect()
        .await
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tachyon_sdk::auth::{
        test_helper::create_test_multi_tenancy, Executor, MockAuthApp,
    };
    use value_object::Text;

    use super::*;
    use crate::domain::{RepoId, LIBRARY_TENANT};
    use crate::sdk_auth::SdkAuthApp;

    const ORG: &str = "tn_01kshr165k3wwr8xyk0e6vy36c";

    fn repo(id: &str, username: &str, public: bool) -> Repo {
        Repo::create(
            &id.parse::<RepoId>().unwrap(),
            &ORG.parse().unwrap(),
            &"bernard-square".parse().unwrap(),
            &Text::new(username).unwrap(),
            &username.parse().unwrap(),
            &"us_01testcaller".parse().unwrap(),
            public,
            None,
            vec![],
            vec![],
        )
    }

    /// A caller whose token names Library's platform only.
    fn user() -> Executor {
        Executor::User(Box::new(tachyon_sdk::auth::User {
            id: "us_01hs2yepy5hw4rz8pdq2wywnwt".parse().unwrap(),
            username: "mcp-test-user".into(),
            tenants: vec![LIBRARY_TENANT.clone()],
            email: None,
            name: None,
            email_verified: None,
            image: None,
            role: tachyon_sdk::auth::DefaultRole::General,
            metadata: None,
            created_at: chrono::Utc::now(),
            updated_at: chrono::Utc::now(),
        }))
    }

    /// Answers the organization-wide check with `org_wide` and allows the
    /// per-repository check only for `allowed_repo`; records every check.
    fn auth(
        org_wide: errors::Result<()>,
        allowed_repo: &'static str,
        calls: Arc<Mutex<Vec<String>>>,
    ) -> MockAuthApp {
        let org_wide = Arc::new(Mutex::new(Some(org_wide)));
        let mut auth = MockAuthApp::new();
        let policy_calls = calls.clone();
        auth.expect_check_policy().returning(move |input| {
            policy_calls.lock().unwrap().push(input.action.to_string());
            let answer = match org_wide.lock().unwrap().as_ref().unwrap() {
                Ok(()) => Ok(()),
                Err(errors::Error::NotFound { .. }) => {
                    Err(errors::Error::not_found("user"))
                }
                Err(errors::Error::Forbidden { .. }) => {
                    Err(errors::Error::forbidden("denied"))
                }
                Err(_) => Err(errors::Error::service_unavailable("down")),
            };
            Box::pin(async move { answer })
        });
        auth.expect_check_policy_for_resource()
            .returning(move |input| {
                calls.lock().unwrap().push(input.resource_trn.to_string());
                let allowed = input.resource_trn
                    == format!("trn:library:repo:{allowed_repo}");
                Box::pin(async move {
                    if allowed {
                        Ok(())
                    } else {
                        Err(errors::Error::forbidden("denied"))
                    }
                })
            });
        auth
    }

    fn repos() -> Vec<Repo> {
        vec![
            repo("rp_01m5sp2x5bxpe0brn0ja2c2xwd", "recipes", false),
            repo("rp_01m7rvyh5wrdyp20mcjth2380v", "knowledge", false),
            repo("rp_01m7s5d3q8n2k4f6h8j0m2p4r6", "handbook", true),
        ]
    }

    fn names(repos: &[Repo]) -> Vec<String> {
        repos
            .iter()
            .map(|r| r.username().value().to_string())
            .collect()
    }

    #[tokio::test]
    async fn private_repos_follow_the_read_rule() {
        let scope = create_test_multi_tenancy();
        let executor = user();

        // Organization-wide access: every private repository, one check.
        let calls = Arc::new(Mutex::new(Vec::new()));
        let auth_app = auth(Ok(()), "", calls.clone());
        let listed =
            readable_private_repos(&auth_app, &executor, &scope, repos())
                .await
                .unwrap();
        assert_eq!(names(&listed), ["recipes", "knowledge"]);
        assert_eq!(calls.lock().unwrap().len(), 1);

        // Without it, only a repository granted on its own.
        let calls = Arc::new(Mutex::new(Vec::new()));
        let auth_app = auth(
            Err(errors::Error::forbidden("denied")),
            "rp_01m7rvyh5wrdyp20mcjth2380v",
            calls.clone(),
        );
        let listed =
            readable_private_repos(&auth_app, &executor, &scope, repos())
                .await
                .unwrap();
        assert_eq!(names(&listed), ["knowledge"]);

        // Not a member there: nothing private.
        let auth_app = auth(
            Err(errors::Error::not_found("user")),
            "",
            Arc::new(Mutex::new(Vec::new())),
        );
        let listed =
            readable_private_repos(&auth_app, &executor, &scope, repos())
                .await
                .unwrap();
        assert!(listed.is_empty());

        // A failing check is a failure, not an empty list.
        let auth_app = auth(
            Err(errors::Error::service_unavailable("down")),
            "",
            Arc::new(Mutex::new(Vec::new())),
        );
        assert!(readable_private_repos(
            &auth_app,
            &executor,
            &scope,
            repos()
        )
        .await
        .is_err());

        // An anonymous caller is never asked about.
        let calls = Arc::new(Mutex::new(Vec::new()));
        let auth_app = auth(Ok(()), "", calls.clone());
        let listed = readable_private_repos(
            &auth_app,
            &Executor::None,
            &scope,
            repos(),
        )
        .await
        .unwrap();
        assert!(listed.is_empty());
        assert!(calls.lock().unwrap().is_empty());
    }

    /// `get_org` and `list_repos` both list through here, so each caller
    /// below sees the same repositories from either tool.
    #[tokio::test]
    async fn organization_repos_follow_the_read_rule_for_each_caller() {
        let scope = create_test_multi_tenancy();
        let org: TenantId = ORG.parse().unwrap();
        // What the organization view shows a caller who is not a member.
        let public_only = || {
            repos()
                .into_iter()
                .filter(|repo| *repo.is_public())
                .collect::<Vec<_>>()
        };
        let loads = Arc::new(Mutex::new(0));
        let load_all = || {
            let loads = loads.clone();
            move || async move {
                *loads.lock().unwrap() += 1;
                Ok(repos())
            }
        };

        // A member, by the token's tenants: the organization view already
        // shows every repository, and nothing more is asked.
        let calls = Arc::new(Mutex::new(Vec::new()));
        let member = Executor::User(Box::new(tachyon_sdk::auth::User {
            tenants: vec![LIBRARY_TENANT.clone(), org.clone()],
            ..match user() {
                Executor::User(user) => *user,
                _ => unreachable!(),
            }
        }));
        let listed = with_readable_private_repos(
            &auth(Ok(()), "", calls.clone()),
            &member,
            &scope,
            &org,
            repos(),
            load_all(),
        )
        .await
        .unwrap();
        assert_eq!(names(&listed), ["recipes", "knowledge", "handbook"]);
        assert!(calls.lock().unwrap().is_empty());
        assert_eq!(*loads.lock().unwrap(), 0);

        // A member the token does not name (a Library MCP token): the
        // private repositories delegated evaluation lets them read.
        let listed = with_readable_private_repos(
            &auth(Ok(()), "", Arc::new(Mutex::new(Vec::new()))),
            &user(),
            &scope,
            &org,
            public_only(),
            load_all(),
        )
        .await
        .unwrap();
        assert_eq!(names(&listed), ["handbook", "knowledge", "recipes"]);
        assert_eq!(*loads.lock().unwrap(), 1);

        // Not a member: public repositories only.
        let listed = with_readable_private_repos(
            &auth(
                Err(errors::Error::not_found("user")),
                "",
                Arc::new(Mutex::new(Vec::new())),
            ),
            &user(),
            &scope,
            &org,
            public_only(),
            load_all(),
        )
        .await
        .unwrap();
        assert_eq!(names(&listed), ["handbook"]);

        // Anonymous: public repositories only, and nothing is asked.
        *loads.lock().unwrap() = 0;
        let calls = Arc::new(Mutex::new(Vec::new()));
        let listed = with_readable_private_repos(
            &auth(Ok(()), "", calls.clone()),
            &Executor::None,
            &scope,
            &org,
            public_only(),
            load_all(),
        )
        .await
        .unwrap();
        assert_eq!(names(&listed), ["handbook"]);
        assert!(calls.lock().unwrap().is_empty());
        assert_eq!(*loads.lock().unwrap(), 0);
    }

    #[derive(Debug)]
    struct Orgs(Vec<Organization>);

    #[async_trait::async_trait]
    impl OrganizationRepository for Orgs {
        async fn insert(&self, _: &Organization) -> errors::Result<()> {
            Ok(())
        }
        async fn update(&self, _: &Organization) -> errors::Result<()> {
            Ok(())
        }
        async fn get_by_id(
            &self,
            id: &TenantId,
        ) -> errors::Result<Option<Organization>> {
            Ok(self.0.iter().find(|org| org.id() == id).cloned())
        }
        async fn get_by_username(
            &self,
            _: &value_object::Identifier,
        ) -> errors::Result<Option<Organization>> {
            Ok(None)
        }
        async fn find_all(&self) -> errors::Result<Vec<Organization>> {
            Ok(self.0.clone())
        }
        async fn delete(&self, _: &TenantId) -> errors::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn only_reached_library_organizations_are_listed() {
        let org = Organization::new(
            &ORG.parse().unwrap(),
            &Text::new("Bernard Square").unwrap(),
            &"bernard-square".parse().unwrap(),
            None,
            None,
        );
        let organizations = Arc::new(Orgs(vec![org]));
        let scopes = OrgScopes::new(
            Arc::new(SdkAuthApp::new(
                "http://127.0.0.1:9",
                &LIBRARY_TENANT,
                "unused",
            )),
            organizations.clone(),
        );
        let executor = user();
        // The caller's tenants: the organization, and one with no Library
        // organization.
        let tenants = || {
            vec![
                ORG.parse::<TenantId>().unwrap(),
                "tn_01j702ts2yy0cemmb16s7sgyfp".parse().unwrap(),
            ]
        };

        let allowed = auth(Ok(()), "", Arc::new(Mutex::new(Vec::new())));
        let reached = organizations_reached(
            &allowed,
            &scopes,
            organizations.as_ref(),
            &executor,
            tenants(),
        )
        .await
        .unwrap();
        assert_eq!(reached.len(), 1);
        assert_eq!(reached[0].id().as_str(), ORG);

        let refused = auth(
            Err(errors::Error::forbidden("denied")),
            "",
            Arc::new(Mutex::new(Vec::new())),
        );
        let reached = organizations_reached(
            &refused,
            &scopes,
            organizations.as_ref(),
            &executor,
            tenants(),
        )
        .await
        .unwrap();
        assert!(reached.is_empty());
    }
}
