//! Property definitions, supported types and schema changes.
//!
//! Creation and updates validate new definitions. Storage readers can also
//! restore legacy keys and opaque type versions without rewriting them.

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
/// Last slot with a corresponding column on the legacy data row.
pub const MAX_PROPERTY_NUM: u32 = 50;

/// A dedicated deployment can keep additional properties in property_values.
/// Existing installations stay on the legacy limit until all readers agree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropertyCapacity {
    Legacy,
    Extended,
}

impl PropertyCapacity {
    pub const fn slots(self) -> usize {
        match self {
            Self::Legacy => MAX_PROPERTY_NUM as usize + 1,
            Self::Extended => 256,
        }
    }
}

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
    // The handler validates uniqueness. A schema update must additionally
    // retain all IDs that stored records might still reference.
    let requested_ids = requested
        .iter()
        .map(SelectItem::id)
        .collect::<std::collections::HashSet<_>>();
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

fn validate_addition<'a>(
    new_type: &PropertyType,
    mut existing_keys: impl Iterator<Item = &'a str>,
) -> errors::Result<()> {
    new_type.validate()?;
    if matches!(new_type, PropertyType::Id(_))
        && existing_keys.any(|key| key == PropertyKind::Id.key())
    {
        return Err(errors::Error::conflict(ID_PROPERTY_ALREADY_EXISTS));
    }
    Ok(())
}

pub fn validate_property_type_addition(
    existing_properties: &[Property],
    new_property_type: &PropertyType,
) -> errors::Result<()> {
    validate_addition(
        new_property_type,
        existing_properties
            .iter()
            .map(|p| p.property_type().kind().key()),
    )
}

/// Unknown versions still reserve the singleton ID key and their slots.
pub fn validate_property_definition_addition(
    definitions: &[PropertyDefinition],
    new_property_type: &PropertyType,
) -> errors::Result<()> {
    validate_addition(
        new_property_type,
        definitions.iter().map(|def| match def.config() {
            ResolvedPropertyConfig::Known(config) => config.kind().key(),
            ResolvedPropertyConfig::Opaque(config) => {
                config.type_ref.key.as_str()
            }
        }),
    )
}

fn first_free_slot(
    slots: impl Iterator<Item = u32>,
) -> errors::Result<u32> {
    first_free_with_capacity(slots, PropertyCapacity::Legacy)
}

fn first_free_with_capacity(
    slots: impl Iterator<Item = u32>,
    capacity: PropertyCapacity,
) -> errors::Result<u32> {
    let mut occupied = vec![false; capacity.slots()];
    for slot in slots {
        if let Some(used) = occupied.get_mut(slot as usize) {
            *used = true;
        }
    }
    rules::first_free(&occupied)
        .map(|slot| slot as u32)
        .ok_or_else(|| {
            errors::Error::business_logic(format!(
                "Property limit reached: {} slots are available",
                occupied.len()
            ))
        })
}

pub fn next_property_num(properties: &[Property]) -> errors::Result<u32> {
    first_free_slot(properties.iter().map(|p| *p.property_num()))
}

pub fn next_property_definition_num(
    definitions: &[PropertyDefinition],
) -> errors::Result<u32> {
    first_free_slot(
        definitions.iter().map(PropertyDefinition::property_num),
    )
}

def_id!(PropertyId, "prop_");

#[derive(Getters, Debug, Clone, PartialEq)]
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
        if let Some(requested) = property_type {
            self.validate_type_update(requested)?;
        }
        Ok(Self {
            name: name.unwrap_or(&self.name).to_owned(),
            display_name: display_name
                .map(str::trim)
                .unwrap_or(&self.display_name)
                .to_owned(),
            meta_json: meta_json.unwrap_or_else(|| self.meta_json.clone()),
            property_type: property_type
                .unwrap_or(&self.property_type)
                .clone(),
            id: self.id.clone(),
            tenant_id: self.tenant_id.clone(),
            database_id: self.database_id.clone(),
            is_indexed: self.is_indexed,
            property_num: self.property_num,
        })
    }

    fn validate_type_update(
        &self,
        requested: &PropertyType,
    ) -> errors::Result<()> {
        let current = &self.property_type;
        if current.is_parent() != requested.is_parent() {
            return Err(errors::Error::invalid(
                "a Parent Property cannot change type",
            ));
        }
        if current.kind() != requested.kind() {
            return Err(errors::Error::invalid(
                "Cannot change property type currently.",
            ));
        }

        requested.validate()?;
        match (current, requested) {
            (PropertyType::Relation(old), PropertyType::Relation(new))
                if old.database_id != new.database_id =>
            {
                Err(errors::Error::invalid(
                    RELATION_TARGET_DATABASE_IMMUTABLE,
                ))
            }
            (PropertyType::Id(old), PropertyType::Id(new))
                if old.auto_generate != new.auto_generate =>
            {
                Err(errors::Error::invalid(
                    "Id auto_generate is immutable after property creation.",
                ))
            }
            (PropertyType::Date(old), PropertyType::Date(new))
                if old.include_time != new.include_time =>
            {
                Err(errors::Error::invalid(
                    "date-only/date-time mode cannot be changed after Property creation",
                ))
            }
            (PropertyType::Decimal(old), PropertyType::Decimal(new))
                if !new.can_represent(old)? =>
            {
                Err(errors::Error::invalid(
                    "narrowing decimal precision requires explicit migration",
                ))
            }
            (PropertyType::Quantity(old), PropertyType::Quantity(new))
                if new.unit_version != old.unit_version
                    || old
                        .allowed_units
                        .iter()
                        .any(|unit| !new.allowed_units.contains(unit))
                    || !new.decimal.can_represent(&old.decimal)? =>
            {
                Err(errors::Error::invalid(
                    "narrowing quantity configuration requires explicit migration",
                ))
            }
            (PropertyType::Select(old), PropertyType::Select(new)) => {
                validate_select_option_update(old.items(), new.items())
            }
            (
                PropertyType::MultiSelect(old),
                PropertyType::MultiSelect(new),
            ) => validate_select_option_update(old.items(), new.items()),
            _ => Ok(()),
        }
    }
}

#[async_trait::async_trait]
pub trait PropertyRepository:
    PropertySchemaMutationPort + Debug + Send + Sync + 'static
{
    /// Resolve only the requested built-in definitions. Missing IDs are
    /// handled by the record planner. A projection of the entire schema
    /// here would fail for an unrelated, newer Property type.
    async fn find_by_ids(
        &self,
        ids: &[&PropertyId],
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Property>> {
        let mut properties = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(property) =
                self.find_by_id(id, database_id, tenant_id).await?
            {
                properties.push(property);
            }
        }
        Ok(properties)
    }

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
