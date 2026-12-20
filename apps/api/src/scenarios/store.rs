use super::*;
use chrono::Datelike;
use sqlx::{MySql, MySqlPool, QueryBuilder};
use std::sync::Arc;
use verified_scenario::next_version;

mod branches;
pub use branches::{
    BranchPage, NewScenarioBranch, ScenarioBranch, ScenarioBranches,
};

const PAGE: usize = 50;
const MAX_SNAPSHOT: usize = 2 * 1024 * 1024;

fn scenario_rows(
    scope: &Scope,
    include_snapshot: bool,
) -> QueryBuilder<'_, MySql> {
    // MySQL reports utf8mb4_bin columns as binary to SQLx. Cast only the
    // returned text so comparisons and indexes still use the original key.
    let mut sql = QueryBuilder::new(
        "SELECT sequence_id, id, CAST(model AS CHAR CHARACTER SET utf8mb4) AS model,
         base, kind, title, reason, effective_on, created_by, created_at, passed,
         version, reviewed_by, reviewed_at, review_note",
    );
    if include_snapshot {
        sql.push(", snapshot");
    }
    sql.push(" FROM repository_scenarios WHERE repo_id = ")
        .push_bind(scope.id())
        .push(" AND org_id = ")
        .push_bind(scope.tenant());
    sql
}

fn valid_date(date: NaiveDate) -> Result<()> {
    if !(1000..=9999).contains(&date.year()) {
        return Err(Error::invalid(
            "Date must be between 1000-01-01 and 9999-12-31",
        ));
    }
    Ok(())
}

#[derive(Clone)]
pub struct Store {
    pool: Arc<MySqlPool>,
    database: Arc<database_manager::App>,
}

impl Store {
    pub fn new(
        pool: Arc<MySqlPool>,
        database: Arc<database_manager::App>,
    ) -> Self {
        Self { pool, database }
    }

    /// History pages never load the large record bodies. As-of uses the
    /// effective date, with an optional cutoff for what was known by then.
    pub async fn list(
        &self,
        scope: &Scope,
        query: History,
    ) -> Result<ScenarioHistory> {
        let latest = query.latest == Some(true);
        let point = latest
            || query.version.is_some()
            || query.as_of.is_some()
            || query.known_at.is_some();
        if point
            && (query.model.is_none()
                || query.data_id.is_some()
                || query.before.is_some()
                || (latest
                    && (query.version.is_some()
                        || query.as_of.is_some()
                        || query.known_at.is_some()))
                || (query.version.is_some()
                    && (query.as_of.is_some() || query.known_at.is_some())))
        {
            return Err(Error::invalid(
                "Use a model with either a version or a date",
            ));
        }
        let mut sql = scenario_rows(scope, false);
        if let Some(model) = query.model {
            valid_key(&model)?;
            sql.push(" AND model = ").push_bind(model);
        }
        if let Some(before) = query.before {
            sql.push(" AND sequence_id < ").push_bind(before);
        }
        if let Some(record) = query.data_id {
            valid_text(&record, 64)?;
            sql.push(" AND sequence_id IN (SELECT scenario_seq FROM repository_scenario_records WHERE data_id = ")
                .push_bind(record)
                .push(")");
        }
        if let Some(version) = query.version {
            sql.push(" AND version = ").push_bind(version);
        }
        if let Some(date) = query.as_of {
            valid_date(date)?;
            sql.push(" AND effective_on <= ").push_bind(date);
        }
        if let Some(cutoff) = query.known_at {
            valid_date(cutoff.date_naive())?;
            sql.push(" AND reviewed_at <= ").push_bind(cutoff);
        }
        if point {
            sql.push(" AND version IS NOT NULL ORDER BY effective_on DESC, version DESC LIMIT 1");
        } else {
            sql.push(" ORDER BY sequence_id DESC LIMIT ")
                .push_bind((PAGE + 1) as u64);
        }
        let mut items = sql
            .build_query_as::<ScenarioSummary>()
            .fetch_all(self.pool.as_ref())
            .await?;
        let next = if items.len() > PAGE {
            items.truncate(PAGE);
            Some(items[PAGE - 1].sequence_id)
        } else {
            None
        };
        Ok(ScenarioHistory { items, next })
    }

    pub async fn get(&self, scope: &Scope, id: &str) -> Result<Scenario> {
        scenario_rows(scope, true)
            .push(" AND id = ")
            .push_bind(id)
            .build_query_as()
            .fetch_optional(self.pool.as_ref())
            .await?
            .ok_or_else(|| Error::not_found("Scenario not found"))
    }

    async fn base(
        &self,
        scope: &Scope,
        model: &str,
        version: u64,
    ) -> Result<Scenario> {
        valid_key(model)?;
        scenario_rows(scope, true)
            .push(" AND model = ")
            .push_bind(model)
            .push(" AND version = ")
            .push_bind(version)
            .build_query_as()
            .fetch_optional(self.pool.as_ref())
            .await?
            .ok_or_else(|| Error::not_found("Base revision not found"))
    }

    pub async fn simulate(
        &self,
        scope: &Scope,
        input: Simulation,
    ) -> Result<Evaluation> {
        let base = self.base(scope, &input.model, input.base).await?;
        Ok(base.snapshot.branch(input.values)?.result)
    }

