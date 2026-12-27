//! Keep the original SQLx history for Library. An embedded schema has its own
//! history and must never issue DDL against Library's database.
use anyhow::Context;
use futures_core::future::BoxFuture;
use migration_preflight::ensure_check_constraints_enforced;
use sqlx::{
    error::BoxDynError,
    migrate::{Migration, MigrationSource, Migrator},
    MySqlConnection, MySqlPool,
};
use std::collections::HashMap;
use tokio::sync::OnceCell;

static ORIGINAL: Migrator = sqlx::migrate!("./migrations");
const LIBRARY_SCHEMA: &str = "tachyon_apps_database_manager";
const QUALIFIED_VERSION: i64 = 20241003055720;
const QUALIFIED_FIELDS: &str = "tachyon_apps_database_manager.fields";

/// Apply the engine migrations to the dedicated database selected by `pool`.
///
/// Use a separate migration role. This does not create the database, grant
/// permissions, or change TiDB settings. Call it during deployment, before
/// constructing the runtime client. A pool with no database selected is rejected.
pub async fn migrate(pool: &MySqlPool) -> anyhow::Result<()> {
    ensure_check_constraints_enforced(pool).await?;
    let mut conn = pool.acquire().await?;
    history(&mut conn).await?.run_direct(&mut *conn).await?;
    Ok(())
}

/// Check the runtime pool before attaching a client, without DDL or writes.
/// Require the exact checksums this binary needs. A newer deployment may
/// have applied additional migrations during a rolling update.
pub async fn verify_schema(pool: &MySqlPool) -> anyhow::Result<()> {
    ensure_check_constraints_enforced(pool).await?;
    let mut conn = pool.acquire().await?;
    let expected = history(&mut conn).await?;
    // Inspect completion and checksums in the same snapshot. Running the
    // SQLx migrator here would require DDL on the runtime account.
    let rows = sqlx::query_as::<_, (i64, bool, Vec<u8>)>(
        "SELECT version, success, checksum FROM _sqlx_migrations",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut applied = HashMap::with_capacity(rows.len());
    for (version, success, checksum) in rows {
        anyhow::ensure!(success, "incomplete migration {version}");
        applied.insert(version, checksum);
    }
    for m in expected.iter() {
        if !m.migration_type.is_down_migration() {
            anyhow::ensure!(
                applied.get(&m.version).map(Vec::as_slice)
                    == Some(m.checksum.as_ref()),
                "missing or mismatched migration {}",
                m.version
            );
        }
    }
    Ok(())
}

async fn history(
    conn: &mut MySqlConnection,
) -> anyhow::Result<&'static Migrator> {
    static EMBEDDED: OnceCell<Migrator> = OnceCell::const_new();
    let database: Option<String> =
        sqlx::query_scalar("SELECT CAST(DATABASE() AS CHAR)")
            .fetch_one(conn)
            .await?;
    let database = database
        .context("select a dedicated database for database-manager")?;
    if database == LIBRARY_SCHEMA {
        return Ok(&ORIGINAL);
    }
    Ok(EMBEDDED
        .get_or_try_init(|| Migrator::new(EmbeddedMigrations))
        .await?)
}

#[derive(Debug)]
struct EmbeddedMigrations;

impl MigrationSource<'static> for EmbeddedMigrations {
    fn resolve(
        self,
    ) -> BoxFuture<'static, Result<Vec<Migration>, BoxDynError>> {
        Box::pin(async {
            let mut migrations = Vec::with_capacity(ORIGINAL.iter().len());
            for m in ORIGINAL.iter() {
                if m.version == QUALIFIED_VERSION {
                    // Migration::new computes the checksum of the exact SQL we
                    // apply. Never edit a migration already deployed in Library.
                    let sql = m.sql.replacen(QUALIFIED_FIELDS, "fields", 1);
                    migrations.push(Migration::new(
                        m.version,
                        m.description.clone(),
                        m.migration_type,
                        sql.into(),
                        m.no_tx,
                    ));
                } else {
                    migrations.push(m.clone());
                }
            }
            Ok(migrations)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn embedded_history_changes_only_the_qualified_statement() {
        let embedded = Migrator::new(EmbeddedMigrations).await.unwrap();
        let mut changed = Vec::new();
        assert_eq!(ORIGINAL.iter().len(), embedded.iter().len());
        for (original, local) in ORIGINAL.iter().zip(embedded.iter()) {
            assert_eq!(original.version, local.version);
            assert!(!local
                .sql
                .to_ascii_lowercase()
                .contains(LIBRARY_SCHEMA));
            if local.checksum != original.checksum {
                changed.push(local.version);
                assert!(original.sql.contains(QUALIFIED_FIELDS));
                assert_eq!(
                    local.sql.trim(),
                    "ALTER TABLE fields\nADD COLUMN datatype_meta JSON;"
                );
            } else {
                assert_eq!(local.sql, original.sql);
            }
        }
        assert_eq!(changed, [QUALIFIED_VERSION]);
    }
}
