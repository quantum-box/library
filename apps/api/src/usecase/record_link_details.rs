//! What a linked record looks like from a list: its status, its parent and
//! what it depends on. Only databases the caller can read are opened.
use super::{
    computed_properties::readable_database_repo,
    record_context::{
        LinkDependency, LinkDetails, LinkRef, LinkStatus, Relations,
    },
    GetRepoByUsernameQuery,
};
use database_manager::{
    domain::{
        Data, DataId, DatabaseId, Property, PropertyDataValue, PropertyType,
    },
    usecase::FindAllPropertiesInputData,
};
use std::collections::{BTreeMap, BTreeSet};
use tachyon_sdk::auth::{AuthApp, ExecutorAction, MultiTenancyAction};
use value_object::TenantId;

const STATUS_NAMES: &[&str] = &["status", "state", "状態", "ステータス"];
const BLOCKED_BY_NAMES: &[&str] =
    &["blocked_by", "blocked by", "ブロック元"];
const BLOCKS_NAMES: &[&str] = &["blocks", "ブロック先"];

/// Loads at most this many records per request.
const CHUNK: usize = 256;

fn named(property: &Property, names: &[&str]) -> bool {
    [property.name(), property.display_name()]
        .iter()
        .any(|own| {
            names
                .iter()
                .any(|name| own.trim().eq_ignore_ascii_case(name))
        })
}

fn referenced(
    data: &Data,
    property: &Property,
) -> Vec<(DatabaseId, DataId)> {
    match data
        .get_property_data(property.id())
        .and_then(|value| value.value())
    {
        Some(PropertyDataValue::Relation(db, ids)) => {
            ids.iter().map(|id| (db.clone(), id.clone())).collect()
        }
        _ => Vec::new(),
    }
}

fn status(data: &Data, property: &Property) -> Option<LinkStatus> {
    let PropertyType::Select(select) = property.property_type() else {
        return None;
    };
    let Some(PropertyDataValue::Select(option)) = data
        .get_property_data(property.id())
        .and_then(|value| value.value())
    else {
        return None;
    };
    let (index, item) = select
        .items
        .iter()
        .enumerate()
        .find(|(_, item)| item.id() == option)?;
    Some(LinkStatus {
        key: item.key().to_string(),
        name: item.name().to_string(),
        index,
    })
}

/// What one source record refers to, before the names are resolved.
struct Pending {
    status: Option<LinkStatus>,
    parent: Vec<(DatabaseId, DataId)>,
    blocked_by: Vec<(DatabaseId, DataId)>,
}

pub(super) async fn describe(
    database: &database_manager::App,
    repos: &dyn GetRepoByUsernameQuery,
    auth: &dyn AuthApp,
    actor: (&dyn ExecutorAction, &dyn MultiTenancyAction),
    tenant: &TenantId,
    relations: &mut Relations,
) -> errors::Result<()> {
    // Every database named by a link already passed the read check.
    let mut linked = BTreeMap::<DatabaseId, BTreeSet<DataId>>::new();
    for link in &relations.items {
        linked
            .entry(link.database_id.parse()?)
            .or_default()
            .insert(link.data_id.parse()?);
    }

    let mut definitions = BTreeMap::new();
    let mut pending = BTreeMap::<(DatabaseId, DataId), Pending>::new();
    for (db, ids) in &linked {
        let properties = database
            .find_all_properties()
            .execute(FindAllPropertiesInputData {
                tenant_id: tenant.clone(),
                database_id: db.clone(),
            })
            .await?;
        let status_property = properties.iter().find(|p| {
            matches!(p.property_type(), PropertyType::Select(_))
                && named(p, STATUS_NAMES)
        });
        let parent_property =
            properties.iter().find(|p| p.property_type().is_parent());
        let blocked_property = properties.iter().find(|p| {
            matches!(p.property_type(), PropertyType::Relation(_))
                && named(p, BLOCKED_BY_NAMES)
        });
        let ids = ids.iter().cloned().collect::<Vec<_>>();
        for chunk in ids.chunks(CHUNK) {
            for data in
                database.data_snapshot().load_ids(tenant, db, chunk).await?
            {
                pending.insert(
                    (db.clone(), data.id().clone()),
                    Pending {
                        status: status_property
                            .and_then(|p| status(&data, p)),
                        parent: parent_property
                            .map(|p| referenced(&data, p))
                            .unwrap_or_default(),
                        blocked_by: blocked_property
                            .map(|p| referenced(&data, p))
                            .unwrap_or_default(),
                    },
                );
            }
        }
        definitions.insert(db.clone(), properties);
    }

    let mut targets = BTreeMap::<DatabaseId, BTreeSet<DataId>>::new();
    for record in pending.values() {
        for (db, id) in record.parent.iter().chain(&record.blocked_by) {
            targets.entry(db.clone()).or_default().insert(id.clone());
        }
    }
    let mut names = BTreeMap::<(DatabaseId, DataId), String>::new();
    for (db, ids) in targets {
        if !linked.contains_key(&db)
            && readable_database_repo(
                repos, auth, actor.0, actor.1, tenant, &db,
            )
            .await
            .is_none()
        {
            continue;
        }
        let ids = ids.into_iter().collect::<Vec<_>>();
        for chunk in ids.chunks(CHUNK) {
            for record in database
                .record_context()
                .related_records(tenant, &db, chunk)
                .await?
            {
                names.insert((db.clone(), record.id), record.name);
            }
        }
    }
    let named_refs = |refs: &[(DatabaseId, DataId)]| {
        refs.iter()
            .filter_map(|key| {
                names.get(key).map(|name| LinkRef {
                    data_id: key.1.to_string(),
                    name: name.clone(),
                })
            })
            .collect::<Vec<_>>()
    };

    for link in &mut relations.items {
        let db: DatabaseId = link.database_id.parse()?;
        let dependency = link
            .incoming
            .then(|| {
                definitions
                    .get(&db)?
                    .iter()
                    .find(|p| p.id().as_str() == link.property_id)
            })
            .flatten()
            .and_then(|property| {
                if named(property, BLOCKED_BY_NAMES) {
                    Some(LinkDependency::BlockedBy)
                } else if named(property, BLOCKS_NAMES) {
                    Some(LinkDependency::Blocks)
                } else {
                    None
                }
            });
        let record = pending.get(&(db, link.data_id.parse()?));
        link.details = Some(LinkDetails {
            status: record.and_then(|r| r.status.clone()),
            parent: record
                .and_then(|r| named_refs(&r.parent).into_iter().next()),
            blocked_by: record
                .map(|r| named_refs(&r.blocked_by))
                .unwrap_or_default(),
            dependency,
        });
    }
    Ok(())
}
