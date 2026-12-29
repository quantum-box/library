//! Exercise the public SDK exactly as an embedding application would.
use anyhow::{ensure, Result};
use database_manager_sdk::{
    migrate, verify_schema, Data, DataId, DatabaseManager, Error, Executor,
    ExecutorAction, MySqlPool, OffsetPage, Property,
    PropertyDataValue as Value, PropertyType, PropertyUpdate,
    PropertyValueCommand as Command, RecordMutationDecision as Decision,
    RecordName, RecordOperationId, RecordPropertyPatch as Patch,
    RecordReference, RecordRejectionCode, RecordVersion, Session, TenantId,
    TypeRelation, UpsertOutcome, UserId,
};
use serde_json::json;
use sqlx::mysql::MySqlPoolOptions;

#[derive(Debug, Default)]
struct Actor {
    tenant: TenantId,
    user: UserId,
}

impl ExecutorAction for Actor {
    fn get_id(&self) -> &str {
        self.user.as_str()
    }
    fn has_tenant_id(&self, id: &TenantId) -> bool {
        id == &self.tenant
    }
    fn is_user(&self) -> bool {
        true
    }
    fn is_system_user(&self) -> bool {
        false
    }
    fn is_service_account(&self) -> bool {
        false
    }
    fn is_none(&self) -> bool {
        false
    }
}

fn cell<'a>(record: &'a Data, property: &Property) -> Option<&'a Value> {
    record
        .property_data()
        .iter()
        .find(|p| p.property_id() == property.id())
        .and_then(|p| p.value())
}

#[tokio::test]
async fn invalid_requests_do_not_open_connections() -> Result<()> {
    let pool = MySqlPoolOptions::new()
        .connect_lazy("mysql://127.0.0.1:1/database_manager_sdk_test")?;
    let manager = DatabaseManager::from_pool(pool.clone())?;
    let actor = Actor::default();
    assert!(matches!(
        manager.session(&actor.tenant, &Executor::None),
        Err(Error::Unauthorized { .. })
    ));
    assert!(
        matches!(manager.session(&TenantId::default(), &actor), Err(e) if e.is_forbidden())
    );
    let session = manager.session(&actor.tenant, &actor)?;
    for name in [" ", &"x".repeat(192)] {
        assert!(matches!(
            session.create_database(name).await,
            Err(Error::BadRequest { .. })
        ));
    }
    assert_eq!(pool.size(), 0);
    Ok(())
}

async fn fixture_pool(key: &str) -> Result<MySqlPool> {
    let pool = MySqlPoolOptions::new()
        .max_connections(1)
        .connect(&std::env::var(key)?)
        .await?;
    let schema: String =
        sqlx::query_scalar("SELECT CAST(DATABASE() AS CHAR)")
            .fetch_one(&pool)
            .await?;
    ensure!(
        schema == "database_manager_sdk_test",
        "dedicated SDK test database required"
    );
    Ok(pool)
}

async fn migrated_runtime_pool() -> Result<MySqlPool> {
    let owner = fixture_pool("DEV_DATABASE_URL").await?;
    migrate(&owner).await?;
    migrate(&owner).await?;
    owner.close().await;

    let pool = fixture_pool("DATABASE_URL").await?;
    // Only the migration role has DDL privileges. Readiness must work
    // with a single runtime connection and SELECT access to the history.
    verify_schema(&pool).await?;
    let denial =
        sqlx::query("CREATE TABLE sdk_ddl_should_be_denied (id INT)")
            .execute(&pool)
            .await
            .unwrap_err();
    let message = denial
        .as_database_error()
        .unwrap()
        .message()
        .to_ascii_lowercase();
    assert!(message.contains("denied") || message.contains("privilege"));
    Ok(pool)
}

