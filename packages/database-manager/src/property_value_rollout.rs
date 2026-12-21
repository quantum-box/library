/// Safe rollout states for normalized PropertyValue storage.
///
/// Existing slots always retain their legacy representation. Extended slots
/// never had a legacy column and require a dedicated, upgraded deployment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PropertyValueStorageMode {
    #[default]
    LegacyOnly,
    DualWriteLegacyRead,
    DualWriteCanonicalRead,
    /// Only for an explicit SDK opt-in. Not selectable by a rollout string.
    ExtendedCanonicalRead,
}

impl PropertyValueStorageMode {
    pub const fn capacity(self) -> crate::domain::PropertyCapacity {
        match self {
            Self::ExtendedCanonicalRead => {
                crate::domain::PropertyCapacity::Extended
            }
            _ => crate::domain::PropertyCapacity::Legacy,
        }
    }

    /// Reject an incompatible schema before constructing a column name.
    pub(crate) fn has_legacy_column(
        self,
        slot: u32,
    ) -> errors::Result<bool> {
        if slot as usize >= self.capacity().slots() {
            return Err(errors::Error::conflict(
                "unsupported Property slot",
            ));
        }
        Ok(slot <= crate::domain::MAX_PROPERTY_NUM)
    }

    pub const fn writes_canonical(self) -> bool {
        !matches!(self, Self::LegacyOnly)
    }

    pub const fn reads_canonical_first(self) -> bool {
        matches!(
            self,
            Self::DualWriteCanonicalRead | Self::ExtendedCanonicalRead
        )
    }

    pub const fn reads_or_shadows_canonical(self) -> bool {
        !matches!(self, Self::LegacyOnly)
    }
}

impl std::str::FromStr for PropertyValueStorageMode {
    type Err = errors::Error;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "legacy_only" => Ok(Self::LegacyOnly),
            "dual_write_legacy_read" => Ok(Self::DualWriteLegacyRead),
            "dual_write_canonical_read" => Ok(Self::DualWriteCanonicalRead),
            _ => Err(errors::Error::invalid(format!(
                "unknown PropertyValue storage mode {value}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_only_is_not_a_rollout_state() {
        assert!("canonical_only"
            .parse::<PropertyValueStorageMode>()
            .is_err());
    }

    #[test]
    fn storage_guards_match_the_sql_model_at_every_slot() {
        use PropertyValueStorageMode::*;
        for mode in [
            LegacyOnly,
            DualWriteLegacyRead,
            DualWriteCanonicalRead,
            ExtendedCanonicalRead,
        ] {
            for slot in (0..=256).chain([u32::MAX]) {
                match (mode, slot) {
                    (_, 0..=50) => {
                        assert!(mode.has_legacy_column(slot).unwrap())
                    }
                    (ExtendedCanonicalRead, 51..=255) => {
                        assert!(
                            mode.writes_canonical()
                                && mode.reads_canonical_first()
                        );
                        assert!(!mode.has_legacy_column(slot).unwrap());
                    }
                    _ => assert!(mode.has_legacy_column(slot).is_err()),
                }
            }
        }
    }

    #[test]
    fn storage_defaults_to_legacy_only() {
        assert_eq!(
            PropertyValueStorageMode::default(),
            PropertyValueStorageMode::LegacyOnly
        );
    }

    #[test]
    fn legacy_only_does_not_read_or_shadow_canonical_values() {
        assert!(!PropertyValueStorageMode::LegacyOnly
            .reads_or_shadows_canonical());
        assert!(PropertyValueStorageMode::DualWriteLegacyRead
            .reads_or_shadows_canonical());
    }
}
