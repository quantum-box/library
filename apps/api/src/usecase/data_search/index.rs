//! An in-memory view of one Database, shaped for map and listing queries.
//!
//! Built from a full snapshot of the Database and thrown away whenever the
//! Database's revision moves (see `cache.rs`). Every query is a linear scan:
//! at the sizes Library Databases hold today (thousands of records) that
//! takes well under a millisecond, and it lets filters combine freely
//! without a secondary index per Property. ADR-0011 records when that stops
//! being true and what replaces it.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use database_manager::domain::{
    Data, DataId, Property, PropertyDataValue, PropertyId, PropertyType,
    SelectItem,
};
use unicode_normalization::UnicodeNormalization;
use value_object::{OffsetPage, OffsetPaginator};

use super::listing::{
    compare_rows, compiled_conditions, ListView, ResolvedConditions,
};
use super::query::{DataSearchQuery, FilterOp, PropertyFilter, SortOrder};
use super::ListOptionFilter;

type DataTree = HashMap<Option<DataId>, Vec<usize>>;

/// A request-local overlay, never a field of SearchIndex.
pub(super) type ComputedText = HashMap<DataId, String>;

pub(super) fn computed_text(row: &Data) -> String {
    use database_manager::domain::ComputedValue;
    let mut cells = Vec::new();
    for field in row.property_data() {
        if let Some(
            PropertyDataValue::Formula(value)
            | PropertyDataValue::Rollup(value),
        ) = field.value()
        {
            cells.push(match value {
                ComputedValue::Ready { value } => value.clone(),
                ComputedValue::Error { code } => format!("⚠ {code}"),
                ComputedValue::Pending => "…".into(),
                ComputedValue::Null => "—".into(),
            });
        }
    }
    normalize(&cells.join("\u{1f}"))
}

pub(super) struct TreePage<'a> {
    pub rows: Vec<(&'a Data, bool)>,
    pub paginator: OffsetPaginator,
}

/// The Property that marks whether a record is published.
///
/// A Database opts into publication control by defining it. As a Select,
/// only records whose option key is [`PUBLISHED_OPTION_KEY`] are published;
/// as a Boolean, only records set to `true`. A Database without it has no
/// drafts, so every record is published.
pub const PUBLICATION_PROPERTY_KEY: &str = "publication_status";
pub const PUBLISHED_OPTION_KEY: &str = "published";

/// Which records a caller may see.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Visibility {
    /// Readers: records that are published.
    PublishedOnly,
    /// Editors who asked for drafts as well.
    All,
}

#[derive(Debug)]
pub struct SearchIndex {
    properties: Vec<Property>,
    /// Select and MultiSelect options by Property, so filters and text
    /// search can match an option by key or display name.
    options: HashMap<PropertyId, Vec<SelectItem>>,
    records: Vec<IndexedRecord>,
    tree: OnceLock<DataTree>,
}

#[derive(Debug)]
struct IndexedRecord {
    data: Data,
    /// Normalized name and text values, for `q`.
    text: String,
    /// Normalized name, for `sort=name`.
    sort_name: String,
}

#[derive(Debug, Clone)]
pub struct SearchHit<'a> {
    pub data: &'a Data,
    pub distance_meters: Option<f64>,
}

impl SearchIndex {
    pub fn build(data: Vec<Data>, properties: Vec<Property>) -> Self {
        Self::build_index(data, properties, false)
    }

    pub(super) fn build_index(
        data: Vec<Data>,
        properties: Vec<Property>,
        include_scalars: bool,
    ) -> Self {
        let options = properties
            .iter()
            .filter_map(|property| match property.property_type() {
                PropertyType::Select(select) => {
                    Some((property.id().clone(), select.items.clone()))
                }
                PropertyType::MultiSelect(select) => {
                    Some((property.id().clone(), select.items.clone()))
                }
                _ => None,
            })
            .collect::<HashMap<_, _>>();
        let records = data
            .into_iter()
            .map(|data| {
                let sort_name = normalize(&data.name().to_string());
                let text =
                    searchable_text(&data, &options, include_scalars);
                // A listing hydrates the selected page after filtering.
                // Its cache only needs text and the filter/sort columns.
                let data = if include_scalars {
                    data.without_documents()
                } else {
                    data
                };
                IndexedRecord {
                    data,
                    text,
                    sort_name,
                }
            })
            .collect();
        Self {
            properties,
            options,
            records,
            tree: OnceLock::new(),
        }
    }

    pub fn properties(&self) -> &[Property] {
        &self.properties
    }

