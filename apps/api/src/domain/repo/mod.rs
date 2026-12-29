mod policy;
mod role;
mod source;
mod visibility;

use derive_getters::Getters;
#[allow(unused_imports)]
pub use policy::*;
pub use role::*;
pub use source::*;
use tachyon_sdk::auth::UserId;
pub use visibility::*;

use database_manager::domain::{DatabaseId, PropertyId};
use util::macros::*;
use value_object::{Identifier, LongText, OperatorId, TenantId, Text};

def_id!(RepoId, "rp_");

// TODO: add English comment
#[async_trait::async_trait]
pub trait RepoRepository:
    std::marker::Send + Sync + std::fmt::Debug
{
    // TODO: add English comment
    async fn save(&self, entity: &Repo) -> errors::Result<()>;

    /// Save an explicitly changed navigation setting together with repo metadata.
    async fn save_with_public_docs_navigation(
        &self,
        entity: &Repo,
    ) -> errors::Result<()>;

    /// Update the shared page order without rewriting repository metadata.
    async fn update_sidebar_page_order(
        &self,
        org_id: &TenantId,
        id: &RepoId,
        order: &str,
    ) -> errors::Result<()>;

    #[allow(dead_code)]
    async fn get_by_id(
        &self,
        tenant_id: &TenantId,
        id: &RepoId,
    ) -> errors::Result<Option<Repo>>;

    async fn find_all(
        &self,
        org_id: &TenantId,
    ) -> errors::Result<Vec<Repo>>;

    async fn delete(
        &self,
        tenant_id: &TenantId,
        id: &RepoId,
    ) -> errors::Result<()>;
}

#[derive(Debug, Clone, Getters)]
pub struct Repo {
    id: RepoId,
    organization_id: OperatorId,
    org_username: Identifier,
    name: Text,
    username: Identifier,
    is_public: bool,
    description: Option<LongText>,
    databases: Vec<DatabaseId>,
    tags: Vec<Text>,
    backend: RepoBackend,
    org_grants_only: bool,
    public_docs_navigation_property_id: Option<PropertyId>,
    sidebar_page_order: Option<String>,
}

/// Keep grant eligibility with the repository identity. A v1 grant has no
/// organization binding, so it must never follow a move.
#[derive(Clone, Copy, Debug)]
pub struct RepoGrantTarget<'a> {
    pub organization_id: &'a TenantId,
    pub repo_id: &'a str,
    pub org_grants_only: bool,
}

impl Repo {
    pub fn grant_target(&self) -> RepoGrantTarget<'_> {
        RepoGrantTarget {
            organization_id: self.organization_id(),
            repo_id: self.id().as_str(),
            org_grants_only: self.org_grants_only,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        id: &RepoId,
        organization_id: &OperatorId,
        org_username: &Identifier,
        name: &Text,
        username: &Identifier,
        is_public: bool,
        description: Option<LongText>,
        databases: Vec<DatabaseId>,
        tags: Vec<Text>,
    ) -> Self {
        Self {
            id: id.clone(),
            organization_id: organization_id.clone(),
            org_username: org_username.clone(),
            name: name.clone(),
            username: username.clone(),
            is_public,
            description,
            databases,
            tags,
            backend: RepoBackend::Database,
            org_grants_only: false,
            public_docs_navigation_property_id: None,
            sidebar_page_order: None,
        }
    }

    pub(crate) fn with_backend(mut self, backend: RepoBackend) -> Self {
        self.backend = backend;
        self
    }

    pub(crate) fn with_org_grants_only(mut self, value: bool) -> Self {
        self.org_grants_only = value;
        self
    }

    pub(crate) fn with_public_docs_navigation_property(
        mut self,
        property_id: Option<PropertyId>,
    ) -> Self {
        self.public_docs_navigation_property_id = property_id;
        self
    }

    pub(crate) fn with_sidebar_page_order(
        mut self,
        order: Option<String>,
    ) -> Self {
        self.sidebar_page_order = order;
        self
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create(
        id: &RepoId,
        organization_id: &OperatorId,
        org_username: &Identifier,
        name: &Text,
        username: &Identifier,
        _create_user: &UserId,
        is_public: bool,
        description: Option<LongText>,
        databases: Vec<DatabaseId>,
        tags: Vec<Text>,
    ) -> Self {
        Self::new(
            id,
            organization_id,
            org_username,
            name,
            username,
            is_public,
            description,
            databases,
            tags,
        )
    }

    pub fn update(
        &self,
        name: Option<Text>,
        description: Option<LongText>,
        is_public: Option<bool>,
        tags: Option<Vec<Text>>,
    ) -> Self {
        Self {
            name: name.unwrap_or(self.name.clone()),
            description,
            is_public: is_public.unwrap_or(self.is_public),
            tags: tags.unwrap_or(self.tags.clone()),
            ..self.clone()
        }
    }

    pub fn add_tag(&mut self, tag: &Text) -> Self {
        if !self.tags.contains(tag) {
            self.tags.push(tag.clone());
        }
        self.clone()
    }

    pub fn remove_tag(&mut self, tag: &Text) -> Self {
        self.tags.retain(|t| t != tag);
        self.clone()
    }

    pub fn with_operator_alias(&self, username: &Identifier) -> Self {
        Self {
            username: username.clone(),
            ..self.clone()
        }
    }

    pub(crate) fn first_database_id(&self) -> errors::Result<&DatabaseId> {
        self.databases.first().ok_or_else(|| {
            errors::Error::bad_request(
                "This operation requires a Library database",
            )
        })
    }

    pub fn is_private(&self) -> bool {
        !self.is_public
    }

    pub fn add_database(&mut self, database_id: &DatabaseId) -> Self {
        self.databases.push(database_id.clone());
        self.clone()
    }

    // TODO: add English comment
}

/// Library owns the Repo identity. The selected backend owns its content.
#[derive(
    Debug,
    Clone,
    Default,
    PartialEq,
    Eq,
    serde::Serialize,
    serde::Deserialize,
    utoipa::ToSchema,
)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepoBackend {
    #[default]
    Database,
    CloudflareArtifacts,
    DataPlatform {
        dataset_id: String,
        version_id: String,
    },
}

impl RepoBackend {
    pub fn kind(&self) -> RepoBackendKind {
        match self {
            Self::Database => RepoBackendKind::Database,
            Self::CloudflareArtifacts => {
                RepoBackendKind::CloudflareArtifacts
            }
            Self::DataPlatform { .. } => RepoBackendKind::DataPlatform,
        }
    }
}

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    serde::Serialize,
    serde::Deserialize,
    async_graphql::Enum,
    utoipa::ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum RepoBackendKind {
    #[default]
    Database,
    CloudflareArtifacts,
    DataPlatform,
}
