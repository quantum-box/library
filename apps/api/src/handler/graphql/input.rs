use async_graphql::{InputObject, OneofObject};
use tachyon_sdk::auth as auth_domain;

mod global_id_mapping;
mod source;
pub use global_id_mapping::{
    CreateGlobalIdMappingInput, UpdateGlobalIdMappingInput,
};
pub use source::{CreateSourceInput, UpdateSourceInput};

#[derive(InputObject, Debug)]
pub struct RelationSummaryInput {
    pub database_id: String,
    pub relation_id: String,
    pub group_id: Option<String>,
    pub record_ids: Vec<String>,
}

#[derive(InputObject, Debug)]
pub struct DataListConditionInput {
    pub property_id: String,
    /// is, isNot, empty, notEmpty, me, today, thisWeek, nextWeek, overdue, currentPeriod or nextPeriod.
    pub op: String,
    #[graphql(default)]
    pub values: Vec<String>,
    pub start_id: Option<String>,
    pub end_id: Option<String>,
}

#[derive(InputObject, Debug)]
pub struct DataListViewInput {
    #[graphql(default)]
    pub conditions: Vec<DataListConditionInput>,
    #[graphql(default)]
    pub match_any: bool,
    #[graphql(default)]
    pub search: String,
    /// Search names and properties but not HTML, rich text or Markdown. Light enough for a large repository.
    #[graphql(default)]
    pub search_properties_only: bool,
    #[graphql(default)]
    pub order_by: String,
    #[graphql(default)]
    pub locale: String,
    #[graphql(default)]
    pub descending: bool,
    #[graphql(default)]
    pub offset_minutes: i32,
    #[graphql(default)]
    pub member_order: Vec<String>,
    #[graphql(default)]
    pub member_matches: Vec<String>,
}

impl From<DataListViewInput> for crate::usecase::data_search::ListView {
    fn from(v: DataListViewInput) -> Self {
        Self {
            conditions: v
                .conditions
                .into_iter()
                .map(|c| crate::domain::repository_view::ViewCondition {
                    property_id: c.property_id,
                    op: c.op,
                    values: c.values,
                    start_id: c.start_id,
                    end_id: c.end_id,
                })
                .collect(),
            match_any: v.match_any,
            search: v.search,
            search_properties_only: v.search_properties_only,
            order_by: v.order_by,
            locale: v.locale,
            descending: v.descending,
            offset_minutes: v.offset_minutes,
            member_order: v.member_order,
            member_matches: v.member_matches,
        }
    }
}

/// Equality on a saved view's Member, Select or Boolean column.
#[derive(InputObject, Debug)]
pub struct DataListFilterInput {
    pub property_id: String,
    /// User ID or "unassigned", option ID, or "true"/"false".
    pub value: String,
}

#[derive(async_graphql::InputObject, Debug)]
pub struct UpdateOrganizationInput {
    pub username: String,
    pub name: String,
    pub description: Option<String>,
    pub website: Option<String>,
}

#[derive(async_graphql::InputObject, Debug)]
pub struct UpdateRepoInput {
    pub org_username: String,
    pub repo_username: String,
    pub name: Option<String>,
    /// Description of the repository
    /// not allow empty string, but can be null
    pub description: Option<String>,
    /// Whether the repository is public
    pub is_public: Option<bool>,
    /// Tags associated with the repository
    pub tags: Option<Vec<String>>,
    /// Property used by the public sidebar. Null clears the setting.
    pub public_docs_navigation_property_id:
        async_graphql::MaybeUndefined<String>,
}

#[derive(InputObject, Debug, Clone)]
pub struct RichTextTemplateInput {
    pub org_username: String,
    pub repo_username: String,
    pub name: String,
    /// Serialized RichText block document JSON.
    pub rich_text: String,
}

#[derive(InputObject, Debug)]
pub struct CreateOrganizationInput {
    pub name: String,
    pub username: String,
    pub description: Option<String>,
    pub website: Option<String>,
}

#[derive(InputObject, Debug)]
pub struct CreateApiKeyInput {
    /// Organization the key is issued for.
    pub organization_username: String,
    /// Display name, to tell keys apart when listing or revoking.
    pub name: String,
    /// Repository access for the key, across every repository of the
    /// organization. Omit for a key that reaches public repositories only.
    /// Requires `library:ManageRepoPolicy`.
    pub role: Option<crate::domain::ApiKeyRole>,
}

#[derive(InputObject, Debug, Clone)]
pub struct RevokeApiKeyInput {
    /// Organization that owns the key.
    pub organization_username: String,
    /// Identifier of the key to revoke, as returned by `apiKeys`.
    pub api_key_id: String,
}

/// Connect a workload (a CI job, a backend) without an API key, through
/// workload identity federation.
#[derive(InputObject, Debug, Clone)]
pub struct CreateWorkloadConnectionInput {
    /// Organization the workload reaches.
    pub organization_username: String,
    /// Access across every repository of the organization.
    pub role: crate::domain::WorkloadConnectionRole,
    pub trust: WorkloadTrustInput,
}

