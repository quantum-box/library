use super::*;
use crate::rules::{RemovalOwner, RemovedInputs};
use std::collections::HashSet;

/// Intent to append a property to a database schema.
///
/// The command is persistence-agnostic. Adapters are responsible for loading
/// the current schema under the serialization boundary before asking the
/// domain to plan the mutation.
#[derive(Clone, Debug)]
pub struct AddPropertyCommand {
    tenant_id: TenantId,
    database_id: DatabaseId,
    name: String,
    display_name: String,
    property_type: PropertyType,
}

/// Intent to update a Property definition. The adapter loads and locks the
/// current definition before the domain applies this command.
#[derive(Clone, Debug)]
pub struct UpdatePropertyCommand {
    tenant_id: TenantId,
    database_id: DatabaseId,
    property_id: PropertyId,
    name: Option<String>,
    display_name: Option<String>,
    property_type: Option<PropertyType>,
    meta_json: Option<Option<String>>,
}

impl UpdatePropertyCommand {
    pub fn new(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_id: &PropertyId,
        name: Option<&str>,
        property_type: Option<&PropertyType>,
        meta_json: Option<Option<String>>,
    ) -> Self {
        Self::new_with_display_name(
            tenant_id,
            database_id,
            property_id,
            name,
            None,
            property_type,
            meta_json,
        )
    }

    pub fn new_with_display_name(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_id: &PropertyId,
        name: Option<&str>,
        display_name: Option<&str>,
        property_type: Option<&PropertyType>,
        meta_json: Option<Option<String>>,
    ) -> Self {
        Self {
            tenant_id: tenant_id.clone(),
            database_id: database_id.clone(),
            property_id: property_id.clone(),
            name: name.map(str::to_string),
            display_name: display_name.map(str::to_string),
            property_type: property_type.cloned(),
            meta_json,
        }
    }

    pub fn tenant_id(&self) -> &TenantId {
        &self.tenant_id
    }
    pub fn database_id(&self) -> &DatabaseId {
        &self.database_id
    }
    pub fn property_id(&self) -> &PropertyId {
        &self.property_id
    }
    pub fn property_type(&self) -> Option<&PropertyType> {
        self.property_type.as_ref()
    }

    pub fn apply(
        &self,
        current: &PropertyDefinition,
    ) -> errors::Result<PropertyDefinition> {
        if current.tenant_id() != &self.tenant_id
            || current.database_id() != &self.database_id
            || current.id() != &self.property_id
        {
            return Err(errors::Error::not_found("resource not found"));
        }
        let name =
            self.name.as_deref().filter(|name| *name != current.name());
        current.update_known(
            name,
            self.display_name.as_deref(),
            self.property_type.as_ref(),
            self.meta_json.clone(),
        )
    }
}

impl AddPropertyCommand {
    pub fn new(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        property_type: &PropertyType,
    ) -> Self {
        Self::new_with_display_name(
            tenant_id,
            database_id,
            name,
            name,
            property_type,
        )
    }

    pub fn new_with_display_name(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        display_name: &str,
        property_type: &PropertyType,
    ) -> Self {
        Self {
            tenant_id: tenant_id.clone(),
            database_id: database_id.clone(),
            name: name.to_string(),
            display_name: display_name.to_string(),
            property_type: property_type.clone(),
        }
    }

    pub fn tenant_id(&self) -> &TenantId {
        &self.tenant_id
    }

    pub fn database_id(&self) -> &DatabaseId {
        &self.database_id
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn display_name(&self) -> &str {
        &self.display_name
    }

    pub fn property_type(&self) -> &PropertyType {
        &self.property_type
    }
}

/// A domain-approved schema mutation that must be persisted as one unit.
#[derive(Debug)]
pub struct PropertySchemaMutation {
    definition: PropertyDefinition,
    relation_definition: Option<RelationDefinition>,
}

impl PropertySchemaMutation {
    pub fn into_parts(
        self,
    ) -> (PropertyDefinition, Option<RelationDefinition>) {
        (self.definition, self.relation_definition)
    }
}

/// A single removal can cover a formula and its inputs in the same batch.
struct PropertyRemoval<'a> {
    tenant_id: &'a TenantId,
    database_id: &'a DatabaseId,
    removed: HashSet<&'a str>,
}

