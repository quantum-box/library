//! A counterfactual is rooted in a plan that did not enter the approved
//! history. Children carry a complete set of choices, never a new policy.
//! Reading one does not require replaying or trusting a chain of patches.
use super::*;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewScenarioBranch {
    pub parent_id: Option<String>,
    /// Revision whose frozen rules and units apply to this choice.
    pub fork_version: u64,
    pub title: String,
    pub values: Values,
}

#[derive(Debug, Serialize, Deserialize, ToSchema)]
pub struct BranchVariable {
    pub value: String,
    pub unit: String,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioBranch {
    pub sequence_id: u64,
    pub id: String,
    pub parent_id: Option<String>,
    pub fork_version: u64,
    pub title: String,
    #[sqlx(json)]
    pub variables: std::collections::BTreeMap<String, BranchVariable>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Default, Deserialize, utoipa::IntoParams)]
#[serde(deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct BranchPage {
    pub after: Option<u64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ScenarioBranches {
    pub items: Vec<ScenarioBranch>,
    pub next: Option<u64>,
}

const SELECT_BRANCH: &str =
    "SELECT sequence_id, id, parent_id, fork_version, title, variables, created_by, created_at
     FROM repository_scenario_branches WHERE origin_seq = ?";

impl Store {
    // Only a rejection or an already superseded base makes the decision
    // final. Both conditions are monotone, even with concurrent reviews.
    async fn branch_origin(
        &self,
        scope: &Scope,
        id: &str,
    ) -> Result<ScenarioSummary> {
        let origin = scenario_rows(scope, false)
            .push(" AND id = ")
            .push_bind(id)
            .build_query_as::<ScenarioSummary>()
            .fetch_optional(self.pool.as_ref())
            .await?
            .ok_or_else(|| Error::not_found("Scenario not found"))?;
        if origin.kind != "plan" || origin.version.is_some() {
            return Err(Error::invalid("Expected an unadopted plan"));
        }
        if origin.reviewed_at.is_none() {
            // The origin could have been approved between reads. Only a
            // *different* winner of this exact slot proves it was passed over.
            let next = origin
                .base
                .checked_add(1)
                .ok_or_else(|| Error::invalid("Version overflow"))?;
            let winner = self
                .list(
                    scope,
                    History {
                        model: Some(origin.model.clone()),
                        version: Some(next),
                        ..Default::default()
                    },
                )
                .await?;
            if winner.items.first().is_none_or(|row| row.id == origin.id) {
                return Err(Error::conflict("This proposal is still open"));
            }
        }
        Ok(origin)
    }

    pub async fn list_branches(
        &self,
        scope: &Scope,
        origin_id: &str,
        page: BranchPage,
    ) -> Result<ScenarioBranches> {
        let origin = self.branch_origin(scope, origin_id).await?;
        // Parents precede children, including across page boundaries.
        let mut items = sqlx::query_as::<_, ScenarioBranch>(&format!(
            "{SELECT_BRANCH} AND sequence_id > ? ORDER BY sequence_id ASC LIMIT ?"
        ))
        .bind(origin.sequence_id)
        .bind(page.after.unwrap_or(0))
        .bind((PAGE + 1) as u64)
        .fetch_all(self.pool.as_ref())
        .await?;
        let next =
            (items.len() > PAGE).then(|| items[PAGE - 1].sequence_id);
        items.truncate(PAGE);
        Ok(ScenarioBranches { items, next })
    }

    pub async fn create_branch(
        &self,
        scope: &Scope,
        origin_id: &str,
        input: NewScenarioBranch,
    ) -> Result<ScenarioBranch> {
        valid_text(&input.title, 140)?;
        let origin = self.branch_origin(scope, origin_id).await?;
        let earliest = if let Some(parent) = &input.parent_id {
            valid_text(parent, 36)?;
            sqlx::query_scalar::<_, u64>(
                "SELECT fork_version FROM repository_scenario_branches
                 WHERE origin_seq = ? AND id = ? AND CAST(id AS BINARY) = CAST(? AS BINARY)"
            )
            .bind(origin.sequence_id)
            .bind(parent)
            .bind(parent)
            .fetch_optional(self.pool.as_ref())
            .await?
            .ok_or_else(|| Error::not_found("Parent branch not found"))?
        } else {
            origin.base
        };
        if input.fork_version < earliest {
            return Err(Error::invalid("Cannot branch before the parent"));
        }
        let base =
            self.base(scope, &origin.model, input.fork_version).await?;
        let n = base
            .snapshot
            .policy
            .inputs
            .iter()
            .filter(|i| i.kind == InputKind::Variable)
            .count();
        if n == 0 || n != input.values.len() {
            return Err(Error::invalid(
                "Choose a value for every variable",
            ));
        }
        // Reject unknown keys, constants, out-of-domain inputs and invalid
        // decimal values. A failing constraint remains useful for comparison.
        let snapshot = base.snapshot.branch(input.values)?;
        let variables: std::collections::BTreeMap<_, _> = snapshot
            .policy
            .inputs
            .iter()
            .filter(|i| i.kind == InputKind::Variable)
            .map(|i| {
                (
                    &i.key,
                    BranchVariable {
                        value: snapshot.inputs[&i.key].clone(),
                        unit: i.unit.clone(),
                    },
                )
            })
            .collect();
        let inserted = sqlx::query(
            "INSERT INTO repository_scenario_branches
             (id, origin_seq, parent_id, fork_version, title, variables, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(origin.sequence_id)
        .bind(input.parent_id)
        .bind(input.fork_version)
        .bind(input.title)
        .bind(sqlx::types::Json(&variables))
        .bind(&scope.actor)
        .execute(self.pool.as_ref())
        .await?;
        Ok(sqlx::query_as::<_, ScenarioBranch>(&format!(
            "{SELECT_BRANCH} AND sequence_id = ?"
        ))
        .bind(origin.sequence_id)
        .bind(inserted.last_insert_id())
        .fetch_one(self.pool.as_ref())
        .await?)
    }
}
