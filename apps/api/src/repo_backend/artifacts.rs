use std::{cell::Cell, path::Path, sync::LazyLock, time::Duration};

use errors::{Error, Result};
use git2::{
    build::TreeUpdateBuilder, ErrorCode, FileMode, Oid, Repository,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use url::Url;

use crate::domain::RepoId;

mod fork;
mod import;
pub(crate) use fork::GitRevision;
pub(crate) use import::{ImportNotebooks, ImportedNotebooks};

const BRANCH: &str = "refs/heads/main";
const LOCAL_REF: &str = "refs/heads/library-edit";
const MAX_MARKDOWN_BYTES: usize = 1024 * 1024;
// Leave room for JSON framing and normalized cells in the Cloud response.
const MAX_NOTEBOOK_BYTES: usize = 4 * 1024 * 1024;
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .expect("initialize Cloudflare HTTP client")
});

pub(crate) struct Artifacts {
    account: String,
    namespace: String,
    api_token: String,
}

#[derive(Deserialize)]
struct Envelope<T> {
    result: Option<T>,
    success: bool,
}

#[derive(Deserialize)]
struct Remote {
    remote: String,
}

#[derive(Deserialize)]
struct WriteToken {
    plaintext: String,
}

#[derive(Default, Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownTree {
    head: Option<String>,
    paths: Vec<String>,
    /// Only present for signed-in readers who request notebook paths.
    #[serde(skip_serializing_if = "Option::is_none")]
    notebooks: Option<Vec<String>>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct NotebookFile {
    head: String,
    notebook: library_notebook::Contents,
}

/// A complete ordered list of references and inserted cells. Existing
/// sources are optional. Omitted indices are deletions.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SaveNotebook {
    path: String,
    expected_head: String,
    message: String,
    cells: Vec<NotebookCellEdit>,
}

// Unlike the desktop IPC, the Git API never accepts outputs, metadata,
// attachments, IDs or a client-supplied commit author.
#[derive(Deserialize, utoipa::ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum NotebookCellEdit {
    Existing {
        index: usize,
        source: Option<String>,
    },
    Code {
        source: String,
    },
    Markdown {
        source: String,
    },
}

impl From<NotebookCellEdit> for library_notebook::CellEdit {
    fn from(edit: NotebookCellEdit) -> Self {
        match edit {
            NotebookCellEdit::Existing { index, source } => {
                Self::Existing {
                    index,
                    source,
                    result: None,
                }
            }
            NotebookCellEdit::Code { source } => Self::Code {
                source,
                result: None,
            },
            NotebookCellEdit::Markdown { source } => {
                Self::Markdown { source }
            }
        }
    }
}

impl SaveNotebook {
    fn validate(&self) -> Result<Oid> {
        require_notebook_path(&self.path)?;
        require_message(&self.message)?;
        parse_head(&self.expected_head)
    }
}

