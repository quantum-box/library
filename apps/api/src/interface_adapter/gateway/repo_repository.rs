use std::sync::Arc;

use crate::{
    domain::{Repo, RepoId, RepoRepository},
    interface_adapter::gateway::row_parse::{
        is_missing_table, parse_stored,
    },
};
use derive_new::new;
use sqlx::{MySql, Transaction};
use value_object::TenantId;

mod git_transfer;

// The grant boundary is written only by a move, never by an API client.
// Old rows have just the tagged backend and keep v1 compatibility.
#[derive(Debug, Default, Clone, serde::Deserialize)]
pub(super) struct StoredBackend {
    #[serde(flatten)]
    pub(super) config: crate::domain::RepoBackend,
    #[serde(default)]
    pub(super) org_grants_only: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct RepoRow {
    id: String,
    org_id: String,
    org_username: String,
    name: String,
    username: String,
    description: Option<String>,
    is_public: i8,
    backend: Option<sqlx::types::Json<StoredBackend>>,
    public_docs_navigation_property_id: Option<String>,
    sidebar_page_order: Option<String>,
}

#[derive(Debug, Clone, new)]
pub struct RepoRepositoryImpl {
    db: Arc<persistence::Db>,
}

/// Database ids keyed by repository id, each list in the order the rows
/// arrived.
fn group_database_ids(
    rows: Vec<(String, String)>,
) -> std::collections::HashMap<String, Vec<String>> {
    let mut grouped: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    for (repo_id, database_id) in rows {
        grouped.entry(repo_id).or_default().push(database_id);
    }
    grouped
}

fn repo_from_stored(
    row: RepoRow,
    database_ids: Vec<String>,
    tags: Vec<String>,
) -> errors::Result<Repo> {
    let id = parse_stored("repo", "id", &row.id)?;
    let org_id = parse_stored("repo", "org_id", &row.org_id)?;
    let org_username =
        parse_stored("repo", "org_username", &row.org_username)?;
    let name = parse_stored("repo", "name", &row.name)?;
    let username = parse_stored("repo", "username", &row.username)?;
    let description = row
        .description
        .map(|d| parse_stored("repo", "description", &d))
        .transpose()?;
    let databases = database_ids
        .into_iter()
        .map(|database_id| {
            parse_stored("repo_database", "database_id", &database_id)
        })
        .collect::<errors::Result<_>>()?;
    let tags = tags
        .into_iter()
        .map(|tag| parse_stored("repo_tag", "tag", &tag))
        .collect::<errors::Result<_>>()?;

    let backend = row.backend.map(|value| value.0).unwrap_or_default();
    Ok(Repo::new(
        &id,
        &org_id,
        &org_username,
        &name,
        &username,
        row.is_public == 1,
        description,
        databases,
        tags,
    )
    .with_backend(backend.config)
    .with_org_grants_only(backend.org_grants_only)
    .with_public_docs_navigation_property(
        row.public_docs_navigation_property_id
            .map(|id| {
                parse_stored(
                    "repo",
                    "public_docs_navigation_property_id",
                    &id,
                )
            })
            .transpose()?,
    )
    .with_sidebar_page_order(row.sidebar_page_order))
}

/// Begin a transaction that takes a lock and then reads what the previous
/// holder of the lock wrote. At the default level TiDB fixes what plain
/// reads see when the transaction begins, so after the wait they would miss
/// it. MySQL fixes it at the first plain read.
pub(super) async fn begin_locking(
    db: &persistence::Db,
) -> errors::Result<Transaction<'static, MySql>> {
    // The level applies to the next transaction only.
    db.pool()
        .begin_with(
            "SET TRANSACTION ISOLATION LEVEL READ COMMITTED; START TRANSACTION",
        )
        .await
        .map_err(errors::Error::internal_server_error)
}

