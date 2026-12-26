use std::str::FromStr;
use std::sync::Mutex;

use tachyon_sdk::auth::{Executor, MockAuthApp, ServiceAccount, User};
use value_object::Text;

use super::*;
use crate::domain::Organization;

/// What happened upstream, in order. One log for both halves, because
/// the order between them is what the tests are about.
type Calls = Arc<Mutex<Vec<String>>>;

const OWN_ACCOUNT: &str = "sa_01own";

fn tenant() -> TenantId {
    "tn_01hjryxysgey07h5jz5wagqj0m".parse().unwrap()
}

#[derive(Debug)]
struct Org;

#[async_trait::async_trait]
impl GetOrganizationByUsernameQuery for Org {
    async fn execute(
        &self,
        _username: &Identifier,
    ) -> errors::Result<Option<Organization>> {
        Ok(Some(Organization::new(
            &tenant(),
            &Text::new("Acme").unwrap(),
            &Identifier::from_str("acme").unwrap(),
            None,
            None,
        )))
    }
}

struct Upstream {
    calls: Calls,
    fail: Option<&'static str>,
    connection: Option<String>,
    /// Name of the account the listed binding points at.
    account_name: Option<String>,
}

impl Upstream {
    fn new() -> Self {
        Self {
            calls: Calls::default(),
            fail: None,
            connection: None,
            account_name: None,
        }
    }

    fn failing(step: &'static str) -> Self {
        Self {
            fail: Some(step),
            ..Self::new()
        }
    }

    fn with_connection(name: &str) -> Self {
        Self {
            connection: Some(name.to_string()),
            account_name: Some(name.to_string()),
            ..Self::new()
        }
    }

    fn step(
        &self,
        name: &'static str,
    ) -> impl Fn() -> errors::Result<()> + Send + Sync + 'static {
        let calls = self.calls.clone();
        let fails = self.fail == Some(name);
        move || {
            calls.lock().unwrap().push(name.to_string());
            if fails {
                Err(errors::Error::forbidden(name))
            } else {
                Ok(())
            }
        }
    }

    fn build(&self) -> WorkloadConnections {
        let mut auth = MockAuthApp::new();
        let calls = self.calls.clone();
        let fail = self.fail;
        auth.expect_check_policy().returning(move |input| {
            calls.lock().unwrap().push(input.action.to_string());
            let denied = fail == Some("owner")
                && input.action == "library:ManageRepoPolicy";
            Box::pin(async move {
                if denied {
                    Err(errors::Error::forbidden("denied"))
                } else {
                    Ok(())
                }
            })
        });
        auth.expect_attach_user_policy()
            .returning(|_| Box::pin(async { Ok(()) }));
        let step = self.step("create account");
        auth.expect_create_service_account()
            .returning(move |input| {
                let result = step().map(|()| account(input.name));
                Box::pin(async move { result })
            });
        let step = self.step("grant role");
        auth.expect_attach_sa_policy().returning(move |_| {
            let result = step();
            Box::pin(async move { result })
        });
        let step = self.step("delete account");
        auth.expect_delete_service_account()
            .returning(move |input| {
                assert_eq!(input.service_account_id.as_str(), OWN_ACCOUNT);
                let result = step();
                Box::pin(async move { result })
            });
        let name = self.account_name.clone();
        auth.expect_find_all_service_accounts().returning(move |_| {
            let accounts = name.iter().map(|n| account(n)).collect();
            Box::pin(async move { Ok(accounts) })
        });

        let registry = FakeRegistry {
            bind: Box::new(self.step("bind")),
            trust: Box::new(self.step("trust")),
            revoke: Box::new(self.step("revoke")),
            delete_provider: Box::new(self.step("delete provider")),
            connection: self.connection.clone(),
        };

        WorkloadConnections::new(
            Arc::new(auth),
            Arc::new(registry),
            Arc::new(Org),
        )
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

type Step = Box<dyn Fn() -> errors::Result<()> + Send + Sync>;

/// Tachyon's registrations: the connection under test, next to one that
/// is not Library's.
struct FakeRegistry {
    bind: Step,
    trust: Step,
    revoke: Step,
    delete_provider: Step,
    connection: Option<String>,
}

impl std::fmt::Debug for FakeRegistry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FakeRegistry")
    }
}

