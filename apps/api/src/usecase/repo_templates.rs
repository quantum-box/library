//! Repository templates: the gallery, and publishing to it. Installing is in
//! [`super::install_repo_template`].
use super::{
    computed_properties::readable_database_repo,
    record_context::authorize_editor, repository_views::ViewStore,
    GetOrganizationByUsernameQuery, GetRepoByUsernameQuery, LibraryOrg,
};
use crate::domain::{
    repo_template::{
        builtin_template, builtin_templates, export_manifest,
        BuiltinTemplate, RepoTemplateId, SourceRepo, TemplateCategory,
        TemplateLanguage, TemplateManifest, TemplateWarning,
        TemplateWarningCode,
    },
    Organization, Repo, RepoBackendKind, RichTextTemplateRepository,
};
use chrono::{DateTime, Utc};
use database_manager::usecase::FindAllPropertiesInputData;
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc};
use tachyon_sdk::auth::{
    AuthApp, CheckPolicyInput, ExecutorAction, MultiTenancy,
};
use utoipa::ToSchema;
use value_object::{Identifier, TenantId};

const MAX_SOURCE_REPOS: usize = 10;
const MAX_TEMPLATES_PER_ORG: u32 = 50;
const MAX_TITLE_CHARS: usize = 100;
const MAX_DESCRIPTION_CHARS: usize = 1000;
const MAX_QUERY_CHARS: usize = 100;
const DEFAULT_PAGE_SIZE: u32 = 24;
pub const MAX_PAGE_SIZE: u32 = 50;

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
pub struct TemplatePublisher {
    pub name: String,
    pub username: String,
}

/// What the gallery shows. Holds no id of a person or a tenant.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TemplateCard {
    pub id: String,
    pub title: String,
    pub description: String,
    pub category: TemplateCategory,
    pub repo_names: Vec<String>,
    pub revision: u32,
    pub updated_at: DateTime<Utc>,
    /// Null for the templates that ship with Library.
    pub publisher: Option<TemplatePublisher>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub struct TemplateDetail {
    #[serde(flatten)]
    pub card: TemplateCard,
    pub manifest: TemplateManifest,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePage {
    /// Official templates. Only on the first page.
    pub featured: Vec<TemplateCard>,
    pub items: Vec<TemplateCard>,
    pub next_cursor: Option<String>,
}

/// What a publisher writes.
#[derive(Clone, Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateContent {
    pub title: String,
    pub description: String,
    pub category: TemplateCategory,
    pub manifest: TemplateManifest,
}

impl TemplateContent {
    /// The manifest comes back from the client after review, so nothing
    /// about it is trusted.
    fn validate(mut self) -> Result<Self> {
        self.title = self.title.trim().to_owned();
        self.description = self.description.trim().to_owned();
        if self.title.is_empty()
            || self.title.chars().count() > MAX_TITLE_CHARS
            || self.title.chars().any(char::is_control)
        {
            return Err(Error::bad_request(format!(
                "The title must have 1 to {MAX_TITLE_CHARS} characters"
            )));
        }
        if self.description.chars().count() > MAX_DESCRIPTION_CHARS {
            return Err(Error::bad_request(format!(
                "The description can have at most {MAX_DESCRIPTION_CHARS} characters"
            )));
        }
        self.manifest.plan()?;
        Ok(self)
    }
}

#[derive(Debug, Default)]
pub struct TemplateQuery {
    pub category: Option<TemplateCategory>,
    pub text: Option<String>,
    pub org: Option<Identifier>,
    pub before: Option<RepoTemplateId>,
    pub limit: u32,
}

#[derive(Clone, Debug)]
pub struct StoredTemplate {
    pub detail: TemplateDetail,
    /// Taken down by an operator.
    pub hidden: bool,
}

#[cfg_attr(test, mockall::automock)]
#[async_trait::async_trait]
pub trait RepoTemplateStore: Send + Sync + std::fmt::Debug {
    /// Newest first, without hidden ones.
    async fn list(
        &self,
        query: &TemplateQuery,
    ) -> Result<Vec<TemplateCard>>;
    /// Hidden ones included.
    async fn find(
        &self,
        id: &RepoTemplateId,
    ) -> Result<Option<StoredTemplate>>;
    /// Fails when the organization already has `max` templates.
    async fn insert(
        &self,
        org: &TenantId,
        created_by: &str,
        id: &RepoTemplateId,
        content: &TemplateContent,
        max: u32,
    ) -> Result<()>;
    async fn update(
        &self,
        org: &TenantId,
        id: &RepoTemplateId,
        expected: u32,
        content: &TemplateContent,
    ) -> Result<()>;
    async fn delete(
        &self,
        org: &TenantId,
        id: &RepoTemplateId,
        expected: u32,
    ) -> Result<()>;
}

