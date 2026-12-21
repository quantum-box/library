//! Browse a user-selected directory. Only Markdown and notebook documents
//! have a replace operation. A general file preview never grants writes.
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
};

use cap_std::fs::{Dir, File, OpenOptions};
use fd_lock::RwLock;
use serde::Serialize;
use ulid::Ulid;
use unicode_normalization::UnicodeNormalization;

use crate::{is_markdown, valid_component, Error, Result, Workspace};

const MAX_PREVIEW: usize = 128 * 1024;
const MAX_NOTEBOOK: u64 = 32 * 1024 * 1024;
const MAX_RESULTS: usize = 250;
const MAX_SCANNED: usize = 60_000;
const MAX_CHILDREN: usize = 10_000;

// A file system may return e.g. テ + combining dakuten where the input
// method produced デ. Normalize only for matching, never for opening.
fn search_key(text: &str) -> String {
    if text.is_ascii() {
        text.to_ascii_lowercase()
    } else {
        text.nfc().flat_map(char::to_lowercase).collect()
    }
}

pub fn is_notebook(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ipynb"))
}

#[derive(Debug, Serialize, PartialEq)]
pub struct FileEntry {
    pub path: String,
    pub directory: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct FileListing {
    pub entries: Vec<FileEntry>,
    pub limited: bool,
}

#[derive(Debug, Serialize)]
pub struct FilePreview {
    pub path: String,
    pub text: Option<String>,
    pub truncated: bool,
}

impl Workspace {
    fn directory(&self, path: &str) -> Result<Dir> {
        let mut dir = self.root.try_clone()?;
        if !path.is_empty() {
            for part in path.split('/') {
                if !valid_component(part)
                    || !dir.symlink_metadata(part)?.is_dir()
                {
                    return Err(Error::InvalidPath);
                }
                dir = dir.open_dir(part)?;
            }
        }
        Ok(dir)
    }

    /// List just one level. Descending into a folder is a separate request.
    pub fn children(&self, path: &str) -> Result<FileListing> {
        let mut result = FileListing::default();
        for entry in self.directory(path)?.entries()? {
            let Some(file) = visible_entry(entry?, path)? else {
                continue;
            };
            if result.entries.len() == MAX_CHILDREN {
                result.limited = true;
                break;
            }
            result.entries.push(file);
        }
        result
            .entries
            .sort_by_cached_key(|e| (!e.directory, e.path.to_lowercase()));
        Ok(result)
    }

    /// Match paths without opening file contents. Give shallow files priority
    /// and avoid walking generated dependency trees on each keystroke.
    pub fn find_files(
        &self,
        query: &str,
        cancelled: impl Fn() -> bool,
    ) -> Result<FileListing> {
        let query = search_key(&query.trim().replace('\\', "/"));
        let mut result = FileListing::default();
        let mut pending = VecDeque::from([String::new()]);
        let mut scanned = 0;
        'walk: while let Some(path) = pending.pop_front() {
            if cancelled() {
                return Ok(FileListing::default());
            }
            let entries = match self
                .directory(&path)
                .and_then(|dir| Ok(dir.entries()?))
            {
                Ok(entries) => entries,
                Err(error) if path.is_empty() => return Err(error),
                Err(_) => {
                    result.limited = true;
                    continue;
                }
            };
            for entry in entries {
                scanned += 1;
                if scanned > MAX_SCANNED
                    || result.entries.len() == MAX_RESULTS
                {
                    result.limited = true;
                    break 'walk;
                }
                if scanned % 128 == 0 && cancelled() {
                    return Ok(FileListing::default());
                }
                let file = match entry
                    .map_err(Error::from)
                    .and_then(|e| visible_entry(e, &path))
                {
                    Ok(Some(file)) => file,
                    Ok(None) => continue,
                    Err(_) => {
                        result.limited = true;
                        continue;
                    }
                };
                if file.directory {
                    let name =
                        file.path.rsplit('/').next().unwrap_or_default();
                    if !matches!(
                        name,
                        "node_modules" | "__pycache__" | "target" | "venv"
                    ) {
                        pending.push_back(file.path);
                    }
                } else if search_key(&file.path).contains(&query) {
                    result.entries.push(file);
                }
            }
        }
        result.entries.sort_by_cached_key(|e| e.path.to_lowercase());
        Ok(result)
    }

