use std::{sync::Arc, time::Duration};

use database_manager::domain::{
    AddPropertyCommand, DatabaseId, Property, PropertyRepository,
    PropertySchemaMutationPort, PropertyType, PropertyValueCommand,
    RollupFunction, TypeId, TypeRelation, TypeRollup,
};
use database_manager::interface_adapter::gateway::PropertyRepositoryImpl;
use database_manager::{
    AddDataInputData, AddPropertyInputData, CreateDatabaseInputData,
    GetDataInputData, PropertyDataInputData,
};
use sqlx::Row;
use tachyon_sdk::auth;
use tokio::sync::Barrier;
use value_object::{DatabaseUrl, TenantId};

async fn mysql_fixture(
    name: &str,
) -> anyhow::Result<(
    Arc<persistence::Db>,
    database_manager::App,
    TenantId,
    database_manager::domain::Database,
)> {
    dotenvy::dotenv().ok();
    let dsn: DatabaseUrl = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@localhost:15000".to_string())
        .parse::<DatabaseUrl>()?
        .use_database("tachyon_apps_database_manager");
    let db = persistence::Db::new(dsn.to_string()).await;
    sqlx::migrate!("./migrations")
        .run(db.pool().as_ref())
        .await?;
    let app = database_manager::factory_client(dsn.to_string()).await?;
    let tenant_id = TenantId::default();
    let multi_tenancy = auth::MultiTenancy::new_operator(tenant_id.clone());
    let database = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &multi_tenancy,
            database_id: None,
            tenant_id: &tenant_id,
            name,
        })
        .await?;

    Ok((db, app, tenant_id, database))
}

async fn add_after_barrier(
    app: database_manager::App,
    barrier: Arc<Barrier>,
    tenant_id: TenantId,
    database_id: DatabaseId,
    name: &'static str,
    property_type: PropertyType,
) -> errors::Result<Property> {
    barrier.wait().await;
    let multi_tenancy = auth::MultiTenancy::new_operator(tenant_id.clone());
    app.add_property()
        .execute(AddPropertyInputData {
            display_name: None,
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &multi_tenancy,
            tenant_id: &tenant_id,
            database_id: &database_id,
            name,
            property_type,
        })
        .await
}

