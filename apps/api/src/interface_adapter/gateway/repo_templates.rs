use super::repo_repository::{lock_organization, write_repo};
use crate::{
    domain::{
        repo_template::RepoTemplateId, RepoId, RichTextTemplateId,
        LIBRARY_TENANT,
    },
    usecase::{
        install_repo_template::{
            taken_slugs_conflict, NewRepo, TemplateInstallStore,
        },
        repo_templates::{
            RepoTemplateStore, StoredTemplate, TemplateCard,
            TemplateContent, TemplateDetail, TemplatePublisher,
            TemplateQuery,
        },
    },
};
use chrono::{DateTime, Utc};
use errors::{Error, Result};
use sqlx::{MySql, QueryBuilder, Transaction};
use std::sync::Arc;
use uuid::Uuid;
use value_object::TenantId;

#[derive(Debug, derive_new::new)]
pub struct RepoTemplateStoreImpl {
    db: Arc<persistence::Db>,
}

#[derive(sqlx::FromRow)]
struct CardRow {
    id: String,
    title: String,
    description: String,
    category: String,
    repo_names: String,
    revision: u32,
    updated_at: DateTime<Utc>,
    publisher_name: String,
    publisher_username: String,
}

const CARD_COLUMNS: &str = "t.id, t.title, t.description, t.category, t.repo_names, t.revision, t.updated_at, o.name AS publisher_name, o.username AS publisher_username";
const CARD_TABLES: &str =
    "repo_templates t JOIN organizations o ON o.id = t.org_id";

impl CardRow {
    fn into_card(self) -> Result<TemplateCard> {
        Ok(TemplateCard {
            category: self
                .category
                .parse()
                .map_err(Error::internal_server_error)?,
            repo_names: serde_json::from_str(&self.repo_names)
                .map_err(Error::internal_server_error)?,
            id: self.id,
            title: self.title,
            description: self.description,
            revision: self.revision,
            updated_at: self.updated_at,
            publisher: Some(TemplatePublisher {
                name: self.publisher_name,
                username: self.publisher_username,
            }),
        })
    }
}

fn like_pattern(text: &str) -> String {
    let escaped: String = text
        .chars()
        .flat_map(|c| {
            matches!(c, '!' | '%' | '_')
                .then_some('!')
                .into_iter()
                .chain([c])
        })
        .collect();
    format!("%{escaped}%")
}

fn json(value: &impl serde::Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(Error::internal_server_error)
}

fn check_revision(affected: u64) -> Result<()> {
    if affected != 1 {
        return Err(Error::conflict(
            "Template changed or no longer available",
        ));
    }
    Ok(())
}

#[async_trait::async_trait]
impl RepoTemplateStore for RepoTemplateStoreImpl {
    async fn list(
        &self,
        query: &TemplateQuery,
    ) -> Result<Vec<TemplateCard>> {
        let mut sql = QueryBuilder::<MySql>::new(format!(
            "SELECT {CARD_COLUMNS} FROM {CARD_TABLES} WHERE t.hidden_at IS NULL"
        ));
        if let Some(category) = query.category {
            sql.push(" AND t.category = ")
                .push_bind(category.to_string());
        }
        if let Some(org) = &query.org {
            sql.push(" AND o.username = ").push_bind(org.to_string());
        }
        if let Some(before) = &query.before {
            sql.push(" AND t.id < ").push_bind(before.to_string());
        }
        if let Some(text) = &query.text {
            let pattern = like_pattern(text);
            sql.push(" AND (t.title LIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR t.description LIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR t.repo_names LIKE ")
                .push_bind(pattern)
                .push(" ESCAPE '!')");
        }
        // Ids sort by time.
        sql.push(" ORDER BY t.id DESC LIMIT ")
            .push_bind(query.limit);
        sql.build_query_as::<CardRow>()
            .fetch_all(self.db.pool().as_ref())
            .await
            .map_err(Error::internal_server_error)?
            .into_iter()
            .map(CardRow::into_card)
            .collect()
    }

