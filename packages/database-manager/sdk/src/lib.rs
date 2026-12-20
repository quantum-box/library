//! Embed Library's typed database engine in a trusted Rust service.
//!
//! Run [`migrate`] separately with a schema owner. Call [`verify_schema`]
//! once with the runtime pool before attaching a [`DatabaseManager`], then
//! open a [`Session`] per authorized request.
//! The host authenticates the caller and enforces permissions on each database,
//! record and relation endpoint. The SDK scopes all operations to one tenant.
//!
//! ```no_run
//! use database_manager_sdk::{
//!     DatabaseManager, ExecutorAction, MySqlPool, PropertyType, TenantId,
//!     PropertyValueCommand, RecordPropertyPatch,
//! };
//!
//! async fn example(pool: MySqlPool, tenant: &TenantId, actor: &dyn ExecutorAction)
//!     -> database_manager_sdk::Result<()>
//! {
//!     let manager = DatabaseManager::from_pool(pool)?;
//!     let session = manager.session(tenant, actor)?;
//!     let db = session.create_database("Equipment").await?;
//!     let date = session.add_property(
//!         db.id(), "due", Some("Inspection date"), PropertyType::Date(Default::default()),
//!     ).await?;
//!     let record = session.create_record(db.id(), "Lift", vec![
//!         RecordPropertyPatch::new(date.id(), PropertyValueCommand::Date("2027-01-15".into())),
//!     ]).await?;
//!     let saved = session.get_record(db.id(), record.id()).await?;
//!     assert_eq!(saved.record_version(), record.record_version());
//!     Ok(())
//! }
//! ```

mod records;
mod schema;

pub use database_manager::usecase::{
    ArchivedProperty, ArchivedRecord, Backlink, RelatedRecord,
    VersionSummary,
};
pub use database_manager::{domain, migrate, verify_schema, UpsertOutcome};
pub use domain::{
    Data, DataId, Database, DatabaseId, Property, PropertyData,
    PropertyDataValue, PropertyId, PropertyType, PropertyValueCommand,
    RecordMutationDecision, RecordName, RecordOperationId,
    RecordPropertyPatch, RecordReference, RecordRejectionCode,
    RecordVersion, TypeRelation,
};
pub use errors::{Error, Result};
pub use schema::PropertyUpdate;
pub use sqlx::MySqlPool;
pub use tachyon_sdk::auth::{Executor, ExecutorAction};
pub use value_object::{OffsetPage, OffsetPaginator, TenantId, UserId};

use database_manager::{
    property_definition_rollout::PropertyDefinitionStorageMode,
    property_value_rollout::PropertyValueStorageMode, App,
};
use tachyon_sdk::auth::MultiTenancy;

/// A shared in-process client. Clones reuse the host's SQLx pool.
#[derive(Debug, Clone)]
pub struct DatabaseManager {
    app: App,
    names: std::sync::Arc<dyn database_manager::DatabaseNameWriter>,
}

impl DatabaseManager {
    /// Attach to a migrated database. This performs no DDL and opens no new pool.
    /// Write both supported formats and read typed definitions and values first.
    pub fn from_pool(pool: MySqlPool) -> Result<Self> {
        Self::attach(pool, PropertyValueStorageMode::DualWriteCanonicalRead)
    }

    /// Opt in to 256 properties on a dedicated database. All readers and
    /// writers of this schema must support slots beyond the legacy columns.
    pub fn from_pool_with_extended_properties(
        pool: MySqlPool,
    ) -> Result<Self> {
        Self::attach(pool, PropertyValueStorageMode::ExtendedCanonicalRead)
    }

    fn attach(
        pool: MySqlPool,
        mode: PropertyValueStorageMode,
    ) -> Result<Self> {
        let db = persistence::Db::from_pool(pool);
        let names = database_manager::interface_adapter::gateway::DatabaseRepositoryImpl::new(db.clone());
        let app = database_manager::factory_client_with_db(
            db,
            mode,
            PropertyDefinitionStorageMode::DualWriteCanonicalRead,
        )?;
        Ok(Self { app, names })
    }

    /// Bind an authenticated principal to one of its tenants for this request.
    /// The host must authorize the requested action and resources separately.
    pub fn session<'a>(
        &'a self,
        tenant: &'a TenantId,
        actor: &'a dyn ExecutorAction,
    ) -> Result<Session<'a>> {
        if actor.is_none() || actor.get_id().trim().is_empty() {
            return Err(Error::unauthorized(
                "an authenticated actor is required",
            ));
        }
        if !actor.has_tenant_id(tenant) {
            return Err(Error::forbidden(
                "actor has no access to this tenant",
            ));
        }
        Ok(Session {
            app: &self.app,
            names: self.names.as_ref(),
            tenant,
            actor,
            tenancy: MultiTenancy::new_operator(tenant.clone()),
        })
    }
}

/// One request's tenant and actor. Operations cannot override the tenant.
pub struct Session<'a> {
    app: &'a App,
    names: &'a dyn database_manager::DatabaseNameWriter,
    tenant: &'a TenantId,
    actor: &'a dyn ExecutorAction,
    tenancy: MultiTenancy,
}
