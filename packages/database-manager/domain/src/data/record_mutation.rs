use super::*;
use crate::rules::IdValue;
use std::fmt::Debug;

fn id_input(command: &PropertyValueCommand) -> IdValue<'_> {
    match command {
        PropertyValueCommand::Clear => IdValue::Unset,
        PropertyValueCommand::Id(id) => IdValue::Id(id.as_bytes()),
        _ => IdValue::Other,
    }
}

#[derive(Debug, Clone)]
pub enum PropertyValueChange {
    Set {
        property: Property,
        value: KnownPropertyValue,
    },
    Clear {
        property: Property,
    },
}

impl PropertyValueChange {
    /// The caller supplies only inputs. Generated IDs belong to the new
    /// record, even when the caller explicitly sends an empty ID.
    pub fn for_create(
        property: &Property,
        data_id: &DataId,
        command: PropertyValueCommand,
    ) -> errors::Result<Self> {
        let command = if property.property_type().is_auto_generated_id() {
            if !rules::auto_id_input_allowed(id_input(&command)) {
                return Err(errors::Error::business_logic(
                    "Auto-generated Id property does not accept an explicit value",
                ));
            }
            PropertyValueCommand::Id(data_id.to_string())
        } else {
            command
        };
        Self::from_command(property, command)
    }

    /// Apply the ID policy to the stored value, including historical
    /// external IDs. A projected auto ID is valid on a sparse record.
    pub fn for_update(
        property: &Property,
        record: &Data,
        command: PropertyValueCommand,
    ) -> errors::Result<Self> {
        if property.tenant_id() != record.tenant_id()
            || property.database_id() != record.database_id()
        {
            return Err(errors::Error::not_found("resource not found"));
        }
        let current = record.get_property_data(property.id());
        if let Some(envelope) =
            current.and_then(|pd| pd.envelope().as_ref())
        {
            envelope.ensure_writable()?;
            if envelope.type_ref() != &property.property_type().type_ref() {
                return Err(errors::Error::conflict(
                    "Property definition changed during record mutation",
                ));
            }
        }
        if let PropertyType::Id(config) = property.property_type() {
            let stored = match current.and_then(PropertyData::value) {
                Some(PropertyDataValue::Id(id)) => {
                    IdValue::Id(id.as_bytes())
                }
                None => IdValue::Unset,
                _ => IdValue::Other,
            };
            if !rules::id_update_allowed(
                config.auto_generate,
                record.id().as_str().as_bytes(),
                stored,
                id_input(&command),
            ) {
                return Err(errors::Error::business_logic(
                    "Id property is immutable",
                ));
            }
        }
        Self::from_command(property, command)
    }

    fn from_command(
        property: &Property,
        command: PropertyValueCommand,
    ) -> errors::Result<Self> {
        Ok(match command.into_known(property)? {
            Some(value) => Self::Set {
                property: property.clone(),
                value,
            },
            None => Self::Clear {
                property: property.clone(),
            },
        })
    }

    /// A decoded value can come from a historical definition of the same
    /// Property. Validate against the requested config before reusing it.
    pub fn from_property_data(
        property: &Property,
        property_data: &PropertyData,
    ) -> errors::Result<Self> {
        if property.id() != property_data.property_id() {
            return Err(errors::Error::invalid(
                "PropertyData does not belong to Property",
            ));
        }
        let config = property.property_type();
        if config.is_computed() {
            return Err(errors::Error::invalid(
                "computed properties are read-only",
            ));
        }
        let Some(envelope) = property_data.envelope() else {
            return Ok(Self::Clear {
                property: property.clone(),
            });
        };
        let value = match envelope {
            PropertyValue::Known(value) => value,
            PropertyValue::Opaque(value) => {
                return Err(value.read_only_error());
            }
        };
        value.ensure_writable()?;
        config.handler().validate_value(config, value.value())?;
        Ok(Self::Set {
            property: property.clone(),
            value: value.clone(),
        })
    }

    pub fn property_data(&self) -> PropertyData {
        let value = match self {
            Self::Set { value, .. } => Some(value.clone()),
            Self::Clear { .. } => None,
        };
        PropertyData::from_normalized(self.property().id(), value)
    }

    pub fn delta(&self) -> errors::Result<RecordPropertyDelta> {
        let property_id = self.property().id().clone();
        Ok(match self {
            Self::Set { property, value } => RecordPropertyDelta::Set {
                property_id,
                value: BUILTIN_PROPERTY_TYPE_REGISTRY.encode_envelope(
                    property.property_type(),
                    value.value(),
                )?,
            },
            Self::Clear { .. } => {
                RecordPropertyDelta::Clear { property_id }
            }
        })
    }

    pub fn property(&self) -> &Property {
        match self {
            Self::Set { property, .. } | Self::Clear { property } => {
                property
            }
        }
    }
}

/// Only the planner may pair a record with the changes that will be written.
#[derive(Debug, Clone, Getters)]
pub struct CreateRecordCommand {
    record: Data,
    changes: Vec<PropertyValueChange>,
}

#[derive(Debug, Clone, Getters)]
pub struct PatchRecordCommand {
    record: Data,
    changes: Vec<PropertyValueChange>,
    /// An explicit client precondition, independent of the caller's read.
    expected_version: Option<RecordVersion>,
}

