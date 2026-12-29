use std::{str::FromStr, sync::Arc};

use chrono::{TimeZone, Utc};
use inbound_sync::interface_adapter::{
    SqlxExternalObjectLinkRepository, SqlxExternalSyncBindingRepository,
    SqlxExternalSyncDispatchRepository,
    SqlxExternalSyncLifecycleRepository,
};
use integration_domain::{
    ConnectionId, ExternalChangeType, ExternalDeletePolicy,
    ExternalObjectLink, ExternalObjectLinkRepository, ExternalScope,
    ExternalSyncBinding, ExternalSyncBindingId,
    ExternalSyncBindingRepository, ExternalSyncBindingStatus,
    ExternalSyncPolicy, InboundChangeSet, InboundChangeSetRepository,
    InboundChangeSetStatus, LibraryDataId, LibraryRepoId, OAuthProvider,
    OutboundDelivery, OutboundDeliveryRepository, OutboundDeliveryStatus,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions};

#[tokio::test]
#[ignore = "requires a local MySQL database configured by DEV_DATABASE_URL"]
async fn repositories_round_trip_and_enforce_tenant_scope(
) -> Result<(), Box<dyn std::error::Error>> {
    let database_name = format!(
        "library_external_sync_test_{}",
        ulid::Ulid::new().to_string().to_lowercase()
    );
    let dsn = std::env::var("DEV_DATABASE_URL")
        .unwrap_or_else(|_| "mysql://root:@127.0.0.1:15000/library".into());
    let options = MySqlConnectOptions::from_str(&dsn)?;
    let admin = MySqlPoolOptions::new()
        .max_connections(1)
        .connect_with(options.clone().database("mysql"))
        .await?;
    sqlx::query(&format!(
        "CREATE DATABASE `{database_name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
    ))
        .execute(&admin)
        .await?;

    let test_result = async {
        let pool = MySqlPoolOptions::new()
            .max_connections(2)
            .connect_with(options.database(&database_name))
            .await?;
        sqlx::raw_sql(
            r#"
            CREATE TABLE repos (
                id VARCHAR(29) NOT NULL PRIMARY KEY,
                org_id VARCHAR(29) NOT NULL
            );
            CREATE TABLE integration_connections (
                id VARCHAR(32) NOT NULL PRIMARY KEY,
                tenant_id VARCHAR(29) NOT NULL,
                provider VARCHAR(32) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
              COLLATE=utf8mb4_unicode_ci;
            CREATE TABLE webhook_events (
                id VARCHAR(30) NOT NULL PRIMARY KEY
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
              COLLATE=utf8mb4_unicode_ci;
            "#,
        )
        .execute(&pool)
        .await?;
        verify_webhook_secret_rotation(&pool).await?;
        sqlx::raw_sql(include_str!(
            "../../../migrations/20260911000000_create_external_sync_model.up.sql"
        ))
        .execute(&pool)
        .await?;
        sqlx::raw_sql(include_str!(
            "../../../migrations/20260911010000_create_external_sync_lifecycle.up.sql"
        ))
        .execute(&pool)
        .await?;

        let tenant_id: value_object::TenantId =
            "tn_01j91h09tpj5ehwbwfwfxpak2b".parse().unwrap();
        let repo_id =
            LibraryRepoId::parse("rp_01j91h09tpj5ehwbwfwfxpak2b")?;
        let connection_id =
            ConnectionId::new("con_01j91h09tpj5ehwbwfwfxpak2b");
        sqlx::query("INSERT INTO repos (id, org_id) VALUES (?, ?)")
            .bind(repo_id.as_str())
            .bind(tenant_id.to_string())
            .execute(&pool)
            .await?;
        sqlx::query(
            "INSERT INTO integration_connections (id, tenant_id, provider) \
             VALUES (?, ?, 'github')",
        )
        .bind(connection_id.as_str())
        .bind(tenant_id.to_string())
        .execute(&pool)
        .await?;

        let scope = ExternalScope::new(json!({
            "github_repository": "example/docs",
            "ref": "main",
            "path_pattern": "docs/**/*.md"
        }))?;
        let now = Utc.with_ymd_and_hms(2026, 9, 11, 0, 0, 0).unwrap();
        let binding = ExternalSyncBinding::new(
            ExternalSyncBindingId::parse(
                "esb_01j91h09tpj5ehwbwfwfxpak2b",
            )?,
            tenant_id.clone(),
            repo_id.clone(),
            OAuthProvider::Github,
            connection_id,
            scope.clone(),
            "markdown_document",
            json!({"content": "body"}),
            ExternalSyncPolicy::Review,
            ExternalSyncPolicy::Disabled,
            ExternalDeletePolicy::ReviewTombstone,
            ExternalSyncBindingStatus::Active,
            now,
            now,
        )?;
        let bindings =
            SqlxExternalSyncBindingRepository::new(Arc::new(pool.clone()));
        bindings.save(&binding).await?;

        let restored = bindings
            .find_by_scope(
                &tenant_id,
                &repo_id,
                OAuthProvider::Github,
                &ExternalScope::new(json!({
                    "path_pattern": "docs/**/*.md",
                    "ref": "main",
                    "github_repository": "example/docs"
                }))?,
            )
            .await?
            .expect("binding should round-trip");
        assert_eq!(restored.id(), binding.id());
        assert_eq!(restored.external_scope(), &scope);
        assert_eq!(restored.outbound_policy(), ExternalSyncPolicy::Disabled);

        let duplicate_scope = ExternalSyncBinding::new(
            ExternalSyncBindingId::parse(
                "esb_01j91h09tpj5ehwbwfwfxpak2c",
            )?,
            tenant_id.clone(),
            repo_id.clone(),
            OAuthProvider::Github,
            binding.connection_id().clone(),
            scope.clone(),
            "markdown_document",
            json!({"content": "body"}),
            ExternalSyncPolicy::Review,
            ExternalSyncPolicy::Review,
            ExternalDeletePolicy::ReviewTombstone,
            ExternalSyncBindingStatus::Active,
            now,
            now,
        )?;
        assert!(matches!(
            bindings.save(&duplicate_scope).await,
            Err(errors::Error::Conflict { .. })
        ));

        let link = ExternalObjectLink::new(
            binding.id().clone(),
            LibraryDataId::parse("data_01j91h09tpj5ehwbwfwfxpak2b")?,
            "docs/guide.md",
            Some("github-sha".into()),
            Some("library-revision".into()),
            Some("a".repeat(64)),
        )?;
        let links =
            SqlxExternalObjectLinkRepository::new(Arc::new(pool.clone()));
        links.save(&tenant_id, &link).await?;
        let restored_link = links
            .find_by_external_object(
                &tenant_id,
                binding.id(),
                "docs/guide.md",
            )
            .await?
            .expect("object link should round-trip");
        assert_eq!(restored_link, link);

        let duplicate_object = ExternalObjectLink::new(
            binding.id().clone(),
            LibraryDataId::parse("data_01j91h09tpj5ehwbwfwfxpak2c")?,
            "docs/guide.md",
            None,
            None,
            None,
        )?;
        assert!(matches!(
            links.save(&tenant_id, &duplicate_object).await,
            Err(errors::Error::Conflict { .. })
        ));

        let other_tenant: value_object::TenantId =
            "tn_01j91h09tpj5ehwbwfwfxpak2c".parse().unwrap();
        assert!(bindings
            .find_by_id(&other_tenant, binding.id())
            .await?
            .is_none());
        assert!(links
            .find_by_data(&other_tenant, binding.id(), link.data_id())
            .await?
            .is_none());

        let lifecycle =
            SqlxExternalSyncLifecycleRepository::new(Arc::new(pool.clone()));
        let mut change = InboundChangeSet::create(
            tenant_id.clone(),
            binding.id().clone(),
            Some(link.data_id().clone()),
            "docs/guide.md",
            "github-sha-2",
            Some("github-sha".into()),
            ExternalChangeType::Upsert,
            json!({"content": "updated"}),
        )?;
        InboundChangeSetRepository::save(&lifecycle, &change).await?;
        let restored_change = InboundChangeSetRepository::find_by_id(
            &lifecycle,
            &tenant_id,
            change.id(),
        )
            .await?
            .expect("change set should round-trip");
        assert_eq!(restored_change.status().as_str(), "pending");
        change.accept(Some("reviewed".into()))?;
        InboundChangeSetRepository::save(&lifecycle, &change).await?;
        assert_eq!(
            InboundChangeSetRepository::find_by_id(
                &lifecycle,
                &tenant_id,
                change.id(),
            )
                .await?
                .expect("decision should persist")
                .status()
                .as_str(),
            "accepted"
        );

        let mut delivery = OutboundDelivery::create(
            tenant_id.clone(),
            binding.id().clone(),
            link.data_id().clone(),
            "docs/guide.md",
            "outbox-event-1",
            Some("github-sha".into()),
            json!({"content": "updated"}),
        )?;
        OutboundDeliveryRepository::save(&lifecycle, &delivery).await?;
        let attempted_at = Utc::now();
        delivery.mark_attempt(attempted_at);
        delivery.mark_conflict(None, attempted_at);
        OutboundDeliveryRepository::save(&lifecycle, &delivery).await?;
        let restored_delivery = OutboundDeliveryRepository::find_by_id(
            &lifecycle,
            &tenant_id,
            delivery.id(),
        )
            .await?
            .expect("delivery should round-trip");
        assert_eq!(restored_delivery.status(), OutboundDeliveryStatus::Conflict);
        assert_eq!(restored_delivery.attempt_count(), 1);
        // A retry after a reviewed rename follows the file, also when the
        // attempt fails and a later scan reads the delivery back.
        let renamed = ExternalObjectLink::new(
            binding.id().clone(),
            link.data_id().clone(),
            "docs/renamed.md",
            Some("github-sha-renamed".into()),
            None,
            None,
        )?;
        delivery.request_retry_from_link(&renamed, Utc::now())?;
        OutboundDeliveryRepository::save(&lifecycle, &delivery).await?;
        let retried = OutboundDeliveryRepository::find_by_id(
            &lifecycle,
            &tenant_id,
            delivery.id(),
        )
            .await?
            .expect("retried delivery should round-trip");
        assert_eq!(retried.external_object_id(), "docs/renamed.md");
        assert_eq!(
            retried.base_external_revision(),
            Some("github-sha-renamed")
        );
        verify_superseded_deliveries(&lifecycle, &tenant_id, binding.id())
            .await?;
        verify_rejections(&lifecycle, &links, &tenant_id, binding.id())
            .await?;

        let event_id = inbound_sync::WebhookEventId::from(
            "wev_01j91h09tpj5ehwbwfwfxpak2b".to_owned(),
        );
        sqlx::query("INSERT INTO webhook_events (id) VALUES (?)")
            .bind(event_id.to_string())
            .execute(&pool)
            .await?;
        let dispatch =
            SqlxExternalSyncDispatchRepository::new(Arc::new(pool.clone()));
        let job = dispatch.create(&event_id).await?;
        assert!(!dispatch.validate(&event_id, &"0".repeat(64)).await?);
        assert!(dispatch.validate(&event_id, &job.capability).await?);
        assert!(dispatch.claim(&event_id, &job.capability).await?);
        assert!(!dispatch.claim(&event_id, &job.capability).await?);
        dispatch.complete(&event_id).await?;
        assert!(dispatch.completed(&event_id, &job.capability).await?);

        sqlx::raw_sql(include_str!(
            "../../../migrations/20260911010000_create_external_sync_lifecycle.down.sql"
        ))
        .execute(&pool)
        .await?;

        sqlx::raw_sql(include_str!(
            "../../../migrations/20260911000000_create_external_sync_model.down.sql"
        ))
        .execute(&pool)
        .await?;
        let remaining: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM information_schema.tables \
             WHERE table_schema = ? AND table_name IN \
             ('external_sync_bindings', 'external_object_links')",
        )
        .bind(&database_name)
        .fetch_one(&pool)
        .await?;
        assert_eq!(remaining, 0);
        pool.close().await;

        Ok::<(), Box<dyn std::error::Error>>(())
    }
    .await;

    sqlx::query(&format!("DROP DATABASE `{database_name}`"))
        .execute(&admin)
        .await?;
    admin.close().await;
    test_result
}

async fn verify_webhook_secret_rotation(
    pool: &sqlx::MySqlPool,
) -> Result<(), Box<dyn std::error::Error>> {
    use inbound_sync::interface_adapter::SqlxWebhookEndpointRepository;
    use inbound_sync_domain::WebhookEndpointRepository;

    sqlx::query(
        "CREATE TABLE webhook_endpoints (id VARCHAR(30) PRIMARY KEY, \
         tenant_id VARCHAR(29) NOT NULL, secret_hash VARCHAR(64) NOT NULL, \
         name VARCHAR(255) NOT NULL, updated_at DATETIME(6) NOT NULL)",
    )
    .execute(pool)
    .await?;
    let tenant: value_object::TenantId =
        "tn_01j91h09tpj5ehwbwfwfxpak2b".parse()?;
    let other: value_object::TenantId =
        "tn_01j91h09tpj5ehwbwfwfxpak2c".parse()?;
    let id = inbound_sync_domain::WebhookEndpointId::default();
    sqlx::query(
        "INSERT INTO webhook_endpoints VALUES (?, ?, 'old-test-key', 'preserved', NOW(6))",
    )
    .bind(id.to_string())
    .bind(tenant.to_string())
    .execute(pool)
    .await?;
    let repo = SqlxWebhookEndpointRepository::new(Arc::new(pool.clone()));
    assert!(repo
        .rotate_secret(&other, &id, "old-test-key", "wrong-tenant")
        .await
        .is_err());
    repo.rotate_secret(&tenant, &id, "old-test-key", "new-test-key")
        .await?;
    assert!(repo
        .rotate_secret(&tenant, &id, "old-test-key", "stale-write")
        .await
        .is_err());
    let row: (String, String) = sqlx::query_as(
        "SELECT secret_hash, name FROM webhook_endpoints WHERE id = ?",
    )
    .bind(id.to_string())
    .fetch_one(pool)
    .await?;
    assert_eq!(row, ("new-test-key".into(), "preserved".into()));
    Ok(())
}

/// Ages are seconds after an arbitrary start.
async fn verify_superseded_deliveries(
    lifecycle: &SqlxExternalSyncLifecycleRepository,
    tenant_id: &value_object::TenantId,
    binding_id: &ExternalSyncBindingId,
) -> Result<(), Box<dyn std::error::Error>> {
    let at = |seconds: i64| {
        Utc.timestamp_opt(1_798_000_000 + seconds, 0).unwrap()
    };
    let delivery = |record: &str, revision: &str, status, seconds| {
        let created = OutboundDelivery::create(
            tenant_id.clone(),
            binding_id.clone(),
            LibraryDataId::parse(record)?,
            format!("docs/{record}.md"),
            format!("{record}-{revision}"),
            None,
            json!({"content": revision}),
        )?;
        OutboundDelivery::new(
            created.id().clone(),
            tenant_id.clone(),
            binding_id.clone(),
            created.data_id().clone(),
            created.external_object_id(),
            created.library_revision(),
            None,
            created.payload().clone(),
            created.idempotency_key(),
            status,
            1,
            at(seconds),
            None,
            None,
            None,
            at(seconds),
            at(seconds),
        )
    };
    let change = |record: &str, status, decided| {
        let created = InboundChangeSet::create(
            tenant_id.clone(),
            binding_id.clone(),
            Some(LibraryDataId::parse(record)?),
            format!("docs/{record}.md"),
            format!("{record}-remote"),
            None,
            ExternalChangeType::Upsert,
            json!({"content": "remote"}),
        )?;
        InboundChangeSet::new(
            created.id().clone(),
            tenant_id.clone(),
            binding_id.clone(),
            created.data_id().cloned(),
            created.external_object_id(),
            created.external_revision(),
            None,
            created.change_type(),
            created.payload().clone(),
            created.idempotency_key(),
            status,
            None,
            at(0),
            decided,
        )
    };
    use InboundChangeSetStatus::{Accepted, Pending, Rejected};
    use OutboundDeliveryStatus::{Conflict, Delivered, Failed, Retrying};

    for saved in [
        change("data_accepted", Accepted, Some(at(10)))?,
        change("data_rejected", Rejected, Some(at(10)))?,
        change("data_pending", Pending, None)?,
    ] {
        InboundChangeSetRepository::save(lifecycle, &saved).await?;
    }
    let accepted_conflict = delivery("data_accepted", "1", Conflict, 1)?;
    let accepted_retrying = delivery("data_accepted", "2", Retrying, 2)?;
    let replaced = delivery("data_newer", "1", Failed, 1)?;
    let deliveries = [
        accepted_conflict.clone(),
        accepted_retrying.clone(),
        delivery("data_accepted", "3", Delivered, 3)?,
        delivery("data_accepted", "4", Conflict, 20)?,
        delivery("data_rejected", "1", Conflict, 1)?,
        delivery("data_pending", "1", Conflict, 1)?,
        replaced.clone(),
        delivery("data_newer", "2", Delivered, 2)?,
        delivery("data_newer", "3", Failed, 3)?,
    ];
    for saved in &deliveries {
        OutboundDeliveryRepository::save(lifecycle, saved).await?;
    }
    let ids: Vec<_> =
        deliveries.iter().map(|item| item.id().clone()).collect();

    let mut superseded = lifecycle.find_superseded(tenant_id, &ids).await?;
    superseded.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    let mut expected = vec![
        accepted_conflict.id().clone(),
        accepted_retrying.id().clone(),
        replaced.id().clone(),
    ];
    expected.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    assert_eq!(superseded, expected);

    // Superseded failures are newer than `shown`. Counted toward the limit,
    // they would hide it.
    let hidden = delivery("data_hidden", "1", Failed, 30)?;
    let shown = delivery("data_shown", "1", Failed, 0)?;
    for saved in [
        &hidden,
        &delivery("data_hidden", "2", Delivered, 31)?,
        &shown,
    ] {
        OutboundDeliveryRepository::save(lifecycle, saved).await?;
    }
    let failed = OutboundDeliveryRepository::find_by_binding(
        lifecycle,
        tenant_id,
        binding_id,
        Some(Failed),
        2,
    )
    .await?;
    let failed: Vec<_> = failed.iter().map(|item| item.id()).collect();
    assert_eq!(failed, [deliveries[8].id(), shown.id()]);

    let other_tenant: value_object::TenantId =
        "tn_01j91h09tpj5ehwbwfwfxpak2c".parse().unwrap();
    assert!(lifecycle
        .find_superseded(&other_tenant, &ids)
        .await?
        .is_empty());
    assert!(lifecycle.find_superseded(tenant_id, &[]).await?.is_empty());
    Ok(())
}

async fn verify_rejections(
    lifecycle: &SqlxExternalSyncLifecycleRepository,
    links: &SqlxExternalObjectLinkRepository,
    tenant_id: &value_object::TenantId,
    binding_id: &ExternalSyncBindingId,
) -> Result<(), Box<dyn std::error::Error>> {
    let link = |record: &str, path: &str, revision: &str, hash: String| {
        ExternalObjectLink::new(
            binding_id.clone(),
            LibraryDataId::parse(record)?,
            path,
            Some(revision.into()),
            Some("7".into()),
            Some(hash),
        )
    };
    let change = |record: &str, path: &str, revision: &str, content| {
        InboundChangeSet::create(
            tenant_id.clone(),
            binding_id.clone(),
            Some(LibraryDataId::parse(record)?),
            path,
            revision,
            Some("start".into()),
            if content == serde_json::Value::Null {
                ExternalChangeType::Tombstone
            } else {
                ExternalChangeType::Upsert
            },
            json!({"content": content}),
        )
    };
    let current = |record: &'static str| async move {
        links
            .find_by_data(
                tenant_id,
                binding_id,
                &LibraryDataId::parse(record)?,
            )
            .await?
            .ok_or_else(|| errors::Error::not_found("link"))
    };
    let unchanged = "a".repeat(64);
    let remote = format!("{:x}", Sha256::digest("remote".as_bytes()));
    for (record, path) in [
        ("data_edit", "edit.md"),
        ("data_rename", "before.md"),
        ("data_delete", "delete.md"),
        ("data_taken", "taken-before.md"),
        ("data_owner", "taken-after.md"),
        ("data_sent", "sent.md"),
        ("data_sending", "sending.md"),
        ("data_race", "race.md"),
    ] {
        links
            .save(
                tenant_id,
                &link(record, path, "start", unchanged.clone())?,
            )
            .await?;
    }

    // An edit, a rename and a deletion each move the link to the change.
    for (record, path, content, hash) in [
        ("data_edit", "edit.md", json!("remote"), &remote),
        ("data_rename", "after.md", json!("remote"), &remote),
        ("data_delete", "delete.md", json!(null), &unchanged),
    ] {
        let mut rejected = change(record, path, "rejected", content)?;
        InboundChangeSetRepository::save(lifecycle, &rejected).await?;
        rejected.reject(Some("keep Library".into()))?;
        lifecycle.save_rejection(&rejected).await?;
        assert_eq!(
            current(record).await?,
            link(record, path, "rejected", hash.clone())?
        );
        let saved = InboundChangeSetRepository::find_by_id(
            lifecycle,
            tenant_id,
            rejected.id(),
        )
        .await?
        .expect("rejected change");
        assert_eq!(saved.status(), InboundChangeSetStatus::Rejected);
        assert_eq!(saved.decision_note(), Some("keep Library"));
        assert!(matches!(
            lifecycle.save_rejection(&rejected).await,
            Err(errors::Error::Conflict { .. })
        ));
    }

    // The renamed file already belongs to another record.
    let mut taken = change(
        "data_taken",
        "taken-after.md",
        "rejected",
        json!("remote"),
    )?;
    InboundChangeSetRepository::save(lifecycle, &taken).await?;
    taken.reject(None)?;
    lifecycle.save_rejection(&taken).await?;
    assert_eq!(
        current("data_taken").await?,
        link("data_taken", "taken-before.md", "start", unchanged.clone())?
    );

    // Library delivered a version after the change arrived.
    let mut sent = change("data_sent", "sent.md", "old", json!("remote"))?;
    InboundChangeSetRepository::save(lifecycle, &sent).await?;
    let mut delivery = OutboundDelivery::create(
        tenant_id.clone(),
        binding_id.clone(),
        LibraryDataId::parse("data_sent")?,
        "sent.md",
        "8",
        None,
        json!({"content": "library"}),
    )?;
    delivery.mark_delivered("delivered", None, Utc::now());
    OutboundDeliveryRepository::save(lifecycle, &delivery).await?;
    sent.reject(None)?;
    lifecycle.save_rejection(&sent).await?;
    assert_eq!(
        current("data_sent")
            .await?
            .last_accepted_external_revision(),
        Some("start")
    );

    // A send that completes while a change is being rejected keeps its version.
    for round in 0..20 {
        let mut pending = change(
            "data_sending",
            "sending.md",
            &format!("pending-{round}"),
            json!("remote"),
        )?;
        InboundChangeSetRepository::save(lifecycle, &pending).await?;
        pending.reject(None)?;
        let revision = format!("sent-{round}");
        let mut delivery = OutboundDelivery::create(
            tenant_id.clone(),
            binding_id.clone(),
            LibraryDataId::parse("data_sending")?,
            "sending.md",
            format!("{round}"),
            None,
            json!({"content": "library"}),
        )?;
        OutboundDeliveryRepository::save(lifecycle, &delivery).await?;
        delivery.mark_delivered(&revision, None, Utc::now());
        let sent =
            link("data_sending", "sending.md", &revision, "b".repeat(64))?;
        let (rejected, delivered) = if round % 2 == 0 {
            tokio::join!(
                lifecycle.save_rejection(&pending),
                lifecycle.save_delivered(&delivery, sent)
            )
        } else {
            let (delivered, rejected) = tokio::join!(
                lifecycle.save_delivered(&delivery, sent),
                lifecycle.save_rejection(&pending)
            );
            (rejected, delivered)
        };
        rejected?;
        delivered?;
        assert_eq!(
            current("data_sending")
                .await?
                .last_accepted_external_revision(),
            Some(revision.as_str())
        );
    }

    // Whichever of two decisions runs first, the newer change wins.
    for round in 0..40 {
        let mut older = change(
            "data_race",
            "race.md",
            &format!("older-{round}"),
            json!("remote"),
        )?;
        InboundChangeSetRepository::save(lifecycle, &older).await?;
        let newest = format!("newer-{round}");
        let mut newer =
            change("data_race", "race.md", &newest, json!("remote"))?;
        InboundChangeSetRepository::save(lifecycle, &newer).await?;
        let (accept_older, accept_newer, newer_first) =
            (round & 1 == 1, round & 2 == 2, round & 4 == 4);
        for (decided, accept) in
            [(&mut older, accept_older), (&mut newer, accept_newer)]
        {
            if accept {
                decided.accept(None)?;
            } else {
                decided.reject(None)?;
            }
        }
        let decide = |decided: InboundChangeSet| async move {
            if decided.status() == InboundChangeSetStatus::Rejected {
                return lifecycle.save_rejection(&decided).await;
            }
            let accepted = link(
                "data_race",
                "race.md",
                decided.external_revision(),
                "b".repeat(64),
            )?;
            lifecycle.save_acceptance(&decided, Some(accepted)).await
        };
        let (first, second) = if newer_first {
            (newer, older)
        } else {
            (older, newer)
        };
        let (first, second) = tokio::join!(decide(first), decide(second));
        first?;
        second?;
        assert_eq!(
            current("data_race")
                .await?
                .last_accepted_external_revision(),
            Some(newest.as_str())
        );
    }
    Ok(())
}