/// The signed-in user behind a request. Owned, so that an install can
/// outlive the connection it came from.
#[derive(Clone, Debug)]
pub struct TemplateCaller {
    pub auth: Arc<dyn AuthApp>,
    pub executor: Arc<dyn ExecutorAction>,
    pub tenancy: LibraryOrg,
}

impl TemplateCaller {
    pub(super) fn require_user(&self) -> Result<()> {
        if self.executor.is_none() {
            return Err(Error::unauthorized("Sign in to use templates"));
        }
        if !self.executor.is_user() {
            return Err(Error::forbidden(
                "Templates can only be managed by a user",
            ));
        }
        Ok(())
    }

    /// Check organization-wide actions, and return the scope to act in.
    pub(super) async fn authorize(
        &self,
        org: &Organization,
        actions: &[&str],
    ) -> Result<MultiTenancy> {
        let scope =
            super::authorization_scope_for_org(&self.tenancy, org.id())?;
        for action in actions {
            self.auth
                .check_policy(&CheckPolicyInput {
                    executor: self.executor.as_ref(),
                    multi_tenancy: &scope,
                    action,
                })
                .await?;
        }
        Ok(scope)
    }
}

#[derive(Debug, Default)]
pub struct ListTemplates {
    pub category: Option<String>,
    pub q: Option<String>,
    pub org: Option<String>,
    pub lang: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

/// One thing that did not make it into a draft, in the publisher's terms.
#[derive(Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DraftWarning {
    /// `relation_outside_selection`, `property_dropped`, `property_changed`,
    /// `view_dropped`, `view_changed`, `rich_text_dropped` or
    /// `rich_text_changed`.
    pub code: &'static str,
    pub message: String,
    /// Username of the source repository.
    pub repo: String,
    /// The column, view or body template.
    pub name: String,
    /// Username of the repository that an omitted relation points at, when
    /// the caller may read it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_repo: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TemplateDraft {
    pub manifest: TemplateManifest,
    pub warnings: Vec<DraftWarning>,
}

#[derive(Debug, derive_new::new)]
pub struct RepoTemplates {
    orgs: Arc<dyn GetOrganizationByUsernameQuery>,
    repos: Arc<dyn GetRepoByUsernameQuery>,
    database: Arc<database_manager::App>,
    views: Arc<dyn ViewStore>,
    bodies: Arc<dyn RichTextTemplateRepository>,
    store: Arc<dyn RepoTemplateStore>,
}

fn builtin_card(template: &BuiltinTemplate) -> TemplateCard {
    TemplateCard {
        id: template.id.clone(),
        title: template.title.clone(),
        description: template.description.clone(),
        category: template.category,
        repo_names: template
            .manifest
            .repo_names()
            .into_iter()
            .map(str::to_owned)
            .collect(),
        revision: template.revision,
        updated_at: template.updated_at,
        publisher: None,
    }
}

fn card_matches(card: &TemplateCard, query: &TemplateQuery) -> bool {
    let contains = |text: &str| {
        query
            .text
            .as_ref()
            .is_none_or(|q| text.to_lowercase().contains(&q.to_lowercase()))
    };
    query.org.is_none()
        && query.category.is_none_or(|c| c == card.category)
        && (contains(&card.title)
            || contains(&card.description)
            || card.repo_names.iter().any(|name| contains(name)))
}

/// A template anyone may see. Unknown and hidden ones look the same.
pub(super) async fn visible_template(
    store: &dyn RepoTemplateStore,
    id: &str,
) -> Result<TemplateDetail> {
    if let Some(template) = builtin_template(id) {
        return Ok(TemplateDetail {
            card: builtin_card(template),
            manifest: template.manifest.clone(),
        });
    }
    let not_found = || Error::not_found("template");
    let id = id.parse::<RepoTemplateId>().map_err(|_| not_found())?;
    store
        .find(&id)
        .await?
        .filter(|template| !template.hidden)
        .map(|template| template.detail)
        .ok_or_else(not_found)
}

