use super::{
    run_git, stale, unavailable, Artifacts, Checkout, GitRemote, RepoId,
    LOCAL_REF,
};
use errors::Result;
use serde::Serialize;

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct GitRevision {
    #[schema(required = true)]
    pub head: Option<String>,
    pub markdown_count: usize,
    pub notebook_count: usize,
}

/// A snapshot of the validated revision. No destination grant or write is
/// made until this exists, including for a repository with no commits.
pub(crate) struct VerifiedMain(Option<Checkout>);

impl Artifacts {
    pub(crate) async fn revision(
        &self,
        repo: &RepoId,
    ) -> Result<GitRevision> {
        let files = self.list(repo, true).await?;
        Ok(GitRevision {
            head: files.head,
            markdown_count: files.paths.len(),
            notebook_count: files.notebooks.map_or(0, |files| files.len()),
        })
    }

    /// Read main exactly once under the transfer lock. A move keeps the
    /// original remote, including any other refs. A fork copies the entire
    /// reachable history of main without re-encoding notebooks or Markdown.
    pub(crate) async fn verify_main(
        &self,
        source: &RepoId,
        expected: Option<&str>,
    ) -> Result<VerifiedMain> {
        let Some(remote) = self.repository(source).await? else {
            return if expected.is_none() {
                Ok(VerifiedMain(None))
            } else {
                Err(stale())
            };
        };
        let git = self.access(source, remote, "read").await?;
        let checkout = run_git(move || git.fetch()).await?;
        checkout.require_head(expected)?;
        Ok(VerifiedMain(checkout.head.map(|_| checkout)))
    }

    pub(crate) async fn fork_main(
        &self,
        snapshot: VerifiedMain,
        dest: &RepoId,
    ) -> Result<()> {
        let Some(checkout) = snapshot.0 else {
            return Ok(());
        };
        let remote = self.provision(dest, false).await?;
        let fork = self.access(dest, remote, "write").await?;
        run_git(move || checkout.fork_into(&fork)).await
    }
}

impl Checkout {
    fn require_head(&self, expected: Option<&str>) -> Result<()> {
        if self.head.map(|head| head.to_string()).as_deref() != expected {
            return Err(stale());
        }
        Ok(())
    }

    fn fork_into(&self, fork: &GitRemote) -> Result<()> {
        let head = self.head.ok_or_else(stale)?;
        self.repo
            .reference(LOCAL_REF, head, false, "Fork main")
            .map_err(unavailable)?;
        fork.push(&self.repo, None)?;
        // A successful transport alone doesn't establish which ref was set.
        fork.fetch()?.require_head(Some(&head.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo_backend::artifacts::{tests::serve_git, SaveMarkdown};
    use errors::Error;
    use git2::Oid;

    #[tokio::test]
    async fn fork_retains_main_history_and_is_independently_editable() {
        let source_dir = tempfile::tempdir().unwrap();
        let fork_dir = tempfile::tempdir().unwrap();
        let (source, a) = serve_git(source_dir.path()).await;
        let (fork, b) = serve_git(fork_dir.path()).await;
        run_git(move || {
            let change = |body: &str, create| SaveMarkdown {
                path: "notes/測定.md".into(),
                markdown: body.into(),
                expected_head: None,
                create,
            };
            source.fetch()?.require_head(None)?;
            let first = source.save(change("one", true), None)?;
            let parent = Oid::from_str(&first.head).unwrap();
            let second = source.save(change("two", false), Some(parent))?;
            let checkout = source.fetch()?;
            assert!(matches!(
                checkout.require_head(Some(&first.head)),
                Err(Error::Conflict { .. })
            ));
            assert!(checkout.require_head(None).is_err());
            checkout.require_head(Some(&second.head))?;
            checkout.fork_into(&fork)?;
            let copy = fork.fetch()?;
            assert_eq!(copy.head, checkout.head);
            let commit = copy.repo.find_commit(copy.head.unwrap()).unwrap();
            assert_eq!(commit.parent(0).unwrap().id(), parent);

            let third = fork.save(change("fork only", false), copy.head)?;
            assert!(source.fetch()?.fork_into(&fork).is_err());
            source.fetch()?.require_head(Some(&second.head))?;
            fork.fetch()?.require_head(Some(&third.head))
        })
        .await
        .unwrap();
        a.abort();
        b.abort();
    }
}