impl rules::RemovalQuery<PropertyDefinition> for PropertyRemoval<'_> {
    type Error = errors::Error;

    fn owner(&self, field: &PropertyDefinition) -> RemovalOwner {
        RemovalOwner {
            same_tenant: field.tenant_id() == self.tenant_id,
            same_database: field.database_id() == self.database_id,
            id_in_batch: self.removed.contains(field.id().as_str()),
        }
    }

    fn inputs(
        &self,
        field: &PropertyDefinition,
        local: bool,
    ) -> errors::Result<RemovedInputs> {
        let ResolvedPropertyConfig::Known(config) = field.config() else {
            return Ok(RemovedInputs::None);
        };
        Ok(match config {
            // Do not parse unrelated formulas from other databases.
            PropertyType::Formula(formula) if local => {
                let inputs = formula.expression.dependencies()?;
                RemovedInputs::Formula {
                    input: inputs
                        .iter()
                        .any(|id| self.removed.contains(id.as_str())),
                }
            }
            PropertyType::Rollup(rollup) => RemovedInputs::Rollup {
                relation: self
                    .removed
                    .contains(rollup.relation_property_id.as_str()),
                target: self
                    .removed
                    .contains(rollup.target_property_id.as_str()),
            },
            _ => RemovedInputs::None,
        })
    }
}

/// Domain service for property-schema invariants and mutation planning.
///
/// It deliberately receives the current schema rather than loading it. This
/// keeps the invariant in the domain while allowing an adapter to re-evaluate
/// it after acquiring its database-specific serialization lock.
#[derive(Debug)]
pub struct PropertySchema;

