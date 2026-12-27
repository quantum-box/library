use database_manager::{
    domain::{
        Data, DatabaseId, Property, PropertyType,
        PropertyValueCommand as Value, RecordReference, RecordVersion,
        TypeRelation,
    },
    property_definition_rollout::PropertyDefinitionStorageMode,
    property_value_rollout::PropertyValueStorageMode,
    AddDataInputData, AddPropertyInputData, App, CreateDatabaseInputData,
    DeleteDataInputData, PropertyDataInputData, UpdateDataInputData,
    UpdatePropertyInputData,
};
use serde_json::json;
use tachyon_sdk::auth::{Executor, MultiTenancy};
use value_object::{DatabaseUrl, TenantId};

#[path = "record_context/patch_sql.rs"]
mod patch_sql;

struct Fixture {
    db: std::sync::Arc<persistence::Db>,
    tenant: TenantId,
    scope: MultiTenancy,
    app: App,
}

impl Fixture {
    async fn new(mode: PropertyValueStorageMode) -> anyhow::Result<Self> {
        let url = std::env::var("DEV_DATABASE_URL")
            .unwrap_or_else(|_| "mysql://root:@localhost:15000".to_string())
            .parse::<DatabaseUrl>()?
            .use_database("tachyon_apps_database_manager");
        let db = persistence::Db::new(url.to_string()).await;
        sqlx::migrate!("./migrations")
            .run(db.pool().as_ref())
            .await?;
        let tenant = TenantId::default();
        let scope = MultiTenancy::new_operator(tenant.clone());
        let definitions = if mode.reads_canonical_first() {
            PropertyDefinitionStorageMode::DualWriteCanonicalRead
        } else {
            PropertyDefinitionStorageMode::DualWriteLegacyRead
        };
        let app = database_manager::factory_client_with_db(
            db.clone(),
            mode,
            definitions,
        )?;
        Ok(Self {
            db,
            tenant,
            scope,
            app,
        })
    }

    async fn database(&self, name: &str) -> errors::Result<DatabaseId> {
        let db = self
            .app
            .create_database()
            .execute(CreateDatabaseInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &self.scope,
                tenant_id: &self.tenant,
                database_id: None,
                name,
            })
            .await?;
        Ok(db.id().clone())
    }

    async fn property(
        &self,
        database_id: &DatabaseId,
        name: &str,
        property_type: PropertyType,
    ) -> errors::Result<Property> {
        self.app
            .add_property()
            .execute(AddPropertyInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &self.scope,
                tenant_id: &self.tenant,
                database_id,
                name,
                display_name: None,
                property_type,
            })
            .await
    }

    async fn record(
        &self,
        database_id: &DatabaseId,
        name: &str,
        property_data: Vec<PropertyDataInputData>,
    ) -> errors::Result<Data> {
        self.app
            .add_data_usecase()
            .execute(AddDataInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &self.scope,
                tenant_id: &self.tenant,
                database_id,
                name,
                property_data,
            })
            .await
    }

    async fn delete(&self, record: &Data) -> errors::Result<Data> {
        self.app
            .delete_data_usecase()
            .execute(&DeleteDataInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &self.scope,
                tenant_id: self.tenant.as_str(),
                database_id: record.database_id().as_str(),
                data_id: record.id().as_str(),
            })
            .await
    }

    async fn patch(
        &self,
        record: &Data,
        name: &str,
        data: Vec<PropertyDataInputData>,
    ) -> errors::Result<Data> {
        self.app
            .update_data_usecase()
            .execute_with_version(
                UpdateDataInputData {
                    executor: &Executor::SystemUser,
                    multi_tenancy: &self.scope,
                    tenant_id: &self.tenant,
                    database_id: record.database_id(),
                    data_id: record.id(),
                    name,
                    data,
                },
                Some(*record.record_version()),
            )
            .await
    }
}

