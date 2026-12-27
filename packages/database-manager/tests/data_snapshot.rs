use database_manager::{
    domain::{DataId, PropertyType, PropertyValueCommand},
    AddDataInputData, AddPropertyInputData, CreateDatabaseInputData,
    DeleteDataInputData, PropertyDataInputData, UpdateDataInputData,
};
use tachyon_sdk::auth;
use value_object::{DatabaseUrl, TenantId};

/// A listing reads the same values and record versions as the detail view,
/// but only the chosen columns. Exercise both legacy and canonical storage.
#[tokio::test]
#[ignore]
async fn listing_reads_only_selected_columns() -> anyhow::Result<()> {
    use database_manager::property_value_rollout::PropertyValueStorageMode;
    dotenvy::dotenv().ok();
    let dsn = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@localhost:15000".to_string())
        .parse::<DatabaseUrl>()?
        .use_database("tachyon_apps_database_manager");
    for mode in [
        PropertyValueStorageMode::LegacyOnly,
        PropertyValueStorageMode::DualWriteLegacyRead,
        PropertyValueStorageMode::DualWriteCanonicalRead,
        PropertyValueStorageMode::ExtendedCanonicalRead,
    ] {
        let app =
            database_manager::factory_client_with_property_value_mode(
                &dsn, mode,
            )
            .await?;
        let tenant = TenantId::default();
        let executor = &auth::Executor::SystemUser;
        let multi_tenancy =
            &auth::MultiTenancy::new_operator(tenant.clone());
        let database = app
            .create_database()
            .execute(CreateDatabaseInputData {
                executor,
                multi_tenancy,
                tenant_id: &tenant,
                database_id: None,
                name: "listing",
            })
            .await?;
        let add = |name: &'static str, property_type| {
            app.add_property().execute(AddPropertyInputData {
                executor,
                multi_tenancy,
                tenant_id: &tenant,
                database_id: database.id(),
                display_name: None,
                name,
                property_type,
            })
        };
        let body = add("body", PropertyType::Markdown).await?;
        // Cover the first canonical-only column in the same projection as the
        // existing deployments. The body and all unused slots stay absent.
        if mode == PropertyValueStorageMode::ExtendedCanonicalRead {
            for slot in 1..=50 {
                app.add_property()
                    .execute(AddPropertyInputData {
                        executor,
                        multi_tenancy,
                        tenant_id: &tenant,
                        database_id: database.id(),
                        display_name: None,
                        name: &format!("p{slot}"),
                        property_type: PropertyType::Integer,
                    })
                    .await?;
            }
        }
        let owner = add("owner", PropertyType::Member).await?;
        if mode == PropertyValueStorageMode::ExtendedCanonicalRead {
            assert_eq!(*owner.property_num(), 51);
        }
        let row = app
            .add_data_usecase()
            .execute(AddDataInputData {
                executor,
                multi_tenancy,
                tenant_id: &tenant,
                database_id: database.id(),
                name: &"一覧".repeat(85),
                property_data: vec![
                    PropertyDataInputData {
                        property_id: body.id().clone(),
                        value: PropertyValueCommand::Markdown(
                            "long document ".repeat(2000),
                        ),
                    },
                    PropertyDataInputData {
                        property_id: owner.id().clone(),
                        value: PropertyValueCommand::Member(
                            "us_listing".parse()?,
                        ),
                    },
                ],
            })
            .await?;
        let snapshot = app.data_snapshot();
        let columns = std::slice::from_ref(owner.id());
        let rows = snapshot
            .load_columns(&tenant, database.id(), columns)
            .await?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id(), row.id());
        assert_eq!(rows[0].record_version(), row.record_version());
        assert_eq!(rows[0].name(), row.name());
        assert_eq!(rows[0].property_data().len(), 1);
        assert_eq!(
            rows[0].get_property_data(owner.id()).unwrap().value(),
            row.get_property_data(owner.id()).unwrap().value()
        );
        assert!(rows[0].get_property_data(body.id()).is_none());
        let names =
            snapshot.load_columns(&tenant, database.id(), &[]).await?;
        assert_eq!(names[0].id(), row.id());
        assert!(names[0].property_data().is_empty());
        let full = snapshot
            .load_ids(
                &tenant,
                database.id(),
                std::slice::from_ref(row.id()),
            )
            .await?;
        assert!(full[0]
            .get_property_data(body.id())
            .unwrap()
            .value()
            .is_some());
        assert!(snapshot
            .load_columns(&TenantId::default(), database.id(), columns)
            .await
            .is_err());
    }
    Ok(())
}

