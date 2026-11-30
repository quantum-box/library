//! Property
//!
//! TODO: add English documentation

use super::*;
use std::fmt::Debug;
use util::macros::*;

mod property_type;
pub use property_type::*;
mod definition;
pub use definition::*;
mod schema_mutation;
pub use schema_mutation::*;

pub mod numeric;
pub use numeric::*;

mod kernel;
pub use kernel::*;

/// Rich text lives in the standalone `blocknote` crate (kept
/// dependency-light so it can be extracted as open source); this re-export
/// preserves the `domain::rich_text::` paths.
pub mod rich_text {
    pub use blocknote::{
        TextPreview, from_markdown, plain_text, plain_text_preview,
        to_html, to_markdown,
    };
}

pub const ID_PROPERTY_ALREADY_EXISTS: &str = "Id property already exists";
pub const RELATION_TARGET_DATABASE_IMMUTABLE: &str =
    "Relation target database is immutable after property creation";
pub const MAX_PROPERTY_NUM: u32 = 50;
pub const MAX_PROPERTY_KEY_LENGTH: usize = 64;
pub const MAX_PROPERTY_DISPLAY_NAME_LENGTH: usize = 255;

/// Derive a valid, unique API key from a user-facing property label.
///
/// Existing names in `used` are compared case-insensitively to match the
/// database collation used when reserving Property keys.
pub fn unique_property_key_for_label(
    label: &str,
    used: &mut std::collections::HashSet<String>,
) -> String {
    let mut normalized = String::new();
    let mut separator_pending = false;
    for character in label.trim().chars() {
        if character.is_ascii_alphanumeric() {
            if separator_pending
                && !normalized.is_empty()
                && !normalized.ends_with('_')
                && !normalized.ends_with('-')
            {
                normalized.push('_');
            }
            normalized.push(character);
            separator_pending = false;
        } else if character == '_' || character == '-' {
            if !normalized.is_empty() {
                normalized.push(character);
            } else {
                separator_pending = true;
            }
        } else {
            separator_pending = true;
        }
    }

    let normalized = normalized.trim_matches(['_', '-']);
    let mut base = if normalized.is_empty() {
        "property".to_string()
    } else {
        normalized.to_string()
    };
    if !base.as_bytes()[0].is_ascii_alphabetic() {
        base.insert_str(0, "property_");
    }
    base.truncate(MAX_PROPERTY_KEY_LENGTH);
    let trimmed_base = base.trim_end_matches(['_', '-']);
    base = if trimmed_base.is_empty() {
        "property".to_string()
    } else {
        trimmed_base.to_string()
    };

    let mut candidate = base.clone();
    let mut suffix = 2usize;
    while used
        .iter()
        .any(|existing| existing.eq_ignore_ascii_case(&candidate))
    {
        let ending = format!("_{suffix}");
        let prefix_length =
            MAX_PROPERTY_KEY_LENGTH.saturating_sub(ending.len());
        let prefix = &base[..base.len().min(prefix_length)];
        candidate =
            format!("{}{ending}", prefix.trim_end_matches(['_', '-']));
        suffix += 1;
    }
    used.insert(candidate.clone());
    candidate
}

/// Keep imported/user-provided labels within the domain limit and give blank
/// labels a readable fallback before they reach Property validation.
pub fn property_display_name_for_label(label: &str) -> String {
    let display_name = label
        .trim()
        .chars()
        .take(MAX_PROPERTY_DISPLAY_NAME_LENGTH)
        .collect::<String>();
    if display_name.is_empty() {
        "Property".to_string()
    } else {
        display_name
    }
}

/// Property names are API keys, so keep them portable across JSON, SQL, and
/// generated client code.
pub fn validate_property_key(key: &str) -> errors::Result<()> {
    let mut chars = key.chars();
    let valid_first =
        chars.next().is_some_and(|ch| ch.is_ascii_alphabetic());
    if !valid_first
        || key.len() > MAX_PROPERTY_KEY_LENGTH
        || !chars
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(errors::Error::invalid(format!(
            "Property key must start with an ASCII letter and contain only ASCII letters, digits, underscores, or hyphens (maximum {MAX_PROPERTY_KEY_LENGTH} characters)"
        )));
    }
    Ok(())
}

