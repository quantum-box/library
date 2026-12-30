//! A move retains the immutable repo ID used by Artifacts. A fork is
//! published under a fresh ID only after its Git history has been verified.

use super::{begin_locking, write_repo, RepoRepositoryImpl, StoredBackend};
use crate::domain::{Repo, RepoBackend, LIBRARY_TENANT};
use errors::{Error, Result};
use sqlx::{MySql, Transaction};

type GitLock = Transaction<'static, MySql>;

async fn lock_source(tx: &mut GitLock, repo: &Repo) -> Result<()> {
    // Bind in-flight saves to the organization, path and visibility which
    // were authorized. A concurrent move or rename invalidates the request.
    let row: Option<sqlx::types::Json<StoredBackend>> = sqlx::query_scalar(
        "SELECT backend FROM repos WHERE platform_id = ? AND id = ? \
         AND org_id = ? AND org_username = ? AND username = ? \
         AND is_public = ? AND backend IS NOT NULL FOR UPDATE",
    )
    .bind(LIBRARY_TENANT.to_string())
    .bind(repo.id().as_str())
    .bind(repo.organization_id().as_str())
    .bind(repo.org_username().to_string())
    .bind(repo.username().to_string())
    .bind(*repo.is_public())
    .fetch_optional(&mut **tx)
    .await?;
    if !matches!(
        row,
        Some(sqlx::types::Json(StoredBackend {
            config: RepoBackend::CloudflareArtifacts, org_grants_only,
        })) if org_grants_only == *repo.org_grants_only()
    ) {
        return Err(Error::conflict("Git repository changed"));
    }
    Ok(())
}