    fn file_parent<'a>(&self, path: &'a str) -> Result<(Dir, &'a str)> {
        let (parent, name) = match path.rsplit_once('/') {
            Some(("", _)) => return Err(Error::InvalidPath),
            Some(pair) => pair,
            None => ("", path),
        };
        if !valid_component(name) {
            return Err(Error::InvalidPath);
        }
        let dir = self.directory(parent)?;
        if !dir.symlink_metadata(name)?.is_file() {
            return Err(Error::InvalidPath);
        }
        Ok((dir, name))
    }

    fn open_file(&self, path: &str) -> Result<File> {
        let (dir, name) = self.file_parent(path)?;
        let file = dir.open(name)?;
        if !file.metadata()?.is_file() {
            return Err(Error::InvalidPath);
        }
        Ok(file)
    }

    /// A notebook must be read in full. Truncating at the text preview
    /// limit would leave invalid JSON, especially for embedded figures.
    pub fn read_notebook(&self, path: &str) -> Result<(Vec<u8>, String)> {
        let bytes = self.notebook_bytes(path)?;
        let revision = crate::revision(&bytes);
        Ok((bytes, revision))
    }

    fn notebook_bytes(&self, path: &str) -> Result<Vec<u8>> {
        if !is_notebook(path) {
            return Err(Error::InvalidPath);
        }
        let file = self.open_file(path)?;
        if file.metadata()?.len() > MAX_NOTEBOOK {
            return Err(Error::TooLarge);
        }
        let mut bytes = Vec::new();
        file.take(MAX_NOTEBOOK + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_NOTEBOOK {
            return Err(Error::TooLarge);
        }
        Ok(bytes)
    }

    /// Create inside the selected directory without a workspace lock file.
    /// Hard-link publication also rejects existing files, including symlinks.
    pub fn create_document(&self, path: &str, bytes: &[u8]) -> Result<()> {
        let limit = if is_notebook(path) {
            MAX_NOTEBOOK
        } else if is_markdown(path) {
            std::str::from_utf8(bytes)
                .map_err(|_| Error::InvalidEncoding)?;
            crate::MAX_NOTE_BYTES as u64
        } else {
            return Err(Error::InvalidPath);
        };
        if bytes.len() as u64 > limit {
            return Err(Error::TooLarge);
        }
        let (parent, name) = self.parent(path, true)?;
        Self::publish(&parent, name, bytes, None)
    }

    /// Replace only the existing notebook read by the desktop editor.
    pub fn replace_notebook(
        &self,
        path: &str,
        expected: &str,
        bytes: &[u8],
    ) -> Result<String> {
        if !is_notebook(path) {
            return Err(Error::InvalidPath);
        }
        self.replace_document(path, expected, bytes, MAX_NOTEBOOK)
    }

    /// A standalone document grant must not create a workspace lock file
    /// or a new document in the selected file's parent.
    pub fn replace_markdown(
        &self,
        path: &str,
        expected: &str,
        markdown: &str,
    ) -> Result<String> {
        if !is_markdown(path) {
            return Err(Error::InvalidPath);
        }
        self.replace_document(
            path,
            expected,
            markdown.as_bytes(),
            crate::MAX_NOTE_BYTES as u64,
        )
    }

    /// Stage beside the document, then compare the current bytes under an
    /// exclusive lock immediately before rename. Never recreate a missing original.
    fn replace_document(
        &self,
        path: &str,
        expected: &str,
        bytes: &[u8],
        limit: u64,
    ) -> Result<String> {
        if bytes.len() as u64 > limit {
            return Err(Error::TooLarge);
        }
        let (dir, name) =
            self.file_parent(path).map_err(crate::conflict_if_missing)?;
        let temp = format!(".library-{}", Ulid::new());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut staged = dir.open_with(&temp, &options)?;
        let result = (|| {
            staged.write_all(bytes)?;
            staged.sync_all()?;
            let metadata = dir.symlink_metadata(name)?;
            if !metadata.is_file() || metadata.permissions().readonly() {
                return Err(Error::InvalidPath);
            }
            // Check write access without ever truncating the original. Do
            // not introduce a lock file in a standalone document's folder.
            let original = dir.open_with(
                name,
                OpenOptions::new().read(true).write(true),
            )?;
            let mut lock = RwLock::new(original.into_std());
            let mut guard =
                lock.try_write().map_err(|err| match err.kind() {
                    io::ErrorKind::WouldBlock => Error::Conflict,
                    _ => Error::Io(err),
                })?;
            let mut current = Vec::new();
            (&mut *guard).take(limit + 1).read_to_end(&mut current)?;
            if crate::revision(current) != expected {
                return Err(Error::Conflict);
            }
            let latest = dir.symlink_metadata(name)?;
            if !latest.is_file() || latest.permissions().readonly() {
                return Err(Error::Conflict);
            }
            #[cfg(unix)]
            {
                // A cooperating writer may already have renamed a new
                // inode over the path while this descriptor was opening.
                use cap_std::fs::MetadataExt as _;
                use std::os::unix::fs::MetadataExt as _;
                let held = guard.metadata()?;
                if (held.dev(), held.ino()) != (latest.dev(), latest.ino())
                {
                    return Err(Error::Conflict);
                }
            }
            staged.set_permissions(latest.permissions())?;
            drop(staged);
            dir.rename(&temp, &dir, name)?;
            Ok(crate::revision(bytes))
        })();
        if result.is_err() {
            let _ = dir.remove_file(&temp);
        }
        result.map_err(crate::conflict_if_missing)
    }

    /// The desktop reader knows how to extract cell sources. The CLI
    /// and MCP continue to use the Markdown-only API.
    pub fn search_documents(
        &self,
        query: &str,
        notebook_matches: impl Fn(&[u8], &str) -> bool,
    ) -> Result<Vec<String>> {
        self.search_matching(
            query,
            |name| is_markdown(name) || is_notebook(name),
            |path, query| {
                if is_notebook(path) {
                    Ok(notebook_matches(&self.notebook_bytes(path)?, query))
                } else {
                    Ok(self
                        .read(path)?
                        .markdown
                        .to_lowercase()
                        .contains(query))
                }
            },
        )
    }

    pub fn preview_file(&self, path: &str) -> Result<FilePreview> {
        let file = self.open_file(path)?;
        let mut bytes = Vec::new();
        file.take(MAX_PREVIEW as u64 + 1).read_to_end(&mut bytes)?;
        let truncated = bytes.len() > MAX_PREVIEW;
        bytes.truncate(MAX_PREVIEW);
        let text = if bytes.contains(&0) {
            None
        } else {
            match std::str::from_utf8(&bytes) {
                Ok(text) => Some(text.to_owned()),
                // Don't misclassify a text file if the last character straddles the limit.
                Err(error) if truncated && error.error_len().is_none() => {
                    String::from_utf8(bytes[..error.valid_up_to()].to_vec())
                        .ok()
                }
                Err(_) => None,
            }
        };
        Ok(FilePreview {
            path: path.to_owned(),
            text,
            truncated,
        })
    }
}