    /// Evaluate only the lightweight inputs. Limit a batch to a normal
    /// listing page and stay inside the evaluator's 256-reference budget.
    pub(super) fn computation_batches(
        &self,
    ) -> impl Iterator<Item = Vec<Data>> + '_ {
        let mut rows = self.records.iter().peekable();
        std::iter::from_fn(move || {
            let mut batch = Vec::new();
            let mut references = 0;
            while let Some(row) = rows.peek() {
                let n = row
                    .data
                    .property_data()
                    .iter()
                    .filter_map(|field| match field.value() {
                        Some(PropertyDataValue::Relation(_, ids)) => {
                            Some(ids.len())
                        }
                        _ => None,
                    })
                    .sum::<usize>();
                if !batch.is_empty()
                    && (batch.len() >= 100 || references + n > 256)
                {
                    break;
                }
                references += n;
                batch.push(row.data.clone());
                rows.next();
            }
            (!batch.is_empty()).then_some(batch)
        })
    }

    pub fn record_count(&self) -> usize {
        self.records.len()
    }

    /// Saved views store stable property and option IDs. Use exact matches
    /// here, even if another option has the same key or display name.
    fn list_predicate(&self, filter: &ListOptionFilter) -> Predicate {
        let Some(property) = self
            .properties
            .iter()
            .find(|p| p.id().as_str() == filter.property_id)
        else {
            // A stale view must not silently lose a constraint.
            return Predicate::Nothing;
        };
        let property_id = property.id().clone();
        match property.property_type() {
            PropertyType::Select(_) => Predicate::OptionIn {
                property_id,
                option_ids: HashSet::from([filter.value.clone()]),
            },
            PropertyType::Boolean
                if matches!(filter.value.as_str(), "true" | "false") =>
            {
                Predicate::BooleanIn {
                    property_id,
                    accepted: vec![filter.value == "true"],
                }
            }
            PropertyType::Member => Predicate::MemberIn {
                property_id,
                user_ids: HashSet::from([filter.value.clone()]),
            },
            _ => Predicate::Nothing,
        }
    }

    /// Match before paging, in the same newest-first order as dataList.
    /// Like dataList and dataTree, this uses repository visibility. The
    /// separate public search endpoint keeps its publication predicates.
    #[cfg(test)]
    pub(super) fn filtered_page(
        &self,
        filters: &[ListOptionFilter],
        page: OffsetPage,
    ) -> errors::Result<(Vec<&Data>, OffsetPaginator)> {
        self.view_page(
            filters,
            page,
            &ListView::default(),
            &vec![],
            &ComputedText::new(),
        )
    }

    pub(super) fn view_page(
        &self,
        filters: &[ListOptionFilter],
        page: OffsetPage,
        view: &ListView,
        resolved: &ResolvedConditions,
        computed: &ComputedText,
    ) -> errors::Result<(Vec<&Data>, OffsetPaginator)> {
        let rules = compiled_conditions(self.properties(), view, resolved)?;
        let search = normalize(&view.search);
        let terms: Vec<_> = search.split_whitespace().collect();
        let sorter = view.sort_property(self.properties())?;
        let collator = view.collator()?;
        let members = view
            .member_matches
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        let predicates = filters
            .iter()
            .map(|f| self.list_predicate(f))
            .collect::<Vec<_>>();
        let mut rows = self
            .records
            .iter()
            .filter(|r| predicates.iter().all(|p| p.matches(&r.data)))
            .filter(|r| {
                if view.match_any && !rules.is_empty() {
                    rules.iter().any(|rule| rule.matches(&r.data))
                } else {
                    rules.iter().all(|rule| rule.matches(&r.data))
                }
            })
            .filter(|r| {
                terms.iter().all(|term| {
                    r.text.contains(term) || r.data.id().as_str().contains(term)
                        || computed.get(r.data.id()).is_some_and(|s| s.contains(term))
                }) || (!members.is_empty() && r.data.property_data().iter().any(|d| {
                    matches!(d.value(), Some(PropertyDataValue::Member(id)) if members.contains(id.as_str()))
                }))
            })
            .collect::<Vec<_>>();
        let total = u32::try_from(rows.len()).map_err(|_| {
            errors::Error::internal_server_error(
                "result count exceeds the supported pagination range",
            )
        })?;
        rows.sort_unstable_by(|a, b| {
            compare_rows(
                &a.data,
                &b.data,
                view,
                sorter,
                &self.options,
                &collator,
            )
        });
        let items = rows
            .into_iter()
            .map(|r| &r.data)
            .skip(page.offset() as usize)
            .take(page.items_per_page() as usize)
            .collect();
        Ok((items, OffsetPaginator::new(page, total)))
    }

    pub(super) fn tree_page(
        &self,
        parent_id: Option<&DataId>,
        page: OffsetPage,
    ) -> errors::Result<TreePage<'_>> {
        let tree = self.tree.get_or_init(|| self.build_data_tree());
        let branch = tree
            .get(&parent_id.cloned())
            .map(Vec::as_slice)
            .unwrap_or_default();
        let total = u32::try_from(branch.len()).map_err(|_| {
            errors::Error::internal_server_error(
                "result count exceeds the supported pagination range",
            )
        })?;
        let rows = branch
            .iter()
            .skip(page.offset() as usize)
            .take(page.items_per_page() as usize)
            .map(|&index| {
                let data = &self.records[index].data;
                (data, tree.contains_key(&Some(data.id().clone())))
            })
            .collect();
        Ok(TreePage {
            rows,
            paginator: OffsetPaginator::new(page, total),
        })
    }

    fn build_data_tree(&self) -> DataTree {
        let mut properties = self
            .properties
            .iter()
            .filter(|p| p.property_type().is_parent())
            .collect::<Vec<_>>();
        // Use the same priority as the page editor's breadcrumb.
        properties
            .sort_by_key(|p| !p.name().eq_ignore_ascii_case("parent"));
        let positions = self
            .records
            .iter()
            .enumerate()
            .map(|(index, row)| (row.data.id(), index))
            .collect::<HashMap<_, _>>();
        let mut parents = self
            .records
            .iter()
            .map(|row| {
                properties
                    .iter()
                    .find_map(|property| {
                        match value_of(&row.data, property.id()) {
                            Some(PropertyDataValue::Relation(_, ids)) => {
                                ids.first()
                            }
                            _ => None,
                        }
                    })
                    .and_then(|id| positions.get(id).copied())
            })
            .collect::<Vec<_>>();

        // Different Parent Properties can form a cycle together. Promote
        // one page in each cycle to the root so every page can be reached.
        let mut visited_from = vec![None; parents.len()];
        for start in 0..parents.len() {
            let mut current = Some(start);
            while let Some(index) = current {
                if visited_from[index] == Some(start) {
                    parents[index] = None;
                }
                if visited_from[index].is_some() {
                    break;
                }
                visited_from[index] = Some(start);
                current = parents[index];
            }
        }

        let mut tree = DataTree::new();
        for (index, parent) in parents.into_iter().enumerate() {
            let parent_id =
                parent.map(|parent| self.records[parent].data.id().clone());
            tree.entry(parent_id).or_default().push(index);
        }
        for branch in tree.values_mut() {
            branch.sort_unstable_by(|&a, &b| {
                let a = &self.records[a].data;
                let b = &self.records[b].data;
                b.created_at()
                    .cmp(a.created_at())
                    .then_with(|| a.id().cmp(b.id()))
            });
        }
        tree
    }

    /// Every record matching `query` that `visibility` allows, in the
    /// query's order.
    pub fn search(
        &self,
        query: &DataSearchQuery,
        visibility: Visibility,
    ) -> errors::Result<Vec<SearchHit<'_>>> {
        let sort = query.effective_sort();
        let location = if query.is_spatial() {
            Some(
                self.location_property(query.location_property.as_deref())?,
            )
        } else {
            None
        };
        let mut predicates = query
            .filters
            .iter()
            .map(|filter| self.compile(filter))
            .collect::<errors::Result<Vec<_>>>()?;
        if visibility == Visibility::PublishedOnly {
            if let Some(publication) = self.publication_predicate() {
                predicates.push(publication);
            }
        }
        let terms = query
            .text
            .as_deref()
            .map(|text| {
                normalize(text)
                    .split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let ids =
            query.ids.iter().map(String::as_str).collect::<HashSet<_>>();

        let mut hits = Vec::new();
        for record in &self.records {
            if !ids.is_empty() && !ids.contains(record.data.id().as_ref()) {
                continue;
            }
            if !predicates.iter().all(|p| p.matches(&record.data)) {
                continue;
            }
            if !terms.iter().all(|term| record.text.contains(term.as_str()))
            {
                continue;
            }
            let mut distance_meters = None;
            if let Some(location) = location {
                let Some((lat, lng)) = location_of(&record.data, location)
                else {
                    continue;
                };
                if let Some(bbox) = &query.bbox {
                    if !bbox.contains(lat, lng) {
                        continue;
                    }
                }
                if let Some(near) = &query.near {
                    let distance = near.distance_meters(lat, lng);
                    if query.radius_meters.is_some_and(|r| distance > r) {
                        continue;
                    }
                    distance_meters = Some(distance);
                }
            }
            hits.push((record, distance_meters));
        }

        match sort {
            SortOrder::Property { key, descending } => {
                let property = self.property(&key).ok_or_else(|| {
                    errors::Error::invalid("unknown sort property")
                })?;
                if !matches!(
                    property.property_type(),
                    PropertyType::Decimal(_)
                        | PropertyType::Integer
                        | PropertyType::Quantity(_)
                ) {
                    return Err(errors::Error::invalid(
                        "property does not support numeric sorting",
                    ));
                }
                let config = property.property_type();
                let mut ordered = Vec::with_capacity(hits.len());
                for hit in hits {
                    let value = value_of(&hit.0.data, property.id());
                    if let Some(value) = value {
                        config.handler().validate_value(config, value)?;
                    }
                    ordered.push((hit, value));
                }
                ordered.sort_by(|(a, av), (b, bv)| {
                    let order = match (*av, *bv) {
                        (Some(a), Some(b)) => config
                            .handler()
                            .compare(config, a, b)
                            .unwrap_or(std::cmp::Ordering::Equal),
                        (None, None) => std::cmp::Ordering::Equal,
                        (None, _) => std::cmp::Ordering::Greater,
                        (_, None) => std::cmp::Ordering::Less,
                    };
                    (if descending && av.is_some() && bv.is_some() {
                        order.reverse()
                    } else {
                        order
                    })
                    .then_with(|| a.0.data.id().cmp(b.0.data.id()))
                });
                hits = ordered.into_iter().map(|(hit, _)| hit).collect();
            }
            SortOrder::Distance => hits.sort_by(|(a, da), (b, db)| {
                da.unwrap_or(f64::MAX)
                    .total_cmp(&db.unwrap_or(f64::MAX))
                    .then_with(|| {
                        a.data.id().as_ref().cmp(b.data.id().as_ref())
                    })
            }),
            SortOrder::Name => hits.sort_by(|(a, _), (b, _)| {
                a.sort_name.cmp(&b.sort_name).then_with(|| {
                    a.data.id().as_ref().cmp(b.data.id().as_ref())
                })
            }),
            SortOrder::Updated => hits.sort_by(|(a, _), (b, _)| {
                b.data.updated_at().cmp(a.data.updated_at()).then_with(
                    || a.data.id().as_ref().cmp(b.data.id().as_ref()),
                )
            }),
        }

        Ok(hits
            .into_iter()
            .map(|(record, distance_meters)| SearchHit {
                data: &record.data,
                distance_meters,
            })
            .collect())
    }

    fn property(&self, key: &str) -> Option<&Property> {
        self.properties.iter().find(|p| p.name() == key)
    }

    fn location_property(
        &self,
        key: Option<&str>,
    ) -> errors::Result<&PropertyId> {
        let property = match key {
            Some(key) => self.property(key).ok_or_else(|| {
                errors::Error::invalid(format!(
                    "location_property `{key}` is not a Property of this repo"
                ))
            })?,
            None => self
                .properties
                .iter()
                .filter(|p| {
                    matches!(p.property_type(), PropertyType::Location(_))
                })
                .min_by_key(|p| *p.property_num())
                .ok_or_else(|| {
                    errors::Error::invalid(
                        "bbox and lat/lng need a Location Property, and \
                         this repo has none",
                    )
                })?,
        };
        if !matches!(property.property_type(), PropertyType::Location(_)) {
            return Err(errors::Error::invalid(format!(
                "location_property `{}` is not a Location Property",
                property.name()
            )));
        }
        Ok(property.id())
    }

    fn publication_predicate(&self) -> Option<Predicate> {
        let property = self.property(PUBLICATION_PROPERTY_KEY)?;
        let property_id = property.id().clone();
        Some(match property.property_type() {
            PropertyType::Select(select) => Predicate::OptionIn {
                property_id,
                option_ids: select
                    .items
                    .iter()
                    .filter(|item| {
                        item.key().to_string() == PUBLISHED_OPTION_KEY
                    })
                    .map(|item| item.id().to_string())
                    .collect(),
            },
            PropertyType::Boolean => Predicate::BooleanIn {
                property_id,
                accepted: vec![true],
            },
            // A publication Property this rule cannot read must not leak
            // drafts: fail closed.
            _ => Predicate::Nothing,
        })
    }

    fn compile(
        &self,
        filter: &PropertyFilter,
    ) -> errors::Result<Predicate> {
        let property = self.property(&filter.key).ok_or_else(|| {
            errors::Error::invalid(format!(
                "filter `{}` does not name a Property of this repo",
                filter.key
            ))
        })?;
        let property_id = property.id().clone();
        let not_ordered = || {
            errors::Error::invalid(format!(
                "filter `{}` supports only `:`; >= and <= need an Integer \
                 or Date Property",
                filter.key
            ))
        };
        match (property.property_type(), &filter.op) {
            (
                PropertyType::Select(_) | PropertyType::MultiSelect(_),
                FilterOp::AnyOf(values),
            ) => {
                let options = self
                    .options
                    .get(&property_id)
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                // An option can be named by id, key or display name, so
                // callers can use whichever they have. A value that names
                // no option matches nothing rather than failing, so a
                // client that still sends a retired option keeps working.
                let option_ids = values
                    .iter()
                    .flat_map(|value| {
                        let wanted = normalize(value);
                        options.iter().filter(move |item| {
                            item.id().as_ref() == value.as_str()
                                || normalize(&item.key().to_string())
                                    == wanted
                                || normalize(&item.name().to_string())
                                    == wanted
                        })
                    })
                    .map(|item| item.id().to_string())
                    .collect();
                Ok(Predicate::OptionIn {
                    property_id,
                    option_ids,
                })
            }
            (PropertyType::Boolean, FilterOp::AnyOf(values)) => {
                let accepted = values
                    .iter()
                    .map(|value| parse_bool(value))
                    .collect::<errors::Result<Vec<_>>>()?;
                Ok(Predicate::BooleanIn {
                    property_id,
                    accepted,
                })
            }
            (PropertyType::Decimal(_) | PropertyType::Quantity(_), op) => {
                let parse = |value: &str| {
                    PropertyDataValue::new(value, property.property_type())
                };
                let (allowed, min, max) = match op {
                    FilterOp::AnyOf(values) => (
                        Some(
                            values
                                .iter()
                                .map(|v| parse(v))
                                .collect::<errors::Result<Vec<_>>>()?,
                        ),
                        None,
                        None,
                    ),
                    FilterOp::AtLeast(value) => {
                        (None, Some(parse(value)?), None)
                    }
                    FilterOp::AtMost(value) => {
                        (None, None, Some(parse(value)?))
                    }
                };
                Ok(Predicate::Numeric {
                    property: Box::new(property.clone()),
                    allowed,
                    min,
                    max,
                })
            }
            (PropertyType::Integer, op) => {
                let parse = |value: &str| {
                    value.parse::<i64>().map_err(|_| {
                        errors::Error::invalid(format!(
                            "filter `{}` needs an integer, got `{value}`",
                            filter.key
                        ))
                    })
                };
                Ok(match op {
                    FilterOp::AnyOf(values) => Predicate::IntegerIn {
                        property_id,
                        values: values
                            .iter()
                            .map(|v| parse(v))
                            .collect::<errors::Result<_>>()?,
                    },
                    FilterOp::AtLeast(v) => Predicate::IntegerRange {
                        property_id,
                        min: Some(parse(v)?),
                        max: None,
                    },
                    FilterOp::AtMost(v) => Predicate::IntegerRange {
                        property_id,
                        min: None,
                        max: Some(parse(v)?),
                    },
                })
            }
            (PropertyType::Date(_), op) => {
                let parse = |value: &str, upper_bound: bool| {
                    if chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                        .is_ok()
                    {
                        return Ok(if upper_bound {
                            format!("{value}T23:59:59.999999999Z")
                        } else {
                            value.to_string()
                        });
                    }
                    chrono::DateTime::parse_from_rfc3339(value)
                        .map(|datetime| {
                            datetime
                                .with_timezone(&chrono::Utc)
                                .to_rfc3339_opts(
                                    chrono::SecondsFormat::Nanos,
                                    true,
                                )
                        })
                        .map_err(|_| {
                            errors::Error::invalid(format!(
                                "filter `{}` needs a YYYY-MM-DD date or \
                                 RFC 3339 date-time, got `{value}`",
                                filter.key
                            ))
                        })
                };
                Ok(match op {
                    FilterOp::AnyOf(values) => Predicate::DateRange {
                        property_id,
                        allowed: Some(
                            values
                                .iter()
                                .map(|v| parse(v, false))
                                .collect::<errors::Result<_>>()?,
                        ),
                        min: None,
                        max: None,
                    },
                    FilterOp::AtLeast(v) => Predicate::DateRange {
                        property_id,
                        allowed: None,
                        min: Some(parse(v, false)?),
                        max: None,
                    },
                    FilterOp::AtMost(v) => Predicate::DateRange {
                        property_id,
                        allowed: None,
                        min: None,
                        max: Some(parse(v, true)?),
                    },
                })
            }
            (PropertyType::Member, FilterOp::AnyOf(values)) => {
                Ok(Predicate::MemberIn {
                    property_id,
                    user_ids: values.iter().cloned().collect(),
                })
            }
            (PropertyType::Relation(_), FilterOp::AnyOf(values)) => {
                Ok(Predicate::RelationIn {
                    property_id,
                    data_ids: values.iter().cloned().collect(),
                })
            }
            (
                PropertyType::String
                | PropertyType::Id(_)
                | PropertyType::Html
                | PropertyType::Markdown
                | PropertyType::Image,
                FilterOp::AnyOf(values),
            ) => Ok(Predicate::TextIn {
                property_id,
                values: values.iter().map(|v| normalize(v)).collect(),
            }),
            (PropertyType::Location(_) | PropertyType::RichText, _) => {
                Err(errors::Error::invalid(format!(
                    "filter `{}` names a Property that cannot be filtered; \
                     use bbox or lat/lng for locations and q for text",
                    filter.key
                )))
            }
            _ => Err(not_ordered()),
        }
    }
}

