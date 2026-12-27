//! A repository view is evaluated before pagination. Cached indexes are
//! tenant-scoped; the clock, authenticated identity and permissions are not
//! cached with them.
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use chrono::{Datelike, Days, FixedOffset, NaiveDate};
use database_manager::domain::{
    Data, Property, PropertyDataValue as Value, PropertyId, PropertyType,
    SelectItem,
};
use database_manager::usecase::FindAllPropertiesInputData;
use value_object::{OffsetPaginator, TenantId};

use icu_collator::{
    options::{CollatorOptions, Strength},
    preferences::CollationNumericOrdering,
    CollatorBorrowed, CollatorPreferences,
};

use super::index::value_of;
use super::DataSearch;
use crate::domain::{repository_view::ViewCondition, Repo};
use crate::usecase::{
    computed_properties::readable_database_repo, ViewDataListInputData,
};

#[derive(Debug, Default)]
pub struct ListView {
    pub conditions: Vec<ViewCondition>,
    pub match_any: bool,
    pub search: String,
    /// Leave record bodies out of the search. Reading every body of a large
    /// repository exhausts the Lambda's memory.
    pub search_properties_only: bool,
    pub order_by: String,
    pub locale: String,
    pub descending: bool,
    /// Local offset east of UTC. Do not put a reader's date in a saved view.
    pub offset_minutes: i32,
    /// IDs ordered by display name in the reader's directory. No names or
    /// mail addresses are stored with the view or the listing index.
    pub member_order: Vec<String>,
    pub member_matches: Vec<String>,
}

pub(super) type ResolvedConditions = Vec<Vec<String>>;

pub struct ListedRows {
    pub items: Vec<Data>,
    pub paginator: OffsetPaginator,
    pub resolved: Vec<Vec<String>>,
}

fn projected(kind: &PropertyType) -> bool {
    !matches!(
        kind,
        PropertyType::Html
            | PropertyType::RichText
            | PropertyType::Markdown
            | PropertyType::Formula(_)
            | PropertyType::Rollup(_)
    )
}

pub(super) fn view_columns(
    properties: &[Property],
    search: bool,
) -> Vec<PropertyId> {
    properties
        .iter()
        .filter(|p| {
            projected(p.property_type())
                || (search
                    && matches!(
                        p.property_type(),
                        PropertyType::RichText
                            | PropertyType::Markdown
                            | PropertyType::Html
                    ))
        })
        .map(|p| p.id().clone())
        .collect()
}

impl ListView {
    pub(super) fn validate(&self) -> errors::Result<()> {
        ViewCondition::validate_all(&self.conditions)?;
        if self.search.len() > 2048
            || self.order_by.len() > 150
            || self.locale.len() > 64
            || !(-840..=840).contains(&self.offset_minutes)
            || self.member_order.len() + self.member_matches.len() > 5000
            || self
                .member_order
                .iter()
                .chain(&self.member_matches)
                .any(|s| s.len() > 128)
        {
            return Err(errors::Error::invalid("Invalid listing options"));
        }
        Ok(())
    }

    /// Same rules as Intl.Collator(locale, { sensitivity: 'base', numeric: true }).
    /// Build once per listing, never once per comparison or cached per tenant.
    pub(super) fn collator(
        &self,
    ) -> errors::Result<CollatorBorrowed<'static>> {
        let locale = if self.locale.is_empty() {
            "en"
        } else {
            &self.locale
        };
        let mut prefs = CollatorPreferences::from(
            locale.parse::<icu_locale_core::Locale>().map_err(|_| {
                errors::Error::invalid("Invalid listing locale")
            })?,
        );
        prefs.numeric_ordering = Some(CollationNumericOrdering::True);
        let mut options = CollatorOptions::default();
        options.strength = Some(Strength::Primary);
        CollatorBorrowed::try_new(prefs, options).map_err(|_| {
            errors::Error::invalid("Unsupported listing locale")
        })
    }

    /// An empty search only needs the tested and sorted properties.
    /// Never include member IDs, option values, text, or dates in a cache key.
    pub(super) fn projection(
        &self,
        filters: &[super::ListOptionFilter],
    ) -> Vec<PropertyId> {
        let mut ids = filters
            .iter()
            .map(|rule| rule.property_id.as_str())
            .chain(
                self.conditions
                    .iter()
                    .map(|rule| rule.property_id.as_str()),
            )
            .chain(self.order_by.strip_prefix("property:"))
            .filter_map(|id| id.parse::<PropertyId>().ok())
            .collect::<Vec<_>>();
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub(super) fn sort_property<'a>(
        &self,
        properties: &'a [Property],
    ) -> errors::Result<Option<&'a Property>> {
        if matches!(
            self.order_by.as_str(),
            "" | "name" | "updatedAt" | "createdAt"
        ) {
            return Ok(None);
        }
        let prop = self.order_by.strip_prefix("property:").and_then(|id| {
            properties.iter().find(|p| {
                p.id().as_str() == id && projected(p.property_type())
            })
        });
        prop.map(Some).ok_or_else(|| {
            errors::Error::invalid("Unknown or unsupported sort property")
        })
    }

    fn offset(&self) -> errors::Result<FixedOffset> {
        FixedOffset::east_opt(self.offset_minutes.saturating_mul(60))
            .ok_or_else(|| errors::Error::invalid("Invalid date offset"))
    }
}

