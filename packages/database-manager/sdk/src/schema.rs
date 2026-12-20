use crate::{
    Database, DatabaseId, Property, PropertyId, PropertyType, Result,
    Session,
};
use database_manager::{
    AddPropertyInputData, CreateDatabaseInputData, DeleteDatabaseInputData,
    DeletePropertyInputData, FindDatabasesInputData,
    GetDatabaseDefinitionInputData, UpdatePropertyInputData,
};

/// Only supplied fields are changed. The engine validates the resulting schema.
#[derive(Debug, Default)]
pub struct PropertyUpdate<'a> {
    pub name: Option<&'a str>,
    pub display_name: Option<&'a str>,
    pub property_type: Option<&'a PropertyType>,
    /// `None` preserves the current metadata. `Some(None)` removes it.
    /// `Some(Some(json))` replaces it with the supplied JSON document.
    pub metadata: Option<Option<serde_json::Value>>,
}

impl Session<'_> {
    /// Create a logical database in the current tenant, using the existing tables.
    pub async fn create_database(&self, name: &str) -> Result<Database> {
        // Database::new assumes that nonempty caller input is a valid Text.
        value_object::Text::new(name).map_err(crate::Error::invalid)?;
        self.app
            .create_database()
            .execute(CreateDatabaseInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                database_id: None,
                tenant_id: self.tenant,
                name,
            })
            .await
    }

    /// Keep the database ID, records and incoming relations intact.
    pub async fn rename_database(
        &self,
        id: &DatabaseId,
        name: &str,
    ) -> Result<Database> {
        let name =
            value_object::Text::new(name).map_err(crate::Error::invalid)?;
        self.names.rename(self.tenant, id, &name).await
    }

    /// Return the tenant's databases. Apply any host visibility rules before display.
    pub async fn list_databases(&self) -> Result<Vec<Database>> {
        self.app
            .find_database_usecase()
            .execute(&FindDatabasesInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
            })
            .await
    }

    /// Load the complete typed definition, including relation targets and metadata.
    pub async fn definition(
        &self,
        database_id: &DatabaseId,
    ) -> Result<(Database, Vec<Property>)> {
        self.app
            .get_database_definition_usecase()
            .execute(GetDatabaseDefinitionInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
            })
            .await
    }

    /// Add a typed property with a stable key and an optional user-facing label.
    pub async fn add_property(
        &self,
        database_id: &DatabaseId,
        name: &str,
        display_name: Option<&str>,
        property_type: PropertyType,
    ) -> Result<Property> {
        self.app
            .add_property()
            .execute(AddPropertyInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
                name,
                display_name,
                property_type,
            })
            .await
    }

    pub async fn update_property(
        &self,
        database_id: &DatabaseId,
        property_id: &PropertyId,
        changes: PropertyUpdate<'_>,
    ) -> Result<Property> {
        self.app
            .update_property()
            .execute(UpdatePropertyInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant,
                database_id,
                property_id,
                name: changes.name,
                display_name: changes.display_name,
                property_type: changes.property_type,
                meta_json: changes
                    .metadata
                    .map(|v| v.map(|doc| doc.to_string())),
            })
            .await
    }

    pub async fn delete_property(
        &self,
        database_id: &DatabaseId,
        property_id: &PropertyId,
    ) -> Result<Property> {
        self.app
            .delete_property_usecase()
            .execute(&DeletePropertyInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant.as_str(),
                database_id: database_id.as_str(),
                property_id: property_id.as_str(),
            })
            .await
    }

    pub async fn delete_database(
        &self,
        database_id: &DatabaseId,
    ) -> Result<Database> {
        self.app
            .delete_database_usecase()
            .execute(&DeleteDatabaseInputData {
                executor: self.actor,
                multi_tenancy: &self.tenancy,
                tenant_id: self.tenant.as_str(),
                database_id: database_id.as_str(),
            })
            .await
    }
}