/// Lock the owning organization row for the rest of the transaction, which
/// was begun with [`begin_locking`].
/// Organization deletion takes the same lock before it removes the
/// organization's repos, so a repo is either saved before the deletion (and
/// removed with it) or rejected here because its organization is gone; it is
/// never left orphaned.
pub(super) async fn lock_organization(
    tx: &mut Transaction<'_, MySql>,
    organization_id: &TenantId,
) -> errors::Result<()> {
    let org_exists = sqlx::query(
        "SELECT id FROM organizations WHERE platform_id = ? AND id = ? FOR UPDATE",
    )
    .bind(crate::domain::LIBRARY_TENANT.to_string())
    .bind(organization_id.to_string())
    .fetch_optional(&mut **tx)
    .await
    .map_err(errors::Error::internal_server_error)?;
    if org_exists.is_none() {
        return Err(errors::Error::not_found("organization is not found"));
    }
    Ok(())
}

/// Write one repo. The caller holds the lock of [`lock_organization`].
pub(super) async fn write_repo(
    tx: &mut Transaction<'_, MySql>,
    entity: &Repo,
    write_navigation: bool,
) -> errors::Result<()> {
    // An update authorized before a transfer must not move the repository
    // back to its former organization, or overwrite its new owner's changes.
    let owner: Option<String> = sqlx::query_scalar(
        "SELECT org_id FROM repos WHERE platform_id = ? AND id = ?",
    )
    .bind(crate::domain::LIBRARY_TENANT.to_string())
    .bind(entity.id().to_string())
    .fetch_optional(&mut **tx)
    .await?;
    if owner.is_some_and(|id| id != entity.organization_id().as_str()) {
        return Err(errors::Error::conflict(
            "Repository ownership changed",
        ));
    }
    // The organization lock serializes competing saves for the same slug.
    let conflicting: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM repos WHERE platform_id = ? AND org_id = ? AND username = ? AND id <> ?)",
    )
    .bind(crate::domain::LIBRARY_TENANT.to_string())
    .bind(entity.organization_id().to_string())
    .bind(entity.username().to_string())
    .bind(entity.id().to_string())
    .fetch_one(&mut **tx)
    .await?;
    if conflicting {
        return Err(errors::Error::conflict(
            "Repository username already exists",
        ));
    }

    sqlx::query(
        "INSERT INTO repos (id, org_id, org_username, username, name, description, is_public, platform_id, backend, public_docs_navigation_property_id) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE \
         org_username = VALUES(org_username), username = VALUES(username), name = VALUES(name), description = VALUES(description), is_public = VALUES(is_public), platform_id = VALUES(platform_id), \
         public_docs_navigation_property_id = IF(?, VALUES(public_docs_navigation_property_id), public_docs_navigation_property_id)",
    )
    .bind(entity.id().to_string())
    .bind(entity.organization_id().to_string())
    .bind(entity.org_username().to_string())
    .bind(entity.username().to_string())
    .bind(entity.name().to_string())
    .bind(entity.description().as_ref().map(ToString::to_string))
    .bind(i8::from(*entity.is_public()))
    .bind(crate::domain::LIBRARY_TENANT.to_string())
    .bind(match entity.backend() {
        crate::domain::RepoBackend::Database => None,
        backend => Some(sqlx::types::Json(backend)),
    })
    .bind(entity.public_docs_navigation_property_id().as_ref().map(ToString::to_string))
    .bind(write_navigation)
    .execute(&mut **tx)
    .await
    .map_err(errors::Error::internal_server_error)?;

    sqlx::query!(
        "DELETE FROM `databases` WHERE repo_id = ?",
        entity.id().to_string()
    )
    .execute(&mut **tx)
    .await
    .map_err(errors::Error::internal_server_error)?;

    for database in entity.databases() {
        sqlx::query!(
            "INSERT INTO `databases` (database_id, repo_id, platform_id) VALUES (?, ?, ?)",
            database.to_string(),
            entity.id().to_string(),
            crate::domain::LIBRARY_TENANT.to_string()
        )
        .execute(&mut **tx)
        .await
        .map_err(errors::Error::internal_server_error)?;
    }

    // Delete existing tags if the table exists
    let delete_tags_result = sqlx::query!(
        "DELETE FROM tags WHERE repo_id = ?",
        entity.id().to_string()
    )
    .execute(&mut **tx)
    .await;

    // TODO: add English comment
    if let Err(e) = delete_tags_result {
        if !is_missing_table(&e) {
            return Err(errors::Error::internal_server_error(e));
        }
    }

    // Delete existing sources if the table exists
    let delete_sources_result = sqlx::query!(
        "DELETE FROM sources WHERE repo_id = ?",
        entity.id().to_string()
    )
    .execute(&mut **tx)
    .await;

    // TODO: add English comment
    if let Err(e) = delete_sources_result {
        if !is_missing_table(&e) {
            return Err(errors::Error::internal_server_error(e));
        }
    }

    // Insert tags if the table exists
    for tag in entity.tags() {
        let insert_tag_result = sqlx::query!(
            "INSERT INTO tags (id, repo_id, tag, platform_id) VALUES (?, ?, ?, ?)",
            value_object::Ulid::new().to_string(),
            entity.id().to_string(),
            tag.to_string(),
            crate::domain::LIBRARY_TENANT.to_string()
        )
        .execute(&mut **tx)
        .await;

        // TODO: add English comment
        if let Err(e) = insert_tag_result {
            if !is_missing_table(&e) {
                return Err(errors::Error::internal_server_error(e));
            }
        }
    }

    // Insert sources if the table exists
    // TODO: add English comment

    Ok(())
}

