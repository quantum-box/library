use super::library_executor_extractor::LibraryExecutor;
use crate::{
    app::LibraryApp,
    sdk_auth::SdkAuthApp,
    usecase::{
        parse_record_version,
        record_context::{
            ProposalLink, Relations, VersionComparison, VersionPage,
        },
        DataEdit, LibraryOrg, UpdateDataInputData, ViewDataInputData,
    },
};
use axum::{
    extract::{Extension, Path, Query},
    http::header,
    response::IntoResponse,
    Json,
};
use database_manager::{
    domain::{Data, Property, PropertyType},
    usecase::VersionSummary,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};
use tachyon_sdk::auth::{AuthApp, ExecutorAction};
use utoipa::ToSchema;

type RecordPath = (String, String, String);
type VersionPath = (String, String, String, String);

pub(super) fn private_json<T: Serialize>(body: T) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(body))
}

fn view_input<'a>(
    (org_username, repo_username, data_id): RecordPath,
    executor: &'a LibraryExecutor,
    org: &'a LibraryOrg,
) -> ViewDataInputData<'a> {
    ViewDataInputData {
        org_username,
        repo_username,
        data_id,
        executor,
        multi_tenancy: org,
    }
}

pub(super) async fn restore(
    app: &LibraryApp,
    input: &ViewDataInputData<'_>,
    caller: &dyn AuthApp,
    version: &str,
    expected: &str,
) -> errors::Result<(Data, Vec<Property>)> {
    let expected_version = parse_record_version(expected)?;
    let comparison = app
        .view_data
        .compare_version(input, caller, parse_record_version(version)?)
        .await?;
    app.update_data
        .execute(UpdateDataInputData {
            executor: input.executor,
            multi_tenancy: input.multi_tenancy,
            actor: input.executor.get_id(),
            org_username: &input.org_username,
            repo_username: &input.repo_username,
            data_id: &input.data_id,
            edit: DataEdit::Restore {
                comparison: &comparison,
                expected_version,
            },
        })
        .await
}

#[derive(Deserialize)]
pub struct RelationsQuery {
    cursor: Option<String>,
    #[serde(default)]
    details: bool,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/data/{data_id}/relations",
    params(("org" = String, Path), ("repo" = String, Path), ("data_id" = String, Path),
        ("cursor" = Option<String>, Query, description = "nextCursor from the previous page"),
        ("details" = Option<bool>, Query, description = "Also return each linked record's status, parent and dependencies")),
    responses((status = 200, description = "Readable incoming and outgoing links", body = Relations))
)]
pub async fn list_record_relations(
    Path(path): Path<RecordPath>,
    Query(params): Query<RelationsQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = if executor.is_none() {
        None
    } else {
        Some(executor.caller_auth_app(&sdk)?.auth_app())
    };
    Ok(private_json(
        app.view_data
            .relations(
                &view_input(path, &executor, &org),
                caller.as_deref(),
                params.cursor.as_deref(),
                params.details,
            )
            .await?,
    ))
}

/// Tachyon feature flag for the linked-record chips and table.
const LINKED_RECORDS_FLAG: &str = "feature.library.linked_records";

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepoFeatures {
    pub linked_records: bool,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/features",
    params(("org" = String, Path), ("repo" = String, Path)),
    responses((status = 200, description = "Features released to this organization", body = RepoFeatures))
)]
pub async fn get_repo_features(
    Path((org, _repo)): Path<(String, String)>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
) -> errors::Result<impl IntoResponse> {
    let mut linked_records = false;
    if !executor.is_none() {
        let organization = app
            .get_organization_by_username
            .execute(&org.parse()?)
            .await?
            .ok_or_else(|| errors::Error::not_found("organization"))?;
        let scope = app.org_scopes.scope_for(&organization).await;
        let caller = executor.caller_auth_app(&sdk)?.sdk_app();
        // A flag that cannot be read is off, and never breaks the page.
        linked_records = caller
            .feature_enabled(&executor, &scope, LINKED_RECORDS_FLAG)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(error = %error, "feature flag not evaluated");
                false
            });
    }
    Ok(private_json(RepoFeatures { linked_records }))
}

