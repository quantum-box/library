use std::{cell::Cell, path::Path, sync::LazyLock, time::Duration};

use errors::{Error, Result};
use git2::{
    build::TreeUpdateBuilder, ErrorCode, FileMode, Oid, Repository,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use url::Url;

use crate::domain::RepoId;

const BRANCH: &str = "refs/heads/main";
const LOCAL_REF: &str = "refs/heads/library-edit";
const MAX_MARKDOWN_BYTES: usize = 1024 * 1024;
const COMMIT_PAGE_SIZE: usize = 25;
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

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownTree {
    head: Option<String>,
    paths: Vec<String>,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownFile {
    head: String,
    markdown: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownCommit {
    sha: String,
    message: String,
    author: Option<String>,
    committed_at: i64,
}

#[derive(Default, Serialize, utoipa::ToSchema)]
pub(crate) struct MarkdownHistory {
    commits: Vec<MarkdownCommit>,
    next_before: Option<String>,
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

    async fn provision(&self, repo: &RepoId) -> Result<Remote> {
        let response = HTTP.post(self.endpoint("repos"))
            .bearer_auth(&self.api_token)
            .json(&serde_json::json!({ "name": repo.to_string(), "default_branch": "main" }))
            .send().await.map_err(unavailable)?;
        if response.status().is_success() {
            return decode(response).await;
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

    pub async fn list(&self, repo: &RepoId) -> Result<MarkdownTree> {
        let Some(remote) = self.repository(repo).await? else {
            return Ok(MarkdownTree {
                head: None,
                paths: vec![],
            });
        };
        let git = self.access(repo, remote, "read").await?;
        run_git(move || {
            let checkout = git.fetch()?;
            let Some(head) = checkout.head else {
                return Ok(MarkdownTree {
                    head: None,
                    paths: vec![],
                });
            };
            let tree = checkout
                .repo
                .find_commit(head)
                .map_err(unavailable)?
                .tree()
                .map_err(unavailable)?;
            let mut paths = Vec::new();
            tree.walk(git2::TreeWalkMode::PreOrder, |directory, entry| {
                if matches!(entry.filemode(), 0o100644 | 0o100755) {
                    if let Some(name) = entry.name() {
                        let path = format!("{directory}{name}");
                        if valid_path(&path) {
                            paths.push(path);
                        }
                    }
                }
                git2::TreeWalkResult::Ok
            })
            .map_err(unavailable)?;
            paths.sort();
            Ok(MarkdownTree {
                head: Some(head.to_string()),
                paths,
            })
        })
        .await
    }

    pub async fn read(
        &self,
        repo: &RepoId,
        path: String,
    ) -> Result<MarkdownFile> {
        require_path(&path)?;
        let remote =
            self.repository(repo).await?.ok_or_else(file_missing)?;
        let git = self.access(repo, remote, "read").await?;
        run_git(move || {
            let checkout = git.fetch()?;
            let head = checkout.head.ok_or_else(file_missing)?;
            let tree = checkout
                .repo
                .find_commit(head)
                .map_err(unavailable)?
                .tree()
                .map_err(unavailable)?;
            let entry =
                tree.get_path(Path::new(&path)).map_err(|error| {
                    if error.code() == ErrorCode::NotFound {
                        file_missing()
                    } else {
                        unavailable(error)
                    }
                })?;
            if !matches!(entry.filemode(), 0o100644 | 0o100755) {
                return Err(file_missing());
            }
            let blob =
                checkout.repo.find_blob(entry.id()).map_err(unavailable)?;
            if blob.size() > MAX_MARKDOWN_BYTES {
                return Err(Error::bad_request(
                    "This Markdown file exceeds 1 MiB",
                ));
            }
            let markdown = std::str::from_utf8(blob.content())
                .map_err(|_| Error::bad_request("Markdown must be UTF-8"))?
                .to_owned();
            Ok(MarkdownFile {
                head: head.to_string(),
                markdown,
            })
        })
        .await
    }

    pub async fn history(
        &self,
        repo: &RepoId,
        before: Option<&str>,
    ) -> Result<MarkdownHistory> {
        let before = before
            .map(|sha| {
                Oid::from_str(sha)
                    .ok()
                    .filter(|oid| sha.len() == 40 && !oid.is_zero())
                    .ok_or_else(|| {
                        Error::bad_request("Expected a full Git commit SHA")
                    })
            })
            .transpose()?;
        let Some(remote) = self.repository(repo).await? else {
            return Ok(MarkdownHistory::default());
        };
        let git = self.access(repo, remote, "read").await?;
        run_git(move || git.fetch()?.history(before)).await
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
            .map(|sha| {
                if sha.len() == 40 {
                    Oid::from_str(sha).ok().filter(|oid| !oid.is_zero())
                } else {
                    None
                }
                .ok_or_else(|| {
                    Error::bad_request("Expected a full Git commit SHA")
                })
            })
            .transpose()?;
        let remote = match self.repository(repo).await? {
            Some(remote) => remote,
            None if expected.is_none() => self.provision(repo).await?,
            None => return Err(stale()),
        };
        let git = self.access(repo, remote, "write").await?;
        run_git(move || git.save(change, expected)).await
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
    fn history(&self, before: Option<Oid>) -> Result<MarkdownHistory> {
        let mut history = MarkdownHistory::default();
        let mut next = self.head;
        let mut reached_cursor = before.is_none();
        while let Some(sha) = next {
            let commit = self.repo.find_commit(sha).map_err(unavailable)?;
            next = commit.parent_ids().next();
            if !reached_cursor {
                reached_cursor = before == Some(sha);
                continue;
            }
            history.commits.push(MarkdownCommit {
                sha: sha.to_string(),
                message: commit.summary().unwrap_or_default().to_owned(),
                author: commit.author().name().map(str::to_owned),
                committed_at: commit.time().seconds(),
            });
            if history.commits.len() == COMMIT_PAGE_SIZE {
                history.next_before = next.map(|_| sha.to_string());
                break;
            }
        }
        if !reached_cursor {
            return Err(Error::conflict(
                "The Git history changed. Reload the commit list.",
            ));
        }
        Ok(history)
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
        let repo = &checkout.repo;
        let parent = expected
            .map(|oid| repo.find_commit(oid))
            .transpose()
            .map_err(unavailable)?;
        let tree = match &parent {
            Some(parent) => parent.tree(),
            None => repo
                .treebuilder(None)
                .and_then(|tree| tree.write())
                .and_then(|id| repo.find_tree(id)),
        }
        .map_err(unavailable)?;
        let path = Path::new(&change.path);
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
        if change.create && current.is_some() {
            return Err(Error::conflict(
                "A Markdown file already exists at this path",
            ));
        }
        if !change.create && current.is_none() {
            return Err(file_missing());
        }
        let blob =
            repo.blob(change.markdown.as_bytes()).map_err(unavailable)?;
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
                    "The Markdown path conflicts with another Git entry",
                )
            })?;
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
                &format!("Save {}", change.path),
                &updated,
                &parents,
            )
            .map_err(unavailable)?;
        self.push(repo, expected)?;
        Ok(MarkdownFile {
            head: commit.to_string(),
            markdown: change.markdown,
        })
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
    path.len() <= 1024
        && path
            .get(path.len().saturating_sub(3)..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(".md"))
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && !part.eq_ignore_ascii_case(".git")
        })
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
    Error::not_found("Markdown file not found")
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

    #[tokio::test]
    async fn git_round_trip_preserves_nested_markdown_and_rejects_stale_saves(
    ) {
        let dir = tempfile::tempdir().unwrap();
        let remote =
            Repository::init_bare(dir.path().join("repo.git")).unwrap();
        remote
            .config()
            .unwrap()
            .set_bool("http.receivepack", true)
            .unwrap();
        drop(remote);
        let root = Arc::new(dir.path().to_path_buf());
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
        let saved_head = run_git(move || {
            let git = GitRemote {
                url: format!("http://{address}/repo.git"),
                token: "test-only".into(),
            };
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
            let commits = latest.history(None)?;
            assert_eq!(commits.commits.len(), 2);
            assert_eq!(commits.commits[0].sha, updated.head);
            assert_eq!(commits.commits[0].message, format!("Save {path}"));
            assert_eq!(
                commits.commits[0].author.as_deref(),
                Some("Library")
            );
            assert_eq!(commits.commits[1].sha, first.head);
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

    #[test]
    fn commit_history_cursor_stays_stable_when_main_advances() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init_bare(dir.path()).unwrap();
        let tree = repo
            .find_tree(repo.treebuilder(None).unwrap().write().unwrap())
            .unwrap();
        let author =
            git2::Signature::now("Library", "library@example.test")
                .unwrap();
        let mut head = None;
        let mut commits = Vec::new();
        for i in 0..=COMMIT_PAGE_SIZE {
            let parent = head.map(|sha| repo.find_commit(sha).unwrap());
            let parents: Vec<_> = parent.iter().collect();
            let sha = repo
                .commit(
                    None,
                    &author,
                    &author,
                    &format!("Commit {i}"),
                    &tree,
                    &parents,
                )
                .unwrap();
            commits.push(sha);
            head = Some(sha);
        }
        let parent = repo.find_commit(head.unwrap()).unwrap();
        let newer = repo
            .commit(None, &author, &author, "Concurrent", &tree, &[&parent])
            .unwrap();
        drop(parent);
        drop(tree);
        let mut checkout = Checkout {
            repo,
            head,
            _dir: dir,
        };
        let first = checkout.history(None).unwrap();
        assert_eq!(first.commits.len(), COMMIT_PAGE_SIZE);
        let cursor = Oid::from_str(&first.next_before.unwrap()).unwrap();
        assert_eq!(cursor, commits[1]);

        checkout.head = Some(newer);
        let second = checkout.history(Some(cursor)).unwrap();
        assert_eq!(second.commits.len(), 1);
        assert_eq!(second.commits[0].sha, commits[0].to_string());
        assert!(second.next_before.is_none());

        checkout.head = Some(commits[0]);
        assert!(matches!(
            checkout.history(Some(cursor)),
            Err(Error::Conflict { .. })
        ));
    }
}