fn day(value: &str, offset: FixedOffset) -> Option<NaiveDate> {
    if value.len() == 10 {
        NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()
    } else {
        chrono::DateTime::parse_from_rfc3339(value)
            .ok()
            .map(|v| v.with_timezone(&offset).date_naive())
    }
}

fn period_ids(
    rows: &[Data],
    start: &PropertyId,
    end: &PropertyId,
    next: bool,
    today: NaiveDate,
    offset: FixedOffset,
) -> Vec<String> {
    let mut ids = Vec::new();
    let mut upcoming = None;
    for row in rows {
        let field = |id| match value_of(row, id) {
            Some(Value::Date(d)) => day(d, offset),
            _ => None,
        };
        let (Some(from), Some(to)) = (field(start), field(end)) else {
            continue;
        };
        if from > to {
            continue;
        }
        if next {
            if from <= today || upcoming.is_some_and(|first| from > first) {
                continue;
            }
            if upcoming != Some(from) {
                ids.clear();
                upcoming = Some(from);
            }
        } else if today < from || today > to {
            continue;
        }
        ids.push(row.id().to_string());
    }
    ids.sort_unstable();
    ids
}

impl DataSearch {
    pub(super) async fn resolve_conditions(
        &self,
        tenant: &TenantId,
        repo: &Repo,
        input: &ViewDataListInputData<'_>,
        view: &ListView,
    ) -> errors::Result<ResolvedConditions> {
        let mut resolved = Vec::with_capacity(view.conditions.len());
        let offset = view.offset()?;
        let today = chrono::Utc::now().with_timezone(&offset).date_naive();
        let mut source = None;
        for c in &view.conditions {
            let values = if c.op == "me" {
                if input.executor.is_none() {
                    vec![]
                } else {
                    vec![input.executor.get_id().to_string()]
                }
            } else if c.is_period() {
                // The caller cannot supply a target database. Resolve it from
                // the actual Relation and authorize before reading its schema.
                if source.is_none() {
                    source = Some(
                        self.database
                            .find_all_properties()
                            .execute(FindAllPropertiesInputData {
                                tenant_id: tenant.clone(),
                                database_id: repo
                                    .first_database_id()?
                                    .clone(),
                            })
                            .await?,
                    );
                }
                let error = || {
                    errors::Error::not_found(
                        "Related date range unavailable",
                    )
                };
                let Some(PropertyType::Relation(r)) = source
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .find(|p| p.id().as_str() == c.property_id)
                    .map(|p| p.property_type())
                else {
                    return Err(error());
                };
                let db = &r.database_id;
                readable_database_repo(
                    self.get_repo_by_username.as_ref(),
                    self.auth_app.as_ref(),
                    input.executor,
                    input.multi_tenancy,
                    tenant,
                    db,
                )
                .await
                .ok_or_else(error)?;
                let fields = self
                    .database
                    .find_all_properties()
                    .execute(FindAllPropertiesInputData {
                        tenant_id: tenant.clone(),
                        database_id: db.clone(),
                    })
                    .await?;
                let date_prop = |key: Option<&str>| {
                    fields
                        .iter()
                        .find(|p| {
                            Some(p.id().as_str()) == key
                                && matches!(
                                    p.property_type(),
                                    PropertyType::Date(_)
                                )
                        })
                        .map(|p| p.id().clone())
                        .ok_or_else(error)
                };
                let start = date_prop(c.start_id.as_deref())?;
                let end = date_prop(c.end_id.as_deref())?;
                let mut columns = vec![start.clone(), end.clone()];
                columns.dedup();
                let rows = self
                    .database
                    .data_snapshot()
                    .load_columns(tenant, db, &columns)
                    .await?;
                period_ids(
                    &rows,
                    &start,
                    &end,
                    c.op == "nextPeriod",
                    today,
                    offset,
                )
            } else if matches!(
                c.op.as_str(),
                "today" | "thisWeek" | "nextWeek" | "overdue"
            ) {
                date_bounds(&c.op, today)
            } else {
                c.values.clone()
            };
            resolved.push(values);
        }
        Ok(resolved)
    }
}