pub fn validate_property_display_name(name: &str) -> errors::Result<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(errors::Error::invalid(
            "Property display name is required",
        ));
    }
    if trimmed.chars().count() > MAX_PROPERTY_DISPLAY_NAME_LENGTH {
        return Err(errors::Error::invalid(format!(
            "Property display name must be at most {MAX_PROPERTY_DISPLAY_NAME_LENGTH} characters"
        )));
    }
    Ok(())
}

fn validate_select_option_update(
    current: &[SelectItem],
    requested: &[SelectItem],
) -> errors::Result<()> {
    let mut requested_ids = std::collections::HashSet::new();
    let mut requested_keys = std::collections::HashSet::new();
    for item in requested {
        if !requested_ids.insert(item.id()) {
            return Err(errors::Error::invalid(format!(
                "duplicate select option id {}",
                item.id()
            )));
        }
        if !requested_keys.insert(item.key().to_string()) {
            return Err(errors::Error::invalid(format!(
                "duplicate select option key {}",
                item.key()
            )));
        }
    }
    for item in current {
        if !requested_ids.contains(item.id()) {
            return Err(errors::Error::conflict(format!(
                "select option id {} cannot be removed while Property values may reference it",
                item.id()
            )));
        }
    }
    Ok(())
}

pub fn validate_property_type_addition(
    existing_properties: &[Property],
    new_property_type: &PropertyType,
) -> errors::Result<()> {
    if matches!(new_property_type, PropertyType::Id(_))
        && existing_properties.iter().any(|property| {
            matches!(property.property_type(), PropertyType::Id(_))
        })
    {
        return Err(errors::Error::conflict(ID_PROPERTY_ALREADY_EXISTS));
    }

    Ok(())
}

pub fn next_property_num(
    existing_properties: &[Property],
) -> errors::Result<u32> {
    (0..=MAX_PROPERTY_NUM)
        .find(|candidate| {
            existing_properties
                .iter()
                .all(|property| property.property_num() != candidate)
        })
        .ok_or_else(|| {
            errors::Error::business_logic(format!(
                "Property limit reached: {} slots are available",
                MAX_PROPERTY_NUM + 1
            ))
        })
}

/// Validate addition against canonical definitions, including definitions
/// whose key/version is newer than this binary.
pub fn validate_property_definition_addition(
    existing_definitions: &[PropertyDefinition],
    new_property_type: &PropertyType,
) -> errors::Result<()> {
    if matches!(new_property_type, PropertyType::Id(_))
        && existing_definitions.iter().any(|definition| {
            definition.type_ref().key.as_str() == PropertyKind::Id.key()
        })
    {
        return Err(errors::Error::conflict(ID_PROPERTY_ALREADY_EXISTS));
    }

    Ok(())
}

/// Find a legacy value-column slot without projecting opaque definitions into
/// a built-in `Property` type.
pub fn next_property_definition_num(
    existing_definitions: &[PropertyDefinition],
) -> errors::Result<u32> {
    (0..=MAX_PROPERTY_NUM)
        .find(|candidate| {
            existing_definitions
                .iter()
                .all(|definition| definition.property_num() != *candidate)
        })
        .ok_or_else(|| {
            errors::Error::business_logic(format!(
                "Property limit reached: {} slots are available",
                MAX_PROPERTY_NUM + 1
            ))
        })
}

def_id!(PropertyId, "prop_");

#[derive(Getters, Debug, Clone)]
pub struct Property {
    id: PropertyId,
    tenant_id: TenantId,
    database_id: DatabaseId,
    name: String,
    display_name: String,
    property_type: PropertyType,
    is_indexed: bool,
    property_num: u32,
    /// JSON metadata for property configuration (e.g., ext_github repos)
    meta_json: Option<String>,
}