impl RepoRepositoryImpl {
    /// Git reads do not hold a database lock while downloading. If an
    /// ownership change overlapped the read, never return the new tenant's
    /// files on a request authorized for the old URL.
    pub(crate) async fn verify_git_read(&self, repo: &Repo) -> Result<()> {
        let current: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM repos WHERE platform_id = ? AND id = ? \
             AND org_id = ? AND org_username = ? AND username = ? AND is_public = ? \
             AND COALESCE(backend->>'$.org_grants_only', 'false') = ?)",
        )
        .bind(LIBRARY_TENANT.to_string())
        .bind(repo.id().as_str())
        .bind(repo.organization_id().as_str())
        .bind(repo.org_username().to_string())
        .bind(repo.username().to_string())
        .bind(*repo.is_public())
        .bind(repo.org_grants_only().to_string())
        .fetch_one(self.db.pool().as_ref())
        .await?;
        if !current {
            return Err(Error::not_found("Repository not found"));
        }
        Ok(())
    }

    pub(crate) async fn lock_git_write(
        &self,
        repo: &Repo,
    ) -> Result<GitLock> {
        let mut tx = self.db.pool().begin().await?;
        lock_source(&mut tx, repo).await?;
        Ok(tx)
    }

    pub(crate) async fn check_git_destination(
        &self,
        dest: &Repo,
    ) -> Result<()> {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM repos WHERE platform_id = ? AND org_id = ? AND username = ?)",
        )
        .bind(LIBRARY_TENANT.to_string())
        .bind(dest.organization_id().as_str())
        .bind(dest.username().to_string())
        .fetch_one(self.db.pool().as_ref())
        .await?;
        if exists {
            return Err(Error::conflict("Destination already exists"));
        }
        Ok(())
    }

    /// The caller commits only after verifying the expected main revision,
    /// provisioning any fork, and establishing destination owner access.
    pub(crate) async fn stage_git_transfer(
        &self,
        source: &Repo,
        dest: &Repo,
    ) -> Result<GitLock> {
        let mut tx = begin_locking(&self.db).await?;
        // Use the same organization locks as creation and deletion, always
        // in ID order so opposite-direction moves cannot cross-lock.
        let mut repos = [source, dest];
        repos.sort_by_key(|r| r.organization_id().as_str());
        for repo in repos {
            let name: Option<String> = sqlx::query_scalar(
                "SELECT username FROM organizations WHERE platform_id = ? AND id = ? FOR UPDATE",
            )
            .bind(LIBRARY_TENANT.to_string())
            .bind(repo.organization_id().as_str())
            .fetch_optional(&mut *tx)
            .await?;
            if name.as_deref() != Some(repo.org_username().value()) {
                return Err(Error::conflict("Organization changed"));
            }
        }
        lock_source(&mut tx, source).await?;
        if source.id() != dest.id() {
            // write_repo checks the slug again under the destination lock.
            write_repo(&mut tx, dest, false).await?;
        } else {
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM repos WHERE platform_id = ? AND org_id = ? AND username = ?)",
            )
            .bind(LIBRARY_TENANT.to_string())
            .bind(dest.organization_id().as_str())
            .bind(dest.username().to_string())
            .fetch_one(&mut *tx)
            .await?;
            if taken {
                return Err(Error::conflict("Destination already exists"));
            }
            // v1 platform grants are keyed by the immutable repo ID alone.
            // Disable that fallback atomically with the ownership change.
            let changed = sqlx::query(
                "UPDATE repos SET org_id = ?, org_username = ?, \
                 backend = JSON_SET(backend, '$.org_grants_only', CAST('true' AS JSON)) \
                 WHERE platform_id = ? AND id = ? AND org_id = ? AND is_public = 0",
            )
            .bind(dest.organization_id().as_str())
            .bind(dest.org_username().to_string())
            .bind(LIBRARY_TENANT.to_string())
            .bind(source.id().as_str())
            .bind(source.organization_id().as_str())
            .execute(&mut *tx)
            .await?;
            if changed.rows_affected() != 1 {
                return Err(Error::conflict("Repository changed"));
            }
        }
        Ok(tx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{
        Organization, OrganizationRepository, RepoId, RepoRepository,
    };
    use crate::interface_adapter::OrganizationRepositoryImpl;
    use value_object::TenantId;

    #[tokio::test]
    #[ignore = "requires a migrated test LIBRARY_DATABASE_URL"]
    async fn git_transfer_db_moves_once_and_rejects_writes_from_the_old_owner(
    ) -> anyhow::Result<()> {
        let db =
            persistence::Db::new(std::env::var("LIBRARY_DATABASE_URL")?)
                .await;
        let orgs = OrganizationRepositoryImpl::new(db.clone());
        let store = RepoRepositoryImpl::new(db);
        let org = || {
            let id = TenantId::default();
            Organization::new(
                &id,
                &"Research".parse().unwrap(),
                &id.to_string().parse().unwrap(),
                None,
                None,
            )
        };
        let a = org();
        let b = org();
        orgs.insert(&a).await?;
        orgs.insert(&b).await?;
        let make = |id: &RepoId, org: &Organization, slug: &str| {
            Repo::new(
                id,
                org.id(),
                org.username(),
                &"Research".parse().unwrap(),
                &slug.parse().unwrap(),
                false,
                None,
                vec![],
                vec!["study".parse().unwrap()],
            )
            .with_backend(RepoBackend::CloudflareArtifacts)
        };
        let old = make(&RepoId::default(), &a, "notes");
        let moved = make(old.id(), &b, "notes").with_org_grants_only(true);
        let fork = make(&RepoId::default(), &b, "fork");
        store.save(&old).await?;
        // A failed remote write must not publish the fork.
        store
            .stage_git_transfer(&old, &fork)
            .await?
            .rollback()
            .await?;
        assert!(store.find_all(b.id()).await?.is_empty());
        store
            .stage_git_transfer(&old, &fork)
            .await?
            .commit()
            .await?;
        assert!(store.check_git_destination(&fork).await.is_err());
        assert!(store
            .stage_git_transfer(&old, &make(old.id(), &b, "fork"))
            .await
            .is_err());
        assert_eq!(store.find_all(a.id()).await?.len(), 1);

        let write = store.lock_git_write(&old).await?;
        let pending = store.stage_git_transfer(&old, &moved);
        tokio::pin!(pending);
        assert!(tokio::time::timeout(
            std::time::Duration::from_millis(80),
            &mut pending
        )
        .await
        .is_err());
        write.commit().await?;
        pending.await?.commit().await?;
        assert!(store.find_all(a.id()).await?.is_empty());
        assert_eq!(store.find_all(b.id()).await?.len(), 2);
        assert!(store.save(&old).await.is_err());
        assert!(store.delete(a.id(), old.id()).await.is_err());
        assert!(store
            .update_sidebar_page_order(a.id(), old.id(), "{}")
            .await
            .is_err());
        assert!(store.lock_git_write(&old).await.is_err());
        assert!(store.verify_git_read(&old).await.is_err());
        store.verify_git_read(&moved).await?;
        let stale = make(old.id(), &b, "notes");
        assert!(store.verify_git_read(&stale).await.is_err());
        assert!(store.lock_git_write(&stale).await.is_err());
        assert!(store.stage_git_transfer(&old, &moved).await.is_err());
        let repo =
            store.get_by_id(&LIBRARY_TENANT, old.id()).await?.unwrap();
        assert_eq!(repo.organization_id(), b.id());
        assert_eq!(repo.org_username(), b.username());
        assert_eq!(repo.tags(), old.tags());
        assert!(repo.is_private());
        assert!(*repo.org_grants_only());
        assert!(!*store
            .get_by_id(&LIBRARY_TENANT, fork.id())
            .await?
            .unwrap()
            .org_grants_only());
        store.save(&repo).await?;
        store.verify_git_read(&repo).await?;
        store.lock_git_write(&repo).await?.commit().await?;
        orgs.delete(a.id()).await?;
        assert_eq!(store.find_all(b.id()).await?.len(), 2);
        orgs.delete(b.id()).await?;
        Ok(())
    }
}
