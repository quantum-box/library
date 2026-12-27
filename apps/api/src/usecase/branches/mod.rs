//! Private, repository-owned change proposals. Database IDs and record IDs
//! survive renames. Resolve every member with the caller's current grants.
mod compare;
mod edit;
mod types;

pub use types::*;

use super::{
    authorize_private_repo_read,
    computed_properties::readable_database_repo, parse_record_version,
    record_context::authorize_editor, ExternalSyncOutboxDispatch,
    GetOrganizationByUsernameQuery, GetRepoByUsernameQuery,
};
use crate::domain::{Repo, RepoBackendKind, VisibilityService};
use database_manager::{
    domain::{
        Data, DataId, DatabaseId, Property, PropertyId, PropertyType,
        PropertyValue, PropertyValueChange, RecordActor, RecordActorKind,
        RecordReference, RecordVersion,
    },
    usecase::{branches::*, FindAllPropertiesInputData},
};
use errors::{Error, Result};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use tachyon_sdk::auth::{AuthApp, ExecutorAction, MultiTenancyAction};

#[derive(Debug)]
pub struct Branches {
    orgs: Arc<dyn GetOrganizationByUsernameQuery>,
    repos: Arc<dyn GetRepoByUsernameQuery>,
    database: Arc<database_manager::App>,
    /// Set while the external sync engine is on. Merges then use the
    /// versioned writer, and this sends what that writer cannot record.
    external_outbox: Option<Arc<ExternalSyncOutboxDispatch>>,
}

pub struct Workspace<'a> {
    service: &'a Branches,
    auth: &'a dyn AuthApp,
    executor: &'a dyn ExecutorAction,
    tenancy: &'a dyn MultiTenancyAction,
    actor: RecordActor,
    root: Repo,
    scope: BranchScope,
}

impl Branches {
    pub fn new(
        orgs: Arc<dyn GetOrganizationByUsernameQuery>,
        repos: Arc<dyn GetRepoByUsernameQuery>,
        database: Arc<database_manager::App>,
        external_outbox: Option<Arc<ExternalSyncOutboxDispatch>>,
    ) -> Self {
        Self {
            orgs,
            repos,
            database,
            external_outbox,
        }
    }

    pub async fn open<'a>(
        &'a self,
        auth: &'a dyn AuthApp,
        executor: &'a dyn ExecutorAction,
        tenancy: &'a dyn MultiTenancyAction,
        org: &str,
        repo: &str,
    ) -> Result<Workspace<'a>> {
        if executor.is_none() {
            return Err(Error::unauthorized("branches require an editor"));
        }
        let tenant = self
            .orgs
            .execute(&org.parse()?)
            .await?
            .ok_or_else(|| Error::not_found("organization"))?;
        let root = self
            .repos
            .execute(tenant.username(), &repo.parse()?)
            .await?
            .ok_or_else(|| Error::not_found("repo"))?;
        let scope = BranchScope {
            tenant_id: tenant.id().clone(),
            database_id: root.first_database_id()?.clone(),
        };
        let kind = if executor.is_service_account() {
            RecordActorKind::ServiceAccount
        } else if executor.is_system_user() {
            RecordActorKind::System
        } else {
            RecordActorKind::User
        };
        let actor = RecordActor::new(kind, executor.get_id())?;
        let workspace = Workspace {
            service: self,
            auth,
            executor,
            tenancy,
            actor,
            root,
            scope,
        };
        workspace.authorize(&workspace.root).await?;
        Ok(workspace)
    }
}

