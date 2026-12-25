//! Resolve only the endpoints of typed Relation properties. The caller must
//! have access to both records, including when traversing a link in reverse.
use super::{
    computed_properties::readable_database_repo, GetRepoByUsernameQuery,
    ViewDataInputData,
};
use crate::domain::{Repo, RepoId};
use database_manager::{
    domain::{
        Data, DataId, DatabaseId, Property, PropertyData,
        PropertyDataValue, PropertyId, PropertyType, RecordReference,
        RecordVersion,
    },
    usecase::{
        branches::VersionProposal, ArchivedRecord, RecordContextQuery,
        VersionSummary,
    },
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use tachyon_sdk::auth::{
    AuthApp, CheckPolicyForResourceInput, ExecutorAction,
    MultiTenancyAction,
};
use utoipa::ToSchema;

pub struct VersionPage {
    pub current: VersionSummary,
    pub items: Vec<VersionSummary>,
    pub next_before: Option<RecordVersion>,
    pub proposals: BTreeMap<RecordVersion, ProposalLink>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProposalLink {
    pub repo: String,
    pub branch_id: String,
    pub title: String,
}

/// A record may be visible without its originating review. Only expose a
/// proposal if the caller can still open its root and every member.
pub(super) async fn visible_proposals(
    repos: &dyn GetRepoByUsernameQuery,
    auth: &dyn AuthApp,
    input: &ViewDataInputData<'_>,
    data: &Data,
    origins: BTreeMap<RecordVersion, VersionProposal>,
) -> BTreeMap<RecordVersion, ProposalLink> {
    // The record's own repository already passed the history check.
    let mut grants = BTreeMap::from([(
        data.database_id().clone(),
        Some(input.repo_username.to_string()),
    )]);
    let mut links = BTreeMap::new();
    'proposal: for (version, origin) in origins {
        for db in origin.databases {
            if !grants.contains_key(&db) {
                let repo = readable_database_repo(
                    repos,
                    auth,
                    input.executor,
                    input.multi_tenancy,
                    data.tenant_id(),
                    &db,
                )
                .await;
                let name = match repo {
                    Some(repo)
                        if authorize_history(auth, input, &repo)
                            .await
                            .is_ok() =>
                    {
                        Some(repo.username().to_string())
                    }
                    _ => None,
                };
                grants.insert(db.clone(), name);
            }
            if grants[&db].is_none() {
                continue 'proposal;
            }
        }
        if let Some(Some(repo)) = grants.get(&origin.root) {
            links.insert(
                version,
                ProposalLink {
                    repo: repo.clone(),
                    branch_id: origin.branch_id,
                    title: origin.title,
                },
            );
        }
    }
    links
}

/// Record writes only need to know whether the selected IDs all belong
/// to the target organization. A client need not receive a directory.
#[async_trait::async_trait]
pub trait RecordAuth: AuthApp {
    async fn contains_members(
        &self,
        input: &tachyon_sdk::auth::FindUsersByTenantInput<'_>,
        requested: &BTreeSet<&value_object::UserId>,
    ) -> errors::Result<bool>;
}

/// Use the caller's normal directory access for forwardable credentials.
pub(crate) async fn directory_contains(
    auth: &dyn AuthApp,
    input: &tachyon_sdk::auth::FindUsersByTenantInput<'_>,
    requested: &BTreeSet<&value_object::UserId>,
) -> errors::Result<bool> {
    let users = auth.find_users_by_tenant(input).await?;
    let members =
        users.iter().map(|user| user.id()).collect::<BTreeSet<_>>();
    Ok(requested.is_subset(&members))
}

/// Unsets and unrelated edits must remain possible even after somebody
/// has left the organization.
pub(super) async fn authorize_members(
    auth: &dyn RecordAuth,
    executor: &dyn ExecutorAction,
    org: &crate::domain::Organization,
    changes: &[database_manager::PropertyDataInputData],
) -> errors::Result<()> {
    let requested = changes
        .iter()
        .filter_map(|change| match &change.value {
            database_manager::domain::PropertyValueCommand::Member(id) => {
                Some(id)
            }
            _ => None,
        })
        .collect::<BTreeSet<_>>();
    if requested.is_empty() {
        return Ok(());
    }
    let scope = super::LibraryOrg::for_member_listing(org);
    let input = tachyon_sdk::auth::FindUsersByTenantInput {
        executor,
        multi_tenancy: &scope,
        tenant_id: org.id(),
    };
    if !auth.contains_members(&input, &requested).await? {
        return Err(errors::Error::invalid(
            "user is not a member of this organization",
        ));
    }
    Ok(())
}

/// Recheck an external target on writes: the editor or the target's
/// visibility may have changed since this Relation was defined. Removing
/// a reference must remain possible after losing access to the other side.
pub(super) async fn authorize_links(
    repos: &dyn GetRepoByUsernameQuery,
    auth: &dyn AuthApp,
    actor: (&dyn ExecutorAction, &dyn MultiTenancyAction),
    properties: &[Property],
    changes: &[database_manager::PropertyDataInputData],
) -> errors::Result<()> {
    let mut checked = BTreeSet::new();
    for change in changes {
        let database_manager::domain::PropertyValueCommand::Relation(ids) =
            &change.value
        else {
            continue;
        };
        if ids.is_empty() {
            continue;
        }
        let property = properties
            .iter()
            .find(|p| p.id() == &change.property_id)
            .ok_or_else(|| errors::Error::not_found("property"))?;
        let PropertyType::Relation(config) = property.property_type()
        else {
            return Err(errors::Error::invalid(
                "expected a Relation property",
            ));
        };
        if &config.database_id == property.database_id()
            || !checked.insert(&config.database_id)
        {
            continue;
        }
        if readable_database_repo(
            repos,
            auth,
            actor.0,
            actor.1,
            property.tenant_id(),
            &config.database_id,
        )
        .await
        .is_none()
        {
            return Err(errors::Error::not_found("relation target"));
        }
    }
    Ok(())
}

#[derive(Debug)]
pub struct HistoryScope {
    pub repo_id: RepoId,
    pub data: Data,
    pub properties: Vec<Property>,
}

#[derive(Debug)]
pub struct VersionComparison {
    pub(crate) scope: HistoryScope,
    pub(crate) archived: ArchivedRecord,
    pub(crate) relation_names: BTreeMap<String, BTreeMap<String, String>>,
    pub(crate) compatible: bool,
}

/// Display names are resolved with today's permissions. Never copy another
/// repository's content into a record's permanent history. Restoring a link
/// requires a readable, existing target, even if it existed at edit time.
pub(super) async fn compare_version(
    query: &dyn RecordContextQuery,
    repos: &dyn GetRepoByUsernameQuery,
    auth: &dyn AuthApp,
    input: &ViewDataInputData<'_>,
    scope: HistoryScope,
    version: RecordVersion,
    versioned_record_mutation: bool,
) -> errors::Result<VersionComparison> {
    let data = &scope.data;
    let tenant = data.tenant_id();
    let archived = query
        .archived_record(
            tenant,
            &RecordReference::new(data.database_id(), data.id()),
            version,
        )
        .await?;
    let mut compatible = super::restore_changes(
        &archived,
        data,
        &scope.properties,
        versioned_record_mutation,
    )
    .is_ok();
    let mut targets = BTreeMap::<DatabaseId, BTreeSet<DataId>>::new();
    let mut required = BTreeSet::new();
    for property in &scope.properties {
        let PropertyType::Relation(config) = property.property_type()
        else {
            continue;
        };
        let Some(old) = archived.properties.get(property.id()) else {
            continue;
        };
        let current = data
            .get_property_data(property.id())
            .and_then(|v| v.value());
        if let Some(PropertyDataValue::Relation(db, ids)) = current {
            if db == &config.database_id {
                targets
                    .entry(db.clone())
                    .or_default()
                    .extend(ids.iter().cloned());
            }
        }
        let Some(value) = old.value.as_ref() else {
            continue;
        };
        let Ok(previous) =
            PropertyData::from_envelope(property, value.clone())
        else {
            continue;
        };
        if let Some(PropertyDataValue::Relation(db, ids)) = previous.value()
        {
            if db != &config.database_id {
                compatible = false;
                continue;
            }
            targets
                .entry(db.clone())
                .or_default()
                .extend(ids.iter().cloned());
            if previous.value() != current {
                required
                    .extend(ids.iter().map(|id| (db.clone(), id.clone())));
            }
        }
    }
    let mut relation_names = BTreeMap::new();
    for (db, ids) in targets {
        if ids.is_empty()
            || readable_database_repo(
                repos,
                auth,
                input.executor,
                input.multi_tenancy,
                tenant,
                &db,
            )
            .await
            .is_none()
        {
            continue;
        }
        let mut names = BTreeMap::new();
        let ids = ids.into_iter().collect::<Vec<_>>();
        for chunk in ids.chunks(256) {
            for record in query.related_records(tenant, &db, chunk).await? {
                required.remove(&(db.clone(), record.id.clone()));
                names.insert(record.id.to_string(), record.name);
            }
        }
        relation_names.insert(db.to_string(), names);
    }
    Ok(VersionComparison {
        scope,
        archived,
        relation_names,
        compatible: compatible && required.is_empty(),
    })
}

/// Publishing a record is not consent to publish everything ever edited out
/// of it. Use the caller's own credential, even on a public repository.
pub(super) async fn authorize_history(
    auth: &dyn AuthApp,
    input: &ViewDataInputData<'_>,
    repo: &Repo,
) -> errors::Result<()> {
    authorize_editor(auth, input.executor, input.multi_tenancy, repo).await
}

pub(super) async fn authorize_editor(
    auth: &dyn AuthApp,
    executor: &dyn ExecutorAction,
    tenancy: &dyn MultiTenancyAction,
    repo: &Repo,
) -> errors::Result<()> {
    if executor.is_none() {
        return Err(errors::Error::unauthorized(
            "an authenticated editor is required",
        ));
    }
    let scope = super::authorization_scope_for_org(
        tenancy,
        repo.organization_id(),
    )?;
    auth.check_policy_for_resource(&CheckPolicyForResourceInput {
        executor,
        multi_tenancy: &scope,
        action: "library:UpdateRepo",
        resource_trn: &format!("trn:library:repo:{}", repo.id()),
    })
    .await
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Relations {
    pub record_version: String,
    pub items: Vec<RecordLink>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecordLink {
    pub incoming: bool,
    pub property_id: String,
    pub property_label: String,
    pub database_id: String,
    pub repo: String,
    pub repo_name: String,
    pub data_id: String,
    /// Unresolved outgoing links retain their stable ID, never a stale name.
    pub name: Option<String>,
    pub record_version: Option<String>,
    /// Present only when the caller asked for details.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<LinkDetails>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkDetails {
    pub status: Option<LinkStatus>,
    pub parent: Option<LinkRef>,
    pub blocked_by: Vec<LinkRef>,
    /// Set on an incoming link whose property expresses a dependency.
    pub dependency: Option<LinkDependency>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct LinkStatus {
    pub key: String,
    pub name: String,
    /// Position among the property's options, for a stable color.
    pub index: usize,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkRef {
    pub data_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum LinkDependency {
    BlockedBy,
    Blocks,
}

const PAGE_SIZE: usize = 100;

struct Cursor {
    incoming: bool,
    database: DatabaseId,
    property: PropertyId,
    record: DataId,
}

impl Cursor {
    fn parse(value: &str) -> errors::Result<Self> {
        let parts = value.split('.').collect::<Vec<_>>();
        let [direction @ ("in" | "out"), db, property, record] =
            parts.as_slice()
        else {
            return Err(errors::Error::invalid("invalid relation cursor"));
        };
        Ok(Self {
            incoming: *direction == "in",
            database: db.parse()?,
            property: property.parse()?,
            record: record.parse()?,
        })
    }
}

impl RecordLink {
    fn cursor(&self) -> String {
        let direction = if self.incoming { "in" } else { "out" };
        format!(
            "{direction}.{}.{}.{}",
            self.database_id, self.property_id, self.data_id
        )
    }
}

/// Order by direction, Database, Property and related record. The cursor
/// identifies an edge, not just a record: two different properties may point
/// at the same record and both links matter.
pub(super) async fn relations(
    query: &dyn RecordContextQuery,
    repos: &dyn GetRepoByUsernameQuery,
    auth: &dyn AuthApp,
    input: &ViewDataInputData<'_>,
    data: &Data,
    properties: &[Property],
    cursor: Option<&str>,
) -> errors::Result<Relations> {
    let cursor = cursor.map(Cursor::parse).transpose()?;
    let tenant = data.tenant_id();
    let target = RecordReference::new(data.database_id(), data.id());
    let mut items = Vec::new();
    let mut resolved = BTreeMap::new();
    if cursor.as_ref().is_none_or(|c| c.incoming) {
        for db in query.source_databases(tenant, data.database_id()).await?
        {
            if cursor.as_ref().is_some_and(|c| db < c.database) {
                continue;
            }
            let repo = readable_database_repo(
                repos,
                auth,
                input.executor,
                input.multi_tenancy,
                tenant,
                &db,
            )
            .await;
            let Some(repo) = resolved.entry(db.clone()).or_insert(repo)
            else {
                continue;
            };
            let after = cursor
                .as_ref()
                .filter(|c| db == c.database)
                .map(|c| (&c.property, &c.record));
            let remaining = PAGE_SIZE + 1 - items.len();
            for link in query
                .backlinks(tenant, &db, &target, after, remaining as u32)
                .await?
            {
                items.push(RecordLink {
                    incoming: true,
                    property_id: link.property_id.to_string(),
                    property_label: link.label,
                    database_id: db.to_string(),
                    repo: repo.username().to_string(),
                    repo_name: repo.name().to_string(),
                    data_id: link.source.id.to_string(),
                    name: Some(link.source.name),
                    record_version: Some(link.source.version.to_string()),
                    details: None,
                });
            }
            if items.len() > PAGE_SIZE {
                break;
            }
        }
    }
    let mut outgoing = BTreeMap::<_, BTreeMap<_, _>>::new();
    for property in properties {
        let PropertyType::Relation(relation) = property.property_type()
        else {
            continue;
        };
        let Some(PropertyDataValue::Relation(db, ids)) = data
            .get_property_data(property.id())
            .and_then(|v| v.value())
        else {
            continue;
        };
        if db != &relation.database_id {
            continue;
        }
        for id in ids {
            if cursor.as_ref().is_some_and(|c| {
                !c.incoming
                    && (db, property.id(), id)
                        <= (&c.database, &c.property, &c.record)
            }) {
                continue;
            }
            outgoing
                .entry(db)
                .or_default()
                .insert((property.id(), id), property.display_name());
        }
    }
    for (db, edges) in outgoing {
        if items.len() > PAGE_SIZE {
            break;
        }
        if !resolved.contains_key(db) {
            resolved.insert(
                db.clone(),
                readable_database_repo(
                    repos,
                    auth,
                    input.executor,
                    input.multi_tenancy,
                    tenant,
                    db,
                )
                .await,
            );
        }
        let Some(Some(repo)) = resolved.get(db) else {
            continue;
        };
        let page = edges
            .into_iter()
            .take(PAGE_SIZE + 1 - items.len())
            .collect::<Vec<_>>();
        let ids = page
            .iter()
            .map(|((_, id), _)| (*id).clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let records = query
            .related_records(tenant, db, &ids)
            .await?
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect::<BTreeMap<_, _>>();
        for ((property, id), label) in page {
            let related = records.get(id);
            items.push(RecordLink {
                incoming: false,
                property_id: property.to_string(),
                property_label: label.clone(),
                database_id: db.to_string(),
                repo: repo.username().to_string(),
                repo_name: repo.name().to_string(),
                data_id: id.to_string(),
                name: related.map(|r| r.name.clone()),
                record_version: related.map(|r| r.version.to_string()),
                details: None,
            });
        }
    }
    let next_cursor =
        (items.len() > PAGE_SIZE).then(|| items[PAGE_SIZE - 1].cursor());
    items.truncate(PAGE_SIZE);
    Ok(Relations {
        record_version: data.record_version().to_string(),
        items,
        next_cursor,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use database_manager::{
        domain::{
            PropertyData, PropertyValueCommand, RecordVersion, TypeRelation,
        },
        usecase::{
            ArchivedRecord, Backlink, RelatedRecord, VersionSummary,
        },
    };
    use tachyon_sdk::auth::{
        test_helper::{
            create_test_executor, create_test_multi_tenancy, TEST_TENANT_ID,
        },
        Executor, MockAuthApp,
    };
    use value_object::{Identifier, TenantId};

    #[derive(Debug)]
    struct Directory {
        visible: Repo,
        hidden: Repo,
    }

    fn repo(database: &DatabaseId, public: bool) -> Repo {
        Repo::new(
            &RepoId::default(),
            &TenantId::new(TEST_TENANT_ID).unwrap(),
            &"org".parse().unwrap(),
            &"docs".parse().unwrap(),
            &"docs".parse().unwrap(),
            public,
            None,
            vec![database.clone()],
            vec![],
        )
    }

    #[async_trait::async_trait]
    impl GetRepoByUsernameQuery for Directory {
        async fn execute(
            &self,
            _: &Identifier,
            _: &Identifier,
        ) -> errors::Result<Option<Repo>> {
            unreachable!()
        }

        async fn find_by_database(
            &self,
            tenant: &TenantId,
            database: &DatabaseId,
        ) -> errors::Result<Option<Repo>> {
            Ok([&self.visible, &self.hidden]
                .into_iter()
                .find(|r| {
                    r.organization_id() == tenant
                        && r.first_database_id().ok() == Some(database)
                })
                .cloned())
        }
    }

    #[async_trait::async_trait]
    impl RecordContextQuery for Directory {
        async fn versions(
            &self,
            _: &TenantId,
            _: &RecordReference,
            _: RecordVersion,
            _: u32,
        ) -> errors::Result<Vec<VersionSummary>> {
            unreachable!()
        }
        async fn archived_record(
            &self,
            _: &TenantId,
            _: &RecordReference,
            _: RecordVersion,
        ) -> errors::Result<ArchivedRecord> {
            unreachable!()
        }
        async fn source_databases(
            &self,
            _: &TenantId,
            _: &DatabaseId,
        ) -> errors::Result<Vec<DatabaseId>> {
            Ok(vec![self.hidden.first_database_id()?.clone()])
        }
        async fn backlinks(
            &self,
            _: &TenantId,
            _: &DatabaseId,
            _: &RecordReference,
            _: Option<(&PropertyId, &DataId)>,
            _: u32,
        ) -> errors::Result<Vec<Backlink>> {
            panic!("a denied repository must be excluded before reading any source records")
        }
        async fn related_records(
            &self,
            _: &TenantId,
            db: &DatabaseId,
            ids: &[DataId],
        ) -> errors::Result<Vec<RelatedRecord>> {
            assert_eq!(db, self.visible.first_database_id()?);
            Ok(ids
                .iter()
                .map(|id| RelatedRecord {
                    id: id.clone(),
                    name: "visible".into(),
                    version: RecordVersion::INITIAL,
                })
                .collect())
        }
    }

    #[tokio::test]
    async fn public_read_never_implies_history_access() {
        let mut auth = MockAuthApp::new();
        let repo = repo(&DatabaseId::default(), true);
        let tenancy = create_test_multi_tenancy();
        let mut input = ViewDataInputData {
            executor: &Executor::None,
            multi_tenancy: &tenancy,
            org_username: "org".into(),
            repo_username: "docs".into(),
            data_id: "d".into(),
        };
        assert!(authorize_history(&auth, &input, &repo).await.is_err());
        let executor = create_test_executor();
        input.executor = &executor;
        let resource = format!("trn:library:repo:{}", repo.id());
        auth.expect_check_policy_for_resource().times(1).returning(
            move |check| {
                assert_eq!(check.resource_trn, resource);
                assert_eq!(check.action, "library:UpdateRepo");
                Box::pin(async {
                    Err(errors::Error::permission_denied("reader"))
                })
            },
        );
        assert!(authorize_history(&auth, &input, &repo).await.is_err());
    }

    #[tokio::test]
    async fn a_legacy_database_mapping_does_not_expose_a_file_repo() {
        let db = DatabaseId::default();
        let directory = Directory {
            visible: repo(&db, true).with_backend(
                crate::domain::RepoBackend::CloudflareArtifacts,
            ),
            hidden: repo(&DatabaseId::default(), false),
        };
        let auth = MockAuthApp::new();
        assert!(readable_database_repo(
            &directory,
            &auth,
            &Executor::None,
            &create_test_multi_tenancy(),
            directory.visible.organization_id(),
            &db,
        )
        .await
        .is_none());
    }

    #[async_trait::async_trait]
    impl RecordAuth for MockAuthApp {
        async fn contains_members(
            &self,
            input: &tachyon_sdk::auth::FindUsersByTenantInput<'_>,
            requested: &BTreeSet<&value_object::UserId>,
        ) -> errors::Result<bool> {
            directory_contains(self, input, requested).await
        }
    }

    #[tokio::test]
    async fn member_values_must_belong_to_the_target_organization(
    ) -> anyhow::Result<()> {
        let tenant: TenantId = TEST_TENANT_ID.parse()?;
        let org = crate::domain::Organization::new(
            &tenant,
            &"Acme".parse()?,
            &"acme".parse()?,
            None,
            None,
        );
        let caller = create_test_executor();
        let mut auth = MockAuthApp::new();
        auth.expect_find_users_by_tenant()
            .times(2)
            .withf(|input| {
                input.tenant_id.as_str() == TEST_TENANT_ID
                    && input.multi_tenancy.operator_id().as_ref()
                        == Some(input.tenant_id)
            })
            .returning(|_| {
                let now = Utc::now();
                let member = tachyon_sdk::auth::User {
                    id: "us_alice".parse().unwrap(),
                    username: "alice".into(),
                    tenants: vec![TEST_TENANT_ID.parse().unwrap()],
                    email: None,
                    name: None,
                    image: None,
                    email_verified: None,
                    role: tachyon_sdk::auth::DefaultRole::General,
                    metadata: None,
                    created_at: now,
                    updated_at: now,
                };
                Box::pin(async move { Ok(vec![member]) })
            });
        let change = |value| database_manager::PropertyDataInputData {
            property_id: PropertyId::default(),
            value,
        };
        let member = || {
            change(PropertyValueCommand::Member(
                "us_alice".parse().unwrap(),
            ))
        };
        authorize_members(&auth, &caller, &org, &[member(), member()])
            .await?;
        let outside =
            change(PropertyValueCommand::Member("us_outside".parse()?));
        assert!(authorize_members(
            &auth,
            &caller,
            &org,
            &[member(), outside]
        )
        .await
        .is_err());
        // No directory access is needed to clear a departed assignee or edit an unrelated field.
        authorize_members(
            &auth,
            &caller,
            &org,
            &[
                change(PropertyValueCommand::Clear),
                change(PropertyValueCommand::String("notes".to_owned())),
            ],
        )
        .await?;
        Ok(())
    }

    #[tokio::test]
    async fn editors_cannot_create_links_to_hidden_records_but_can_remove_them(
    ) -> anyhow::Result<()> {
        let visible = DatabaseId::default();
        let hidden = DatabaseId::default();
        let directory = Directory {
            visible: repo(&visible, true),
            hidden: repo(&hidden, false),
        };
        let tenancy = create_test_multi_tenancy();
        let executor = create_test_executor();
        let mut auth = MockAuthApp::new();
        auth.expect_check_policy_for_resource()
            .times(1)
            .returning(|_| {
                Box::pin(async {
                    Err(errors::Error::permission_denied("denied"))
                })
            });
        auth.expect_check_policy().times(1).returning(|_| {
            Box::pin(async {
                Err(errors::Error::permission_denied("denied"))
            })
        });
        let field = Property::new(
            &PropertyId::default(),
            directory.visible.organization_id(),
            &visible,
            "owner",
            &PropertyType::Relation(TypeRelation::new(hidden)),
            false,
            0,
        );
        for (ids, allowed) in
            [(vec![DataId::default()], false), (vec![], true)]
        {
            let change = database_manager::PropertyDataInputData {
                property_id: field.id().clone(),
                value: PropertyValueCommand::Relation(ids),
            };
            let result = authorize_links(
                &directory,
                &auth,
                (&executor, &tenancy),
                std::slice::from_ref(&field),
                &[change],
            )
            .await;
            assert_eq!(result.is_ok(), allowed);
        }
        Ok(())
    }

    #[tokio::test]
    async fn traversal_filters_before_lookup_and_paginates_distinct_edges(
    ) -> anyhow::Result<()> {
        let visible = DatabaseId::default();
        let hidden = DatabaseId::default();
        let directory = Directory {
            visible: repo(&visible, true),
            hidden: repo(&hidden, false),
        };
        let tenant = directory.visible.organization_id();
        let tenancy = create_test_multi_tenancy();
        let auth = MockAuthApp::new();
        let input = ViewDataInputData {
            executor: &Executor::None,
            multi_tenancy: &tenancy,
            org_username: "org".into(),
            repo_username: "docs".into(),
            data_id: "d".into(),
        };
        let references = (0..PAGE_SIZE)
            .map(|_| DataId::default())
            .collect::<Vec<_>>();
        let mut fields = vec![];
        let mut values = vec![];
        for (field, name, db, ids) in [
            (0, "restricted", &hidden, vec![DataId::default()]),
            (1, "related", &visible, references.clone()),
            (2, "owner", &visible, vec![references[0].clone()]),
        ] {
            let property = Property::new(
                &PropertyId::default(),
                tenant,
                &visible,
                name,
                &PropertyType::Relation(TypeRelation::new(db.clone())),
                false,
                field,
            );
            values.push(PropertyData::from_command(
                &property,
                PropertyValueCommand::Relation(ids),
            )?);
            fields.push(property);
        }
        let data = Data::new(
            &DataId::default(),
            tenant,
            &visible,
            "root",
            values,
            Utc::now(),
            Utc::now(),
        )?;
        let first = relations(
            &directory, &directory, &auth, &input, &data, &fields, None,
        )
        .await?;
        assert_eq!(first.items.len(), PAGE_SIZE);
        let cursor = first.next_cursor.as_deref().unwrap();
        let last = relations(
            &directory,
            &directory,
            &auth,
            &input,
            &data,
            &fields,
            Some(cursor),
        )
        .await?;
        assert_eq!(last.items.len(), 1);
        assert!(last.next_cursor.is_none());
        let edges = first
            .items
            .iter()
            .chain(&last.items)
            .map(|edge| {
                assert_eq!(edge.database_id, visible.as_str());
                assert_eq!(edge.name.as_deref(), Some("visible"));
                edge.cursor()
            })
            .collect::<BTreeSet<_>>();
        assert_eq!(edges.len(), PAGE_SIZE + 1);
        for bad in
            ["", "out.db.p.d", "in.0", "unknown.a.b.c", "out.a.b.c.d"]
        {
            assert!(Cursor::parse(bad).is_err());
        }
        Ok(())
    }
}
