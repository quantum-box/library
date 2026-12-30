//! Create every repository of a template, or none of them.
//!
//! The schema and the repositories live in different databases, so there is
//! no transaction around it all. A database without a repository row cannot
//! be reached, so everything is prepared first, and one transaction that
//! writes all the repository rows makes the result visible.
use super::{
    create_repo::{
        ensure_creator_owner_access, revoke_creator_owner_access,
    },
    repo_templates::{
        organization, visible_template, RepoTemplateStore, TemplateCaller,
    },
    GetOrganizationByUsernameQuery,
};
use crate::domain::{
    repo_template::{Step, TemplateBody, TemplateManifest},
    repository_view::RepositoryViewDefinition,
    Repo, RepoId, RepoRepository,
};
use database_manager::{
    domain::{DatabaseId, PropertyId, PropertyType},
    usecase::{
        CreateDatabaseInputData, DeleteDatabaseInputData,
        DeletePropertyInputData,
    },
    AddPropertyInputData,
};
use errors::{Error, Result};
use serde::{Deserialize, Serialize};
use std::{
    backtrace::Backtrace, collections::HashSet, future::Future, sync::Arc,
    time::Duration,
};
use tachyon_sdk::auth::MultiTenancy;
use utoipa::ToSchema;
use value_object::{Identifier, LongText, TenantId, Text};

const MAX_ATTEMPTS: u64 = 5;
/// How sqlx prints the MySQL error. Its type is lost on the way here.
const DEADLOCK: &str = "1213 (40001)";

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallTemplateRepo {
    /// The repository in the template, such as `db_1`.
    pub id: String,
    pub name: String,
    pub slug: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallTemplate {
    pub template_id: String,
    /// The revision that the user looked at.
    pub revision: u32,
    /// One entry for each repository of the template.
    pub repos: Vec<InstallTemplateRepo>,
    #[serde(default)]
    pub is_public: bool,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTemplateRepo {
    pub template_repo_id: String,
    pub id: String,
    pub name: String,
    pub username: String,
}

/// A repository that is ready to be made visible.
#[derive(Debug)]
pub struct NewRepo {
    pub repo: Repo,
    pub views: Vec<RepositoryViewDefinition>,
    pub bodies: Vec<TemplateBody>,
}

#[cfg_attr(test, mockall::automock)]
#[async_trait::async_trait]
pub trait TemplateInstallStore: Send + Sync + std::fmt::Debug {
    /// Write all the repositories in one transaction.
    async fn commit(&self, org: &TenantId, repos: &[NewRepo])
        -> Result<()>;
    /// Whether a commit that returned an error took effect after all.
    async fn is_committed(
        &self,
        org: &TenantId,
        repo: &RepoId,
    ) -> Result<bool>;
}

/// The client finds the taken slugs by looking for each requested slug as a
/// whole word in the message, so no other word may equal a requested slug.
/// That includes the prefix that `Error::conflict` adds.
fn conflict(words: &str, named: &[&str], requested: &[String]) -> Error {
    let ambiguous = words
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| requested.iter().any(|s| s.eq_ignore_ascii_case(word)));
    let words = if ambiguous { "" } else { words };
    Error::Conflict {
        message: format!("{words}{}", named.join(", ")),
        backtrace: Backtrace::disabled(),
    }
}

/// Names every requested slug that exists already.
pub fn taken_slugs_conflict(
    requested: &[String],
    existing: &[String],
) -> Option<Error> {
    let taken: Vec<_> = requested
        .iter()
        .filter(|slug| {
            existing.iter().any(|e| e.eq_ignore_ascii_case(slug))
        })
        .map(String::as_str)
        .collect();
    (!taken.is_empty())
        .then(|| conflict("Already in use: ", &taken, requested))
}

/// What has to be removed when an install does not go through.
#[derive(Debug, Default)]
struct Created {
    databases: Vec<DatabaseId>,
    /// Properties that refer to others. They block deleting a database, and
    /// each other, so they go first.
    dependents: Vec<(DatabaseId, PropertyId)>,
    /// Indexes of the repositories with an owner grant.
    grants: Vec<usize>,
    /// The repositories exist, or nobody can tell.
    keep: bool,
}

struct Install<'a> {
    caller: &'a TemplateCaller,
    scope: MultiTenancy,
    org: &'a TenantId,
    manifest: &'a TemplateManifest,
    steps: Vec<Step>,
    repos: Vec<Repo>,
    databases: Vec<DatabaseId>,
}