fn require_message(message: &str) -> Result<()> {
    let subject = message.trim();
    if subject.is_empty()
        || subject.chars().count() > 256
        || message.chars().any(char::is_control)
    {
        return Err(Error::bad_request(
            "Enter a single-line commit message of up to 256 characters",
        ));
    }
    Ok(())
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownFile {
    head: String,
    markdown: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(crate) struct SaveMarkdown {
    pub path: String,
    pub markdown: String,
    pub expected_head: Option<String>,
    #[serde(default)]
    pub create: bool,
}

impl Artifacts {
    pub fn from_env() -> Result<Self> {
        let missing = || {
            Error::service_unavailable(
                "Library Git Server is not configured",
            )
        };
        let account = std::env::var("LIBRARY_ARTIFACTS_ACCOUNT_ID")
            .map_err(|_| missing())?;
        let api_token = std::env::var("LIBRARY_ARTIFACTS_API_TOKEN")
            .map_err(|_| missing())?;
        let namespace = std::env::var("LIBRARY_ARTIFACTS_NAMESPACE")
            .unwrap_or_else(|_| "library".to_owned());
        if account.len() != 32
            || !account
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || api_token.trim().is_empty()
            || !(2..=63).contains(&namespace.len())
            || !namespace.as_bytes()[0].is_ascii_alphanumeric()
            || !namespace
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(missing());
        }
        Ok(Self {
            account,
            namespace,
            api_token,
        })
    }

    fn endpoint(&self, path: &str) -> String {
        format!(
            "https://api.cloudflare.com/client/v4/accounts/{}/artifacts/namespaces/{}/{}",
            self.account, self.namespace, path
        )
    }

    async fn repository(&self, repo: &RepoId) -> Result<Option<Remote>> {
        let response = HTTP
            .get(self.endpoint(&format!("repos/{repo}")))
            .bearer_auth(&self.api_token)
            .send()
            .await
            .map_err(unavailable)?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        decode(response).await.map(Some)
    }

    async fn provision(
        &self,
        repo: &RepoId,
        allow_existing: bool,
    ) -> Result<Remote> {
        let response = HTTP.post(self.endpoint("repos"))
            .bearer_auth(&self.api_token)
            .json(&serde_json::json!({ "name": repo.to_string(), "default_branch": "main" }))
            .send().await.map_err(unavailable)?;
        if response.status().is_success() {
            return decode(response).await;
        }
        if !allow_existing {
            // Forks never reuse or push into another repository.
            return Err(unavailable(response.status()));
        }
        // Concurrent first saves can both attempt provisioning. The remote
        // name is derived from the same immutable Library Repo ID.
        self.repository(repo)
            .await?
            .ok_or_else(|| unavailable(response.status()))
    }

    async fn token(&self, repo: &RepoId, scope: &str) -> Result<String> {
        let response = HTTP.post(self.endpoint("tokens"))
            .bearer_auth(&self.api_token)
            .json(&serde_json::json!({ "repo": repo.to_string(), "scope": scope, "ttl": 300 }))
            .send().await.map_err(unavailable)?;
        Ok(decode::<WriteToken>(response).await?.plaintext)
    }

    async fn access(
        &self,
        repo: &RepoId,
        remote: Remote,
        scope: &str,
    ) -> Result<GitRemote> {
        let url = Url::parse(&remote.remote).map_err(unavailable)?;
        let host = format!("{}.artifacts.cloudflare.net", self.account);
        let path = format!("/git/{}/{repo}.git", self.namespace);
        if url.scheme() != "https"
            || url.host_str() != Some(host.as_str())
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != path
        {
            return Err(unavailable("unexpected Artifacts Git remote"));
        }
        Ok(GitRemote {
            url: remote.remote,
            token: self.token(repo, scope).await?,
        })
    }

    pub async fn list(
        &self,
        repo: &RepoId,
        include_notebooks: bool,
    ) -> Result<MarkdownTree> {
        let Some(remote) = self.repository(repo).await? else {
            return Ok(MarkdownTree::default());
        };
        let git = self.access(repo, remote, "read").await?;
        run_git(move || git.fetch()?.list(include_notebooks)).await
    }

    async fn reader(&self, repo: &RepoId) -> Result<GitRemote> {
        let remote =
            self.repository(repo).await?.ok_or_else(file_missing)?;
        self.access(repo, remote, "read").await
    }

    pub async fn read(
        &self,
        repo: &RepoId,
        path: String,
    ) -> Result<MarkdownFile> {
        require_path(&path)?;
        let git = self.reader(repo).await?;
        run_git(move || {
            let checkout = git.fetch()?;
            let (head, blob) = checkout.blob(
                &path,
                MAX_MARKDOWN_BYTES,
                "This Markdown file exceeds 1 MiB",
            )?;
            let markdown = std::str::from_utf8(blob.content())
                .map_err(|_| Error::bad_request("Markdown must be UTF-8"))?
                .to_owned();
            Ok(MarkdownFile { head, markdown })
        })
        .await
    }

    pub async fn read_notebook(
        &self,
        repo: &RepoId,
        path: String,
    ) -> Result<NotebookFile> {
        require_notebook_path(&path)?;
        let git = self.reader(repo).await?;
        run_git(move || git.fetch()?.notebook(&path)).await
    }

    pub async fn save_notebook(
        &self,
        repo: &RepoId,
        change: SaveNotebook,
    ) -> Result<NotebookFile> {
        let expected = change.validate()?;
        let remote = self.repository(repo).await?.ok_or_else(stale)?;
        let git = self.access(repo, remote, "write").await?;
        run_git(move || git.save_notebook(change, expected)).await
    }

    pub async fn save(
        &self,
        repo: &RepoId,
        change: SaveMarkdown,
    ) -> Result<MarkdownFile> {
        require_path(&change.path)?;
        if change.markdown.len() > MAX_MARKDOWN_BYTES {
            return Err(Error::bad_request(
                "Markdown must be at most 1 MiB",
            ));
        }
        let expected = change
            .expected_head
            .as_deref()
            .map(parse_head)
            .transpose()?;
        let git = self.writer(repo, expected).await?;
        run_git(move || git.save(change, expected)).await
    }

    async fn writer(
        &self,
        repo: &RepoId,
        expected: Option<Oid>,
    ) -> Result<GitRemote> {
        let remote = match self.repository(repo).await? {
            Some(remote) => remote,
            None if expected.is_none() => {
                self.provision(repo, true).await?
            }
            None => return Err(stale()),
        };
        self.access(repo, remote, "write").await
    }
}

struct GitRemote {
    url: String,
    token: String,
}

struct Checkout {
    repo: Repository,
    head: Option<Oid>,
    _dir: tempfile::TempDir,
}

impl Checkout {
    fn base_tree(&self) -> Result<git2::Tree<'_>> {
        match self.head {
            Some(head) => self.tree(head),
            None => self
                .repo
                .treebuilder(None)
                .and_then(|tree| tree.write())
                .and_then(|id| self.repo.find_tree(id))
                .map_err(unavailable),
        }
    }

    fn tree(&self, head: Oid) -> Result<git2::Tree<'_>> {
        self.repo
            .find_commit(head)
            .map_err(unavailable)?
            .tree()
            .map_err(unavailable)
    }

    fn list(&self, include_notebooks: bool) -> Result<MarkdownTree> {
        let Some(head) = self.head else {
            return Ok(MarkdownTree::default());
        };
        let tree = self.tree(head)?;
        let mut files = MarkdownTree {
            head: Some(head.to_string()),
            paths: Vec::new(),
            notebooks: include_notebooks.then(Vec::new),
        };
        tree.walk(git2::TreeWalkMode::PreOrder, |directory, entry| {
            if matches!(entry.filemode(), 0o100644 | 0o100755) {
                if let Some(name) = entry.name() {
                    let path = format!("{directory}{name}");
                    if valid_path(&path) {
                        files.paths.push(path);
                    } else if let Some(notebooks) = &mut files.notebooks {
                        if valid_notebook_path(&path) {
                            notebooks.push(path);
                        }
                    }
                }
            }
            git2::TreeWalkResult::Ok
        })
        .map_err(unavailable)?;
        files.paths.sort();
        if let Some(notebooks) = &mut files.notebooks {
            notebooks.sort();
        }
        Ok(files)
    }

    fn blob(
        &self,
        path: &str,
        limit: usize,
        oversized: &str,
    ) -> Result<(String, git2::Blob<'_>)> {
        let head = self.head.ok_or_else(file_missing)?;
        let entry = self.tree(head)?.get_path(Path::new(path)).map_err(
            |error| {
                if error.code() == ErrorCode::NotFound {
                    file_missing()
                } else {
                    unavailable(error)
                }
            },
        )?;
        if !matches!(entry.filemode(), 0o100644 | 0o100755) {
            return Err(file_missing());
        }
        let (size, kind) = self
            .repo
            .odb()
            .map_err(unavailable)?
            .read_header(entry.id())
            .map_err(unavailable)?;
        if kind != git2::ObjectType::Blob {
            return Err(file_missing());
        }
        if size > limit {
            return Err(Error::bad_request(oversized));
        }
        let blob = self.repo.find_blob(entry.id()).map_err(unavailable)?;
        Ok((head.to_string(), blob))
    }

    fn notebook_blob(
        &self,
        path: &str,
    ) -> Result<(String, git2::Blob<'_>)> {
        self.blob(path, MAX_NOTEBOOK_BYTES, "This notebook exceeds 4 MiB")
    }

    fn notebook(&self, path: &str) -> Result<NotebookFile> {
        let (head, blob) = self.notebook_blob(path)?;
        let notebook =
            library_notebook::parse(blob.content()).ok_or_else(|| {
                Error::bad_request(
                    "Expected a Jupyter notebook in nbformat 4",
                )
            })?;
        Ok(NotebookFile { head, notebook })
    }
}

