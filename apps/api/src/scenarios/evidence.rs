use std::collections::{BTreeMap, BTreeSet};

use database_manager::{
    domain::{Data, Property, PropertyDataValue},
    usecase::FindAllPropertiesInputData,
};
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{ScenarioPolicy, Values};
use crate::{domain::Repo, usecase::markdown_composer::compose_markdown};

/// A relation is a historical edge. Only explicitly selected records are
/// expanded, and only in the same repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub property: String,
    pub database_id: String,
    pub targets: Vec<String>,
}

/// Retain the original typed cells as well as their readable Markdown
/// projection. In particular, a record can have more than one body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CapturedProperty {
    pub id: String,
    pub name: String,
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub id: String,
    pub database_id: String,
    pub title: String,
    pub record_version: String,
    pub markdown: String,
    #[serde(default)]
    pub fields: Vec<CapturedProperty>,
    pub relations: Vec<Edge>,
    pub numbers: BTreeMap<String, String>,
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub units: BTreeMap<String, String>,
}

impl Evidence {
    fn capture(data: &Data, properties: &[Property]) -> Result<Self> {
        let mut fields = Vec::new();
        let mut numbers = BTreeMap::new();
        let mut labels = BTreeMap::new();
        let mut units = BTreeMap::new();
        let mut relations = Vec::new();
        for cell in data.property_data() {
            let id = cell.property_id().to_string();
            let label = properties
                .iter()
                .find(|p| p.id() == cell.property_id())
                .map_or_else(|| id.clone(), |p| p.name().to_string());
            fields.push(CapturedProperty {
                id: id.clone(),
                name: label.clone(),
                value: serde_json::to_value(cell.value())?,
            });
            let number = match cell.value() {
                Some(PropertyDataValue::Integer(value)) => {
                    value.to_string()
                }
                Some(PropertyDataValue::Decimal(value)) => value.clone(),
                Some(PropertyDataValue::Quantity(value)) => {
                    units.insert(id.clone(), value.unit.clone());
                    value.value.clone()
                }
                Some(PropertyDataValue::Relation(database, targets)) => {
                    relations.push(Edge {
                        property: label,
                        database_id: database.to_string(),
                        targets: targets
                            .iter()
                            .map(ToString::to_string)
                            .collect(),
                    });
                    continue;
                }
                _ => continue,
            };
            labels.insert(id.clone(), label);
            numbers.insert(id, number);
        }
        fields.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(Self {
            id: data.id().to_string(),
            title: data.name().to_string(),
            record_version: data.record_version().to_string(),
            database_id: data.database_id().to_string(),
            markdown: compose_markdown(data, properties),
            fields,
            relations,
            numbers,
            labels,
            units,
        })
    }
}

pub async fn capture(
    database: &database_manager::App,
    repo: &Repo,
    ids: BTreeSet<String>,
) -> Result<Vec<Evidence>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let tenant = repo.organization_id();
    let db = repo.first_database_id()?;
    let requested = ids
        .iter()
        .map(|id| id.parse())
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let reader = database.data_snapshot();
    let before = reader.revision(tenant, db).await?;
    let properties = database
        .find_all_properties()
        .execute(FindAllPropertiesInputData {
            tenant_id: tenant.clone(),
            database_id: db.clone(),
        })
        .await?;
    let mut data = reader.load_ids(tenant, db, &requested).await?;
    if before != reader.revision(tenant, db).await? {
        return Err(Error::conflict(
            "Records changed while capturing. Retry the proposal.",
        ));
    }
    if data
        .iter()
        .any(|d| d.tenant_id() != tenant || d.database_id() != db)
        || ids != data.iter().map(|d| d.id().to_string()).collect()
    {
        return Err(Error::not_found(
            "One or more records were not found in this repository",
        ));
    }
    data.sort_by_key(|d| d.id().to_string());
    data.iter()
        .map(|d| Evidence::capture(d, &properties))
        .collect()
}

/// Clients can name a source, never supply its value.
pub fn bind_sources(
    policy: &mut ScenarioPolicy,
    values: &mut Values,
    records: &[Evidence],
) -> Result<()> {
    for input in &mut policy.inputs {
        if let Some(source) = &input.source {
            let record = records
                .iter()
                .find(|d| d.id == source.data_id)
                .ok_or_else(|| Error::invalid("Missing source record"))?;
            if let Some(unit) = record.units.get(&source.property_id) {
                if !input.unit.is_empty() && input.unit != *unit {
                    return Err(Error::invalid(format!(
                        "Expected source unit {unit} for {}",
                        input.label
                    )));
                }
                input.unit.clone_from(unit);
            }
            let value = record
                .numbers
                .get(&source.property_id)
                .ok_or_else(|| {
                    Error::invalid(format!(
                        "Expected a numeric source for {}",
                        input.label
                    ))
                })?;
            if values.insert(input.key.clone(), value.clone()).is_some() {
                return Err(Error::invalid(
                    "Cannot override a record-backed input",
                ));
            }
        }
    }
    Ok(())
}
