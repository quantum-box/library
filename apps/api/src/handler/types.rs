use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use value_object::{Location, OffsetPaginator};

// TODO: add English comment
#[derive(Serialize, Deserialize, ToSchema)]
pub struct OrganizationResponse {
    pub id: String,
    pub name: String,
    pub username: String,
    pub description: Option<String>,
    pub website: Option<String>,
    pub repos: Vec<RepoResponse>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct RepoResponse {
    #[serde(default)]
    pub backend_kind: crate::domain::RepoBackendKind,
    /// Stable Database IDs, in the same order as GraphQL Repo.databases.
    #[serde(default)]
    pub databases: Vec<String>,
    pub id: String,
    pub name: String,
    pub username: String,
    pub description: Option<String>,
    pub is_public: bool,
    pub organization_id: String,
    pub org_username: String,
    pub public_docs_navigation_property_id: Option<String>,
}

impl From<&crate::domain::Repo> for RepoResponse {
    fn from(repo: &crate::domain::Repo) -> Self {
        Self {
            backend_kind: repo.backend().kind(),
            databases: repo
                .databases()
                .iter()
                .map(ToString::to_string)
                .collect(),
            id: repo.id().to_string(),
            name: repo.name().to_string(),
            username: repo.username().to_string(),
            description: repo
                .description()
                .as_ref()
                .map(ToString::to_string),
            is_public: *repo.is_public(),
            organization_id: repo.organization_id().to_string(),
            org_username: repo.org_username().to_string(),
            public_docs_navigation_property_id: repo
                .public_docs_navigation_property_id()
                .as_ref()
                .map(ToString::to_string),
        }
    }
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct DataListResponse {
    pub data: Vec<DataResponse>,
    pub paginator: OffsetPaginator,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct ParquetResponse {
    pub presigned_url: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DataResponse {
    pub id: String,
    pub name: String,
    /// Decimal Library record revision. Serialized as a string so clients do
    /// not lose precision when BIGINT values exceed JavaScript's safe range.
    pub record_version: String,
    /// Absolute URL that opens this document in the Library client, so
    /// integrators can link back without rebuilding the route themselves.
    /// Always points at the client, never at the older web app, and its
    /// origin comes from `LIBRARY_CLIENT_BASE_URL`.
    pub url: String,
    pub items: Vec<PropertyDataResponse>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct PropertyDataResponse {
    pub property_id: String,
    pub key: String,
    pub value: Option<PropertyDataValue>,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum PropertyDataValue {
    String(String),
    Integer(i32),
    Html(String),
    Markdown(String),
    Relation {
        database_id: String,
        data_id: Vec<String>,
    },
    Id(String),
    Select(String),
    MultiSelect(Vec<String>),
    Location(Location),
    /// YYYY-MM-DD or RFC 3339 date-time; responses use canonical UTC.
    Date(String),
    Image(String),
    /// A block document, carried as JSON text.
    RichText(String),
    Boolean(bool),
    Member(String),
    Decimal(String),
    Quantity(QuantityValue),
    Formula(ComputedResult),
    Rollup(ComputedResult),
    /// A capped plain-text rendering of a block document.
    ///
    /// What list endpoints return in place of `richText`, so that a page
    /// of records does not carry every body in full. Ask for the
    /// documents themselves with `?include_body=true`.
    RichTextPreview(TextPreviewResponse),
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct QuantityValue {
    pub value: String,
    pub unit: String,
}
impl From<database_manager::domain::QuantityValue> for QuantityValue {
    fn from(value: database_manager::domain::QuantityValue) -> Self {
        Self {
            value: value.value,
            unit: value.unit,
        }
    }
}
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ComputedResult {
    Ready { value: String },
    Null,
    Pending,
    Error { code: String },
}
impl From<database_manager::domain::ComputedValue> for ComputedResult {
    fn from(value: database_manager::domain::ComputedValue) -> Self {
        match value {
            database_manager::domain::ComputedValue::Ready { value } => {
                Self::Ready { value }
            }
            database_manager::domain::ComputedValue::Null => Self::Null,
            database_manager::domain::ComputedValue::Pending => {
                Self::Pending
            }
            database_manager::domain::ComputedValue::Error { code } => {
                Self::Error { code }
            }
        }
    }
}

/// A capped plain-text rendering of a body.
#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TextPreviewResponse {
    /// The leading text, at most `RICH_TEXT_PREVIEW_LIMIT` characters.
    pub text: String,
    /// Whether the body holds more text than `text` shows.
    pub truncated: bool,
}

/// How many characters a list endpoint's rich text preview holds.
pub use crate::usecase::data_search::RICH_TEXT_PREVIEW_LIMIT;

impl PropertyDataValue {
    /// Convert a stored value for a list response.
    ///
    /// Identical to `From` except that a rich text document becomes a
    /// capped preview: the renderings a listing would otherwise carry are
    /// unbounded, and a page of a hundred records multiplies them.
    pub fn for_list(
        value: database_manager::domain::PropertyDataValue,
    ) -> Self {
        match value {
            database_manager::domain::PropertyDataValue::RichText(
                document,
            ) => {
                let preview =
                    database_manager::domain::rich_text::plain_text_preview(
                        &document,
                        RICH_TEXT_PREVIEW_LIMIT,
                    );
                Self::RichTextPreview(TextPreviewResponse {
                    text: preview.text,
                    truncated: preview.truncated,
                })
            }
            other => other.into(),
        }
    }
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct PropertyResponse {
    pub config: Option<serde_json::Value>,
    pub id: String,
    /// Stable key used by API clients to identify this Property.
    pub name: String,
    /// Human-readable label shown in the user interface.
    pub display_name: String,
    pub property_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_generate: Option<bool>,
    /// Canonical target repository id of a `RELATION` property.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub database_id: Option<String>,
    /// Choices of a `SELECT` or `MULTI_SELECT` property.
    ///
    /// A stored value carries the option's id, not its label, so a client
    /// without this list has nothing to render but `op_...`. Absent for
    /// every other property type.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<PropertySelectOptionResponse>>,
    /// Whether new values for a Date property can include a time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_time: Option<bool>,
    /// Display format: locale, month_day_year, day_month_year, or
    /// year_month_day.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date_format: Option<String>,
    /// Display time format: twelve_hour or twenty_four_hour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_format: Option<String>,
}

/// One choice of a `SELECT` or `MULTI_SELECT` property.
#[derive(Serialize, Deserialize, ToSchema)]
pub struct PropertySelectOptionResponse {
    pub id: String,
    pub key: String,
    pub name: String,
}

impl From<&database_manager::domain::SelectItem>
    for PropertySelectOptionResponse
{
    fn from(item: &database_manager::domain::SelectItem) -> Self {
        Self {
            id: item.id().to_string(),
            key: item.key().to_string(),
            name: item.name().to_string(),
        }
    }
}

/// The choices a property offers, or `None` when it offers none.
pub fn property_select_options(
    property_type: &database_manager::domain::PropertyType,
) -> Option<Vec<PropertySelectOptionResponse>> {
    let items = match property_type {
        database_manager::domain::PropertyType::Select(select) => {
            &select.items
        }
        database_manager::domain::PropertyType::MultiSelect(select) => {
            &select.items
        }
        _ => return None,
    };
    Some(
        items
            .iter()
            .map(PropertySelectOptionResponse::from)
            .collect(),
    )
}

// TODO: add English comment
#[derive(Serialize, Deserialize, ToSchema)]
pub struct CreateOrganizationRequest {
    pub name: String,
    pub username: String,
    pub description: Option<String>,
    pub website: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdateOrganizationRequest {
    pub name: String,
    pub description: Option<String>,
    pub website: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct CreateRepoRequest {
    pub backend: Option<crate::domain::RepoBackend>,
    pub name: String,
    pub username: String,
    pub description: Option<String>,
    pub is_public: bool,
    pub database_id: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdateRepoRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub is_public: Option<bool>,
    pub tags: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct AddDataRequest {
    pub name: String,
    /// When this includes a Parent relation, the child-page link is also
    /// appended to the parent's RichText body.
    pub property_data: Vec<PropertyDataRequest>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct PropertyDataRequest {
    pub property_id: String,
    pub value: serde_json::Value,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdateDataRequest {
    pub name: String,
    pub property_data: Vec<PropertyDataRequest>,
    /// Only commit if the record is still at this decimal revision.
    #[serde(default, alias = "expectedRecordVersion")]
    pub expected_record_version: Option<String>,
}

/// Body of a create-or-update at a caller-supplied record id.
///
/// Same shape as `UpdateDataRequest`, kept separate so the two endpoints can
/// diverge without a silent change to the other's contract.
#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpsertDataRequest {
    pub name: String,
    pub property_data: Vec<PropertyDataRequest>,
    /// Append a child-page link when `property_data` sets a Parent relation.
    /// Omitted for API callers defaults to true; Library's editor opts out
    /// because it already inserts the link into the open body document.
    #[serde(default)]
    pub append_child_page_block: Option<bool>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct AddPropertyRequest {
    /// Required for relation. Use the target Repo's first Database ID.
    #[serde(default, alias = "databaseId")]
    pub database_id: Option<String>,
    /// Versioned kernel configuration for numeric and computed property types.
    #[serde(default)]
    pub config: Option<serde_json::Value>,
    /// Stable key used by API clients to identify this Property.
    pub name: String,
    /// Human-readable label; defaults to `name` when omitted.
    #[serde(default)]
    pub display_name: Option<String>,
    pub property_type: String,
    #[serde(default)]
    pub auto_generate: Option<bool>,
    /// Enable time input and storage for a Date property.
    #[serde(default)]
    pub include_time: Option<bool>,
    /// Date display format for a Date property.
    #[serde(default)]
    pub date_format: Option<String>,
    /// Time display format for a Date property.
    #[serde(default)]
    pub time_format: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdatePropertyRequest {
    #[serde(default)]
    pub config: Option<serde_json::Value>,
    #[serde(default)]
    pub property_type: Option<String>,
    /// New stable key used by API clients to identify this Property.
    #[serde(default)]
    pub name: Option<String>,
    /// New human-readable label shown in the user interface.
    #[serde(default)]
    pub display_name: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct ChangeRepoUsernameRequest {
    pub new_username: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct SourceResponse {
    pub id: String,
    pub repo_id: String,
    pub name: String,
    pub url: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct CreateSourceRequest {
    pub name: String,
    pub url: Option<String>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub struct UpdateSourceRequest {
    pub name: Option<String>,
    pub url: Option<Option<String>>,
}

// TODO: add English comment
#[derive(Serialize, Deserialize, ToSchema)]
pub struct SearchRepoQuery {
    /// Organization username to search in. Defaults to the organization named
    /// by the `x-operator-id` header.
    pub org: Option<String>,
    pub name: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Serialize, Deserialize, ToSchema, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SearchDataQuery {
    /// Data name to match exactly.
    pub name: String,
    /// 1-origin page number. Defaults to 1.
    #[param(minimum = 1)]
    #[schema(minimum = 1)]
    pub page: Option<u32>,
    /// Number of records per page. Defaults to 20 and is capped at 100.
    #[param(minimum = 1, maximum = 100)]
    #[schema(minimum = 1, maximum = 100)]
    pub page_size: Option<u32>,
    /// Return rich text documents in full instead of as previews.
    ///
    /// Off by default, the same as `data-list`: search is a listing too,
    /// and a page of full bodies is a response no client asked for.
    #[serde(default)]
    pub include_body: bool,
}

#[derive(Serialize, Deserialize, ToSchema, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DataPaginationQuery {
    /// 1-origin page number. The legacy `offset` alias is also interpreted as
    /// a page number and therefore must be at least 1.
    #[serde(alias = "offset")]
    #[param(minimum = 1)]
    #[schema(minimum = 1)]
    pub page: Option<u32>,
    /// Number of records per page. The legacy `limit` alias remains accepted.
    #[serde(alias = "limit")]
    #[param(minimum = 1, maximum = 100)]
    #[schema(minimum = 1, maximum = 100)]
    pub page_size: Option<u32>,
    /// Return rich text documents in full instead of as previews.
    ///
    /// Off by default: a listing is a listing, and a page of full bodies
    /// is a response no client asked for. Turn it on only when the caller
    /// genuinely needs every document, such as an export.
    #[serde(default)]
    pub include_body: bool,
}

use crate::usecase::{PropertyDataInputData, PropertyDataValueInputData};

pub(super) fn property_inputs(
    fields: Vec<PropertyDataRequest>,
) -> errors::Result<Vec<PropertyDataInputData>> {
    fields
        .into_iter()
        .map(|field| {
            Ok(PropertyDataInputData {
                property_id: field.property_id,
                value: convert_property_value(field.value)?,
            })
        })
        .collect()
}

pub fn convert_property_value(
    value: serde_json::Value,
) -> errors::Result<PropertyDataValueInputData> {
    use PropertyDataValueInputData as Input;
    Ok(match value {
        serde_json::Value::String(s) => Input::String(s),
        serde_json::Value::Number(n) => Input::Integer(n.to_string()),
        serde_json::Value::Bool(flag) => Input::Boolean(flag),
        // Never discard malformed members. In particular, a bare array
        // containing objects must not turn into a request to clear links.
        values @ serde_json::Value::Array(_) => Input::MultiSelect(
            serde_json::from_value(values)
                .map_err(errors::Error::invalid)?,
        ),
        serde_json::Value::Object(mut obj) => {
            if let Some(value) = obj.remove("member") {
                if !obj.is_empty() {
                    return Err(errors::Error::invalid(
                        "ambiguous Member input",
                    ));
                }
                return Ok(Input::Member(
                    serde_json::from_value(value).map_err(|_| {
                        errors::Error::invalid("member must be a user ID")
                    })?,
                ));
            }
            if let Some(value) = obj.remove("relation") {
                if !obj.is_empty() {
                    return Err(errors::Error::invalid(
                        "ambiguous Relation input",
                    ));
                }
                let ids = serde_json::from_value(value).map_err(|_| {
                    errors::Error::invalid(
                        "relation must be an array of record IDs",
                    )
                })?;
                return Ok(Input::Relation(ids));
            }
            if let Some(value) = obj.remove("location") {
                let point: Location = serde_json::from_value(value)
                    .map_err(errors::Error::invalid)?;
                return Ok(Input::Location(Location::new(
                    point.latitude(),
                    point.longitude(),
                )?));
            }
            if let Some(value) = obj.get("decimal").and_then(|v| v.as_str())
            {
                return Ok(Input::Decimal(value.into()));
            }
            if let Some(value) = obj.get("quantity") {
                return Ok(Input::Quantity(value.to_string()));
            }
            // Checked before the `html` fallback below, which stringifies
            // any unrecognized object and would otherwise silently swallow
            // every rich text write.
            if let Some(rich_text) = obj
                .get("richText")
                .or_else(|| obj.get("rich_text"))
                .and_then(|value| value.as_str())
            {
                Input::RichText(rich_text.to_string())
            } else if let Some(markdown) =
                obj.get("markdown").and_then(|value| value.as_str())
            {
                Input::Markdown(markdown.to_string())
            } else if let Some(html) =
                obj.get("html").and_then(|value| value.as_str())
            {
                Input::Html(html.to_string())
            } else if let Some(option_id) = obj
                .get("optionId")
                .or_else(|| obj.get("option_id"))
                .or_else(|| obj.get("select"))
                .and_then(|value| value.as_str())
            {
                // A Select carries exactly one option id, so a bare string
                // would be the obvious encoding -- but bare strings already
                // mean `String`, and this function only sees the JSON, never
                // the Property it is destined for. MultiSelect gets away with
                // a bare array because nothing else here is an array of
                // strings. Select has no such free slot, so it is tagged like
                // the rich text family. Must stay above the `html` fallback
                // below, which stringifies any unrecognized object.
                Input::Select(option_id.to_string())
            } else {
                // TODO: add English comment
                Input::Html(serde_json::to_string(&obj).unwrap_or_default())
            }
        }
        _ => Input::String("".to_string()),
    })
}

impl From<database_manager::domain::PropertyDataValue>
    for PropertyDataValue
{
    fn from(value: database_manager::domain::PropertyDataValue) -> Self {
        match value {
            database_manager::domain::PropertyDataValue::String(s) => {
                PropertyDataValue::String(s)
            }
            database_manager::domain::PropertyDataValue::Integer(i) => {
                PropertyDataValue::Integer(i)
            }
            database_manager::domain::PropertyDataValue::Html(s) => {
                PropertyDataValue::Html(s)
            }
            database_manager::domain::PropertyDataValue::Markdown(s) => {
                PropertyDataValue::Markdown(s)
            }
            database_manager::domain::PropertyDataValue::Relation(s, v) => {
                PropertyDataValue::Relation {
                    database_id: s.to_string(),
                    data_id: v.into_iter().map(|v| v.to_string()).collect(),
                }
            }
            database_manager::domain::PropertyDataValue::Id(s) => {
                PropertyDataValue::Id(s)
            }
            database_manager::domain::PropertyDataValue::Select(s) => {
                PropertyDataValue::Select(s.to_string())
            }
            database_manager::domain::PropertyDataValue::MultiSelect(s) => {
                PropertyDataValue::MultiSelect(
                    s.into_iter().map(|v| v.to_string()).collect(),
                )
            }
            database_manager::domain::PropertyDataValue::Location(s) => {
                PropertyDataValue::Location(s)
            }
            database_manager::domain::PropertyDataValue::Date(date) => {
                PropertyDataValue::Date(date.to_string())
            }
            database_manager::domain::PropertyDataValue::Image(url) => {
                PropertyDataValue::Image(url)
            }
            database_manager::domain::PropertyDataValue::Decimal(value) => {
                PropertyDataValue::Decimal(value)
            }
            database_manager::domain::PropertyDataValue::Quantity(
                value,
            ) => PropertyDataValue::Quantity(value.into()),
            database_manager::domain::PropertyDataValue::Formula(value) => {
                PropertyDataValue::Formula(value.into())
            }
            database_manager::domain::PropertyDataValue::Rollup(value) => {
                PropertyDataValue::Rollup(value.into())
            }
            database_manager::domain::PropertyDataValue::Member(id) => {
                PropertyDataValue::Member(id.to_string())
            }
            database_manager::domain::PropertyDataValue::Boolean(flag) => {
                PropertyDataValue::Boolean(flag)
            }
            database_manager::domain::PropertyDataValue::RichText(
                document,
            ) => PropertyDataValue::RichText(document.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tagged_option_id_becomes_a_select() {
        let value =
            convert_property_value(json!({ "optionId": "opt-1" })).unwrap();
        assert!(matches!(
            value,
            PropertyDataValueInputData::Select(ref id) if id == "opt-1"
        ));
    }

    #[test]
    fn snake_case_and_response_shaped_select_keys_are_accepted() {
        for body in [
            json!({ "option_id": "opt-1" }),
            json!({ "select": "opt-1" }),
        ] {
            let value = convert_property_value(body).unwrap();
            assert!(matches!(
                value,
                PropertyDataValueInputData::Select(ref id) if id == "opt-1"
            ));
        }
    }

    /// An empty option id is how a caller clears a Select, so it has to stay a
    /// `Select` rather than falling through to the stringify-as-Html arm.
    #[test]
    fn an_empty_option_id_still_reaches_the_select_arm() {
        let value =
            convert_property_value(json!({ "optionId": "" })).unwrap();
        assert!(matches!(
            value,
            PropertyDataValueInputData::Select(ref id) if id.is_empty()
        ));
    }

    /// The trap this arm's placement guards against: every unrecognized object
    /// is stringified into `Html`, so a Select tag added below that fallback
    /// would be accepted by the handler and then rejected against the Property.
    #[test]
    fn an_unknown_object_still_falls_back_to_html() {
        let value = convert_property_value(json!({ "somethingElse": "x" }))
            .unwrap();
        assert!(matches!(value, PropertyDataValueInputData::Html(_)));
    }

    /// A bare string is still a `String`; MultiSelect keeps its bare array.
    /// Both would collide with Select if it were untagged.
    #[test]
    fn select_tagging_leaves_the_untagged_encodings_alone() {
        assert!(matches!(
            convert_property_value(json!("opt-1")).unwrap(),
            PropertyDataValueInputData::String(_)
        ));
        assert!(matches!(
            convert_property_value(json!(["opt-1", "opt-2"])).unwrap(),
            PropertyDataValueInputData::MultiSelect(_)
        ));
    }

    #[test]
    fn malformed_values_never_turn_into_a_partial_write_or_empty_links() {
        for value in [
            json!([{"id":"data_1"}]),
            json!(["option", 12]),
            json!({"relation": ["data_1", null]}),
            json!({"relation": [], "html": "text"}),
            json!({"location": {"latitude": 91.0, "longitude": 0.0}}),
        ] {
            assert!(convert_property_value(value).is_err());
        }
    }

    fn document(text: &str) -> database_manager::domain::PropertyDataValue {
        database_manager::domain::PropertyDataValue::RichText(json!([{
            "type": "paragraph",
            "content": [{ "type": "text", "text": text }],
        }]))
    }

    #[test]
    fn a_list_value_carries_a_preview_instead_of_the_document() {
        let long = "x".repeat(RICH_TEXT_PREVIEW_LIMIT + 100);

        let value = PropertyDataValue::for_list(document(&long));

        let PropertyDataValue::RichTextPreview(preview) = value else {
            panic!("a listing must not carry the document");
        };
        assert_eq!(preview.text.chars().count(), RICH_TEXT_PREVIEW_LIMIT);
        assert!(preview.truncated);
    }

    #[test]
    fn a_short_body_is_not_reported_as_truncated() {
        let value = PropertyDataValue::for_list(document("Hello"));

        let PropertyDataValue::RichTextPreview(preview) = value else {
            panic!("a listing must not carry the document");
        };
        assert_eq!(preview.text, "Hello");
        assert!(!preview.truncated);
    }

    /// The preview is serialized under its own key, so a client reading
    /// `richText` sees the field is absent rather than a shortened body.
    #[test]
    fn a_preview_serializes_under_its_own_key() {
        let value = PropertyDataValue::for_list(document("Hello"));

        let json = serde_json::to_value(&value).expect("serializable");

        assert_eq!(
            json,
            json!({ "richTextPreview": { "text": "Hello", "truncated": false } })
        );
    }

    #[test]
    fn every_other_type_is_carried_through_unchanged() {
        let value = PropertyDataValue::for_list(
            database_manager::domain::PropertyDataValue::String(
                "Alpha".to_string(),
            ),
        );

        assert!(
            matches!(value, PropertyDataValue::String(text) if text == "Alpha")
        );
    }
}
