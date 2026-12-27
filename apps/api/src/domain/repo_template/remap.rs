use std::collections::HashMap;

use database_manager::domain::{
    DatabaseId, FormulaExpr, PropertyId, PropertyKind, PropertyType,
    SelectItem, SelectItemId, TypeFormula, TypeMultiSelect, TypeRelation,
    TypeRollup, TypeSelect,
};
use errors::{Error, Result};

/// What an old id refers to. The owners are old ids as well, so a mapping
/// also says whether, for example, an option belongs to a given property.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IdKind {
    Database,
    Property {
        database: String,
        kind: PropertyKind,
        /// The related database of a relation.
        target: Option<String>,
    },
    Option {
        property: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MappedId {
    id: String,
    kind: IdKind,
}

impl MappedId {
    /// The new id.
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn kind(&self) -> &IdKind {
        &self.kind
    }
}

/// Old ids to new ones for a whole set of repositories, so that ids that
/// point into another repository need no special treatment. Publishing maps
/// real ids to local ones, installing does the reverse.
#[derive(Clone, Debug, Default)]
pub struct Ids(HashMap<String, MappedId>);

impl Ids {
    pub fn get(&self, old: &str) -> Option<&MappedId> {
        self.0.get(old)
    }

    /// Fails when the old id is already there.
    fn insert(
        &mut self,
        old: &str,
        id: String,
        kind: IdKind,
    ) -> Result<()> {
        if self
            .0
            .insert(old.to_owned(), MappedId { id, kind })
            .is_some()
        {
            return Err(Error::bad_request(format!(
                "Invalid template: the id {old} is used more than once"
            )));
        }
        Ok(())
    }

    pub fn add_database(
        &mut self,
        old: &str,
        new: &DatabaseId,
    ) -> Result<()> {
        self.insert(old, new.to_string(), IdKind::Database)
    }

    /// `property_type` is the type before it is mapped.
    pub fn add_property(
        &mut self,
        database: &str,
        old: &str,
        property_type: &PropertyType,
        new: &PropertyId,
    ) -> Result<()> {
        let target = match property_type {
            PropertyType::Relation(relation) => {
                Some(relation.database_id.to_string())
            }
            _ => None,
        };
        self.insert(
            old,
            new.to_string(),
            IdKind::Property {
                database: database.to_owned(),
                kind: property_type.kind(),
                target,
            },
        )
    }

    pub fn add_option(
        &mut self,
        property: &str,
        old: &str,
        new: &SelectItemId,
    ) -> Result<()> {
        self.insert(
            old,
            new.to_string(),
            IdKind::Option {
                property: property.to_owned(),
            },
        )
    }

    fn property(&self, old: &str) -> Result<String> {
        self.get(old)
            .filter(|new| matches!(new.kind, IdKind::Property { .. }))
            .map(|new| new.id.clone())
            .ok_or_else(|| {
                Error::bad_request(format!("Unknown property {old}"))
            })
    }
}

pub(super) fn select_items(property_type: &PropertyType) -> &[SelectItem] {
    match property_type {
        PropertyType::Select(TypeSelect { items })
        | PropertyType::MultiSelect(TypeMultiSelect { items }) => items,
        _ => &[],
    }
}

/// Ids of the properties that must exist before this one.
pub(super) fn dependencies(
    property_type: &PropertyType,
) -> Result<Vec<String>> {
    Ok(match property_type {
        PropertyType::Formula(formula) => {
            formula.expression.dependencies()?.into_iter().collect()
        }
        PropertyType::Rollup(rollup) => vec![
            rollup.relation_property_id.clone(),
            rollup.target_property_id.clone(),
        ],
        _ => vec![],
    })
}

/// Rewrite every id in a property's configuration.
pub fn remap_type(
    property_type: &PropertyType,
    ids: &Ids,
) -> Result<PropertyType> {
    // Bounds the depth of a formula before it is walked below.
    property_type.validate()?;
    let items = || {
        select_items(property_type)
            .iter()
            .map(|item| {
                let old = item.id().as_str();
                let new = ids
                    .get(old)
                    .filter(|new| matches!(new.kind, IdKind::Option { .. }))
                    .ok_or_else(|| {
                        Error::bad_request(format!("Unknown option {old}"))
                    })?;
                Ok(SelectItem::new(
                    new.id.parse()?,
                    item.key().clone(),
                    item.name().clone(),
                ))
            })
            .collect::<Result<Vec<_>>>()
    };
    Ok(match property_type {
        PropertyType::Relation(TypeRelation {
            database_id,
            parent,
        }) => {
            let new = ids
                .get(database_id.as_str())
                .filter(|new| new.kind == IdKind::Database)
                .ok_or_else(|| {
                    Error::bad_request(format!(
                        "Unknown repository {database_id}"
                    ))
                })?;
            PropertyType::Relation(TypeRelation {
                database_id: new.id.parse()?,
                parent: *parent,
            })
        }
        PropertyType::Select(_) => {
            PropertyType::Select(TypeSelect::new(items()?))
        }
        PropertyType::MultiSelect(_) => {
            PropertyType::MultiSelect(TypeMultiSelect::new(items()?))
        }
        PropertyType::Formula(TypeFormula {
            expression,
            decimal,
        }) => PropertyType::Formula(TypeFormula {
            expression: remap_expression(expression, ids)?,
            decimal: decimal.clone(),
        }),
        PropertyType::Rollup(TypeRollup {
            relation_property_id,
            target_property_id,
            function,
            decimal,
        }) => PropertyType::Rollup(TypeRollup {
            relation_property_id: ids.property(relation_property_id)?,
            target_property_id: ids.property(target_property_id)?,
            function: *function,
            decimal: decimal.clone(),
        }),
        // Listed so that a new type has to be considered here.
        PropertyType::String
        | PropertyType::Integer
        | PropertyType::Html
        | PropertyType::Markdown
        | PropertyType::Id(_)
        | PropertyType::Location(_)
        | PropertyType::Date(_)
        | PropertyType::Image
        | PropertyType::RichText
        | PropertyType::Boolean
        | PropertyType::Member
        | PropertyType::Decimal(_)
        | PropertyType::Quantity(_) => property_type.clone(),
    })
}

fn remap_expression(
    expression: &FormulaExpr,
    ids: &Ids,
) -> Result<FormulaExpr> {
    use FormulaExpr as E;
    let map = |expression: &FormulaExpr| {
        remap_expression(expression, ids).map(Box::new)
    };
    Ok(match expression {
        E::Literal { value } => E::Literal {
            value: value.clone(),
        },
        E::Property { id } => E::Property {
            id: ids.property(id)?,
        },
        E::Add { left, right } => E::Add {
            left: map(left)?,
            right: map(right)?,
        },
        E::Subtract { left, right } => E::Subtract {
            left: map(left)?,
            right: map(right)?,
        },
        E::Multiply { left, right } => E::Multiply {
            left: map(left)?,
            right: map(right)?,
        },
        E::Divide { left, right } => E::Divide {
            left: map(left)?,
            right: map(right)?,
        },
        E::Equal { left, right } => E::Equal {
            left: map(left)?,
            right: map(right)?,
        },
        E::LessThan { left, right } => E::LessThan {
            left: map(left)?,
            right: map(right)?,
        },
        E::If {
            condition,
            then,
            otherwise,
        } => E::If {
            condition: map(condition)?,
            then: map(then)?,
            otherwise: map(otherwise)?,
        },
        E::Round { value, scale } => E::Round {
            value: map(value)?,
            scale: *scale,
        },
    })
}
