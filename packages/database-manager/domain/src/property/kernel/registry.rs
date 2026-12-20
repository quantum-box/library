use std::sync::Arc;

use serde_json::Value;

use crate::PropertyDataValue;

use super::{
    BuiltinPropertyTypeHandler, EncodedPropertyValue, OpaquePropertyConfig,
    OpaquePropertyValue, PROPERTY_TYPE_VERSION_V1, PropertyConfig,
    PropertyKind, PropertyTypeRef, PropertyValue, ResolvedPropertyConfig,
    ValueEncodingVersion,
};

/// A value whose type, encoding, and payload were validated by the built-in
/// registry.
///
/// Fields are intentionally private: callers can inspect a known value but
/// cannot forge an unsupported envelope and then mark it writable.
#[derive(Debug, Clone, PartialEq)]
pub struct KnownPropertyValue {
    type_ref: PropertyTypeRef,
    encoding_version: ValueEncodingVersion,
    // The read model and the write plan can share a large, immutable document.
    value: Arc<PropertyDataValue>,
}

impl KnownPropertyValue {
    fn from_validated_parts(
        type_ref: PropertyTypeRef,
        encoding_version: ValueEncodingVersion,
        value: PropertyDataValue,
    ) -> Self {
        Self {
            type_ref,
            encoding_version,
            value: Arc::new(value),
        }
    }

    pub fn type_ref(&self) -> &PropertyTypeRef {
        &self.type_ref
    }

    pub const fn encoding_version(&self) -> ValueEncodingVersion {
        self.encoding_version
    }

    pub fn value(&self) -> &PropertyDataValue {
        &self.value
    }

    pub fn into_value(self) -> PropertyDataValue {
        Arc::unwrap_or_clone(self.value)
    }

