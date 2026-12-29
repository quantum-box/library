use std::fs;
use std::path::Path;

use axum::extract::DefaultBodyLimit;
use utoipa::OpenApi;
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt},
    routes,
};
use utoipa_rapidoc::RapiDoc;
use utoipa_redoc::{Redoc, Servable};
use utoipa_swagger_ui::SwaggerUi;

use crate::handler::{
    auth::*, branches::*, data::*, data_search::*, docs::*,
    global_id_mapping::*, image::*, ingredient_catalog::*, live::*,
    organization::*, property::*, record_context::*,
    repo_backend::transfer::*, repo_backend::*, repo_templates::*,
    repository::*, repository_views::*, share_link::*, source::*,
    translation::*,
};

// TODO: add English comment
#[derive(OpenApi)]
#[openapi(
    paths(
        health_check,
        sign_in,
        view_organization,
        create_organization,
        update_organization,
        delete_organization,
        view_repo,
        create_repo,
        update_repo,
        delete_repo,
        change_repo_username,
        search_repo,
        preview_git_transfer,
        transfer_git_repository,
        list_markdown,
        read_markdown,
        read_notebook,
        import_notebooks,
        save_notebook,
        save_markdown,
        describe_dataset,
        preview_dataset,
        view_data,
        list_repository_views,
        create_repository_view,
        update_repository_view,
        delete_repository_view,
        list_repo_templates,
        get_repo_template,
        draft_repo_template,
        publish_repo_template,
        update_repo_template,
        unpublish_repo_template,
        install_repo_template,
        list_record_branches,
        create_record_branch,
        get_record_branch,
        edit_record_branch,
        review_record_branch,
        list_record_relations,
        get_repo_features,
        list_record_versions,
        view_record_version,
        restore_record_version,
        view_data_markdown,
        workflow_document,
        view_data_list,
        list_docs,
        view_doc,
        view_doc_markdown,
        view_doc_og_image,
        view_repo_og_image,
        list_doc_languages,
        get_published_languages,
        set_published_languages,
        run_translations,
        get_glossary,
        set_glossary,
        view_data_parquet,
        add_data,
        update_data,
        upsert_data,
        delete_data,
        search_data,
        search_data_index,
        list_data_tree,
        get_properties,
        get_property,
        add_property,
        update_property,
        delete_property,
        get_source,
        find_sources,
        create_source,
        update_source,
        delete_source,
        get_global_id_mapping,
        upload_image,
        view_image,
        authorize_live,
        checkpoint_live,
        create_share_link,
        list_share_links,
        revoke_share_link,
        view_shared_data,
        slack_unfurl_projection,
    ),
    components(schemas(
        crate::handler::auth::SignInRequest,
        crate::handler::auth::SignInResponse,
        crate::handler::auth::UserResponse,
        crate::handler::types::OrganizationResponse,
        crate::handler::types::CreateOrganizationRequest,
        crate::handler::types::UpdateOrganizationRequest,
        crate::handler::types::RepoResponse,
        crate::handler::types::CreateRepoRequest,
        crate::handler::types::UpdateRepoRequest,
        crate::handler::types::ChangeRepoUsernameRequest,
        crate::handler::types::SearchRepoQuery,
        crate::handler::types::DataListResponse,
        crate::handler::types::DataResponse,
        crate::domain::repository_view::RepositoryView,
        crate::domain::repository_view::RepositoryViewDefinition,
        crate::usecase::repository_views::RepositoryViewList,
        crate::domain::repo_template::TemplateManifest,
        crate::domain::repo_template::TemplateRepo,
        crate::domain::repo_template::TemplateProperty,
        crate::domain::repo_template::TemplateBody,
        crate::domain::repo_template::TemplateCategory,
        crate::usecase::repo_templates::TemplateCard,
        crate::usecase::repo_templates::TemplatePublisher,
        crate::usecase::repo_templates::TemplateDetail,
        crate::usecase::repo_templates::TemplatePage,
        crate::usecase::repo_templates::TemplateContent,
        crate::usecase::repo_templates::TemplateDraft,
        crate::usecase::repo_templates::DraftWarning,
        crate::usecase::install_repo_template::InstallTemplate,
        crate::usecase::install_repo_template::InstallTemplateRepo,
        crate::usecase::install_repo_template::InstalledTemplateRepo,
        crate::handler::repo_templates::TemplateDraftRequest,
        crate::handler::repo_templates::TemplateInstallResponse,
        crate::usecase::branches::CreateBranchRequest,
        crate::usecase::branches::BranchFieldInput,
        crate::usecase::branches::ConflictChoice,
        crate::usecase::branches::BranchEdit,
        crate::usecase::branches::BranchRecordRequest,
        crate::usecase::branches::ProposalAction,
        crate::usecase::branches::BranchActionRequest,
        crate::usecase::branches::BranchSummary,
        crate::usecase::branches::BranchPage,
        crate::usecase::branches::BranchReviewItem,
        crate::usecase::branches::BranchField,
        crate::usecase::branches::BranchRecordDetail,
        crate::usecase::branches::BranchDetail,
        crate::usecase::record_context::Relations,
        crate::usecase::record_context::RecordLink,
        crate::usecase::record_context::LinkDetails,
        crate::usecase::record_context::LinkStatus,
        crate::usecase::record_context::LinkRef,
        crate::usecase::record_context::LinkDependency,
        crate::handler::record_context::RepoFeatures,
        crate::usecase::record_context::ProposalLink,
        RecordVersionHeader,
        RecordVersions,
        RecordVersionDetail,
        VersionProperty,
        RestoreVersionRequest,
        crate::handler::types::ParquetResponse,
        crate::handler::types::AddDataRequest,
        crate::handler::types::UpdateDataRequest,
        crate::handler::types::UpsertDataRequest,
        crate::handler::types::SearchDataQuery,
        crate::handler::types::DataPaginationQuery,
        crate::handler::data_search::DataSearchParams,
        crate::handler::data_search::DataSearchResponse,
        crate::handler::data_search::DataSearchHitResponse,
        crate::handler::data_search::DataTreeResponse,
        crate::usecase::data_search::DataTreeEntry,
        value_object::OffsetPaginator,
        crate::handler::types::PropertyResponse,
        crate::handler::types::PropertySelectOptionResponse,
        crate::handler::types::AddPropertyRequest,
        crate::handler::types::UpdatePropertyRequest,
        crate::handler::translation::PublishedLanguagesResponse,
        crate::handler::translation::SetPublishedLanguagesRequest,
        crate::handler::translation::RunTranslationsResponse,
        crate::handler::translation::TranslationOutcomeResponse,
        crate::handler::translation::GlossaryResponse,
        crate::handler::translation::SetGlossaryRequest,
        crate::handler::translation::GlossaryTermPayload,
        crate::handler::types::SourceResponse,
        crate::handler::types::CreateSourceRequest,
        crate::handler::types::UpdateSourceRequest,
        crate::handler::global_id_mapping::GlobalIdMappingResponse,
        crate::handler::image::ImageResponse,
        crate::handler::live::LiveAuthorizeRequest,
        crate::handler::live::LiveAuthorizationResponse,
        crate::handler::live::LiveBodyFormat,
        crate::handler::live::LiveCheckpointRequest,
        crate::handler::live::LiveCheckpointResponse,
        crate::handler::share_link::CreateShareLinkRequest,
        crate::handler::share_link::CreateShareLinkResponse,
        crate::handler::share_link::ShareLinkResponse,
        crate::handler::share_link::ShareLinkListResponse,
        crate::handler::share_link::SharedDataResponse,
        crate::handler::share_link::SlackUnfurlProjectionRequest,
        crate::handler::share_link::SlackUnfurlProjectionResponse,
        crate::handler::share_link::SlackUnfurlProjectionKind,
        crate::handler::share_link::SlackUnfurlNoUnfurlReason,
    ))
)]
pub struct ApiDoc;