/// One compiled filter, checked against every candidate record.
#[derive(Debug)]
enum Predicate {
    Numeric {
        property: Box<Property>,
        allowed: Option<Vec<PropertyDataValue>>,
        min: Option<PropertyDataValue>,
        max: Option<PropertyDataValue>,
    },
    MemberIn {
        property_id: PropertyId,
        user_ids: HashSet<String>,
    },
    OptionIn {
        property_id: PropertyId,
        option_ids: HashSet<String>,
    },
    /// A record with no value counts as `false`: an unticked checkbox is
    /// usually never written.
    BooleanIn {
        property_id: PropertyId,
        accepted: Vec<bool>,
    },
    IntegerIn {
        property_id: PropertyId,
        values: Vec<i64>,
    },
    IntegerRange {
        property_id: PropertyId,
        min: Option<i64>,
        max: Option<i64>,
    },
    /// Dates are `YYYY-MM-DD`, so string order is date order.
    DateRange {
        property_id: PropertyId,
        allowed: Option<Vec<String>>,
        min: Option<String>,
        max: Option<String>,
    },
    RelationIn {
        property_id: PropertyId,
        data_ids: HashSet<String>,
    },
    TextIn {
        property_id: PropertyId,
        values: Vec<String>,
    },
    Nothing,
}