    pub fn ensure_writable(&self) -> errors::Result<()> {
        if self.value().kind().is_computed() {
            return Err(errors::Error::invalid(
                "computed properties are read-only",
            ));
        }
        let Some(handler) =
            BUILTIN_PROPERTY_TYPE_REGISTRY.resolve(&self.type_ref)
        else {
            return Err(super::unsupported_property_type(&self.type_ref));
        };
        if self.encoding_version != handler.value_encoding_version() {
            return Err(super::unsupported_property_value(
                &self.type_ref,
                self.encoding_version,
            ));
        }

        let value_type_ref = self.value.kind().type_ref();
        if value_type_ref != self.type_ref {
            return Err(errors::Error::invalid(format!(
                "property value {value_type_ref} does not match envelope {}",
                self.type_ref
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
pub(super) fn forge_known_property_value_for_test(
    type_ref: PropertyTypeRef,
    encoding_version: ValueEncodingVersion,
    value: PropertyDataValue,
) -> KnownPropertyValue {
    KnownPropertyValue {
        type_ref,
        encoding_version,
        value: Arc::new(value),
    }
}

// PropertyKind is generated from PropertyType. Build one handler per
// variant at compile time so a new type cannot be omitted from the registry.
static BUILTIN_HANDLERS: [BuiltinPropertyTypeHandler;
    PropertyKind::ALL.len()] = {
    let kinds = PropertyKind::ALL;
    let mut handlers = [BuiltinPropertyTypeHandler::new(kinds[0]);
        PropertyKind::ALL.len()];
    let mut index = 0;
    while index < kinds.len() {
        handlers[index] = BuiltinPropertyTypeHandler::new(kinds[index]);
        index += 1;
    }
    handlers
};

/// The single compile-time registry for built-in Property Type handlers.
///
/// Runtime code loading is deliberately unsupported: introducing a type is a
/// source-controlled domain change with an explicit version and rollout plan.
#[derive(Debug, Clone, Copy)]
pub struct BuiltinPropertyTypeRegistry;

pub const BUILTIN_PROPERTY_TYPE_REGISTRY: BuiltinPropertyTypeRegistry =
    BuiltinPropertyTypeRegistry;

impl EncodedPropertyValue {
    fn into_opaque(self) -> PropertyValue {
        PropertyValue::Opaque(OpaquePropertyValue {
            type_ref: self.type_ref,
            encoding_version: self.encoding_version,
            raw_value: self.raw_value,
        })
    }
}

impl BuiltinPropertyTypeRegistry {
    pub fn handlers(&self) -> &'static [BuiltinPropertyTypeHandler] {
        &BUILTIN_HANDLERS
    }

    pub fn resolve(
        &self,
        type_ref: &PropertyTypeRef,
    ) -> Option<&'static BuiltinPropertyTypeHandler> {
        BUILTIN_HANDLERS.iter().find(|handler| {
            handler.kind().key() == type_ref.key.as_str()
                && type_ref.version == PROPERTY_TYPE_VERSION_V1
        })
    }

    pub fn decode_config(
        &self,
        type_ref: PropertyTypeRef,
        raw_config: Value,
    ) -> errors::Result<ResolvedPropertyConfig> {
        let Some(handler) = self.resolve(&type_ref) else {
            return Ok(ResolvedPropertyConfig::Opaque(
                OpaquePropertyConfig {
                    type_ref,
                    raw_config,
                },
            ));
        };

        Ok(ResolvedPropertyConfig::Known(
            handler.decode_config(raw_config)?,
        ))
    }

    pub fn encode_config(
        &self,
        config: &PropertyConfig,
    ) -> errors::Result<Value> {
        config.handler().encode_config(config)
    }

    pub fn decode_value(
        &self,
        type_ref: PropertyTypeRef,
        encoding_version: ValueEncodingVersion,
        config: &ResolvedPropertyConfig,
        raw_value: Value,
    ) -> errors::Result<PropertyValue> {
        self.decode_envelope(
            config,
            EncodedPropertyValue {
                type_ref,
                encoding_version,
                raw_value,
            },
        )
    }

    pub fn decode_envelope(
        &self,
        config: &ResolvedPropertyConfig,
        envelope: EncodedPropertyValue,
    ) -> errors::Result<PropertyValue> {
        match config {
            ResolvedPropertyConfig::Known(config) => {
                self.decode_for_type(config, envelope)
            }
            ResolvedPropertyConfig::Opaque(_) => Ok(envelope.into_opaque()),
        }
    }

    /// A caller that already has a built-in definition can borrow its config
    /// directly, including large option lists and formula expressions.
    pub fn decode_for_type(
        &self,
        config: &PropertyConfig,
        envelope: EncodedPropertyValue,
    ) -> errors::Result<PropertyValue> {
        let Some(handler) =
            self.resolve(&envelope.type_ref).filter(|handler| {
                handler.value_encoding_version()
                    == envelope.encoding_version
            })
        else {
            return Ok(envelope.into_opaque());
        };
        if config.kind() != handler.kind() {
            return Err(errors::Error::invalid(format!(
                "property config {} does not match value envelope {}",
                config.type_ref(),
                envelope.type_ref
            )));
        }
        let value = handler.decode_value(config, envelope.raw_value)?;
        Ok(PropertyValue::Known(
            KnownPropertyValue::from_validated_parts(
                envelope.type_ref,
                envelope.encoding_version,
                value,
            ),
        ))
    }

    pub fn normalize_value(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<KnownPropertyValue> {
        self.normalize_owned(config, value.clone())
    }

    pub(crate) fn normalize_owned(
        &self,
        config: &PropertyConfig,
        value: PropertyDataValue,
    ) -> errors::Result<KnownPropertyValue> {
        let handler = config.handler();
        handler.validate_value(config, &value)?;
        Ok(KnownPropertyValue::from_validated_parts(
            config.type_ref(),
            handler.value_encoding_version(),
            value,
        ))
    }

    pub fn encode_value(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<Value> {
        config.handler().encode_value(config, value)
    }

    pub fn encode_envelope(
        &self,
        config: &PropertyConfig,
        value: &PropertyDataValue,
    ) -> errors::Result<EncodedPropertyValue> {
        let handler = config.handler();
        Ok(EncodedPropertyValue {
            type_ref: config.type_ref(),
            encoding_version: handler.value_encoding_version(),
            raw_value: handler.encode_value(config, value)?,
        })
    }
}