#[derive(Debug, derive_new::new)]
pub struct InstallRepoTemplate {
    orgs: Arc<dyn GetOrganizationByUsernameQuery>,
    repos: Arc<dyn RepoRepository>,
    database: Arc<database_manager::App>,
    templates: Arc<dyn RepoTemplateStore>,
    store: Arc<dyn TemplateInstallStore>,
}

impl InstallRepoTemplate {
    /// Must run to the end, so the caller has to protect it from the client
    /// closing the connection.
    #[tracing::instrument(
        name = "InstallRepoTemplate::execute",
        skip_all,
        fields(org, template_id = %input.template_id)
    )]
    pub async fn execute(
        &self,
        caller: &TemplateCaller,
        org: &str,
        input: InstallTemplate,
    ) -> Result<Vec<InstalledTemplateRepo>> {
        caller.require_user()?;
        let org = organization(self.orgs.as_ref(), org).await?;
        let scope = caller
            .authorize(
                &org,
                &["library:CreateRepo", "library:DatabaseAddProperty"],
            )
            .await?;

        let slugs: Vec<String> =
            input.repos.iter().map(|repo| repo.slug.clone()).collect();
        let template =
            visible_template(self.templates.as_ref(), &input.template_id)
                .await?;
        if template.card.revision != input.revision {
            return Err(conflict("The template changed", &[], &slugs));
        }
        let manifest = template.manifest;
        let steps = manifest.plan()?;

        let databases: Vec<_> = manifest
            .repos
            .iter()
            .map(|_| DatabaseId::default())
            .collect();
        let repos = new_repos(&org, &manifest, &input, &databases)?;
        let existing: Vec<String> = self
            .repos
            .find_all(org.id())
            .await?
            .iter()
            .map(|repo| repo.username().to_string())
            .collect();
        if let Some(conflict) = taken_slugs_conflict(&slugs, &existing) {
            return Err(conflict);
        }

        // If the process dies, this line is what identifies the databases
        // that no repository belongs to.
        tracing::info!(
            org_id = %org.id(),
            template_id = %template.card.id,
            revision = template.card.revision,
            repo_ids = ?ids(repos.iter().map(Repo::id)),
            database_ids = ?ids(&databases),
            "installing a repository template"
        );
        let install = Install {
            caller,
            scope,
            org: org.id(),
            manifest: &manifest,
            steps,
            repos,
            databases,
        };
        let mut created = Created::default();
        if let Err(error) = self.create(&install, &mut created).await {
            if !created.keep {
                self.remove(&install, &created).await;
            }
            return Err(error);
        }
        Ok(manifest
            .repos
            .iter()
            .zip(&install.repos)
            .map(|(template, repo)| InstalledTemplateRepo {
                template_repo_id: template.id.clone(),
                id: repo.id().to_string(),
                name: repo.name().to_string(),
                username: repo.username().to_string(),
            })
            .collect())
    }

    async fn create(
        &self,
        install: &Install<'_>,
        created: &mut Created,
    ) -> Result<()> {
        let Install {
            caller,
            scope,
            org,
            manifest,
            steps,
            repos,
            databases,
        } = install;
        let executor = caller.executor.as_ref();
        let mut ids = manifest.allocate_ids(databases)?;
        for (repo, database) in repos.iter().zip(databases) {
            // Recorded first: a failed call may still have created it.
            created.databases.push(database.clone());
            self.database
                .create_database()
                .execute(CreateDatabaseInputData {
                    executor,
                    multi_tenancy: scope,
                    tenant_id: org,
                    name: repo.name().as_str(),
                    database_id: Some(database),
                })
                .await
                .map_err(unexpected)?;
        }
        for step in steps {
            let database = &databases[step.repo];
            let template =
                &manifest.repos[step.repo].properties[step.property];
            let property_type = manifest.remap_property(step, &ids)?;
            let depends = matches!(
                property_type,
                PropertyType::Relation(_)
                    | PropertyType::Formula(_)
                    | PropertyType::Rollup(_)
            );
            let add_property = self.database.add_property();
            let property = retry_deadlock(|| {
                add_property.execute(AddPropertyInputData {
                    executor,
                    multi_tenancy: scope,
                    tenant_id: org,
                    database_id: database,
                    display_name: Some(&template.display_name),
                    name: &template.name,
                    property_type: property_type.clone(),
                })
            })
            .await
            .map_err(unexpected)?;
            if depends {
                created
                    .dependents
                    .push((database.clone(), property.id().clone()));
            }
            manifest.add_created(step, property.id(), &mut ids)?;
        }

        let mut new = Vec::with_capacity(repos.len());
        for (index, repo) in repos.iter().enumerate() {
            new.push(NewRepo {
                repo: repo.clone(),
                views: manifest.remap_views(index, &ids)?,
                bodies: manifest.repos[index].rich_text_templates.clone(),
            });
        }

        for (index, repo) in repos.iter().enumerate() {
            let granted = ensure_creator_owner_access(
                caller.auth.as_ref(),
                executor,
                scope,
                executor.get_id(),
                repo,
            )
            .await;
            // A failed call may still have attached it.
            if !matches!(granted, Ok(false)) {
                created.grants.push(index);
            }
            granted?;
        }

        let committed =
            retry_deadlock(|| self.store.commit(org, &new)).await;
        let Err(error) = committed else {
            return Ok(());
        };
        match self.store.is_committed(org, repos[0].id()).await {
            Ok(true) => Ok(()),
            Ok(false) => Err(error),
            Err(lookup) => {
                tracing::error!(
                    org_id = %org,
                    error = ?lookup,
                    "cannot tell whether a template install was committed; nothing is cleaned up"
                );
                created.keep = true;
                Err(error)
            }
        }
    }

    /// Best effort. Whatever stays behind cannot be reached by anyone.
    async fn remove(&self, install: &Install<'_>, created: &Created) {
        let executor = install.caller.executor.as_ref();
        let scope = &install.scope;
        let tenant_id = install.org.to_string();
        let failed = |what: &str, id: &str, result: Result<()>| match result
        {
            Err(error) if !error.is_not_found() => tracing::error!(
                org_id = %tenant_id,
                id,
                error = ?error,
                "a failed template install left {what} behind"
            ),
            _ => {}
        };
        for (database, property) in created.dependents.iter().rev() {
            let delete = self.database.delete_property_usecase();
            let input = DeletePropertyInputData {
                executor,
                multi_tenancy: scope,
                tenant_id: &tenant_id,
                database_id: database.as_str(),
                property_id: property.as_str(),
            };
            let result = retry_deadlock(|| delete.execute(&input)).await;
            failed("a property", property.as_str(), result.map(drop));
        }
        for database in &created.databases {
            let delete = self.database.delete_database_usecase();
            let input = DeleteDatabaseInputData {
                executor,
                multi_tenancy: scope,
                tenant_id: &tenant_id,
                database_id: database.as_str(),
            };
            let result = retry_deadlock(|| delete.execute(&input)).await;
            failed("a database", database.as_str(), result.map(drop));
        }
        for repo in created.grants.iter().map(|&i| &install.repos[i]) {
            let result = revoke_creator_owner_access(
                install.caller.auth.as_ref(),
                executor,
                scope,
                executor.get_id(),
                repo,
            )
            .await;
            failed("an owner grant", repo.id().as_str(), result);
        }
    }
}