#[derive(Deserialize)]
pub struct VersionsQuery {
    before: Option<String>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecordVersionHeader {
    record_version: String,
    name: String,
    updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    proposal: Option<ProposalLink>,
}

impl From<&Data> for RecordVersionHeader {
    fn from(record: &Data) -> Self {
        Self {
            record_version: record.record_version().to_string(),
            name: record.name().to_string(),
            updated_at: record.updated_at().to_rfc3339(),
            proposal: None,
        }
    }
}

impl From<VersionSummary> for RecordVersionHeader {
    fn from(summary: VersionSummary) -> Self {
        Self {
            record_version: summary.version.to_string(),
            name: summary.name,
            updated_at: summary.updated_at.to_rfc3339(),
            proposal: None,
        }
    }
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecordVersions {
    current: RecordVersionHeader,
    items: Vec<RecordVersionHeader>,
    next_before: Option<String>,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/data/{data_id}/versions",
    params(("org" = String, Path), ("repo" = String, Path), ("data_id" = String, Path),
        ("before" = Option<String>, Query, description = "Exclusive decimal version cursor")),
    responses((status = 200, description = "Current revision and up to 25 previous revisions", body = RecordVersions),
        (status = 403, description = "Requires repository edit access"))
)]
pub async fn list_record_versions(
    Path(path): Path<RecordPath>,
    Query(params): Query<VersionsQuery>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let page = app
        .view_data
        .versions(
            &view_input(path, &executor, &org),
            caller.as_ref(),
            params
                .before
                .as_deref()
                .map(parse_record_version)
                .transpose()?,
        )
        .await?;
    Ok(private_json(RecordVersions::from(page)))
}

impl From<VersionPage> for RecordVersions {
    fn from(mut page: VersionPage) -> Self {
        let mut header = |summary: VersionSummary| RecordVersionHeader {
            proposal: page.proposals.remove(&summary.version),
            ..summary.into()
        };
        Self {
            current: header(page.current),
            items: page.items.into_iter().map(header).collect(),
            next_before: page
                .next_before
                .map(|version| version.to_string()),
        }
    }
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct VersionProperty {
    property_id: String,
    key: String,
    label: String,
    type_key: String,
    value: Option<Value>,
    current_value: Option<Value>,
    changed: bool,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecordVersionDetail {
    version: RecordVersionHeader,
    current: RecordVersionHeader,
    properties: Vec<VersionProperty>,
    /// Current readable target names by database ID and record ID.
    relation_names: BTreeMap<String, BTreeMap<String, String>>,
    compatible: bool,
}

#[utoipa::path(
    get, path = "/v1beta/repos/{org}/{repo}/data/{data_id}/versions/{version}",
    params(("org" = String, Path), ("repo" = String, Path),
        ("data_id" = String, Path), ("version" = String, Path)),
    responses((status = 200, description = "Archived inputs and their current values", body = RecordVersionDetail),
        (status = 403, description = "Requires repository edit access"),
        (status = 404, description = "Version unavailable"))
)]
pub async fn view_record_version(
    Path((org_name, repo, id, version)): Path<VersionPath>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let comparison = app
        .view_data
        .compare_version(
            &view_input((org_name, repo, id), &executor, &org),
            caller.as_ref(),
            parse_record_version(&version)?,
        )
        .await?;
    Ok(private_json(RecordVersionDetail::try_from(comparison)?))
}

impl TryFrom<VersionComparison> for RecordVersionDetail {
    type Error = errors::Error;

    fn try_from(comparison: VersionComparison) -> errors::Result<Self> {
        let VersionComparison {
            scope,
            archived,
            relation_names,
            compatible,
        } = comparison;
        let data = &scope.data;
        let mut properties = Vec::new();
        for (id, property) in archived.properties {
            let current = scope.properties.iter().find(|p| p.id() == &id);
            let current_value = match current.map(|p| p.property_type()) {
                None
                | Some(
                    PropertyType::Formula(_) | PropertyType::Rollup(_),
                ) => None,
                Some(typ) => data
                    .get_property_data(&id)
                    .and_then(|p| p.value())
                    .map(|value| value.encode_canonical(typ))
                    .transpose()?,
            };
            let value = property.value.map(|v| v.raw_value);
            properties.push(VersionProperty {
                property_id: id.to_string(),
                key: property.key,
                label: property.label,
                type_key: property.type_ref.key.as_str().into(),
                changed: value != current_value,
                value,
                current_value,
            });
        }
        Ok(Self {
            version: archived.summary.into(),
            current: data.into(),
            properties,
            relation_names,
            compatible,
        })
    }
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreVersionRequest {
    #[serde(alias = "expected_record_version")]
    expected_record_version: String,
}

#[utoipa::path(
    post, path = "/v1beta/repos/{org}/{repo}/data/{data_id}/versions/{version}/restore",
    request_body = RestoreVersionRequest,
    params(("org" = String, Path), ("repo" = String, Path),
        ("data_id" = String, Path), ("version" = String, Path)),
    responses((status = 200, description = "Restored as a new revision", body = RecordVersionHeader),
        (status = 403, description = "Requires repository edit access"),
        (status = 409, description = "Stale revision or incompatible schema"))
)]
pub async fn restore_record_version(
    Path((org_name, repo, id, version)): Path<VersionPath>,
    Extension(app): Extension<Arc<LibraryApp>>,
    Extension(sdk): Extension<Arc<SdkAuthApp>>,
    executor: LibraryExecutor,
    org: LibraryOrg,
    Json(request): Json<RestoreVersionRequest>,
) -> errors::Result<impl IntoResponse> {
    let caller = executor.caller_auth_app(&sdk)?.auth_app();
    let (restored, _) = restore(
        &app,
        &view_input((org_name, repo, id), &executor, &org),
        caller.as_ref(),
        &version,
        &request.expected_record_version,
    )
    .await?;
    Ok(private_json(RecordVersionHeader::from(&restored)))
}