#[async_trait::async_trait]
impl WorkloadIdentityRegistry for FakeRegistry {
    async fn bind(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
        app_id: &str,
        _service_account_id: &ServiceAccountId,
    ) -> errors::Result<WorkloadBinding> {
        (self.bind)().map(|()| bound(app_id))
    }

    async fn trust(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
        _app_id: &str,
        _trust: &WorkloadTrust,
    ) -> errors::Result<()> {
        (self.trust)()
    }

    async fn bindings(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadBinding>> {
        let other = WorkloadBinding {
            environment: "production".to_string(),
            ..bound("app_someone_elses")
        };
        Ok(self
            .connection
            .iter()
            .map(|name| bound(name))
            .chain([other])
            .collect())
    }

    async fn providers(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
    ) -> errors::Result<Vec<WorkloadTrustProvider>> {
        let provider = |id: &str, app_id: &str| WorkloadTrustProvider {
            id: id.to_string(),
            app_id: app_id.to_string(),
            environment: WORKLOAD_CONNECTION_ENVIRONMENT.to_string(),
            trust: trust(),
        };
        Ok([provider("wif_other", "app_someone_elses")]
            .into_iter()
            .chain(
                self.connection
                    .iter()
                    .map(|name| provider("wif_own", name)),
            )
            .collect())
    }

    async fn revoke(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
        _app_id: &str,
    ) -> errors::Result<()> {
        (self.revoke)()
    }

    async fn delete_provider(
        &self,
        _executor: &dyn ExecutorAction,
        _scope: &MultiTenancy,
        provider_id: &str,
    ) -> errors::Result<()> {
        assert_eq!(provider_id, "wif_own");
        (self.delete_provider)()
    }
}

fn account(name: &str) -> ServiceAccount {
    ServiceAccount {
        id: OWN_ACCOUNT.to_string().into(),
        tenant_id: tenant(),
        name: name.to_string(),
        created_at: Utc::now(),
    }
}

fn bound(app_id: &str) -> WorkloadBinding {
    WorkloadBinding {
        app_id: app_id.to_string(),
        environment: WORKLOAD_CONNECTION_ENVIRONMENT.to_string(),
        service_account_id: OWN_ACCOUNT.to_string().into(),
        enabled: true,
        created_at: Utc::now(),
    }
}

fn trust() -> WorkloadTrust {
    WorkloadTrust::github("acme/publisher", Some("main")).unwrap()
}

fn owner() -> Executor {
    let now = Utc::now();
    Executor::User(Box::new(User {
        id: tachyon_sdk::auth::UserId::new("us_01hs2yepy5hw4rz8pdq2wywnwt")
            .unwrap(),
        username: "owner".to_string(),
        tenants: vec![tenant()],
        email: None,
        name: None,
        email_verified: None,
        image: None,
        role: tachyon_sdk::auth::DefaultRole::Owner,
        metadata: None,
        created_at: now,
        updated_at: now,
    }))
}

macro_rules! as_owner {
    ($caller:ident) => {
        let executor = owner();
        let multi_tenancy = MultiTenancy::new(
            Some(crate::domain::LIBRARY_TENANT.clone()),
            Some(tenant()),
        );
        let org_name = Identifier::from_str("acme").unwrap();
        let $caller = WorkloadConnectionCaller {
            executor: &executor,
            multi_tenancy: &multi_tenancy,
            org_name: &org_name,
        };
    };
}

#[tokio::test]
async fn the_role_is_granted_only_once_everything_else_is_in_place() {
    as_owner!(caller);
    let upstream = Upstream::new();
    let connection = upstream
        .build()
        .create(caller, WorkloadConnectionRole::Reader, trust())
        .await
        .unwrap();

    assert_eq!(
        WorkloadConnectionRole::from_connection_name(&connection.id),
        Some(WorkloadConnectionRole::Reader)
    );
    assert_eq!(
        upstream.calls(),
        [
            "library:ManageRepoPolicy",
            "create account",
            "bind",
            "trust",
            "grant role"
        ]
    );
}

#[tokio::test]
async fn a_failed_registration_is_undone_and_reports_its_own_error() {
    for step in ["bind", "trust", "grant role"] {
        as_owner!(caller);
        let upstream = Upstream::failing(step);
        let error = upstream
            .build()
            .create(caller, WorkloadConnectionRole::Writer, trust())
            .await
            .unwrap_err();

        assert!(error.to_string().contains(step), "{step}: {error}");
        let calls = upstream.calls();
        assert!(
            calls.ends_with(&[
                step.to_string(),
                "revoke".to_string(),
                "delete account".to_string()
            ]),
            "{calls:?}"
        );
    }
}

#[tokio::test]
async fn only_an_owner_may_add_or_remove_a_connection() {
    as_owner!(caller);
    let name = WorkloadConnectionRole::Reader.new_connection_name();
    let upstream = Upstream {
        fail: Some("owner"),
        ..Upstream::with_connection(&name)
    };
    let connections = upstream.build();
    assert!(connections
        .create(caller, WorkloadConnectionRole::Reader, trust())
        .await
        .is_err());
    assert!(connections.remove(caller, &name).await.is_err());
    // Asked twice, and nothing was changed either time.
    assert_eq!(upstream.calls(), ["library:ManageRepoPolicy"; 2]);
}

#[tokio::test]
async fn listing_leaves_out_bindings_library_did_not_make() {
    as_owner!(caller);
    let name = WorkloadConnectionRole::Writer.new_connection_name();
    let upstream = Upstream::with_connection(&name);
    let listed = upstream.build().list(caller).await.unwrap();

    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, name);
    assert_eq!(listed[0].role, WorkloadConnectionRole::Writer);
    assert_eq!(
        listed[0].trust.as_ref().unwrap().github_repository(),
        Some("acme/publisher")
    );
    assert_eq!(upstream.calls(), ["library:ListApiKeys"]);
}