    async fn find(
        &self,
        id: &RepoTemplateId,
    ) -> Result<Option<StoredTemplate>> {
        #[derive(sqlx::FromRow)]
        struct Row {
            #[sqlx(flatten)]
            card: CardRow,
            manifest: String,
            hidden: bool,
        }
        sqlx::query_as::<_, Row>(&format!(
            "SELECT {CARD_COLUMNS}, t.manifest, t.hidden_at IS NOT NULL AS hidden FROM {CARD_TABLES} WHERE t.id = ?"
        ))
        .bind(id.to_string())
        .fetch_optional(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?
        .map(|row| {
            Ok(StoredTemplate {
                detail: TemplateDetail {
                    card: row.card.into_card()?,
                    manifest: serde_json::from_str(&row.manifest)
                        .map_err(Error::internal_server_error)?,
                },
                hidden: row.hidden,
            })
        })
        .transpose()
    }

    async fn insert(
        &self,
        org: &TenantId,
        created_by: &str,
        id: &RepoTemplateId,
        content: &TemplateContent,
        max: u32,
    ) -> Result<()> {
        let mut tx = begin(&self.db).await?;
        // Serializes the count, and keeps a deleted organization from
        // leaving a template behind.
        lock_organization(&mut tx, org).await?;
        let published: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM repo_templates WHERE org_id = ?",
        )
        .bind(org.to_string())
        .fetch_one(&mut *tx)
        .await
        .map_err(Error::internal_server_error)?;
        if published >= i64::from(max) {
            return Err(Error::bad_request(format!(
                "An organization can publish at most {max} templates"
            )));
        }
        sqlx::query(
            "INSERT INTO repo_templates (id, org_id, created_by, title, description, category, repo_names, manifest) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id.to_string())
        .bind(org.to_string())
        .bind(created_by)
        .bind(&content.title)
        .bind(&content.description)
        .bind(content.category.to_string())
        .bind(json(&content.manifest.repo_names())?)
        .bind(json(&content.manifest)?)
        .execute(&mut *tx)
        .await
        .map_err(Error::internal_server_error)?;
        tx.commit().await.map_err(Error::internal_server_error)
    }

    async fn update(
        &self,
        org: &TenantId,
        id: &RepoTemplateId,
        expected: u32,
        content: &TemplateContent,
    ) -> Result<()> {
        let result = sqlx::query(
            "UPDATE repo_templates SET title = ?, description = ?, category = ?, repo_names = ?, manifest = ?, revision = revision + 1 WHERE org_id = ? AND id = ? AND revision = ?",
        )
        .bind(&content.title)
        .bind(&content.description)
        .bind(content.category.to_string())
        .bind(json(&content.manifest.repo_names())?)
        .bind(json(&content.manifest)?)
        .bind(org.to_string())
        .bind(id.to_string())
        .bind(expected)
        .execute(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        check_revision(result.rows_affected())
    }

    async fn delete(
        &self,
        org: &TenantId,
        id: &RepoTemplateId,
        expected: u32,
    ) -> Result<()> {
        let result = sqlx::query(
            "DELETE FROM repo_templates WHERE org_id = ? AND id = ? AND revision = ?",
        )
        .bind(org.to_string())
        .bind(id.to_string())
        .bind(expected)
        .execute(self.db.pool().as_ref())
        .await
        .map_err(Error::internal_server_error)?;
        check_revision(result.rows_affected())
    }
}

async fn begin(
    db: &persistence::Db,
) -> Result<Transaction<'static, MySql>> {
    db.pool()
        .begin()
        .await
        .map_err(Error::internal_server_error)
}

#[derive(Debug, derive_new::new)]
pub struct TemplateInstallStoreImpl {
    db: Arc<persistence::Db>,
}

#[async_trait::async_trait]
impl TemplateInstallStore for TemplateInstallStoreImpl {
    async fn commit(
        &self,
        org: &TenantId,
        repos: &[NewRepo],
    ) -> Result<()> {
        let mut tx = begin(&self.db).await?;
        lock_organization(&mut tx, org).await?;
        let slugs: Vec<String> = repos
            .iter()
            .map(|new| new.repo.username().to_string())
            .collect();
        let mut existing = QueryBuilder::<MySql>::new(
            "SELECT username FROM repos WHERE platform_id = ",
        );
        existing
            .push_bind(LIBRARY_TENANT.to_string())
            .push(" AND org_id = ")
            .push_bind(org.to_string())
            .push(" AND username IN (");
        let mut list = existing.separated(", ");
        for slug in &slugs {
            list.push_bind(slug);
        }
        list.push_unseparated(")");
        let existing: Vec<String> = existing
            .build_query_scalar()
            .fetch_all(&mut *tx)
            .await
            .map_err(Error::internal_server_error)?;
        if let Some(conflict) = taken_slugs_conflict(&slugs, &existing) {
            return Err(conflict);
        }

        for new in repos {
            write_repo(&mut tx, &new.repo, false).await?;
            write_views(&mut tx, new).await?;
            write_bodies(&mut tx, new).await?;
        }
        tx.commit().await.map_err(Error::internal_server_error)
    }