fn date_bounds(op: &str, today: NaiveDate) -> Vec<String> {
    if matches!(op, "thisWeek" | "nextWeek") {
        let monday = today
            - Days::new(today.weekday().num_days_from_monday().into());
        let start = if op == "nextWeek" {
            monday + Days::new(7)
        } else {
            monday
        };
        vec![start.to_string(), (start + Days::new(6)).to_string()]
    } else {
        vec![today.to_string()]
    }
}

pub(super) struct Condition<'a> {
    id: Option<&'a PropertyId>,
    op: &'a str,
    accepted: HashSet<&'a str>,
    bounds: Option<(NaiveDate, NaiveDate)>,
    offset: FixedOffset,
}

pub(super) fn compiled_conditions<'a>(
    properties: &'a [Property],
    view: &'a ListView,
    resolved: &'a ResolvedConditions,
) -> errors::Result<Vec<Condition<'a>>> {
    if view.conditions.len() != resolved.len() {
        return Err(errors::Error::invalid("Unresolved conditions"));
    }
    let offset = view.offset()?;
    Ok(view
        .conditions
        .iter()
        .zip(resolved)
        .map(|(c, values)| {
            let id = properties
                .iter()
                .find(|p| {
                    p.id().as_str() == c.property_id
                        && match c.op.as_str() {
                            "me" => matches!(
                                p.property_type(),
                                PropertyType::Member
                            ),
                            "currentPeriod" | "nextPeriod" => matches!(
                                p.property_type(),
                                PropertyType::Relation(_)
                            ),
                            "today" | "overdue" | "thisWeek"
                            | "nextWeek" => matches!(
                                p.property_type(),
                                PropertyType::Date(_)
                            ),
                            "is" | "isNot" => match p.property_type() {
                                PropertyType::Select(s) => {
                                    values.iter().all(|v| {
                                        s.items
                                            .iter()
                                            .any(|o| o.id().as_str() == v)
                                    })
                                }
                                PropertyType::MultiSelect(s) => {
                                    values.iter().all(|v| {
                                        s.items
                                            .iter()
                                            .any(|o| o.id().as_str() == v)
                                    })
                                }
                                PropertyType::Boolean => {
                                    values.iter().all(|s| {
                                        matches!(
                                            s.as_str(),
                                            "true" | "false"
                                        )
                                    })
                                }
                                PropertyType::Member
                                | PropertyType::Relation(_) => true,
                                _ => false,
                            },
                            "empty" | "notEmpty" => {
                                projected(p.property_type())
                            }
                            _ => false,
                        }
                })
                .map(|p| p.id());
            let bounds = if matches!(
                c.op.as_str(),
                "today" | "overdue" | "thisWeek" | "nextWeek"
            ) {
                values.first().zip(values.last()).and_then(|(l, r)| {
                    Some((day(l, offset)?, day(r, offset)?))
                })
            } else {
                None
            };
            Condition {
                id,
                op: &c.op,
                accepted: values.iter().map(String::as_str).collect(),
                bounds,
                offset,
            }
        })
        .collect())
}

impl Condition<'_> {
    pub(super) fn matches(&self, row: &Data) -> bool {
        // In particular a missing property must not turn an exclusion
        // into a match for the entire repository.
        let Some(id) = self.id else { return false };
        let value = value_of(row, id);
        if matches!(self.op, "empty" | "notEmpty") {
            let empty = match value {
                None => true,
                Some(Value::Relation(_, ids)) => ids.is_empty(),
                Some(Value::MultiSelect(ids)) => ids.is_empty(),
                Some(Value::String(v)) => v.trim().is_empty(),
                _ => false,
            };
            return empty == (self.op == "empty");
        }
        if let Some((start, end)) = self.bounds {
            let Some(Value::Date(value)) = value else {
                return false;
            };
            return day(value, self.offset).is_some_and(|d| {
                if self.op == "overdue" {
                    d < start
                } else {
                    start <= d && d <= end
                }
            });
        }
        let includes = match value {
            Some(Value::Relation(_, ids)) => {
                ids.iter().any(|v| self.accepted.contains(v.as_str()))
            }
            Some(Value::MultiSelect(ids)) => {
                ids.iter().any(|v| self.accepted.contains(v.as_str()))
            }
            Some(Value::Select(v)) => self.accepted.contains(v.as_str()),
            Some(Value::Member(v)) => self.accepted.contains(v.as_str()),
            Some(Value::Boolean(b)) => {
                self.accepted.contains(if *b { "true" } else { "false" })
            }
            _ => false,
        };
        includes != (self.op == "isNot")
    }
}

