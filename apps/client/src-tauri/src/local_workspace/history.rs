//! Only paths selected by the native picker enter this list. The WebView
//! can request an existing entry by ID, never supply an absolute path.
use super::{Root, WorkspaceError};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const MAX_PLACES: usize = 10;
const MAX_FILES: usize = 8;
const MAX_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Folder,
    File,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Selection {
    pub root: Root,
    pub path: String,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct Place {
    pub id: String,
    pub kind: Kind,
    pub path: String,
    pub files: Vec<Selection>,
}

/// A recent place by ID, and the file selected in it.
pub type TabPlace = (String, Option<Selection>);

pub struct History {
    file: PathBuf,
    places: Vec<Place>,
    // Navigating to the cloud and back should resume this tab's location.
    // Labels and grants never survive a restart; the macOS tab session puts
    // the places back under the new labels.
    tabs: HashMap<String, TabPlace>,
    saved: bool,
}

#[derive(Serialize)]
pub struct Recents {
    pub places: Vec<Place>,
    pub saved: bool,
}

impl History {
    pub fn new(dir: &Path) -> Self {
        let file = dir.join("local-workspace-v1.json");
        let places = load(&file).unwrap_or_default();
        Self {
            file,
            places,
            tabs: HashMap::new(),
            saved: true,
        }
    }

    pub fn recent(&self) -> Recents {
        Recents {
            places: self.places.clone(),
            saved: self.saved,
        }
    }

    pub fn find(&self, id: &str) -> Option<Place> {
        self.places.iter().find(|p| p.id == id).cloned()
    }

    pub fn contains(&self, folder: &str, selection: &Selection) -> bool {
        self.places.iter().any(|place| {
            place.kind == Kind::Folder
                && place.path == folder
                && place.files.contains(selection)
        })
    }

    pub fn resume(&self, tab: &str) -> Option<Place> {
        if let Some((id, selection)) = self.tabs.get(tab) {
            let mut place = self.find(id)?;
            place.files = selection.clone().into_iter().collect();
            return Some(place);
        }
        // Leave a new secondary tab free to open a different project.
        if tab == "main" {
            self.places.first().cloned()
        } else {
            None
        }
    }

    #[cfg(target_os = "macos")]
    pub fn tab(&self, tab: &str) -> Option<TabPlace> {
        self.tabs.get(tab).cloned()
    }

    #[cfg(target_os = "macos")]
    pub fn restore_tab(&mut self, tab: &str, place: TabPlace) {
        self.tabs.insert(tab.to_owned(), place);
    }

    pub fn closed(&mut self, tab: &str) {
        self.tabs.remove(tab);
    }

    pub fn record(
        &mut self,
        tab: &str,
        path: &str,
        kind: Kind,
        selection: Option<Selection>,
    ) -> Option<Selection> {
        let index = self
            .places
            .iter()
            .position(|p| p.path == path && p.kind == kind);
        let mut place = match index {
            Some(index) => self.places.remove(index),
            None => Place {
                id: Uuid::new_v4().to_string(),
                kind,
                path: path.to_owned(),
                files: Vec::new(),
            },
        };
        let mut changed = index != Some(0);
        if let Some(selected) = selection {
            if place.files.first() != Some(&selected) {
                place.files.retain(|item| item != &selected);
                place.files.insert(0, selected);
                place.files.truncate(MAX_FILES);
                changed = true;
            }
        }
        let last = place.files.first().cloned();
        self.tabs
            .insert(tab.to_owned(), (place.id.clone(), last.clone()));
        self.places.insert(0, place);
        self.places.truncate(MAX_PLACES);
        // Storage failures shouldn't prevent opening a local file.
        if changed || !self.saved {
            self.saved = self.save().is_ok();
        }
        last
    }

    pub fn clear(&mut self) -> Result<(), WorkspaceError> {
        self.places.clear();
        self.tabs.clear();
        self.saved = self.save().is_ok();
        if self.saved {
            Ok(())
        } else {
            Err(WorkspaceError::History)
        }
    }

    fn save(&self) -> io::Result<()> {
        let dir = self.file.parent().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(dir)?;
        // NamedTempFile is private (0600 on Unix). Replace the list
        // atomically so a quit during a write cannot partially erase it.
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        let bytes = serde_json::to_vec(&self.places)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(io::ErrorKind::InvalidData.into());
        }
        temp.write_all(&bytes)?;
        temp.persist(&self.file)?;
        Ok(())
    }
}

fn load(file: &Path) -> Option<Vec<Place>> {
    let metadata = fs::symlink_metadata(file).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES {
        return None;
    }
    let bytes = fs::File::open(file).ok()?.take(MAX_BYTES);
    let mut places: Vec<Place> = serde_json::from_reader(bytes).ok()?;
    places.retain(|p| {
        Uuid::parse_str(&p.id).is_ok() && Path::new(&p.path).is_absolute()
    });
    places.truncate(MAX_PLACES);
    for place in &mut places {
        place.files.truncate(MAX_FILES);
    }
    Some(places)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_items_are_bounded_and_deduplicated_per_folder() {
        let data = tempfile::tempdir().unwrap();
        let mut history = History::new(data.path());
        for n in 0..=MAX_PLACES {
            let path = data.path().join(n.to_string());
            history.record(
                "main",
                path.to_str().unwrap(),
                Kind::Folder,
                None,
            );
        }
        let path = data.path().to_str().unwrap();
        for n in 0..=MAX_FILES {
            let file = Selection {
                root: Root::Files,
                path: format!("{n}.md"),
            };
            history.record("main", path, Kind::Folder, Some(file));
        }
        let a = Selection {
            root: Root::Files,
            path: "2.md".into(),
        };
        let b = Selection {
            root: Root::Notes,
            path: "2.md".into(),
        };
        history.record("main", path, Kind::Folder, Some(a.clone()));
        history.record("other", path, Kind::Folder, Some(b.clone()));
        assert_eq!(history.resume("main").unwrap().files.first(), Some(&a));
        assert_eq!(
            history.resume("other").unwrap().files.first(),
            Some(&b)
        );
        #[cfg(target_os = "macos")]
        {
            let place = history.tab("other").unwrap();
            let mut restarted = History::new(data.path());
            assert!(restarted.resume("library-tab-1").is_none());
            restarted.restore_tab("library-tab-1", place);
            assert_eq!(
                restarted.resume("library-tab-1").unwrap().files,
                [b.clone()]
            );
        }
        history.closed("other");
        assert!(history.resume("other").is_none());
        let recent = History::new(data.path()).recent();
        assert_eq!(recent.places.len(), MAX_PLACES);
        let files = &recent.places[0].files;
        assert_eq!(files.len(), MAX_FILES);
        assert_eq!(&files[..2], &[b, a.clone()]);
        assert_eq!(files.iter().filter(|item| **item == a).count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&history.file).unwrap().permissions().mode()
                    & 0o077,
                0
            );
        }
    }

    #[test]
    fn corrupt_or_unwritable_history_does_not_block_local_use() {
        let data = tempfile::tempdir().unwrap();
        let file = History::new(data.path()).file;
        fs::write(&file, "{").unwrap();
        assert!(History::new(data.path()).recent().places.is_empty());
        let mut history = History::new(&file);
        history.record(
            "main",
            data.path().to_str().unwrap(),
            Kind::Folder,
            None,
        );
        assert!(!history.recent().saved);
        assert!(history.resume("main").is_some());
        assert!(history.clear().is_err());
    }
}
