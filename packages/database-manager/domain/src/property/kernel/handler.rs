use std::cmp::Ordering;
use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use value_object::Location;

use crate::{
    DataId, DatabaseId, PropertyDataValue, SelectItemId, TypeDate,
    TypeMultiSelect, TypeSelect,
};

use super::{
    ConversionPolicy, IndexCapabilities, PropertyConfig, PropertyKind,
    PropertyReference, PropertyTypeRef, StorageClass,
    VALUE_ENCODING_VERSION_V1, ValueEncodingVersion,
};

/// Domain operations supplied by one compile-time built-in Property Type.
#[derive(Debug, Clone, Copy)]
pub struct BuiltinPropertyTypeHandler {
    kind: PropertyKind,
}

impl BuiltinPropertyTypeHandler {
    pub const fn new(kind: PropertyKind) -> Self {
        Self { kind }
    }

    pub const fn kind(&self) -> PropertyKind {
        self.kind
    }

    pub fn type_ref(&self) -> PropertyTypeRef {
        self.kind.type_ref()
    }

    pub const fn value_encoding_version(&self) -> ValueEncodingVersion {
        VALUE_ENCODING_VERSION_V1
    }

    pub const fn storage_class(&self) -> StorageClass {
        match self.kind {
            PropertyKind::String
            | PropertyKind::Html
            | PropertyKind::Markdown
            | PropertyKind::Id
            | PropertyKind::Image
            | PropertyKind::RichText => StorageClass::Text,
            PropertyKind::Integer => StorageClass::Integer,
            PropertyKind::Relation | PropertyKind::MultiSelect => {
                StorageClass::MultiReference
            }
            PropertyKind::Select | PropertyKind::Member => {
                StorageClass::Reference
            }
            PropertyKind::Location => StorageClass::Location,
            PropertyKind::Date => StorageClass::Date,
            PropertyKind::Boolean => StorageClass::Boolean,
            PropertyKind::Decimal
            | PropertyKind::Quantity
            | PropertyKind::Formula
            | PropertyKind::Rollup => StorageClass::Text,
        }
    }

    pub const fn index_capabilities(&self) -> IndexCapabilities {
        match self.kind {
            PropertyKind::Decimal
            | PropertyKind::Quantity
            | PropertyKind::Formula
            | PropertyKind::Rollup => IndexCapabilities {
                exact: false,
                range: false,
                full_text: false,
                sortable: false,
                unique: false,
                multi_value: false,
            },
            PropertyKind::String => IndexCapabilities {
                exact: true,
                range: false,
                full_text: true,
                sortable: true,
                unique: true,
                multi_value: false,
            },
            PropertyKind::Integer | PropertyKind::Date => {
                IndexCapabilities::scalar(true, false, true, true)
            }
            // The same flag or member can occur on many records.
            PropertyKind::Boolean | PropertyKind::Member => {
                IndexCapabilities::scalar(false, false, true, false)
            }
            PropertyKind::Html | PropertyKind::Markdown => {
                IndexCapabilities::content()
            }
            PropertyKind::Relation | PropertyKind::MultiSelect => {
                IndexCapabilities::multi_reference()
            }
            PropertyKind::Select => IndexCapabilities {
                exact: true,
                range: false,
                full_text: false,
                sortable: true,
                unique: true,
                multi_value: false,
            },
            PropertyKind::Id => IndexCapabilities {
                exact: true,
                range: false,
                full_text: false,
                sortable: true,
                unique: true,
                multi_value: false,
            },
            PropertyKind::Location => IndexCapabilities {
                exact: true,
                range: false,
                full_text: false,
                sortable: false,
                unique: false,
                multi_value: false,
            },
            PropertyKind::Image => IndexCapabilities {
                exact: true,
                range: false,
                full_text: false,
                sortable: false,
                unique: false,
                multi_value: false,
            },
            // Nothing, deliberately. A full-text index over the stored
            // document would match structural keys such as "paragraph" and
            // "backgroundColor", which is worse than no index. Indexing the
            // rendered text is a separate feature. IndexPolicy::None stays
            // legal, so the property is still declarable.
            PropertyKind::RichText => IndexCapabilities {
                exact: false,
                range: false,
                full_text: false,
                sortable: false,
                unique: false,
                multi_value: false,
            },
        }
    }