fn option_name<'a>(items: &'a [SelectItem], id: &'a str) -> &'a str {
    items
        .iter()
        .find(|v| v.id().as_str() == id)
        .map(|v| v.name().as_str())
        .unwrap_or(id)
}

/// Date-only values denote midnight in the reader's calendar. Normalize
/// that midnight and explicit timestamps to the same UTC timeline before
/// choosing page boundaries. Sorting by formatted text mixes time zones.
fn sort_time(
    value: &str,
    offset_minutes: i32,
) -> Option<chrono::NaiveDateTime> {
    if value.len() == 10 {
        NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .ok()?
            .and_hms_opt(0, 0, 0)?
            .checked_sub_signed(chrono::TimeDelta::minutes(i64::from(
                offset_minutes,
            )))
    } else {
        chrono::DateTime::parse_from_rfc3339(value)
            .ok()
            .map(|t| t.naive_utc())
    }
}

fn compare_value(
    a: &Value,
    b: &Value,
    property: &Property,
    options: &HashMap<PropertyId, Vec<SelectItem>>,
    view: &ListView,
    collator: &CollatorBorrowed<'_>,
) -> Ordering {
    let kind = property.property_type();
    let items = options
        .get(property.id())
        .map(Vec::as_slice)
        .unwrap_or_default();
    match (a, b) {
        (Value::String(a), Value::String(b))
        | (Value::Id(a), Value::Id(b)) => collator.compare(a, b),
        (Value::Date(a), Value::Date(b)) => {
            sort_time(a, view.offset_minutes)
                .cmp(&sort_time(b, view.offset_minutes))
        }
        (Value::Image(a), Value::Image(b)) => a.cmp(b),
        (Value::Boolean(a), Value::Boolean(b)) => a.cmp(b),
        (Value::Select(a), Value::Select(b)) => {
            // Select order is part of the schema (e.g. priorities).
            let rank = |id: &str| {
                items
                    .iter()
                    .position(|item| item.id().as_str() == id)
                    .unwrap_or(usize::MAX)
            };
            rank(a.as_str()).cmp(&rank(b.as_str()))
        }
        (Value::MultiSelect(a), Value::MultiSelect(b)) => a
            .iter()
            .zip(b)
            .map(|(a, b)| {
                collator.compare(
                    option_name(items, a.as_str()),
                    option_name(items, b.as_str()),
                )
            })
            .find(|order| *order != Ordering::Equal)
            .unwrap_or_else(|| a.len().cmp(&b.len())),
        (Value::Relation(_, a), Value::Relation(_, b)) => a.cmp(b),
        (Value::Member(a), Value::Member(b)) => {
            let rank = |v: &str| {
                view.member_order
                    .iter()
                    .position(|id| id == v)
                    .unwrap_or(usize::MAX)
            };
            rank(a.as_str())
                .cmp(&rank(b.as_str()))
                .then_with(|| a.as_str().cmp(b.as_str()))
        }
        (Value::Location(a), Value::Location(b)) => a
            .latitude()
            .total_cmp(&b.latitude())
            .then_with(|| a.longitude().total_cmp(&b.longitude())),
        _ => kind
            .handler()
            .compare(kind, a, b)
            .unwrap_or(Ordering::Equal),
    }
}