#[tokio::test]
async fn removing_stops_the_workload_before_deleting_its_account() {
    as_owner!(caller);
    let name = WorkloadConnectionRole::Reader.new_connection_name();
    let upstream = Upstream::with_connection(&name);
    upstream.build().remove(caller, &name).await.unwrap();

    assert_eq!(
        upstream.calls(),
        [
            "library:ManageRepoPolicy",
            "revoke",
            "delete account",
            "delete provider"
        ]
    );
}

#[tokio::test]
async fn a_removal_that_did_not_finish_is_reported() {
    as_owner!(caller);
    let name = WorkloadConnectionRole::Reader.new_connection_name();
    let upstream = Upstream {
        fail: Some("delete account"),
        ..Upstream::with_connection(&name)
    };
    assert!(upstream.build().remove(caller, &name).await.is_err());
    assert!(!upstream.calls().contains(&"delete provider".to_string()));
}

#[tokio::test]
async fn removing_never_touches_what_is_not_the_connections_own() {
    as_owner!(caller);
    let name = WorkloadConnectionRole::Reader.new_connection_name();
    // Re-pointed, outside Library, at an account with another name.
    let repointed = Upstream {
        account_name: Some("deploy-bot".to_string()),
        ..Upstream::with_connection(&name)
    };
    assert!(repointed.build().remove(caller, &name).await.is_err());
    assert_eq!(repointed.calls(), ["library:ManageRepoPolicy"]);

    let unknown = Upstream::with_connection(&name);
    let connections = unknown.build();
    let missing = WorkloadConnectionRole::Reader.new_connection_name();
    assert!(connections
        .remove(caller, "app_someone_elses")
        .await
        .is_err());
    assert!(connections.remove(caller, &missing).await.is_err());
    assert_eq!(unknown.calls(), ["library:ManageRepoPolicy"; 2]);
}

#[tokio::test]
async fn another_organizations_caller_changes_nothing() {
    let executor = owner();
    let multi_tenancy = MultiTenancy::new(
        None,
        Some("tn_01hy91qw3362djx6z9jerr34v4".parse().unwrap()),
    );
    let org_name = Identifier::from_str("acme").unwrap();
    let caller = WorkloadConnectionCaller {
        executor: &executor,
        multi_tenancy: &multi_tenancy,
        org_name: &org_name,
    };
    let name = WorkloadConnectionRole::Reader.new_connection_name();
    let upstream = Upstream::with_connection(&name);
    let connections = upstream.build();
    assert!(connections.list(caller).await.is_err());
    assert!(connections
        .create(caller, WorkloadConnectionRole::Reader, trust())
        .await
        .is_err());
    assert!(connections.remove(caller, &name).await.is_err());
    assert!(upstream.calls().is_empty());
}