// TODO: add English comment
#[utoipa::path(
    get,
    path = "/health",
    responses(
        (status = 200, description = "OK")
    )
)]
pub async fn health_check() -> &'static str {
    "OK"
}

pub fn create_openapi_router() -> OpenApiRouter<()> {
    OpenApiRouter::new()
        .routes(routes!(health_check))
        .routes(routes!(sign_in))
        .routes(routes!(add_property))
        .routes(routes!(update_property))
        .routes(routes!(view_organization))
        .routes(routes!(create_organization))
        .routes(routes!(update_organization, delete_organization))
        .routes(routes!(view_repo))
        .routes(routes!(create_repo))
        .routes(routes!(update_repo))
        .routes(routes!(delete_repo))
        .routes(routes!(change_repo_username))
        .routes(routes!(search_repo))
        .routes(routes!(preview_git_transfer))
        .routes(routes!(transfer_git_repository))
        .routes(routes!(list_markdown))
        .routes(routes!(read_markdown))
        .routes(routes!(read_notebook))
        .routes(
            routes!(import_notebooks)
                .layer(DefaultBodyLimit::max(5 * 1024 * 1024)),
        )
        .routes(
            routes!(save_notebook)
                .layer(DefaultBodyLimit::max(5 * 1024 * 1024)),
        )
        .routes(
            routes!(save_markdown)
                .layer(DefaultBodyLimit::max(7 * 1024 * 1024)),
        )
        .routes(routes!(describe_dataset))
        .routes(routes!(preview_dataset))
        .routes(routes!(view_data))
        .routes(routes!(list_repository_views, create_repository_view))
        .routes(routes!(update_repository_view, delete_repository_view))
        .routes(routes!(list_repo_templates))
        .routes(routes!(get_repo_template))
        .routes(routes!(draft_repo_template).layer(template_body_limit()))
        .routes(routes!(publish_repo_template).layer(template_body_limit()))
        .routes(
            routes!(update_repo_template, unpublish_repo_template)
                .layer(template_body_limit()),
        )
        .routes(routes!(install_repo_template).layer(template_body_limit()))
        .routes(routes!(list_record_branches, create_record_branch))
        .routes(routes!(get_record_branch))
        .routes(routes!(edit_record_branch))
        .routes(routes!(review_record_branch))
        .routes(routes!(list_record_relations))
        .routes(routes!(get_repo_features))
        .routes(routes!(list_record_versions))
        .routes(routes!(view_record_version))
        .routes(routes!(restore_record_version))
        .routes(routes!(view_data_markdown))
        .routes(routes!(workflow_document))
        .routes(routes!(view_data_list))
        .routes(routes!(view_data_parquet))
        .routes(routes!(add_data))
        .routes(routes!(update_data))
        .routes(routes!(upsert_data))
        .routes(routes!(delete_data))
        .routes(routes!(search_data))
        .routes(routes!(search_data_index))
        .routes(routes!(list_data_tree))
        .routes(routes!(get_properties))
        .routes(routes!(get_property))
        .routes(routes!(delete_property))
        .routes(routes!(get_source))
        .routes(routes!(find_sources))
        .routes(routes!(create_source))
        .routes(routes!(update_source))
        .routes(routes!(delete_source))
        .routes(routes!(get_global_id_mapping))
        .routes(routes!(create_ingredient_catalog))
        .routes(routes!(
            publish_ingredient_release,
            list_ingredient_releases
        ))
        .routes(routes!(get_ingredient_release))
        .routes(routes!(search_released_ingredients))
        .routes(routes!(get_released_ingredient))
        .routes(routes!(get_published_languages))
        .routes(routes!(set_published_languages))
        .routes(routes!(run_translations))
        .routes(routes!(get_glossary))
        .routes(routes!(set_glossary))
        .routes(routes!(authorize_live))
        .routes(
            routes!(checkpoint_live).layer(checkpoint_live_body_limit()),
        )
        .routes(routes!(create_share_link, list_share_links))
        .routes(routes!(revoke_share_link))
        .routes(routes!(view_shared_data))
        .routes(routes!(slack_unfurl_projection))
}

