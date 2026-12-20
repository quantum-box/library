use super::*;

/// One field of a record. An absent envelope means unset. A future value
/// retains its envelope even when this binary cannot project a typed value.
#[derive(Debug, Clone, Getters)]
pub struct PropertyData {
    property_id: PropertyId,
    envelope: Option<PropertyValue>,
}

impl rules::RecordField for PropertyData {
    fn key(&self) -> &[u8] {
        self.property_id.as_str().as_bytes()
    }
}

impl rules::Replacement for PropertyData {
    type Error = errors::Error;

    fn missing(&self) -> Self::Error {
        errors::Error::invalid(format!(
            "PropertyData with property_id {} does not exist",
            self.property_id
        ))
    }

    fn check_replacement(&self, next: &Self) -> errors::Result<()> {
        if let Some(value) = self.envelope() {
            value.ensure_writable()?;
            if let Some(replacement) = next.envelope()
                && value.type_ref() != replacement.type_ref()
            {
                return Err(errors::Error::conflict(
                    "Property definition changed during record mutation",
                ));
            }
            if matches!(self.value(), Some(PropertyDataValue::Id(_)))
                && self.value() != next.value()
            {
                return Err(errors::Error::business_logic(
                    "Id property is immutable",
                ));
            }
        }
        if let Some(value) = next.envelope() {
            value.ensure_writable()?;
        }
        Ok(())
    }
}

// Keep the public record shape independent of the internal storage envelope.
impl Serialize for PropertyData {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("PropertyData", 2)?;
        state.serialize_field("property_id", &self.property_id)?;
        state.serialize_field("value", &self.value())?;
        state.end()
    }
}

impl PropertyData {
    pub fn value(&self) -> Option<&PropertyDataValue> {
        match &self.envelope {
            Some(PropertyValue::Known(value)) => Some(value.value()),
            Some(PropertyValue::Opaque(_)) | None => None,
        }
    }

    /// Decode a stored input for reuse in a command. Unsupported envelopes
    /// must never be mistaken for an explicit clear.
    pub fn into_command(self) -> errors::Result<PropertyValueCommand> {
        match self.envelope {
            None => Ok(PropertyValueCommand::Clear),
            Some(PropertyValue::Known(value)) => {
                PropertyValueCommand::try_from(value.into_value())
            }
            Some(PropertyValue::Opaque(value)) => {
                Err(value.read_only_error())
            }
        }
    }

    pub fn from_command(
        property: &Property,
        command: PropertyValueCommand,
    ) -> errors::Result<Self> {
        Ok(Self::from_normalized(
            property.id(),
            command.into_known(property)?,
        ))
    }

    pub(super) fn from_normalized(
        id: &PropertyId,
        value: Option<KnownPropertyValue>,
    ) -> Self {
        Self {
            property_id: id.clone(),
            envelope: value.map(PropertyValue::Known),
        }
    }

    /// Text commands share the normalization rules of structured writes.
    pub fn new(property: &Property, value: String) -> errors::Result<Self> {
        let command = PropertyValueCommand::from_legacy_command_text(
            property, &value,
        )?;
        Self::from_command(property, command)
    }

    /// Restore legacy columns without applying command normalization. In
    /// particular, stored Relation CSV includes the target database ID.
    pub fn from_storage(
        property: &Property,
        value: String,
    ) -> errors::Result<Self> {
        if value.is_empty() {
            return Ok(Self::from_normalized(property.id(), None));
        }
        let value = PropertyDataValue::from_storage(
            &value,
            property.property_type(),
        )?;
        Self::from_known(property, value)
    }

    pub fn from_envelope(
        property: &Property,
        envelope: EncodedPropertyValue,
    ) -> errors::Result<Self> {
        let value = BUILTIN_PROPERTY_TYPE_REGISTRY
            .decode_for_type(property.property_type(), envelope)?;
        Ok(Self {
            property_id: property.id().clone(),
            envelope: Some(value),
        })
    }

    pub fn from_definition_envelope(
        definition: &PropertyDefinition,
        envelope: EncodedPropertyValue,
    ) -> errors::Result<Self> {
        let decoded = BUILTIN_PROPERTY_TYPE_REGISTRY
            .decode_envelope(definition.config(), envelope)?;
        Ok(Self {
            property_id: definition.id().clone(),
            envelope: Some(decoded),
        })
    }

    pub fn from_computed(
        property: &Property,
        value: PropertyDataValue,
    ) -> errors::Result<Self> {
        if !property.property_type().is_computed() {
            return Err(errors::Error::invalid("not a computed property"));
        }
        Self::from_known(property, value)
    }

    fn from_known(
        property: &Property,
        value: PropertyDataValue,
    ) -> errors::Result<Self> {
        let known = BUILTIN_PROPERTY_TYPE_REGISTRY
            .normalize_owned(property.property_type(), value)?;
        Ok(Self::from_normalized(property.id(), Some(known)))
    }

    pub fn string_value(&self) -> String {
        self.value()
            .map(PropertyDataValue::string_value)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_relation_command_keeps_the_configured_database() {
        let target_database = DatabaseId::default();
        let property = Property::new(
            &PropertyId::default(),
            &TenantId::default(),
            &DatabaseId::default(),
            "relation",
            &PropertyType::Relation(TypeRelation::new(
                target_database.clone(),
            )),
            false,
            0,
        );

        let data = PropertyData::new(&property, String::new())
            .expect("an empty Relation target set is valid");

        assert_eq!(data.string_value(), target_database.to_string());
    }

    #[test]
    fn empty_legacy_storage_remains_an_absent_value() {
        let property = Property::new(
            &PropertyId::default(),
            &TenantId::default(),
            &DatabaseId::default(),
            "relation",
            &PropertyType::Relation(TypeRelation::new(
                DatabaseId::default(),
            )),
            false,
            0,
        );

        let data = PropertyData::from_storage(&property, String::new())
            .expect("an empty legacy column represents no value");

        assert!(data.value().is_none());
    }
}
