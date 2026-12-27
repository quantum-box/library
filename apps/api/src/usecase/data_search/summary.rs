//! Reverse relation totals. Resolve both repositories with the current
//! reader's credentials before fetching any column definitions or values.
use std::collections::{BTreeMap, HashSet};

use super::{index::value_of, DataSearch};
use crate::usecase::{
    computed_properties::readable_database_repo, ViewDataListInputData,
};
use database_manager::{
    domain::{
        Data, DataId, DatabaseId, Property, PropertyDataValue, PropertyId,
        PropertyType,
    },
    usecase::FindAllPropertiesInputData,
};
use errors::{Error, Result};

pub struct SummarySelection {
    pub database_id: String,
    pub relation_id: String,
    pub group_id: Option<String>,
    pub record_ids: Vec<String>,
}

#[derive(Debug, Default, PartialEq)]
pub struct RecordSummary {
    pub total: u32,
    pub counts: BTreeMap<String, u32>,
}

pub struct IncomingRelation {
    pub database_id: String,
    pub repo: String,
    pub name: String,
    pub relation_id: String,
    pub label: String,
    pub groups: Vec<Property>,
    pub records: BTreeMap<String, RecordSummary>,
}

impl DataSearch {
    pub(super) async fn summarize(
        &self,
        input: &ViewDataListInputData<'_>,
        selection: Option<SummarySelection>,
    ) -> Result<Vec<IncomingRelation>> {
        let (tenant, target) = self
            .readable_repo(
                input.executor,
                input.multi_tenancy,
                &input.org_username,
                &input.repo_username,
            )
            .await?;
        let db = target.first_database_id()?;
        let unavailable = || Error::not_found("Relation unavailable");
        let mut result = Vec::new();
        // Discover incoming schemas only when configuring a view. An
        // existing view resolves one source and reads at most two columns.
        let sources = if let Some(s) = &selection {
            if s.record_ids.len() > 256
                || s.record_ids
                    .iter()
                    .any(|id| id.parse::<DataId>().is_err())
            {
                return Err(Error::invalid("Invalid record selection"));
            }
            vec![s
                .database_id
                .parse::<DatabaseId>()
                .map_err(|_| unavailable())?]
        } else {
            self.database
                .record_context()
                .source_databases(&tenant, db)
                .await?
        };
        for source in sources {
            let Some(repo) = readable_database_repo(
                self.get_repo_by_username.as_ref(),
                self.auth_app.as_ref(),
                input.executor,
                input.multi_tenancy,
                &tenant,
                &source,
            )
            .await
            else {
                continue;
            };
            let fields = self
                .database
                .find_all_properties()
                .execute(FindAllPropertiesInputData {
                    tenant_id: tenant.clone(),
                    database_id: source.clone(),
                })
                .await?;
            let groups: Vec<_> = fields
                .iter()
                .filter(|f| {
                    matches!(f.property_type(), PropertyType::Select(_))
                })
                .cloned()
                .collect();
            for relation in &fields {
                if !matches!(relation.property_type(), PropertyType::Relation(r) if &r.database_id==db)
                    || selection.as_ref().is_some_and(|s| {
                        s.relation_id != relation.id().as_str()
                    })
                {
                    continue;
                }
                let records = if let Some(s) = &selection {
                    let group = s
                        .group_id
                        .as_ref()
                        .map(|id| {
                            groups
                                .iter()
                                .find(|f| f.id().as_str() == id)
                                .map(Property::id)
                                .ok_or_else(unavailable)
                        })
                        .transpose()?;
                    let mut columns = vec![relation.id().clone()];
                    columns.extend(group.cloned());
                    let rows = self
                        .database
                        .data_snapshot()
                        .load_columns(&tenant, &source, &columns)
                        .await?;
                    aggregate(
                        &rows,
                        db,
                        relation.id(),
                        group,
                        &s.record_ids,
                    )
                } else {
                    BTreeMap::new()
                };
                result.push(IncomingRelation {
                    database_id: source.to_string(),
                    repo: repo.username().to_string(),
                    name: repo.name().to_string(),
                    relation_id: relation.id().to_string(),
                    label: relation.display_name().to_string(),
                    groups: groups.clone(),
                    records,
                })
            }
        }
        if selection.is_some() && result.is_empty() {
            return Err(unavailable());
        }
        Ok(result)
    }
}

fn aggregate(
    rows: &[Data],
    target: &DatabaseId,
    relation: &PropertyId,
    group: Option<&PropertyId>,
    record_ids: &[String],
) -> BTreeMap<String, RecordSummary> {
    let mut result: BTreeMap<_, _> = record_ids
        .iter()
        .map(|id| (id.clone(), RecordSummary::default()))
        .collect();
    for row in rows {
        let Some(PropertyDataValue::Relation(db, ids)) =
            value_of(row, relation)
        else {
            continue;
        };
        if db != target {
            continue;
        }
        let option = group.and_then(|id| match value_of(row, id) {
            Some(PropertyDataValue::Select(v)) => Some(v.as_str()),
            _ => None,
        });
        let mut seen = HashSet::new();
        for id in ids {
            if !seen.insert(id) {
                continue;
            }
            let Some(summary) = result.get_mut(id.as_str()) else {
                continue;
            };
            summary.total += 1;
            if let Some(key) = option {
                *summary.counts.entry(key.to_string()).or_default() += 1;
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use database_manager::domain::{
        PropertyData, SelectItem, SelectItemId, TypeRelation, TypeSelect,
    };
    use value_object::TenantId;

    #[test]
    fn incoming_totals_count_records_and_preserve_unassigned() {
        let tenant = TenantId::default();
        let source = DatabaseId::default();
        let target = DatabaseId::default();
        let link = Property::new(
            &PropertyId::default(),
            &tenant,
            &source,
            "group",
            &PropertyType::Relation(TypeRelation::new(target.clone())),
            false,
            0,
        );
        let done = SelectItemId::default();
        let status = Property::new(
            &PropertyId::default(),
            &tenant,
            &source,
            "state",
            &PropertyType::Select(TypeSelect::new(vec![SelectItem::new(
                done.clone(),
                "done".parse().unwrap(),
                "Done".parse().unwrap(),
            )])),
            false,
            1,
        );
        let first = DataId::default().to_string();
        let empty = DataId::default().to_string();
        let other = DataId::default().to_string();
        let record = |id: &str, finished: bool| {
            let mut fields =
                vec![PropertyData::new(&link, id.to_string()).unwrap()];
            if finished {
                fields.push(
                    PropertyData::new(&status, done.to_string()).unwrap(),
                );
            }
            Data::new(
                &DataId::default(),
                &tenant,
                &source,
                "entry",
                fields,
                Utc::now(),
                Utc::now(),
            )
            .unwrap()
        };
        let mut rows =
            (0..130).map(|_| record(&first, true)).collect::<Vec<_>>();
        rows.extend([record(&first, false), record(&other, true)]);
        let requested = [first.clone(), empty.clone()];
        let groups = aggregate(
            &rows,
            &target,
            link.id(),
            Some(status.id()),
            &requested,
        );
        assert_eq!(groups[&first].total, 131);
        assert_eq!(groups[&first].counts[done.as_str()], 130);
        assert_eq!(groups[&empty], RecordSummary::default());
        assert!(!groups.contains_key(&other));
        assert_eq!(
            aggregate(&rows, &source, link.id(), None, &requested)[&first]
                .total,
            0
        );
        assert!(aggregate(&rows, &target, link.id(), None, &requested)
            [&first]
            .counts
            .is_empty());
    }
}