impl GitRemote {
    fn fetch(&self) -> Result<Checkout> {
        let dir = tempfile::tempdir().map_err(unavailable)?;
        let repo =
            Repository::init_bare(dir.path()).map_err(unavailable)?;
        let head = {
            let auth = format!("Authorization: Bearer {}", self.token);
            let mut remote =
                repo.remote_anonymous(&self.url).map_err(unavailable)?;
            let mut options = git2::FetchOptions::new();
            // Artifacts returns an invalid packet line to libgit2's shallow
            // fetch. Fetch the main branch without tags.
            options
                .custom_headers(&[&auth])
                .follow_redirects(git2::RemoteRedirect::None)
                .download_tags(git2::AutotagOption::None);
            remote
                .fetch(
                    &["refs/heads/main:refs/heads/main"],
                    Some(&mut options),
                    None,
                )
                .map_err(unavailable)?;
            match repo.refname_to_id(BRANCH) {
                Ok(oid) => Some(oid),
                Err(error) if error.code() == ErrorCode::NotFound => None,
                Err(error) => return Err(unavailable(error)),
            }
        };
        Ok(Checkout {
            repo,
            head,
            _dir: dir,
        })
    }

    fn save(
        &self,
        change: SaveMarkdown,
        expected: Option<Oid>,
    ) -> Result<MarkdownFile> {
        let checkout = self.fetch()?;
        if checkout.head != expected {
            return Err(stale());
        }
        let commit = self.commit_file(
            &checkout,
            &change.path,
            change.markdown.as_bytes(),
            change.create,
            &format!("Save {}", change.path),
        )?;
        Ok(MarkdownFile {
            head: commit.to_string(),
            markdown: change.markdown,
        })
    }

