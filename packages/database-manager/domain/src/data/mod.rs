mod property_data;
mod property_data_value;
mod property_value_command;
mod record_mutation;
mod record_operation;
mod record_version;

use chrono::{DateTime, Utc};
pub use property_data::*;
pub use property_data_value::*;
pub use property_value_command::*;
pub use record_mutation::*;
pub use record_operation::*;
pub use record_version::*;
use util::macros::*;

use super::*;
use serde::Serialize;
use std::collections::HashSet;
use std::fmt::Debug;

#[derive(Debug, Clone, Copy)]
pub enum DataListOrder {
    Id,
    NewestFirst,
}

#[derive(Debug, Clone, Serialize, Getters)]
pub struct DataCollection {
    value: Vec<Data>,
}

impl DataCollection {
    pub fn new(value: Vec<Data>) -> Self {
        Self { value }
    }

    /// Move a snapshot into its reader without cloning record bodies.
    pub fn into_vec(self) -> Vec<Data> {
        self.value
    }

    pub fn delete_property_data(&self, property_id: &PropertyId) -> Self {
        let value = self
            .value
            .iter()
            .map(|v| v.delete_property_data(property_id))
            .collect::<Vec<Data>>();
        Self { value }
    }
}

/// A record title is stored in a character column. Count Unicode scalar
/// values so the existing 191-character limit applies to every language.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct RecordName(String);

impl RecordName {
    pub const MAX_CHARS: usize = 191;

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::str::FromStr for RecordName {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        anyhow::ensure!(!value.trim().is_empty(), "record name is empty");
        anyhow::ensure!(
            value.chars().nth(Self::MAX_CHARS).is_none(),
            "record name must be at most {} characters",
            Self::MAX_CHARS
        );
        Ok(Self(value.to_owned()))
    }
}

impl std::fmt::Display for RecordName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Getters, Debug, Clone, Serialize)]
pub struct Data {
    id: DataId,
    tenant_id: TenantId,
    database_id: DatabaseId,
    name: RecordName,
    record_version: RecordVersion,
    property_data: Vec<PropertyData>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

fn ensure_unique_properties(values: &[PropertyData]) -> errors::Result<()> {
    let mut ids = HashSet::with_capacity(values.len());
    for value in values {
        if !ids.insert(value.property_id()) {
            return Err(errors::Error::invalid(format!(
                "duplicate Property {}",
                value.property_id()
            )));
        }
    }
    Ok(())
}

impl Data {
    pub fn new(
        id: &DataId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        property_data: Vec<PropertyData>,
        created_at: DateTime<Utc>,
        updated_at: DateTime<Utc>,
    ) -> anyhow::Result<Self> {
        Self::restore(
            id,
            tenant_id,
            database_id,
            name,
            RecordVersion::INITIAL,
            property_data,
            created_at,
            updated_at,
        )
    }

    /// Rehydrates a persisted record without replacing its storage version.
    #[allow(clippy::too_many_arguments)]
    pub fn restore(
        id: &DataId,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        record_version: RecordVersion,
        property_data: Vec<PropertyData>,
        created_at: DateTime<Utc>,
        updated_at: DateTime<Utc>,
    ) -> anyhow::Result<Self> {
        ensure_unique_properties(&property_data)?;
        Ok(Self {
            id: id.clone(),
            tenant_id: tenant_id.clone(),
            database_id: database_id.clone(),
            name: name.parse()?,
            record_version,
            property_data,
            created_at,
            updated_at,
        })
    }

    /// Overlay derived values without changing the persisted record revision.
    pub(crate) fn with_derived_value(
        mut self,
        value: PropertyData,
    ) -> Self {
        self.set_value(value);
        self
    }

    /// Keep the order of restored fields, appending only when a validated
    /// change or a computed projection adds a previously absent field.
    fn set_value(&mut self, value: PropertyData) {
        if let Some(current) = self
            .property_data
            .iter_mut()
            .find(|pd| pd.property_id() == value.property_id())
        {
            *current = value;
        } else {
            self.property_data.push(value);
        }
    }

    pub fn get_property_data(
        &self,
        property_id: &PropertyId,
    ) -> Option<&PropertyData> {
        self.property_data
            .iter()
            .find(|pd| pd.property_id() == property_id)
    }

    pub fn add_property_data(
        &mut self,
        property_data: PropertyData,
    ) -> anyhow::Result<()> {
        if let Some(envelope) = property_data.envelope() {
            envelope.ensure_writable()?;
        }
        if self
            .property_data
            .iter()
            .any(|pd| pd.property_id() == property_data.property_id())
        {
            anyhow::bail!(
                "PropertyData with property_id {} already exists",
                property_data.property_id()
            );
        }
        self.property_data.push(property_data);
        self.updated_at = Utc::now();
        Ok(())
    }

