use std::collections::HashSet;

use database_manager::domain::{
    unique_property_key_for_label, validate_property_key, DatabaseId,
    Property, PropertyId, PropertyType, TypeLocation,
};
use errors::Result;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use value_object::Identifier;

use super::remap::{dependencies, remap_type, select_items, Ids};
use super::{
    sanitize_rich_text, TemplateBody, TemplateManifest, TemplateProperty,
    TemplateRepo, TEMPLATE_SCHEMA_VERSION,
};
use crate::domain::{
    repository_view::RepositoryViewDefinition, RichTextTemplate,
};

/// What is read from a repository to publish it. There is deliberately no
/// field for its slug, records, members, sources or visibility.
#[derive(Clone, Debug)]
pub struct SourceRepo {
    pub database_id: DatabaseId,
    pub name: String,
    pub description: Option<String>,
    /// In display order.
    pub properties: Vec<Property>,
    pub views: Vec<RepositoryViewDefinition>,
    pub rich_text_templates: Vec<RichTextTemplate>,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum TemplateWarningCode {
    /// A relation to a repository that is not part of the template.
    RelationOutside,
    /// A formula or rollup whose input is not part of the template.
    ComputedInputMissing,
    /// A property managed by an integration.
    IntegrationProperty,
    /// The default place of a location property was cleared.
    DefaultLocationCleared,
    /// Part of a view was left out; `setting` says which.
    ViewSettingDropped,
    ViewDropped,
    /// Files, mentions or internal links were removed from a body.
    BodyChanged,
    BodyDropped,
}

/// Something that did not make it into the manifest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct TemplateWarning {
    pub code: TemplateWarningCode,
    /// The repository in the manifest, such as `db_1`.
    pub repo_id: String,
    /// Display name of the property, view or body.
    pub item: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setting: Option<String>,
    /// The real id of the repository that a dropped relation points at, so
    /// that the publisher can add it. Never part of the manifest.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub related_database_id: Option<String>,
}

impl TemplateWarning {
    /// In English, for clients that do not know the code.
    pub fn message(&self) -> String {
        use TemplateWarningCode as Code;
        let item = &self.item;
        match self.code {
            Code::RelationOutside => format!(
                "{item} was left out because it points at a repository outside the template"
            ),
            Code::ComputedInputMissing => format!(
                "{item} was left out because it is calculated from a property outside the template"
            ),
            Code::IntegrationProperty => format!(
                "{item} was left out because an integration manages it"
            ),
            Code::DefaultLocationCleared => {
                format!("The default location of {item} was cleared")
            }
            Code::ViewSettingDropped => format!(
                "Part of the view {item} was left out: {}",
                self.setting.as_deref().unwrap_or("settings")
            ),
            Code::ViewDropped => format!("The view {item} was left out"),
            Code::BodyChanged => format!(
                "Files, mentions or internal links were removed from {item}"
            ),
            Code::BodyDropped => {
                format!("The body template {item} could not be read")
            }
        }
    }
}

/// A slug to start from. It is made from the name, because the real slug is
/// part of the publisher's private URLs.
fn suggested_slug(
    name: &str,
    number: usize,
    used: &mut HashSet<String>,
) -> String {
    let words = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>()
        .join("-");
    // Leaves room for a suffix within the 40 characters of an Identifier.
    let base = words[..words.len().min(36)].trim_end_matches('-');
    let base = if base.parse::<Identifier>().is_ok() {
        base.to_owned()
    } else {
        format!("repo-{number}")
    };
    let mut slug = base.clone();
    let mut suffix = 2;
    while !used.insert(slug.clone()) {
        slug = format!("{base}-{suffix}");
        suffix += 1;
    }
    slug
}

