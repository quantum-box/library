use database_manager::{
    domain::PropertyType, AddPropertyInputData, CreateDatabaseInputData,
    DeleteDatabaseInputData, GetDatabaseDefinitionInputData,
};
use tachyon_sdk::auth;
use value_object::TenantId;

#[tokio::test]
#[ignore = "requires a database_test schema on DEV_DATABASE_URL"]
async fn test_create_new_database() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    let dsn = std::env::var("DEV_DATABASE_URL")
        .map(|url| format!("{}/database_test", url))
        .unwrap_or_else(|_| {
            "mysql://root:@localhost:15000/database_test".to_string()
        });
    let db = persistence::Db::new(&dsn).await;

    let tenant_id = TenantId::default();

    let executor = &auth::Executor::SystemUser;
    let multi_tenancy =
        &auth::MultiTenancy::new_operator(tenant_id.clone());

    // Exercise the same named-schema migration as an embedded caller.
    // Other tenants and the migration history must survive repeated runs.
    database_manager::App::migrate(db.clone()).await?;
    let client = database_manager::factory_client_with_db(
        db.clone(),
        Default::default(),
        Default::default(),
    )?;
    let database = client
        .create_database()
        .execute(CreateDatabaseInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: None,
            name: "test",
        })
        .await?;
    let property = client
        .add_property()
        .execute(AddPropertyInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            display_name: None,
            name: "property1",
            property_type: PropertyType::String,
        })
        .await?;
    database_manager::App::migrate(db).await?;
    let (_, properties) = client
        .get_database_definition_usecase()
        .execute(GetDatabaseDefinitionInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
        })
        .await?;
    assert_eq!(properties.len(), 1);
    assert_eq!(properties[0].id(), property.id());

    client
        .delete_database_usecase()
        .execute(&DeleteDatabaseInputData {
            executor,
            multi_tenancy,
            tenant_id: tenant_id.as_str(),
            database_id: database.id().as_str(),
        })
        .await?;
    Ok(())
}
