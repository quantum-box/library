use std::collections::{HashMap, HashSet};

use database_manager::domain::{
    AddPropertyCommand, DatabaseId, PropertyDefinition, PropertyId,
    PropertySchema, PropertyType, SelectItemId, TypeLocation,
};
use errors::{Error, Result};
use value_object::{Identifier, LongText, TenantId, Text};

use super::remap::{dependencies, remap_type, select_items, Ids};
use super::{
    sanitize_rich_text, TemplateManifest, TemplateProperty, TemplateRepo,
    TEMPLATE_SCHEMA_VERSION,
};
use crate::domain::repository_view::RepositoryViewDefinition;

const MAX_REPOS: usize = 10;
const MAX_PROPERTIES_PER_REPO: usize = 51;
const MAX_PROPERTIES: usize = 150;
const MAX_OPTIONS: usize = 200;
const MAX_VIEWS: usize = 20;
const MAX_BODIES: usize = 20;
pub const MAX_MANIFEST_BYTES: usize = 1024 * 1024;
/// `repos.description` is a TEXT column.
const MAX_DESCRIPTION_BYTES: usize = 65_535;
const MAX_BODY_NAME_CHARS: usize = 255;

/// One property to create. The indexes point into the manifest.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub repo: usize,
    pub property: usize,
    /// Still with the manifest's ids.
    pub property_type: PropertyType,
}

fn invalid(message: impl std::fmt::Display) -> Error {
    Error::bad_request(format!("Invalid template: {message}"))
}

/// The error of a rule that a real schema change applies as well. Always the
/// publisher's or the caller's mistake here, whatever its original status.
fn rejected(
    repo: &TemplateRepo,
    item: &str,
    error: impl std::fmt::Display,
) -> Error {
    invalid(format!("{} / {item}: {error}", repo.name))
}

/// `db_1`, `prop_1_2` or `op_1_2_3`. The numbers are kept short so that no
/// real id can pass.
fn is_local_id(id: &str, prefix: &str, numbers: usize) -> bool {
    id.strip_prefix(prefix).is_some_and(|rest| {
        rest.split('_').count() == numbers
            && rest.split('_').all(|part| {
                (1..=5).contains(&part.len())
                    && part.bytes().all(|b| b.is_ascii_digit())
            })
    })
}

fn within(count: usize, max: usize, what: &str) -> Result<()> {
    if count > max {
        return Err(invalid(format!(
            "at most {max} {what} are allowed, but there are {count}"
        )));
    }
    Ok(())
}

impl TemplateProperty {
    /// The type with the manifest's ids. Only the exact encoding that the
    /// property API returns is accepted, so that `meta` cannot carry
    /// anything a reviewer would not see.
    fn parse_type(&self) -> Result<PropertyType> {
        let property_type =
            PropertyType::from_input(&self.typ, self.meta.clone())?;
        if property_type.get_meta()? != self.meta {
            return Err(Error::bad_request("unexpected property settings"));
        }
        if matches!(&property_type, PropertyType::Location(location)
            if location != &TypeLocation::default())
        {
            return Err(Error::bad_request(
                "a default location is not allowed",
            ));
        }
        for item in select_items(&property_type) {
            if !is_local_id(item.id().as_str(), "op_", 3) {
                return Err(Error::bad_request("invalid option id"));
            }
            // Deserializing a Text does not check it.
            Text::new(item.name().as_str()).map_err(Error::bad_request)?;
        }
        Ok(property_type)
    }
}

impl TemplateManifest {
    pub fn repo_names(&self) -> Vec<&str> {
        self.repos.iter().map(|repo| repo.name.as_str()).collect()
    }

    /// Check everything that an install relies on, and return the order in
    /// which the properties can be created. A manifest that passes can be
    /// installed as far as the schema rules are concerned. Safe to call with
    /// untrusted input.
    pub fn plan(&self) -> Result<Vec<Step>> {
        self.check_shape()?;
        let types = self.parse_types()?;
        let steps = self.order(types)?;
        let ids = self.dry_run(&steps)?;
        for repo in 0..self.repos.len() {
            self.remap_views(repo, &ids)?;
        }
        Ok(steps)
    }

