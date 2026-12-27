use std::sync::Arc;

use async_trait::async_trait;
use integration_domain::{
    ExternalChangeType, ExternalObjectLink, ExternalObjectLinkRepository,
    ExternalScope, ExternalSyncBinding, ExternalSyncBindingRepository,
    ExternalSyncBindingStatus, ExternalSyncPolicy, InboundChangeSet,
    InboundChangeSetRepository, LibraryDataId, LibraryRepoId,
    OAuthProvider,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use value_object::TenantId;

use inbound_sync_domain::{ConnectionRepository, SyncStateRepository};

use super::{GitHubChangeSetInput, GitHubChangeSetSink, GitHubClient};

fn is_webhook_echo(
    link: Option<&ExternalObjectLink>,
    external_revision: &str,
) -> bool {
    link.and_then(ExternalObjectLink::last_accepted_external_revision)
        .is_some_and(|revision| revision == external_revision)
}

/// Whether the file, as it stood before this event, is no longer the content
/// Library last accepted or delivered.
///
/// Revisions are commits, so they differ whenever anything else in the
/// repository was committed in between. Only different content means a change
/// to this file was missed.
async fn missed_a_file_change(
    github: &dyn GitHubClient,
    tenant_id: &TenantId,
    repository: &str,
    path: &str,
    link: &ExternalObjectLink,
    base_revision: &str,
) -> errors::Result<bool> {
    let Some(accepted_revision) = link.last_accepted_external_revision()
    else {
        return Ok(false);
    };
    if accepted_revision == base_revision {
        return Ok(false);
    }
    let Some(base) =
        content_hash_at(github, tenant_id, repository, path, base_revision)
            .await?
    else {
        return Ok(true);
    };
    let accepted = match link.base_content_hash() {
        Some(hash) => Some(hash.to_owned()),
        // Links migrated from the legacy sync state carry no hash.
        None => {
            content_hash_at(
                github,
                tenant_id,
                repository,
                path,
                accepted_revision,
            )
            .await?
        }
    };
    Ok(accepted.as_deref() != Some(base.as_str()))
}

/// `None` when the file does not exist at `revision`.
async fn content_hash_at(
    github: &dyn GitHubClient,
    tenant_id: &TenantId,
    repository: &str,
    path: &str,
    revision: &str,
) -> errors::Result<Option<String>> {
    match github
        .get_file_content(tenant_id, repository, path, revision)
        .await
    {
        Ok(content) => {
            Ok(Some(format!("{:x}", Sha256::digest(content.as_bytes()))))
        }
        Err(errors::Error::NotFound { .. }) => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn github_external_scope(
    repository: &str,
    branch: &str,
    path_pattern: Option<&str>,
) -> errors::Result<ExternalScope> {
    ExternalScope::new(json!({
        "repository": repository,
        "ref": branch,
        "path_pattern": path_pattern,
    }))
}

#[derive(Debug, Clone)]
pub struct DefaultGitHubChangeSetSink {
    bindings: Arc<dyn ExternalSyncBindingRepository>,
    links: Arc<dyn ExternalObjectLinkRepository>,
    change_sets: Arc<dyn InboundChangeSetRepository>,
    connections: Arc<dyn ConnectionRepository>,
    sync_states: Arc<dyn SyncStateRepository>,
    github: Arc<dyn GitHubClient>,
}

impl DefaultGitHubChangeSetSink {
    pub fn new(
        bindings: Arc<dyn ExternalSyncBindingRepository>,
        links: Arc<dyn ExternalObjectLinkRepository>,
        change_sets: Arc<dyn InboundChangeSetRepository>,
        connections: Arc<dyn ConnectionRepository>,
        sync_states: Arc<dyn SyncStateRepository>,
        github: Arc<dyn GitHubClient>,
    ) -> Self {
        Self {
            bindings,
            links,
            change_sets,
            connections,
            sync_states,
            github,
        }
    }
}

#[async_trait]
impl GitHubChangeSetSink for DefaultGitHubChangeSetSink {
    async fn capture(
        &self,
        input: GitHubChangeSetInput<'_>,
    ) -> errors::Result<bool> {
        let repo_id = input.endpoint.repository_id().ok_or_else(|| {
            errors::Error::invalid(
                "GitHub external sync requires a Library repository",
            )
        })?;
        let path_pattern = match input.endpoint.config() {
            inbound_sync_domain::ProviderConfig::Github {
                path_pattern,
                ..
            } => path_pattern.as_deref(),
            _ => None,
        };
        let scope = github_external_scope(
            input.repository,
            input.branch,
            path_pattern,
        )?;
        let library_repo_id = LibraryRepoId::parse(repo_id)?;
        let binding = match self
            .bindings
            .find_by_scope(
                input.endpoint.tenant_id(),
                &library_repo_id,
                OAuthProvider::Github,
                &scope,
            )
            .await?
        {
            Some(binding) => binding,
            None => {
                // Phase-4 cutover parity: endpoint-based GitHub sync existed
                // before bindings did. Materialize the equivalent binding on
                // the first inbound event so deployment does not require a
                // flag day or make existing endpoints stop receiving.
                let connection = self
                    .connections
                    .find_active_by_tenant(input.endpoint.tenant_id())
                    .await?
                    .into_iter()
                    .find(|connection| {
                        connection.provider() == OAuthProvider::Github
                    })
                    .ok_or_else(|| {
                        errors::Error::service_unavailable(
                            "An active GitHub connection is required to migrate the webhook endpoint",
                        )
                    })?;
                let binding = ExternalSyncBinding::create(
                    input.endpoint.tenant_id().clone(),
                    library_repo_id,
                    OAuthProvider::Github,
                    connection.id().clone(),
                    scope,
                    "markdown_document",
                    json!({"content": "body"}),
                )?;
                self.bindings.save(&binding).await?;
                binding
            }
        };
        if binding.status() != ExternalSyncBindingStatus::Active
            || binding.inbound_policy() == ExternalSyncPolicy::Disabled
        {
            return Err(errors::Error::service_unavailable(
                "GitHub external sync binding is paused",
            ));
        }

        let lookup_path = input.previous_path.unwrap_or(input.path);
        let mut link = self
            .links
            .find_by_external_object(
                input.endpoint.tenant_id(),
                binding.id(),
                lookup_path,
            )
            .await?;
        if link.is_none() {
            // Preserve the existing record identity and accepted revisions
            // when this path was already managed by the legacy SyncState.
            let legacy_external_id =
                format!("{}:{}", input.repository, lookup_path);
            if let Some(state) = self
                .sync_states
                .find_by_external_id(
                    input.endpoint.id(),
                    &legacy_external_id,
                )
                .await?
            {
                let migrated = ExternalObjectLink::new(
                    binding.id().clone(),
                    LibraryDataId::parse(state.data_id().to_owned())?,
                    lookup_path,
                    state.external_version().map(str::to_owned),
                    state.local_version().map(str::to_owned),
                    None,
                )?;
                self.links
                    .save(input.endpoint.tenant_id(), &migrated)
                    .await?;
                link = Some(migrated);
            }
        }
        if is_webhook_echo(link.as_ref(), input.external_revision) {
            tracing::debug!(
                path = input.path,
                revision = input.external_revision,
                "skipping external sync webhook echo"
            );
            return Ok(false);
        }
        let change_type = if input.previous_path.is_some() {
            ExternalChangeType::Rename
        } else if input.content.is_some() {
            ExternalChangeType::Upsert
        } else {
            ExternalChangeType::Tombstone
        };
        let mut change_set = InboundChangeSet::create(
            input.endpoint.tenant_id().clone(),
            binding.id().clone(),
            link.as_ref().map(|link| link.data_id().clone()),
            input.path,
            input.external_revision,
            input.base_external_revision.map(str::to_owned),
            change_type,
            json!({
                "repository": input.repository,
                "ref": input.branch,
                "path": input.path,
                "previous_path": input.previous_path,
                "content": input.content,
            }),
        )?;
        if let (Some(link), Some(base_revision)) =
            (&link, input.base_external_revision)
        {
            if missed_a_file_change(
                self.github.as_ref(),
                input.endpoint.tenant_id(),
                input.repository,
                lookup_path,
                link,
                base_revision,
            )
            .await?
            {
                change_set.mark_conflict(
                    "the file changed on GitHub after the last accepted revision",
                )?;
            }
        }
        self.change_sets.save(&change_set).await?;
        Ok(link.is_none())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use integration_domain::{
        ExternalObjectLink, ExternalSyncBindingId, LibraryDataId,
    };
    use sha2::{Digest, Sha256};
    use value_object::TenantId;

    use super::super::{GitHubClient, PullRequestFile, RepositoryContent};
    use super::{is_webhook_echo, missed_a_file_change};

    const PATH: &str = "external-sync/plt-4534.md";

    fn link(
        accepted_revision: &str,
        base_content_hash: Option<String>,
    ) -> ExternalObjectLink {
        ExternalObjectLink::new(
            ExternalSyncBindingId::generate(),
            LibraryDataId::parse("data_01m2cwdray4z9e24srvmnwm9v1")
                .expect("data id"),
            PATH,
            Some(accepted_revision.to_string()),
            Some("2".to_string()),
            base_content_hash,
        )
        .expect("link")
    }

    #[test]
    fn accepted_external_revision_identifies_webhook_echo() {
        let link = link("outbound-commit", None);

        assert!(is_webhook_echo(Some(&link), "outbound-commit"));
        assert!(!is_webhook_echo(Some(&link), "next-provider-commit"));
        assert!(!is_webhook_echo(None, "outbound-commit"));
    }

    /// The file's content by commit; any other commit does not have it.
    #[derive(Debug)]
    struct FileHistory(HashMap<&'static str, &'static str>);

    #[async_trait::async_trait]
    impl GitHubClient for FileHistory {
        async fn get_file_content(
            &self,
            _tenant_id: &TenantId,
            _repo: &str,
            path: &str,
            revision: &str,
        ) -> errors::Result<String> {
            assert_eq!(path, PATH);
            if revision == "unavailable" {
                return Err(errors::Error::service_unavailable("GitHub"));
            }
            self.0
                .get(revision)
                .map(|content| content.to_string())
                .ok_or_else(|| errors::Error::not_found("file"))
        }
        async fn get_pr_files(
            &self,
            _tenant_id: &TenantId,
            _repo: &str,
            _pr_number: u64,
        ) -> errors::Result<Vec<PullRequestFile>> {
            unreachable!()
        }
        async fn list_repository_contents(
            &self,
            _tenant_id: &TenantId,
            _repo: &str,
            _branch: &str,
            _pattern: Option<&str>,
        ) -> errors::Result<Vec<RepositoryContent>> {
            unreachable!()
        }
    }

    async fn missed(
        link: &ExternalObjectLink,
        base_revision: &str,
    ) -> errors::Result<bool> {
        let history = FileHistory(HashMap::from([
            ("accepted", "v1"),
            ("unrelated-commit", "v1"),
            ("missed-edit", "v2"),
        ]));
        missed_a_file_change(
            &history,
            &TenantId::default(),
            "owner/repo",
            PATH,
            link,
            base_revision,
        )
        .await
    }

    #[tokio::test]
    async fn only_a_missed_change_to_the_file_is_a_conflict() {
        let hash = format!("{:x}", Sha256::digest("v1".as_bytes()));
        for link in [link("accepted", Some(hash)), link("accepted", None)] {
            assert!(!missed(&link, "accepted").await.unwrap());
            assert!(!missed(&link, "unrelated-commit").await.unwrap());
            assert!(missed(&link, "missed-edit").await.unwrap());
            assert!(missed(&link, "file-absent").await.unwrap());
            // Not a verdict: the durable job has to try again.
            assert!(missed(&link, "unavailable").await.is_err());
        }
    }
}