async fn verify_patch_replay(
    editor: &Session<'_>,
    reader: &Session<'_>,
    record: &RecordReference,
    version: RecordVersion,
    qty: &Property,
) -> Result<()> {
    let operation = RecordOperationId::default();
    let change =
        |value| vec![Patch::new(qty.id(), Command::Integer(value))];
    let first = editor
        .patch_record(record, &operation, version, None, change(6))
        .await?;
    let Decision::Accepted { record_version, .. } = &first else {
        anyhow::bail!("expected an accepted edit, got {first:?}");
    };
    assert_eq!(record_version.get(), version.get() + 1);
    assert_eq!(
        reader
            .patch_record(record, &operation, version, None, change(6))
            .await?,
        first
    );
    assert!(matches!(
        editor
            .patch_record(record, &operation, version, None, change(7))
            .await?,
        Decision::Rejected {
            code: RecordRejectionCode::IdempotencyKeyReuse,
            ..
        }
    ));
    assert!(matches!(
        editor
            .patch_record(
                record,
                &RecordOperationId::default(),
                version,
                None,
                change(7)
            )
            .await?,
        Decision::Conflict { .. }
    ));
    let saved = reader
        .get_record(record.database_id(), record.data_id())
        .await?;
    assert_eq!(saved.record_version(), record_version);
    assert_eq!(cell(&saved, qty), Some(&Value::Integer(6)));
    Ok(())
}