    fn check_shape(&self) -> Result<()> {
        if self.schema_version != TEMPLATE_SCHEMA_VERSION {
            return Err(invalid("unsupported schema version"));
        }
        if self.repos.is_empty() {
            return Err(invalid("at least one repository is required"));
        }
        within(self.repos.len(), MAX_REPOS, "repositories")?;
        let total = self.repos.iter().map(|r| r.properties.len()).sum();
        within(total, MAX_PROPERTIES, "properties")?;

        let mut slugs = HashSet::new();
        for repo in &self.repos {
            if !is_local_id(&repo.id, "db_", 1) {
                return Err(invalid("invalid repository id"));
            }
            Text::new(&repo.name).map_err(invalid)?;
            repo.slug
                .parse::<Identifier>()
                .map_err(|e| rejected(repo, "slug", e))?;
            if !slugs.insert(repo.slug.to_ascii_lowercase()) {
                return Err(invalid(format!(
                    "the slug {} is used more than once",
                    repo.slug
                )));
            }
            if let Some(description) = &repo.description {
                LongText::new(description)
                    .map_err(|e| rejected(repo, "description", e))?;
                within(
                    description.len(),
                    MAX_DESCRIPTION_BYTES,
                    "bytes of description",
                )?;
            }
            within(
                repo.properties.len(),
                MAX_PROPERTIES_PER_REPO,
                "properties per repository",
            )?;
            within(repo.views.len(), MAX_VIEWS, "views per repository")?;
            within(
                repo.rich_text_templates.len(),
                MAX_BODIES,
                "body templates per repository",
            )?;
            repo.check_bodies()?;
        }

        let size = serde_json::to_vec(self).map_err(invalid)?.len();
        within(size, MAX_MANIFEST_BYTES, "bytes")
    }

    fn parse_types(&self) -> Result<Vec<Vec<PropertyType>>> {
        self.repos
            .iter()
            .map(|repo| {
                repo.properties
                    .iter()
                    .map(|property| {
                        if !is_local_id(&property.id, "prop_", 2) {
                            return Err(invalid("invalid property id"));
                        }
                        if property
                            .name
                            .to_ascii_lowercase()
                            .starts_with("ext_")
                        {
                            return Err(rejected(
                                repo,
                                &property.name,
                                "names starting with 'ext_' are reserved",
                            ));
                        }
                        let property_type =
                            property.parse_type().map_err(|e| {
                                rejected(repo, &property.name, e)
                            })?;
                        within(
                            select_items(&property_type).len(),
                            MAX_OPTIONS,
                            "options per property",
                        )?;
                        Ok(property_type)
                    })
                    .collect()
            })
            .collect()
    }

    /// Slots follow the order of creation, so each repository is worked
    /// through from the top. A property is taken out of turn only when every
    /// repository is waiting for another one.
    fn order(&self, types: Vec<Vec<PropertyType>>) -> Result<Vec<Step>> {
        let mut waiting = Vec::with_capacity(types.len());
        for (repo, types) in types.into_iter().enumerate() {
            let mut queue = Vec::with_capacity(types.len());
            for (property, property_type) in types.into_iter().enumerate() {
                let needs = dependencies(&property_type)?;
                queue.push((
                    needs,
                    Step {
                        repo,
                        property,
                        property_type,
                    },
                ));
            }
            waiting.push(queue);
        }

        let mut done = HashSet::<&str>::new();
        let mut steps = Vec::new();
        while waiting.iter().any(|queue| !queue.is_empty()) {
            let ready = |(needs, _): &(Vec<String>, Step)| {
                needs.iter().all(|id| done.contains(id.as_str()))
            };
            let next = waiting
                .iter()
                .position(|queue| queue.first().is_some_and(ready))
                .map(|repo| (repo, 0))
                .or_else(|| {
                    waiting.iter().enumerate().find_map(|(repo, queue)| {
                        Some((repo, queue.iter().position(ready)?))
                    })
                });
            let Some((repo, index)) = next else {
                return Err(invalid(
                    "a formula or rollup refers to a missing property or to itself",
                ));
            };
            let (_, step) = waiting[repo].remove(index);
            done.insert(&self.repos[repo].properties[step.property].id);
            steps.push(step);
        }
        Ok(steps)
    }