impl Predicate {
    fn matches(&self, data: &Data) -> bool {
        match self {
            Self::Numeric {
                property,
                allowed,
                min,
                max,
            } => {
                let Some(value) = value_of(data, property.id()) else {
                    return false;
                };
                let config = property.property_type();
                let compare = |other: &PropertyDataValue| {
                    config.handler().compare(config, value, other).ok()
                };
                allowed.as_ref().is_none_or(|values| {
                    values.iter().any(|v| {
                        compare(v) == Some(std::cmp::Ordering::Equal)
                    })
                }) && min.as_ref().is_none_or(|v| {
                    compare(v)
                        .is_some_and(|o| o != std::cmp::Ordering::Less)
                }) && max.as_ref().is_none_or(|v| {
                    compare(v)
                        .is_some_and(|o| o != std::cmp::Ordering::Greater)
                })
            }
            Self::MemberIn {
                property_id,
                user_ids,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Member(user)) => {
                    user_ids.contains(user.as_str())
                }
                None => user_ids.contains("unassigned"),
                _ => false,
            },
            Self::OptionIn {
                property_id,
                option_ids,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Select(id)) => {
                    option_ids.contains(id.as_ref())
                }
                Some(PropertyDataValue::MultiSelect(ids)) => {
                    ids.iter().any(|id| option_ids.contains(id.as_ref()))
                }
                _ => false,
            },
            Self::BooleanIn {
                property_id,
                accepted,
            } => {
                let value = match value_of(data, property_id) {
                    Some(PropertyDataValue::Boolean(value)) => *value,
                    None => false,
                    Some(_) => return false,
                };
                accepted.contains(&value)
            }
            Self::IntegerIn {
                property_id,
                values,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Integer(value)) => {
                    values.contains(&i64::from(*value))
                }
                _ => false,
            },
            Self::IntegerRange {
                property_id,
                min,
                max,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Integer(value)) => {
                    let value = i64::from(*value);
                    min.is_none_or(|min| value >= min)
                        && max.is_none_or(|max| value <= max)
                }
                _ => false,
            },
            Self::DateRange {
                property_id,
                allowed,
                min,
                max,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Date(value)) => {
                    allowed.as_ref().is_none_or(|a| {
                        a.iter().any(|candidate| {
                            value == candidate
                                || (candidate.len() == 10
                                    && value.starts_with(candidate)
                                    && value.as_bytes().get(10)
                                        == Some(&b'T'))
                        })
                    }) && min.as_ref().is_none_or(|min| value >= min)
                        && max.as_ref().is_none_or(|max| value <= max)
                }
                _ => false,
            },
            Self::RelationIn {
                property_id,
                data_ids,
            } => match value_of(data, property_id) {
                Some(PropertyDataValue::Relation(_, ids)) => {
                    ids.iter().any(|id| data_ids.contains(id.as_ref()))
                }
                _ => false,
            },
            Self::TextIn {
                property_id,
                values,
            } => match value_of(data, property_id).and_then(text_value) {
                Some(text) => values.contains(&normalize(text)),
                None => false,
            },
            Self::Nothing => false,
        }
    }
}

pub(super) fn value_of<'a>(
    data: &'a Data,
    property_id: &PropertyId,
) -> Option<&'a PropertyDataValue> {
    data.property_data()
        .iter()
        .find(|p| p.property_id() == property_id)
        .and_then(|p| p.value())
}

fn location_of(
    data: &Data,
    property_id: &PropertyId,
) -> Option<(f64, f64)> {
    match value_of(data, property_id)? {
        PropertyDataValue::Location(location) => {
            Some((location.latitude(), location.longitude()))
        }
        _ => None,
    }
}

fn text_value(value: &PropertyDataValue) -> Option<&str> {
    match value {
        PropertyDataValue::String(text)
        | PropertyDataValue::Html(text)
        | PropertyDataValue::Markdown(text)
        | PropertyDataValue::Id(text)
        | PropertyDataValue::Image(text) => Some(text),
        _ => None,
    }
}

fn parse_bool(value: &str) -> errors::Result<bool> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Ok(true),
        "false" | "0" | "no" => Ok(false),
        other => Err(errors::Error::invalid(format!(
            "`{other}` is not a boolean; use true or false"
        ))),
    }
}

/// Fold width and case so `ＤＣＭ`, `dcm` and `DCM` all match.
pub(super) fn normalize(text: &str) -> String {
    text.nfkc().flat_map(char::to_lowercase).collect()
}

