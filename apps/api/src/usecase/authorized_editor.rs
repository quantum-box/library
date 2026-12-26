use std::sync::Arc;

use tachyon_sdk::auth::{ExecutorAction, WorkloadIdentity};
use value_object::TenantId;

/// A caller whose edit in `tenant_id` the policy check has already allowed.
///
/// The versioned record writer refuses an executor that does not list the
/// record's tenant among its memberships. That list is not the authority on
/// who may edit: a connection signed in through an external client can carry
/// none at all, and an organization's policy can allow someone who is not a
/// member. Only build this after `library:UpdateRepo` was allowed in that
/// organization's own scope.
#[derive(Debug, Clone)]
pub(crate) struct AuthorizedEditor {
    id: String,
    tenant_id: TenantId,
    system_user: bool,
    user: bool,
    service_account: bool,
    none: bool,
    workload_identity: Option<Arc<WorkloadIdentity>>,
}

impl AuthorizedEditor {
    pub(crate) fn new(
        executor: &dyn ExecutorAction,
        tenant_id: &TenantId,
    ) -> Self {
        Self {
            id: executor.get_id().to_owned(),
            tenant_id: tenant_id.clone(),
            system_user: executor.is_system_user(),
            user: executor.is_user(),
            service_account: executor.is_service_account(),
            none: executor.is_none(),
            workload_identity: executor.workload_identity(),
        }
    }
}

impl ExecutorAction for AuthorizedEditor {
    fn get_id(&self) -> &str {
        &self.id
    }

    fn has_tenant_id(&self, tenant_id: &TenantId) -> bool {
        !self.none && &self.tenant_id == tenant_id
    }

    fn is_system_user(&self) -> bool {
        self.system_user
    }

    fn is_user(&self) -> bool {
        self.user
    }

    fn is_service_account(&self) -> bool {
        self.service_account
    }

    fn is_none(&self) -> bool {
        self.none
    }

    fn workload_identity(&self) -> Option<Arc<WorkloadIdentity>> {
        self.workload_identity.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tachyon_sdk::auth::Executor;

    #[test]
    fn an_editor_belongs_to_the_authorized_tenant_only() {
        let tenant = TenantId::default();
        let editor = AuthorizedEditor::new(&Executor::SystemUser, &tenant);
        assert!(editor.has_tenant_id(&tenant));
        assert!(!editor.has_tenant_id(&TenantId::default()));
    }

    #[test]
    fn an_anonymous_caller_stays_anonymous() {
        let tenant = TenantId::default();
        let editor = AuthorizedEditor::new(&Executor::None, &tenant);
        assert!(editor.is_none());
        assert!(!editor.has_tenant_id(&tenant));
    }
}
