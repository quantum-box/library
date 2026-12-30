use crate::domain::SourceRepository;
use crate::domain::VisibilityService;
use crate::domain::{OrganizationRepository, RepoRepository};
use crate::interface_adapter;
use crate::sdk_auth::{
    SdkAuthApp, SdkUserPolicyMappingRepository, SdkUserQuery,
};
use crate::usecase;
use std::sync::Arc;
use tachyon_sdk::auth::AuthApp;

#[derive(Clone)]
pub struct LibraryApp {
    pub view_org: Arc<dyn usecase::ViewOrganizationInputPort>,
    /// The organization alone, without its repositories. Request-path
    /// lookups that only need the organization's id use this instead of
    /// `view_org`, which also loads every repository it owns.
    pub get_organization_by_username:
        Arc<dyn usecase::GetOrganizationByUsernameQuery>,
    pub update_organization: Arc<dyn usecase::UpdateOrganizationInputPort>,
    pub delete_organization: Arc<dyn usecase::DeleteOrganizationInputPort>,
    pub create_organization: Arc<dyn usecase::CreateOrganizationInputPort>,
    pub create_repo: Arc<dyn usecase::CreateRepoInputPort>,
    pub update_repo: Arc<dyn usecase::UpdateRepoInputPort>,
    pub update_repo_sidebar_page_order:
        Arc<dyn usecase::UpdateRepoSidebarPageOrderInputPort>,
    pub change_repo_username: Arc<dyn usecase::ChangeRepoUsernameInputPort>,
    pub view_repo: Arc<dyn usecase::ViewRepoInputPort>,
    pub get_published_languages:
        Arc<dyn usecase::GetPublishedLanguagesInputPort>,
    pub set_published_languages:
        Arc<dyn usecase::SetPublishedLanguagesInputPort>,
    pub translate_schema_labels: Arc<dyn usecase::TranslateRepoInputPort>,
    /// Exposed for the public docs handlers, which resolve a requested
    /// language and load its cached labels on the read path. Following
    /// `organization_repo`'s precedent rather than adding a usecase
    /// whose only job would be to forward two lookups.
    pub published_language_repo:
        Arc<dyn crate::domain::translation::PublishedLanguageRepository>,
    pub translation_repo:
        Arc<dyn crate::domain::translation::TranslationRepository>,
    pub get_glossary: Arc<dyn usecase::GetGlossaryInputPort>,
    pub set_glossary: Arc<dyn usecase::SetGlossaryInputPort>,
    pub list_rich_text_templates:
        Arc<dyn usecase::ListRichTextTemplatesInputPort>,
    pub save_rich_text_template:
        Arc<dyn usecase::SaveRichTextTemplateInputPort>,
    pub update_rich_text_template:
        Arc<dyn usecase::UpdateRichTextTemplateInputPort>,
    pub delete_rich_text_template:
        Arc<dyn usecase::DeleteRichTextTemplateInputPort>,
    pub search_data: Arc<dyn usecase::SearchDataInputPort>,
    /// Location, filter and text search over a repo's records.
    pub data_search: Arc<dyn usecase::data_search::DataSearchInputPort>,
    pub search_repo: Arc<dyn usecase::SearchRepoInputPort>,
    pub add_data: Arc<dyn usecase::AddDataInputPort>,
    pub save_data: Arc<dyn usecase::AddDataInputPort>,
    pub view_data: Arc<dyn usecase::ViewDataInputPort>,
    pub branches: Arc<usecase::branches::Branches>,
    pub repository_views: Arc<usecase::repository_views::RepositoryViews>,
    pub repo_templates: Arc<usecase::repo_templates::RepoTemplates>,
    pub install_repo_template:
        Arc<usecase::install_repo_template::InstallRepoTemplate>,
    pub update_data: Arc<dyn usecase::UpdateDataInputPort>,
    pub upsert_data: Arc<dyn usecase::UpsertDataInputPort>,
    pub delete_data: Arc<dyn usecase::DeleteDataInputPort>,
    pub add_property: Arc<dyn usecase::AddPropertyInputPort>,
    pub update_property: Arc<dyn usecase::UpdatePropertyInputPort>,
    pub get_properties: Arc<dyn usecase::GetPropertiesInputPort>,
    pub delete_property: Arc<dyn usecase::DeletePropertyInputPort>,
    pub delete_repo: Arc<dyn usecase::DeleteRepoInputPort>,
    pub view_data_list: Arc<dyn usecase::ViewDataListInputPort>,
    pub change_repo_policy: Arc<dyn usecase::ChangeRepoPolicyInputPort>,
    pub invite_repo_member: Arc<dyn usecase::InviteRepoMemberInputPort>,
    pub remove_repo_member: Arc<dyn usecase::RemoveRepoMemberInputPort>,
    pub change_repo_member_role:
        Arc<dyn usecase::ChangeRepoMemberRoleInputPort>,
    pub get_repo_policies: Arc<dyn usecase::GetRepoPoliciesInputPort>,
    pub get_repo_members: Arc<dyn usecase::GetRepoMembersInputPort>,
    pub create_api_key: Arc<dyn usecase::CreateApiKeyInputPort>,
    pub list_api_keys: Arc<dyn usecase::ListApiKeysInputPort>,
    pub revoke_api_key: Arc<dyn usecase::RevokeApiKeyInputPort>,
    pub workload_connections: Arc<usecase::WorkloadConnections>,
    pub create_source: Arc<dyn usecase::CreateSourceInputPort>,
    pub update_source: Arc<dyn usecase::UpdateSourceInputPort>,
    pub delete_source: Arc<dyn usecase::DeleteSourceInputPort>,
    pub get_source: Arc<dyn usecase::GetSourceInputPort>,
    pub find_sources: Arc<dyn usecase::FindSourcesInputPort>,
    // PLT-942 Library MDM Hub Phase 1 (Registry)
    pub create_global_id_mapping:
        Arc<dyn usecase::CreateGlobalIdMappingInputPort>,
    pub update_global_id_mapping:
        Arc<dyn usecase::UpdateGlobalIdMappingInputPort>,
    pub get_global_id_mapping:
        Arc<dyn usecase::GetGlobalIdMappingInputPort>,
    pub find_global_id_mappings:
        Arc<dyn usecase::FindGlobalIdMappingsInputPort>,
    // COM-860 common ingredient master
    pub create_ingredient_catalog:
        Arc<dyn usecase::CreateIngredientCatalogInputPort>,
    pub publish_ingredient_release:
        Arc<dyn usecase::PublishIngredientReleaseInputPort>,
    pub read_ingredient_catalog:
        Arc<dyn usecase::ReadIngredientCatalogInputPort>,
    pub share_links: Arc<dyn usecase::ManageShareLinksInputPort>,
    pub view_shared_data: Arc<dyn usecase::ViewSharedDataInputPort>,
    pub sign_in: Arc<dyn usecase::SignInInputPort>,
    pub organization_repo: Arc<dyn OrganizationRepository>,
    pub auth_app: Arc<dyn AuthApp>,
    /// Builds organization scopes on their tachyon platform.
    pub org_scopes: Arc<usecase::OrgScopes>,
    /// Every repository of an organization, for listings that decide
    /// visibility themselves (`usecase::delegated_visibility`).
    pub repo_repo: Arc<dyn RepoRepository>,
    /// Serializes ownership transfers with changes to the same Git repository.
    pub(crate) git_repos: Arc<interface_adapter::RepoRepositoryImpl>,
    pub invite_org_member: Arc<dyn usecase::InviteOrgMemberInputPort>,
    pub change_org_member_role:
        Arc<dyn usecase::ChangeOrgMemberRoleInputPort>,
    pub bulk_sync_ext_github: Arc<dyn usecase::BulkSyncExtGithubInputPort>,
    pub sync_data_to_github: Arc<dyn usecase::SyncDataToGithubInputPort>,
    // GitHub Import usecases
    pub list_github_directory:
        Arc<dyn usecase::ListGitHubDirectoryInputPort>,
    pub get_markdown_previews:
        Arc<dyn usecase::GetMarkdownPreviewsInputPort>,
    pub analyze_frontmatter: Arc<dyn usecase::AnalyzeFrontmatterInputPort>,
    pub import_markdown_from_github:
        Arc<dyn usecase::ImportMarkdownFromGitHubInputPort>,
    /// Exposed for resolvers that need to construct
    /// request-scoped usecase instances with a caller-token
    /// AuthApp (e.g. `GetRepoPolicies`).
    pub user_policy_mapping_repo:
        Arc<dyn tachyon_sdk::auth::UserPolicyMappingRepository>,
}