impl Workspace<'_> {
    async fn authorize(&self, repo: &Repo) -> Result<()> {
        if repo.organization_id() != &self.scope.tenant_id
            || repo.backend().kind() != RepoBackendKind::Database
        {
            return Err(Error::not_found("database repository"));
        }
        authorize_editor(self.auth, self.executor, self.tenancy, repo)
            .await?;
        if VisibilityService::new().check_access(repo, self.executor)? {
            authorize_private_repo_read(
                self.auth,
                self.executor,
                self.tenancy,
                repo.organization_id(),
                repo.id().as_ref(),
            )
            .await?;
        }
        Ok(())
    }

    async fn member(&self, db: &DatabaseId) -> Result<Repo> {
        if db == &self.scope.database_id {
            return Ok(self.root.clone());
        }
        let repo = self
            .service
            .repos
            .find_by_database(&self.scope.tenant_id, db)
            .await?
            .ok_or_else(|| Error::not_found("branch repository"))?;
        if repo.first_database_id()? != db {
            return Err(Error::not_found("branch database"));
        }
        self.authorize(&repo).await?;
        Ok(repo)
    }

    async fn load(
        &self,
        id: &str,
    ) -> Result<(RecordBranch, BTreeMap<DatabaseId, Repo>)> {
        let branch = self
            .service
            .database
            .branches()
            .get(&self.scope, id)
            .await?;
        let mut members = BTreeMap::new();
        for target in branch.records.keys() {
            let db = target.database_id();
            if !members.contains_key(db) {
                members.insert(db.clone(), self.member(db).await?);
            }
        }
        Ok((branch, members))
    }

    async fn properties(&self, db: &DatabaseId) -> Result<Vec<Property>> {
        self.service
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: self.scope.tenant_id.clone(),
                database_id: db.clone(),
            })
            .await
    }

    async fn current(&self, target: &RecordReference) -> Result<Data> {
        self.service
            .database
            .get_data_usecase()
            .execute(&database_manager::GetDataInputData {
                executor: self.executor,
                multi_tenancy: self.tenancy,
                tenant_id: &self.scope.tenant_id,
                database_id: target.database_id(),
                data_id: target.data_id(),
            })
            .await
    }

    pub async fn list(&self, page: u32) -> Result<BranchPage> {
        const SIZE: u32 = 25;
        let offset = page
            .checked_sub(1)
            .and_then(|p| p.checked_mul(SIZE))
            .ok_or_else(|| Error::invalid("invalid page"))?;
        let rows = self
            .service
            .database
            .branches()
            .list(&self.scope, offset, SIZE + 1)
            .await?;
        let next_page = (rows.len() > SIZE as usize).then_some(page + 1);
        let mut items = Vec::new();
        let mut rights = BTreeMap::new();
        'row: for row in rows.into_iter().take(SIZE as usize) {
            for db in &row.databases {
                if !rights.contains_key(db) {
                    let allowed = match self.member(db).await {
                        Ok(_) => true,
                        Err(e) if e.is_forbidden() || e.is_not_found() => {
                            false
                        }
                        Err(e) => return Err(e),
                    };
                    rights.insert(db.clone(), allowed);
                }
                if !rights[db] {
                    continue 'row;
                }
            }
            items.push(BranchSummary::from_head(
                row.head,
                row.record_count,
                self.actor.id(),
            ));
        }
        Ok(BranchPage { items, next_page })
    }

    pub async fn detail(&self, id: &str) -> Result<BranchDetail> {
        let (branch, members) = self.load(id).await?;
        Ok(self.compare(branch, &members).await?.0)
    }

    pub async fn create(
        &self,
        input: CreateBranchRequest,
    ) -> Result<BranchDetail> {
        let first = match input.data_id {
            Some(data) => Some(
                self.pin(
                    RecordReference::new(
                        &self.scope.database_id,
                        &data.parse()?,
                    ),
                    input.base_version.as_deref(),
                )
                .await?,
            ),
            None if input.base_version.is_some() => {
                return Err(Error::invalid(
                    "base version requires a record",
                ))
            }
            None => None,
        };
        let id = format!("br_{}", uuid::Uuid::new_v4().simple());
        self.service
            .database
            .branches()
            .create(&self.scope, &id, &input.name, &self.actor, first)
            .await?;
        self.detail(&id).await
    }

    pub async fn act(
        &self,
        id: &str,
        input: BranchActionRequest,
    ) -> Result<BranchDetail> {
        let revision =
            parse_record_version(&input.expected_revision)?.get();
        let (branch, members) = self.load(id).await?;
        branch.head.check_revision(revision)?;
        if input.action != ProposalAction::Submit
            && (input.title.is_some() || input.description.is_some())
        {
            return Err(Error::invalid(
                "only submit accepts proposal details",
            ));
        }
        let message = optional_text(input.message, 10000)?;
        if message.is_some()
            && !matches!(
                input.action,
                ProposalAction::Approve
                    | ProposalAction::Comment
                    | ProposalAction::RequestChanges
            )
        {
            return Err(Error::invalid("unexpected review message"));
        }
        let action = match input.action {
            ProposalAction::Submit => BranchAction::Submit {
                title: required_text(input.title, 255)?,
                description: optional_text(input.description, 10000)?,
            },
            ProposalAction::Comment => {
                BranchAction::Comment(required_text(message, 10000)?)
            }
            ProposalAction::Approve => BranchAction::Approve(message),
            ProposalAction::RequestChanges => {
                BranchAction::RequestChanges(required_text(message, 10000)?)
            }
            ProposalAction::Merge => BranchAction::Merge {
                writes: vec![],
                versioned: self.service.external_outbox.is_some(),
            },
            ProposalAction::Close => BranchAction::Close,
        };
        branch.head.transition(self.actor.id(), &action)?;
        let mut action = action;
        let mut merged = Vec::new();
        if matches!(
            input.action,
            ProposalAction::Submit
                | ProposalAction::Approve
                | ProposalAction::Merge
        ) {
            let (view, planned) = self.compare(branch, &members).await?;
            if view.has_conflicts
                || !view.has_changes
                || planned.len() != view.records.len()
            {
                return Err(Error::conflict(
                    "review requires valid changes without conflicts",
                ));
            }
            if let BranchAction::Merge { writes, .. } = &mut action {
                merged = planned
                    .iter()
                    .filter(|write| write.changed())
                    .map(|write| write.draft.target.clone())
                    .collect();
                *writes = planned;
            }
        }
        self.service
            .database
            .branches()
            .apply(&self.scope, id, revision, &self.actor, action)
            .await?;
        for target in &merged {
            // The merge is committed. A failed send must not report it as
            // failed, exactly as for an ordinary save.
            if let Err(error) = self.send_merged(target).await {
                tracing::error!(
                    %error,
                    data_id = %target.data_id(),
                    "failed to send a merged record to its external source"
                );
            }
        }
        self.detail(id).await
    }

    async fn send_merged(&self, target: &RecordReference) -> Result<()> {
        let Some(outbox) = &self.service.external_outbox else {
            return Ok(());
        };
        let data = self.current(target).await?;
        let properties = self.properties(target.database_id()).await?;
        outbox
            .deliver_without_event(
                self.executor,
                self.tenancy,
                &data,
                &properties,
            )
            .await
    }
}

fn optional_text(
    value: Option<String>,
    max: usize,
) -> Result<Option<String>> {
    let value =
        value.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    if value.as_ref().is_some_and(|s| s.chars().count() > max) {
        return Err(Error::invalid("text is too long"));
    }
    Ok(value)
}

fn required_text(value: Option<String>, max: usize) -> Result<String> {
    optional_text(value, max)?.ok_or_else(|| Error::invalid("missing text"))
}
