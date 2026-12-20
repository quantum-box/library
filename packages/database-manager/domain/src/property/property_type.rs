use crate::DatabaseId;
use derive_getters::Getters;
use derive_new::new;
use serde::Deserialize;
use serde::Serialize;
use strum::{Display, EnumString};
use util::def_id;
use util::macros::*;
use value_object::{Identifier, Text};

use super::{LegacyPropertyTypeReader, PropertyTypeRef};
use super::{TypeDecimal, TypeFormula, TypeQuantity, TypeRollup};

/// A known built-in type and its configuration. The kernel also exports this
/// enum as `PropertyConfig`. Unknown versions stay in `ResolvedPropertyConfig`.
#[derive(
    Debug,
    Clone,
    PartialEq,
    Default,
    EnumString,
    Display,
    strum::EnumDiscriminants,
)]
#[strum_discriminants(
    name(PropertyKind),
    derive(Hash, strum::VariantArray)
)]
#[strum(serialize_all = "SCREAMING_SNAKE_CASE")]
pub enum PropertyType {
    #[default]
    String,
    Integer,
    Html,
    Markdown,
    Relation(TypeRelation),
    Select(TypeSelect),
    MultiSelect(TypeMultiSelect),
    Id(TypeId),
    Location(TypeLocation),
    Date(TypeDate),
    Image,
    /// A block document. Its value encoding is versioned independently.
    RichText,
    /// A two-state flag stored canonically as a JSON boolean.
    Boolean,
    /// A user in the organization that owns this database.
    Member,
    Decimal(TypeDecimal),
    Quantity(TypeQuantity),
    Formula(TypeFormula),
    Rollup(TypeRollup),
}

impl PropertyType {
    /// The kind is derived from the configured type, with no default
    /// configuration needed to identify a variant.
    pub fn kind(&self) -> PropertyKind {
        PropertyKind::from(self)
    }

    pub fn is_computed(&self) -> bool {
        self.kind().is_computed()
    }

    /// Rollups can aggregate numeric inputs, including local formulas.
    pub fn is_rollup_target(&self) -> bool {
        matches!(self, Self::Integer | Self::Decimal(_) | Self::Formula(_))
    }

    pub fn is_auto_generated_id(&self) -> bool {
        matches!(self, Self::Id(id) if id.auto_generate)
    }

    pub fn is_parent(&self) -> bool {
        matches!(self, Self::Relation(relation) if relation.parent)
    }

    /// Decode a stored definition, including rows written before current
    /// configuration checks. Clients supplying a new config use from_input.
    pub fn from_meta(
        typ: &str,
        meta: serde_json::Value,
    ) -> errors::Result<Self> {
        LegacyPropertyTypeReader::decode_type(typ, meta)
    }

    /// Decode the existing wire names and enforce current write rules.
    pub fn from_input(
        typ: &str,
        meta: serde_json::Value,
    ) -> errors::Result<Self> {
        let config = Self::from_meta(typ, meta)?;
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> errors::Result<()> {
        self.handler().validate_config(self)
    }

    pub fn get_meta(&self) -> errors::Result<serde_json::Value> {
        self.handler().encode_config(self)
    }

    /// The stable type identity for new storage and API envelopes.
    pub fn canonical_type_ref(&self) -> PropertyTypeRef {
        self.type_ref()
    }

    /// Return an owned config for a definition that outlives this Property.
    pub fn canonical_config(&self) -> Self {
        self.clone()
    }
}

// Preserve conversions between the compatibility and kernel names.
impl From<&PropertyType> for PropertyType {
    fn from(value: &PropertyType) -> Self {
        value.clone()
    }
}

def_id!(SelectItemId, "op_");

#[derive(Debug, Clone, PartialEq, Getters, Serialize, Deserialize, new)]
pub struct SelectItem {
    id: SelectItemId,
    key: Identifier,
    name: Text,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TypeRelation {
    pub database_id: DatabaseId,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub parent: bool,
}

impl TypeRelation {
    pub fn new(database_id: DatabaseId) -> Self {
        Self {
            database_id,
            parent: false,
        }
    }

    pub fn parent(database_id: DatabaseId) -> Self {
        Self {
            database_id,
            parent: true,
        }
    }
}

#[derive(
    Debug, Clone, PartialEq, Getters, Default, Serialize, Deserialize, new,
)]
pub struct TypeSelect {
    pub items: Vec<SelectItem>,
}

#[derive(
    Debug, Clone, PartialEq, Getters, Default, Serialize, Deserialize, new,
)]
pub struct TypeMultiSelect {
    pub items: Vec<SelectItem>,
}

#[derive(
    Debug, Clone, PartialEq, Getters, Default, Serialize, Deserialize, new,
)]
pub struct TypeId {
    /// Generate the canonical DataId when AddData accepts a new record. The
    /// caller may omit the value or send an empty value, but cannot override
    /// it. Adding the property does not backfill existing records.
    pub auto_generate: bool,
}

#[derive(
    Debug, Clone, PartialEq, Getters, Default, Serialize, Deserialize, new,
)]
pub struct TypeLocation {
    /// Default latitude value (optional)
    pub default_latitude: Option<f64>,
    /// Default longitude value (optional)
    pub default_longitude: Option<f64>,
}

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    EnumString,
    Display,
    Serialize,
    Deserialize,
)]
#[strum(serialize_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum DateFormat {
    #[default]
    Locale,
    MonthDayYear,
    DayMonthYear,
    YearMonthDay,
}

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    EnumString,
    Display,
    Serialize,
    Deserialize,
)]
#[strum(serialize_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum TimeFormat {
    TwelveHour,
    #[default]
    TwentyFourHour,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TypeDate {
    pub include_time: bool,
    pub date_format: DateFormat,
    pub time_format: TimeFormat,
}

#[cfg(test)]
mod tests {
    use super::*;
    use rstest::*;

    #[rstest]
    #[case(PropertyType::default(), "STRING")]
    #[case(PropertyType::String, "STRING")]
    #[case(PropertyType::Integer, "INTEGER")]
    #[case(PropertyType::Html, "HTML")]
    #[case(PropertyType::Markdown, "MARKDOWN")]
    #[case(
        PropertyType::Relation(TypeRelation::new(DatabaseId::default())),
        "RELATION"
    )]
    #[case(PropertyType::Select(TypeSelect::default()), "SELECT")]
    #[case(
        PropertyType::MultiSelect(TypeMultiSelect::default()),
        "MULTI_SELECT"
    )]
    #[case(PropertyType::Id(TypeId::default()), "ID")]
    #[case(PropertyType::Location(TypeLocation::default()), "LOCATION")]
    #[case(PropertyType::Date(TypeDate::default()), "DATE")]
    #[case(PropertyType::Image, "IMAGE")]
    #[case(PropertyType::RichText, "RICH_TEXT")]
    #[case(PropertyType::Member, "MEMBER")]
    #[case(PropertyType::Boolean, "BOOLEAN")]
    fn test_property_type_to_string(
        #[case] property_type: PropertyType,
        #[case] expected: &str,
    ) {
        assert_eq!(property_type.to_string(), expected.to_string());
    }
}