impl std::fmt::Debug for LibraryApp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LibraryApp").finish_non_exhaustive()
    }
}

impl LibraryApp {
    /// Wire the app onto the caller's `library` pool.
    ///
    /// Takes the pool rather than a DSN so it shares the one the router
    /// already holds: opening a second one here meant two pools to the
    /// same database, and a second connection to establish before the
    /// process could serve anything.
    pub async fn new(
        library_db: Arc<persistence::Db>,
        database_app: Arc<database_manager::App>,
        sdk: Arc<SdkAuthApp>,
        sync_data: Arc<dyn outbound_sync::SyncDataInputPort>,
        webhook_endpoint_repo: Arc<
            dyn inbound_sync_domain::WebhookEndpointRepository,
        >,
        sync_state_repo: Arc<dyn inbound_sync_domain::SyncStateRepository>,
    ) -> Self {
        Self::new_with_external_sync(
            library_db,
            database_app,
            sdk,
            sync_data,
            webhook_endpoint_repo,
            sync_state_repo,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn new_with_external_sync(
        library_db: Arc<persistence::Db>,
        database_app: Arc<database_manager::App>,
        sdk: Arc<SdkAuthApp>,
        sync_data: Arc<dyn outbound_sync::SyncDataInputPort>,
        webhook_endpoint_repo: Arc<
            dyn inbound_sync_domain::WebhookEndpointRepository,
        >,
        sync_state_repo: Arc<dyn inbound_sync_domain::SyncStateRepository>,
        external_outbox: Option<Arc<usecase::ExternalSyncOutboxDispatch>>,
    ) -> Self {
        let external_sync_engine_enabled = external_outbox.is_some()
            && usecase::external_sync_engine_enabled();

        // auth trait object (SdkAuthApp implements AuthApp)
        let auth_app: Arc<dyn AuthApp> = sdk.clone();
        let platform_sdk = sdk.clone();

        // SDK-backed repositories
        let user_policy_mapping_repo =
            Arc::new(SdkUserPolicyMappingRepository::new(sdk.clone()));
        let user_query = Arc::new(SdkUserQuery::new(sdk.clone()));

        // library:repository
        let organization_repo =
            Arc::new(interface_adapter::OrganizationRepositoryImpl::new(
                library_db.clone(),
            ));
        let org_scopes = Arc::new(usecase::OrgScopes::new(
            platform_sdk,
            organization_repo.clone(),
        ));
        let git_repos = Arc::new(
            interface_adapter::RepoRepositoryImpl::new(library_db.clone()),
        );
        let repo_repo: Arc<dyn RepoRepository> = git_repos.clone();
        let source_repo: Arc<dyn SourceRepository> =
            Arc::new(interface_adapter::SourceRepositoryImpl::new(
                library_db.clone(),
            ));
        let global_id_mapping_repo: Arc<
            dyn crate::domain::GlobalIdMappingRepository,
        > = Arc::new(
            interface_adapter::GlobalIdMappingRepositoryImpl::new(
                library_db.clone(),
            ),
        );
        let ingredient_catalog_repo: Arc<
            dyn crate::domain::IngredientCatalogRepository,
        > = Arc::new(
            interface_adapter::IngredientCatalogRepositoryImpl::new(
                library_db.clone(),
            ),
        );
        let find_all_repo_query =
            Arc::new(interface_adapter::AllRepoQueryServiceImpl::new(
                library_db.clone(),
            ));

        let get_organization_by_username = Arc::new(
            interface_adapter::GetOrganizationByUsernameQueryImpl::new(
                sdk.clone(),
                organization_repo.clone(),
            ),
        );
        let get_repo_by_username =
            interface_adapter::GetRepoByUsernameQueryImpl::new(
                library_db.clone(),
            );

        // domain
        let visibility_service = Arc::new(VisibilityService::new());

        // usecase
        let view_org = usecase::ViewOrganization::new(
            get_organization_by_username.clone(),
            repo_repo.clone(),
            auth_app.clone(),
        );
        let template_install_store =
            Arc::new(interface_adapter::TemplateInstallStoreImpl::new(
                library_db.clone(),
            ));
        let create_repo = Arc::new(usecase::CreateRepo::new(
            repo_repo.clone(),
            get_organization_by_username.clone(),
            database_app.clone(),
            organization_repo.clone(),
            sdk.clone(),
            template_install_store.clone(),
        ));
        let update_repo = usecase::UpdateRepo::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            repo_repo.clone(),
            database_app.clone(),
        );
        let update_repo_sidebar_page_order =
            usecase::UpdateRepoSidebarPageOrder::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                auth_app.clone(),
                repo_repo.clone(),
            );
        let change_repo_username = usecase::ChangeRepoUsername::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            repo_repo.clone(),
            auth_app.clone(),
        );
        let view_repo = Arc::new(usecase::ViewRepo::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            visibility_service.clone(),
        ));

        // Translation: the published-language allow-list. Reading it is
        // as privileged as reading the repo, so both usecases borrow
        // `view_repo` for the visibility decision instead of restating
        // it.
        let published_language_repo: Arc<
            dyn crate::domain::translation::PublishedLanguageRepository,
        > = Arc::new(
            interface_adapter::PublishedLanguageRepositoryImpl::new(
                library_db.clone(),
            ),
        );
        let get_published_languages =
            Arc::new(usecase::GetPublishedLanguages::new(
                view_repo.clone(),
                published_language_repo.clone(),
            ));
        let set_published_languages =
            Arc::new(usecase::SetPublishedLanguages::new(
                auth_app.clone(),
                view_repo.clone(),
                published_language_repo.clone(),
            ));
        let search_data = usecase::SearchData::new(
            database_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
        );
        let data_search = usecase::data_search::DataSearch::new(
            database_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
        );
        let search_repo = usecase::SearchRepo::new(
            find_all_repo_query,
            get_organization_by_username.clone(),
            auth_app.clone(),
        );
        // GitHub auto-writeback: wraps the Data mutation ports so that
        // saving a Data item with ext_github.enabled=true pushes its
        // markdown back to GitHub (best-effort, echo-suppressed).
        let mut github_writeback = usecase::GithubWritebackDispatch::new(
            sync_data.clone(),
            webhook_endpoint_repo,
            sync_state_repo,
        );
        let branch_outbox = external_outbox
            .clone()
            .filter(|_| external_sync_engine_enabled);
        if let Some(external_outbox) = external_outbox {
            github_writeback =
                github_writeback.with_external_outbox(external_outbox);
        }
        let add_data: Arc<dyn usecase::AddDataInputPort> =
            usecase::AddDataWithGithubWriteback::new(
                usecase::AddData::new(
                    sdk.clone(),
                    get_repo_by_username.clone(),
                    get_organization_by_username.clone(),
                    database_app.clone(),
                ),
                github_writeback.clone(),
            );
        let save_data = add_data.clone();
        let change_repo_policy =
            Arc::new(usecase::ChangeRepoPolicy::new(auth_app.clone()));
        let get_repo_members = Arc::new(usecase::GetRepoMembers::new(
            user_policy_mapping_repo.clone(),
            auth_app.clone(),
        ));
        let get_repo_policies = Arc::new(usecase::GetRepoPolicies::new(
            user_policy_mapping_repo.clone(),
            auth_app.clone(),
        ));
        let invite_repo_member = Arc::new(usecase::InviteRepoMember::new(
            auth_app.clone(),
            repo_repo.clone(),
            user_query.clone(),
            get_repo_members.clone(),
        ));
        let remove_repo_member = Arc::new(usecase::RemoveRepoMember::new(
            auth_app.clone(),
            repo_repo.clone(),
            get_repo_members.clone(),
        ));
        let change_repo_member_role =
            Arc::new(usecase::ChangeRepoMemberRole::new(
                auth_app.clone(),
                repo_repo.clone(),
                get_repo_members.clone(),
            ));
        let share_link_repo: Arc<dyn crate::domain::ShareLinkRepository> =
            Arc::new(interface_adapter::ShareLinkRepositoryImpl::new(
                library_db.clone(),
            ));
        // One instance behind both ports: managing a link and redeeming
        // one share the same repo resolution and the same database
        // handle, and splitting them would only duplicate that wiring.
        let share_links = usecase::ShareLinks::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            repo_repo.clone(),
            share_link_repo.clone(),
            database_app.clone(),
        );
        let repository_views =
            Arc::new(usecase::repository_views::RepositoryViews::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                Arc::new(interface_adapter::RepositoryViewStore::new(
                    library_db.clone(),
                )),
            ));
        let branches = Arc::new(usecase::branches::Branches::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            database_app.clone(),
            branch_outbox,
        ));
        let view_data = usecase::ViewData::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            database_app.clone(),
        );
        let update_data_inner = if external_sync_engine_enabled {
            usecase::UpdateData::new_with_versioned_record_mutation(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                sdk.clone(),
                database_app.clone(),
            )
        } else {
            usecase::UpdateData::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                sdk.clone(),
                database_app.clone(),
            )
        };
        let update_data: Arc<dyn usecase::UpdateDataInputPort> =
            usecase::UpdateDataWithGithubWriteback::new(
                update_data_inner,
                github_writeback.clone(),
            );
        let upsert_data: Arc<dyn usecase::UpsertDataInputPort> =
            usecase::UpsertDataWithGithubWriteback::new(
                usecase::UpsertData::new(
                    get_organization_by_username.clone(),
                    get_repo_by_username.clone(),
                    sdk.clone(),
                    database_app.clone(),
                ),
                github_writeback.clone(),
            );
        let delete_data = usecase::DeleteData::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
        );
        let add_property = usecase::AddProperty::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
        );
        let update_property = usecase::UpdateProperty::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
        );

        // `GetProperties::new` already hands back an `Arc`; the
        // annotation only coerces it to the port so it can be shared.
        let get_properties: Arc<dyn usecase::GetPropertiesInputPort> =
            usecase::GetProperties::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                database_app.clone(),
                auth_app.clone(),
            );

        let delete_property = usecase::DeleteProperty::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
        );
        let delete_repo = usecase::DeleteRepo::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            repo_repo.clone(),
            database_app.delete_database_usecase().clone(),
            auth_app.clone(),
        );

        let update_organization = usecase::UpdateOrganization::new(
            get_organization_by_username.clone(),
            organization_repo.clone(),
            auth_app.clone(),
        );
        let delete_organization = usecase::DeleteOrganization::new(
            get_organization_by_username.clone(),
            organization_repo.clone(),
            auth_app.clone(),
        );
        let create_organization = usecase::CreateOrganization::new(
            organization_repo.clone(),
            auth_app.clone(),
        );
        // `ViewDataList::new` already returns an `Arc`; the annotation
        // only coerces it to the port so it can be shared.
        let view_data_list: Arc<dyn usecase::ViewDataListInputPort> =
            usecase::ViewDataList::new(
                database_app.clone(),
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                auth_app.clone(),
            );

        // Translation. The translator is absent unless a model is
        // configured, which turns the feature off rather than failing
        // startup; the usecase then reports that plainly instead of
        // pretending to have run. Built here because it needs
        // `view_data_list` to page through record names.
        let translation_repo: Arc<
            dyn crate::domain::translation::TranslationRepository,
        > = Arc::new(interface_adapter::TranslationRepositoryImpl::new(
            library_db.clone(),
        ));
        let glossary_repo: Arc<
            dyn crate::domain::translation::GlossaryRepository,
        > = Arc::new(interface_adapter::GlossaryRepositoryImpl::new(
            library_db.clone(),
        ));
        let get_glossary = Arc::new(usecase::GetGlossary::new(
            view_repo.clone(),
            glossary_repo.clone(),
        ));
        let set_glossary = Arc::new(usecase::SetGlossary::new(
            auth_app.clone(),
            view_repo.clone(),
            glossary_repo.clone(),
        ));

        let rich_text_template_repo: Arc<
            dyn crate::domain::RichTextTemplateRepository,
        > = Arc::new(
            interface_adapter::RichTextTemplateRepositoryImpl::new(
                library_db.clone(),
            ),
        );
        let list_rich_text_templates =
            Arc::new(usecase::ListRichTextTemplates::new(
                auth_app.clone(),
                view_repo.clone(),
                rich_text_template_repo.clone(),
            ));
        let save_rich_text_template =
            Arc::new(usecase::SaveRichTextTemplate::new(
                auth_app.clone(),
                view_repo.clone(),
                rich_text_template_repo.clone(),
            ));
        let update_rich_text_template =
            Arc::new(usecase::UpdateRichTextTemplate::new(
                auth_app.clone(),
                view_repo.clone(),
                rich_text_template_repo.clone(),
            ));
        let delete_rich_text_template =
            Arc::new(usecase::DeleteRichTextTemplate::new(
                auth_app.clone(),
                view_repo.clone(),
                rich_text_template_repo.clone(),
            ));

        let repo_template_store =
            Arc::new(interface_adapter::RepoTemplateStoreImpl::new(
                library_db.clone(),
            ));
        let repo_templates =
            Arc::new(usecase::repo_templates::RepoTemplates::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                database_app.clone(),
                Arc::new(interface_adapter::RepositoryViewStore::new(
                    library_db.clone(),
                )),
                rich_text_template_repo,
                repo_template_store.clone(),
            ));
        let install_repo_template = Arc::new(
            usecase::install_repo_template::InstallRepoTemplate::new(
                get_organization_by_username.clone(),
                repo_repo.clone(),
                database_app.clone(),
                repo_template_store,
                template_install_store,
            ),
        );

        let tachyon_translator =
            interface_adapter::TachyonTranslator::from_env(sdk.clone());
        let translation_model = tachyon_translator
            .as_ref()
            .map(|translator| translator.model().to_string());
        let translator = tachyon_translator.map(|translator| {
            Arc::new(translator)
                as Arc<dyn crate::domain::translation::Translator>
        });
        let translate_schema_labels =
            Arc::new(usecase::TranslateRepo::new(
                auth_app.clone(),
                view_repo.clone(),
                get_properties.clone(),
                view_data_list.clone(),
                published_language_repo.clone(),
                glossary_repo.clone(),
                translation_repo.clone(),
                translator,
                translation_model,
            ));

        let create_api_key = Arc::new(usecase::CreateApiKey::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
        ));

        let list_api_keys = Arc::new(usecase::ListApiKeys::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
        ));

        let revoke_api_key = Arc::new(usecase::RevokeApiKey::new(
            auth_app.clone(),
            get_organization_by_username.clone(),
        ));

        let workload_connections =
            Arc::new(usecase::WorkloadConnections::new(
                auth_app.clone(),
                sdk.clone(),
                get_organization_by_username.clone(),
            ));

        let sign_in = Arc::new(usecase::SignIn::new(sdk.clone()));

        let invite_org_member =
            Arc::new(usecase::InviteOrgMember::new(sdk.clone()));
        let change_org_member_role =
            Arc::new(usecase::ChangeOrgMemberRole::new(sdk.clone()));

        let bulk_sync_ext_github = usecase::BulkSyncExtGithub::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
            sync_data.clone(),
        );

        let sync_data_to_github = usecase::SyncDataToGithub::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            auth_app.clone(),
            database_app.clone(),
            sync_data.clone(),
        );

        let create_source = Arc::new(usecase::CreateSource::new(
            source_repo.clone(),
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
        ));
        let update_source = Arc::new(usecase::UpdateSource::new(
            source_repo.clone(),
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
        ));
        let delete_source = Arc::new(usecase::DeleteSource::new(
            source_repo.clone(),
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
        ));
        let get_source = Arc::new(usecase::GetSource::new(
            source_repo.clone(),
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            visibility_service.clone(),
        ));
        let find_sources = Arc::new(usecase::FindSources::new(
            source_repo.clone(),
            auth_app.clone(),
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            visibility_service.clone(),
        ));

        // PLT-942 Library MDM Hub Phase 1
        let create_global_id_mapping =
            Arc::new(usecase::CreateGlobalIdMapping::new(
                global_id_mapping_repo.clone(),
                auth_app.clone(),
            ));
        let update_global_id_mapping =
            Arc::new(usecase::UpdateGlobalIdMapping::new(
                global_id_mapping_repo.clone(),
                auth_app.clone(),
            ));
        let get_global_id_mapping =
            Arc::new(usecase::GetGlobalIdMapping::new(
                global_id_mapping_repo.clone(),
                auth_app.clone(),
            ));
        let find_global_id_mappings =
            Arc::new(usecase::FindGlobalIdMappings::new(
                global_id_mapping_repo.clone(),
                auth_app.clone(),
            ));

        // COM-860 common ingredient master
        let create_ingredient_catalog =
            usecase::CreateIngredientCatalog::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                repo_repo.clone(),
                ingredient_catalog_repo.clone(),
                auth_app.clone(),
            );
        let publish_ingredient_release =
            usecase::PublishIngredientRelease::new(
                get_organization_by_username.clone(),
                get_repo_by_username.clone(),
                repo_repo.clone(),
                ingredient_catalog_repo.clone(),
                auth_app.clone(),
                database_app.clone(),
            );
        let read_ingredient_catalog = usecase::ReadIngredientCatalog::new(
            get_organization_by_username.clone(),
            get_repo_by_username.clone(),
            repo_repo.clone(),
            ingredient_catalog_repo,
            auth_app.clone(),
        );

        // GitHub Import usecases
        let list_github_directory =
            usecase::ListGitHubDirectory::new(auth_app.clone());
        let get_markdown_previews =
            usecase::GetMarkdownPreviews::new(auth_app.clone());
        let analyze_frontmatter =
            usecase::AnalyzeFrontmatter::new(get_markdown_previews.clone());
        let import_markdown_from_github =
            usecase::ImportMarkdownFromGitHub::new(
                view_org.clone(),
                create_repo.clone(),
                get_properties.clone(),
                add_property.clone(),
                view_data_list.clone(),
                add_data.clone(),
                update_data.clone(),
            );

        Self {
            view_org,
            get_organization_by_username,
            update_organization,
            delete_organization,
            create_organization,
            create_repo,
            update_repo,
            update_repo_sidebar_page_order,
            change_repo_username,
            view_repo,
            get_published_languages,
            set_published_languages,
            translate_schema_labels,
            published_language_repo,
            translation_repo,
            get_glossary,
            set_glossary,
            list_rich_text_templates,
            save_rich_text_template,
            update_rich_text_template,
            delete_rich_text_template,
            search_data,
            data_search,
            search_repo,
            save_data,
            share_links: share_links.clone(),
            view_shared_data: share_links,
            view_data,
            branches,
            repository_views,
            repo_templates,
            install_repo_template,
            update_data,
            upsert_data,
            delete_data,
            add_property,
            update_property,
            get_properties,
            delete_property,
            delete_repo,
            view_data_list,
            change_repo_policy,
            invite_repo_member,
            remove_repo_member,
            change_repo_member_role,
            get_repo_policies,
            get_repo_members,
            create_api_key,
            list_api_keys,
            revoke_api_key,
            workload_connections,
            add_data,
            create_source,
            update_source,
            delete_source,
            get_source,
            find_sources,
            create_global_id_mapping,
            update_global_id_mapping,
            get_global_id_mapping,
            find_global_id_mappings,
            create_ingredient_catalog,
            publish_ingredient_release,
            read_ingredient_catalog,
            sign_in,
            organization_repo,
            auth_app,
            org_scopes,
            git_repos,
            repo_repo: repo_repo.clone(),
            invite_org_member,
            change_org_member_role,
            bulk_sync_ext_github,
            sync_data_to_github,
            list_github_directory,
            get_markdown_previews,
            analyze_frontmatter,
            import_markdown_from_github,
            user_policy_mapping_repo,
        }
    }
}