async fn scoped_counts(
    db: &persistence::Db,
    tenant_id: &TenantId,
    database_id: &DatabaseId,
) -> anyhow::Result<(i64, i64, i64)> {
    let pool = db.pool();
    let field_row = sqlx::query(
        r#"
        SELECT CAST(COUNT(*) AS SIGNED) AS field_count,
               CAST(COUNT(DISTINCT field_num) AS SIGNED) AS slot_count
        FROM fields
        WHERE tenant_id = ? AND object_id = ?
        "#,
    )
    .bind(tenant_id.to_string())
    .bind(database_id.to_string())
    .fetch_one(pool.as_ref())
    .await?;
    let relation_count = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT CAST(COUNT(*) AS SIGNED)
        FROM relationships
        WHERE tenant_id = ? AND object_id = ?
        "#,
    )
    .bind(tenant_id.to_string())
    .bind(database_id.to_string())
    .fetch_one(pool.as_ref())
    .await?;

    Ok((
        field_row.try_get("field_count")?,
        field_row.try_get("slot_count")?,
        relation_count,
    ))
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn removing_all_properties_leaves_no_values_in_reusable_slots(
) -> anyhow::Result<()> {
    let (db, app, tenant_id, database) =
        mysql_fixture("reusable-slots").await?;
    let executor = &auth::Executor::SystemUser;
    let multi_tenancy =
        &auth::MultiTenancy::new_operator(tenant_id.clone());
    let repo = PropertyRepositoryImpl::new(db.clone());
    let field = |name| {
        AddPropertyCommand::new(
            &tenant_id,
            database.id(),
            name,
            &PropertyType::String,
        )
    };
    let first = repo.add_property_atomically(&field("first")).await?;
    let second = repo.add_property_atomically(&field("second")).await?;
    let row = app
        .add_data_usecase()
        .execute(AddDataInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            name: "kept",
            property_data: [&first, &second]
                .into_iter()
                .map(|property| {
                    PropertyDataInputData::new(
                        property.id(),
                        PropertyValueCommand::String(
                            property.name().clone(),
                        ),
                    )
                })
                .collect(),
        })
        .await?;
    repo.delete_all(&tenant_id, database.id()).await?;
    repo.delete_all(&tenant_id, database.id()).await?;
    let new_first = repo
        .add_property_atomically(&field("replacement_a"))
        .await?;
    let new_second = repo
        .add_property_atomically(&field("replacement_b"))
        .await?;
    let current = app
        .get_data_usecase()
        .execute(&GetDataInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            data_id: row.id(),
        })
        .await?;
    for (old, new) in [(&first, &new_first), (&second, &new_second)] {
        assert_eq!(old.property_num(), new.property_num());
        assert!(current
            .get_property_data(new.id())
            .unwrap()
            .value()
            .is_none());
    }
    assert_eq!(
        current.record_version().get(),
        row.record_version().get() + 1
    );
    assert_eq!(current.name(), row.name());
    let archived: i64 = sqlx::query_scalar(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM record_version_properties
         WHERE tenant_id = ? AND database_id = ? AND data_id = ? AND record_version = ?",
    )
    .bind(tenant_id.as_str())
    .bind(database.id().as_str())
    .bind(row.id().as_str())
    .bind(row.record_version().get())
    .fetch_one(db.pool().as_ref())
    .await?;
    assert_eq!(archived, 2);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn concurrent_string_properties_receive_distinct_legacy_slots(
) -> anyhow::Result<()> {
    let (db, app, tenant_id, database) =
        mysql_fixture("concurrent-string-slots").await?;
    let barrier = Arc::new(Barrier::new(2));

    let (first, second) = tokio::join!(
        add_after_barrier(
            app.clone(),
            barrier.clone(),
            tenant_id.clone(),
            database.id().clone(),
            "first",
            PropertyType::String,
        ),
        add_after_barrier(
            app,
            barrier,
            tenant_id.clone(),
            database.id().clone(),
            "second",
            PropertyType::String,
        ),
    );
    let first = first?;
    let second = second?;

    assert_ne!(first.property_num(), second.property_num());
    assert_eq!(
        scoped_counts(db.as_ref(), &tenant_id, database.id()).await?,
        (2, 2, 0)
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn simultaneous_first_fields_in_distinct_databases_all_survive(
) -> anyhow::Result<()> {
    // Independent installs lock different objects but the same index gap
    // for their first fields. None is a duplicate of another.
    let (db, app, tenant, first) =
        mysql_fixture("initial-fields-a").await?;
    let scope = auth::MultiTenancy::new_operator(tenant.clone());
    let mut databases = vec![first];
    for name in ["initial-fields-b", "initial-fields-c"] {
        databases.push(
            app.create_database()
                .execute(CreateDatabaseInputData {
                    executor: &auth::Executor::SystemUser,
                    multi_tenancy: &scope,
                    database_id: None,
                    tenant_id: &tenant,
                    name,
                })
                .await?,
        );
    }
    let barrier = Arc::new(Barrier::new(databases.len()));
    let add = |index: usize| {
        add_after_barrier(
            app.clone(),
            barrier.clone(),
            tenant.clone(),
            databases[index].id().clone(),
            "title",
            PropertyType::String,
        )
    };
    tokio::try_join!(add(0), add(1), add(2))?;
    for database in &databases {
        assert_eq!(
            scoped_counts(&db, &tenant, database.id()).await?,
            (1, 1, 0)
        );
    }
    Ok(())
}

/// A new database has no fields to lock. Locking the index gap in their
/// place would block every other new database, and two that do so deadlock.
#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn an_unfinished_first_field_does_not_block_another_new_database(
) -> anyhow::Result<()> {
    let (db, app, tenant, first) = mysql_fixture("unfinished").await?;
    let scope = auth::MultiTenancy::new_operator(tenant.clone());
    let second = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &scope,
            database_id: None,
            tenant_id: &tenant,
            name: "neighbour",
        })
        .await?;
    let add = |database: &DatabaseId, property_type| {
        add_after_barrier(
            app.clone(),
            Arc::new(Barrier::new(1)),
            tenant.clone(),
            database.clone(),
            "first",
            property_type,
        )
    };

    // Stop the first addition after it wrote its field.
    let mut blocker = db.pool().begin().await?;
    sqlx::query(
        "SELECT id FROM relationships WHERE tenant_id = ? FOR UPDATE",
    )
    .bind(tenant.to_string())
    .fetch_all(&mut *blocker)
    .await?;
    let unfinished = tokio::spawn(add(
        first.id(),
        PropertyType::Relation(TypeRelation::new(first.id().clone())),
    ));
    let waiting = async {
        loop {
            let count = sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM information_schema.innodb_trx
                 WHERE trx_state = 'LOCK WAIT'
                   AND trx_query LIKE '%INSERT INTO relationships%'",
            )
            .fetch_one(db.pool().as_ref())
            .await?;
            if count > 0 {
                return Ok::<_, sqlx::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), waiting).await??;

    let neighbour = tokio::time::timeout(
        Duration::from_secs(5),
        add(second.id(), PropertyType::String),
    )
    .await;
    blocker.rollback().await?;
    unfinished.await??;
    neighbour.expect("the other database had to wait")?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn concurrent_id_properties_have_one_winner_and_no_residue(
) -> anyhow::Result<()> {
    let (db, app, tenant_id, database) =
        mysql_fixture("concurrent-id-singleton").await?;
    let barrier = Arc::new(Barrier::new(2));

    let (first, second) = tokio::join!(
        add_after_barrier(
            app.clone(),
            barrier.clone(),
            tenant_id.clone(),
            database.id().clone(),
            "first-id",
            PropertyType::Id(TypeId::new(true)),
        ),
        add_after_barrier(
            app,
            barrier,
            tenant_id.clone(),
            database.id().clone(),
            "second-id",
            PropertyType::Id(TypeId::new(false)),
        ),
    );

    let success_count = [&first, &second]
        .into_iter()
        .filter(|result| result.is_ok())
        .count();
    let conflict_count = [&first, &second]
        .into_iter()
        .filter(|result| {
            matches!(result, Err(errors::Error::Conflict { .. }))
        })
        .count();
    assert_eq!(success_count, 1);
    assert_eq!(conflict_count, 1);
    assert_eq!(
        scoped_counts(db.as_ref(), &tenant_id, database.id()).await?,
        (1, 1, 0),
        "the losing mutation must leave neither a field nor relation metadata"
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn opposite_relation_additions_lock_endpoints_without_deadlock(
) -> anyhow::Result<()> {
    let (db, app, tenant_id, database_a) =
        mysql_fixture("opposite-relation-a").await?;
    let multi_tenancy = auth::MultiTenancy::new_operator(tenant_id.clone());
    let database_b = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &multi_tenancy,
            database_id: None,
            tenant_id: &tenant_id,
            name: "opposite-relation-b",
        })
        .await?;
    let barrier = Arc::new(Barrier::new(2));

    let (a_to_b, b_to_a) =
        tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(
                add_after_barrier(
                    app.clone(),
                    barrier.clone(),
                    tenant_id.clone(),
                    database_a.id().clone(),
                    "a-to-b",
                    PropertyType::Relation(TypeRelation::new(
                        database_b.id().clone(),
                    )),
                ),
                add_after_barrier(
                    app,
                    barrier,
                    tenant_id.clone(),
                    database_b.id().clone(),
                    "b-to-a",
                    PropertyType::Relation(TypeRelation::new(
                        database_a.id().clone(),
                    )),
                ),
            )
        })
        .await
        .expect("opposite Relation additions must not deadlock");
    a_to_b?;
    b_to_a?;

    assert_eq!(
        scoped_counts(db.as_ref(), &tenant_id, database_a.id()).await?,
        (1, 1, 1)
    );
    assert_eq!(
        scoped_counts(db.as_ref(), &tenant_id, database_b.id()).await?,
        (1, 1, 1)
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn rollup_creation_and_target_deletion_have_one_winner(
) -> anyhow::Result<()> {
    let (db, app, tenant, source) = mysql_fixture("rollup-source").await?;
    let tenancy = auth::MultiTenancy::new_operator(tenant.clone());
    let target = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &tenancy,
            database_id: None,
            tenant_id: &tenant,
            name: "rollup-target",
        })
        .await?;
    let repo = PropertyRepositoryImpl::new(db.clone());
    let amount = repo
        .add_property_atomically(&AddPropertyCommand::new(
            &tenant,
            target.id(),
            "amount",
            &PropertyType::Integer,
        ))
        .await?;
    let relation = repo
        .add_property_atomically(&AddPropertyCommand::new(
            &tenant,
            source.id(),
            "lines",
            &PropertyType::Relation(TypeRelation::new(target.id().clone())),
        ))
        .await?;
    let add = AddPropertyCommand::new(
        &tenant,
        source.id(),
        "total",
        &PropertyType::Rollup(TypeRollup {
            relation_property_id: relation.id().to_string(),
            target_property_id: amount.id().to_string(),
            function: RollupFunction::Sum,
            decimal: Default::default(),
        }),
    );
    let (created, deleted) =
        tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(
                repo.add_property_atomically(&add),
                repo.delete_property_atomically(
                    &tenant,
                    target.id(),
                    amount.id()
                ),
            )
        })
        .await?;
    match (created, deleted) {
        (Ok(_), Err(errors::Error::Conflict { .. })) => {
            assert_eq!(
                scoped_counts(&db, &tenant, source.id()).await?,
                (2, 2, 1)
            );
            assert_eq!(
                scoped_counts(&db, &tenant, target.id()).await?,
                (1, 1, 0)
            );
        }
        (Err(errors::Error::BadRequest { .. }), Ok(_)) => {
            assert_eq!(
                scoped_counts(&db, &tenant, source.id()).await?,
                (1, 1, 1)
            );
            assert_eq!(
                scoped_counts(&db, &tenant, target.id()).await?,
                (0, 0, 0)
            );
        }
        result => panic!("unexpected concurrent schema result: {result:?}"),
    }
    Ok(())
}