    pub fn validate_config(
        &self,
        config: &PropertyConfig,
    ) -> errors::Result<()> {
        if config.kind() != self.kind {
            return Err(errors::Error::invalid(format!(
                "property config {} does not belong to handler {}",
                config.type_ref(),
                self.type_ref()
            )));
        }

        match config {
            PropertyConfig::Decimal(config) => config.validate(),
            PropertyConfig::Quantity(config) => config.validate(),
            PropertyConfig::Formula(config) => config.validate(),
            PropertyConfig::Rollup(config) => config.validate(),
            PropertyConfig::Select(config) => validate_select_items(config),
            PropertyConfig::MultiSelect(config) => {
                validate_multi_select_items(config)
            }
            PropertyConfig::Location(config) => {
                if let Some(latitude) = config.default_latitude {
                    Location::new(latitude, 0.0)?;
                }
                if let Some(longitude) = config.default_longitude {
                    Location::new(0.0, longitude)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    pub fn validate_value(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<()> {
        self.validate_config(config)?;

        match (config, value) {
            (
                PropertyConfig::Decimal(config),
                PropertyDataValue::Decimal(value),
            ) => config.parse(value).map(|_| ()),
            (
                PropertyConfig::Quantity(config),
                PropertyDataValue::Quantity(value),
            ) => config.normalize(value).map(|_| ()),
            (
                PropertyConfig::Formula(config),
                PropertyDataValue::Formula(value),
            ) => validate_computed(&config.decimal, value),
            (
                PropertyConfig::Rollup(config),
                PropertyDataValue::Rollup(value),
            ) => validate_computed(&config.decimal, value),
            (PropertyConfig::Member, PropertyDataValue::Member(id)) => {
                if id.as_str().strip_prefix("us_").is_some_and(|suffix| {
                    !suffix.is_empty()
                        && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
                }) {
                    Ok(())
                } else {
                    Err(errors::Error::invalid(
                        "expected an organization user ID",
                    ))
                }
            }
            (PropertyConfig::String, PropertyDataValue::String(_))
            | (PropertyConfig::Integer, PropertyDataValue::Integer(_))
            | (PropertyConfig::Boolean, PropertyDataValue::Boolean(_))
            | (PropertyConfig::Id(_), PropertyDataValue::Id(_)) => Ok(()),
            (PropertyConfig::Html, PropertyDataValue::Html(value)) => {
                validate_max_bytes(value, 3_145_728, "HTML")
            }
            (
                PropertyConfig::Markdown,
                PropertyDataValue::Markdown(value),
            ) => validate_max_bytes(value, 65_535, "Markdown"),
            (
                PropertyConfig::Date(config),
                PropertyDataValue::Date(value),
            ) => validate_date(value, config.include_time),
            (PropertyConfig::Image, PropertyDataValue::Image(value)) => {
                validate_max_bytes(value, 2_048, "Image URL")
            }
            (
                PropertyConfig::Relation(relation),
                PropertyDataValue::Relation(database_id, targets),
            ) if database_id == &relation.database_id => {
                if relation.parent && targets.len() > 1 {
                    return Err(errors::Error::invalid(
                        "a Parent Property accepts at most one page",
                    ));
                }
                Ok(())
            }
            (
                PropertyConfig::Select(select),
                PropertyDataValue::Select(id),
            ) => validate_selected_id(select, id),
            (
                PropertyConfig::MultiSelect(select),
                PropertyDataValue::MultiSelect(ids),
            ) => {
                let mut unique = HashSet::new();
                for id in ids {
                    validate_multi_selected_id(select, id)?;
                    if !unique.insert(id.as_str()) {
                        return Err(errors::Error::invalid(format!(
                            "duplicate multi-select option id {id}"
                        )));
                    }
                }
                Ok(())
            }
            (
                PropertyConfig::RichText,
                PropertyDataValue::RichText(document),
            ) => validate_rich_text_document(document),
            (
                PropertyConfig::Location(_),
                PropertyDataValue::Location(location),
            ) => {
                Location::new(location.latitude(), location.longitude())?;
                Ok(())
            }
            _ => Err(errors::Error::invalid(format!(
                "property value does not match handler {}",
                self.type_ref()
            ))),
        }
    }

    pub fn encode_config(
        &self,
        config: &PropertyConfig,
    ) -> errors::Result<Value> {
        self.validate_config(config)?;
        match config {
            PropertyConfig::String
            | PropertyConfig::Integer
            | PropertyConfig::Html
            | PropertyConfig::Markdown
            | PropertyConfig::Image
            | PropertyConfig::RichText
            | PropertyConfig::Boolean
            | PropertyConfig::Member => Ok(Value::Null),
            PropertyConfig::Decimal(value) => to_json(value),
            PropertyConfig::Quantity(value) => to_json(value),
            PropertyConfig::Formula(value) => to_json(value),
            PropertyConfig::Rollup(value) => to_json(value),
            PropertyConfig::Relation(value) => to_json(value),
            PropertyConfig::Select(value) => to_json(value),
            PropertyConfig::MultiSelect(value) => to_json(value),
            PropertyConfig::Id(value) => to_json(value),
            PropertyConfig::Location(value) => to_json(value),
            PropertyConfig::Date(value)
                if value == &TypeDate::default() =>
            {
                Ok(Value::Null)
            }
            PropertyConfig::Date(value) => to_json(value),
        }
    }

    pub fn decode_config(
        &self,
        raw: Value,
    ) -> errors::Result<PropertyConfig> {
        let config = match self.kind {
            PropertyKind::Decimal => {
                PropertyConfig::Decimal(if raw.is_null() {
                    Default::default()
                } else {
                    from_json(raw)?
                })
            }
            PropertyKind::Quantity => {
                PropertyConfig::Quantity(if raw.is_null() {
                    Default::default()
                } else {
                    from_json(raw)?
                })
            }
            PropertyKind::Formula => {
                PropertyConfig::Formula(from_json(raw)?)
            }
            PropertyKind::Rollup => PropertyConfig::Rollup(from_json(raw)?),

            PropertyKind::String => {
                require_empty_config(&raw)?;
                PropertyConfig::String
            }
            PropertyKind::Integer => {
                require_empty_config(&raw)?;
                PropertyConfig::Integer
            }
            PropertyKind::Html => {
                require_empty_config(&raw)?;
                PropertyConfig::Html
            }
            PropertyKind::Markdown => {
                require_empty_config(&raw)?;
                PropertyConfig::Markdown
            }
            PropertyKind::Relation => {
                PropertyConfig::Relation(from_json(raw)?)
            }
            PropertyKind::Select => PropertyConfig::Select(from_json(raw)?),
            PropertyKind::MultiSelect => {
                PropertyConfig::MultiSelect(from_json(raw)?)
            }
            PropertyKind::Id => PropertyConfig::Id(from_json(raw)?),
            PropertyKind::Location => {
                PropertyConfig::Location(from_json(raw)?)
            }
            PropertyKind::Date => PropertyConfig::Date(if raw.is_null() {
                TypeDate::default()
            } else {
                from_json(raw)?
            }),
            PropertyKind::Image => {
                require_empty_config(&raw)?;
                PropertyConfig::Image
            }
            PropertyKind::RichText => {
                require_empty_config(&raw)?;
                PropertyConfig::RichText
            }
            PropertyKind::Member => {
                require_empty_config(&raw)?;
                PropertyConfig::Member
            }
            PropertyKind::Boolean => {
                require_empty_config(&raw)?;
                PropertyConfig::Boolean
            }
        };
        self.validate_config(&config)?;
        Ok(config)
    }

    pub fn encode_value(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<Value> {
        self.validate_value(config, value)?;
        match value {
            PropertyDataValue::Decimal(value) => to_json(value),
            PropertyDataValue::Quantity(value) => to_json(value),
            PropertyDataValue::Formula(value)
            | PropertyDataValue::Rollup(value) => to_json(value),
            PropertyDataValue::String(value)
            | PropertyDataValue::Html(value)
            | PropertyDataValue::Markdown(value)
            | PropertyDataValue::Id(value)
            | PropertyDataValue::Date(value)
            | PropertyDataValue::Image(value) => Ok(json!(value)),
            PropertyDataValue::Integer(value) => Ok(json!(value)),
            PropertyDataValue::Boolean(value) => Ok(json!(value)),
            PropertyDataValue::Member(id) => to_json(id),
            PropertyDataValue::Relation(database_id, data_ids) => {
                to_json(&RelationValue {
                    database_id: database_id.clone(),
                    data_ids: data_ids.clone(),
                })
            }
            PropertyDataValue::Select(value) => to_json(value),
            PropertyDataValue::MultiSelect(value) => to_json(value),
            PropertyDataValue::Location(value) => to_json(value),
            // Stored as the document itself, not as a JSON string, so the
            // canonical column holds a real array.
            PropertyDataValue::RichText(document) => Ok(document.clone()),
        }
    }

    pub fn decode_value(
        &self,
        config: &PropertyConfig,
        raw: Value,
    ) -> errors::Result<PropertyDataValue> {
        self.validate_config(config)?;
        let value = match self.kind {
            PropertyKind::Decimal => {
                PropertyDataValue::Decimal(from_json(raw)?)
            }
            PropertyKind::Quantity => {
                PropertyDataValue::Quantity(from_json(raw)?)
            }
            PropertyKind::Formula => {
                PropertyDataValue::Formula(from_json(raw)?)
            }
            PropertyKind::Rollup => {
                PropertyDataValue::Rollup(from_json(raw)?)
            }

            PropertyKind::String => {
                PropertyDataValue::String(from_json(raw)?)
            }
            PropertyKind::Integer => {
                PropertyDataValue::Integer(from_json(raw)?)
            }
            PropertyKind::Html => PropertyDataValue::Html(from_json(raw)?),
            PropertyKind::Markdown => {
                PropertyDataValue::Markdown(from_json(raw)?)
            }
            PropertyKind::Relation => {
                let relation: RelationValue = from_json(raw)?;
                PropertyDataValue::Relation(
                    relation.database_id,
                    relation.data_ids,
                )
            }
            PropertyKind::Select => {
                PropertyDataValue::Select(from_json(raw)?)
            }
            PropertyKind::MultiSelect => {
                PropertyDataValue::MultiSelect(from_json(raw)?)
            }
            PropertyKind::Id => PropertyDataValue::Id(from_json(raw)?),
            PropertyKind::Location => {
                PropertyDataValue::Location(from_json(raw)?)
            }
            PropertyKind::Date => PropertyDataValue::Date(from_json(raw)?),
            PropertyKind::Image => {
                PropertyDataValue::Image(from_json(raw)?)
            }
            PropertyKind::RichText => PropertyDataValue::RichText(raw),
            PropertyKind::Member => {
                PropertyDataValue::Member(from_json(raw)?)
            }
            PropertyKind::Boolean => {
                PropertyDataValue::Boolean(from_json(raw)?)
            }
        };
        self.validate_value(config, &value)?;
        Ok(value)
    }

    pub fn compare(
        &self,
        config: &PropertyConfig,
        left: &PropertyDataValue,
        right: &PropertyDataValue,
    ) -> errors::Result<Ordering> {
        self.validate_value(config, left)?;
        self.validate_value(config, right)?;

        let ordering = match (left, right) {
            (
                PropertyDataValue::Decimal(left),
                PropertyDataValue::Decimal(right),
            ) => {
                let PropertyConfig::Decimal(config) = config else {
                    unreachable!()
                };
                config.parse(left)?.cmp(&config.parse(right)?)
            }
            (
                PropertyDataValue::Quantity(left),
                PropertyDataValue::Quantity(right),
            ) => {
                let PropertyConfig::Quantity(config) = config else {
                    unreachable!()
                };
                config.compare(left, right)?
            }
            (PropertyDataValue::Formula(_), _)
            | (PropertyDataValue::Rollup(_), _) => {
                return Err(errors::Error::not_supported(
                    "computed values are not indexed",
                ));
            }
            (
                PropertyDataValue::String(left),
                PropertyDataValue::String(right),
            )
            | (
                PropertyDataValue::Html(left),
                PropertyDataValue::Html(right),
            )
            | (
                PropertyDataValue::Markdown(left),
                PropertyDataValue::Markdown(right),
            )
            | (PropertyDataValue::Id(left), PropertyDataValue::Id(right))
            | (
                PropertyDataValue::Date(left),
                PropertyDataValue::Date(right),
            )
            | (
                PropertyDataValue::Image(left),
                PropertyDataValue::Image(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::Integer(left),
                PropertyDataValue::Integer(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::Member(left),
                PropertyDataValue::Member(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::Boolean(left),
                PropertyDataValue::Boolean(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::Relation(left_database, left_ids),
                PropertyDataValue::Relation(right_database, right_ids),
            ) => left_database
                .cmp(right_database)
                .then_with(|| left_ids.cmp(right_ids)),
            (
                PropertyDataValue::Select(left),
                PropertyDataValue::Select(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::MultiSelect(left),
                PropertyDataValue::MultiSelect(right),
            ) => left.cmp(right),
            (
                PropertyDataValue::Location(left),
                PropertyDataValue::Location(right),
            ) => left.latitude().total_cmp(&right.latitude()).then_with(
                || left.longitude().total_cmp(&right.longitude()),
            ),
            // Ordering a document is not meaningful, but `compare` has no
            // failure path and the tail arm below is unreachable!(). The
            // canonical serialization is total, deterministic and reflexive,
            // which is all the contract requires; the order itself is stable
            // but arbitrary.
            (
                PropertyDataValue::RichText(left),
                PropertyDataValue::RichText(right),
            ) => left.to_string().cmp(&right.to_string()),
            _ => unreachable!("validated values match the same handler"),
        };
        Ok(ordering)
    }

    pub fn extract_references(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<Vec<PropertyReference>> {
        self.validate_value(config, value)?;
        let references = match value {
            PropertyDataValue::Relation(database_id, data_ids) => data_ids
                .iter()
                .cloned()
                .map(|data_id| PropertyReference::Data {
                    database_id: database_id.clone(),
                    data_id,
                })
                .collect(),
            PropertyDataValue::Member(id) => {
                vec![PropertyReference::Member(id.clone())]
            }
            PropertyDataValue::Select(id) => {
                vec![PropertyReference::SelectOption(id.clone())]
            }
            PropertyDataValue::MultiSelect(ids) => ids
                .iter()
                .cloned()
                .map(PropertyReference::SelectOption)
                .collect(),
            PropertyDataValue::Image(url) if !url.is_empty() => {
                vec![PropertyReference::ExternalUrl(url.clone())]
            }
            _ => vec![],
        };
        Ok(references)
    }

    pub fn conversion_policy(
        &self,
        target: &PropertyTypeRef,
    ) -> ConversionPolicy {
        let Some(target_kind) = PropertyKind::from_key(&target.key) else {
            return ConversionPolicy::Forbidden;
        };
        if target.version != super::PROPERTY_TYPE_VERSION_V1 {
            return ConversionPolicy::Forbidden;
        }
        if target_kind == self.kind {
            return ConversionPolicy::Identity;
        }
        // NOTE: declarative only -- nothing enforces this at runtime yet.
        // It is the spec a future conversion tool implements.
        match (self.kind, target_kind) {
            // Rendered through rich_text::to_markdown. An empty paragraph
            // and the editor-only props have no Markdown form.
            (PropertyKind::RichText, PropertyKind::Markdown) => {
                ConversionPolicy::ExplicitLossy
            }
            // Parsed through rich_text::from_markdown, a common subset.
            (PropertyKind::Markdown, PropertyKind::RichText) => {
                ConversionPolicy::ExplicitLossy
            }
            // Must precede the blanket arms below: a document is not
            // interchangeable with a scalar in either direction, and
            // otherwise RichText -> String would claim to be lossless.
            (PropertyKind::RichText, _) | (_, PropertyKind::RichText) => {
                ConversionPolicy::Forbidden
            }
            // Converting free text must never bypass organization membership validation.
            (_, PropertyKind::Member) => ConversionPolicy::Forbidden,
            (_, PropertyKind::String) => ConversionPolicy::ExplicitLossless,
            (PropertyKind::String, _) => {
                ConversionPolicy::ExplicitValidated
            }
            (PropertyKind::Html, PropertyKind::Markdown)
            | (PropertyKind::Markdown, PropertyKind::Html) => {
                ConversionPolicy::ExplicitLossy
            }
            (PropertyKind::Select, PropertyKind::MultiSelect)
            | (PropertyKind::MultiSelect, PropertyKind::Select) => {
                ConversionPolicy::ExplicitValidated
            }
            _ => ConversionPolicy::Forbidden,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RelationValue {
    database_id: DatabaseId,
    data_ids: Vec<DataId>,
}

fn validate_select_items(config: &TypeSelect) -> errors::Result<()> {
    validate_option_uniqueness(config.items())
}

/// The document envelope, checked shallowly on purpose.
///
/// Only "an array of objects that each name a type" is enforced. A deep
/// schema check would reject documents produced by a newer editor and turn
/// every editor upgrade into a write outage.
fn validate_rich_text_document(document: &Value) -> errors::Result<()> {
    const MAX_RICH_TEXT_BYTES: usize = 1_048_576;

    let blocks = document.as_array().ok_or_else(|| {
        errors::Error::invalid("rich text must be a JSON array of blocks")
    })?;
    for block in blocks {
        let is_block = block.as_object().is_some_and(|block| {
            block.get("type").is_some_and(Value::is_string)
        });
        if !is_block {
            return Err(errors::Error::invalid(
                "every rich text block must be an object with a type",
            ));
        }
    }
    validate_max_bytes(
        &document.to_string(),
        MAX_RICH_TEXT_BYTES,
        "Rich text",
    )
}

fn validate_max_bytes(
    value: &str,
    maximum: usize,
    label: &str,
) -> errors::Result<()> {
    if value.len() > maximum {
        Err(errors::Error::invalid(format!(
            "{label} exceeds the maximum size of {maximum} bytes"
        )))
    } else {
        Ok(())
    }
}

fn validate_date(value: &str, include_time: bool) -> errors::Result<()> {
    if let Ok(date) = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d") {
        if date.format("%Y-%m-%d").to_string() == value {
            return Ok(());
        }
        return Err(errors::Error::invalid(
            "date-only properties require the canonical YYYY-MM-DD format",
        ));
    }
    if !include_time {
        return Err(errors::Error::invalid(
            "date-only properties require the canonical YYYY-MM-DD format",
        ));
    }
    let datetime = chrono::DateTime::parse_from_rfc3339(value)
        .map_err(errors::Error::invalid)?;
    let canonical = datetime
        .with_timezone(&chrono::Utc)
        .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true);
    if canonical != value {
        return Err(errors::Error::invalid(
            "date-time values must use canonical UTC RFC 3339 format",
        ));
    }
    Ok(())
}

fn validate_multi_select_items(
    config: &TypeMultiSelect,
) -> errors::Result<()> {
    validate_option_uniqueness(config.items())
}

fn validate_option_uniqueness(
    items: &[crate::SelectItem],
) -> errors::Result<()> {
    let mut ids = HashSet::new();
    let mut keys = HashSet::new();
    for item in items {
        if !ids.insert(item.id().as_str()) {
            return Err(errors::Error::invalid(format!(
                "duplicate select option id {}",
                item.id()
            )));
        }
        if !keys.insert(item.key().to_string()) {
            return Err(errors::Error::invalid(format!(
                "duplicate select option key {}",
                item.key()
            )));
        }
    }
    Ok(())
}

fn validate_selected_id(
    config: &TypeSelect,
    id: &SelectItemId,
) -> errors::Result<()> {
    if config.items().iter().any(|item| item.id() == id) {
        Ok(())
    } else {
        Err(errors::Error::invalid(format!(
            "unknown select option id {id}"
        )))
    }
}

fn validate_multi_selected_id(
    config: &TypeMultiSelect,
    id: &SelectItemId,
) -> errors::Result<()> {
    if config.items().iter().any(|item| item.id() == id) {
        Ok(())
    } else {
        Err(errors::Error::invalid(format!(
            "unknown multi-select option id {id}"
        )))
    }
}

fn require_empty_config(raw: &Value) -> errors::Result<()> {
    if raw.is_null() {
        Ok(())
    } else {
        Err(errors::Error::invalid(
            "this property type requires a null config",
        ))
    }
}

fn to_json(value: &impl Serialize) -> errors::Result<Value> {
    serde_json::to_value(value).map_err(errors::Error::invalid)
}

fn from_json<T: for<'de> Deserialize<'de>>(
    raw: Value,
) -> errors::Result<T> {
    serde_json::from_value(raw).map_err(errors::Error::invalid)
}

fn validate_computed(
    config: &crate::TypeDecimal,
    value: &crate::ComputedValue,
) -> errors::Result<()> {
    if let crate::ComputedValue::Ready { value } = value {
        config.parse(value)?;
    }
    Ok(())
}