/// Which workload to let in.
#[derive(OneofObject, Debug, Clone)]
pub enum WorkloadTrustInput {
    Github(GitHubWorkloadTrustInput),
    CloudflareWorker(CloudflareWorkerTrustInput),
    Oidc(OidcWorkloadTrustInput),
}

#[derive(InputObject, Debug, Clone)]
pub struct GitHubWorkloadTrustInput {
    /// GitHub repository in "owner/repo" format, spelled as on GitHub.
    pub repository: String,
    /// Only jobs running on this branch. Omit for any job of the
    /// repository.
    pub branch: Option<String>,
}

/// The deployed version of one Worker. Its previews cannot connect.
#[derive(InputObject, Debug, Clone)]
pub struct CloudflareWorkerTrustInput {
    /// Cloudflare account ID, or the `iss` of the Worker's token.
    pub account_id: String,
    /// Worker ID, which is not its name, or the `sub` of the Worker's
    /// token.
    pub worker_id: String,
}

#[derive(InputObject, Debug, Clone)]
pub struct OidcWorkloadTrustInput {
    /// Issuer URL, as in the token's `iss`.
    pub issuer: String,
    /// The token's `sub`. `*` matches any characters.
    pub subject: String,
    /// The token's `aud`. Defaults to `tachyon-api/workload-identity`.
    pub audience: Option<String>,
}

impl TryFrom<WorkloadTrustInput> for crate::domain::WorkloadTrust {
    type Error = errors::Error;

    fn try_from(value: WorkloadTrustInput) -> errors::Result<Self> {
        match value {
            WorkloadTrustInput::Github(github) => {
                Self::github(&github.repository, github.branch.as_deref())
            }
            WorkloadTrustInput::CloudflareWorker(worker) => {
                Self::cloudflare_worker(
                    &worker.account_id,
                    &worker.worker_id,
                )
            }
            WorkloadTrustInput::Oidc(oidc) => Self::oidc(
                &oidc.issuer,
                &oidc.subject,
                oidc.audience.as_deref(),
            ),
        }
    }
}

#[derive(InputObject, Debug, Clone)]
pub struct RemoveWorkloadConnectionInput {
    /// Organization the connection belongs to.
    pub organization_username: String,
    /// Identifier returned by `workloadConnections`.
    pub connection_id: String,
}

#[derive(InputObject, Debug, Clone)]
pub struct CreateOperatorInput {
    /// TODO: add English documentation
    pub platform_id: String,
    /// TODO: add English documentation
    pub operator_alias: Option<String>,
    /// TODO: add English documentation
    pub operator_name: String,
    /// TODO: add English documentation
    pub new_operator_owner_method: auth_domain::NewOperatorOwnerMethod,
    /// TODO: add English documentation
    pub new_operator_owner_id: String,
    /// TODO: add English documentation
    pub new_operator_owner_password: Option<String>,
}

#[derive(OneofObject, Debug, Clone)]
pub enum IdOrEmail {
    Id(String),
    Email(String),
}

// ==================== GitHub Import Inputs ====================

/// Input for listing GitHub directory contents
#[derive(InputObject, Debug, Clone)]
pub struct ListGitHubDirectoryInput {
    /// GitHub repository in "owner/repo" format
    pub github_repo: String,
    /// Path to the directory (empty for root)
    pub path: String,
    /// Branch/tag/commit (optional, defaults to default branch)
    pub ref_name: Option<String>,
    /// Whether to include subdirectories recursively
    pub recursive: Option<bool>,
}

/// Input for getting Markdown import previews
#[derive(InputObject, Debug, Clone)]
pub struct GetMarkdownPreviewsInput {
    /// GitHub repository in "owner/repo" format
    pub github_repo: String,
    /// List of file paths to preview
    pub paths: Vec<String>,
    /// Branch/tag/commit (optional)
    pub ref_name: Option<String>,
}

/// Property mapping for import
#[derive(InputObject, Debug, Clone)]
pub struct PropertyMappingInput {
    /// Frontmatter key name
    pub frontmatter_key: String,
    /// Property name to create/use
    pub property_name: String,
    /// Property type
    pub property_type: super::model::PropertyType,
    /// Select options (if type is Select)
    pub select_options: Option<Vec<String>>,
}

/// Input for importing Markdown files from GitHub
#[derive(InputObject, Debug, Clone)]
pub struct ImportMarkdownFromGitHubInput {
    /// Organization username
    pub org_username: String,
    /// Repository username (will be created if it doesn't exist)
    pub repo_username: String,
    /// Repository name (for creating new repo)
    pub repo_name: Option<String>,
    /// GitHub repository in "owner/repo" format
    pub github_repo: String,
    /// List of file paths to import
    pub paths: Vec<String>,
    /// Branch/tag/commit (optional)
    pub ref_name: Option<String>,
    /// Property mappings from frontmatter
    pub property_mappings: Vec<PropertyMappingInput>,
    /// Property name for markdown content
    pub content_property_name: String,
    /// Whether to skip files that already exist (by ext_github path)
    pub skip_existing: Option<bool>,
    /// Whether to enable GitHub sync. GitHub sync/writeback is experimental and is
    /// rejected when true; omit or pass false for one-shot Markdown import.
    pub enable_github_sync: Option<bool>,
}