/// Installs that run at the same time write next to each other in the same
/// indexes, so MySQL can still pick one of them to end a deadlock. It rolls
/// the whole transaction back, which makes repeating it safe.
pub(crate) async fn retry_deadlock<T, F>(
    mut run: impl FnMut() -> F,
) -> Result<T>
where
    F: Future<Output = Result<T>>,
{
    let mut attempt = 1;
    loop {
        match run().await {
            Err(Error::InternalServerError { message, .. })
                if attempt < MAX_ATTEMPTS && message.contains(DEADLOCK) =>
            {
                tokio::time::sleep(Duration::from_millis(20 * attempt))
                    .await;
                attempt += 1;
            }
            result => return result,
        }
    }
}

fn ids<T: ToString>(ids: impl IntoIterator<Item = T>) -> Vec<String> {
    ids.into_iter().map(|id| id.to_string()).collect()
}

/// The template has passed every schema rule by now. A refusal is not the
/// caller's doing, and must not look like a conflict they could resolve.
fn unexpected(error: Error) -> Error {
    match error {
        Error::ServiceUnavailable { .. } => error,
        error => Error::internal_server_error(error),
    }
}

/// The repositories to create, in the order of the template.
fn new_repos(
    org: &crate::domain::Organization,
    manifest: &TemplateManifest,
    input: &InstallTemplate,
    databases: &[DatabaseId],
) -> Result<Vec<Repo>> {
    if input.repos.len() != manifest.repos.len() {
        return Err(Error::bad_request(
            "Every repository of the template needs one name and slug",
        ));
    }
    let mut slugs = HashSet::new();
    manifest
        .repos
        .iter()
        .zip(databases)
        .map(|(template, database)| {
            let target = input
                .repos
                .iter()
                .find(|target| target.id == template.id)
                .ok_or_else(|| {
                    Error::bad_request(format!(
                        "A name and slug are missing for {}",
                        template.id
                    ))
                })?;
            let slug: Identifier = target.slug.parse()?;
            if !slugs.insert(slug.to_string().to_ascii_lowercase()) {
                return Err(Error::bad_request(format!(
                    "The slug {slug} is used more than once"
                )));
            }
            let description = template
                .description
                .as_deref()
                .map(LongText::new)
                .transpose()
                .map_err(Error::bad_request)?;
            Ok(Repo::new(
                &RepoId::default(),
                org.id(),
                org.username(),
                &Text::new(target.name.trim())
                    .map_err(Error::bad_request)?,
                &slug,
                input.is_public,
                description,
                vec![database.clone()],
                vec![],
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(ToString::to_string).collect()
    }

    fn message(error: Error) -> String {
        match error {
            Error::Conflict { message, .. } => message,
            error => panic!("{error:?}"),
        }
    }

    #[test]
    fn a_conflict_names_the_taken_slugs_and_no_other_requested_one() {
        let existing = strings(&["Issues", "cycles", "other"]);
        let taken = |requested: &[&str]| {
            taken_slugs_conflict(&strings(requested), &existing)
                .map(message)
        };
        assert_eq!(taken(&["projects"]), None);
        assert_eq!(
            taken(&["issues", "projects", "cycles"]).unwrap(),
            "Already in use: issues, cycles"
        );
        // "already" and "use" are free, but would read as taken.
        assert_eq!(taken(&["use", "issues"]).unwrap(), "issues");
        assert_eq!(
            taken(&["conflict", "issues"]).unwrap(),
            "Already in use: issues"
        );

        let changed = |requested: &[&str]| {
            message(conflict(
                "The template changed",
                &[],
                &strings(requested),
            ))
        };
        assert_eq!(changed(&["issues"]), "The template changed");
        assert_eq!(changed(&["template", "issues"]), "");
    }

    #[tokio::test]
    async fn only_a_deadlock_is_retried() {
        for (message, expected) in [
            ("error returned from database: 1213 (40001): Deadlock found", 3),
            ("error returned from database: 1062 (23000): Duplicate", 1),
        ] {
            let mut calls = 0;
            let result = retry_deadlock(|| {
                calls += 1;
                let done = calls == 3;
                async move {
                    if done {
                        Ok(())
                    } else {
                        Err(Error::internal_server_error(message))
                    }
                }
            })
            .await;
            assert_eq!(result.is_ok(), expected == 3);
            assert_eq!(calls, expected);
        }
    }
}
