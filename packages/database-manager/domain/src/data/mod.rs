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

    pub fn delete_property_data(&self, property_id: &PropertyId) -> Self {
        let value = self
            .value
            .iter()
            .map(|v| v.delete_property_data(property_id))
            .collect::<Vec<Data>>();
        Self { value }
    }
}

#[derive(Getters, Debug, Clone, Serialize)]
pub struct Data {
    id: DataId,
    tenant_id: TenantId,
    database_id: DatabaseId,
    name: Text,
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
        rules::put(&mut self.property_data, value);
        self
    }

    fn position(&self, id: &PropertyId) -> Option<usize> {
        rules::position(&self.property_data, id.as_str().as_bytes())
    }

    pub fn get_property_data(
        &self,
        property_id: &PropertyId,
    ) -> Option<&PropertyData> {
        self.position(property_id)
            .map(|index| &self.property_data[index])
    }

    pub fn add_property_data(
        &mut self,
        property_data: PropertyData,
    ) -> anyhow::Result<()> {
        if let Some(envelope) = property_data.envelope() {
            envelope.ensure_writable()?;
        }
        if self.position(property_data.property_id()).is_some() {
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

    pub fn update_name(&mut self, name: &Text) {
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
        rules::replace_many(&mut self.property_data, data)?;
        self.updated_at = Utc::now();
        Ok(())
    }

    pub fn update_property_data(
        &mut self,
        data: &PropertyData,
    ) -> errors::Result<()> {
        let index = rules::replacement_position(&self.property_data, data)?;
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
