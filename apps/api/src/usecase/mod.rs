mod add_data;
mod add_property;
mod analyze_frontmatter;
mod api_key_issuer;
mod authorized_editor;
mod boundary;
pub mod branches;
mod bulk_sync_ext_github;
mod change_org_member_role;
mod change_repo_member_role;
mod change_repo_policy;
pub mod change_repo_username;
mod child_page_link;
mod computed_properties;
mod create_api_key;
mod create_global_id_mapping;
mod create_organization;
mod create_repo;
mod create_source;
pub mod data_search;
pub mod delegated_visibility;
mod delete_data;
mod delete_organization;
mod delete_property;
mod delete_repo;
mod delete_source;
pub mod ext_github_meta;
mod external_sync_outbox;
mod find_global_id_mappings;
mod find_sources;
mod get_global_id_mapping;
mod get_markdown_previews;
mod get_properties;
mod get_repo_members;
mod get_repo_policies;
mod get_source;
mod github_writeback;
mod glossary;
mod import_markdown_from_github;
mod ingredient_catalog;
pub mod install_repo_template;
mod invite_org_member;
mod invite_repo_member;
pub mod library_client_url;
mod library_org;
mod list_api_keys;
mod list_github_directory;
pub mod markdown_composer;
pub mod markdown_mutation;
mod private_repo_access;
pub(crate) mod property_value_adapter;
mod published_languages;
pub mod record_context;
mod record_link_details;
mod remove_repo_member;
pub mod repo_templates;
pub mod repository_views;
mod revoke_api_key;
mod rich_text_templates;
mod search_data;
mod search_repo;
mod share_link;
mod sign_in;
mod sync_data_to_github;
mod target_org_scope;
mod translate_repo;
mod update_data;
mod update_global_id_mapping;
mod update_organization;
mod update_property;
mod update_repo;
mod update_repo_sidebar_page_order;
mod update_source;
mod upsert_data;
mod view_data;
mod view_data_list;
mod view_organization;
mod view_repo;
mod workload_connections;

use std::fmt::Debug;

use errors::Result;
use value_object::Identifier;

use crate::domain::{Organization, Repo};

pub use library_org::{LibraryOrg, OrgScopes};

pub use add_data::*;
pub use add_property::*;
pub use analyze_frontmatter::*;
pub(crate) use authorized_editor::AuthorizedEditor;
pub use boundary::*;
pub use bulk_sync_ext_github::*;
pub use change_org_member_role::*;
pub use change_repo_member_role::*;
#[allow(unused_imports)]
pub use change_repo_policy::*;
pub use change_repo_username::*;
pub use create_api_key::*;
pub use create_global_id_mapping::*;
pub use create_organization::*;
pub use create_repo::*;
pub use create_source::*;
pub use delete_data::*;
pub use delete_organization::*;
pub use delete_property::*;
pub use delete_repo::*;
pub use delete_source::*;
pub use external_sync_outbox::*;
pub use find_global_id_mappings::*;
pub use find_sources::*;
pub use get_global_id_mapping::*;
pub use get_markdown_previews::*;
pub use get_properties::*;
pub use get_repo_members::*;
pub use get_repo_policies::*;
pub use get_source::*;
pub use github_writeback::*;
pub use import_markdown_from_github::*;
pub use ingredient_catalog::*;
pub use invite_org_member::*;
pub use invite_repo_member::*;
pub use list_api_keys::*;
pub use list_github_directory::*;
pub use private_repo_access::*;
pub use remove_repo_member::*;
pub use revoke_api_key::*;
pub use rich_text_templates::*;
pub use search_data::*;
pub use search_repo::*;
pub use share_link::*;
pub use sign_in::*;
pub use sync_data_to_github::*;
pub(crate) use target_org_scope::{
    authorization_scope_for_org, header_names_platform_tenant,
};
pub use update_data::*;
pub use update_global_id_mapping::*;
pub use update_organization::*;
pub use update_property::*;
pub use update_repo::*;
pub use update_repo_sidebar_page_order::*;
pub use update_source::*;
pub use upsert_data::*;
pub use view_data::*;
pub use view_data_list::*;
pub use view_organization::*;

pub struct UpdateOrganizationInputData<'a> {
    pub executor: &'a dyn tachyon_sdk::auth::ExecutorAction,
    pub multi_tenancy: &'a dyn tachyon_sdk::auth::MultiTenancyAction,
    pub username: String,
    pub name: String,
    pub description: Option<String>,
    pub website: Option<String>,
}

pub struct DeleteOrganizationInputData<'a> {
    pub executor: &'a dyn tachyon_sdk::auth::ExecutorAction,
    pub multi_tenancy: &'a dyn tachyon_sdk::auth::MultiTenancyAction,
    pub username: String,
}

#[async_trait::async_trait]
pub trait DeleteOrganizationInputPort: Debug + Send + Sync {
    async fn execute(
        &self,
        input: &DeleteOrganizationInputData<'_>,
    ) -> errors::Result<()>;
}

pub struct UpdateOrganizationOutputData {
    pub organization: Organization,
}

#[async_trait::async_trait]
pub trait UpdateOrganizationInputPort: Debug + Send + Sync {
    async fn execute(
        &self,
        input: &UpdateOrganizationInputData<'_>,
    ) -> errors::Result<UpdateOrganizationOutputData>;
}
#[allow(unused_imports)]
pub use change_repo_policy::*;
pub use glossary::*;
pub use published_languages::*;
pub use translate_repo::*;
pub use view_repo::*;
pub use workload_connections::*;

#[async_trait::async_trait]
pub trait GetOrganizationByUsernameQuery: Debug + Send + Sync {
    async fn execute(
        &self,
        username: &Identifier,
    ) -> Result<Option<Organization>>;
}

#[async_trait::async_trait]
pub trait GetRepoByUsernameQuery: Debug + Send + Sync {
    async fn find_by_database(
        &self,
        _tenant_id: &value_object::TenantId,
        _database_id: &database_manager::domain::DatabaseId,
    ) -> Result<Option<Repo>> {
        Err(errors::Error::not_supported(
            "database-to-repo lookup is unavailable",
        ))
    }
    async fn execute(
        &self,
        organization_username: &Identifier,
        repo_username: &Identifier,
    ) -> Result<Option<Repo>>;
}