impl RepoRepositoryImpl {
    async fn save_repo(
        &self,
        entity: &Repo,
        write_navigation: bool,
    ) -> errors::Result<()> {
        let mut tx = begin_locking(&self.db).await?;
        lock_organization(&mut tx, entity.organization_id()).await?;
        write_repo(&mut tx, entity, write_navigation).await?;
        tx.commit()
            .await
            .map_err(errors::Error::internal_server_error)?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl RepoRepository for RepoRepositoryImpl {
    async fn save(&self, entity: &Repo) -> errors::Result<()> {
        self.save_repo(entity, false).await
    }

    async fn save_with_public_docs_navigation(
        &self,
        entity: &Repo,
    ) -> errors::Result<()> {
        self.save_repo(entity, true).await
    }

    async fn update_sidebar_page_order(
        &self,
        org_id: &TenantId,
        id: &RepoId,
        order: &str,
    ) -> errors::Result<()> {
        let result = sqlx::query(
            "UPDATE repos SET sidebar_page_order = ? WHERE platform_id = ? AND org_id = ? AND id = ?",
        )
        .bind(order)
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(org_id.as_str())
        .bind(id.to_string())
        .execute(self.db.pool().as_ref())
        .await
        .map_err(errors::Error::internal_server_error)?;
        if result.rows_affected() == 0 {
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM repos WHERE platform_id = ? AND org_id = ? AND id = ?)",
            )
            .bind(crate::domain::LIBRARY_TENANT.to_string())
            .bind(org_id.as_str())
            .bind(id.to_string())
            .fetch_one(self.db.pool().as_ref())
            .await
            .map_err(errors::Error::internal_server_error)?;
            if !exists {
                return Err(errors::Error::not_found("repo"));
            }
        }
        Ok(())
    }