fn checkpoint_live_body_limit() -> DefaultBodyLimit {
    DefaultBodyLimit::max(LIVE_CHECKPOINT_REQUEST_MAX_BYTES)
}

pub fn create_router() -> axum::Router {
    let (router, api) = OpenApiRouter::with_openapi(ApiDoc::openapi())
        .merge(create_openapi_router())
        .split_for_parts();
    router
        .merge(
            SwaggerUi::new("/v1beta/swagger-ui")
                .url("/v1beta/api-docs/openapi.json", api.clone()),
        )
        .merge(Redoc::with_url("/v1beta/redoc", api.clone()))
        // There is no need to create `RapiDoc::with_openapi` because the OpenApi is served
        // via SwaggerUi instead we only make rapidoc to point to the existing doc.
        .merge(
            RapiDoc::new("/v1beta/api-docs/openapi.json")
                .path("/v1beta/rapidoc"),
        )
}

pub fn codegen() -> Result<(), Box<dyn std::error::Error>> {
    let router = create_openapi_router();
    let api_doc = ApiDoc::openapi();
    let merged = OpenApiRouter::with_openapi(api_doc).merge(router);
    let api = merged.get_openapi();
    let json = api.to_json().unwrap();

    // TODO: add English comment
    let yaml_path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("library.openapi.yaml");

    // TODO: add English comment
    let json_value: serde_json::Value = serde_json::from_str(&json)?;

    // TODO: add English comment
    let yaml_content = serde_yaml::to_string(&json_value)?;

    // TODO: add English comment
    fs::write(&yaml_path, yaml_content)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::post,
        Json, Router,
    };
    use tower::util::ServiceExt;

    #[test]
    fn repository_view_routes_expose_member_reads_and_conditional_writes() {
        let router = OpenApiRouter::with_openapi(ApiDoc::openapi())
            .merge(create_openapi_router());
        let paths = &router.get_openapi().paths.paths;
        let collection = &paths["/v1beta/repos/{org}/{repo}/views"];
        assert!(collection.get.is_some() && collection.post.is_some());
        let item = &paths["/v1beta/repos/{org}/{repo}/views/{view_id}"];
        for operation in
            [item.put.as_ref().unwrap(), item.delete.as_ref().unwrap()]
        {
            assert!(operation.responses.responses.contains_key("409"));
            assert!(operation
                .parameters
                .as_ref()
                .unwrap()
                .iter()
                .any(|p| p.name == "revision"));
        }
    }

    #[test]
    fn template_routes_separate_public_reads_from_publishing() {
        let router = create_openapi_router();
        let paths = &router.get_openapi().paths.paths;
        for path in ["/v1beta/templates", "/v1beta/templates/{template_id}"]
        {
            let item = &paths[path];
            assert!(item.get.is_some());
            assert!(item.post.is_none() && item.put.is_none());
        }
        for path in ["templates", "template-drafts", "template-installs"] {
            assert!(paths[&format!("/v1beta/orgs/{{org}}/{path}")]
                .post
                .is_some());
        }
        let item = &paths["/v1beta/orgs/{org}/templates/{template_id}"];
        for operation in
            [item.put.as_ref().unwrap(), item.delete.as_ref().unwrap()]
        {
            assert!(operation.responses.responses.contains_key("409"));
        }
        // Panics on a conflicting pattern.
        let _ = create_router();
    }

    /// The upsert route has to survive two conversions that silently drop it:
    /// `routes!` must find a `#[utoipa::path]` for it, and utoipa-axum must
    /// rewrite `{data_id}` into axum's own parameter syntax. A path that fails
    /// either becomes a 404 at runtime, which is exactly the failure the
    /// endpoint exists to prevent.
    #[test]
    fn the_data_upsert_route_is_registered() {
        let api = OpenApiRouter::with_openapi(ApiDoc::openapi())
            .merge(create_openapi_router())
            .get_openapi()
            .clone();

        let path = api
            .paths
            .paths
            .get("/v1beta/repos/{org}/{repo}/data/{data_id}/upsert")
            .expect("the upsert path must reach the OpenAPI document");
        assert!(path.put.is_some(), "upsert is a PUT");

        // Building the axum router panics on a conflicting route pattern, so
        // this also proves `/data/:data_id/upsert` and the `/md` sibling can
        // coexist.
        let _ = create_router();
    }

    #[test]
    fn private_notebook_import_is_a_separate_post_route() {
        let router = create_openapi_router();
        let path = &router.get_openapi().paths.paths
            ["/v1beta/repos/{org}/{repo}/notebooks/import"];
        let import = path.post.as_ref().unwrap();
        assert!(import.request_body.is_some());
        for status in ["200", "400", "401", "403", "404", "409", "413"] {
            assert!(import.responses.responses.contains_key(status));
        }
        let _ = create_router();
    }

    #[test]
    fn notebook_read_and_commit_share_a_route() {
        let router = create_openapi_router();
        let path = router
            .get_openapi()
            .paths
            .paths
            .get("/v1beta/repos/{org}/{repo}/notebook")
            .unwrap();
        assert!(path.get.is_some());
        let commit = path.put.as_ref().expect("notebook updates use PUT");
        assert!(commit.request_body.is_some());
        assert!(commit.responses.responses.contains_key("409"));
    }

    /// The share-link routes sit under path patterns that already carry
    /// captures — `/data/{data_id}/share-links` beside `/md` and
    /// `/upsert`, and `/share-links/{share_link_id}` beside
    /// `/data/{data_id}`. A pattern axum reads as conflicting makes
    /// `create_router` panic, and one utoipa-axum fails to rewrite
    /// becomes a 404 nobody notices until a link stops opening.
    #[test]
    fn the_share_link_routes_are_registered() {
        let api = OpenApiRouter::with_openapi(ApiDoc::openapi())
            .merge(create_openapi_router())
            .get_openapi()
            .clone();

        let links = api
            .paths
            .paths
            .get("/v1beta/repos/{org}/{repo}/data/{data_id}/share-links")
            .expect("the share-link path must reach the OpenAPI document");
        assert!(links.post.is_some(), "minting a link is a POST");
        assert!(links.get.is_some(), "listing links is a GET");

        let one = api
            .paths
            .paths
            .get("/v1beta/repos/{org}/{repo}/share-links/{share_link_id}")
            .expect("the revoke path must reach the OpenAPI document");
        assert!(one.delete.is_some(), "revoking a link is a DELETE");

        // Redeeming a token names no organization: the token is the only
        // thing the caller has.
        let redeem = api
            .paths
            .paths
            .get("/v1beta/share/{token}")
            .expect("the redeem path must reach the OpenAPI document");
        assert!(redeem.get.is_some(), "redeeming a token is a GET");

        let slack_unfurl = api
            .paths
            .paths
            .get("/internal/slack/unfurl-projection")
            .expect(
                "the Slack unfurl path must reach the OpenAPI document",
            );
        assert!(
            slack_unfurl.post.is_some(),
            "Slack unfurl projection is a POST"
        );

        // Building the axum router panics on a conflicting pattern.
        let _ = create_router();
    }

    #[tokio::test]
    async fn checkpoint_body_limit_accepts_worker_payload_and_rejects_larger_request(
    ) {
        async fn probe(
            Json(_payload): Json<serde_json::Value>,
        ) -> StatusCode {
            StatusCode::NO_CONTENT
        }

        let router = Router::new().route(
            "/checkpoint",
            post(probe).layer(checkpoint_live_body_limit()),
        );
        let payload = serde_json::json!({
            "property_id": "prop_01hmp05xtq6fs5mmk8fg125cy7",
            "operation_id": "live-test",
            "expected_record_version": "1",
            "format": "markdown",
            "body": "x".repeat(LIVE_CHECKPOINT_BODY_MAX_BYTES),
        });
        let payload = serde_json::to_vec(&payload).unwrap();
        let response = router
            .clone()
            .oneshot(
                Request::post("/checkpoint")
                    .header("content-type", "application/json")
                    .body(Body::from(payload))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);

        let oversized = vec![b'0'; LIVE_CHECKPOINT_REQUEST_MAX_BYTES + 1];
        let response = router
            .oneshot(
                Request::post("/checkpoint")
                    .header("content-type", "application/json")
                    .body(Body::from(oversized))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