pub(super) async fn organization(
    orgs: &dyn GetOrganizationByUsernameQuery,
    username: &str,
) -> Result<Organization> {
    orgs.execute(&username.parse()?)
        .await?
        .ok_or_else(|| Error::not_found("organization"))
}

fn stale() -> Error {
    // Does not say whether an id belongs to a different organization.
    Error::conflict("Template changed or no longer available")
}

impl RepoTemplates {
    pub async fn list(&self, input: ListTemplates) -> Result<TemplatePage> {
        // A search form sends empty fields for what is not chosen.
        let given = |value: Option<String>| {
            value
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let limit = input.limit.unwrap_or(DEFAULT_PAGE_SIZE);
        if !(1..=MAX_PAGE_SIZE).contains(&limit) {
            return Err(Error::bad_request(format!(
                "limit must be between 1 and {MAX_PAGE_SIZE}"
            )));
        }
        let query = TemplateQuery {
            category: given(input.category)
                .map(|category| category.parse())
                .transpose()
                .map_err(|_| Error::bad_request("unknown category"))?,
            text: given(input.q),
            org: given(input.org).map(|org| org.parse()).transpose()?,
            before: given(input.cursor)
                .map(|cursor| cursor.parse())
                .transpose()
                .map_err(|_| Error::bad_request("invalid cursor"))?,
            // One more than asked for tells whether there is a next page.
            limit: limit + 1,
        };
        if query
            .text
            .as_ref()
            .is_some_and(|text| text.chars().count() > MAX_QUERY_CHARS)
        {
            return Err(Error::bad_request(format!(
                "q can have at most {MAX_QUERY_CHARS} characters"
            )));
        }

        let featured = if query.before.is_none() {
            let language = TemplateLanguage::from_tag(
                input.lang.as_deref().unwrap_or_default(),
            );
            builtin_templates(language)
                .map(builtin_card)
                .filter(|card| card_matches(card, &query))
                .collect()
        } else {
            vec![]
        };
        let mut items = self.store.list(&query).await?;
        let next_cursor = (items.len() > limit as usize).then(|| {
            items.truncate(limit as usize);
            items[items.len() - 1].id.clone()
        });
        Ok(TemplatePage {
            featured,
            items,
            next_cursor,
        })
    }

    pub async fn get(&self, id: &str) -> Result<TemplateDetail> {
        visible_template(self.store.as_ref(), id).await
    }

    /// Copy the structure of repositories for review. Writes nothing.
    pub async fn draft(
        &self,
        caller: &TemplateCaller,
        org: &str,
        repos: &[String],
    ) -> Result<TemplateDraft> {
        caller.require_user()?;
        let org = organization(self.orgs.as_ref(), org).await?;
        if repos.is_empty() || repos.len() > MAX_SOURCE_REPOS {
            return Err(Error::bad_request(format!(
                "Choose 1 to {MAX_SOURCE_REPOS} repositories"
            )));
        }
        let mut sources = Vec::with_capacity(repos.len());
        let mut seen = HashSet::new();
        for username in repos {
            let repo = self
                .repos
                .execute(org.username(), &username.parse()?)
                .await?
                .filter(|repo| repo.organization_id() == org.id())
                .ok_or_else(|| Error::not_found("repo"))?;
            // Content leaves here, so reading it is not enough.
            authorize_editor(
                caller.auth.as_ref(),
                caller.executor.as_ref(),
                &caller.tenancy,
                &repo,
            )
            .await?;
            if repo.backend().kind() != RepoBackendKind::Database {
                return Err(Error::bad_request(format!(
                    "{username} has no Library database"
                )));
            }
            if !seen.insert(repo.id().to_string()) {
                return Err(Error::bad_request(format!(
                    "{username} is chosen more than once"
                )));
            }
            sources.push(repo);
        }

        let mut exported = Vec::with_capacity(sources.len());
        for repo in &sources {
            exported.push(self.read_source(&org, repo).await?);
        }
        let (manifest, warnings) = export_manifest(exported)?;
        let mut described = Vec::with_capacity(warnings.len());
        for warning in warnings {
            let source = manifest
                .repos
                .iter()
                .position(|repo| repo.id == warning.repo_id)
                .ok_or_else(|| {
                    Error::internal_server_error("warning without repo")
                })?;
            described.push(
                self.describe(caller, &org, &sources[source], warning)
                    .await,
            );
        }
        Ok(TemplateDraft {
            manifest,
            warnings: described,
        })
    }

    async fn read_source(
        &self,
        org: &Organization,
        repo: &Repo,
    ) -> Result<SourceRepo> {
        let database_id = repo.first_database_id()?.clone();
        let mut properties = self
            .database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: org.id().clone(),
                database_id: database_id.clone(),
            })
            .await?;
        // Ids are time-ordered, which is the order columns are shown in.
        properties.sort_by_key(|property| property.id().to_string());
        Ok(SourceRepo {
            database_id,
            name: repo.name().to_string(),
            description: repo
                .description()
                .as_ref()
                .map(ToString::to_string),
            properties,
            views: self
                .views
                .list(repo.id())
                .await?
                .into_iter()
                .map(|view| view.definition)
                .collect(),
            rich_text_templates: self
                .bodies
                .find_by_repo(repo.id())
                .await?,
        })
    }

    async fn describe(
        &self,
        caller: &TemplateCaller,
        org: &Organization,
        source: &Repo,
        warning: TemplateWarning,
    ) -> DraftWarning {
        use TemplateWarningCode as Code;
        // An unreadable repository is not named, and no id is returned.
        let target_repo = match warning
            .related_database_id
            .as_ref()
            .and_then(|id| id.parse().ok())
        {
            Some(database) => readable_database_repo(
                self.repos.as_ref(),
                caller.auth.as_ref(),
                caller.executor.as_ref(),
                &caller.tenancy,
                org.id(),
                &database,
            )
            .await
            .map(|repo| repo.username().to_string()),
            None => None,
        };
        DraftWarning {
            code: match warning.code {
                Code::RelationOutside => "relation_outside_selection",
                Code::ComputedInputMissing | Code::IntegrationProperty => {
                    "property_dropped"
                }
                Code::DefaultLocationCleared => "property_changed",
                Code::ViewSettingDropped => "view_changed",
                Code::ViewDropped => "view_dropped",
                Code::BodyChanged => "rich_text_changed",
                Code::BodyDropped => "rich_text_dropped",
            },
            message: warning.message(),
            repo: source.username().to_string(),
            name: warning.item,
            target_repo,
        }
    }

    async fn authorize_publisher(
        &self,
        caller: &TemplateCaller,
        org: &str,
    ) -> Result<Organization> {
        caller.require_user()?;
        let org = organization(self.orgs.as_ref(), org).await?;
        caller
            .authorize(&org, &["library:UpdateOrganization"])
            .await?;
        Ok(org)
    }

    async fn card(&self, id: &RepoTemplateId) -> Result<TemplateCard> {
        Ok(self.store.find(id).await?.ok_or_else(stale)?.detail.card)
    }

    pub async fn publish(
        &self,
        caller: &TemplateCaller,
        org: &str,
        content: TemplateContent,
    ) -> Result<TemplateCard> {
        let org = self.authorize_publisher(caller, org).await?;
        let content = content.validate()?;
        let id = RepoTemplateId::default();
        self.store
            .insert(
                org.id(),
                caller.executor.get_id(),
                &id,
                &content,
                MAX_TEMPLATES_PER_ORG,
            )
            .await?;
        self.card(&id).await
    }

    pub async fn update(
        &self,
        caller: &TemplateCaller,
        org: &str,
        id: &str,
        revision: u32,
        content: TemplateContent,
    ) -> Result<TemplateCard> {
        let org = self.authorize_publisher(caller, org).await?;
        let id = id.parse().map_err(|_| stale())?;
        let content = content.validate()?;
        self.store.update(org.id(), &id, revision, &content).await?;
        self.card(&id).await
    }

    pub async fn unpublish(
        &self,
        caller: &TemplateCaller,
        org: &str,
        id: &str,
        revision: u32,
    ) -> Result<()> {
        let org = self.authorize_publisher(caller, org).await?;
        let id = id.parse().map_err(|_| stale())?;
        self.store.delete(org.id(), &id, revision).await
    }
}