    /// Mirrors the version a storage write assigned to this record.
    ///
    /// Version assignment belongs to the persistence boundary, which
    /// increments inside the row lock so two writers can never produce the
    /// same version. The entity only adopts the result after the write has
    /// committed, so a response built from it carries the version a re-read
    /// would return instead of the one the caller loaded before writing.
    pub fn apply_persisted_version(
        &mut self,
        record_version: RecordVersion,
    ) {
        self.record_version = record_version;
    }

    pub fn update_name(&mut self, name: &RecordName) {
        self.name = name.clone();
        self.updated_at = Utc::now();
    }

    /// Resolve every slot before replacing any of them. A failed batch must
    /// leave both the contents and the original timestamp intact.
    pub fn update_many_property_data(
        &mut self,
        data: Vec<PropertyData>,
    ) -> errors::Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        ensure_unique_properties(&data)?;
        let positions = data
            .iter()
            .map(|value| self.replacement_position(value))
            .collect::<errors::Result<Vec<_>>>()?;
        for (index, value) in positions.into_iter().zip(data) {
            self.property_data[index] = value;
        }
        self.updated_at = Utc::now();
        Ok(())
    }

    fn replacement_position(
        &self,
        next: &PropertyData,
    ) -> errors::Result<usize> {
        let id = next.property_id();
        let index = self
            .property_data
            .iter()
            .position(|pd| pd.property_id() == id)
            .ok_or_else(|| {
                errors::Error::invalid(format!(
                    "PropertyData with property_id {id} does not exist"
                ))
            })?;
        let current = &self.property_data[index];
        if let Some(value) = current.envelope() {
            value.ensure_writable()?;
            if let Some(replacement) = next.envelope()
                && value.type_ref() != replacement.type_ref()
            {
                return Err(errors::Error::conflict(
                    "Property definition changed during record mutation",
                ));
            }
            if matches!(current.value(), Some(PropertyDataValue::Id(_)))
                && current.value() != next.value()
            {
                return Err(errors::Error::business_logic(
                    "Id property is immutable",
                ));
            }
        }
        if let Some(value) = next.envelope() {
            value.ensure_writable()?;
        }
        Ok(index)
    }

    pub fn update_property_data(
        &mut self,
        data: &PropertyData,
    ) -> errors::Result<()> {
        let index = self.replacement_position(data)?;
        self.property_data[index] = data.clone();
        self.updated_at = Utc::now();
        Ok(())
    }

    pub fn delete_property_data(&self, property_id: &PropertyId) -> Self {
        let mut record = self.clone();
        record
            .property_data
            .retain(|value| value.property_id() != property_id);
        if record.property_data.len() != self.property_data.len() {
            record.updated_at = Utc::now();
        }
        record
    }
}

def_id!(DataId, "data_");