#[derive(Clone, Copy, Debug)]
enum RollupDependency {
    Relation,
    WholeTarget,
}

/// The other ways to remove a property a rollup reads. They wait for the
/// same database locks, so the loser must see what the winner committed.
async fn rollup_creation_races_removal_of(
    dependency: RollupDependency,
) -> anyhow::Result<()> {
    let (db, app, tenant, source) = mysql_fixture("rollup-source").await?;
    let tenancy = auth::MultiTenancy::new_operator(tenant.clone());
    let target = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor: &auth::Executor::SystemUser,
            multi_tenancy: &tenancy,
            database_id: None,
            tenant_id: &tenant,
            name: "rollup-target",
        })
        .await?;
    let repo = PropertyRepositoryImpl::new(db.clone());
    let amount = repo
        .add_property_atomically(&AddPropertyCommand::new(
            &tenant,
            target.id(),
            "amount",
            &PropertyType::Integer,
        ))
        .await?;
    let relation = repo
        .add_property_atomically(&AddPropertyCommand::new(
            &tenant,
            source.id(),
            "lines",
            &PropertyType::Relation(TypeRelation::new(target.id().clone())),
        ))
        .await?;
    let add = AddPropertyCommand::new(
        &tenant,
        source.id(),
        "total",
        &PropertyType::Rollup(TypeRollup {
            relation_property_id: relation.id().to_string(),
            target_property_id: amount.id().to_string(),
            function: RollupFunction::Sum,
            decimal: Default::default(),
        }),
    );
    let remove = async {
        match dependency {
            RollupDependency::Relation => repo
                .delete_property_atomically(
                    &tenant,
                    source.id(),
                    relation.id(),
                )
                .await
                .map(|_| ()),
            RollupDependency::WholeTarget => {
                repo.delete_all(&tenant, target.id()).await
            }
        }
    };
    let (created, removed) =
        tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(repo.add_property_atomically(&add), remove)
        })
        .await?;
    let source_counts = scoped_counts(&db, &tenant, source.id()).await?;
    let target_counts = scoped_counts(&db, &tenant, target.id()).await?;
    match (created, removed) {
        (Ok(_), Err(errors::Error::Conflict { .. })) => {
            assert_eq!(source_counts, (2, 2, 1));
            assert_eq!(target_counts, (1, 1, 0));
        }
        (Err(errors::Error::BadRequest { .. }), Ok(())) => match dependency
        {
            RollupDependency::Relation => {
                assert_eq!(source_counts, (0, 0, 0));
                assert_eq!(target_counts, (1, 1, 0));
            }
            RollupDependency::WholeTarget => {
                assert_eq!(source_counts, (1, 1, 1));
                assert_eq!(target_counts, (0, 0, 0));
            }
        },
        result => panic!("unexpected {dependency:?} result: {result:?}"),
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn rollup_creation_and_relation_deletion_have_one_winner(
) -> anyhow::Result<()> {
    rollup_creation_races_removal_of(RollupDependency::Relation).await
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn rollup_creation_and_target_clearing_have_one_winner(
) -> anyhow::Result<()> {
    rollup_creation_races_removal_of(RollupDependency::WholeTarget).await
}

#[tokio::test]
#[ignore = "requires a MySQL database configured by DEV_DATABASE_URL"]
async fn relation_metadata_failure_rolls_back_its_field(
) -> anyhow::Result<()> {
    let (db, _app, tenant_id, database) =
        mysql_fixture("relation-uow-rollback").await?;
    let repository = PropertyRepositoryImpl::new(db.clone());
    let missing_target = DatabaseId::default();
    let command = AddPropertyCommand::new(
        &tenant_id,
        database.id(),
        "invalid-relation",
        &PropertyType::Relation(TypeRelation::new(missing_target)),
    );

    repository
        .add_property_atomically(&command)
        .await
        .expect_err("the relation FK must reject a missing target");

    assert_eq!(
        scoped_counts(db.as_ref(), &tenant_id, database.id()).await?,
        (0, 0, 0),
        "field and relation metadata must roll back as one unit"
    );
    Ok(())
}