    async fn get_by_id(
        &self,
        _tenant_id: &TenantId,
        id: &RepoId,
    ) -> errors::Result<Option<Repo>> {
        // `fetch_optional`, not `fetch_one`: the signature promises an
        // `Option`, and a caller asking for a repo that is not there
        // deserves its own 404 rather than a 500 from `RowNotFound`.
        let Some(row) = sqlx::query_as::<_, RepoRow>("SELECT id, org_id, org_username, name, username, description, is_public, backend, public_docs_navigation_property_id, sidebar_page_order FROM repos WHERE platform_id = ? AND id = ?")
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await
        .map_err(errors::Error::internal_server_error)?
        else {
            return Ok(None);
        };

        let databases = sqlx::query!(
            "SELECT id, database_id FROM `databases` WHERE platform_id = ? AND repo_id = ?",
            crate::domain::LIBRARY_TENANT.to_string(),
            id.to_string()
        )
        .fetch_all(self.db.pool().as_ref())
        .await
        .map_err(errors::Error::internal_server_error)?;

        // Fetch tags if the table exists
        let tags_result = sqlx::query!(
            "SELECT tag FROM tags WHERE platform_id = ? AND repo_id = ?",
            crate::domain::LIBRARY_TENANT.to_string(),
            id.to_string()
        )
        .fetch_all(self.db.pool().as_ref())
        .await;

        let tags = match tags_result {
            Ok(tags) => tags,
            Err(e) => {
                if is_missing_table(&e) {
                    vec![]
                } else {
                    return Err(errors::Error::internal_server_error(e));
                }
            }
        };

        // Fetch sources if the table exists
        let sources_result = sqlx::query!(
            "SELECT name, url FROM sources WHERE repo_id = ?",
            id.to_string()
        )
        .fetch_all(self.db.pool().as_ref())
        .await;

        let _sources = match sources_result {
            Ok(sources) => sources,
            Err(e) => {
                if is_missing_table(&e) {
                    vec![]
                } else {
                    return Err(errors::Error::internal_server_error(e));
                }
            }
        };

        Ok(Some(repo_from_stored(
            row,
            databases.into_iter().map(|d| d.database_id).collect(),
            tags.into_iter().map(|t| t.tag).collect(),
        )?))
    }