/// Every kind of record write must move the revision a search index keys
/// on, and a read with no write in between must not.
#[tokio::test]
#[ignore]
async fn revision_moves_with_every_record_write() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    let tenant_id = TenantId::default();
    let dsn: DatabaseUrl = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@localhost:15000".to_string())
        .parse::<DatabaseUrl>()?
        .use_database("tachyon_apps_database_manager");
    let app = database_manager::factory_client(&dsn).await?;

    let executor = &auth::Executor::SystemUser;
    let multi_tenancy =
        &auth::MultiTenancy::new(None, Some(tenant_id.clone()));

    let database = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: None,
            name: "snapshot revision",
        })
        .await?;
    let property = app
        .add_property()
        .execute(AddPropertyInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            display_name: None,
            name: "location",
            property_type: PropertyType::Location(Default::default()),
        })
        .await?;
    let snapshot = app.data_snapshot();

    let empty = snapshot.revision(&tenant_id, database.id()).await?;
    assert_eq!(empty.record_count, 0);
    assert_eq!(empty.token(), "0-0-0-none");

    let add = |name: &'static str, location: &'static str| {
        app.add_data_usecase().execute(AddDataInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            name,
            property_data: vec![PropertyDataInputData {
                property_id: property.id().clone(),
                value: PropertyValueCommand::Location(
                    location.parse().unwrap(),
                ),
            }],
        })
    };
    let first = add("札幌駅", "43.0687,141.3508").await?;
    add("小樽", "43.1907,140.9947").await?;

    let created = snapshot.revision(&tenant_id, database.id()).await?;
    assert_eq!(created.record_count, 2);
    assert_ne!(created, empty);
    assert_eq!(
        snapshot.revision(&tenant_id, database.id()).await?,
        created,
        "reading must not move the revision"
    );

    let all = snapshot.load_all(&tenant_id, database.id()).await?;
    assert_eq!(all.len(), 2);

    app.update_data_usecase()
        .execute(UpdateDataInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant_id,
            database_id: database.id(),
            data_id: first.id(),
            name: "札幌駅",
            data: vec![PropertyDataInputData {
                property_id: property.id().clone(),
                value: PropertyValueCommand::Location(
                    "43.0690,141.3510".parse().unwrap(),
                ),
            }],
        })
        .await?;
    let updated = snapshot.revision(&tenant_id, database.id()).await?;
    assert_eq!(updated.record_count, 2);
    assert_ne!(updated, created, "an update must move the revision");

    app.delete_data_usecase()
        .execute(&DeleteDataInputData {
            executor,
            multi_tenancy,
            tenant_id: tenant_id.as_ref(),
            database_id: database.id().as_ref(),
            data_id: first.id().as_ref(),
        })
        .await?;
    let deleted = snapshot.revision(&tenant_id, database.id()).await?;
    assert_eq!(deleted.record_count, 1);
    assert_ne!(deleted, updated);

    // Another tenant cannot read this Database's revision.
    assert!(snapshot
        .revision(&TenantId::default(), database.id())
        .await
        .is_err());
    Ok(())
}