    fn save_notebook(
        &self,
        change: SaveNotebook,
        expected: Oid,
    ) -> Result<NotebookFile> {
        let checkout = self.fetch()?;
        if checkout.head != Some(expected) {
            return Err(stale());
        }
        // Reconstruct from this exact Git blob, never the lossy preview.
        let (_, original) = checkout.notebook_blob(&change.path)?;
        let invalid =
            || Error::bad_request("Invalid notebook or cell edits");
        library_notebook::parse(original.content()).ok_or_else(invalid)?;
        let bytes = library_notebook::encode(
            original.content(),
            change.cells.into_iter().map(Into::into).collect(),
        )
        .map_err(|_| invalid())?;
        if bytes.len() > MAX_NOTEBOOK_BYTES {
            return Err(Error::bad_request("This notebook exceeds 4 MiB"));
        }
        if bytes == original.content() {
            return Err(Error::bad_request(
                "No notebook changes to commit",
            ));
        }
        let notebook =
            library_notebook::parse(&bytes).ok_or_else(invalid)?;
        let commit = self.commit_file(
            &checkout,
            &change.path,
            &bytes,
            false,
            change.message.trim(),
        )?;
        Ok(NotebookFile {
            head: commit.to_string(),
            notebook,
        })
    }

    fn commit_file(
        &self,
        checkout: &Checkout,
        path: &str,
        bytes: &[u8],
        create: bool,
        message: &str,
    ) -> Result<Oid> {
        let repo = &checkout.repo;
        let tree = checkout.base_tree()?;
        let path = Path::new(path);
        let current = match tree.get_path(path) {
            Ok(entry)
                if matches!(entry.filemode(), 0o100644 | 0o100755) =>
            {
                Some(entry)
            }
            Ok(_) => {
                return Err(Error::conflict(
                    "Path is occupied by a non-file Git entry",
                ))
            }
            Err(error) if error.code() == ErrorCode::NotFound => None,
            Err(error) => return Err(unavailable(error)),
        };
        if create && current.is_some() {
            return Err(Error::conflict(
                "A Markdown file already exists at this path",
            ));
        }
        if !create && current.is_none() {
            return Err(file_missing());
        }
        let blob = repo.blob(bytes).map_err(unavailable)?;
        let mode = match &current {
            Some(entry) if entry.filemode() == 0o100755 => {
                FileMode::BlobExecutable
            }
            _ => FileMode::Blob,
        };
        let updated = TreeUpdateBuilder::new()
            .upsert(path, blob, mode)
            .create_updated(repo, &tree)
            .map_err(|_| {
                Error::conflict(
                    "The file path conflicts with another Git entry",
                )
            })?;
        self.commit_tree(checkout, updated, message)
    }

    fn commit_tree(
        &self,
        checkout: &Checkout,
        updated: Oid,
        message: &str,
    ) -> Result<Oid> {
        let repo = &checkout.repo;
        let expected = checkout.head;
        let parent = expected
            .map(|oid| repo.find_commit(oid))
            .transpose()
            .map_err(unavailable)?;
        let updated = repo.find_tree(updated).map_err(unavailable)?;
        let author =
            git2::Signature::now("Library", "library@quantum-box.com")
                .map_err(unavailable)?;
        let parents: Vec<_> = parent.iter().collect();
        let commit = repo
            .commit(
                Some(LOCAL_REF),
                &author,
                &author,
                message,
                &updated,
                &parents,
            )
            .map_err(unavailable)?;
        self.push(repo, expected)?;
        Ok(commit)
    }

    fn push(&self, repo: &Repository, expected: Option<Oid>) -> Result<()> {
        let rejected = Cell::new(false);
        let acknowledged = Cell::new(false);
        let mut callbacks = git2::RemoteCallbacks::new();
        callbacks.push_negotiation(|updates| {
            // libgit2's src() is the old OID advertised by receive-pack.
            if matches!(updates, [update] if update.dst_refname() == Some(BRANCH) && update.src() == expected.unwrap_or_else(Oid::zero)) {
                Ok(())
            } else {
                rejected.set(true);
                Err(git2::Error::from_str("branch changed during push"))
            }
        });
        callbacks.push_update_reference(|reference, status| {
            if reference == BRANCH && status.is_none() {
                acknowledged.set(true);
            } else if status.is_some_and(|reason| {
                reason.contains("failed to update ref")
                    || reason.contains("stale")
            }) {
                rejected.set(true);
            }
            Ok(())
        });
        let auth = format!("Authorization: Bearer {}", self.token);
        let mut options = git2::PushOptions::new();
        options.custom_headers(&[&auth]).remote_callbacks(callbacks);
        let mut remote =
            repo.remote_anonymous(&self.url).map_err(unavailable)?;
        let result = remote.push(
            &["refs/heads/library-edit:refs/heads/main"],
            Some(&mut options),
        );
        if rejected.get()
            || result.as_ref().is_err_and(|error| {
                error.code() == ErrorCode::NotFastForward
            })
        {
            return Err(stale());
        }
        result.map_err(unavailable)?;
        if !acknowledged.get() {
            return Err(unavailable(
                "Artifacts did not acknowledge the Git branch update",
            ));
        }
        Ok(())
    }
}

