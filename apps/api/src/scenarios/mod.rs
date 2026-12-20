//! Immutable, repository-local hypotheses, record collections and decisions.
mod engine;
mod evidence;
mod store;

pub use engine::*;
pub use evidence::Evidence;
pub use store::{
    BranchPage, NewScenarioBranch, ScenarioBranch, ScenarioBranches, Store,
};

use chrono::{DateTime, NaiveDate, Utc};
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use verified_scenario::{Change, Check};

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub policy: ScenarioPolicy,
    pub inputs: Values,
    pub records: Vec<Evidence>,
    pub result: Evaluation,
}

impl Snapshot {
    fn new(
        mut policy: ScenarioPolicy,
        mut inputs: Values,
        records: Vec<Evidence>,
    ) -> Result<Self> {
        evidence::bind_sources(&mut policy, &mut inputs, &records)?;
        let result = evaluate(&policy, &inputs)?.0;
        for (key, value) in &mut inputs {
            value.clone_from(&result.values[key]);
        }
        Ok(Self {
            policy,
            inputs,
            records,
            result,
        })
    }

    fn branch(mut self, changes: Values) -> Result<Self> {
        self.policy.override_variables(&mut self.inputs, changes)?;
        self.result = evaluate(&self.policy, &self.inputs)?.0;
        for (key, value) in &mut self.inputs {
            value.clone_from(&self.result.values[key]);
        }
        Ok(self)
    }

    /// Do not admit a proposal under a different evaluation than the one
    /// seen by the reviewer, even after a formula engine upgrade.
    fn recheck(&self) -> Result<Vec<Check>> {
        let (result, checks) = evaluate(&self.policy, &self.inputs)?;
        if result != self.result {
            return Err(Error::conflict(
                "Evaluation changed. Create a new proposal.",
            ));
        }
        Ok(checks)
    }
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Simulation {
    pub model: String,
    pub base: u64,
    pub values: Values,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Proposal {
    pub model: String,
    pub base: u64,
    pub title: String,
    pub reason: String,
    pub effective_on: NaiveDate,
    pub values: Values,
    /// Omit for a plan. Only a user may submit a new or amended policy.
    pub policy: Option<ScenarioPolicy>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub id: String,
    pub approve: bool,
    pub note: String,
}

#[derive(Debug, Clone, Default, Deserialize, utoipa::IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query, rename_all = "camelCase")]
pub struct History {
    pub model: Option<String>,
    /// Find proposals that pin this record. Used only for paged history.
    pub data_id: Option<String>,
    pub before: Option<u64>,
    pub version: Option<u64>,
    pub as_of: Option<NaiveDate>,
    pub known_at: Option<DateTime<Utc>>,
    pub latest: Option<bool>,
}

#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioSummary {
    pub sequence_id: u64,
    pub id: String,
    pub model: String,
    pub base: u64,
    pub kind: String,
    pub title: String,
    pub reason: String,
    pub effective_on: NaiveDate,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub passed: bool,
    pub version: Option<u64>,
    pub reviewed_by: Option<String>,
    pub reviewed_at: Option<DateTime<Utc>>,
    pub review_note: Option<String>,
}

impl ScenarioSummary {
    fn change(&self) -> Result<Change> {
        match self.kind.as_str() {
            "plan" => Ok(Change::Plan),
            "records" | "policy" => Ok(Change::Policy),
            _ => Err(Error::invalid("Unknown revision kind")),
        }
    }
}

#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Scenario {
    #[sqlx(flatten)]
    pub summary: ScenarioSummary,
    #[sqlx(json)]
    pub snapshot: Snapshot,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioHistory {
    pub items: Vec<ScenarioSummary>,
    pub next: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct Scope {
    repo: crate::domain::Repo,
    actor: String,
    user: bool,
}

impl Scope {
    pub fn new(
        repo: &crate::domain::Repo,
        actor: &dyn tachyon_sdk::auth::ExecutorAction,
        delegated: bool,
    ) -> Self {
        Self {
            repo: repo.clone(),
            actor: actor.get_id().to_owned(),
            user: actor.is_user() && !delegated,
        }
    }
    fn id(&self) -> &str {
        self.repo.id().as_str()
    }
    fn tenant(&self) -> &str {
        self.repo.organization_id().as_str()
    }
}

#[cfg(test)]
mod tests;