/// The API key of each property. Repositories may still have keys from
/// before the current rules, which cannot be created again, so those get a
/// new one from the label.
fn property_keys(properties: &[Property]) -> Vec<String> {
    let mut used = HashSet::new();
    let mut taken = HashSet::new();
    let valid: Vec<_> = properties
        .iter()
        .map(|property| {
            let key = property.name();
            let valid = validate_property_key(key).is_ok()
                && taken.insert(key.to_ascii_lowercase());
            valid.then(|| {
                used.insert(key.clone());
                key.clone()
            })
        })
        .collect();
    properties
        .iter()
        .zip(valid)
        .map(|(property, valid)| {
            valid.unwrap_or_else(|| {
                let label = property.display_name();
                let key = unique_property_key_for_label(label, &mut used);
                if !key.to_ascii_lowercase().starts_with("ext_") {
                    return key;
                }
                // That prefix is reserved for integrations.
                unique_property_key_for_label(
                    &format!("property {label}"),
                    &mut used,
                )
            })
        })
        .collect()
}

struct Exporter {
    warnings: Vec<TemplateWarning>,
}

impl Exporter {
    fn warn(
        &mut self,
        code: TemplateWarningCode,
        repo: usize,
        item: &str,
    ) -> &mut TemplateWarning {
        self.warnings.push(TemplateWarning {
            code,
            repo_id: local_database(repo),
            item: item.to_owned(),
            setting: None,
            related_database_id: None,
        });
        self.warnings.last_mut().expect("just pushed")
    }

    /// Leave out what cannot travel, then everything computed from it.
    fn select(&mut self, sources: &mut [SourceRepo]) -> Result<()> {
        let databases: HashSet<_> =
            sources.iter().map(|s| s.database_id.clone()).collect();
        for (repo, source) in sources.iter_mut().enumerate() {
            source.properties.retain(|property| {
                let name = property.display_name();
                if property.name().to_ascii_lowercase().starts_with("ext_")
                {
                    self.warn(
                        TemplateWarningCode::IntegrationProperty,
                        repo,
                        name,
                    );
                    return false;
                }
                match property.property_type() {
                    PropertyType::Relation(relation)
                        if !databases.contains(&relation.database_id) =>
                    {
                        self.warn(
                            TemplateWarningCode::RelationOutside,
                            repo,
                            name,
                        )
                        .related_database_id =
                            Some(relation.database_id.to_string());
                        false
                    }
                    _ => true,
                }
            });
        }
        loop {
            let kept: HashSet<_> = sources
                .iter()
                .flat_map(|source| &source.properties)
                .map(|property| property.id().to_string())
                .collect();
            let mut stable = true;
            for (repo, source) in sources.iter_mut().enumerate() {
                let mut complete = Vec::new();
                for property in std::mem::take(&mut source.properties) {
                    if dependencies(property.property_type())?
                        .iter()
                        .all(|id| kept.contains(id))
                    {
                        complete.push(property);
                        continue;
                    }
                    stable = false;
                    self.warn(
                        TemplateWarningCode::ComputedInputMissing,
                        repo,
                        property.display_name(),
                    );
                }
                source.properties = complete;
            }
            if stable {
                return Ok(());
            }
        }
    }

    fn views(
        &mut self,
        repo: usize,
        source: &SourceRepo,
        ids: &Ids,
    ) -> Vec<RepositoryViewDefinition> {
        let mut views = Vec::with_capacity(source.views.len());
        for view in &source.views {
            let (mut mapped, drops) =
                view.clone().remap(ids, source.database_id.as_str());
            if mapped.validate().is_err() {
                self.warn(
                    TemplateWarningCode::ViewDropped,
                    repo,
                    &view.name,
                );
                continue;
            }
            let mut settings = vec![];
            for drop in drops.iter().filter(|drop| !drop.quiet) {
                if !settings.contains(&drop.setting) {
                    settings.push(drop.setting);
                    self.warn(
                        TemplateWarningCode::ViewSettingDropped,
                        repo,
                        &mapped.name,
                    )
                    .setting = Some(drop.setting.to_owned());
                }
            }
            views.push(mapped);
        }
        views
    }