    #[tracing::instrument(
        name = "RepoRepositoryImpl::find_all",
        skip(self)
    )]
    async fn find_all(
        &self,
        org_id: &TenantId,
    ) -> errors::Result<Vec<Repo>> {
        let rows = sqlx::query_as::<_, RepoRow>("SELECT id, org_id, org_username, name, username, description, is_public, backend, public_docs_navigation_property_id, sidebar_page_order FROM repos WHERE platform_id = ? AND org_id = ?")
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(org_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await
        .map_err(errors::Error::internal_server_error)?;

        if rows.is_empty() {
            return Ok(vec![]);
        }

        // One query for every repository's databases. Asking per
        // repository cost a round trip each, and this runs on every
        // organization view.
        let database_rows = sqlx::query_as::<_, (String, String)>(
            "SELECT d.repo_id, d.database_id FROM `databases` d \
             JOIN repos r ON r.id = d.repo_id \
             WHERE d.platform_id = ? AND r.platform_id = ? AND r.org_id = ? \
             ORDER BY d.id",
        )
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(org_id.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await
        .map_err(errors::Error::internal_server_error)?;

        let database_ids = group_database_ids(database_rows);
        rows.into_iter()
            .map(|row| {
                let ids =
                    database_ids.get(&row.id).cloned().unwrap_or_default();
                repo_from_stored(row, ids, vec![])
            })
            .collect()
    }

    async fn delete(
        &self,
        tenant_id: &TenantId,
        id: &RepoId,
    ) -> errors::Result<()> {
        let deleted = sqlx::query(
            "DELETE FROM repos WHERE platform_id = ? AND org_id = ? AND id = ?",
        )
        .bind(crate::domain::LIBRARY_TENANT.to_string())
        .bind(tenant_id.to_string())
        .bind(id.to_string())
        .execute(self.db.pool().as_ref())
        .await?;
        if deleted.rows_affected() == 0 {
            return Err(errors::Error::not_found("Repository not found"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row_with_name(name: &str) -> RepoRow {
        RepoRow {
            id: "rp_01hkz3700yt46snfewzpakeyj4".to_string(),
            org_id: "tn_01hkz3700yt46snfewzpakeyj4".to_string(),
            org_username: "test-org".to_string(),
            name: name.to_string(),
            username: "test-repo".to_string(),
            description: None,
            is_public: 1,
            backend: None,
            public_docs_navigation_property_id: None,
            sidebar_page_order: None,
        }
    }

    #[test]
    fn repo_row_empty_name_returns_error_instead_of_panicking() {
        let row = row_with_name("");

        let result = repo_from_stored(row, vec![], vec![]);

        assert!(result.is_err());
        let message = result.unwrap_err().to_string();
        assert!(message.contains("invalid stored repo.name"));
        assert!(message.contains("en.err.empty_type"));
    }

    /// `find_all` reads every repository's databases in one query, so
    /// each repository must get back exactly its own ids, in row order.
    #[test]
    fn database_ids_are_grouped_by_repo_in_row_order() {
        let grouped = group_database_ids(vec![
            ("rp_a".to_string(), "db_1".to_string()),
            ("rp_b".to_string(), "db_2".to_string()),
            ("rp_a".to_string(), "db_3".to_string()),
        ]);

        assert_eq!(grouped["rp_a"], vec!["db_1", "db_3"]);
        assert_eq!(grouped["rp_b"], vec!["db_2"]);
        assert!(!grouped.contains_key("rp_c"));
    }

    /// A save that waited for the organization must see the repository which
    /// took its username meanwhile, and leave that repository as it is.
    #[tokio::test]
    #[ignore = "requires a migrated test LIBRARY_DATABASE_URL"]
    async fn organization_lock_db_shows_what_was_saved_during_the_wait(
    ) -> anyhow::Result<()> {
        use crate::domain::{Organization, OrganizationRepository};
        use crate::interface_adapter::OrganizationRepositoryImpl;

        let db =
            persistence::Db::new(std::env::var("LIBRARY_DATABASE_URL")?)
                .await;
        let orgs = OrganizationRepositoryImpl::new(db.clone());
        let store = RepoRepositoryImpl::new(db.clone());
        let id = TenantId::default();
        let org = Organization::new(
            &id,
            &"Research".parse()?,
            &id.to_string().parse()?,
            None,
            None,
        );
        orgs.insert(&org).await?;
        let repo = |name: &str| {
            Repo::new(
                &RepoId::default(),
                org.id(),
                org.username(),
                &name.parse().unwrap(),
                &"notes".parse().unwrap(),
                false,
                None,
                vec![],
                vec![],
            )
        };
        let (first, second) = (repo("First"), repo("Second"));

        // On MySQL the first plain read is what would fix the view.
        let mut reader = begin_locking(&db).await?;
        let count = "SELECT COUNT(*) FROM repos WHERE org_id = ?";
        let before: i64 = sqlx::query_scalar(count)
            .bind(id.to_string())
            .fetch_one(&mut *reader)
            .await?;
        assert_eq!(before, 0);

        let mut holder = begin_locking(&db).await?;
        lock_organization(&mut holder, org.id()).await?;
        write_repo(&mut holder, &first, false).await?;
        let waiting = store.save(&second);
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(
            std::time::Duration::from_millis(300),
            &mut waiting
        )
        .await
        .is_err());
        holder.commit().await?;
        let refused = waiting.await;
        assert!(
            matches!(refused, Err(errors::Error::Conflict { .. })),
            "{refused:?}"
        );

        let after: i64 = sqlx::query_scalar(count)
            .bind(id.to_string())
            .fetch_one(&mut *reader)
            .await?;
        assert_eq!(after, 1);
        reader.rollback().await?;
        let saved = store.find_all(org.id()).await?;
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].id(), first.id());
        assert_eq!(saved[0].name(), first.name());
        orgs.delete(org.id()).await?;
        Ok(())
    }
}