#[tokio::test]
#[ignore = "requires separate migration and DML accounts on database_manager_sdk_test"]
async fn typed_ledger_round_trip_with_host_owned_pools() -> Result<()> {
    let pool = migrated_runtime_pool().await?;
    let manager = DatabaseManager::from_pool(pool.clone())?;
    let actor = Actor::default();
    let tenant = &actor.tenant;
    let session = manager.session(tenant, &actor)?;
    let assets = session.create_database("備品").await?;
    let inspections = session.create_database("点検").await?;
    assert_eq!(session.list_databases().await?.len(), 2);
    let link_type =
        PropertyType::Relation(TypeRelation::new(assets.id().clone()));
    let link = session
        .add_property(
            inspections.id(),
            "asset",
            Some("対象"),
            link_type.clone(),
        )
        .await?;
    assert_eq!(
        session.source_databases(assets.id()).await?,
        std::slice::from_ref(inspections.id())
    );
    assert!(session.source_databases(inspections.id()).await?.is_empty());
    let date_type = PropertyType::Date(Default::default());
    let day = session
        .add_property(
            inspections.id(),
            "date",
            Some("実施日"),
            date_type.clone(),
        )
        .await?;
    let qty = session
        .add_property(inspections.id(), "qty", None, PropertyType::Integer)
        .await?;
    let member = session
        .add_property(
            inspections.id(),
            "inspector",
            None,
            PropertyType::Member,
        )
        .await?;
    let tag = json!({"reference": "external", "v": 1});
    session
        .update_property(
            inspections.id(),
            qty.id(),
            PropertyUpdate {
                metadata: Some(Some(tag.clone())),
                ..Default::default()
            },
        )
        .await?;
    session
        .update_property(
            inspections.id(),
            qty.id(),
            PropertyUpdate {
                display_name: Some("個数"),
                ..Default::default()
            },
        )
        .await?;

    let title = "備".repeat(RecordName::MAX_CHARS);
    let parent = session.create_record(assets.id(), &title, vec![]).await?;
    assert!(session
        .update_record(
            assets.id(),
            parent.id(),
            *parent.record_version(),
            &format!("{title}品"),
            vec![],
        )
        .await
        .is_err());
    let record = session
        .create_record(
            inspections.id(),
            "点検 A",
            vec![
                Patch::new(day.id(), Command::Date("2027-01-15".into())),
                Patch::new(qty.id(), Command::Integer(5)),
                Patch::new(
                    member.id(),
                    Command::Member(actor.user.clone()),
                ),
                Patch::new(
                    link.id(),
                    Command::Relation(vec![parent.id().clone()]),
                ),
            ],
        )
        .await?;
    let values: i64 = sqlx::query_scalar(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM property_values \
         WHERE tenant_id=? AND database_id=? AND data_id=?",
    )
    .bind(tenant.as_str())
    .bind(inspections.id().as_str())
    .bind(record.id().as_str())
    .fetch_one(&pool)
    .await?;
    assert_eq!(values, 4);

    let reopened =
        DatabaseManager::from_pool(fixture_pool("DATABASE_URL").await?)?;
    let reader = reopened.session(tenant, &actor)?;
    let saved_parent = reader.get_record(assets.id(), parent.id()).await?;
    assert_eq!(saved_parent.name().as_str(), title);
    assert_eq!(saved_parent.record_version(), parent.record_version());
    let (_, fields) = reader.definition(inspections.id()).await?;
    assert_eq!(fields.len(), 4);
    for (field, ty) in [
        (&day, date_type),
        (&link, link_type),
        (&qty, PropertyType::Integer),
        (&member, PropertyType::Member),
    ] {
        let saved =
            fields.iter().find(|item| item.id() == field.id()).unwrap();
        assert_eq!(saved.property_type(), &ty);
    }
    let saved = fields.iter().find(|item| item.id() == qty.id()).unwrap();
    assert_eq!(saved.display_name().to_string(), "個数");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(
            saved.meta_json().as_deref().unwrap()
        )?,
        tag
    );
    let saved = reader.get_record(inspections.id(), record.id()).await?;
    assert_eq!(cell(&saved, &qty), Some(&Value::Integer(5)));
    assert_eq!(cell(&saved, &day), Some(&Value::Date("2027-01-15".into())));
    assert_eq!(
        cell(&saved, &member),
        Some(&Value::Member(actor.user.clone()))
    );
    assert_eq!(
        cell(&saved, &link),
        Some(&Value::Relation(
            assets.id().clone(),
            vec![parent.id().clone()]
        ))
    );
    let target = RecordReference::new(assets.id(), parent.id());
    let refs = reader
        .backlinks(inspections.id(), &target, None, 10)
        .await?;
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0].source.id, *record.id());
    for query in ["", "点検 A"] {
        let (rows, page) = reader
            .search_records(
                inspections.id(),
                query,
                OffsetPage::new(1, 10)?,
            )
            .await?;
        assert_eq!(page.total_items, 1);
        assert_eq!(rows[0].id(), record.id());
    }
    let (rows, page) = reader
        .search_records(inspections.id(), "点検", OffsetPage::new(1, 10)?)
        .await?;
    assert_eq!(page.total_items, 0);
    assert!(rows.is_empty());

    let other = Actor::default();
    let foreign = manager.session(&other.tenant, &other)?;
    assert!(foreign.list_databases().await?.is_empty());
    assert!(foreign.source_databases(assets.id()).await?.is_empty());
    assert!(foreign.definition(inspections.id()).await.is_err());
    assert!(foreign
        .rename_database(assets.id(), "別会社")
        .await
        .is_err());
    assert!(session.rename_database(assets.id(), "").await.is_err());
    let renamed = session.rename_database(assets.id(), "備品一覧").await?;
    assert_eq!(renamed.id(), assets.id());
    assert_eq!(
        reader.definition(assets.id()).await?.0.name().as_str(),
        "備品一覧"
    );
    assert!(foreign
        .get_record(inspections.id(), record.id())
        .await
        .is_err());
    assert!(foreign
        .delete_record(inspections.id(), record.id())
        .await
        .is_err());
    assert!(session.get_record(assets.id(), record.id()).await.is_err());
    let other_db = foreign.create_database("他社").await?;
    let other_row = foreign
        .create_record(other_db.id(), "別の備品", vec![])
        .await?;
    assert!(session
        .create_record(
            inspections.id(),
            "不正な参照",
            vec![Patch::new(
                link.id(),
                Command::Relation(vec![other_row.id().clone()])
            ),]
        )
        .await
        .is_err());

    let v1 = *record.record_version();
    let revised = session
        .update_record(
            inspections.id(),
            record.id(),
            v1,
            "更新",
            vec![Patch::new(day.id(), Command::Clear)],
        )
        .await?;
    assert_eq!(revised.record_version().get(), 2);
    let stale = reader
        .update_record(
            inspections.id(),
            record.id(),
            v1,
            "競合",
            vec![Patch::new(qty.id(), Command::Integer(99))],
        )
        .await;
    assert!(matches!(stale, Err(Error::Conflict { .. })));
    let saved = reader.get_record(inspections.id(), record.id()).await?;
    assert_eq!(cell(&saved, &day), None);
    assert_eq!(cell(&saved, &qty), Some(&Value::Integer(5)));
    let reference = RecordReference::new(inspections.id(), record.id());
    let versions = reader
        .versions(&reference, *saved.record_version(), 10)
        .await?;
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].version, RecordVersion::INITIAL);
    let archived = reader.archived_record(&reference, v1).await?;
    assert!(archived.properties[day.id()].value.is_some());
    assert!(foreign.archived_record(&reference, v1).await.is_err());
    verify_patch_replay(
        &session,
        &reader,
        &reference,
        *saved.record_version(),
        &qty,
    )
    .await?;

    let key = DataId::default();
    for expected in [UpsertOutcome::Created, UpsertOutcome::Updated] {
        let (upserted, outcome) = session
            .upsert_record(assets.id(), &key, "B", vec![])
            .await?;
        assert_eq!(outcome, expected);
        assert_eq!(upserted.id(), &key);
    }
    session
        .update_property(
            inspections.id(),
            qty.id(),
            PropertyUpdate {
                metadata: Some(None),
                ..Default::default()
            },
        )
        .await?;
    assert!(reader
        .definition(inspections.id())
        .await?
        .1
        .iter()
        .find(|p| p.id() == qty.id())
        .unwrap()
        .meta_json()
        .is_none());
    session.delete_property(inspections.id(), qty.id()).await?;
    session.delete_record(inspections.id(), record.id()).await?;
    assert!(reader
        .get_record(inspections.id(), record.id())
        .await
        .is_err());
    session.delete_database(inspections.id()).await?;
    assert!(reader.source_databases(assets.id()).await?.is_empty());
    session.delete_database(assets.id()).await?;
    assert!(session
        .rename_database(assets.id(), "削除済み")
        .await
        .is_err());
    assert!(session.list_databases().await?.is_empty());
    foreign.delete_database(other_db.id()).await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires separate migration and DML accounts on database_manager_sdk_test"]