    fn bodies(
        &mut self,
        repo: usize,
        source: &SourceRepo,
    ) -> Vec<TemplateBody> {
        let mut bodies = Vec::new();
        for body in &source.rich_text_templates {
            let clean = serde_json::from_str(body.rich_text())
                .ok()
                .and_then(|document| sanitize_rich_text(&document));
            let Some(clean) = clean else {
                self.warn(
                    TemplateWarningCode::BodyDropped,
                    repo,
                    body.name(),
                );
                continue;
            };
            if clean.changed {
                self.warn(
                    TemplateWarningCode::BodyChanged,
                    repo,
                    body.name(),
                );
            }
            bodies.push(TemplateBody {
                name: body.name().trim().to_owned(),
                rich_text: clean.document,
            });
        }
        bodies
    }
}

fn local_database(repo: usize) -> String {
    format!("db_{}", repo + 1)
}

/// Copy the structure of the sources, which the caller must be allowed to
/// publish. The result has passed [`TemplateManifest::plan`].
pub fn export_manifest(
    mut sources: Vec<SourceRepo>,
) -> Result<(TemplateManifest, Vec<TemplateWarning>)> {
    let mut exporter = Exporter { warnings: vec![] };
    exporter.select(&mut sources)?;

    let mut ids = Ids::default();
    for (repo, source) in sources.iter().enumerate() {
        ids.add_database(
            source.database_id.as_str(),
            &local_database(repo).parse()?,
        )?;
    }
    let mut local_ids = Vec::with_capacity(sources.len());
    for (repo, source) in sources.iter().enumerate() {
        let mut local = Vec::with_capacity(source.properties.len());
        for (index, property) in source.properties.iter().enumerate() {
            let number = format!("{}_{}", repo + 1, index + 1);
            let id: PropertyId = format!("prop_{number}").parse()?;
            ids.add_property(
                source.database_id.as_str(),
                property.id().as_str(),
                property.property_type(),
                &id,
            )?;
            for (index, item) in
                select_items(property.property_type()).iter().enumerate()
            {
                ids.add_option(
                    property.id().as_str(),
                    item.id().as_str(),
                    &format!("op_{number}_{}", index + 1).parse()?,
                )?;
            }
            local.push(id);
        }
        local_ids.push(local);
    }

    let mut slugs = HashSet::new();
    let mut repos = Vec::with_capacity(sources.len());
    for (repo, source) in sources.iter().enumerate() {
        let mut properties = Vec::with_capacity(source.properties.len());
        let keys = property_keys(&source.properties);
        for ((property, id), key) in
            source.properties.iter().zip(&local_ids[repo]).zip(keys)
        {
            let cleared = PropertyType::Location(TypeLocation::default());
            let property_type = match property.property_type() {
                location @ PropertyType::Location(_)
                    if location != &cleared =>
                {
                    exporter.warn(
                        TemplateWarningCode::DefaultLocationCleared,
                        repo,
                        property.display_name(),
                    );
                    cleared
                }
                property_type => remap_type(property_type, &ids)?,
            };
            properties.push(TemplateProperty {
                id: id.to_string(),
                name: key,
                display_name: property.display_name().clone(),
                typ: property_type.to_string(),
                meta: property_type.get_meta()?,
            });
        }
        repos.push(TemplateRepo {
            id: local_database(repo),
            slug: suggested_slug(&source.name, repo + 1, &mut slugs),
            name: source.name.clone(),
            description: source
                .description
                .clone()
                .filter(|text| !text.trim().is_empty()),
            properties,
            views: exporter.views(repo, source, &ids),
            rich_text_templates: exporter.bodies(repo, source),
        });
    }

    let manifest = TemplateManifest {
        schema_version: TEMPLATE_SCHEMA_VERSION,
        repos,
    };
    manifest.plan()?;
    Ok((manifest, exporter.warnings))
}