/// Resolve IDs in the caller's schema before processing any values.
/// Only create needs a complete schema, to discover omitted generated IDs.
fn resolve_inputs<'a>(
    tenant_id: &TenantId,
    database_id: &DatabaseId,
    properties: &'a [Property],
    inputs: Vec<RecordPropertyPatch>,
) -> errors::Result<Vec<(&'a Property, PropertyValueCommand)>> {
    if properties.iter().any(|property| {
        property.tenant_id() != tenant_id
            || property.database_id() != database_id
    }) {
        return Err(errors::Error::not_found("resource not found"));
    }
    let mut seen = HashSet::with_capacity(inputs.len());
    inputs
        .into_iter()
        .map(|input| {
            let property = properties
                .iter()
                .find(|p| p.id() == input.property_id())
                .ok_or_else(|| {
                    errors::Error::not_found("resource not found")
                })?;
            if !seen.insert(property.id()) {
                return Err(errors::Error::invalid(
                    "record mutation contains a duplicate Property",
                ));
            }
            Ok((property, input.into_value()))
        })
        .collect()
}

impl CreateRecordCommand {
    pub fn into_record(self) -> Data {
        self.record
    }

    pub fn plan(
        database: &Database,
        data_id: &DataId,
        name: &str,
        properties: &[Property],
        inputs: Vec<RecordPropertyPatch>,
    ) -> errors::Result<Self> {
        let mut resolved = resolve_inputs(
            database.tenant_id(),
            database.id(),
            properties,
            inputs,
        )?;
        for property in properties {
            if property.property_type().is_auto_generated_id()
                && !resolved.iter().any(|(p, _)| p.id() == property.id())
            {
                resolved.push((property, PropertyValueCommand::Clear));
            }
        }
        let changes = resolved
            .into_iter()
            .map(|(property, command)| {
                PropertyValueChange::for_create(property, data_id, command)
            })
            .collect::<errors::Result<Vec<_>>>()?;
        let now = Utc::now();
        let record = Data::new(
            data_id,
            database.tenant_id(),
            database.id(),
            name,
            changes
                .iter()
                .map(PropertyValueChange::property_data)
                .collect(),
            now,
            now,
        )
        .map_err(errors::Error::invalid)?;
        Ok(Self { record, changes })
    }
}

impl PatchRecordCommand {
    pub fn into_persisted_record(mut self, version: RecordVersion) -> Data {
        self.record.apply_persisted_version(version);
        self.record
    }

    /// The proposed record and the persisted changes are projections of
    /// the same validated inputs. Omitted fields retain their original value.
    pub fn plan(
        mut record: Data,
        name: &str,
        properties: &[Property],
        inputs: Vec<RecordPropertyPatch>,
        expected_version: Option<RecordVersion>,
    ) -> errors::Result<Self> {
        let name = name.parse().map_err(errors::Error::invalid)?;
        let changes = resolve_inputs(
            record.tenant_id(),
            record.database_id(),
            properties,
            inputs,
        )?
        .into_iter()
        .map(|(property, command)| {
            PropertyValueChange::for_update(property, &record, command)
        })
        .collect::<errors::Result<Vec<_>>>()?;
        record.update_name(&name);
        rules::apply_patch(
            &mut record.property_data,
            &changes,
            PropertyValueChange::property_data,
        );
        Ok(Self {
            record,
            changes,
            expected_version,
        })
    }
}

#[async_trait::async_trait]
pub trait RecordUnitOfWork: Debug + Send + Sync + 'static {
    async fn create_atomically(
        &self,
        command: &CreateRecordCommand,
    ) -> errors::Result<()>;

    /// Compatibility (non-CAS) patch used by ordinary saves and inbound
    /// provider writes.
    ///
    /// It must still advance `record_version` exactly once, in the same
    /// transaction as the value change, and return the version it stored.
    /// Versioned consumers (Live checkpoints, `PatchRecord`) treat an
    /// unchanged version as "the stored record is unchanged"; a body change
    /// that kept the old version would leave them comparing a new body with
    /// a version they already hold. The command's `record.record_version()`
    /// is only what the caller read and is never trusted as the base.
    async fn patch_atomically(
        &self,
        command: &PatchRecordCommand,
    ) -> errors::Result<RecordVersion>;

    async fn delete_atomically(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        data_id: &DataId,
    ) -> errors::Result<()>;
}

/// Dedicated versioned creation boundary.
///
/// The adapter owns idempotency, Relation target/cardinality validation,
/// initial Record persistence, canonical projections, and Outbox insertion in
/// one transaction. Keeping this separate from the compatibility
/// `RecordUnitOfWork` prevents a legacy creator from appearing to satisfy the
/// versioned decision contract.
#[async_trait::async_trait]
pub trait VersionedRecordCreationUnitOfWork:
    Debug + Send + Sync + 'static
{
    async fn decide_create_atomically(
        &self,
        command: &DecideRecordCreateCommand,
    ) -> errors::Result<RecordMutationDecision>;
}

/// Dedicated versioned deletion boundary.
///
/// Keeping DELETE separate from the PATCH port lets the adapter claim the
/// journal with mutation kind DELETE and execute Relation target-deletion
/// policy without widening the already released PATCH contract.
#[async_trait::async_trait]
pub trait VersionedRecordDeletionUnitOfWork:
    Debug + Send + Sync + 'static
{
    async fn decide_delete_atomically(
        &self,
        command: &DecideRecordDeleteCommand,
    ) -> errors::Result<RecordMutationDecision>;
}