    async fn is_committed(
        &self,
        org: &TenantId,
        repo: &RepoId,
    ) -> Result<bool> {
        let mut tx = begin(&self.db).await?;
        // Waits for a commit whose answer was lost but is still running.
        match lock_organization(&mut tx, org).await {
            Err(error) if error.is_not_found() => return Ok(false),
            result => result?,
        }
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM repos WHERE id = ?)",
        )
        .bind(repo.to_string())
        .fetch_one(&mut *tx)
        .await
        .map_err(Error::internal_server_error)
    }
}

async fn write_views(
    tx: &mut Transaction<'_, MySql>,
    new: &NewRepo,
) -> Result<()> {
    if new.views.is_empty() {
        return Ok(());
    }
    let definitions =
        new.views.iter().map(json).collect::<Result<Vec<_>>>()?;
    let mut sql = QueryBuilder::<MySql>::new(
        "INSERT INTO repo_views (id, repo_id, revision, definition, created_at) ",
    );
    sql.push_values(
        definitions.iter().enumerate(),
        |mut row, (index, definition)| {
            row.push_bind(Uuid::new_v4().to_string())
                .push_bind(new.repo.id().to_string())
                .push("1")
                .push_bind(definition)
                // Views are listed by creation time and their ids are
                // random, so equal times would lose the order.
                .push("TIMESTAMPADD(MICROSECOND, ")
                .push_bind_unseparated(index as u32)
                .push_unseparated(", CURRENT_TIMESTAMP(6))");
        },
    );
    sql.build()
        .execute(&mut **tx)
        .await
        .map_err(Error::internal_server_error)?;
    Ok(())
}

async fn write_bodies(
    tx: &mut Transaction<'_, MySql>,
    new: &NewRepo,
) -> Result<()> {
    if new.bodies.is_empty() {
        return Ok(());
    }
    let mut sql = QueryBuilder::<MySql>::new(
        "INSERT INTO repo_rich_text_templates (id, repo_id, name, rich_text) ",
    );
    sql.push_values(&new.bodies, |mut row, body| {
        row.push_bind(RichTextTemplateId::default().to_string())
            .push_bind(new.repo.id().to_string())
            .push_bind(&body.name)
            .push_bind(body.rich_text.to_string());
    });
    sql.build().execute(&mut **tx).await.map_err(|error| {
        // The key compares names more loosely than the template check.
        if error
            .as_database_error()
            .is_some_and(|e| e.is_unique_violation())
        {
            Error::bad_request(format!(
                "Invalid template: two body templates of {} have names that count as equal",
                new.repo.name()
            ))
        } else {
            Error::internal_server_error(error)
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::like_pattern;

    #[test]
    fn a_search_text_cannot_contain_wildcards() {
        assert_eq!(like_pattern("50%_a!"), "%50!%!_a!!%");
    }
}