    pub async fn propose(
        &self,
        scope: &Scope,
        input: Proposal,
    ) -> Result<Scenario> {
        valid_key(&input.model)?;
        valid_text(&input.title, 140)?;
        valid_text(&input.reason, 2000)?;
        valid_date(input.effective_on)?;
        if input.policy.is_some() && !scope.user {
            return Err(Error::forbidden("Policy changes require a user"));
        }
        let base = if input.base > 0 {
            let revision =
                self.base(scope, &input.model, input.base).await?;
            if input.effective_on < revision.summary.effective_on {
                return Err(Error::invalid(
                    "Effective date precedes the base revision",
                ));
            }
            Some(revision.snapshot)
        } else {
            None
        };
        let (snapshot, kind) = if let Some(policy) = input.policy {
            let collection = policy.is_collection();
            if base.is_some_and(|b| b.policy.is_collection() != collection)
            {
                return Err(Error::invalid(
                    "Do not mix record collections and planning models",
                ));
            }
            let records = evidence::capture(
                &self.database,
                &scope.repo,
                policy.sources()?,
            )
            .await?;
            (
                Snapshot::new(policy, input.values, records)?,
                if collection { "records" } else { "policy" },
            )
        } else {
            let base = base.ok_or_else(|| {
                Error::invalid("Approve a policy before proposing a plan")
            })?;
            (base.branch(input.values)?, "plan")
        };
        let content = serde_json::to_vec(&snapshot)?;
        if content.len() > MAX_SNAPSHOT {
            return Err(Error::invalid(
                "The snapshot exceeds 2 MiB. Select fewer records.",
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut tx = self.pool.begin().await?;
        let head = locked_head(&mut tx, scope, &input.model).await?;
        if head != input.base {
            return Err(stale());
        }
        let inserted = sqlx::query("INSERT INTO repository_scenarios
            (id, repo_id, org_id, model, base, kind, title, reason, effective_on, created_by, snapshot, passed)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(&id).bind(scope.id()).bind(scope.tenant()).bind(input.model).bind(input.base)
            .bind(kind).bind(input.title).bind(input.reason).bind(input.effective_on)
            .bind(&scope.actor).bind(sqlx::types::Json(&snapshot)).bind(snapshot.result.passed)
            .execute(&mut *tx).await?;
        if !snapshot.records.is_empty() {
            let mut refs = QueryBuilder::<MySql>::new(
                "INSERT INTO repository_scenario_records (data_id, scenario_seq) ",
            );
            refs.push_values(&snapshot.records, |mut row, evidence| {
                row.push_bind(&evidence.id)
                    .push_bind(inserted.last_insert_id());
            });
            refs.build().execute(&mut *tx).await?;
        }
        tx.commit().await?;
        self.get(scope, &id).await
    }

    pub async fn review(
        &self,
        scope: &Scope,
        input: Review,
    ) -> Result<Scenario> {
        if !scope.user {
            return Err(Error::forbidden("Review requires a user"));
        }
        valid_text(&input.note, 2000)?;
        // Immutable payloads may be checked before locking. The decision and
        // current head must be read together under the repository lock.
        let proposal = self.get(scope, &input.id).await?;
        let summary = proposal.summary;
        let checks = if input.approve {
            proposal.snapshot.recheck()?
        } else {
            vec![]
        };
        let mut tx = self.pool.begin().await?;
        let head = locked_head(&mut tx, scope, &summary.model).await?;
        let pending: i64 = sqlx::query_scalar(
            "SELECT reviewed_at IS NULL FROM repository_scenarios
            WHERE repo_id = ? AND org_id = ? AND id = ? FOR UPDATE",
        )
        .bind(scope.id())
        .bind(scope.tenant())
        .bind(&summary.id)
        .fetch_one(&mut *tx)
        .await?;
        if pending == 0 {
            return Err(Error::conflict("Proposal already reviewed"));
        }
        let version = if input.approve {
            let version = next_version(
                head,
                summary.base,
                pending == 1,
                scope.user,
                summary.change()?,
                &checks,
            )
            .ok_or_else(|| {
                if head != summary.base {
                    stale()
                } else {
                    Error::conflict(
                        "Every constraint must pass before approval",
                    )
                }
            })?;
            Some(version)
        } else {
            None
        };
        let result = sqlx::query("UPDATE repository_scenarios
            SET version = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP(6), review_note = ?
            WHERE repo_id = ? AND org_id = ? AND id = ? AND reviewed_at IS NULL")
            .bind(version).bind(&scope.actor).bind(input.note)
            .bind(scope.id()).bind(scope.tenant()).bind(&summary.id)
            .execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(Error::conflict("Proposal already reviewed"));
        }
        tx.commit().await?;
        self.get(scope, &summary.id).await
    }
}

fn stale() -> Error {
    Error::conflict("The base has changed. Create a new proposal from the current revision.")
}

/// Lock an existing parent even when the model has no revisions yet.
/// All writers acquire locks in this order. The unique version index
/// provides a second guard against concurrent admission.
async fn locked_head(
    tx: &mut sqlx::Transaction<'_, MySql>,
    scope: &Scope,
    model: &str,
) -> Result<u64> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM repos WHERE id = ? AND org_id = ? FOR UPDATE",
    )
    .bind(scope.id())
    .bind(scope.tenant())
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| Error::not_found("Repository not found"))?;
    Ok(sqlx::query_scalar("SELECT version FROM repository_scenarios
        WHERE repo_id = ? AND org_id = ? AND model = ? AND version IS NOT NULL
        ORDER BY version DESC LIMIT 1 FOR UPDATE")
        .bind(scope.id()).bind(scope.tenant()).bind(model)
        .fetch_optional(&mut **tx).await?.unwrap_or(0))
}
