//! A model is a small DAG. The evaluator is shared by preview, proposal and
//! approval, and only reads the evidence pinned in the revision.
use database_manager::domain::{
    ComputedValue, FormulaExpr, TypeDecimal, TypeFormula,
};
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use utoipa::ToSchema;
use verified_scenario::{passes, satisfied, Check, Comparison};

pub type Values = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub data_id: String,
    pub property_id: String,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum InputKind {
    Variable,
    Constant,
    Source,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioInput {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub unit: String,
    pub kind: InputKind,
    #[serde(default)]
    pub integer: bool,
    pub minimum: Option<String>,
    pub maximum: Option<String>,
    pub source: Option<Source>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Calculation {
    pub key: String,
    pub label: String,
    #[serde(default)]
    pub unit: String,
    /// Library formula AST. Property nodes address a key in this model.
    #[schema(value_type = Object)]
    pub expression: FormulaExpr,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Operator {
    Lte,
    Gte,
    Eq,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Constraint {
    pub label: String,
    pub metric: String,
    pub operator: Operator,
    pub limit: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioPolicy {
    pub name: String,
    pub inputs: Vec<ScenarioInput>,
    pub formulas: Vec<Calculation>,
    pub constraints: Vec<Constraint>,
    /// Additional repository records to pin as evidence in every plan.
    #[serde(default)]
    pub record_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub actual: Option<String>,
    pub passed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Evaluation {
    pub values: Values,
    pub dependencies: BTreeMap<String, BTreeSet<String>>,
    pub errors: Values,
    pub findings: Vec<Finding>,
    pub passed: bool,
}

pub fn valid_text(text: &str, limit: usize) -> Result<()> {
    if text.trim().is_empty()
        || text.chars().count() > limit
        || text.contains('\0')
    {
        return Err(Error::invalid(format!(
            "Expected 1 to {limit} characters"
        )));
    }
    Ok(())
}

pub fn valid_key(key: &str) -> Result<()> {
    if key.len() > 64
        || !key.starts_with(|c: char| c.is_ascii_alphabetic())
        || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        || matches!(
            key,
            "constructor" | "prototype" | "toString" | "valueOf"
        )
    {
        return Err(Error::invalid("Use a key of up to 64 letters, digits or underscores starting with a letter"));
    }
    Ok(())
}

impl ScenarioPolicy {
    pub fn is_collection(&self) -> bool {
        self.inputs.is_empty()
            && self.formulas.is_empty()
            && self.constraints.is_empty()
    }

    pub fn sources(&self) -> Result<BTreeSet<String>> {
        valid_text(&self.name, 140)?;
        if self.inputs.len() > 128
            || self.formulas.len() > 64
            || self.constraints.len() > 64
            || self.record_ids.len() > 32
        {
            return Err(Error::invalid("Model exceeds size limits"));
        }
        let mut ids: BTreeSet<String> =
            self.record_ids.iter().cloned().collect();
        if ids.len() != self.record_ids.len() {
            return Err(Error::invalid("Repeated record ID"));
        }
        for input in &self.inputs {
            match (&input.kind, &input.source) {
                (InputKind::Source, Some(source)) => {
                    valid_text(&source.property_id, 64)?;
                    ids.insert(source.data_id.clone());
                }
                (InputKind::Constant | InputKind::Variable, None) => {}
                _ => {
                    return Err(Error::invalid(
                        "Expected a source only for record-backed inputs",
                    ))
                }
            }
        }
        if ids.len() > 32 || (self.is_collection() && ids.is_empty()) {
            return Err(Error::invalid(
                "Select between 1 and 32 records for a collection",
            ));
        }
        for id in &ids {
            valid_text(id, 64)?;
        }
        if !self.is_collection()
            && (self.inputs.is_empty() || self.constraints.is_empty())
        {
            return Err(Error::invalid("Add an input and a constraint"));
        }
        Ok(ids)
    }

    pub fn override_variables(
        &self,
        values: &mut Values,
        changes: Values,
    ) -> Result<()> {
        if self.is_collection() {
            return Err(Error::invalid(
                "Record collections cannot accept plans",
            ));
        }
        for (key, value) in changes {
            if !self
                .inputs
                .iter()
                .any(|i| i.key == key && i.kind == InputKind::Variable)
            {
                return Err(Error::invalid(format!(
                    "Not a variable: {key}"
                )));
            }
            values.insert(key, value);
        }
        Ok(())
    }
}

// At most 16 integer + 12 fractional digits. Scaling never rounds, and
// fits in i128. Check the multiplication even if the default changes.
fn fixed(value: &str) -> Result<i128> {
    let config = TypeDecimal::default();
    let d = config.parse(value)?;
    d.mantissa()
        .checked_mul(10_i128.pow(config.scale - d.scale()))
        .ok_or_else(|| Error::invalid("Decimal out of range"))
}

fn unique(
    keys: &mut BTreeSet<String>,
    key: &str,
    label: &str,
    unit: &str,
) -> Result<()> {
    valid_key(key)?;
    valid_text(label, 140)?;
    if !keys.insert(key.to_owned()) || unit.chars().count() > 32 {
        return Err(Error::invalid(format!(
            "Duplicate key or invalid unit: {key}"
        )));
    }
    Ok(())
}

pub fn evaluate(
    policy: &ScenarioPolicy,
    inputs: &Values,
) -> Result<(Evaluation, Vec<Check>)> {
    policy.sources()?;
    if inputs.len() != policy.inputs.len() {
        return Err(Error::invalid(
            "Expected exactly one value for each input",
        ));
    }
    let mut keys = BTreeSet::new();
    let mut values = Values::new();
    let mut errors = Values::new();
    let mut dependencies = BTreeMap::new();
    let config = TypeDecimal::default();
    for input in &policy.inputs {
        let key = &input.key;
        unique(&mut keys, key, &input.label, &input.unit)?;
        let value = inputs.get(key).ok_or_else(|| {
            Error::invalid(format!("Missing input: {key}"))
        })?;
        let decimal = config.parse(value)?;
        let min = input
            .minimum
            .as_deref()
            .map(|v| config.parse(v))
            .transpose()?;
        let max = input
            .maximum
            .as_deref()
            .map(|v| config.parse(v))
            .transpose()?;
        if (input.integer && !decimal.fract().is_zero())
            || min.is_some_and(|v| decimal < v)
            || max.is_some_and(|v| decimal > v)
        {
            return Err(Error::invalid(format!(
                "Input outside its domain: {key}"
            )));
        }
        values.insert(key.clone(), decimal.normalize().to_string());
    }
    for calc in &policy.formulas {
        unique(&mut keys, &calc.key, &calc.label, &calc.unit)?;
        dependencies
            .insert(calc.key.clone(), calc.expression.dependencies()?);
    }
    let mut todo: Vec<_> = policy.formulas.iter().collect();
    while !todo.is_empty() {
        let count = todo.len();
        todo.retain(|calc| {
            if !dependencies[&calc.key]
                .iter()
                .all(|k| values.contains_key(k) || errors.contains_key(k))
            {
                return true;
            }
            let formula = TypeFormula {
                expression: calc.expression.clone(),
                decimal: config.clone(),
            };
            match formula.evaluate(|key| match values.get(key) {
                Some(v) => ComputedValue::Ready { value: v.clone() },
                None => ComputedValue::Error {
                    code: "dependency".into(),
                },
            }) {
                ComputedValue::Ready { value } => {
                    values.insert(calc.key.clone(), value);
                }
                ComputedValue::Error { code } => {
                    errors.insert(calc.key.clone(), code);
                }
                _ => {
                    errors.insert(calc.key.clone(), "missing".into());
                }
            };
            false
        });
        if todo.len() == count {
            return Err(Error::invalid(format!(
                "Cycle or unknown reference in {}",
                todo[0].key
            )));
        }
    }
    let mut checks = Vec::new();
    let mut findings = Vec::new();
    for rule in &policy.constraints {
        valid_text(&rule.label, 140)?;
        if !keys.contains(&rule.metric) {
            return Err(Error::invalid(format!(
                "Unknown metric: {}",
                rule.metric
            )));
        }
        let actual = values.get(&rule.metric).cloned();
        let check = Check {
            actual: actual.as_deref().map(fixed).transpose()?,
            comparison: match rule.operator {
                Operator::Lte => Comparison::Maximum,
                Operator::Gte => Comparison::Minimum,
                Operator::Eq => Comparison::Equal,
            },
            limit: fixed(&rule.limit)?,
        };
        findings.push(Finding {
            actual,
            passed: satisfied(&check),
        });
        checks.push(check);
    }
    // An uncomputed metric also blocks approval when no constraint
    // references it directly.
    if !errors.is_empty() {
        checks.push(Check {
            actual: None,
            comparison: Comparison::Equal,
            limit: 0,
        });
    }
    let passed = passes(&checks);
    Ok((
        Evaluation {
            values,
            errors,
            dependencies,
            findings,
            passed,
        },
        checks,
    ))
}
