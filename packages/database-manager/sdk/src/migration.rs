//! Keep the original SQLx history for Library. An embedded schema has its own
//! history and must never issue DDL against Library's database.
use anyhow::Context;
use database_manager::migration_preflight::ensure_check_constraints_enforced;
use futures_core::future::BoxFuture;
use sqlx::{
    error::BoxDynError,
    migrate::{Migration, MigrationSource, Migrator},
    MySqlPool,
};

static ORIGINAL: Migrator = sqlx::migrate!("../migrations");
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
    let database: Option<String> =
        sqlx::query_scalar("SELECT CAST(DATABASE() AS CHAR)")
            .fetch_one(&mut *conn)
            .await?;
    let database =
        database.context("select a dedicated database for the SDK")?;
    if database == LIBRARY_SCHEMA {
        ORIGINAL.run_direct(&mut *conn).await?;
    } else {
        Migrator::new(EmbeddedMigrations)
            .await?
            .run_direct(&mut *conn)
            .await?;
    }
    Ok(())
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