    /// Run every step against an in-memory schema, with the same rules as
    /// the real one.
    fn dry_run(&self, steps: &[Step]) -> Result<Ids> {
        let tenant = TenantId::default();
        let databases: Vec<_> =
            self.repos.iter().map(|_| DatabaseId::default()).collect();
        let mut ids = self.allocate_ids(&databases)?;
        let mut schemas: Vec<Vec<PropertyDefinition>> =
            vec![vec![]; databases.len()];
        let mut created = HashMap::new();
        for step in steps {
            let repo = &self.repos[step.repo];
            let property = &repo.properties[step.property];
            let add = || {
                let property_type = self.remap_property(step, &ids)?;
                if let PropertyType::Rollup(rollup) = &property_type {
                    let find = |id: &str| {
                        created
                            .get(id)
                            .map(PropertyDefinition::to_property)
                            .unwrap_or_else(|| {
                                Err(Error::bad_request("unknown property"))
                            })
                    };
                    rollup.validate_target(
                        &find(&rollup.relation_property_id)?,
                        &find(&rollup.target_property_id)?,
                    )?;
                }
                let mutation = PropertySchema::plan_addition(
                    &schemas[step.repo],
                    &AddPropertyCommand::new_with_display_name(
                        &tenant,
                        &databases[step.repo],
                        &property.name,
                        &property.display_name,
                        &property_type,
                    ),
                )?;
                Ok::<_, Error>(mutation.into_parts().0)
            };
            let definition =
                add().map_err(|e| rejected(repo, &property.name, e))?;
            self.add_created(step, definition.id(), &mut ids)?;
            created.insert(definition.id().to_string(), definition.clone());
            schemas[step.repo].push(definition);
        }
        Ok(ids)
    }

    /// The id map to start an install with: the given databases, one for
    /// each repository in order, and a new id for every option.
    pub fn allocate_ids(&self, databases: &[DatabaseId]) -> Result<Ids> {
        if databases.len() != self.repos.len() {
            return Err(Error::internal_server_error(
                "one database per template repository is required",
            ));
        }
        let mut ids = Ids::default();
        for (repo, database) in self.repos.iter().zip(databases) {
            ids.add_database(&repo.id, database)?;
        }
        for property in self.repos.iter().flat_map(|r| &r.properties) {
            let property_type = property.parse_type()?;
            for item in select_items(&property_type) {
                ids.add_option(
                    &property.id,
                    item.id().as_str(),
                    &SelectItemId::default(),
                )?;
            }
        }
        Ok(ids)
    }

    /// The type to create for a step. All earlier steps must have been
    /// recorded with [`Self::add_created`].
    pub fn remap_property(
        &self,
        step: &Step,
        ids: &Ids,
    ) -> Result<PropertyType> {
        remap_type(&step.property_type, ids)
    }

    /// Record the id that the created property was given.
    pub fn add_created(
        &self,
        step: &Step,
        created: &PropertyId,
        ids: &mut Ids,
    ) -> Result<()> {
        let repo = &self.repos[step.repo];
        ids.add_property(
            &repo.id,
            &repo.properties[step.property].id,
            &step.property_type,
            created,
        )
    }

    /// The views of one repository with the new ids. Every step must have
    /// been recorded. Nothing may be lost: a view that does not fit was not
    /// made by [`super::export_manifest`].
    pub fn remap_views(
        &self,
        repo: usize,
        ids: &Ids,
    ) -> Result<Vec<RepositoryViewDefinition>> {
        let repo = &self.repos[repo];
        repo.views
            .iter()
            .map(|view| {
                let (mut mapped, drops) = view.clone().remap(ids, &repo.id);
                if let Some(drop) = drops.first() {
                    return Err(rejected(
                        repo,
                        &view.name,
                        format!(
                            "unsupported view setting {}",
                            drop.setting
                        ),
                    ));
                }
                mapped
                    .validate()
                    .map_err(|e| rejected(repo, &view.name, e))?;
                Ok(mapped)
            })
            .collect()
    }
}

impl TemplateRepo {
    fn check_bodies(&self) -> Result<()> {
        // The table has a unique, case-insensitive key on the name.
        let mut names = HashSet::new();
        for body in &self.rich_text_templates {
            let name = &body.name;
            if name.trim().is_empty()
                || name.trim() != name
                || name.chars().count() > MAX_BODY_NAME_CHARS
                || name.chars().any(char::is_control)
            {
                return Err(rejected(self, name, "invalid name"));
            }
            if !names.insert(name.to_lowercase()) {
                return Err(rejected(
                    self,
                    name,
                    "the name is used more than once",
                ));
            }
            if sanitize_rich_text(&body.rich_text)
                .is_none_or(|clean| clean.document != body.rich_text)
            {
                return Err(rejected(
                    self,
                    name,
                    "the document has unsupported content",
                ));
            }
        }
        Ok(())
    }
}
