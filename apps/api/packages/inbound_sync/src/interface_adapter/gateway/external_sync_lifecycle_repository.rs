//! Persistence for external ChangeSets, deliveries, and dispatch capabilities.

use std::{str::FromStr, sync::Arc};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use integration_domain::{
    ExternalChangeType, ExternalObjectLink, ExternalSyncBindingId,
    InboundChangeSet, InboundChangeSetId, InboundChangeSetRepository,
    InboundChangeSetStatus, LibraryDataId, OutboundDelivery,
    OutboundDeliveryId, OutboundDeliveryRepository, OutboundDeliveryStatus,
};
use rand::RngCore;
use sha2::{Digest, Sha256};
use sqlx::MySqlPool;
use value_object::TenantId;

use super::external_sync_repository::{persistence_error, save_link};
use crate::usecase::WebhookDispatcher;

fn sha256(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

#[derive(Debug, Clone)]
pub struct SqlxExternalSyncLifecycleRepository {
    pool: Arc<MySqlPool>,
}

impl SqlxExternalSyncLifecycleRepository {
    pub fn new(pool: Arc<MySqlPool>) -> Self {
        Self { pool }
    }
}

#[derive(Debug, sqlx::FromRow)]
struct InboundChangeSetRow {
    id: String,
    tenant_id: String,
    binding_id: String,
    data_id: Option<String>,
    external_object_id: String,
    external_revision: String,
    base_external_revision: Option<String>,
    change_type: String,
    payload: serde_json::Value,
    idempotency_key: String,
    status: String,
    decision_note: Option<String>,
    created_at: DateTime<Utc>,
    decided_at: Option<DateTime<Utc>>,
}

impl TryFrom<InboundChangeSetRow> for InboundChangeSet {
    type Error = errors::Error;

    fn try_from(row: InboundChangeSetRow) -> Result<Self, Self::Error> {
        InboundChangeSet::new(
            InboundChangeSetId::parse(row.id)?,
            row.tenant_id.parse().map_err(
                |error: errors::ParseIdError| {
                    errors::Error::invalid(error.to_string())
                },
            )?,
            ExternalSyncBindingId::parse(row.binding_id)?,
            row.data_id.map(LibraryDataId::parse).transpose()?,
            row.external_object_id,
            row.external_revision,
            row.base_external_revision,
            ExternalChangeType::from_str(&row.change_type)?,
            row.payload,
            row.idempotency_key,
            InboundChangeSetStatus::from_str(&row.status)?,
            row.decision_note,
            row.created_at,
            row.decided_at,
        )
    }
}

const CHANGE_SET_COLUMNS: &str = r#"
    changeset.id, changeset.tenant_id, changeset.binding_id,
    changeset.data_id, changeset.external_object_id,
    changeset.external_revision, changeset.base_external_revision,
    changeset.change_type, changeset.payload, changeset.idempotency_key,
    changeset.status, changeset.decision_note, changeset.created_at,
    changeset.decided_at
"#;

/// Save a decision on a change that has none yet.
///
/// Every link save locks the binding first, so locking it here also puts
/// concurrent decisions in order. Reads that follow have to lock as well: TiDB
/// answers a plain read as of the start of the transaction, which may be
/// before the decision this one waited for.
async fn save_decision(
    connection: &mut sqlx::MySqlConnection,
    change_set: &InboundChangeSet,
) -> errors::Result<()> {
    let tenant_id = change_set.tenant_id().to_string();
    sqlx::query(
        "SELECT id FROM external_sync_bindings \
         WHERE id = ? AND tenant_id = ? FOR UPDATE",
    )
    .bind(change_set.binding_id().as_str())
    .bind(&tenant_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(persistence_error)?
    .ok_or_else(|| errors::Error::not_found("External sync binding"))?;
    let status: String = sqlx::query_scalar(
        "SELECT status FROM inbound_change_sets \
         WHERE id = ? AND tenant_id = ? FOR UPDATE",
    )
    .bind(change_set.id().as_str())
    .bind(&tenant_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(persistence_error)?
    .ok_or_else(|| errors::Error::not_found("Inbound change set"))?;
    if matches!(status.as_str(), "accepted" | "rejected") {
        return Err(errors::Error::conflict(
            "inbound change set already has a terminal decision",
        ));
    }
    sqlx::query(
        "UPDATE inbound_change_sets \
         SET status = ?, decision_note = ?, decided_at = ? WHERE id = ?",
    )
    .bind(change_set.status().as_str())
    .bind(change_set.decision_note())
    .bind(change_set.decided_at())
    .bind(change_set.id().as_str())
    .execute(&mut *connection)
    .await
    .map_err(persistence_error)?;
    Ok(())
}

/// Whether the record moved past `change_set` after it arrived: a newer change
/// was decided, or a Library version was delivered. Its link then already
/// holds a later revision, and moving it back would block every later send.
async fn has_moved_past(
    connection: &mut sqlx::MySqlConnection,
    change_set: &InboundChangeSet,
    data_id: &LibraryDataId,
) -> errors::Result<bool> {
    for query in [
        "SELECT id FROM inbound_change_sets \
         WHERE tenant_id = ? AND binding_id = ? AND data_id = ? \
           AND created_at > ? AND status IN ('accepted', 'rejected') \
         LIMIT 1 FOR UPDATE",
        "SELECT id FROM outbound_deliveries \
         WHERE tenant_id = ? AND binding_id = ? AND data_id = ? \
           AND updated_at > ? AND status = 'delivered' \
         LIMIT 1 FOR UPDATE",
    ] {
        let later: Option<String> = sqlx::query_scalar(query)
            .bind(change_set.tenant_id().to_string())
            .bind(change_set.binding_id().as_str())
            .bind(data_id.as_str())
            .bind(change_set.created_at())
            .fetch_optional(&mut *connection)
            .await
            .map_err(persistence_error)?;
        if later.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

#[async_trait]
impl InboundChangeSetRepository for SqlxExternalSyncLifecycleRepository {
    async fn save(
        &self,
        change_set: &InboundChangeSet,
    ) -> errors::Result<()> {
        let mut transaction =
            self.pool.begin().await.map_err(persistence_error)?;
        let existing_id: Option<String> = sqlx::query_scalar(
            "SELECT id FROM inbound_change_sets WHERE binding_id = ? AND idempotency_key = ? FOR UPDATE",
        )
        .bind(change_set.binding_id().as_str())
        .bind(change_set.idempotency_key())
        .fetch_optional(&mut *transaction)
        .await
        .map_err(persistence_error)?;

        if existing_id
            .as_deref()
            .is_some_and(|id| id != change_set.id().as_str())
        {
            transaction.commit().await.map_err(persistence_error)?;
            return Ok(());
        }

        sqlx::query(
            r#"
            INSERT INTO inbound_change_sets (
                id, tenant_id, binding_id, data_id, external_object_id,
                external_object_id_hash, external_revision,
                base_external_revision, change_type, payload,
                idempotency_key, status, decision_note, created_at,
                decided_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                status = VALUES(status),
                decision_note = VALUES(decision_note),
                decided_at = VALUES(decided_at)
            "#,
        )
        .bind(change_set.id().as_str())
        .bind(change_set.tenant_id().to_string())
        .bind(change_set.binding_id().as_str())
        .bind(change_set.data_id().map(LibraryDataId::as_str))
        .bind(change_set.external_object_id())
        .bind(sha256(change_set.external_object_id()))
        .bind(change_set.external_revision())
        .bind(change_set.base_external_revision())
        .bind(change_set.change_type().as_str())
        .bind(change_set.payload())
        .bind(change_set.idempotency_key())
        .bind(change_set.status().as_str())
        .bind(change_set.decision_note())
        .bind(change_set.created_at())
        .bind(change_set.decided_at())
        .execute(&mut *transaction)
        .await
        .map_err(persistence_error)?;
        transaction.commit().await.map_err(persistence_error)?;
        Ok(())
    }

    async fn find_by_id(
        &self,
        tenant_id: &TenantId,
        id: &InboundChangeSetId,
    ) -> errors::Result<Option<InboundChangeSet>> {
        let query = format!(
            "SELECT {CHANGE_SET_COLUMNS} FROM inbound_change_sets AS changeset WHERE changeset.tenant_id = ? AND changeset.id = ?"
        );
        let row: Option<InboundChangeSetRow> = sqlx::query_as(&query)
            .bind(tenant_id.to_string())
            .bind(id.as_str())
            .fetch_optional(self.pool.as_ref())
            .await
            .map_err(persistence_error)?;
        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_binding(
        &self,
        tenant_id: &TenantId,
        binding_id: &ExternalSyncBindingId,
        status: Option<InboundChangeSetStatus>,
        limit: u32,
    ) -> errors::Result<Vec<InboundChangeSet>> {
        let (query, status_value) = if let Some(status) = status {
            (
                format!("SELECT {CHANGE_SET_COLUMNS} FROM inbound_change_sets AS changeset WHERE changeset.tenant_id = ? AND changeset.binding_id = ? AND changeset.status = ? ORDER BY changeset.created_at DESC, changeset.id DESC LIMIT ?"),
                Some(status.as_str()),
            )
        } else {
            (
                format!("SELECT {CHANGE_SET_COLUMNS} FROM inbound_change_sets AS changeset WHERE changeset.tenant_id = ? AND changeset.binding_id = ? ORDER BY changeset.created_at DESC, changeset.id DESC LIMIT ?"),
                None,
            )
        };
        let mut statement =
            sqlx::query_as::<_, InboundChangeSetRow>(&query)
                .bind(tenant_id.to_string())
                .bind(binding_id.as_str());
        if let Some(status) = status_value {
            statement = statement.bind(status);
        }
        let rows = statement
            .bind(limit.min(200))
            .fetch_all(self.pool.as_ref())
            .await
            .map_err(persistence_error)?;
        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn save_acceptance(
        &self,
        change_set: &InboundChangeSet,
        link: Option<ExternalObjectLink>,
    ) -> errors::Result<()> {
        let mut transaction =
            self.pool.begin().await.map_err(persistence_error)?;
        save_decision(&mut transaction, change_set).await?;
        if let Some(link) = link {
            if !has_moved_past(&mut transaction, change_set, link.data_id())
                .await?
            {
                save_link(&mut transaction, change_set.tenant_id(), &link)
                    .await?;
            }
        }
        transaction.commit().await.map_err(persistence_error)
    }

    async fn save_rejection(
        &self,
        change_set: &InboundChangeSet,
    ) -> errors::Result<()> {
        let mut transaction =
            self.pool.begin().await.map_err(persistence_error)?;
        save_decision(&mut transaction, change_set).await?;
        if let Some(data_id) = change_set.data_id() {
            let binding_id = change_set.binding_id().as_str();
            let path_hash = sha256(change_set.external_object_id());
            let path_owner: Option<String> = sqlx::query_scalar(
                "SELECT data_id FROM external_object_links \
                 WHERE binding_id = ? AND external_object_id_hash = ? \
                 FOR UPDATE",
            )
            .bind(binding_id)
            .bind(&path_hash)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(persistence_error)?;
            if path_owner.is_none_or(|owner| owner == data_id.as_str())
                && !has_moved_past(&mut transaction, change_set, data_id)
                    .await?
            {
                // A deletion carries no content, so the hash stays.
                sqlx::query(
                    "UPDATE external_object_links \
                     SET external_object_id = ?, \
                         external_object_id_hash = ?, \
                         last_accepted_external_revision = ?, \
                         base_content_hash = COALESCE(?, base_content_hash) \
                     WHERE binding_id = ? AND data_id = ?",
                )
                .bind(change_set.external_object_id())
                .bind(&path_hash)
                .bind(change_set.external_revision())
                .bind(change_set.payload()["content"].as_str().map(sha256))
                .bind(binding_id)
                .bind(data_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(persistence_error)?;
            }
        }
        transaction.commit().await.map_err(persistence_error)
    }
}

#[derive(Debug, sqlx::FromRow)]
struct OutboundDeliveryRow {
    id: String,
    tenant_id: String,
    binding_id: String,
    data_id: String,
    external_object_id: String,
    library_revision: String,
    base_external_revision: Option<String>,
    payload: serde_json::Value,
    idempotency_key: String,
    status: String,
    attempt_count: u32,
    next_attempt_at: DateTime<Utc>,
    last_error_category: Option<String>,
    remote_revision: Option<String>,
    delivery_url: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl TryFrom<OutboundDeliveryRow> for OutboundDelivery {
    type Error = errors::Error;

    fn try_from(row: OutboundDeliveryRow) -> Result<Self, Self::Error> {
        OutboundDelivery::new(
            OutboundDeliveryId::parse(row.id)?,
            row.tenant_id.parse().map_err(
                |error: errors::ParseIdError| {
                    errors::Error::invalid(error.to_string())
                },
            )?,
            ExternalSyncBindingId::parse(row.binding_id)?,
            LibraryDataId::parse(row.data_id)?,
            row.external_object_id,
            row.library_revision,
            row.base_external_revision,
            row.payload,
            row.idempotency_key,
            OutboundDeliveryStatus::from_str(&row.status)?,
            row.attempt_count,
            row.next_attempt_at,
            row.last_error_category,
            row.remote_revision,
            row.delivery_url,
            row.created_at,
            row.updated_at,
        )
    }
}

const DELIVERY_COLUMNS: &str = r#"
    delivery.id, delivery.tenant_id, delivery.binding_id,
    delivery.data_id, delivery.external_object_id,
    delivery.library_revision, delivery.base_external_revision,
    delivery.payload, delivery.idempotency_key, delivery.status,
    delivery.attempt_count, delivery.next_attempt_at,
    delivery.last_error_category, delivery.remote_revision,
    delivery.delivery_url, delivery.created_at, delivery.updated_at
"#;

/// True for an undelivered `delivery` whose content is out of date. See
/// [`OutboundDeliveryRepository::find_superseded`].
const DELIVERY_IS_SUPERSEDED: &str = r#"
    (delivery.status <> 'delivered' AND (
        EXISTS (
            SELECT 1 FROM outbound_deliveries AS newer
            WHERE newer.binding_id = delivery.binding_id
              AND newer.data_id = delivery.data_id
              AND newer.created_at > delivery.created_at
              AND newer.status = 'delivered'
        ) OR EXISTS (
            SELECT 1 FROM inbound_change_sets AS accepted
            WHERE accepted.tenant_id = delivery.tenant_id
              AND accepted.binding_id = delivery.binding_id
              AND accepted.data_id = delivery.data_id
              AND accepted.decided_at > delivery.created_at
              AND accepted.status = 'accepted'
        )
    ))
"#;

async fn save_delivery(
    connection: &mut sqlx::MySqlConnection,
    delivery: &OutboundDelivery,
) -> errors::Result<()> {
    let existing_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM outbound_deliveries WHERE binding_id = ? AND idempotency_key = ? FOR UPDATE",
    )
    .bind(delivery.binding_id().as_str())
    .bind(delivery.idempotency_key())
    .fetch_optional(&mut *connection)
    .await
    .map_err(persistence_error)?;
    if existing_id
        .as_deref()
        .is_some_and(|id| id != delivery.id().as_str())
    {
        return Ok(());
    }

    sqlx::query(
        r#"
        INSERT INTO outbound_deliveries (
            id, tenant_id, binding_id, data_id, external_object_id,
            external_object_id_hash, library_revision,
            base_external_revision, payload, idempotency_key, status,
            attempt_count, next_attempt_at, last_error_category,
            remote_revision, delivery_url, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
            external_object_id = VALUES(external_object_id),
            external_object_id_hash = VALUES(external_object_id_hash),
            base_external_revision = VALUES(base_external_revision),
            status = VALUES(status),
            attempt_count = VALUES(attempt_count),
            next_attempt_at = VALUES(next_attempt_at),
            last_error_category = VALUES(last_error_category),
            remote_revision = VALUES(remote_revision),
            delivery_url = VALUES(delivery_url),
            updated_at = VALUES(updated_at)
        "#,
    )
    .bind(delivery.id().as_str())
    .bind(delivery.tenant_id().to_string())
    .bind(delivery.binding_id().as_str())
    .bind(delivery.data_id().as_str())
    .bind(delivery.external_object_id())
    .bind(sha256(delivery.external_object_id()))
    .bind(delivery.library_revision())
    .bind(delivery.base_external_revision())
    .bind(delivery.payload())
    .bind(delivery.idempotency_key())
    .bind(delivery.status().as_str())
    .bind(delivery.attempt_count())
    .bind(delivery.next_attempt_at())
    .bind(delivery.last_error_category())
    .bind(delivery.remote_revision())
    .bind(delivery.delivery_url())
    .bind(delivery.created_at())
    .bind(delivery.updated_at())
    .execute(&mut *connection)
    .await
    .map_err(persistence_error)?;
    Ok(())
}

#[async_trait]
impl OutboundDeliveryRepository for SqlxExternalSyncLifecycleRepository {
    async fn save(
        &self,
        delivery: &OutboundDelivery,
    ) -> errors::Result<()> {
        let mut transaction =
            self.pool.begin().await.map_err(persistence_error)?;
        save_delivery(&mut transaction, delivery).await?;
        transaction.commit().await.map_err(persistence_error)
    }

    async fn save_delivered(
        &self,
        delivery: &OutboundDelivery,
        link: ExternalObjectLink,
    ) -> errors::Result<()> {
        let mut transaction =
            self.pool.begin().await.map_err(persistence_error)?;
        // The link goes first: it takes the binding lock that decisions wait
        // for.
        save_link(&mut transaction, delivery.tenant_id(), &link).await?;
        save_delivery(&mut transaction, delivery).await?;
        transaction.commit().await.map_err(persistence_error)
    }

    async fn find_by_id(
        &self,
        tenant_id: &TenantId,
        id: &OutboundDeliveryId,
    ) -> errors::Result<Option<OutboundDelivery>> {
        let query = format!(
            "SELECT {DELIVERY_COLUMNS} FROM outbound_deliveries AS delivery WHERE delivery.tenant_id = ? AND delivery.id = ?"
        );
        let row: Option<OutboundDeliveryRow> = sqlx::query_as(&query)
            .bind(tenant_id.to_string())
            .bind(id.as_str())
            .fetch_optional(self.pool.as_ref())
            .await
            .map_err(persistence_error)?;
        row.map(TryInto::try_into).transpose()
    }

    async fn find_by_binding(
        &self,
        tenant_id: &TenantId,
        binding_id: &ExternalSyncBindingId,
        status: Option<OutboundDeliveryStatus>,
        limit: u32,
    ) -> errors::Result<Vec<OutboundDelivery>> {
        let (query, status_value) = if let Some(status) = status {
            (
                format!("SELECT {DELIVERY_COLUMNS} FROM outbound_deliveries AS delivery WHERE delivery.tenant_id = ? AND delivery.binding_id = ? AND delivery.status = ? AND NOT {DELIVERY_IS_SUPERSEDED} ORDER BY delivery.created_at DESC, delivery.id DESC LIMIT ?"),
                Some(status.as_str()),
            )
        } else {
            (
                format!("SELECT {DELIVERY_COLUMNS} FROM outbound_deliveries AS delivery WHERE delivery.tenant_id = ? AND delivery.binding_id = ? ORDER BY delivery.created_at DESC, delivery.id DESC LIMIT ?"),
                None,
            )
        };
        let mut statement =
            sqlx::query_as::<_, OutboundDeliveryRow>(&query)
                .bind(tenant_id.to_string())
                .bind(binding_id.as_str());
        if let Some(status) = status_value {
            statement = statement.bind(status);
        }
        let rows = statement
            .bind(limit.min(200))
            .fetch_all(self.pool.as_ref())
            .await
            .map_err(persistence_error)?;
        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn find_superseded(
        &self,
        tenant_id: &TenantId,
        ids: &[OutboundDeliveryId],
    ) -> errors::Result<Vec<OutboundDeliveryId>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = vec!["?"; ids.len()].join(", ");
        let query = format!(
            "SELECT delivery.id FROM outbound_deliveries AS delivery WHERE delivery.tenant_id = ? AND delivery.id IN ({placeholders}) AND {DELIVERY_IS_SUPERSEDED}"
        );
        let mut statement = sqlx::query_scalar::<_, String>(&query)
            .bind(tenant_id.to_string());
        for id in ids {
            statement = statement.bind(id.as_str());
        }
        statement
            .fetch_all(self.pool.as_ref())
            .await
            .map_err(persistence_error)?
            .into_iter()
            .map(OutboundDeliveryId::parse)
            .collect()
    }
}

#[derive(Debug, Clone)]
pub struct ExternalSyncDispatchJob {
    pub event_id: inbound_sync_domain::WebhookEventId,
    pub capability: String,
}

#[derive(Debug, Clone)]
pub struct SqlxExternalSyncDispatchRepository {
    pool: Arc<MySqlPool>,
}

impl SqlxExternalSyncDispatchRepository {
    pub fn new(pool: Arc<MySqlPool>) -> Self {
        Self { pool }
    }

    pub async fn create(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
    ) -> errors::Result<ExternalSyncDispatchJob> {
        let mut bytes = [0_u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        let capability = hex::encode(bytes);
        sqlx::query(
            r#"
            INSERT INTO external_sync_dispatch_jobs (
                event_id, capability_hash, status
            ) VALUES (?, ?, 'pending')
            ON DUPLICATE KEY UPDATE
                capability_hash = VALUES(capability_hash),
                status = IF(status = 'completed', status, 'pending'),
                next_attempt_at = IF(
                    status = 'completed', next_attempt_at, NOW(6)
                ),
                lease_expires_at = IF(
                    status = 'completed', lease_expires_at, NULL
                )
            "#,
        )
        .bind(event_id.to_string())
        .bind(sha256(&capability))
        .execute(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(ExternalSyncDispatchJob {
            event_id: event_id.clone(),
            capability,
        })
    }

    pub async fn claim(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
        capability: &str,
    ) -> errors::Result<bool> {
        if capability.len() != 64
            || !capability.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Ok(false);
        }
        let result = sqlx::query(
            r#"
            UPDATE external_sync_dispatch_jobs
            SET status = 'processing', attempt_count = attempt_count + 1,
                lease_expires_at = DATE_ADD(NOW(6), INTERVAL 2 MINUTE),
                last_error_category = NULL
            WHERE event_id = ? AND capability_hash = ?
              AND next_attempt_at <= NOW(6)
              AND (
                status = 'pending'
                OR (status = 'processing' AND lease_expires_at <= NOW(6))
              )
            "#,
        )
        .bind(event_id.to_string())
        .bind(sha256(capability))
        .execute(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn validate(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
        capability: &str,
    ) -> errors::Result<bool> {
        if capability.len() != 64
            || !capability.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Ok(false);
        }
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM external_sync_dispatch_jobs WHERE event_id = ? AND capability_hash = ?)",
        )
        .bind(event_id.to_string())
        .bind(sha256(capability))
        .fetch_one(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(exists)
    }

    pub async fn completed(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
        capability: &str,
    ) -> errors::Result<bool> {
        if !self.validate(event_id, capability).await? {
            return Ok(false);
        }
        let completed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM external_sync_dispatch_jobs WHERE event_id = ? AND capability_hash = ? AND status = 'completed')",
        )
        .bind(event_id.to_string())
        .bind(sha256(capability))
        .fetch_one(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(completed)
    }

    pub async fn complete(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
    ) -> errors::Result<()> {
        sqlx::query(
            "UPDATE external_sync_dispatch_jobs SET status = 'completed', lease_expires_at = NULL WHERE event_id = ? AND status = 'processing'",
        )
        .bind(event_id.to_string())
        .execute(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(())
    }

    pub async fn retry(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
        error_category: &str,
    ) -> errors::Result<()> {
        sqlx::query(
            r#"
            UPDATE external_sync_dispatch_jobs
            SET status = 'pending', lease_expires_at = NULL,
                next_attempt_at = DATE_ADD(
                    NOW(6),
                    INTERVAL LEAST(300, POW(2, LEAST(attempt_count, 8))) SECOND
                ),
                last_error_category = ?
            WHERE event_id = ? AND status = 'processing'
            "#,
        )
        .bind(error_category)
        .bind(event_id.to_string())
        .execute(self.pool.as_ref())
        .await
        .map_err(persistence_error)?;
        Ok(())
    }
}

/// Persists a one-time capability before asking the edge Durable Object to
/// store and schedule it. A failed edge enqueue is returned to the webhook
/// sender so the provider redelivers; the database row remains safe to retry.
#[derive(Debug, Clone)]
pub struct HttpDurableWebhookDispatcher {
    jobs: Arc<SqlxExternalSyncDispatchRepository>,
    client: reqwest::Client,
    dispatcher_url: String,
    callback_url: String,
}

impl HttpDurableWebhookDispatcher {
    pub fn new(
        jobs: Arc<SqlxExternalSyncDispatchRepository>,
        dispatcher_url: impl Into<String>,
        callback_url: impl Into<String>,
    ) -> errors::Result<Self> {
        let dispatcher_url = dispatcher_url.into();
        let callback_url = callback_url.into();
        for (name, url) in [
            ("dispatcher_url", &dispatcher_url),
            ("callback_url", &callback_url),
        ] {
            let parsed = reqwest::Url::parse(url).map_err(|error| {
                errors::Error::invalid(format!("invalid {name}: {error}"))
            })?;
            if parsed.scheme() != "https"
                && parsed.host_str() != Some("127.0.0.1")
            {
                return Err(errors::Error::invalid(format!(
                    "{name} must use HTTPS"
                )));
            }
        }
        Ok(Self {
            jobs,
            client: reqwest::Client::new(),
            dispatcher_url,
            callback_url: callback_url.trim_end_matches('/').into(),
        })
    }
}

#[async_trait]
impl WebhookDispatcher for HttpDurableWebhookDispatcher {
    async fn dispatch(
        &self,
        event_id: &inbound_sync_domain::WebhookEventId,
    ) -> errors::Result<()> {
        let job = self.jobs.create(event_id).await?;
        let response = self
            .client
            .post(&self.dispatcher_url)
            .timeout(std::time::Duration::from_secs(10))
            .json(&serde_json::json!({
                "event_id": job.event_id.to_string(),
                "capability": job.capability,
                "callback_url": self.callback_url,
            }))
            .send()
            .await
            .map_err(|error| {
                errors::Error::service_unavailable(format!(
                    "external sync dispatcher unavailable: {error}"
                ))
            })?;
        if !response.status().is_success() {
            return Err(errors::Error::service_unavailable(format!(
                "external sync dispatcher rejected enqueue with HTTP {}",
                response.status()
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_hash_is_not_the_capability() {
        let capability = "a".repeat(64);
        assert_ne!(sha256(&capability), capability);
        assert_eq!(sha256(&capability).len(), 64);
    }
}