/// Everything `q` looks at: the name, text values, and the key and display
/// name of each selected option. Fields are separated by a control
/// character so a term cannot match across two of them.
fn searchable_text(
    data: &Data,
    options: &HashMap<PropertyId, Vec<SelectItem>>,
    include_scalars: bool,
) -> String {
    const SEPARATOR: char = '\u{1f}';
    let mut parts = vec![data.name().to_string()];
    for property_data in data.property_data() {
        let Some(value) = property_data.value() else {
            continue;
        };
        let option_text = |id: &str| {
            options
                .get(property_data.property_id())
                .and_then(|items| {
                    items.iter().find(|item| item.id().as_ref() == id)
                })
                .map(|item| format!("{} {}", item.key(), item.name()))
        };
        match value {
            PropertyDataValue::Select(id) => {
                parts.extend(option_text(id.as_ref()));
            }
            PropertyDataValue::MultiSelect(ids) => {
                parts.extend(
                    ids.iter().filter_map(|id| option_text(id.as_ref())),
                );
            }
            PropertyDataValue::Integer(n) if include_scalars => {
                parts.push(n.to_string())
            }
            PropertyDataValue::Date(s) | PropertyDataValue::Decimal(s)
                if include_scalars =>
            {
                parts.push(s.clone())
            }
            PropertyDataValue::Quantity(q) if include_scalars => {
                parts.push(format!("{} {}", q.value, q.unit))
            }
            PropertyDataValue::Boolean(b) if include_scalars => {
                parts.push(b.to_string())
            }
            PropertyDataValue::RichText(doc) if include_scalars => {
                let preview =
                    database_manager::domain::rich_text::plain_text_preview(
                        doc,
                        super::RICH_TEXT_PREVIEW_LIMIT,
                    );
                parts.push(preview.text);
            }
            PropertyDataValue::Html(html) if include_scalars => {
                // Match the table's text, keeping links and other attributes
                // out of the index. Never parse the text as executable HTML.
                let mut text = String::new();
                let mut rest = html.as_str();
                while let Some((plain, tail)) = rest.split_once('<') {
                    let Some((_, after)) = tail.split_once('>') else {
                        break;
                    };
                    text.push_str(plain);
                    text.push(' ');
                    rest = after;
                }
                text.push_str(rest);
                parts.push(text);
            }
            PropertyDataValue::Location(point) if include_scalars => {
                parts.push(format!(
                    "{}, {}",
                    point.latitude(),
                    point.longitude()
                ));
            }
            PropertyDataValue::Relation(_, ids) if include_scalars => {
                parts.extend(ids.iter().map(ToString::to_string));
            }
            PropertyDataValue::Image(url) if include_scalars => {
                parts.push(url.clone())
            }
            PropertyDataValue::Image(_) => {}
            other => parts.extend(text_value(other).map(str::to_string)),
        }
    }
    normalize(&parts.join(&SEPARATOR.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Duration, Utc};
    use database_manager::domain::{
        DataId, DatabaseId, PropertyData, SelectItemId, TypeLocation,
        TypeMultiSelect, TypeRelation, TypeSelect,
    };
    use value_object::TenantId;

    #[test]
    fn tree_lists_direct_children_and_keeps_every_page_reachable() {
        let mut fixture = Fixture::new(false);
        for (order, name) in
            ["other_parent", "parent"].into_iter().enumerate()
        {
            fixture.properties.push(Property::new(
                &PropertyId::default(),
                &fixture.tenant,
                &fixture.database,
                name,
                &PropertyType::Relation(TypeRelation::parent(
                    fixture.database.clone(),
                )),
                false,
                order as u32,
            ));
        }
        let root = fixture.record("Root", 0, &[]);
        let missing = DataId::default();
        let orphan =
            fixture.record("Orphan", 1, &[("parent", missing.to_string())]);
        let child = fixture.record(
            "Child",
            0,
            &[
                ("parent", root.id().to_string()),
                ("other_parent", orphan.id().to_string()),
            ],
        );
        let grandchild = fixture.record(
            "Grandchild",
            0,
            &[("other_parent", child.id().to_string())],
        );
        let index = SearchIndex::build(
            vec![orphan, grandchild, child.clone(), root.clone()],
            fixture.properties.clone(),
        );
        let page = OffsetPage::new(1, 1).unwrap();
        let roots = index.tree_page(None, page).unwrap();
        assert_eq!(roots.paginator.total_pages, 2);
        assert_eq!(roots.rows[0].0.name().as_str(), "Root");
        assert!(roots.rows[0].1);
        let children = index.tree_page(Some(root.id()), page).unwrap();
        assert_eq!(children.rows[0].0.name().as_str(), "Child");
        assert!(children.rows[0].1);
        let grandchildren =
            index.tree_page(Some(child.id()), page).unwrap();
        assert_eq!(grandchildren.rows[0].0.name().as_str(), "Grandchild");
        assert!(!grandchildren.rows[0].1);

        let mut root = root;
        let other_parent = fixture
            .properties
            .iter()
            .find(|p| p.name() == "other_parent")
            .unwrap();
        root.add_property_data(
            PropertyData::new(other_parent, child.id().to_string())
                .unwrap(),
        )
        .unwrap();
        let cycle =
            SearchIndex::build(vec![root, child], fixture.properties);
        let roots = cycle.tree_page(None, page).unwrap();
        assert_eq!(roots.rows.len(), 1);
        assert!(roots.rows[0].1);
    }

    /// A small Place database: 札幌駅 is the reference point, 小樽 about
    /// 34km away, and 函館 far outside any Sapporo viewport.
    struct Fixture {
        tenant: TenantId,
        database: DatabaseId,
        properties: Vec<Property>,
        home_center: SelectItemId,
        mall: SelectItemId,
        published: SelectItemId,
        draft: SelectItemId,
        brand_dcm: SelectItemId,
        brand_viva: SelectItemId,
    }

    impl Fixture {
        fn new(with_publication: bool) -> Self {
            let tenant = TenantId::default();
            let database = DatabaseId::default();
            let home_center = SelectItemId::default();
            let mall = SelectItemId::default();
            let published = SelectItemId::default();
            let draft = SelectItemId::default();
            let brand_dcm = SelectItemId::default();
            let brand_viva = SelectItemId::default();
            let item = |id: &SelectItemId, key: &str, name: &str| {
                SelectItem::new(
                    id.clone(),
                    key.parse().unwrap(),
                    name.parse().unwrap(),
                )
            };
            let mut types = vec![
                (
                    "location",
                    PropertyType::Location(TypeLocation::default()),
                ),
                (
                    "category",
                    PropertyType::Select(TypeSelect::new(vec![
                        item(&home_center, "home_center", "ホームセンター"),
                        item(&mall, "mall", "商業施設"),
                    ])),
                ),
                (
                    "brand",
                    PropertyType::MultiSelect(TypeMultiSelect::new(vec![
                        item(&brand_dcm, "dcm", "DCM"),
                        item(&brand_viva, "viva_home", "ビバホーム"),
                    ])),
                ),
                ("large_dog_allowed", PropertyType::Boolean),
                ("max_dog_weight", PropertyType::Integer),
                ("verified_at", PropertyType::Date(Default::default())),
                ("address", PropertyType::String),
            ];
            if with_publication {
                types.push((
                    PUBLICATION_PROPERTY_KEY,
                    PropertyType::Select(TypeSelect::new(vec![
                        item(&published, PUBLISHED_OPTION_KEY, "公開"),
                        item(&draft, "draft", "下書き"),
                    ])),
                ));
            }
            let properties = types
                .into_iter()
                .enumerate()
                .map(|(num, (name, property_type))| {
                    Property::new(
                        &Default::default(),
                        &tenant,
                        &database,
                        name,
                        &property_type,
                        false,
                        num as u32,
                    )
                })
                .collect();
            Self {
                tenant,
                database,
                properties,
                home_center,
                mall,
                published,
                draft,
                brand_dcm,
                brand_viva,
            }
        }

        fn record(
            &self,
            name: &str,
            updated_minutes_ago: i64,
            values: &[(&str, String)],
        ) -> Data {
            let property_data = values
                .iter()
                .map(|(key, value)| {
                    let property = self
                        .properties
                        .iter()
                        .find(|p| p.name() == key)
                        .unwrap();
                    PropertyData::new(property, value.clone()).unwrap()
                })
                .collect();
            let updated =
                Utc::now() - Duration::minutes(updated_minutes_ago);
            Data::new(
                &DataId::default(),
                &self.tenant,
                &self.database,
                name,
                property_data,
                updated,
                updated,
            )
            .unwrap()
        }

        fn index(&self) -> SearchIndex {
            let with_status = self
                .properties
                .iter()
                .any(|p| p.name() == PUBLICATION_PROPERTY_KEY);
            let values =
                |status: &SelectItemId,
                 rest: Vec<(&'static str, String)>| {
                    let mut values = rest;
                    if with_status {
                        values.push((
                            PUBLICATION_PROPERTY_KEY,
                            status.to_string(),
                        ));
                    }
                    values
                };
            let published = &self.published;
            let mut records = vec![
                self.record(
                    "DCM 札幌駅前店",
                    30,
                    &values(
                        published,
                        vec![
                            ("location", "43.0687,141.3508".into()),
                            ("category", self.home_center.to_string()),
                            ("brand", self.brand_dcm.to_string()),
                            ("large_dog_allowed", "true".into()),
                            ("max_dog_weight", "40".into()),
                            ("verified_at", "2026-09-01".into()),
                            ("address", "札幌市北区".into()),
                        ],
                    ),
                ),
                self.record(
                    "スーパービバホーム 小樽店",
                    10,
                    &values(
                        published,
                        vec![
                            ("location", "43.1907,140.9947".into()),
                            ("category", self.home_center.to_string()),
                            ("brand", self.brand_viva.to_string()),
                            ("max_dog_weight", "20".into()),
                            ("verified_at", "2026-03-01".into()),
                        ],
                    ),
                ),
                self.record(
                    "サッポロファクトリー",
                    20,
                    &values(
                        published,
                        vec![
                            ("location", "43.0655,141.3627".into()),
                            ("category", self.mall.to_string()),
                            ("large_dog_allowed", "false".into()),
                        ],
                    ),
                ),
                self.record(
                    "函館のカフェ",
                    40,
                    &values(
                        published,
                        vec![("location", "41.7687,140.7288".into())],
                    ),
                ),
                // No location, and no publication status either.
                self.record("場所未登録の店", 50, &[]),
            ];
            if with_status {
                records.push(self.record(
                    "DCM 下書き店",
                    5,
                    &values(
                        &self.draft,
                        vec![
                            ("location", "43.07,141.35".into()),
                            ("category", self.home_center.to_string()),
                        ],
                    ),
                ));
            }
            SearchIndex::build(records, self.properties.clone())
        }
    }

    fn names(hits: &[SearchHit<'_>]) -> Vec<String> {
        hits.iter().map(|h| h.data.name().to_string()).collect()
    }

    fn query(apply: impl FnOnce(&mut DataSearchQuery)) -> DataSearchQuery {
        let mut query = DataSearchQuery::default();
        apply(&mut query);
        query
    }

    fn filter(value: &str) -> PropertyFilter {
        value.parse().unwrap()
    }

    #[test]
    fn view_filters_compose_across_pages_and_sort_before_slicing() {
        use crate::domain::repository_view::ViewCondition;
        let mut f = Fixture::new(false);
        f.properties.push(Property::new(
            &PropertyId::default(),
            &f.tenant,
            &f.database,
            "collection",
            &PropertyType::Relation(TypeRelation::new(f.database.clone())),
            false,
            19,
        ));
        let id = |name: &str| {
            f.properties
                .iter()
                .find(|p| p.name() == name)
                .unwrap()
                .id()
                .to_string()
        };
        let rule =
            |key: &str, op: &str, values: Vec<String>| ViewCondition {
                property_id: id(key),
                op: op.into(),
                values,
                start_id: None,
                end_id: None,
            };
        let target = DataId::default().to_string();
        let mut view = ListView {
            conditions: vec![
                rule("collection", "is", vec![target.clone()]),
                rule("category", "isNot", vec![f.mall.to_string()]),
            ],
            order_by: format!("property:{}", id("max_dog_weight")),
            ..Default::default()
        };
        let projected = view.projection(&[ListOptionFilter {
            property_id: id("address"),
            value: "any".into(),
        }]);
        let mut keys =
            ["collection", "category", "max_dog_weight", "address"]
                .map(|key| id(key).parse::<PropertyId>().unwrap());
        keys.sort_unstable();
        assert_eq!(projected, keys);
        let mut records = (0..125)
            .map(|n| {
                f.record("skip", n, &[("category", f.mall.to_string())])
            })
            .collect::<Vec<_>>();
        records.extend([
            f.record(
                "skip related",
                122,
                &[
                    ("category", f.mall.to_string()),
                    ("collection", target.clone()),
                ],
            ),
            f.record(
                "Ten",
                135,
                &[
                    ("max_dog_weight", "10".into()),
                    ("collection", target.clone()),
                ],
            ),
            f.record(
                "Two",
                136,
                &[
                    ("max_dog_weight", "2".into()),
                    ("collection", target.clone()),
                    ("address", "ＰＬＴ-４２".into()),
                ],
            ),
            f.record("orphan", 134, &[]),
        ]);
        let resolved = view
            .conditions
            .iter()
            .map(|c| c.values.clone())
            .collect::<Vec<_>>();
        let missing = rule("collection", "empty", vec![]);
        let index = SearchIndex::build(records, f.properties);
        let first = OffsetPage::new(1, 1).unwrap();
        let get = |v: &ListView| {
            index
                .view_page(&[], first, v, &resolved, &ComputedText::new())
                .unwrap()
        };
        let (rows, pager) = get(&view);
        assert_eq!(pager.total_pages, 2);
        assert_eq!(rows[0].name().as_str(), "Two");
        view.descending = true;
        assert_eq!(get(&view).0[0].name().as_str(), "Ten");
        view.search = "plt-42".into();
        assert_eq!(get(&view).0[0].name().as_str(), "Two");
        view.search.clear();
        view.match_any = true;
        assert_eq!(get(&view).1.total_pages, 4);
        view.conditions[0] = missing;
        view.match_any = false;
        assert_eq!(get(&view).0[0].name().as_str(), "orphan");
        view.conditions[1].property_id = "removed".into();
        assert!(get(&view).0.is_empty());
    }

    #[test]
    fn listing_keeps_location_coordinates_and_relation_ids_searchable() {
        let mut f = Fixture::new(false);
        f.properties.push(Property::new(
            &PropertyId::default(),
            &f.tenant,
            &f.database,
            "link",
            &PropertyType::Relation(TypeRelation::new(f.database.clone())),
            false,
            29,
        ));
        let target = DataId::default();
        let record = f.record(
            "sample",
            0,
            &[
                ("location", "43.0687,141.3508".into()),
                ("link", target.to_string()),
            ],
        );
        let index =
            SearchIndex::build_index(vec![record], f.properties, true);
        let view = ListView {
            search: format!("43.0687, 141.3508 {target}"),
            ..Default::default()
        };
        assert_eq!(
            index
                .view_page(
                    &[],
                    OffsetPage::new(1, 1).unwrap(),
                    &view,
                    &vec![],
                    &ComputedText::new()
                )
                .unwrap()
                .0
                .len(),
            1
        );
    }

    #[test]
    fn listing_matches_computed_results_only_for_the_current_reader() {
        use database_manager::domain::{
            evaluate_record, ComputedValue, FormulaExpr, TypeFormula,
            TypeRollup,
        };
        use std::collections::BTreeMap;
        let mut f = Fixture::new(false);
        let relation = PropertyId::default();
        f.properties.push(Property::new(
            &relation,
            &f.tenant,
            &f.database,
            "sources",
            &PropertyType::Relation(TypeRelation::new(f.database.clone())),
            false,
            25,
        ));
        let numeric = f
            .properties
            .iter()
            .find(|p| p.name() == "max_dog_weight")
            .unwrap();
        let config = TypeRollup {
            relation_property_id: relation.to_string(),
            target_property_id: numeric.id().to_string(),
            ..Default::default()
        };
        config
            .validate_target(f.properties.last().unwrap(), numeric)
            .unwrap();
        let rollup = PropertyId::default();
        f.properties.push(Property::new(
            &rollup,
            &f.tenant,
            &f.database,
            "sum",
            &PropertyType::Rollup(config.clone()),
            false,
            26,
        ));
        f.properties.push(Property::new(
            &PropertyId::default(),
            &f.tenant,
            &f.database,
            "formula",
            &PropertyType::Formula(TypeFormula {
                expression: FormulaExpr::Literal {
                    value: "46215".into(),
                },
                ..Default::default()
            }),
            false,
            27,
        ));
        let mut records = (0..101)
            .map(|_| f.record("other", 0, &[]))
            .collect::<Vec<_>>();
        records.push(f.record("last", 50, &[]));
        let index = SearchIndex::build_index(records, f.properties, true);
        assert_eq!(
            index
                .computation_batches()
                .map(|batch| batch.len())
                .collect::<Vec<_>>(),
            [100, 2]
        );
        let computed = index
            .computation_batches()
            .flatten()
            .map(|row| {
                let value = if row.name().as_str() == "last" {
                    "78819"
                } else {
                    "9"
                };
                let totals = BTreeMap::from([(
                    rollup.to_string(),
                    config.evaluate(&[ComputedValue::Ready {
                        value: value.into(),
                    }]),
                )]);
                let evaluated =
                    evaluate_record(&row, index.properties(), &totals)
                        .unwrap();
                (row.id().clone(), computed_text(&evaluated))
            })
            .collect::<ComputedText>();
        let search = |term: &str, overlay: &ComputedText| {
            let view = ListView {
                search: term.to_owned(),
                ..Default::default()
            };
            index
                .view_page(
                    &[],
                    OffsetPage::new(1, 1).unwrap(),
                    &view,
                    &vec![],
                    overlay,
                )
                .unwrap()
                .0
        };
        for term in ["78819", "last 46215", "last ７８８１９ 46215"] {
            let matches = search(term, &computed);
            assert_eq!(matches.len(), 1, "{term}");
            assert_eq!(matches[0].name().as_str(), "last");
            assert!(search(term, &ComputedText::new()).is_empty());
        }
    }

    #[test]
    fn listing_search_includes_displayed_documents_before_paging() {
        let mut f = Fixture::new(false);
        for (i, (name, typ)) in [
            ("rich", PropertyType::RichText),
            ("md", PropertyType::Markdown),
            ("html", PropertyType::Html),
        ]
        .into_iter()
        .enumerate()
        {
            f.properties.push(Property::new(
                &PropertyId::default(),
                &f.tenant,
                &f.database,
                name,
                &typ,
                false,
                32 + i as u32,
            ));
        }
        let columns =
            super::super::listing::view_columns(&f.properties, true);
        assert!(f.properties.iter().all(|p| columns.contains(p.id())));
        let rich = serde_json::json!([{
            "type": "paragraph",
            "content": [{"type":"text", "text": format!("先頭の検索語 {} beyondpreview", "語".repeat(200))}],
            "props": {"other":"hiddenmetadata"}
        }]).to_string();
        let records = vec![
            f.record("first", 0, &[]),
            f.record(
                "second",
                10,
                &[
                    ("rich", rich),
                    ("md", "**markdownbody**".into()),
                    (
                        "html",
                        r#"<b title="attributevalue">htmlbody</b>"#.into(),
                    ),
                ],
            ),
        ];
        let updated = *records[1].updated_at();
        let index = SearchIndex::build_index(records, f.properties, true);
        for (word, expected) in [
            ("検索語", 1),
            ("markdownbody", 1),
            ("htmlbody", 1),
            ("hiddenmetadata", 0),
            ("beyondpreview", 0),
            ("attributevalue", 0),
        ] {
            let view = ListView {
                search: word.into(),
                ..Default::default()
            };
            let (items, _) = index
                .view_page(
                    &[],
                    OffsetPage::new(1, 1).unwrap(),
                    &view,
                    &vec![],
                    &ComputedText::new(),
                )
                .unwrap();
            assert_eq!(items.len(), expected, "{word}");
            if let Some(row) = items.first() {
                assert_eq!(row.name().as_str(), "second");
                assert_eq!(*row.updated_at(), updated);
                assert!(row.property_data().is_empty());
            }
        }
    }

    #[test]
    fn a_search_of_properties_leaves_the_bodies_out() {
        let mut f = Fixture::new(false);
        for (i, (name, typ)) in [
            ("md", PropertyType::Markdown),
            ("due", PropertyType::Date(Default::default())),
        ]
        .into_iter()
        .enumerate()
        {
            f.properties.push(Property::new(
                &PropertyId::default(),
                &f.tenant,
                &f.database,
                name,
                &typ,
                false,
                32 + i as u32,
            ));
        }
        let columns =
            super::super::listing::view_columns(&f.properties, false);
        let mut record = f.record(
            "Older card",
            0,
            &[
                ("md", "bodyword".into()),
                ("due", "2026-12-26".into()),
                ("category", f.mall.to_string()),
            ],
        );
        // As the snapshot loads them.
        record = Data::restore(
            record.id(),
            record.tenant_id(),
            record.database_id(),
            record.name().as_str(),
            *record.record_version(),
            record
                .property_data()
                .iter()
                .filter(|d| columns.contains(d.property_id()))
                .cloned()
                .collect(),
            *record.created_at(),
            *record.updated_at(),
        )
        .unwrap();
        let index =
            SearchIndex::build_index(vec![record], f.properties, true);
        for (word, expected) in [
            ("ＯＬＤＥＲ", 1),
            ("2026-12", 1),
            ("mall", 1),
            ("bodyword", 0),
        ] {
            let view = ListView {
                search: word.into(),
                search_properties_only: true,
                ..Default::default()
            };
            let (_, pager) = index
                .view_page(
                    &[],
                    OffsetPage::new(1, 20).unwrap(),
                    &view,
                    &vec![],
                    &ComputedText::new(),
                )
                .unwrap();
            assert_eq!(pager.total_items, expected, "{word}");
        }
    }

    #[test]
    fn listings_skip_bodies_and_non_parent_relations() {
        let mut fixture = Fixture::new(false);
        for (i, (key, typ)) in [
            ("owner", PropertyType::Member),
            (
                "parent",
                PropertyType::Relation(TypeRelation::parent(
                    fixture.database.clone(),
                )),
            ),
            (
                "related",
                PropertyType::Relation(TypeRelation::new(
                    fixture.database.clone(),
                )),
            ),
            ("body", PropertyType::RichText),
        ]
        .into_iter()
        .enumerate()
        {
            fixture.properties.push(Property::new(
                &PropertyId::default(),
                &fixture.tenant,
                &fixture.database,
                key,
                &typ,
                false,
                20 + i as u32,
            ));
        }
        let columns = super::super::listing_columns(&fixture.properties);
        let names = fixture
            .properties
            .iter()
            .filter(|p| columns.contains(p.id()))
            .map(|p| p.name().to_string())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            ["category", "large_dog_allowed", "owner", "parent"]
        );
        let projected =
            super::super::listing::view_columns(&fixture.properties, false);
        for property in &fixture.properties {
            assert_eq!(
                projected.contains(property.id()),
                property.name().as_str() != "body"
            );
        }
    }

    #[test]
    fn page_order_restores_complete_rows_and_rejects_a_changed_selection() {
        use super::super::ordered_page;
        let fixture = Fixture::new(false);
        let a =
            fixture.record("first", 0, &[("address", "hydrated".into())]);
        let b = fixture.record("second", 5, &[]);
        let stub = Data::restore(
            a.id(),
            a.tenant_id(),
            a.database_id(),
            a.name().as_str(),
            *a.record_version(),
            vec![],
            *a.created_at(),
            *a.updated_at(),
        )
        .unwrap();
        let selection = [&stub, &b];
        let ordered =
            ordered_page(&selection, vec![b.clone(), a.clone()]).unwrap();
        assert_eq!(ordered[0].id(), a.id());
        assert_eq!(ordered[0].property_data().len(), 1);
        assert_eq!(ordered[1].id(), b.id());
        assert!(ordered_page(&selection, vec![a.clone()]).is_none());
        assert!(
            ordered_page(&selection, vec![b.clone(), b.clone()]).is_none()
        );
        let mut edited = a.clone();
        edited.apply_persisted_version(
            a.record_version().checked_increment().unwrap(),
        );
        assert!(ordered_page(&selection, vec![edited, b.clone()]).is_none());
        let wrong = Data::restore(
            a.id(),
            &TenantId::default(),
            a.database_id(),
            a.name().as_str(),
            *a.record_version(),
            vec![],
            *a.created_at(),
            *a.updated_at(),
        )
        .unwrap();
        assert!(ordered_page(&selection, vec![wrong, b.clone()]).is_none());
        assert!(ordered_page(&[], vec![]).unwrap().is_empty());
    }

    #[test]
    fn member_filters_match_all_pages_and_compose_with_options() {
        let mut fixture = Fixture::new(false);
        fixture.properties.push(Property::new(
            &PropertyId::default(),
            &fixture.tenant,
            &fixture.database,
            "owner",
            &PropertyType::Member,
            false,
            20,
        ));
        let option = |key: &str, value: &str| ListOptionFilter {
            property_id: fixture
                .properties
                .iter()
                .find(|p| p.name() == key)
                .unwrap()
                .id()
                .to_string(),
            value: value.to_owned(),
        };
        let alice = option("owner", "us_alice");
        let without_owner = option("owner", "unassigned");
        let unchecked = option("large_dog_allowed", "false");
        let mall = option("category", &fixture.mall.to_string());
        let mut records = (0..105)
            .map(|n| {
                fixture.record(
                    "Other",
                    n,
                    &[("owner", "us_other".to_owned())],
                )
            })
            .collect::<Vec<_>>();
        records.extend([
            fixture.record(
                "Older",
                200,
                &[
                    ("owner", "us_alice".to_owned()),
                    ("category", fixture.mall.to_string()),
                ],
            ),
            fixture.record(
                "Newer",
                110,
                &[
                    ("owner", "us_alice".to_owned()),
                    ("large_dog_allowed", "true".to_owned()),
                ],
            ),
            fixture.record("Free", 220, &[]),
        ]);
        let index = SearchIndex::build(records, fixture.properties);
        let first = OffsetPage::new(1, 1).unwrap();
        let (rows, pager) = index
            .filtered_page(std::slice::from_ref(&alice), first)
            .unwrap();
        assert_eq!(pager.total_pages, 2);
        assert_eq!(rows[0].name().as_str(), "Newer");
        let (second, _) = index
            .filtered_page(
                std::slice::from_ref(&alice),
                OffsetPage::new(2, 1).unwrap(),
            )
            .unwrap();
        assert_eq!(second[0].name().as_str(), "Older");
        let (rows, pager) = index
            .filtered_page(&[alice.clone(), unchecked, mall], first)
            .unwrap();
        assert_eq!(rows[0].name().as_str(), "Older");
        assert_eq!(pager.total_pages, 1);
        let (empty, pager) = index
            .filtered_page(std::slice::from_ref(&without_owner), first)
            .unwrap();
        assert_eq!(empty[0].name().as_str(), "Free");
        assert_eq!(pager.total_pages, 1);
        let deleted = ListOptionFilter {
            property_id: PropertyId::default().to_string(),
            ..without_owner
        };
        assert!(index
            .filtered_page(&[deleted], first)
            .unwrap()
            .0
            .is_empty());
        let different_case = ListOptionFilter {
            value: "us_Alice".to_owned(),
            ..alice
        };
        assert!(index
            .filtered_page(&[different_case], first)
            .unwrap()
            .0
            .is_empty());

        let by_key =
            query(|q| q.filters.push(filter("owner:us_alice|unassigned")));
        let hits =
            index.search(&by_key, Visibility::PublishedOnly).unwrap();
        assert_eq!(names(&hits), ["Free", "Newer", "Older"]);
    }

    #[test]
    fn nearest_first_with_distances() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let hits = index
            .search(
                &query(|q| {
                    q.near = Some(
                        super::super::query::GeoPoint::new(
                            43.0687, 141.3508,
                        )
                        .unwrap(),
                    )
                }),
                Visibility::PublishedOnly,
            )
            .unwrap();
        assert_eq!(
            names(&hits),
            vec![
                "DCM 札幌駅前店",
                "サッポロファクトリー",
                "スーパービバホーム 小樽店",
                "函館のカフェ",
            ],
            "records without a location are left out"
        );
        assert!(hits[0].distance_meters.unwrap() < 1.0);
        assert!(
            (1_000.0..1_500.0).contains(&hits[1].distance_meters.unwrap())
        );
    }

    #[test]
    fn radius_and_bbox_narrow_the_area() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let near_station = query(|q| {
            q.near = Some(
                super::super::query::GeoPoint::new(43.0687, 141.3508)
                    .unwrap(),
            );
            q.radius_meters = Some(5_000.0);
        });
        assert_eq!(
            names(&index.search(&near_station, Visibility::All).unwrap()),
            vec!["DCM 札幌駅前店", "サッポロファクトリー"]
        );

        let sapporo_viewport = query(|q| {
            q.bbox = Some("141.2,42.95,141.5,43.15".parse().unwrap())
        });
        assert_eq!(
            names(
                &index.search(&sapporo_viewport, Visibility::All).unwrap()
            ),
            vec!["DCM 札幌駅前店", "サッポロファクトリー"],
            "no point means name order"
        );
    }

    #[test]
    fn select_filter_matches_by_key_label_or_id() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        for value in [
            "category:home_center".to_string(),
            "category:ホームセンター".to_string(),
            format!("category:{}", fixture.home_center),
        ] {
            let hits = index
                .search(
                    &query(|q| q.filters = vec![filter(&value)]),
                    Visibility::All,
                )
                .unwrap();
            assert_eq!(
                names(&hits),
                vec!["DCM 札幌駅前店", "スーパービバホーム 小樽店"],
                "{value}"
            );
        }
        let either = index
            .search(
                &query(|q| q.filters = vec![filter("brand:dcm|viva_home")]),
                Visibility::All,
            )
            .unwrap();
        assert_eq!(either.len(), 2);
        let retired = index
            .search(
                &query(|q| q.filters = vec![filter("category:closed")]),
                Visibility::All,
            )
            .unwrap();
        assert!(retired.is_empty(), "an unknown option matches nothing");
    }

    #[test]
    fn boolean_integer_and_date_filters() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let run = |filters: &[&str]| {
            names(
                &index
                    .search(
                        &query(|q| {
                            q.filters =
                                filters.iter().map(|f| filter(f)).collect()
                        }),
                        Visibility::All,
                    )
                    .unwrap(),
            )
        };
        assert_eq!(
            run(&["large_dog_allowed:true"]),
            vec!["DCM 札幌駅前店"]
        );
        assert_eq!(
            run(&["large_dog_allowed:false", "category:home_center"]),
            vec!["スーパービバホーム 小樽店"],
            "no value counts as false, and filters combine with AND"
        );
        assert_eq!(run(&["max_dog_weight>=30"]), vec!["DCM 札幌駅前店"]);
        assert_eq!(
            run(&["max_dog_weight<=30"]),
            vec!["スーパービバホーム 小樽店"]
        );
        assert_eq!(
            run(&["verified_at>=2026-06-01"]),
            vec!["DCM 札幌駅前店"]
        );
    }

    #[test]
    fn invalid_filters_are_rejected() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        for bad in [
            "unknown:x",
            "location:43,141",
            "category>=1",
            "max_dog_weight:heavy",
            "verified_at>=yesterday",
            "large_dog_allowed:maybe",
        ] {
            assert!(
                index
                    .search(
                        &query(|q| q.filters = vec![filter(bad)]),
                        Visibility::All
                    )
                    .is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn text_search_folds_width_and_case_and_reads_option_labels() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let run = |text: &str| {
            names(
                &index
                    .search(
                        &query(|q| q.text = Some(text.into())),
                        Visibility::All,
                    )
                    .unwrap(),
            )
        };
        assert_eq!(run("ｄｃｍ"), vec!["DCM 札幌駅前店"]);
        assert_eq!(run("北区"), vec!["DCM 札幌駅前店"], "text Property");
        assert_eq!(
            run("ビバホーム 小樽"),
            vec!["スーパービバホーム 小樽店"],
            "every term must match"
        );
        assert_eq!(
            run("商業施設"),
            vec!["サッポロファクトリー"],
            "option label"
        );
        assert!(run("dcm 小樽").is_empty());
    }

    #[test]
    fn readers_see_only_published_records() {
        let fixture = Fixture::new(true);
        let index = fixture.index();
        let home_centers =
            query(|q| q.filters = vec![filter("category:home_center")]);
        assert_eq!(
            names(
                &index
                    .search(&home_centers, Visibility::PublishedOnly)
                    .unwrap()
            ),
            vec!["DCM 札幌駅前店", "スーパービバホーム 小樽店"]
        );
        assert_eq!(
            names(&index.search(&home_centers, Visibility::All).unwrap()),
            vec![
                "DCM 下書き店",
                "DCM 札幌駅前店",
                "スーパービバホーム 小樽店"
            ]
        );
        let everything = DataSearchQuery::default();
        let published = index
            .search(&everything, Visibility::PublishedOnly)
            .unwrap();
        assert!(
            !names(&published).contains(&"場所未登録の店".to_string()),
            "a record with no status is not published"
        );
    }

    #[test]
    fn without_a_publication_property_every_record_is_published() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let all = index
            .search(&DataSearchQuery::default(), Visibility::PublishedOnly)
            .unwrap();
        assert_eq!(all.len(), 5);
    }

    #[test]
    fn ids_restrict_and_updated_sort_is_newest_first() {
        let fixture = Fixture::new(false);
        let index = fixture.index();
        let all = index
            .search(
                &query(|q| q.sort = Some(SortOrder::Updated)),
                Visibility::All,
            )
            .unwrap();
        assert_eq!(
            all[0].data.name().to_string(),
            "スーパービバホーム 小樽店"
        );
        let wanted = all[2].data.id().to_string();
        let one = index
            .search(
                &query(|q| q.ids = vec![wanted.clone()]),
                Visibility::All,
            )
            .unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].data.id().to_string(), wanted);
    }

    #[test]
    fn plain_listings_select_the_same_records_without_bodies() {
        for with_publication in [false, true] {
            let fixture = Fixture::new(with_publication);
            let full = fixture.index();
            let columns =
                super::super::listing_columns(&fixture.properties);
            let projected = SearchIndex::build(
                full.records
                    .iter()
                    .map(|record| &record.data)
                    .map(|row| {
                        Data::restore(
                            row.id(),
                            row.tenant_id(),
                            row.database_id(),
                            row.name().as_str(),
                            *row.record_version(),
                            row.property_data()
                                .iter()
                                .filter(|p| {
                                    columns.contains(p.property_id())
                                })
                                .cloned()
                                .collect(),
                            *row.created_at(),
                            *row.updated_at(),
                        )
                        .unwrap()
                    })
                    .collect(),
                fixture.properties.clone(),
            );
            let id = full.records[0].data.id().to_string();
            for query in [
                query(|_| {}),
                query(|q| q.sort = Some(SortOrder::Updated)),
                query(|q| q.sort = Some(SortOrder::Name)),
                query(|q| q.ids = vec![id.clone()]),
            ] {
                assert!(query.is_plain_listing());
                for visibility in
                    [Visibility::All, Visibility::PublishedOnly]
                {
                    let ids = |index: &SearchIndex| {
                        index
                            .search(&query, visibility)
                            .unwrap()
                            .iter()
                            .map(|hit| hit.data.id().to_string())
                            .collect::<Vec<_>>()
                    };
                    assert_eq!(ids(&projected), ids(&full));
                }
            }
        }
        // These read values that the listing leaves out.
        for query in [
            query(|q| q.text = Some("dcm".into())),
            query(|q| q.filters = vec![filter("category:cafe")]),
            query(|q| {
                q.near = Some(
                    super::super::query::GeoPoint::new(43.0, 141.0)
                        .unwrap(),
                )
            }),
            query(|q| {
                q.sort = Some(SortOrder::Property {
                    key: "price".into(),
                    descending: false,
                })
            }),
        ] {
            assert!(!query.is_plain_listing());
        }
    }

    #[test]
    fn spatial_queries_need_a_location_property() {
        let fixture = Fixture::new(false);
        let index = SearchIndex::build(
            vec![],
            fixture
                .properties
                .iter()
                .filter(|p| p.name() != "location")
                .cloned()
                .collect(),
        );
        let bbox =
            query(|q| q.bbox = Some("141,43,142,44".parse().unwrap()));
        assert!(index.search(&bbox, Visibility::All).is_err());
        let wrong = query(|q| {
            q.bbox = Some("141,43,142,44".parse().unwrap());
            q.location_property = Some("address".into());
        });
        assert!(fixture.index().search(&wrong, Visibility::All).is_err());
    }
}