fn set(property: &Property, value: Value) -> PropertyDataInputData {
    PropertyDataInputData {
        property_id: property.id().clone(),
        value,
    }
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn typed_history_and_links_follow_authoritative_values(
) -> anyhow::Result<()> {
    for mode in [
        PropertyValueStorageMode::LegacyOnly,
        PropertyValueStorageMode::DualWriteLegacyRead,
        PropertyValueStorageMode::DualWriteCanonicalRead,
    ] {
        let f = Fixture::new(mode).await?;
        let tenant = &f.tenant;
        let other = TenantId::default();
        let query = f.app.record_context();
        let people = f.database("people").await?;
        let notes = f.database("notes").await?;
        let author = f
            .property(
                &notes,
                "author",
                PropertyType::Relation(TypeRelation::new(people.clone())),
            )
            .await?;
        let flag = f
            .property(&notes, "reviewed", PropertyType::Boolean)
            .await?;
        let body =
            f.property(&notes, "body", PropertyType::Markdown).await?;
        let alice = f.record(&people, "Alice", vec![]).await?;
        let bob = f.record(&people, "Bob", vec![]).await?;
        let target = RecordReference::new(&people, alice.id());
        let mut ids = vec![alice.id().clone(), bob.id().clone()];
        ids.sort();
        let article = f
            .record(
                &notes,
                "first",
                vec![
                    set(
                        &author,
                        Value::Relation(
                            ids.iter().rev().cloned().collect(),
                        ),
                    ),
                    set(&flag, Value::Boolean(false)),
                    set(&body, Value::Markdown("one\n二".into())),
                ],
            )
            .await?;
        let reference = RecordReference::new(&notes, article.id());
        let second = f
            .record(
                &notes,
                "second",
                vec![set(
                    &author,
                    Value::Relation(vec![alice.id().clone()]),
                )],
            )
            .await?;
        // Text resembling a legacy Relation in another field is not a link.
        f.record(
            &notes,
            "unrelated",
            vec![set(
                &body,
                Value::Markdown(format!("{people},{}", alice.id())),
            )],
        )
        .await?;
        assert_eq!(
            query.source_databases(tenant, &people).await?,
            vec![notes.clone()]
        );
        assert!(query.source_databases(&other, &people).await?.is_empty());
        assert!(query
            .related_records(&other, &people, &ids)
            .await?
            .is_empty());
        assert_eq!(
            query.related_records(tenant, &people, &ids).await?.len(),
            2
        );
        let page =
            query.backlinks(tenant, &notes, &target, None, 1).await?;
        assert_eq!(page.len(), 1);
        let edge = &page[0];
        assert_eq!(&edge.property_id, author.id());
        let next = query
            .backlinks(
                tenant,
                &notes,
                &target,
                Some((&edge.property_id, &edge.source.id)),
                5,
            )
            .await?;
        assert_eq!(next.len(), 1);
        assert_ne!(edge.source.id, next[0].source.id);
        assert!(matches!(
            f.delete(&alice).await,
            Err(errors::Error::Conflict { .. })
        ));
        assert!(f
            .patch(
                &article,
                "duplicate",
                vec![set(
                    &author,
                    Value::Relation(vec![alice.id().clone(); 2])
                )]
            )
            .await
            .is_err());
        assert!(query
            .versions(tenant, &reference, RecordVersion::new(10)?, 5)
            .await?
            .is_empty());

        let updated = f
            .patch(
                &article,
                "updated",
                vec![
                    set(&author, Value::Relation(vec![])),
                    set(&body, Value::Clear),
                ],
            )
            .await?;
        assert_eq!(updated.record_version().get(), 2);
        assert!(matches!(
            f.patch(&article, "stale", vec![]).await,
            Err(errors::Error::Conflict { .. })
        ));
        let previous = query
            .archived_record(tenant, &reference, RecordVersion::INITIAL)
            .await?;
        assert_eq!(previous.summary.name, "first");
        let props = previous.properties;
        assert_eq!(
            props[body.id()].value.as_ref().unwrap().raw_value,
            json!("one\n二")
        );
        assert_eq!(
            props[flag.id()].value.as_ref().unwrap().raw_value,
            json!(false)
        );
        assert_eq!(
            props[author.id()].value.as_ref().unwrap().raw_value,
            json!({"database_id": people, "data_ids": ids})
        );
        assert!(query
            .archived_record(&other, &reference, RecordVersion::INITIAL)
            .await
            .is_err());
        assert!(query
            .archived_record(tenant, &reference, RecordVersion::new(2)?)
            .await
            .is_err());

        f.app
            .update_property()
            .execute(UpdatePropertyInputData {
                executor: &Executor::SystemUser,
                multi_tenancy: &f.scope,
                tenant_id: tenant,
                database_id: &notes,
                property_id: body.id(),
                name: None,
                display_name: Some("Description"),
                property_type: None,
                meta_json: None,
            })
            .await?;
        // Only one writer can supersede v2, even on the compatibility path.
        let (a, b) = tokio::join!(
            f.patch(&updated, "left", vec![]),
            f.patch(&updated, "right", vec![])
        );
        assert!(
            matches!(
                (&a, &b),
                (Ok(_), Err(errors::Error::Conflict { .. }))
                    | (Err(errors::Error::Conflict { .. }), Ok(_))
            ),
            "{a:?} {b:?}"
        );
        let previous = query
            .archived_record(tenant, &reference, RecordVersion::new(2)?)
            .await?;
        assert_eq!(previous.properties[body.id()].label, "Description");
        assert!(previous.properties[body.id()].value.is_none());
        assert_eq!(
            previous.properties[author.id()]
                .value
                .as_ref()
                .unwrap()
                .raw_value["data_ids"],
            json!([])
        );
        assert_eq!(props[body.id()].label, "body");
        // Both snapshots reference the same typed false, while a cleared
        // Markdown property and a present empty set stay distinguishable.
        let counts: (i64, i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COUNT(value_digest), COUNT(DISTINCT value_digest)
             FROM record_version_properties
             WHERE tenant_id = ? AND database_id = ? AND data_id = ?",
        )
        .bind(tenant.as_str()).bind(notes.as_str()).bind(article.id().as_str())
        .fetch_one(f.db.pool().as_ref()).await?;
        assert_eq!(counts, (6, 5, 4));
        let payloads = || async {
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM record_version_values
                 WHERE tenant_id = ? AND database_id = ? AND data_id = ?",
            )
            .bind(tenant.as_str())
            .bind(notes.as_str())
            .bind(article.id().as_str())
            .fetch_one(f.db.pool().as_ref())
            .await
        };
        assert_eq!(payloads().await?, 4);
        let history = query
            .versions(tenant, &reference, RecordVersion::new(3)?, 1)
            .await?;
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].version.get(), 2);
        let older = query
            .versions(tenant, &reference, history[0].version, 5)
            .await?;
        assert_eq!(older.len(), 1);
        assert_eq!(older[0].version.get(), 1);
        let remaining =
            query.backlinks(tenant, &notes, &target, None, 10).await?;
        assert_eq!(remaining.len(), 1);
        assert_eq!(&remaining[0].source.id, second.id());
        f.delete(&second).await?;
        f.delete(&alice).await?;
        f.delete(&article).await?;
        assert_eq!(payloads().await?, 0);
        assert!(query
            .versions(tenant, &reference, RecordVersion::new(5)?, 5)
            .await?
            .is_empty());
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn concurrent_edits_and_target_deletion_never_leave_a_partial_revision(
) -> anyhow::Result<()> {
    for mode in [
        PropertyValueStorageMode::LegacyOnly,
        PropertyValueStorageMode::DualWriteCanonicalRead,
    ] {
        let f = Fixture::new(mode).await?;
        let notes = f.database("notes").await?;
        let people = f.database("people").await?;
        let author = f
            .property(
                &notes,
                "author",
                PropertyType::Relation(TypeRelation::new(people.clone())),
            )
            .await?;
        let note = f.record(&notes, "original", vec![]).await?;
        let person = f.record(&people, "author", vec![]).await?;
        let source = RecordReference::new(&notes, note.id());
        let target = RecordReference::new(&people, person.id());
        let query = f.app.record_context();
        // Two editors compared the same revision. Only one can replace it.
        let (a, b) = tokio::join!(
            f.patch(&note, "first editor", vec![]),
            f.patch(&note, "second editor", vec![]),
        );
        let winner = match (a, b) {
            (Ok(saved), Err(errors::Error::Conflict { .. }))
            | (Err(errors::Error::Conflict { .. }), Ok(saved)) => saved,
            other => panic!(
                "expected one accepted save and one conflict: {other:?}"
            ),
        };
        assert_eq!(winner.record_version().get(), 2);
        let revision = query
            .archived_record(&f.tenant, &source, RecordVersion::INITIAL)
            .await?;
        assert_eq!(revision.summary.name, "original");

        // Target deletion and new links serialize on the same Database row.
        let changes =
            vec![set(&author, Value::Relation(vec![person.id().clone()]))];
        let (link, delete) = tokio::join!(
            f.patch(&winner, "linked", changes),
            f.delete(&person),
        );
        let linked = match (link, delete) {
            (Ok(updated), Err(errors::Error::Conflict { .. })) => {
                assert_eq!(updated.record_version().get(), 3);
                true
            }
            (Err(error), Ok(_)) if error.is_not_found() => false,
            other => panic!(
                "a dangling link or aborted pair is invalid: {other:?}"
            ),
        };
        let links =
            query.backlinks(&f.tenant, &notes, &target, None, 2).await?;
        let history = query
            .versions(&f.tenant, &source, RecordVersion::new(4)?, 5)
            .await?;
        let targets = query
            .related_records(
                &f.tenant,
                &people,
                std::slice::from_ref(person.id()),
            )
            .await?;
        assert_eq!(links.len(), usize::from(linked));
        assert_eq!(targets.len(), usize::from(linked));
        assert_eq!(history.len(), 1 + usize::from(linked));
        if linked {
            assert_eq!(links[0].source.id, *note.id());
            assert_eq!(history[0].name, winner.name().to_string());
        }
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn identical_content_is_reused_within_one_record_only(
) -> anyhow::Result<()> {
    let f = Fixture::new(PropertyValueStorageMode::DualWriteCanonicalRead)
        .await?;
    let db = f.database("notes").await?;
    let body = f.property(&db, "body", PropertyType::Markdown).await?;
    let text = "stored once per record".repeat(750);
    let mut records = vec![];
    for name in ["A", "B"] {
        let initial = f
            .record(
                &db,
                name,
                vec![set(&body, Value::Markdown(text.clone()))],
            )
            .await?;
        let second = f.patch(&initial, "title only", vec![]).await?;
        f.patch(&second, "next title", vec![]).await?;
        records.push(initial);
    }
    let payload_count = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM record_version_values WHERE tenant_id = ? AND database_id = ?",
        )
        .bind(f.tenant.as_str()).bind(db.as_str())
        .fetch_one(f.db.pool().as_ref()).await
    };
    assert_eq!(payload_count().await?, 2);
    f.delete(&records[0]).await?;
    assert_eq!(payload_count().await?, 1);
    let reference = RecordReference::new(&db, records[1].id());
    let history = f.app.record_context();
    for version in 1..=2 {
        let old = history
            .archived_record(
                &f.tenant,
                &reference,
                RecordVersion::new(version)?,
            )
            .await?;
        assert_eq!(
            old.properties[body.id()].value.as_ref().unwrap().raw_value,
            json!(text)
        );
    }
    // A damaged value must not be mistaken for the originally archived body.
    sqlx::query(
        "UPDATE record_version_values SET value = JSON_QUOTE('changed')
         WHERE tenant_id = ? AND database_id = ? AND data_id = ?",
    )
    .bind(f.tenant.as_str())
    .bind(db.as_str())
    .bind(records[1].id().as_str())
    .execute(f.db.pool().as_ref())
    .await?;
    assert!(history
        .archived_record(&f.tenant, &reference, RecordVersion::INITIAL)
        .await
        .is_err());
    f.delete(&records[1]).await?;
    assert_eq!(payload_count().await?, 0);
    Ok(())
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn removing_a_parent_preserves_the_previous_child_revision(
) -> anyhow::Result<()> {
    let f = Fixture::new(PropertyValueStorageMode::DualWriteCanonicalRead)
        .await?;
    let db = f.database("pages").await?;
    let parent = f
        .property(
            &db,
            "parent",
            PropertyType::Relation(TypeRelation::parent(db.clone())),
        )
        .await?;
    let root = f.record(&db, "root", vec![]).await?;
    let child = f
        .record(
            &db,
            "child",
            vec![set(&parent, Value::Relation(vec![root.id().clone()]))],
        )
        .await?;
    // Model a drifted legacy cache during the canonical-first rollout. The
    // authoritative link still exists for traversal, cycle checks and cleanup.
    let column: u32 = sqlx::query_scalar(
        "SELECT field_num FROM fields WHERE tenant_id = ? AND object_id = ? AND id = ?",
    )
    .bind(f.tenant.as_str()).bind(db.as_str()).bind(parent.id().as_str())
    .fetch_one(f.db.pool().as_ref()).await?;
    sqlx::query(&format!("UPDATE data SET value{column} = NULL WHERE tenant_id = ? AND object_id = ? AND id = ?"))
        .bind(f.tenant.as_str()).bind(db.as_str()).bind(child.id().as_str())
        .execute(f.db.pool().as_ref()).await?;
    let links = f
        .app
        .record_context()
        .backlinks(
            &f.tenant,
            &db,
            &RecordReference::new(&db, root.id()),
            None,
            10,
        )
        .await?;
    assert_eq!(links.len(), 1);
    assert_eq!(&links[0].source.id, child.id());
    assert!(f
        .patch(
            &root,
            "cycle",
            vec![set(&parent, Value::Relation(vec![child.id().clone()]))]
        )
        .await
        .is_err());
    f.delete(&root).await?;
    let original = f
        .app
        .record_context()
        .archived_record(
            &f.tenant,
            &RecordReference::new(&db, child.id()),
            RecordVersion::INITIAL,
        )
        .await?;
    assert_eq!(
        original.properties[parent.id()]
            .value
            .as_ref()
            .unwrap()
            .raw_value["data_ids"],
        json!([root.id()])
    );
    assert!(matches!(
        f.patch(&child, "stale", vec![]).await,
        Err(errors::Error::Conflict { .. })
    ));
    Ok(())
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn branch_checks_the_final_parent_graph_and_rolls_back_real_cycles(
) -> anyhow::Result<()> {
    use database_manager::{
        domain::{PropertyValueChange, RecordActor, RecordActorKind},
        usecase::branches::*,
    };

    for (mode, versioned) in [
        (PropertyValueStorageMode::DualWriteLegacyRead, false),
        (PropertyValueStorageMode::DualWriteCanonicalRead, false),
        (PropertyValueStorageMode::DualWriteCanonicalRead, true),
    ] {
        let f = Fixture::new(mode).await?;
        let db = f.database("branch-tree").await?;
        let parent = f
            .property(
                &db,
                "parent",
                PropertyType::Relation(TypeRelation::parent(db.clone())),
            )
            .await?;
        let mut pages = [
            f.record(&db, "page", vec![]).await?,
            f.record(&db, "page", vec![]).await?,
        ];
        // The new edge is applied before the old one is removed in ID order.
        pages.sort_by_key(|p| p.id().clone());
        f.patch(
            &pages[1],
            "page",
            vec![set(
                &parent,
                Value::Relation(vec![pages[0].id().clone()]),
            )],
        )
        .await?;
        let read = async |page: &Data| {
            f.app
                .get_data_usecase()
                .execute(&database_manager::GetDataInputData {
                    executor: &Executor::SystemUser,
                    multi_tenancy: &f.scope,
                    tenant_id: &f.tenant,
                    database_id: &db,
                    data_id: page.id(),
                })
                .await
        };
        let scope = BranchScope {
            tenant_id: f.tenant.clone(),
            database_id: db.clone(),
        };
        let store = f.app.branches();
        let author = RecordActor::new(RecordActorKind::User, "editor-a")?;
        let reviewer = RecordActor::new(RecordActorKind::User, "editor-b")?;
        let id = "br_move";
        store.create(&scope, id, "move", &author, None).await?;
        let mut drafts = Vec::new();
        for (index, page) in pages.iter().enumerate() {
            let record = read(page).await?;
            let link = (index == 0).then(
                || json!({"database_id":db,"data_ids":[pages[1].id()]}),
            );
            let value = BranchValue::from_input(&parent, link)?;
            let draft = BranchRecord {
                target: RecordReference::new(&db, record.id()),
                base: Some(BranchBase {
                    version: *record.record_version(),
                    created_at: *record.created_at(),
                }),
                name: "page".into(),
                values: [(parent.id().clone(), value)].into(),
                merged_version: None,
                merged_creation: None,
            };
            let revision = 1 + 3 * index as u64;
            store
                .apply(
                    &scope,
                    id,
                    revision,
                    &author,
                    BranchAction::Save(draft.clone()),
                )
                .await?;
            drafts.push(draft);
            store
                .apply(
                    &scope,
                    id,
                    revision + 1,
                    &author,
                    BranchAction::Submit {
                        title: "move".into(),
                        description: None,
                    },
                )
                .await?;
            store
                .apply(
                    &scope,
                    id,
                    revision + 2,
                    &reviewer,
                    BranchAction::Approve(None),
                )
                .await?;
            let mut writes = Vec::new();
            for (page, draft) in pages.iter().zip(&drafts) {
                let value = draft.values[parent.id()].decode(&parent)?;
                writes.push(BranchWrite {
                    draft: draft.clone(),
                    record: read(page).await?,
                    expected_version: draft
                        .base
                        .as_ref()
                        .map(|b| b.version),
                    changes: vec![PropertyValueChange::from_property_data(
                        &parent, &value,
                    )?],
                    rename: false,
                });
            }
            let result = store
                .apply(
                    &scope,
                    id,
                    revision + 3,
                    &author,
                    BranchAction::Merge { writes, versioned },
                )
                .await;
            if index == 0 {
                let error = result.unwrap_err();
                assert!(
                    error.to_string().contains("page cycle"),
                    "{error:?}"
                );
                assert_eq!(
                    store.get(&scope, id).await?.head.status,
                    BranchStatus::Approved
                );
                assert_eq!(
                    read(&pages[0]).await?.record_version().get(),
                    1
                );
                assert_eq!(
                    read(&pages[1]).await?.record_version().get(),
                    2
                );
            } else {
                result?;
            }
        }
        assert_eq!(
            store.get(&scope, id).await?.head.status,
            BranchStatus::Merged
        );
        assert_eq!(read(&pages[0]).await?.record_version().get(), 2);
        assert_eq!(read(&pages[1]).await?.record_version().get(), 3);
        for (index, page) in pages.iter().enumerate() {
            let links = f
                .app
                .record_context()
                .backlinks(
                    &f.tenant,
                    &db,
                    &RecordReference::new(&db, page.id()),
                    None,
                    10,
                )
                .await?;
            assert_eq!(links.len(), index);
            if index == 1 {
                assert_eq!(&links[0].source.id, pages[0].id());
            }
        }
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires MySQL configured by DEV_DATABASE_URL"]
async fn rejected_merge_rolls_back_records_versions_and_outbox(
) -> anyhow::Result<()> {
    use database_manager::{
        domain::{
            DataId, PropertyValueChange, RecordActor, RecordActorKind,
        },
        usecase::branches::*,
    };
    use std::collections::BTreeMap;

    for versioned in [false, true] {
        let f =
            Fixture::new(PropertyValueStorageMode::DualWriteCanonicalRead)
                .await?;
        let db = f.database("branch-rollback").await?;
        let link = f
            .property(
                &db,
                "related",
                PropertyType::Relation(TypeRelation::new(db.clone())),
            )
            .await?;
        let mut main = [
            f.record(&db, "original", vec![]).await?,
            f.record(&db, "original", vec![]).await?,
        ];
        main.sort_by_key(|d| d.id().clone());
        // Use the persisted precision of created_at, as an HTTP reader does.
        for data in &mut main {
            *data = f
                .app
                .get_data_usecase()
                .execute(&database_manager::GetDataInputData {
                    executor: &Executor::SystemUser,
                    multi_tenancy: &f.scope,
                    tenant_id: &f.tenant,
                    database_id: &db,
                    data_id: data.id(),
                })
                .await?;
        }
        let mut rows = vec![];
        for data in &main {
            rows.push(BranchRecord {
                target: RecordReference::new(&db, data.id()),
                base: Some(BranchBase {
                    version: *data.record_version(),
                    created_at: *data.created_at(),
                }),
                name: "renamed".into(),
                values: BTreeMap::new(),
                merged_version: None,
                merged_creation: None,
            });
        }
        let missing = DataId::default();
        let value = BranchValue::from_input(
            &link,
            Some(json!({"database_id": db, "data_ids":[missing]})),
        )?;
        let change = PropertyValueChange::from_property_data(
            &link,
            &value.decode(&link)?,
        )?;
        rows[1].values.insert(link.id().clone(), value);
        let reserved = DataId::default();
        rows.push(BranchRecord {
            target: RecordReference::new(&db, &reserved),
            base: None,
            name: "created".into(),
            values: BTreeMap::new(),
            merged_version: None,
            merged_creation: None,
        });
        let scope = BranchScope {
            tenant_id: f.tenant.clone(),
            database_id: db.clone(),
        };
        let store = f.app.branches();
        let author = RecordActor::new(RecordActorKind::User, "editor-a")?;
        let reviewer = RecordActor::new(RecordActorKind::User, "editor-b")?;
        let id = "br_rollback";
        store.create(&scope, id, "rollback", &author, None).await?;
        for (index, draft) in rows.iter().enumerate() {
            store
                .apply(
                    &scope,
                    id,
                    (index + 1) as u64,
                    &author,
                    BranchAction::Save(draft.clone()),
                )
                .await?;
        }
        let plan =
            |include_values: bool| -> errors::Result<Vec<BranchWrite>> {
                let mut writes = vec![];
                for draft in &rows {
                    let now = chrono::Utc::now();
                    writes.push(BranchWrite {
                        record: Data::new(
                            draft.target.data_id(),
                            &f.tenant,
                            &db,
                            &draft.name,
                            vec![],
                            now,
                            now,
                        )?,
                        expected_version: draft
                            .base
                            .as_ref()
                            .map(|b| b.version),
                        draft: draft.clone(),
                        rename: true,
                        changes: if include_values
                            && !draft.values.is_empty()
                        {
                            vec![change.clone()]
                        } else {
                            vec![]
                        },
                    });
                }
                writes.sort_by_key(|w| w.draft.target.clone());
                Ok(writes)
            };
        store
            .apply(
                &scope,
                id,
                4,
                &author,
                BranchAction::Submit {
                    title: "test".into(),
                    description: None,
                },
            )
            .await?;
        store
            .apply(&scope, id, 5, &reviewer, BranchAction::Approve(None))
            .await?;
        // A caller may not omit a reviewed property from its write plan
        // unless that value has already been committed independently.
        let error = store
            .apply(
                &scope,
                id,
                6,
                &author,
                BranchAction::Merge {
                    writes: plan(false)?,
                    versioned,
                },
            )
            .await
            .unwrap_err();
        assert!(
            matches!(error, errors::Error::Conflict { .. }),
            "{error:?}"
        );
        // The missing target is detected after inserting the new row and
        // updating the first existing row, including its outbox savepoint.
        let rejected = store
            .apply(
                &scope,
                id,
                6,
                &author,
                BranchAction::Merge {
                    writes: plan(true)?,
                    versioned,
                },
            )
            .await
            .unwrap_err();
        assert!(rejected.is_not_found(), "{rejected:?}");
        let branch = store.get(&scope, id).await?;
        assert_eq!(branch.head.status, BranchStatus::Approved);
        assert_eq!(branch.head.revision, 6);
        assert_eq!(branch.reviews.len(), 2);
        assert!(branch
            .records
            .values()
            .all(|r| r.merged_version.is_none()));
        let pool = f.db.pool();
        let persisted = sqlx::query_as::<_,(String,u64)>(
            "SELECT name,record_version FROM data WHERE tenant_id=? AND object_id=?",
        ).bind(f.tenant.as_str()).bind(db.as_str()).fetch_all(pool.as_ref()).await?;
        assert_eq!(persisted, vec![("original".into(), 1); 2]);
        let counts = async || -> anyhow::Result<Vec<i64>> {
            let mut counts = Vec::new();
            for table in [
                "record_versions",
                "record_version_proposals",
                "domain_outbox_events",
                "record_mutation_operations",
            ] {
                counts.push(sqlx::query_scalar::<_,i64>(&format!(
                    "SELECT CAST(COUNT(*) AS SIGNED) FROM {table} WHERE tenant_id=? AND database_id=?"
                )).bind(f.tenant.as_str()).bind(db.as_str()).fetch_one(pool.as_ref()).await?);
            }
            Ok(counts)
        };
        assert_eq!(counts().await?, vec![0; 4]);

        // Removing the invalid member requires fresh approval. Exactly the
        // two remaining records acquire provenance, and the versioned patch
        // alone emits an outbox event when the parent transaction commits.
        let removed = RecordReference::new(&db, main[1].id());
        let mut writes = plan(true)?;
        writes.retain(|write| write.draft.target != removed);
        store
            .apply(&scope, id, 6, &author, BranchAction::Remove(removed))
            .await?;
        store
            .apply(
                &scope,
                id,
                7,
                &author,
                BranchAction::Submit {
                    title: "retry".into(),
                    description: None,
                },
            )
            .await?;
        store
            .apply(&scope, id, 8, &reviewer, BranchAction::Approve(None))
            .await?;
        store
            .apply(
                &scope,
                id,
                9,
                &author,
                BranchAction::Merge { writes, versioned },
            )
            .await?;
        let merged = store.get(&scope, id).await?;
        assert_eq!(merged.head.status, BranchStatus::Merged);
        assert_eq!(merged.head.revision, 10);
        let events = i64::from(versioned);
        assert_eq!(counts().await?, vec![1, 2, events, events]);
    }
    Ok(())
}