impl Property {
    pub fn new(
        id: &PropertyId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        property_type: &PropertyType,
        is_indexed: bool,
        property_num: u32,
    ) -> Self {
        Self::new_with_display_name(
            id,
            tenant_id,
            database_id,
            name,
            name,
            property_type,
            is_indexed,
            property_num,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new_with_display_name(
        id: &PropertyId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        display_name: &str,
        property_type: &PropertyType,
        is_indexed: bool,
        property_num: u32,
    ) -> Self {
        Self::with_display_name_and_meta_json(
            id,
            tenant_id,
            database_id,
            name,
            display_name,
            property_type,
            is_indexed,
            property_num,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with_meta_json(
        id: &PropertyId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        property_type: &PropertyType,
        is_indexed: bool,
        property_num: u32,
        meta_json: Option<String>,
    ) -> Self {
        Self::with_display_name_and_meta_json(
            id,
            tenant_id,
            database_id,
            name,
            name,
            property_type,
            is_indexed,
            property_num,
            meta_json,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with_display_name_and_meta_json(
        id: &PropertyId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        display_name: &str,
        property_type: &PropertyType,
        is_indexed: bool,
        property_num: u32,
        meta_json: Option<String>,
    ) -> Self {
        let name: String = if name.is_empty() {
            format!("property{property_num}")
        } else {
            name.into()
        };
        let display_name = display_name.trim();
        Self {
            id: id.clone(),
            tenant_id: tenant_id.clone(),
            database_id: database_id.clone(),
            name: name.to_string(),
            display_name: if display_name.is_empty() {
                name.clone()
            } else {
                display_name.to_string()
            },
            property_type: property_type.clone(),
            is_indexed,
            property_num,
            meta_json,
        }
    }

    pub fn update(
        &self,
        name: Option<&str>,
        property_type: Option<&PropertyType>,
    ) -> errors::Result<Self> {
        self.update_with_meta_json(name, property_type, None)
    }

    pub fn update_with_meta_json(
        &self,
        name: Option<&str>,
        property_type: Option<&PropertyType>,
        meta_json: Option<Option<String>>,
    ) -> errors::Result<Self> {
        self.update_with_display_name_and_meta_json(
            name,
            None,
            property_type,
            meta_json,
        )
    }

    pub fn update_with_display_name_and_meta_json(
        &self,
        name: Option<&str>,
        display_name: Option<&str>,
        property_type: Option<&PropertyType>,
        meta_json: Option<Option<String>>,
    ) -> errors::Result<Self> {
        if let Some(name) = name {
            validate_property_key(name)?;
        }
        if let Some(display_name) = display_name {
            validate_property_display_name(display_name)?;
        }
        let property = self.update_property_type(property_type)?;

        Ok(Self {
            name: name
                .map(|s| s.to_string())
                .unwrap_or(property.name.clone()),
            display_name: display_name
                .map(|s| s.trim().to_string())
                .unwrap_or(property.display_name.clone()),
            meta_json: meta_json
                .unwrap_or_else(|| property.meta_json.clone()),
            ..property
        })
    }

    fn update_property_type(
        &self,
        property_type: Option<&PropertyType>,
    ) -> errors::Result<Self> {
        if let Some(property_type) = property_type {
            if let (
                PropertyType::Relation(current),
                PropertyType::Relation(requested),
            ) = (&self.property_type, property_type)
                && current.database_id != requested.database_id
            {
                return Err(errors::invalid!(
                    "{}",
                    RELATION_TARGET_DATABASE_IMMUTABLE
                ));
            }
            if self.property_type.is_parent() != property_type.is_parent() {
                return Err(errors::Error::invalid(
                    "a Parent Property cannot change type",
                ));
            }
            if let (PropertyType::Id(current), PropertyType::Id(requested)) =
                (&self.property_type, property_type)
                && current.auto_generate != requested.auto_generate
            {
                return Err(errors::invalid!(
                    "Id auto_generate is immutable after property creation."
                ));
            }
            match (&self.property_type, property_type) {
                (
                    PropertyType::Decimal(current),
                    PropertyType::Decimal(requested),
                ) => {
                    requested.validate()?;
                    if requested.scale < current.scale
                        || requested.precision - requested.scale
                            < current.precision - current.scale
                    {
                        return Err(errors::Error::invalid(
                            "narrowing decimal precision requires explicit migration",
                        ));
                    }
                }
                (
                    PropertyType::Quantity(current),
                    PropertyType::Quantity(requested),
                ) => {
                    requested.validate()?;
                    if requested.unit_version != current.unit_version
                        || current.allowed_units.iter().any(|unit| {
                            !requested.allowed_units.contains(unit)
                        })
                        || requested.decimal.scale < current.decimal.scale
                        || requested.decimal.precision
                            - requested.decimal.scale
                            < current.decimal.precision
                                - current.decimal.scale
                    {
                        return Err(errors::Error::invalid(
                            "narrowing quantity configuration requires explicit migration",
                        ));
                    }
                }
                _ => {}
            }
            match (&self.property_type, property_type) {
                (
                    PropertyType::Select(current),
                    PropertyType::Select(requested),
                ) => validate_select_option_update(
                    current.items(),
                    requested.items(),
                )?,
                (
                    PropertyType::MultiSelect(current),
                    PropertyType::MultiSelect(requested),
                ) => validate_select_option_update(
                    current.items(),
                    requested.items(),
                )?,
                _ => {}
            }
            if self.property_type.to_string() != property_type.to_string() {
                // TODO: add English comment
                // TODO: add English comment
                return Err(errors::invalid!(
                    "Property type is not match. Cannot change property type currently."
                ));
            }
            return Ok(Self {
                property_type: property_type.clone(),
                ..self.clone()
            });
        }
        Ok(self.clone())
    }
}

#[async_trait::async_trait]
pub trait PropertyRepository:
    PropertySchemaMutationPort + Debug + Send + Sync + 'static
{
    async fn find_by_id(
        &self,
        id: &PropertyId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<Property>>;
    async fn find_all(
        &self,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Property>>;
    async fn delete(
        &self,
        tenant_id: &TenantId,
        id: &PropertyId,
    ) -> errors::Result<()>;
    async fn delete_all(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn property(
        property_type: PropertyType,
        property_num: u32,
    ) -> Property {
        Property::new(
            &PropertyId::default(),
            &TenantId::default(),
            &DatabaseId::default(),
            "property",
            &property_type,
            false,
            property_num,
        )
    }

    #[test]
    fn string_property_can_be_added_after_id_property() {
        let existing =
            vec![property(PropertyType::Id(TypeId::new(true)), 0)];

        validate_property_type_addition(&existing, &PropertyType::String)
            .expect("a non-Id property must remain addable");
    }

    #[test]
    fn id_property_can_be_added_after_string_property() {
        let existing = vec![property(PropertyType::String, 0)];

        validate_property_type_addition(
            &existing,
            &PropertyType::Id(TypeId::new(true)),
        )
        .expect("the first Id property must be addable");
    }

    #[test]
    fn second_id_property_is_rejected_by_the_domain() {
        let existing =
            vec![property(PropertyType::Id(TypeId::new(true)), 0)];

        let error = validate_property_type_addition(
            &existing,
            &PropertyType::Id(TypeId::new(false)),
        )
        .expect_err("a second Id property must be rejected");

        assert!(matches!(error, errors::Error::Conflict { .. }));
        assert!(error.to_string().contains(ID_PROPERTY_ALREADY_EXISTS));
    }

    #[test]
    fn deleted_property_slot_is_reused_without_colliding() {
        let existing = vec![
            property(PropertyType::String, 0),
            property(PropertyType::String, 2),
        ];

        assert_eq!(
            next_property_num(&existing).expect("a slot must be available"),
            1
        );
    }

    #[test]
    fn property_limit_is_an_explicit_domain_error() {
        let existing = (0..=MAX_PROPERTY_NUM)
            .map(|property_num| {
                property(PropertyType::String, property_num)
            })
            .collect::<Vec<_>>();

        let error = next_property_num(&existing)
            .expect_err("all legacy storage slots are occupied");

        assert!(error.is_bad_request());
        assert!(error.to_string().contains("Property limit reached"));
    }

    #[test]
    fn id_auto_generate_policy_is_creation_only() {
        let property = property(PropertyType::Id(TypeId::new(true)), 0);

        let error = property
            .update(None, Some(&PropertyType::Id(TypeId::new(false))))
            .expect_err("auto_generate must not change after creation");

        assert!(error.is_bad_request());
        assert!(error.to_string().contains("auto_generate is immutable"));
    }

    #[test]
    fn relation_target_database_is_immutable() {
        let original_target = DatabaseId::default();
        let requested_target = DatabaseId::default();
        let property = property(
            PropertyType::Relation(TypeRelation::new(original_target)),
            0,
        );

        let error = property
            .update(
                None,
                Some(&PropertyType::Relation(TypeRelation::new(
                    requested_target,
                ))),
            )
            .expect_err("a Relation target must not change after creation");

        assert!(error.is_bad_request());
        assert!(
            error
                .to_string()
                .contains(RELATION_TARGET_DATABASE_IMMUTABLE)
        );
    }

    #[test]
    fn the_existing_relation_target_database_is_accepted() {
        let target = DatabaseId::default();
        let property = property(
            PropertyType::Relation(TypeRelation::new(target.clone())),
            0,
        );

        property
            .update(
                None,
                Some(&PropertyType::Relation(TypeRelation::new(target))),
            )
            .expect("repeating the configured Relation target is a no-op");
    }

    fn select_item(id: &SelectItemId, key: &str, name: &str) -> SelectItem {
        SelectItem::new(
            id.clone(),
            key.parse().expect("identifier"),
            name.parse().expect("label"),
        )
    }

    #[test]
    fn select_update_retains_existing_option_ids() {
        let existing_id = SelectItemId::default();
        let added_id = SelectItemId::default();
        let property = property(
            PropertyType::Select(TypeSelect::new(vec![select_item(
                &existing_id,
                "todo",
                "Todo",
            )])),
            0,
        );

        let updated = property
            .update(
                None,
                Some(&PropertyType::Select(TypeSelect::new(vec![
                    select_item(&existing_id, "todo", "To do"),
                    select_item(&added_id, "done", "Done"),
                ]))),
            )
            .expect("retaining existing IDs and adding an option is safe");

        let PropertyType::Select(updated) = updated.property_type() else {
            panic!("expected Select")
        };
        assert!(
            updated.items().iter().any(|item| item.id() == &existing_id)
        );
        assert!(updated.items().iter().any(|item| item.id() == &added_id));
    }

    #[test]
    fn select_update_rejects_a_stale_option_set_under_the_storage_lock() {
        let existing_id = SelectItemId::default();
        let concurrently_added_id = SelectItemId::default();
        let property = property(
            PropertyType::Select(TypeSelect::new(vec![
                select_item(&existing_id, "todo", "Todo"),
                select_item(&concurrently_added_id, "done", "Done"),
            ])),
            0,
        );

        let error = property
            .update(
                None,
                Some(&PropertyType::Select(TypeSelect::new(vec![
                    select_item(&existing_id, "todo", "To do"),
                ]))),
            )
            .expect_err("a stale writer must not drop a concurrent option");

        assert!(matches!(error, errors::Error::Conflict { .. }));
        assert!(error.to_string().contains("cannot be removed"));
    }
}