impl PropertySchema {
    fn validate_scope(
        definitions: &[PropertyDefinition],
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<()> {
        if definitions.iter().any(|definition| {
            definition.tenant_id() != tenant_id
                || definition.database_id() != database_id
        }) {
            return Err(errors::Error::not_found("resource not found"));
        }
        Ok(())
    }

    fn validate_key_available(
        definitions: &[PropertyDefinition],
        name: &str,
        except: Option<&PropertyId>,
    ) -> errors::Result<()> {
        if definitions.iter().any(|definition| {
            Some(definition.id()) != except
                && definition.name().eq_ignore_ascii_case(name)
        }) {
            return Err(errors::Error::conflict(format!(
                "Property key `{name}` is already in use"
            )));
        }
        Ok(())
    }

    fn validate_proposed(
        definitions: &[PropertyDefinition],
        proposed: Property,
    ) -> errors::Result<()> {
        let mut known = definitions
            .iter()
            .filter(|definition| {
                definition.id() != proposed.id()
                    && matches!(
                        definition.config(),
                        ResolvedPropertyConfig::Known(_)
                    )
            })
            .map(PropertyDefinition::to_property)
            .collect::<errors::Result<Vec<_>>>()?;
        known.push(proposed);
        validate_computed_schema(&known)
    }

    pub fn plan_update(
        definitions: &[PropertyDefinition],
        command: &UpdatePropertyCommand,
    ) -> errors::Result<PropertyDefinition> {
        Self::validate_scope(
            definitions,
            command.tenant_id(),
            command.database_id(),
        )?;
        let current = definitions
            .iter()
            .find(|definition| definition.id() == command.property_id())
            .ok_or_else(|| {
                errors::Error::not_found("resource not found")
            })?;
        let updated = command.apply(current)?;
        if updated.name() != current.name() {
            Self::validate_key_available(
                definitions,
                updated.name(),
                Some(current.id()),
            )?;
        }
        Self::validate_proposed(definitions, updated.to_property()?)?;
        Ok(updated)
    }

    /// Check the remaining dependencies, including rollups in other databases.
    /// A batch may remove both a formula and its inputs together.
    pub fn validate_removal(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        removed: &[PropertyId],
        dependents: &[PropertyDefinition],
    ) -> errors::Result<()> {
        let query = PropertyRemoval {
            tenant_id,
            database_id,
            removed: removed.iter().map(|id| id.as_str()).collect(),
        };
        if !rules::removal_allowed(&query, dependents)? {
            return Err(errors::Error::conflict(
                "Property is referenced by a formula or rollup",
            ));
        }
        Ok(())
    }

    pub fn plan_addition(
        existing_definitions: &[PropertyDefinition],
        command: &AddPropertyCommand,
    ) -> errors::Result<PropertySchemaMutation> {
        Self::plan_addition_with_capacity(
            existing_definitions,
            command,
            PropertyCapacity::Legacy,
        )
    }

    pub fn plan_addition_with_capacity(
        existing_definitions: &[PropertyDefinition],
        command: &AddPropertyCommand,
        capacity: PropertyCapacity,
    ) -> errors::Result<PropertySchemaMutation> {
        Self::validate_scope(
            existing_definitions,
            command.tenant_id(),
            command.database_id(),
        )?;
        validate_property_key(command.name())?;
        validate_property_display_name(command.display_name())?;
        Self::validate_key_available(
            existing_definitions,
            command.name(),
            None,
        )?;
        validate_property_definition_addition(
            existing_definitions,
            command.property_type(),
        )?;
        let property_num = first_free_with_capacity(
            existing_definitions
                .iter()
                .map(PropertyDefinition::property_num),
            capacity,
        )?;
        let property = Property::new_with_display_name(
            &PropertyId::default(),
            command.tenant_id(),
            command.database_id(),
            command.name(),
            command.display_name(),
            command.property_type(),
            false,
            property_num,
        );
        Self::validate_proposed(existing_definitions, property.clone())?;
        let relation_definition = match property.property_type() {
            PropertyType::Relation(relation) if relation.parent => {
                if &relation.database_id != command.database_id() {
                    return Err(errors::Error::invalid(
                        "a Parent Property must target its own Database",
                    ));
                }
                Some(RelationDefinition::new(
                    &RelationId::default(),
                    command.tenant_id(),
                    command.database_id(),
                    property.id(),
                    command.database_id(),
                    crate::RelationCardinality::One,
                    crate::RelationCardinality::Many,
                    None,
                    crate::RelationOnDelete::Nullify,
                )?)
            }
            PropertyType::Relation(relation_type) => {
                Some(RelationDefinition::legacy_default(
                    &RelationId::default(),
                    command.tenant_id(),
                    command.database_id(),
                    property.id(),
                    &relation_type.database_id,
                ))
            }
            _ => None,
        };

        Ok(PropertySchemaMutation {
            definition: PropertyDefinition::from_property(&property),
            relation_definition,
        })
    }
}

/// Output port for the serialized property-schema unit of work.
#[async_trait::async_trait]
pub trait PropertySchemaMutationPort:
    Debug + Send + Sync + 'static
{
    async fn add_property_atomically(
        &self,
        command: &AddPropertyCommand,
    ) -> errors::Result<Property>;

    async fn update_property_atomically(
        &self,
        command: &UpdatePropertyCommand,
    ) -> errors::Result<Property>;

    async fn delete_property_atomically(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_id: &PropertyId,
    ) -> errors::Result<Property>;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn property(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_type: PropertyType,
        property_num: u32,
    ) -> PropertyDefinition {
        PropertyDefinition::from_property(&Property::new(
            &PropertyId::default(),
            tenant_id,
            database_id,
            "existing",
            &property_type,
            false,
            property_num,
        ))
    }

    #[test]
    fn update_checks_the_proposed_schema_and_removal_checks_remaining_inputs()
     {
        let tenant = TenantId::default();
        let db = DatabaseId::default();
        let input = property(&tenant, &db, PropertyType::Integer, 0);
        let formula = |id: &PropertyId| {
            PropertyType::Formula(TypeFormula {
                expression: FormulaExpr::Property { id: id.to_string() },
                ..Default::default()
            })
        };
        let (derived, _) = PropertySchema::plan_addition(
            std::slice::from_ref(&input),
            &AddPropertyCommand::new(
                &tenant,
                &db,
                "total",
                &formula(input.id()),
            ),
        )
        .unwrap()
        .into_parts();
        let schema = [input.clone(), derived.clone()];
        let update = |name: Option<&str>, typ: Option<&PropertyType>| {
            PropertySchema::plan_update(
                &schema,
                &UpdatePropertyCommand::new(
                    &tenant,
                    &db,
                    derived.id(),
                    name,
                    typ,
                    None,
                ),
            )
        };
        assert!(matches!(
            update(Some("EXISTING"), None),
            Err(errors::Error::Conflict { .. })
        ));
        assert!(update(None, Some(&formula(derived.id()))).is_err());
        assert!(
            update(None, Some(&formula(&PropertyId::default()))).is_err()
        );
        assert_eq!(update(Some("sum"), None).unwrap().name(), "sum");
        let removed = std::slice::from_ref(input.id());
        assert!(matches!(
            PropertySchema::validate_removal(
                &tenant, &db, removed, &schema
            ),
            Err(errors::Error::Conflict { .. })
        ));
        PropertySchema::validate_removal(
            &tenant,
            &db,
            &[input.id().clone(), derived.id().clone()],
            &schema,
        )
        .unwrap();
        PropertySchema::validate_removal(
            &tenant,
            &DatabaseId::default(),
            removed,
            &schema,
        )
        .unwrap();
    }

    #[test]
    fn removal_only_parses_surviving_local_formulas_until_a_conflict() {
        let tenant = TenantId::default();
        let db = DatabaseId::default();
        let formula = |id: String| {
            property(
                &tenant,
                &db,
                PropertyType::Formula(TypeFormula {
                    expression: FormulaExpr::Property { id },
                    ..Default::default()
                }),
                0,
            )
        };
        let malformed = formula(String::new());
        let fields = std::slice::from_ref(&malformed);
        let input = PropertyId::default();
        let removed = std::slice::from_ref(&input);
        for (owner, database, ids) in [
            (TenantId::default(), db.clone(), removed),
            (tenant.clone(), DatabaseId::default(), removed),
            (
                tenant.clone(),
                db.clone(),
                std::slice::from_ref(malformed.id()),
            ),
        ] {
            PropertySchema::validate_removal(
                &owner, &database, ids, fields,
            )
            .unwrap();
        }
        let error =
            PropertySchema::validate_removal(&tenant, &db, removed, fields)
                .unwrap_err();
        assert!(error.to_string().contains("empty property reference"));
        assert!(matches!(
            PropertySchema::validate_removal(
                &tenant,
                &db,
                removed,
                &[formula(input.to_string()), malformed],
            ),
            Err(errors::Error::Conflict { .. })
        ));
    }

    #[test]
    fn rollups_require_a_numeric_target_in_the_related_database_and_tenant()
    {
        let tenant = TenantId::default();
        let source = DatabaseId::default();
        let target = DatabaseId::default();
        let lines = property(
            &tenant,
            &source,
            PropertyType::Relation(TypeRelation::new(target.clone())),
            0,
        )
        .to_property()
        .unwrap();
        let price = PropertyId::default();
        let config = TypeRollup {
            relation_property_id: lines.id().to_string(),
            target_property_id: price.to_string(),
            ..Default::default()
        };
        let check = |tenant: &TenantId,
                     db: &DatabaseId,
                     typ: PropertyType| {
            config.validate_target(
                &lines,
                &Property::new(&price, tenant, db, "price", &typ, false, 0),
            )
        };
        check(&tenant, &target, PropertyType::Decimal(Default::default()))
            .unwrap();
        assert!(check(&tenant, &source, PropertyType::Integer).is_err());
        assert!(
            check(&TenantId::default(), &target, PropertyType::Integer)
                .is_err()
        );
        assert!(check(&tenant, &target, PropertyType::String).is_err());
        assert!(
            check(&tenant, &target, PropertyType::Rollup(config.clone()))
                .is_err()
        );
        let schemas =
            [property(&tenant, &source, PropertyType::Rollup(config), 1)];
        let removed = std::slice::from_ref(&price);
        assert!(
            PropertySchema::validate_removal(
                &tenant, &target, removed, &schemas
            )
            .is_err()
        );
        PropertySchema::validate_removal(
            &TenantId::default(),
            &target,
            removed,
            &schemas,
        )
        .unwrap();
    }

    #[test]
    fn plans_the_first_free_legacy_slot() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let existing = vec![
            property(&tenant_id, &database_id, PropertyType::String, 0),
            property(&tenant_id, &database_id, PropertyType::String, 2),
        ];
        let command = AddPropertyCommand::new(
            &tenant_id,
            &database_id,
            "new",
            &PropertyType::String,
        );

        let (planned, relation_definition) =
            PropertySchema::plan_addition(&existing, &command)
                .expect("schema mutation")
                .into_parts();

        assert_eq!(planned.property_num(), 1);
        assert!(relation_definition.is_none());
    }