#[async_trait::async_trait]
pub trait DataRepository: Debug + Send + Sync + 'static {
    async fn find_by_ids(
        &self,
        ids: &[DataId],
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Vec<Data>> {
        let mut records = Vec::new();
        for id in ids {
            if let Some(record) =
                self.find_by_id(id, database_id, tenant_id).await?
            {
                records.push(record);
            }
        }
        Ok(records)
    }

    async fn find_by_id(
        &self,
        id: &DataId,
        database_id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<Option<Data>>;
    async fn find_all(
        &self,
        id: &DatabaseId,
        tenant_id: &TenantId,
    ) -> errors::Result<DataCollection>;
    async fn delete(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        id: &DataId,
    ) -> errors::Result<()>;
    async fn delete_all(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
    ) -> errors::Result<()>;
    async fn find_all_with_paging(
        &self,
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        page: OffsetPage,
        order: DataListOrder,
    ) -> errors::Result<(DataCollection, OffsetPaginator)>;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn property(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        name: &str,
        property_num: u32,
    ) -> Property {
        Property::new(
            &PropertyId::default(),
            tenant_id,
            database_id,
            name,
            &PropertyType::String,
            false,
            property_num,
        )
    }

    fn data(
        tenant_id: &TenantId,
        database_id: &DatabaseId,
        property_data: Vec<PropertyData>,
    ) -> Data {
        let now = Utc::now();
        Data::new(
            &DataId::default(),
            tenant_id,
            database_id,
            "fixture",
            property_data,
            now,
            now,
        )
        .unwrap()
    }

    #[test]
    fn new_records_start_at_v1_and_restore_keeps_persisted_version() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let data_id = DataId::default();
        let created_at = Utc::now();
        let updated_at = created_at + chrono::Duration::seconds(5);

        let new_record = Data::new(
            &data_id,
            &tenant_id,
            &database_id,
            "new",
            vec![],
            created_at,
            updated_at,
        )
        .expect("new record");
        assert_eq!(new_record.record_version().get(), 1);

        let restored = Data::restore(
            &data_id,
            &tenant_id,
            &database_id,
            "restored",
            RecordVersion::new(9).expect("persisted version"),
            vec![],
            created_at,
            updated_at,
        )
        .expect("restored record");
        assert_eq!(restored.record_version().get(), 9);
        assert_eq!(*restored.updated_at(), updated_at);
    }

    #[test]
    fn delete_property_data_removes_only_the_target_property() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let target = property(&tenant_id, &database_id, "target", 0);
        let retained = property(&tenant_id, &database_id, "retained", 1);
        let data = data(
            &tenant_id,
            &database_id,
            vec![
                PropertyData::new(&target, "remove".to_string()).unwrap(),
                PropertyData::new(&retained, "keep".to_string()).unwrap(),
            ],
        );

        let result = data.delete_property_data(target.id());

        assert!(result.get_property_data(target.id()).is_none());
        assert_eq!(
            result
                .get_property_data(retained.id())
                .expect("retained property data")
                .string_value(),
            "keep"
        );
    }

    #[test]
    fn record_names_use_character_limits_for_writes_and_reads() {
        let tenant = TenantId::default();
        let database =
            Database::new(&DatabaseId::default(), &tenant, "records");
        let id = DataId::default();
        let title = "議".repeat(191);
        let created =
            CreateRecordCommand::plan(&database, &id, &title, &[], vec![])
                .unwrap()
                .into_record();
        assert_eq!(created.name().as_str(), title);
        assert_eq!(serde_json::to_value(&created).unwrap()["name"], title);
        // Other text fields retain their existing byte limits.
        assert!(title.parse::<value_object::Text>().is_err());
        let renamed = format!("{}📝", "あ".repeat(190));
        let command =
            PatchRecordCommand::plan(created, &renamed, &[], vec![], None)
                .unwrap();
        let stored = command.record();
        let restored = Data::restore(
            &id,
            &tenant,
            database.id(),
            stored.name().as_str(),
            *stored.record_version(),
            vec![],
            *stored.created_at(),
            *stored.updated_at(),
        )
        .unwrap();
        assert_eq!(restored.name().as_str(), renamed);
        let patch =
            RecordPatch::new(Some(renamed.parse().unwrap()), vec![]);
        assert_eq!(patch.name().as_ref().unwrap(), restored.name());
        for invalid in [" ".to_owned(), "a".repeat(192), "議".repeat(192)]
        {
            assert!(
                CreateRecordCommand::plan(
                    &database,
                    &id,
                    &invalid,
                    &[],
                    vec![]
                )
                .is_err()
            );
            assert!(
                PatchRecordCommand::plan(
                    restored.clone(),
                    &invalid,
                    &[],
                    vec![],
                    None
                )
                .is_err()
            );
        }
    }

    #[test]
    fn consuming_a_collection_reuses_the_record_buffer() {
        let rows = vec![data(
            &TenantId::default(),
            &DatabaseId::default(),
            vec![],
        )];
        let buffer = rows.as_ptr();
        let snapshot = DataCollection::new(rows).into_vec();
        assert_eq!(snapshot.as_ptr(), buffer);
        assert_eq!(snapshot.len(), 1);
    }

    #[test]
    fn delete_property_data_is_safe_for_collections_and_missing_values() {
        let tenant_id = TenantId::default();
        let database_id = DatabaseId::default();
        let target = property(&tenant_id, &database_id, "target", 0);
        let retained = property(&tenant_id, &database_id, "retained", 1);
        let collection = DataCollection::new(vec![
            data(
                &tenant_id,
                &database_id,
                vec![
                    PropertyData::new(&target, "remove".to_string())
                        .unwrap(),
                    PropertyData::new(&retained, "first".to_string())
                        .unwrap(),
                ],
            ),
            data(
                &tenant_id,
                &database_id,
                vec![
                    PropertyData::new(&retained, "second".to_string())
                        .unwrap(),
                ],
            ),
        ]);

        let result = collection.delete_property_data(target.id());

        assert_eq!(result.value().len(), 2);
        assert!(
            result
                .value()
                .iter()
                .all(|item| item.get_property_data(target.id()).is_none())
        );
        assert_eq!(
            result.value()[0]
                .get_property_data(retained.id())
                .expect("first retained property data")
                .string_value(),
            "first"
        );
        assert_eq!(
            result.value()[1]
                .get_property_data(retained.id())
                .expect("second retained property data")
                .string_value(),
            "second"
        );
    }
}