async fn extended_properties_preserve_legacy_values_history_and_links(
) -> Result<()> {
    let pool = migrated_runtime_pool().await?;
    let compatibility = DatabaseManager::from_pool(pool.clone())?;
    let manager =
        DatabaseManager::from_pool_with_extended_properties(pool.clone())?;
    let actor = Actor::default();
    let legacy = compatibility.session(&actor.tenant, &actor)?;
    let session = manager.session(&actor.tenant, &actor)?;
    // Both databases can have an empty field range in the very same
    // InnoDB index gap. Use independent pools so the operations overlap.
    let peer =
        DatabaseManager::from_pool(fixture_pool("DATABASE_URL").await?)?;
    let other_actor = Actor::default();
    let other_session = peer.session(&other_actor.tenant, &other_actor)?;
    let parallel = other_session.create_database("計測結果").await?;
    let ledger = legacy.create_database("計測結果").await?;
    let id = ledger.id();
    let mut fields = vec![];
    for n in 0..=50 {
        let key = format!("v{n}");
        let (one, two) = tokio::join!(
            legacy.add_property(id, &key, None, PropertyType::Integer),
            other_session.add_property(
                parallel.id(),
                &key,
                None,
                PropertyType::Integer
            ),
        );
        fields.push(one?);
        assert_eq!(*two?.property_num(), n);
    }
    assert_eq!(other_session.definition(parallel.id()).await?.1.len(), 51);
    other_session.delete_database(parallel.id()).await?;
    assert!(legacy
        .add_property(id, "overflow", None, PropertyType::Integer)
        .await
        .is_err());
    let old = legacy
        .create_record(
            id,
            "既存",
            vec![Patch::new(fields[50].id(), Command::Integer(7))],
        )
        .await?;
    let assets = session.create_database("設備").await?;
    let target =
        session.create_record(assets.id(), "試験器", vec![]).await?;
    let relation = session
        .add_property(
            id,
            "equipment",
            None,
            PropertyType::Relation(TypeRelation::new(assets.id().clone())),
        )
        .await?;
    assert_eq!(*relation.property_num(), 51);
    assert_eq!(
        session.source_databases(assets.id()).await?,
        std::slice::from_ref(id)
    );
    let saved = session.get_record(id, old.id()).await?;
    assert_eq!(cell(&saved, &fields[50]), Some(&Value::Integer(7)));
    assert_eq!(cell(&saved, &relation), None);
    for n in 52..256 {
        fields.push(
            session
                .add_property(
                    id,
                    &format!("v{n}"),
                    None,
                    PropertyType::Integer,
                )
                .await?,
        );
    }
    assert!(session
        .add_property(id, "overflow", None, PropertyType::Integer)
        .await
        .is_err());
    let last = fields.last().unwrap();
    assert_eq!(*last.property_num(), 255);
    let new_values = |base: i32| {
        let mut changes = fields
            .iter()
            .map(|f| {
                Patch::new(
                    f.id(),
                    Command::Integer(base + *f.property_num() as i32),
                )
            })
            .collect::<Vec<_>>();
        changes.push(Patch::new(
            relation.id(),
            Command::Relation(vec![target.id().clone()]),
        ));
        changes
    };
    let created = session
        .create_record(id, "測定_5% 成功", new_values(0))
        .await?;
    let updated = session
        .update_record(
            id,
            created.id(),
            *created.record_version(),
            "測定_5% 完了",
            new_values(1),
        )
        .await?;
    let (rows, page) = session
        .find_records(id, "_5%", OffsetPage::new(1, 1)?)
        .await?;
    assert_eq!(page.total_items, 1);
    assert_eq!(cell(&rows[0], last), Some(&Value::Integer(256)));
    assert_eq!(cell(&rows[0], &fields[50]), Some(&Value::Integer(51)));
    assert_eq!(
        session
            .find_records(id, "_6%", OffsetPage::new(1, 1)?)
            .await?
            .1
            .total_items,
        0
    );
    assert!(legacy.get_record(id, created.id()).await.is_err());
    let reference = RecordReference::new(id, created.id());
    let archived = session
        .archived_record(&reference, *created.record_version())
        .await?;
    assert_eq!(archived.properties.len(), 256);
    assert_eq!(
        archived.properties[last.id()]
            .value
            .as_ref()
            .unwrap()
            .raw_value,
        json!(255)
    );
    let target_ref = RecordReference::new(assets.id(), target.id());
    let backlinks = session.backlinks(id, &target_ref, None, 10).await?;
    assert_eq!(backlinks[0].source.id, *created.id());
    let ids = std::slice::from_ref(target.id());
    assert_eq!(
        session.related_records(assets.id(), ids).await?[0].name,
        "試験器"
    );
    let other = Actor::default();
    let foreign = manager.session(&other.tenant, &other)?;
    assert!(foreign.related_records(assets.id(), ids).await?.is_empty());
    assert!(foreign
        .find_records(id, "測定", OffsetPage::new(1, 1)?)
        .await
        .is_err());
    assert!(matches!(
        session
            .delete_record_at_version(
                assets.id(),
                target.id(),
                *target.record_version()
            )
            .await,
        Err(Error::Conflict { .. })
    ));
    assert!(matches!(
        session
            .delete_record_at_version(
                id,
                created.id(),
                *created.record_version()
            )
            .await,
        Err(Error::Conflict { .. })
    ));
    let cleared = session
        .update_record(
            id,
            created.id(),
            *updated.record_version(),
            "完了",
            vec![Patch::new(relation.id(), Command::Clear)],
        )
        .await?;
    session
        .delete_record_at_version(
            assets.id(),
            target.id(),
            *target.record_version(),
        )
        .await?;
    session.delete_property(id, last.id()).await?;
    let replaced = session
        .add_property(id, "replacement", None, PropertyType::String)
        .await?;
    assert_eq!(replaced.property_num(), last.property_num());
    let saved = session.get_record(id, created.id()).await?;
    assert_eq!(cell(&saved, &replaced), None);
    assert_eq!(cell(&saved, &relation), None);
    assert!(saved.record_version() > cleared.record_version());
    session
        .delete_record_at_version(id, saved.id(), *saved.record_version())
        .await?;
    session.delete_database(id).await?;
    session.delete_database(assets.id()).await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires separate migration and DML accounts on database_manager_sdk_test"]
async fn header_and_values_belong_to_the_same_revision() -> Result<()> {
    use std::sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    };
    let writer = DatabaseManager::from_pool_with_extended_properties(
        migrated_runtime_pool().await?,
    )?;
    let actor = Arc::new(Actor::default());
    let session = writer.session(&actor.tenant, actor.as_ref())?;
    let db = session.create_database("在庫").await?;
    let qty = session
        .add_property(db.id(), "qty", None, PropertyType::Integer)
        .await?;
    let row = session
        .create_record(
            db.id(),
            "revision",
            vec![Patch::new(qty.id(), Command::Integer(1))],
        )
        .await?;

    // A single reader connection forces every gap between pooled statements
    // to admit a committed edit. A real snapshot must not contain a torn row.
    let revision = Arc::new(AtomicU64::new(1));
    let state = Arc::new((
        writer.clone(),
        actor.clone(),
        db.id().clone(),
        row.id().clone(),
        qty.id().clone(),
        revision.clone(),
    ));
    let pool = MySqlPoolOptions::new()
        .max_connections(1)
        .after_connect(|conn, _| Box::pin(async move {
            sqlx::query("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED")
                .execute(conn).await?;
            Ok(())
        }))
        .before_acquire(move |_, _| {
            let state = state.clone();
            Box::pin(async move {
                let (manager, actor, ledger, row, field, revision) = &*state;
                let before = revision.fetch_add(1, Ordering::SeqCst);
                let writer = manager.session(&actor.tenant, actor.as_ref()).unwrap();
                writer.update_record(ledger, row, RecordVersion::new(before).unwrap(), "revision",
                    vec![Patch::new(field, Command::Integer((before + 1) as i32))]).await.unwrap();
                Ok(true)
            })
        })
        .connect(&std::env::var("DATABASE_URL")?).await?;
    let reader =
        DatabaseManager::from_pool_with_extended_properties(pool.clone())?;
    let reader = reader.session(&actor.tenant, actor.as_ref())?;
    let check = |item: &Data| {
        assert_eq!(
            cell(item, &qty),
            Some(&Value::Integer(item.record_version().get() as i32))
        );
    };
    check(&reader.get_record(db.id(), row.id()).await?);
    for text in ["", "vis"] {
        let (rows, meta) = reader
            .find_records(db.id(), text, OffsetPage::new(1, 1)?)
            .await?;
        assert_eq!(meta.total_items, 1);
        check(&rows[0]);
    }
    let (rows, _) = reader
        .search_records(db.id(), "revision", OffsetPage::new(1, 1)?)
        .await?;
    check(&rows[0]);
    let isolation: String =
        sqlx::query_scalar("SELECT @@session.transaction_isolation")
            .fetch_one(&pool)
            .await?;
    assert_eq!(isolation, "READ-COMMITTED");
    assert!(revision.load(Ordering::SeqCst) > 1);
    pool.close().await;
    session.delete_record(db.id(), row.id()).await?;
    session.delete_database(db.id()).await?;
    Ok(())
}
