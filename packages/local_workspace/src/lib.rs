//! A Library workspace backed by UTF-8 Markdown in a user-selected directory.

mod explorer;
mod project;

pub use explorer::{is_notebook, FileEntry, FileListing, FilePreview};

use std::io::{self, Read, Write};
use std::path::Path;

use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use fd_lock::RwLock;
use serde::Serialize;
use sha2::{Digest, Sha256};
use thiserror::Error;
use ulid::Ulid;

const MAX_NOTE_BYTES: usize = 8 * 1024 * 1024;
const LOCK_FILE: &str = ".library-lock";

#[derive(Debug, Error)]
pub enum Error {
    #[error("use a relative Markdown path inside the workspace (for example, notes/today.md)")]
    InvalidPath,
    #[error("the note already exists or has changed since it was read")]
    Conflict,
    #[error("the note exceeds 8 MiB")]
    TooLarge,
    #[error("the note is not UTF-8 Markdown")]
    InvalidEncoding,
    #[error("invalid {}: {reason}", .path.display())]
    InvalidManifest {
        path: std::path::PathBuf,
        reason: String,
    },
    #[error(transparent)]
    Io(#[from] io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Serialize)]
pub struct Note {
    pub path: String,
    pub markdown: String,
    pub revision: String,
}

#[derive(Debug, Serialize)]
pub struct SavedNote {
    pub path: String,
    pub revision: String,
}

pub struct Workspace {
    root: Dir,
}

impl Workspace {
    pub fn open(path: &Path) -> Result<Self> {
        Ok(Self {
            root: Dir::open_ambient_dir(path, ambient_authority())?,
        })
    }

    pub fn list(&self) -> Result<Vec<String>> {
        self.list_matching(is_markdown)
    }

    fn list_matching(
        &self,
        include: impl Fn(&str) -> bool,
    ) -> Result<Vec<String>> {
        let mut paths = Vec::new();
        let mut pending = vec![String::new()];
        while let Some(prefix) = pending.pop() {
            let directory = if prefix.is_empty() {
                self.root.try_clone()?
            } else {
                match self.root.open_dir(&prefix) {
                    Ok(directory) => directory,
                    Err(error)
                        if error.kind() == io::ErrorKind::NotFound =>
                    {
                        continue
                    }
                    Err(error) => return Err(error.into()),
                }
            };
            for entry in directory.entries()? {
                let entry = entry?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if !valid_component(&name) {
                    continue;
                }
                let path = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                let kind = match entry.file_type() {
                    Ok(kind) => kind,
                    Err(error)
                        if error.kind() == io::ErrorKind::NotFound =>
                    {
                        continue
                    }
                    Err(error) => return Err(error.into()),
                };
                if kind.is_dir() {
                    pending.push(path);
                } else if kind.is_file() && include(&name) {
                    paths.push(path);
                }
            }
        }
        paths.sort();
        Ok(paths)
    }

    pub fn search(&self, query: &str) -> Result<Vec<String>> {
        self.search_matching(query, is_markdown, |path, query| {
            Ok(self.read(path)?.markdown.to_lowercase().contains(query))
        })
    }

    fn search_matching(
        &self,
        query: &str,
        include: impl Fn(&str) -> bool,
        matches_body: impl Fn(&str, &str) -> Result<bool>,
    ) -> Result<Vec<String>> {
        let query = query.trim().to_lowercase();
        let paths = self.list_matching(include)?;
        if query.is_empty() {
            return Ok(paths);
        }
        let mut matches = Vec::new();
        for path in paths {
            if path.to_lowercase().contains(&query) {
                matches.push(path);
                continue;
            }
            match matches_body(&path, &query) {
                Ok(true) => matches.push(path),
                Ok(false)
                | Err(
                    Error::TooLarge
                    | Error::InvalidEncoding
                    | Error::InvalidPath,
                ) => {}
                Err(Error::Io(error))
                    if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(matches)
    }

    pub fn read(&self, path: &str) -> Result<Note> {
        validate_path(path)?;
        let (parent, name) = self.parent(path, false)?;
        let (markdown, _) = read_markdown(&parent, name)?;
        let revision = revision(&markdown);
        Ok(Note {
            path: path.to_owned(),
            markdown,
            revision,
        })
    }

    /// An absent revision creates a note. An existing note can only be
    /// replaced with the revision returned by a previous read or write.
    pub fn write(
        &self,
        path: &str,
        markdown: &str,
        expected: Option<&str>,
    ) -> Result<SavedNote> {
        if markdown.len() > MAX_NOTE_BYTES {
            return Err(Error::TooLarge);
        }
        validate_path(path)?;
        let lock = self.root.open_with(
            LOCK_FILE,
            OpenOptions::new().read(true).write(true).create(true),
        )?;
        let mut lock = RwLock::new(lock.into_std());
        let _guard = lock.write()?;

        let (parent, name) = self
            .parent(path, expected.is_none())
            .map_err(conflict_if_missing)?;
        let permissions = if let Some(expected) = expected {
            let (current, permissions) = read_markdown(&parent, name)
                .map_err(conflict_if_missing)?;
            if revision(&current) != expected {
                return Err(Error::Conflict);
            }
            Some(permissions)
        } else {
            None
        };
        Self::publish(&parent, name, markdown.as_bytes(), permissions)?;
        Ok(SavedNote {
            path: path.to_owned(),
            revision: revision(markdown),
        })
    }

    /// Stage a complete file and publish it without replacing an existing
    /// destination unless the caller has verified the original revision.
    fn publish(
        parent: &Dir,
        name: &str,
        bytes: &[u8],
        permissions: Option<cap_std::fs::Permissions>,
    ) -> Result<()> {
        let replace = permissions.is_some();
        let temporary = format!(".library-{}", Ulid::new());
        let mut file = parent.open_with(
            &temporary,
            OpenOptions::new().write(true).create_new(true),
        )?;
        let result = (|| {
            file.write_all(bytes)?;
            if let Some(permissions) = permissions {
                file.set_permissions(permissions)?;
            }
            file.sync_all()?;
            drop(file);

            if replace {
                parent.rename(&temporary, parent, name)?;
            } else if let Err(error) =
                parent.hard_link(&temporary, parent, name)
            {
                return if error.kind() == io::ErrorKind::AlreadyExists {
                    Err(Error::Conflict)
                } else {
                    Err(error.into())
                };
            }
            Ok(())
        })();
        let _ = parent.remove_file(&temporary);
        result
    }

    fn parent<'a>(
        &self,
        path: &'a str,
        create: bool,
    ) -> Result<(Dir, &'a str)> {
        // Reject the entire path before creating any intermediate folders.
        if !path.split('/').all(valid_component) {
            return Err(Error::InvalidPath);
        }
        let mut components = path.split('/').peekable();
        let mut parent = self.root.try_clone()?;
        while let Some(name) = components.next() {
            if components.peek().is_none() {
                return Ok((parent, name));
            }
            if create {
                match parent.create_dir(name) {
                    Ok(()) => {}
                    Err(error)
                        if error.kind() == io::ErrorKind::AlreadyExists => {
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            if !parent.symlink_metadata(name)?.is_dir() {
                return Err(Error::InvalidPath);
            }
            parent = parent.open_dir(name)?;
        }
        Err(Error::InvalidPath)
    }
}

fn read_markdown(
    parent: &Dir,
    name: &str,
) -> Result<(String, cap_std::fs::Permissions)> {
    if !parent.symlink_metadata(name)?.is_file() {
        return Err(Error::InvalidPath);
    }
    let file = parent.open(name)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidPath);
    }
    let mut bytes = Vec::new();
    file.take(MAX_NOTE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_NOTE_BYTES {
        return Err(Error::TooLarge);
    }
    let markdown =
        String::from_utf8(bytes).map_err(|_| Error::InvalidEncoding)?;
    Ok((markdown, metadata.permissions()))
}

fn conflict_if_missing(error: Error) -> Error {
    match error {
        Error::Io(error) if error.kind() == io::ErrorKind::NotFound => {
            Error::Conflict
        }
        error => error,
    }
}

fn revision(contents: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(contents))
}

fn validate_path(path: &str) -> Result<()> {
    if is_markdown(path) && path.split('/').all(valid_component) {
        return Ok(());
    }
    Err(Error::InvalidPath)
}

fn is_markdown(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

fn valid_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with(['.', ' '])
        && !name.contains(|character: char| character.is_control() || r#"\:<>|?*""#.contains(character))
        // Windows reserves these names even when they have an extension.
        && !windows_device_name(name.split('.').next().unwrap_or_default())
}

fn windows_device_name(stem: &str) -> bool {
    let stem = stem.trim_end().to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1"
                    | "2"
                    | "3"
                    | "4"
                    | "5"
                    | "6"
                    | "7"
                    | "8"
                    | "9"
                    | "¹"
                    | "²"
                    | "³"
            )
        })
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::Barrier, thread};

    use super::*;

    #[test]
    fn existing_notes_and_new_writes_share_the_same_markdown_files() {
        let folder = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(folder.path()).unwrap();
        fs::write(folder.path().join("Existing.MD"), "元の本文\n").unwrap();
        fs::write(folder.path().join("image.png"), "not a note").unwrap();
        fs::create_dir(folder.path().join(".git")).unwrap();
        fs::write(folder.path().join(".git/private.md"), "ignored")
            .unwrap();

        let path = "notes/議事録.md";
        let markdown = "---\ntags: [library]\n---\n# Roadmap\n";
        let saved = workspace.write(path, markdown, None).unwrap();
        assert_eq!(
            fs::read_to_string(folder.path().join(path)).unwrap(),
            markdown
        );
        assert_eq!(workspace.list().unwrap(), ["Existing.MD", path]);
        assert_eq!(workspace.search("roadMAP").unwrap(), [path]);
        assert_eq!(workspace.search("元の本文").unwrap(), ["Existing.MD"]);
        assert_eq!(workspace.read(path).unwrap().revision, saved.revision);
    }

    #[test]
    fn creation_and_updates_refuse_to_overwrite_other_edits() {
        let folder = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(folder.path()).unwrap();
        let path = "notes.md";
        let saved = workspace.write(path, "original", None).unwrap();
        assert!(matches!(
            workspace.write(path, "duplicate", None),
            Err(Error::Conflict)
        ));
        fs::write(folder.path().join(path), "external edit").unwrap();
        assert!(matches!(
            workspace.write(path, "stale", Some(&saved.revision)),
            Err(Error::Conflict)
        ));
        let external = workspace.read(path).unwrap();
        assert_eq!(external.markdown, "external edit");
        workspace
            .write(path, "fresh", Some(&external.revision))
            .unwrap();
        assert_eq!(workspace.read(path).unwrap().markdown, "fresh");
    }

    #[test]
    fn concurrent_clients_cannot_both_replace_the_same_revision() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().to_path_buf();
        let workspace = Workspace::open(&path).unwrap();
        let saved = workspace.write("note.md", "original", None).unwrap();
        let barrier = Barrier::new(2);
        thread::scope(|scope| {
            let save = |markdown| {
                let client = Workspace::open(&path).unwrap();
                barrier.wait();
                client.write("note.md", markdown, Some(&saved.revision))
            };
            let first = scope.spawn(move || save("first edit"));
            let second = scope.spawn(move || save("second edit"));
            let results = [first.join().unwrap(), second.join().unwrap()];
            assert_eq!(
                results.iter().filter(|result| result.is_ok()).count(),
                1
            );
            assert_eq!(
                results
                    .iter()
                    .filter(|result| matches!(result, Err(Error::Conflict)))
                    .count(),
                1
            );
        });
    }