#[cfg(test)]
mod numeric_tests {
    use super::*;
    use database_manager::domain::{
        DataId, DatabaseId, PropertyData, TypeDecimal,
    };
    use value_object::TenantId;
    #[test]
    fn decimal_search_orders_and_filters_numerically() {
        let tenant = TenantId::default();
        let database = DatabaseId::default();
        let property = Property::new(
            &PropertyId::default(),
            &tenant,
            &database,
            "amount",
            &PropertyType::Decimal(TypeDecimal::default()),
            false,
            0,
        );
        let row = |name: &str, value: &str| {
            Data::new(
                &DataId::default(),
                &tenant,
                &database,
                name,
                vec![PropertyData::new(&property, value.into()).unwrap()],
                chrono::Utc::now(),
                chrono::Utc::now(),
            )
            .unwrap()
        };
        let index = SearchIndex::build(
            vec![row("ten", "10"), row("two", "2"), row("negative", "-1")],
            vec![property],
        );
        let query = DataSearchQuery::parse(
            None,
            None,
            None,
            None,
            None,
            None,
            &["amount>=2".into()],
            None,
            Some("property:amount"),
        )
        .unwrap();
        let hits = index.search(&query, Visibility::All).unwrap();
        assert_eq!(
            hits.iter()
                .map(|hit| hit.data.name().to_string())
                .collect::<Vec<_>>(),
            vec!["two", "ten"]
        );
        let query = DataSearchQuery::parse(
            None,
            None,
            None,
            None,
            None,
            None,
            &["amount:2.0".into()],
            None,
            None,
        )
        .unwrap();
        assert_eq!(index.search(&query, Visibility::All).unwrap().len(), 1);
        let invalid = DataSearchQuery::parse(
            None,
            None,
            None,
            None,
            None,
            None,
            &["amount>=NaN".into()],
            None,
            None,
        )
        .unwrap();
        assert!(index.search(&invalid, Visibility::All).is_err());
    }
}
