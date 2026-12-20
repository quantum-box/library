use crate::{
    domain::{repository_view::RepositoryView, RepoId},
    usecase::repository_views::ViewStore,
};
use errors::{Error, Result};
use std::sync::Arc;

#[derive(Debug, derive_new::new)]
pub struct RepositoryViewStore {
    db: Arc<persistence::Db>,
}

fn check_revision(affected: u64) -> Result<()> {
    if affected != 1 {
        // Don't reveal whether a missing id belongs to a different repo.
        return Err(Error::conflict("View changed or no longer available"));
    }
    Ok(())
}

#[async_trait::async_trait]
impl ViewStore for RepositoryViewStore {
    async fn list(&self, repo: &RepoId) -> Result<Vec<RepositoryView>> {
        let rows = sqlx::query_as::<_, (String, u32, String)>(
            "SELECT id, revision, definition FROM repo_views WHERE repo_id = ? ORDER BY created_at, id",
        )
        .bind(repo.to_string())
        .fetch_all(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        rows.into_iter()
            .map(|(id, revision, definition)| {
                Ok(RepositoryView {
                    id,
                    revision,
                    definition: serde_json::from_str(&definition)
                        .map_err(Error::internal_server_error)?,
                })
            })
            .collect()
    }

    async fn create(
        &self,
        repo: &RepoId,
        view: &RepositoryView,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO repo_views (id, repo_id, revision, definition) VALUES (?, ?, ?, ?)",
        )
        .bind(&view.id)
        .bind(repo.to_string())
        .bind(view.revision)
        .bind(serde_json::to_string(&view.definition).map_err(Error::internal_server_error)?)
        .execute(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        Ok(())
    }

    async fn update(
        &self,
        repo: &RepoId,
        view: &RepositoryView,
        expected: u32,
    ) -> Result<()> {
        let result = sqlx::query(
            "UPDATE repo_views SET revision = ?, definition = ? WHERE repo_id = ? AND id = ? AND revision = ?",
        )
        .bind(view.revision)
        .bind(serde_json::to_string(&view.definition).map_err(Error::internal_server_error)?)
        .bind(repo.to_string())
        .bind(&view.id)
        .bind(expected)
        .execute(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        check_revision(result.rows_affected())
    }

    async fn delete(
        &self,
        repo: &RepoId,
        id: &str,
        expected: u32,
    ) -> Result<()> {
        let result = sqlx::query(
            "DELETE FROM repo_views WHERE repo_id = ? AND id = ? AND revision = ?",
        )
        .bind(repo.to_string())
        .bind(id)
        .bind(expected)
        .execute(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        check_revision(result.rows_affected())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires an empty MySQL database named library_views_test"]
    async fn repository_view_migrations_crud_isolation_and_conflicts() {
        let url = std::env::var("LIBRARY_VIEWS_TEST_DATABASE_URL").unwrap();
        assert!(url.ends_with("/library_views_test"));
        let db = persistence::Db::new(url).await;
        let pool = db.pool();
        let tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()",
        )
        .fetch_one(pool.as_ref()).await.unwrap();
        assert_eq!(tables, 0, "requires an empty disposable database");
        for sql in [
            include_str!("../../../migrations/20240926081246_init.up.sql"),
            include_str!("../../../migrations/20261220000000_create_repo_views.up.sql"),
        ] {
            sqlx::raw_sql(sql).execute(pool.as_ref()).await.unwrap();
        }
        let store = RepositoryViewStore::new(db);
        let a = RepoId::default();
        let b = RepoId::default();
        sqlx::query(
            "INSERT INTO repos (id, name) VALUES (?, 'A'), (?, 'B')",
        )
        .bind(a.to_string())
        .bind(b.to_string())
        .execute(pool.as_ref())
        .await
        .unwrap();
        let mut view = RepositoryView {
            id: uuid::Uuid::new_v4().to_string(),
            revision: 1,
            definition: serde_json::from_str(
                r#"{"name":"確認待ち","type":"list"}"#,
            )
            .unwrap(),
        };
        store.create(&a, &view).await.unwrap();
        assert!(store.list(&b).await.unwrap().is_empty());
        assert_eq!(
            store.list(&a).await.unwrap()[0].definition.name,
            "確認待ち"
        );
        view.revision = 2;
        view.definition.name = "レビュー".into();
        assert!(matches!(
            store.update(&b, &view, 1).await,
            Err(Error::Conflict { .. })
        ));
        assert!(matches!(
            store.delete(&b, &view.id, 1).await,
            Err(Error::Conflict { .. })
        ));
        let (first, second) = tokio::join!(
            store.update(&a, &view, 1),
            store.update(&a, &view, 1)
        );
        assert_ne!(first.is_ok(), second.is_ok());
        assert!(matches!(first.and(second), Err(Error::Conflict { .. })));
        assert!(matches!(
            store.delete(&a, &view.id, 1).await,
            Err(Error::Conflict { .. })
        ));
        assert_eq!(
            store.list(&a).await.unwrap()[0].definition.name,
            "レビュー"
        );
        store.delete(&a, &view.id, 2).await.unwrap();
        assert!(store.list(&a).await.unwrap().is_empty());
        store.create(&b, &view).await.unwrap();
        sqlx::query("DELETE FROM repos WHERE id = ?")
            .bind(b.to_string())
            .execute(pool.as_ref())
            .await
            .unwrap();
        assert!(store.list(&b).await.unwrap().is_empty());
        for sql in [
            include_str!("../../../migrations/20261220000000_create_repo_views.down.sql"),
            include_str!("../../../migrations/20240926081246_init.down.sql"),
        ] {
            sqlx::raw_sql(sql).execute(pool.as_ref()).await.unwrap();
        }
    }
}