async fn decode<T: DeserializeOwned>(
    response: reqwest::Response,
) -> Result<T> {
    let envelope = response
        .error_for_status()
        .map_err(unavailable)?
        .json::<Envelope<T>>()
        .await
        .map_err(unavailable)?;
    match (envelope.success, envelope.result) {
        (true, Some(result)) => Ok(result),
        _ => Err(unavailable(
            "Artifacts API returned an unsuccessful result",
        )),
    }
}

async fn run_git<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(unavailable)?
}

fn valid_path(path: &str) -> bool {
    valid_document_path(path, ".md")
}

fn valid_notebook_path(path: &str) -> bool {
    valid_document_path(path, ".ipynb")
}

fn valid_document_path(path: &str, extension: &str) -> bool {
    path.len() <= 1024
        && path
            .get(path.len().saturating_sub(extension.len())..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && !part.eq_ignore_ascii_case(".git")
        })
}

fn parse_head(sha: &str) -> Result<Oid> {
    let invalid = || Error::bad_request("Expected a full Git commit SHA");
    if sha.len() != 40 {
        return Err(invalid());
    }
    Oid::from_str(sha)
        .ok()
        .filter(|oid| !oid.is_zero())
        .ok_or_else(invalid)
}

fn require_notebook_path(path: &str) -> Result<()> {
    if valid_notebook_path(path) {
        Ok(())
    } else {
        Err(Error::bad_request(
            "Enter a relative notebook path ending in .ipynb",
        ))
    }
}

fn require_path(path: &str) -> Result<()> {
    if valid_path(path) {
        Ok(())
    } else {
        Err(Error::bad_request(
            "Enter a relative Markdown path ending in .md",
        ))
    }
}

fn unavailable(_cause: impl std::fmt::Display) -> Error {
    // libgit2/HTTP errors can carry URLs or an upstream response. Keep
    // server-side credentials and provider internals out of client errors.
    Error::service_unavailable(
        "Library Git Server is temporarily unavailable",
    )
}

fn file_missing() -> Error {
    Error::not_found("Git file not found")
}