fn visible_entry(
    entry: cap_std::fs::DirEntry,
    parent: &str,
) -> Result<Option<FileEntry>> {
    let Ok(name) = entry.file_name().into_string() else {
        return Ok(None);
    };
    if !valid_component(&name) {
        return Ok(None);
    }
    let kind = match entry.file_type() {
        Ok(kind) => kind,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(None)
        }
        Err(error) => return Err(error.into()),
    };
    if !kind.is_file() && !kind.is_dir() {
        return Ok(None);
    }
    let path = if parent.is_empty() {
        name
    } else {
        format!("{parent}/{name}")
    };
    Ok(Some(FileEntry {
        path,
        directory: kind.is_dir(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn create_documents_without_replacing_or_escaping() {
        let dir = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        for invalid in [
            "../out.md",
            "/out.ipynb",
            "folder/../test.md",
            "folder//test.md",
            ".git/config.md",
            "hidden/.note.md",
            "folder/no.txt",
            "CON.md",
            "temp\\file.ipynb",
        ] {
            assert!(
                matches!(
                    files.create_document(invalid, b""),
                    Err(Error::InvalidPath)
                ),
                "{invalid}"
            );
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        for path in ["notes/test.md", "notes/図.ipynb"] {
            files.create_document(path, b"first").unwrap();
            assert!(matches!(
                files.create_document(path, b"second"),
                Err(Error::Conflict)
            ));
            assert_eq!(fs::read(dir.path().join(path)).unwrap(), b"first");
        }
        assert_eq!(
            fs::read_dir(dir.path().join("notes")).unwrap().count(),
            2
        );
        assert!(!dir.path().join(".library-lock").exists());
    }

    #[cfg(unix)]
    #[test]
    fn create_cannot_follow_or_overwrite_symbolic_links() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        symlink(outside.path(), dir.path().join("link")).unwrap();
        let path = outside.path().join("test.md");
        symlink(&path, dir.path().join("test.md")).unwrap();
        assert!(files.create_document("link/test.md", b"").is_err());
        assert!(files.create_document("test.md", b"").is_err());
        assert!(!path.exists());
        assert!(dir.path().join("test.md").is_symlink());
    }

    #[test]
    fn notebook_reads_are_complete_bounded_and_separate_from_markdown() {
        let dir = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        let name = "実験.IPYNB";
        let path = dir.path().join(name);
        let body = "a".repeat(MAX_PREVIEW + 10);
        fs::write(&path, &body).unwrap();
        let (bytes, revision) = files.read_notebook(name).unwrap();
        assert_eq!(bytes, body.as_bytes());
        assert!(files.preview_file(name).unwrap().truncated);
        assert!(files.list().unwrap().is_empty());
        assert!(files.search("実験").unwrap().is_empty());
        assert!(files.read(name).is_err());
        assert!(files.write(name, "text", Some(&revision)).is_err());
        for invalid in
            ["../out.ipynb", "/out.ipynb", ".env.ipynb", "note.md"]
        {
            assert!(matches!(
                files.read_notebook(invalid),
                Err(Error::InvalidPath)
            ));
        }
        fs::write(&path, "another notebook").unwrap();
        assert_ne!(revision, files.read_notebook(name).unwrap().1);
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_NOTEBOOK + 1)
            .unwrap();
        assert!(matches!(files.read_notebook(name), Err(Error::TooLarge)));
    }

    #[test]
    fn replacing_a_notebook_requires_an_existing_file_and_its_exact_revision(
    ) {
        let root = tempfile::tempdir().unwrap();
        let files = Workspace::open(root.path()).unwrap();
        let name = "実験.IPYNB";
        let path = root.path().join(name);
        fs::write(&path, "first").unwrap();
        let before = files.read_notebook(name).unwrap().1;
        let saved =
            files.replace_notebook(name, &before, b"second").unwrap();
        assert_eq!(
            files.read_notebook(name).unwrap(),
            (b"second".to_vec(), saved.clone())
        );
        assert!(matches!(
            files.replace_notebook(name, &before, b"stale"),
            Err(Error::Conflict)
        ));
        assert!(matches!(
            files.replace_notebook(
                name,
                &saved,
                &vec![0; MAX_NOTEBOOK as usize + 1]
            ),
            Err(Error::TooLarge)
        ));
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(fs::read(&path).unwrap(), b"second");
        fs::remove_file(&path).unwrap();
        assert!(matches!(
            files.replace_notebook(name, &saved, b"deleted"),
            Err(Error::Conflict)
        ));
        assert!(!path.exists());
        for invalid in ["note.md", "../a.ipynb", "/a.ipynb", ".a.ipynb"] {
            assert!(matches!(
                files.replace_notebook(invalid, &saved, b"anything"),
                Err(Error::InvalidPath)
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn notebook_replacement_preserves_private_modes_and_refuses_links() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let files = Workspace::open(root.path()).unwrap();
        let dir = root.path().join("work");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("example.ipynb");
        fs::write(&path, "one").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
            .unwrap();
        let name = "work/example.ipynb";
        let first = files.read_notebook(name).unwrap().1;
        let current = files.replace_notebook(name, &first, b"two").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        symlink(&path, dir.join("link.ipynb")).unwrap();
        symlink(&dir, root.path().join("other")).unwrap();
        for link in ["work/link.ipynb", "other/example.ipynb"] {
            assert!(matches!(
                files.replace_notebook(link, &current, b"bad"),
                Err(Error::InvalidPath)
            ));
        }
        fs::set_permissions(&path, fs::Permissions::from_mode(0o400))
            .unwrap();
        assert!(files.replace_notebook(name, &current, b"bad").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"two");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
    }

    #[test]
    fn concurrent_notebook_saves_do_not_overwrite_each_other() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("book.ipynb");
        fs::write(&path, b"initial").unwrap();
        let rev = crate::revision(b"initial");
        let gate = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let save = |new: &[u8]| {
                let files = Workspace::open(root.path()).unwrap();
                gate.wait();
                files.replace_notebook("book.ipynb", &rev, new)
            };
            let a = scope.spawn(move || save(b"first"));
            let b = scope.spawn(move || save(b"second"));
            assert_ne!(
                a.join().unwrap().is_ok(),
                b.join().unwrap().is_ok()
            );
        });
        assert!(matches!(
            fs::read_to_string(path).unwrap().as_str(),
            "first" | "second"
        ));
    }

    #[test]
    fn desktop_note_search_includes_notebooks_in_the_configured_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("docs")).unwrap();
        fs::write(root.join("library.yaml"), "root: docs\n").unwrap();
        fs::write(root.join("outside.ipynb"), "term").unwrap();
        fs::write(root.join("docs/a.ipynb"), "term").unwrap();
        fs::write(root.join("docs/b.md"), "Term").unwrap();
        let files = Workspace::open_folder(root).unwrap();
        assert_eq!(
            files.search_documents("", |_, _| panic!()).unwrap(),
            ["a.ipynb", "b.md"]
        );
        assert_eq!(
            files.search_documents("IPYNB", |_, _| panic!()).unwrap(),
            ["a.ipynb"]
        );
        assert_eq!(
            files
                .search_documents("TERM", |bytes, query| bytes
                    == query.as_bytes())
                .unwrap(),
            ["a.ipynb", "b.md"]
        );
        assert_eq!(
            files.search_documents("term", |_, _| false).unwrap(),
            ["b.md"]
        );
    }

    #[test]
    fn browse_and_search_are_relative_and_do_not_change_note_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for path in ["src/lib", "node_modules/pkg", "docs", ".git"] {
            fs::create_dir_all(root.join(path)).unwrap();
        }
        for path in [
            "A.py",
            "docs/today.md",
            "src/lib/集計.py",
            "node_modules/pkg/util.py",
            ".env",
            ".git/info.py",
        ] {
            fs::write(root.join(path), "a private search term").unwrap();
        }
        fs::write(root.join("library.yaml"), "root: docs\n").unwrap();
        let files = Workspace::open(root).unwrap();
        let notes = Workspace::open_folder(root).unwrap();
        assert_eq!(notes.list().unwrap(), ["today.md"]);
        assert!(notes.read("src/lib/集計.py").is_err());
        assert!(files.read("A.py").is_err());
        assert!(files.write("A.py", "", None).is_err());
        let paths = |listing: FileListing| {
            listing
                .entries
                .into_iter()
                .map(|e| e.path)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            paths(files.children("").unwrap()),
            ["docs", "node_modules", "src", "A.py", "library.yaml"]
        );
        assert_eq!(paths(files.children("src").unwrap()), ["src/lib"]);
        assert_eq!(
            paths(files.children("node_modules/pkg").unwrap()),
            ["node_modules/pkg/util.py"]
        );
        assert_eq!(
            paths(files.find_files(" .PY ", || false).unwrap()),
            ["A.py", "src/lib/集計.py"]
        );
        assert_eq!(
            paths(files.find_files("LIB\\集", || false).unwrap()),
            ["src/lib/集計.py"]
        );
        assert!(files
            .find_files("private", || false)
            .unwrap()
            .entries
            .is_empty());
        assert!(files
            .find_files("py", || true)
            .unwrap()
            .entries
            .is_empty());
        assert_eq!(
            files.preview_file("src/lib/集計.py").unwrap().text.unwrap(),
            "a private search term"
        );
    }

    #[test]
    fn japanese_search_matches_decomposed_filenames_without_changing_paths()
    {
        let dir = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        fs::write(dir.path().join("テ\u{3099}ータ.CSV"), "1,2").unwrap();
        let result = files.find_files("データ.csv", || false).unwrap();
        assert_eq!(result.entries.len(), 1);
        let file = files.preview_file(&result.entries[0].path).unwrap();
        assert_eq!(file.text.as_deref(), Some("1,2"));
    }

    #[test]
    fn bounds_results_and_handles_binary_and_split_utf8() {
        let dir = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        for n in 0..=MAX_RESULTS {
            fs::write(dir.path().join(format!("file{n}.csv")), "1,2\n")
                .unwrap();
        }
        let result = files.find_files(".csv", || false).unwrap();
        assert!(result.limited);
        assert_eq!(result.entries.len(), MAX_RESULTS);
        let prefix = "x".repeat(MAX_PREVIEW - 1);
        fs::write(dir.path().join("long.txt"), format!("{prefix}終"))
            .unwrap();
        let preview = files.preview_file("long.txt").unwrap();
        assert!(preview.truncated);
        assert_eq!(preview.text.unwrap(), prefix);
        for bytes in [b"x\0a", b"a\xFFx"] {
            fs::write(dir.path().join("data.bin"), bytes).unwrap();
            assert!(files.preview_file("data.bin").unwrap().text.is_none());
        }
    }

    #[test]
    fn only_regular_visible_files_in_the_chosen_tree_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        fs::write(dir.path().join("ok.txt"), "demo").unwrap();
        fs::write(dir.path().join(".env"), "hidden").unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        for path in [
            "",
            ".",
            "sub",
            "../ok.txt",
            "/ok.txt",
            ".env",
            "sub/../ok.txt",
            "sub//ok.txt",
            "C:\\ok.txt",
            "sub/.",
            "ok.txt:stream",
        ] {
            assert!(files.preview_file(path).is_err(), "{path}");
        }
        for path in ["..", "sub/..", "/sub", "sub/", ".git"] {
            assert!(files.children(path).is_err(), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_to_files_or_directories_are_never_followed() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("private.txt"), "secret").unwrap();
        symlink(outside.path(), dir.path().join("other")).unwrap();
        symlink(
            outside.path().join("private.txt"),
            dir.path().join("link.txt"),
        )
        .unwrap();
        let files = Workspace::open(dir.path()).unwrap();
        assert!(files.preview_file("other/private.txt").is_err());
        assert!(files.preview_file("link.txt").is_err());
        fs::write(outside.path().join("private.ipynb"), "secret").unwrap();
        symlink(
            outside.path().join("private.ipynb"),
            dir.path().join("link.ipynb"),
        )
        .unwrap();
        assert!(files.read_notebook("other/private.ipynb").is_err());
        assert!(files.read_notebook("link.ipynb").is_err());
        assert!(files.children("other").is_err());
        assert!(files.children("").unwrap().entries.is_empty());
        assert!(files
            .find_files("txt", || false)
            .unwrap()
            .entries
            .is_empty());
    }
}