pub(super) fn compare_rows(
    a: &Data,
    b: &Data,
    view: &ListView,
    property: Option<&Property>,
    options: &HashMap<PropertyId, Vec<SelectItem>>,
    collator: &CollatorBorrowed<'_>,
) -> Ordering {
    let direction = |order: Ordering| {
        if view.descending {
            order.reverse()
        } else {
            order
        }
    };
    let order = if let Some(field) = property {
        match (value_of(a, field.id()), value_of(b, field.id())) {
            (Some(x), Some(y)) => direction(compare_value(
                x, y, field, options, view, collator,
            )),
            (None, None) => Ordering::Equal,
            (None, _) => Ordering::Greater,
            (_, None) => Ordering::Less,
        }
    } else {
        match view.order_by.as_str() {
            "name" => direction(
                collator.compare(a.name().as_str(), b.name().as_str()),
            ),
            "updatedAt" => direction(a.updated_at().cmp(b.updated_at())),
            "createdAt" => direction(a.created_at().cmp(b.created_at())),
            _ => b.created_at().cmp(a.created_at()),
        }
    };
    order.then_with(|| b.id().cmp(a.id()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use database_manager::domain::{DataId, DatabaseId, PropertyData};

    #[test]
    fn listing_order_follows_the_readers_language_and_numeric_text() {
        let de = ListView {
            locale: "de".to_owned(),
            ..Default::default()
        }
        .collator()
        .unwrap();
        let sv = ListView {
            locale: "sv".to_owned(),
            ..Default::default()
        }
        .collator()
        .unwrap();
        assert_eq!(de.compare("Task 2", "Task 10"), Ordering::Less);
        assert_eq!(de.compare("Äpfel", "Zebra"), Ordering::Less);
        assert_eq!(sv.compare("Äpfel", "Zebra"), Ordering::Greater);
        assert_eq!(de.compare("Äpfel", "apfel"), Ordering::Equal);
        assert!(ListView {
            locale: "bad input".to_owned(),
            ..Default::default()
        }
        .collator()
        .is_err());
    }

    #[test]
    fn mixed_date_and_timestamp_order_follows_the_readers_timeline() {
        let at = |v: &str, offset| sort_time(v, offset).unwrap();
        assert!(
            at("2026-01-01", 0) < at("2027-01-01T00:00:00.000000000Z", 0)
        );
        let midnight = at("2026-12-21", 540);
        assert_eq!(midnight, at("2026-12-20T15:00:00Z", 540));
        assert!(midnight > at("2026-12-20T23:59:59.999+09:00", 540));
        assert!(midnight < at("2026-12-21T00:00:00.001+09:00", 540));
        assert_eq!(at("2027-01-01", -240), at("2027-01-01T04:00:00Z", 0));
        assert!(sort_time("invalid", 0).is_none());
    }

    #[test]
    fn dates_use_the_viewers_day_and_monday_to_sunday_weeks() {
        let tokyo = FixedOffset::east_opt(9 * 3600).unwrap();
        let monday = day("2026-12-20T15:00:00Z", tokyo).unwrap();
        assert_eq!(monday.to_string(), "2026-12-21");
        let sunday = day("2026-12-27", tokyo).unwrap();
        assert_eq!(
            date_bounds("thisWeek", sunday),
            ["2026-12-21", "2026-12-27"]
        );
        assert_eq!(
            date_bounds("nextWeek", monday),
            ["2026-12-28", "2027-01-03"]
        );
        assert_eq!(date_bounds("overdue", monday), ["2026-12-21"]);
    }
    #[test]
    fn periods_include_the_last_day_and_the_nearest_upcoming_start() {
        let tokyo = FixedOffset::east_opt(9 * 3600).unwrap();
        let tenant = TenantId::default();
        let database = DatabaseId::default();
        let date = |key: &str, n| {
            Property::new(
                &PropertyId::default(),
                &tenant,
                &database,
                key,
                &PropertyType::Date(Default::default()),
                false,
                n,
            )
        };
        let start = date("from", 1);
        let end = date("to", 2);
        let record = |a: &str, b: &str| {
            Data::new(
                &DataId::default(),
                &tenant,
                &database,
                "period",
                vec![
                    PropertyData::new(&start, a.into()).unwrap(),
                    PropertyData::new(&end, b.into()).unwrap(),
                ],
                Utc::now(),
                Utc::now(),
            )
            .unwrap()
        };
        let current = record("2026-12-10", "2026-12-20");
        let next = record("2026-12-21", "2026-12-27");
        let rows = [
            record("2026-12-28", "2027-01-03"),
            current.clone(),
            next.clone(),
            record("2026-12-21", "2026-12-20"),
        ];
        let at = |value: &str, to_next| {
            period_ids(
                &rows,
                start.id(),
                end.id(),
                to_next,
                day(value, tokyo).unwrap(),
                tokyo,
            )
        };
        assert_eq!(at("2026-12-20", false), [current.id().to_string()]);
        assert_eq!(at("2026-12-20", true), [next.id().to_string()]);
        assert_eq!(at("2026-12-21", false), [next.id().to_string()]);
        assert!(at("2027-01-10", true).is_empty());
    }
}
