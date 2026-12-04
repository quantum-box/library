use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

use cap_std::{ambient_authority, fs::Dir};
use serde::Deserialize;

use crate::{Error, Result, Workspace};

const MANIFEST: &str = "library.yaml";
const MAX_MANIFEST_BYTES: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    root: PathBuf,
}

impl Workspace {
    /// Opens the selected directory, honoring a manifest at its root.
    /// A directory without a manifest can be opened directly.
    pub fn open_folder(path: &Path) -> Result<Self> {
        let folder = Dir::open_ambient_dir(path, ambient_authority())?;
        let root = manifest_root(path, &folder)?.unwrap_or(folder);
        Ok(Self { root })
    }

    /// Finds the nearest manifest, staying inside the current Git checkout.
    pub fn discover(start: &Path) -> Result<Option<Self>> {
        for path in fs::canonicalize(start)?.ancestors() {
            let folder = Dir::open_ambient_dir(path, ambient_authority())?;
            if let Some(root) = manifest_root(path, &folder)? {
                return Ok(Some(Self { root }));
            }
            // A linked Git worktree has a .git file instead of a directory.
            match folder.symlink_metadata(".git") {
                Ok(_) => break,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(None)
    }
}

fn manifest_root(path: &Path, folder: &Dir) -> Result<Option<Dir>> {
    let invalid = |reason| Error::InvalidManifest {
        path: path.join(MANIFEST),
        reason,
    };
    match folder.symlink_metadata(MANIFEST) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(invalid("expected a regular file".into())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(None)
        }
        Err(error) => return Err(invalid(error.to_string())),
    }

    let mut contents = Vec::new();
    folder
        .open(MANIFEST)
        .map_err(|error| invalid(error.to_string()))?
        .take(MAX_MANIFEST_BYTES as u64 + 1)
        .read_to_end(&mut contents)
        .map_err(|error| invalid(error.to_string()))?;
    if contents.len() > MAX_MANIFEST_BYTES {
        return Err(invalid("the configuration exceeds 64 KiB".into()));
    }
    let manifest: Manifest = serde_yaml::from_slice(&contents)
        .map_err(|error| invalid(error.to_string()))?;
    if manifest.root.as_os_str().is_empty()
        || manifest.root.components().any(|part| {
            !matches!(part, Component::Normal(_) | Component::CurDir)
        })
    {
        return Err(invalid(
            "root must be a directory relative to library.yaml".into(),
        ));
    }

    folder.open_dir(&manifest.root).map(Some).map_err(|error| {
        invalid(format!(
            "could not open root {}: {error}",
            manifest.root.display()
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_the_configured_root_from_a_nested_directory() {
        let checkout = tempfile::tempdir().unwrap();
        let base = checkout.path();
        fs::create_dir(base.join(".git")).unwrap();
        fs::create_dir_all(base.join("docs/content")).unwrap();
        fs::create_dir_all(base.join("src/nested")).unwrap();
        fs::write(base.join("library.yaml"), "root: docs/content\n")
            .unwrap();
        fs::write(base.join("docs/content/guide.md"), "# Guide").unwrap();
        fs::write(base.join("readme.md"), "# Repo README").unwrap();

        let cli = Workspace::discover(&base.join("src/nested"))
            .unwrap()
            .unwrap();
        let desktop = Workspace::open_folder(base).unwrap();
        assert_eq!(cli.list().unwrap(), ["guide.md"]);
        assert_eq!(desktop.list().unwrap(), cli.list().unwrap());
        assert!(cli.read("readme.md").is_err());
    }

    #[test]
    fn a_nested_git_checkout_blocks_parent_discovery() {
        let outer = tempfile::tempdir().unwrap();
        let nested = outer.path().join("worktree");
        fs::create_dir_all(nested.join("src")).unwrap();
        fs::write(outer.path().join("library.yaml"), "root: .\n").unwrap();
        fs::write(nested.join(".git"), "gitdir: /tmp/git-dir\n").unwrap();

        assert!(Workspace::discover(&nested.join("src"))
            .unwrap()
            .is_none());
        fs::write(nested.join("library.yaml"), "root: .\n").unwrap();
        fs::write(nested.join("worktree.md"), "# Worktree").unwrap();
        assert_eq!(
            Workspace::discover(&nested.join("src"))
                .unwrap()
                .unwrap()
                .list()
                .unwrap(),
            ["worktree.md"]
        );
    }

    #[test]
    fn invalid_configs_fail_in_both_entry_points() {
        let folder = tempfile::tempdir().unwrap();
        for yaml in [
            "root: ../notes",
            "root: /tmp",
            "root: missing",
            "other: .",
            "root: [bad]",
        ] {
            fs::write(folder.path().join("library.yaml"), yaml).unwrap();
            assert!(
                matches!(
                    Workspace::discover(folder.path()),
                    Err(Error::InvalidManifest { .. })
                ),
                "{yaml}"
            );
            assert!(
                matches!(
                    Workspace::open_folder(folder.path()),
                    Err(Error::InvalidManifest { .. })
                ),
                "{yaml}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_configured_root_cannot_follow_a_symlink_out_of_the_project() {
        use std::os::unix::fs::symlink;

        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        symlink(outside.path(), project.path().join("docs")).unwrap();
        fs::write(project.path().join("library.yaml"), "root: docs\n")
            .unwrap();

        assert!(matches!(
            Workspace::open_folder(project.path()),
            Err(Error::InvalidManifest { .. })
        ));
    }
}