/// A large Database is listed from `record_projections`. The copy must give
/// what `data` gives after every kind of change, and never be required.
#[tokio::test]
#[ignore]
async fn a_large_database_is_listed_from_a_current_copy(
) -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    let tenant = TenantId::default();
    let dsn: DatabaseUrl = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@localhost:15000".to_string())
        .parse::<DatabaseUrl>()?
        .use_database("tachyon_apps_database_manager");
    let app = database_manager::factory_client(&dsn).await?;
    let pool = sqlx::MySqlPool::connect(&dsn.to_string()).await?;
    let executor = &auth::Executor::SystemUser;
    let multi_tenancy = &auth::MultiTenancy::new_operator(tenant.clone());
    let database = app
        .create_database()
        .execute(CreateDatabaseInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant,
            database_id: None,
            name: "projection",
        })
        .await?;
    let add = |name: &'static str, property_type| {
        app.add_property().execute(AddPropertyInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant,
            database_id: database.id(),
            display_name: None,
            name,
            property_type,
        })
    };
    let body = add("body", PropertyType::Markdown).await?;
    let label = add("label", PropertyType::String).await?;
    let count = add("count", PropertyType::Integer).await?;
    let columns = [label.id().clone(), count.id().clone()];
    let snapshot = app.data_snapshot();
    let copied = || {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM record_projections \
             WHERE tenant_id = ? AND database_id = ?",
        )
        .bind(tenant.to_string())
        .bind(database.id().to_string())
        .fetch_one(&pool)
    };
    // `load_columns` falls back to `data`, so look at the copy as well.
    let kept = |id: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, String, String)>(
                "SELECT name, document_slots, slot_values \
                 FROM record_projections WHERE data_id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
        }
    };
    let same = || async {
        let mut listed = snapshot
            .load_columns(&tenant, database.id(), &columns)
            .await?;
        let mut all = snapshot.load_all(&tenant, database.id()).await?;
        listed.sort_by_key(|row| row.id().to_string());
        all.sort_by_key(|row| row.id().to_string());
        assert_eq!(listed.len(), all.len());
        for (listed, full) in listed.iter().zip(&all) {
            assert_eq!(listed.id(), full.id());
            assert_eq!(listed.name(), full.name());
            assert_eq!(listed.record_version(), full.record_version());
            assert_eq!(listed.created_at(), full.created_at());
            assert_eq!(listed.updated_at(), full.updated_at());
            assert_eq!(listed.property_data().len(), columns.len());
            for id in &columns {
                assert_eq!(
                    listed.get_property_data(id).unwrap().value(),
                    full.get_property_data(id).unwrap().value()
                );
            }
        }
        anyhow::Ok(())
    };

    let ids = (0..1_100)
        .map(|_| DataId::default().to_string())
        .collect::<Vec<_>>();
    let insert = |ids: Vec<String>| {
        let mut query = sqlx::QueryBuilder::<sqlx::MySql>::new(format!(
            "INSERT INTO data (id, tenant_id, object_id, name, \
             value{}, value{}, value{}) ",
            body.property_num(),
            label.property_num(),
            count.property_num()
        ));
        query.push_values(
            ids.into_iter().enumerate(),
            |mut row, (n, id)| {
                row.push_bind(id)
                    .push_bind(tenant.to_string())
                    .push_bind(database.id().to_string())
                    .push_bind(format!("カード {n}"))
                    .push_bind("本文 ".repeat(50))
                    .push_bind(
                        (n % 3 != 0).then(|| format!("\"引用\" \\ 😀 {n}")),
                    )
                    .push_bind(n.to_string());
            },
        );
        query
    };

    insert(ids[..100].to_vec()).build().execute(&pool).await?;
    same().await?;
    assert_eq!(copied().await?, 0, "a small Database is not copied");

    insert(ids[100..].to_vec()).build().execute(&pool).await?;
    same().await?;
    assert_eq!(copied().await?, 1_100, "more than one batch is copied");
    let (_, documents, values) = kept(ids[0].clone()).await?;
    assert_eq!(documents, body.property_num().to_string());
    assert!(!values.contains("本文"), "documents are left out: {values}");

    // A document is always read from `data`.
    let with_body = snapshot
        .load_columns(
            &tenant,
            database.id(),
            std::slice::from_ref(body.id()),
        )
        .await?;
    assert!(with_body[0].property_data()[0].value().is_some());

    let changed = ids[1].parse::<DataId>()?;
    app.update_data_usecase()
        .execute(UpdateDataInputData {
            executor,
            multi_tenancy,
            tenant_id: &tenant,
            database_id: database.id(),
            data_id: &changed,
            name: "改名",
            data: vec![PropertyDataInputData {
                property_id: label.id().clone(),
                value: PropertyValueCommand::String("更新".into()),
            }],
        })
        .await?;
    same().await?;
    let (name, _, values) = kept(ids[1].clone()).await?;
    assert_eq!(name, "改名");
    assert!(values.contains("更新"), "{values}");

    app.delete_data_usecase()
        .execute(&DeleteDataInputData {
            executor,
            multi_tenancy,
            tenant_id: tenant.as_ref(),
            database_id: database.id().as_ref(),
            data_id: &ids[2],
        })
        .await?;
    assert_eq!(copied().await?, 1_099, "a deleted record leaves no copy");
    same().await?;

    // Properties added later: an ordinary one, and a document, which
    // changes what a copy may hold.
    add("later", PropertyType::String).await?;
    same().await?;
    let notes = add("notes", PropertyType::Html).await?;
    same().await?;
    assert_eq!(
        kept(ids[0].clone()).await?.1,
        format!("{},{}", body.property_num(), notes.property_num())
    );

    // A damaged copy is not an error for the reader.
    sqlx::query(
        "UPDATE record_projections SET slot_values = 'x' WHERE data_id = ?",
    )
    .bind(&ids[3])
    .execute(&pool)
    .await?;
    same().await?;
    Ok(())
}