    #[test]
    fn relation_metadata_is_part_of_the_same_domain_mutation() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let target_database_id = DatabaseId::default();
        let command = AddPropertyCommand::new(
            &tenant_id,
            &database_id,
            "relation",
            &PropertyType::Relation(TypeRelation::new(
                target_database_id.clone(),
            )),
        );

        let (property, relation_definition) =
            PropertySchema::plan_addition(&[], &command)
                .expect("schema mutation")
                .into_parts();
        let relation_definition =
            relation_definition.expect("Relation definition");

        assert_eq!(relation_definition.source_property_id(), property.id());
        assert_eq!(
            relation_definition.target_database_id(),
            &target_database_id
        );
        assert_eq!(
            *relation_definition.forward_cardinality(),
            RelationCardinality::Many
        );
        assert_eq!(
            *relation_definition.reverse_cardinality(),
            RelationCardinality::Many
        );
        assert_eq!(
            *relation_definition.on_target_delete(),
            RelationOnDelete::Restrict
        );
    }

    #[test]
    fn parent_uses_a_single_self_relation() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let parent = PropertyType::Relation(TypeRelation::parent(
            database_id.clone(),
        ));
        let command = AddPropertyCommand::new(
            &tenant_id,
            &database_id,
            "parent",
            &parent,
        );
        let (property, relation) =
            PropertySchema::plan_addition(&[], &command)
                .expect("parent property")
                .into_parts();
        let relation = relation.expect("parent relation");
        assert_eq!(relation.target_database_id(), &database_id);
        assert_eq!(
            *relation.forward_cardinality(),
            RelationCardinality::One
        );
        assert_eq!(
            *relation.reverse_cardinality(),
            RelationCardinality::Many
        );

        let round_trip = PropertyType::from_meta(
            "RELATION",
            property.raw_config().unwrap(),
        )
        .unwrap();
        assert!(round_trip.is_parent());
        let foreign = AddPropertyCommand::new(
            &tenant_id,
            &DatabaseId::default(),
            "parent",
            &parent,
        );
        assert!(PropertySchema::plan_addition(&[], &foreign).is_err());
    }

    #[test]
    fn opaque_sibling_does_not_block_a_known_property_addition() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let opaque = PropertyDefinition::new(
            &PropertyId::default(),
            &tenant_id,
            &database_id,
            "future",
            ResolvedPropertyConfig::Opaque(OpaquePropertyConfig {
                type_ref: PropertyTypeRef::new(
                    PropertyTypeKey::new("future_type").expect("type key"),
                    PropertyTypeVersion::new(7).expect("type version"),
                ),
                raw_config: serde_json::json!({"future": true}),
            }),
            false,
            0,
            None,
        );
        let command = AddPropertyCommand::new(
            &tenant_id,
            &database_id,
            "known",
            &PropertyType::String,
        );

        let (definition, _) =
            PropertySchema::plan_addition(&[opaque], &command)
                .expect("opaque siblings are retained but not mutated")
                .into_parts();

        assert_eq!(definition.property_num(), 1);
    }
}
