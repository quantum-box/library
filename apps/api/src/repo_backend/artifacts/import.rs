//! Import notebooks without executing them. Original Git blobs retain metadata
//! and saved outputs. The receipt contains paths and object IDs only.
use std::collections::{BTreeMap, HashSet};

use super::*;

const MAX_FILES: usize = 64;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ImportNotebooks {
    /// The immutable Library repository ID, even when the branch is empty.
    pub(crate) expected_repo_id: String,
    /// The main revision the caller saw, or null for an empty branch.
    expected_head: Option<String>,
    message: String,
    files: Vec<NotebookUpload>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
struct NotebookUpload {
    path: String,
    /// Complete UTF-8 .ipynb text. Do not reserialize it on import.
    content: String,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct ImportedNotebooks {
    head: String,
    /// Git blob IDs keyed by their new repository-relative paths.
    files: BTreeMap<String, String>,
}

impl ImportNotebooks {
    fn validate(&self) -> Result<Option<Oid>> {
        require_message(&self.message)?;
        let expected =
            self.expected_head.as_deref().map(parse_head).transpose()?;
        if !(1..=MAX_FILES).contains(&self.files.len()) {
            return Err(Error::bad_request(
                "Import 1 to 64 notebooks at a time",
            ));
        }
        let mut paths = HashSet::new();
        for file in &self.files {
            require_notebook_path(&file.path)?;
            if !paths.insert(file.path.as_str()) {
                return Err(Error::bad_request("Duplicate notebook path"));
            }
            if file.content.len() > MAX_NOTEBOOK_BYTES {
                return Err(Error::bad_request(
                    "This notebook exceeds 4 MiB",
                ));
            }
            if library_notebook::parse(file.content.as_bytes()).is_none() {
                return Err(Error::bad_request(
                    "Expected a Jupyter notebook in nbformat 4",
                ));
            }
        }
        // A new file cannot also be the parent of another upload, regardless
        // of the order of the input array.
        for path in &paths {
            if path
                .match_indices('/')
                .any(|(i, _)| paths.contains(&path[..i]))
            {
                return Err(Error::bad_request(
                    "A notebook path is also used as a directory",
                ));
            }
        }
        Ok(expected)
    }
}

impl Artifacts {
    pub async fn import_notebooks(
        &self,
        repo: &RepoId,
        change: ImportNotebooks,
    ) -> Result<ImportedNotebooks> {
        // Validate the entire batch before provisioning an empty repository.
        let expected = change.validate()?;
        let git = self.writer(repo, expected).await?;
        run_git(move || git.import_notebooks(change, expected)).await
    }
}

fn ensure_vacant(tree: &git2::Tree<'_>, path: &str) -> Result<()> {
    // Check every existing ancestor too: no replacement of a file, link
    // or submodule by an implicit directory.
    for (slash, _) in path.match_indices('/') {
        match tree.get_path(Path::new(&path[..slash])) {
            Ok(entry) if entry.filemode() == 0o040000 => {}
            Ok(_) => {
                return Err(Error::conflict(
                    "Notebook directory path is occupied",
                ))
            }
            Err(error) if error.code() == ErrorCode::NotFound => {
                return Ok(())
            }
            Err(error) => return Err(unavailable(error)),
        }
    }
    match tree.get_path(Path::new(path)) {
        Ok(_) => Err(Error::conflict("Notebook path is already occupied")),
        Err(error) if error.code() == ErrorCode::NotFound => Ok(()),
        Err(error) => Err(unavailable(error)),
    }
}

impl GitRemote {
    fn import_notebooks(
        &self,
        change: ImportNotebooks,
        expected: Option<Oid>,
    ) -> Result<ImportedNotebooks> {
        let checkout = self.fetch()?;
        if checkout.head != expected {
            return Err(stale());
        }
        let tree = checkout.base_tree()?;
        let mut updates = TreeUpdateBuilder::new();
        let mut files = BTreeMap::new();
        for file in change.files {
            ensure_vacant(&tree, &file.path)?;
            let blob = checkout
                .repo
                .blob(file.content.as_bytes())
                .map_err(unavailable)?;
            updates.upsert(Path::new(&file.path), blob, FileMode::Blob);
            files.insert(file.path, blob.to_string());
        }
        let updated = updates
            .create_updated(&checkout.repo, &tree)
            .map_err(|_| {
                Error::conflict("Notebook paths conflict with the Git tree")
            })?;
        let head =
            self.commit_tree(&checkout, updated, change.message.trim())?;
        Ok(ImportedNotebooks {
            head: head.to_string(),
            files,
        })
    }
}

#[cfg(test)]
mod tests;