fn stale() -> Error {
    Error::conflict(
        "The Git branch changed. Reload the file before saving again.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Bytes,
        http::{HeaderMap, Method, Uri},
    };
    use std::{
        io::Write,
        path::PathBuf,
        process::{Command, Stdio},
        sync::Arc,
    };

    #[test]
    fn notebook_paths_never_pass_the_markdown_read_or_write_guards() {
        assert!(valid_notebook_path("docs/計算.IPYNB"));
        assert!(require_path("docs/計算.IPYNB").is_err());
        for path in [
            "note.md",
            "/a.ipynb",
            "a/../b.ipynb",
            ".GIT/a.ipynb",
            "a//b.ipynb",
            "a\\b.ipynb",
            "a\0.ipynb",
            "a.ipynb.html",
        ] {
            assert!(!valid_notebook_path(path), "{path}");
        }
        assert!(!valid_notebook_path(&format!(
            "{}.ipynb",
            "n".repeat(1024)
        )));
    }

    #[test]
    fn notebook_listing_and_passive_preview_respect_the_git_tree() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init_bare(dir.path()).unwrap();
        let notebook = serde_json::json!({
            "nbformat":4, "metadata":{"private":"hidden"},
            "cells":[{"cell_type":"code","id":"example-2","source":["x = 2\n","x"],
                "execution_count":3,"metadata":{"hidden":true},
                "outputs":[{"output_type":"execute_result",
                   "data":{"text/plain":"2","text/html":"hidden"}},
                   {"output_type":"display_data", "data":{"image/png":"iVBORw==","image/svg+xml":"hidden"}},
                   {"output_type":"display_data", "data":{"application/javascript":"hidden"}}]
            }]
        });
        let head = {
            let mut folder = repo.treebuilder(None).unwrap();
            let blob = repo.blob(notebook.to_string().as_bytes()).unwrap();
            folder.insert("計算.IPYNB", blob, 0o100755).unwrap();
            folder.insert("alias.ipynb", blob, 0o120000).unwrap();
            folder.insert("ignore.py", blob, 0o100644).unwrap();
            let mut tree = repo.treebuilder(None).unwrap();
            tree.insert("docs", folder.write().unwrap(), 0o040000)
                .unwrap();
            tree.insert(
                "guide.md",
                repo.blob(b"# Test").unwrap(),
                0o100644,
            )
            .unwrap();
            tree.insert(
                "broken.ipynb",
                repo.blob(b"{}").unwrap(),
                0o100644,
            )
            .unwrap();
            tree.insert(
                "large.ipynb",
                repo.blob(&vec![b' '; MAX_NOTEBOOK_BYTES + 1]).unwrap(),
                0o100644,
            )
            .unwrap();
            let sig = git2::Signature::now("Test", "test@example.invalid")
                .unwrap();
            repo.commit(
                Some(BRANCH),
                &sig,
                &sig,
                "sample",
                &repo.find_tree(tree.write().unwrap()).unwrap(),
                &[],
            )
            .unwrap()
        };
        let checkout = Checkout {
            repo,
            head: Some(head),
            _dir: dir,
        };
        let public =
            serde_json::to_value(checkout.list(false).unwrap()).unwrap();
        assert_eq!(public["paths"], serde_json::json!(["guide.md"]));
        assert!(!public.to_string().contains("ipynb"));
        assert!(public.get("notebooks").is_none());
        let user = checkout.list(true).unwrap();
        assert_eq!(user.paths, ["guide.md"]);
        assert_eq!(
            user.notebooks.unwrap(),
            ["broken.ipynb", "docs/計算.IPYNB", "large.ipynb"]
        );
        let file = checkout.notebook("docs/計算.IPYNB").unwrap();
        assert_eq!(file.head, head.to_string());
        let preview = serde_json::to_value(file.notebook).unwrap();
        assert!(!preview.to_string().contains("hidden"));
        let cell = &preview["cells"][0];
        assert_eq!(cell["id"], "example-2");
        assert_eq!(cell["source"], "x = 2\nx");
        assert_eq!(cell["outputs"]["outputs"][0]["value"], "2\n");
        assert_eq!(cell["outputs"]["outputs"][1]["kind"], "png");
        assert_eq!(cell["outputs"]["unsupported"], true);
        for path in ["broken.ipynb", "large.ipynb"] {
            assert!(matches!(
                checkout.notebook(path),
                Err(Error::BadRequest { .. })
            ));
        }
        for path in ["docs/alias.ipynb", "missing.ipynb"] {
            assert!(matches!(
                checkout.notebook(path),
                Err(Error::NotFound { .. })
            ));
        }
    }

    // Use Git's HTTP server so the same fetch, receive-pack, and ref CAS used
    // with Cloudflare are exercised without an account or production data.
    async fn git_http(
        root: Arc<PathBuf>,
        uri: Uri,
        method: Method,
        headers: HeaderMap,
        body: Bytes,
    ) -> axum::response::Response {
        if uri.path().ends_with("/git-upload-pack") {
            assert!(!body
                .windows(b"deepen ".len())
                .any(|packet| packet == b"deepen "));
        }
        tokio::task::spawn_blocking(move || {
            let mut child = Command::new("git")
                .arg("http-backend")
                .env("GIT_PROJECT_ROOT", root.as_os_str())
                .env("GIT_HTTP_EXPORT_ALL", "1")
                .env("REQUEST_METHOD", method.as_str())
                .env("PATH_INFO", uri.path())
                .env("QUERY_STRING", uri.query().unwrap_or(""))
                .env(
                    "CONTENT_TYPE",
                    headers
                        .get("content-type")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or(""),
                )
                .env("CONTENT_LENGTH", body.len().to_string())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child.stdin.take().unwrap().write_all(&body).unwrap();
            let output = child.wait_with_output().unwrap();
            let split = output
                .stdout
                .windows(4)
                .position(|pair| pair == b"\r\n\r\n")
                .unwrap();
            let mut response = axum::http::Response::builder();
            for line in std::str::from_utf8(&output.stdout[..split])
                .unwrap()
                .split("\r\n")
            {
                let (name, value) = line.split_once(": ").unwrap();
                if name.eq_ignore_ascii_case("status") {
                    response =
                        response.status(value[..3].parse::<u16>().unwrap());
                } else {
                    response = response.header(name, value);
                }
            }
            response
                .body(axum::body::Body::from(
                    output.stdout[split + 4..].to_vec(),
                ))
                .unwrap()
        })
        .await
        .unwrap()
    }

    pub(super) async fn serve_git(
        dir: &Path,
    ) -> (GitRemote, tokio::task::JoinHandle<()>) {
        let remote = Repository::init_bare(dir.join("repo.git")).unwrap();
        remote
            .config()
            .unwrap()
            .set_bool("http.receivepack", true)
            .unwrap();
        drop(remote);
        let root = Arc::new(dir.to_path_buf());
        let app = axum::Router::new().fallback(
            move |uri, method, headers, body| {
                git_http(root.clone(), uri, method, headers, body)
            },
        );
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap()
        });
        let git = GitRemote {
            url: format!("http://{address}/repo.git"),
            token: "test-only".into(),
        };
        (git, server)
    }

    #[test]
    fn notebook_commit_accepts_only_sources_and_a_valid_base() {
        use serde_json::{from_value, json};
        let valid = json!({
            "path":"docs/計算.ipynb", "expected_head":"a".repeat(40),
            "message":"  集計を更新  ", "cells":[{"kind":"existing","index":0}]
        });
        let parse = |input| from_value::<SaveNotebook>(input);
        assert!(parse(valid.clone()).unwrap().validate().is_ok());
        for (key, bad) in [
            ("expected_head", "abc1234"),
            ("expected_head", &"0".repeat(40)),
            ("expected_head", &"z".repeat(40)),
            ("path", "../repo.ipynb"),
            ("path", "README.md"),
            ("message", " "),
            ("message", "a\nb"),
            ("message", "a\0b"),
            ("message", &"あ".repeat(257)),
        ] {
            let mut input = valid.clone();
            input[key] = json!(bad);
            assert!(parse(input).unwrap().validate().is_err(), "{key}");
        }
        for cell in [
            json!({"kind":"existing","index":0,"result":{"outputs":[]}}),
            json!({"kind":"code","source":"","outputs":[]}),
            json!({"kind":"markdown","source":"","metadata":{}}),
            json!({"kind":"raw","source":""}),
            json!({"kind":"existing","index":-1}),
        ] {
            let mut input = valid.clone();
            input["cells"] = json!([cell]);
            assert!(parse(input).is_err());
        }
        let mut input = valid.clone();
        input["author"] = json!("someone else");
        assert!(parse(input).is_err());
        let mut input = valid;
        input.as_object_mut().unwrap().remove("expected_head");
        assert!(parse(input).is_err());
    }

    #[tokio::test]
    async fn notebook_commit_preserves_the_original_git_blob_and_checks_head(
    ) {
        use serde_json::{json, Value};
        const PATH: &str = "docs/計算.IPYNB";
        let dir = tempfile::tempdir().unwrap();
        let (git, server) = serve_git(dir.path()).await;
        let repo =
            Repository::open_bare(dir.path().join("repo.git")).unwrap();
        let original = json!({
            "nbformat":4, "nbformat_minor":5, "metadata":{"custom":42},
            "cells":[
                {"cell_type":"code","id":"a","source":"2","metadata":{"tags":["keep"]},
                 "execution_count":1,"outputs":[{"output_type":"stream","name":"stdout","text":"2"}]},
                {"cell_type":"markdown","id":"b","source":["old"],"metadata":{},
                 "attachments":{"image.png":{"image/png":"iVBORw=="}}},
                {"cell_type":"code","id":"c","source":"3","metadata":{},"execution_count":2,
                 "outputs":[{"output_type":"display_data","metadata":{},
                     "data":{"text/plain":"3","text/html":"opaque"}}]},
                {"cell_type":"raw","id":"d","source":"omit","metadata":{}}
            ]
        });
        let base = {
            let author =
                git2::Signature::now("Test", "test@example.org").unwrap();
            let mut docs = repo.treebuilder(None).unwrap();
            docs.insert(
                "計算.IPYNB",
                repo.blob(original.to_string().as_bytes()).unwrap(),
                0o100755,
            )
            .unwrap();
            docs.insert(
                "link.ipynb",
                repo.blob(PATH.as_bytes()).unwrap(),
                0o120000,
            )
            .unwrap();
            let mut root = repo.treebuilder(None).unwrap();
            root.insert("docs", docs.write().unwrap(), 0o040000)
                .unwrap();
            root.insert("guide.md", repo.blob(b"guide").unwrap(), 0o100644)
                .unwrap();
            let tree = repo.find_tree(root.write().unwrap()).unwrap();
            repo.commit(Some(BRANCH), &author, &author, "Seed", &tree, &[])
                .unwrap()
        };
        let head = run_git(move || {
            let save = |path: &str, expected: Oid, cells: Value| {
                let request: SaveNotebook = serde_json::from_value(json!({
                    "path":path, "expected_head":expected.to_string(),
                    "message":"  集計を更新  ", "cells":cells,
                })).unwrap();
                let oid = request.validate()?;
                git.save_notebook(request, oid)
            };
            let existing = |index| json!({"kind":"existing","index":index});
            for cells in [
                json!([existing(0),existing(0)]),
                json!([existing(99)]),
                json!([{"kind":"existing","index":0,"source":"2"},existing(1),existing(2),existing(3)]),
                json!([{"kind":"code","source":"x".repeat(MAX_NOTEBOOK_BYTES)}]),
            ] {
                assert!(matches!(save(PATH, base, cells), Err(Error::BadRequest{..})));
            }
            for path in ["docs/link.ipynb","missing.ipynb"] {
                assert!(matches!(save(path, base, json!([])), Err(Error::NotFound{..})));
            }
            let stale_checkout = git.fetch()?;
            let file = save(PATH,base,json!([
                {"kind":"existing","index":1,"source":"# Results\n"},
                {"kind":"existing","index":0,"source":"4"},
                {"kind":"code","source":"print(4)"},
                {"kind":"markdown","source":"Done"},
                existing(2)
            ]))?;
            let response = serde_json::to_value(&file).unwrap();
            assert!(!response.to_string().contains("opaque"));
            assert_eq!(response["notebook"]["cells"][0]["source"], "# Results\n");
            assert!(matches!(save(PATH,base,json!([])), Err(Error::Conflict{..})));
            // The branch can advance after fetch and before push too.
            assert!(matches!(
                git.commit_file(&stale_checkout, PATH, b"{}", false, "Race"),
                Err(Error::Conflict{..})
            ));
            let latest = git.fetch()?.notebook(PATH)?;
            assert_eq!(latest.head, file.head);
            Ok(Oid::from_str(&file.head).unwrap())
        }).await.unwrap();
        server.abort();
        assert_eq!(repo.refname_to_id(BRANCH).unwrap(), head);
        let commit = repo.find_commit(head).unwrap();
        assert_eq!(commit.parent_id(0).unwrap(), base);
        assert_eq!(commit.message(), Some("集計を更新"));
        assert_eq!(commit.author().name(), Some("Library"));
        let tree = commit.tree().unwrap();
        assert_eq!(
            tree.get_name("guide.md").unwrap().id(),
            repo.blob(b"guide").unwrap()
        );
        let entry = tree.get_path(Path::new(PATH)).unwrap();
        assert_eq!(entry.filemode(), 0o100755);
        let saved: Value = serde_json::from_slice(
            repo.find_blob(entry.id()).unwrap().content(),
        )
        .unwrap();
        assert_eq!(saved["metadata"], original["metadata"]);
        let cells = saved["cells"].as_array().unwrap();
        assert_eq!(cells.len(), 5);
        assert_eq!(cells[0]["id"], "b");
        assert_eq!(
            cells[0]["attachments"],
            original["cells"][1]["attachments"]
        );
        assert_eq!(cells[1]["id"], "a");
        assert_eq!(cells[1]["metadata"], original["cells"][0]["metadata"]);
        assert_eq!(cells[1]["source"], "4");
        assert_eq!(cells[1]["outputs"], json!([]));
        assert!(cells[1]["execution_count"].is_null());
        assert_eq!(cells[2]["source"], json!(["print(4)"]));
        assert_eq!(cells[3]["source"], json!(["Done"]));
        assert!(cells[2]["id"].is_string() && cells[3]["id"].is_string());
        assert_ne!(cells[2]["id"], cells[3]["id"]);
        assert_eq!(cells[4], original["cells"][2]);
    }

    #[tokio::test]
    async fn git_round_trip_preserves_nested_markdown_and_rejects_stale_saves(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let (git, server) = serve_git(dir.path()).await;
        let saved_head = run_git(move || {
            let path = "docs/日本語.md";
            let change = |text: &str, create| SaveMarkdown {
                path: path.into(),
                markdown: text.into(),
                expected_head: None,
                create,
            };
            assert!(git.fetch()?.head.is_none());
            let first = git.save(change("# First", true), None)?;
            let base = Oid::from_str(&first.head).unwrap();
            let updated =
                git.save(change("# Second", false), Some(base))?;
            assert!(matches!(
                git.save(change("# Overwrite", false), Some(base)),
                Err(Error::Conflict { .. })
            ));
            let latest = git.fetch()?;
            let latest_head = latest.head.unwrap();
            assert_eq!(latest_head.to_string(), updated.head);
            let tree = latest
                .repo
                .find_commit(latest_head)
                .unwrap()
                .tree()
                .unwrap();
            let entry = tree.get_path(Path::new(path)).unwrap();
            assert_eq!(
                latest.repo.find_blob(entry.id()).unwrap().content(),
                b"# Second"
            );
            Ok(latest_head)
        })
        .await
        .unwrap();
        assert!(!saved_head.is_zero());
        server.abort();
    }
}