    #[test]
    fn note_paths_cannot_target_other_files_or_hidden_folders() {
        let folder = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(folder.path()).unwrap();
        for path in [
            "../outside.md",
            "/tmp/outside.md",
            r"C:\outside.md",
            "a//b.md",
            ".git/a.md",
            "notes.md:stream",
            "CON.md",
            "notes.txt",
        ] {
            assert!(
                matches!(workspace.read(path), Err(Error::InvalidPath)),
                "{path}"
            );
            assert!(
                matches!(
                    workspace.write(path, "invalid", None),
                    Err(Error::InvalidPath)
                ),
                "{path}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_notes_and_folders_stay_outside_the_workspace() {
        use std::os::unix::fs::symlink;

        let folder = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_note = outside.path().join("external.md");
        fs::write(&outside_note, "external").unwrap();
        symlink(&outside_note, folder.path().join("shortcut.md")).unwrap();
        symlink(outside.path(), folder.path().join("shared")).unwrap();
        let workspace = Workspace::open(folder.path()).unwrap();

        assert!(workspace.list().unwrap().is_empty());
        assert!(workspace.read("shortcut.md").is_err());
        assert!(workspace.read("shared/external.md").is_err());
        assert!(workspace
            .write("shortcuT.md", "overwrite", Some(&revision("external")))
            .is_err());
        assert!(workspace.write("shared/new.md", "create", None).is_err());
        assert_eq!(fs::read_to_string(outside_note).unwrap(), "external");
        assert!(!outside.path().join("new.md").exists());
    }
}
