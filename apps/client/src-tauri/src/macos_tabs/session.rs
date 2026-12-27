//! The open tabs of each account, kept across restarts.
//!
//! This lives in the shell rather than in `localStorage`: only the shell sees
//! every tab, and WebKit may not have flushed its storage when the app quits.
use crate::local_workspace::TabPlace;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct SavedTab {
    pub path: String,
    /// What the tab last showed in the local workspace.
    #[serde(default)]
    pub local: Option<TabPlace>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct SavedTabs {
    pub tabs: Vec<SavedTab>,
    pub selected: usize,
}

pub struct TabSession(Mutex<Accounts>);

struct Accounts {
    file: PathBuf,
    /// The account the pages run as; empty while signed out. Unknown until
    /// the first page has started, and nothing is saved before that.
    active: Option<String>,
    saved: HashMap<String, SavedTabs>,
}

impl TabSession {
    pub fn new(dir: &Path) -> Self {
        let file = dir.join("window-tabs-v1.json");
        let saved = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self(Mutex::new(Accounts {
            file,
            active: None,
            saved,
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Accounts> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Every page calls this as it starts. Returns the tabs to reopen, which
    /// only happens at launch or on signing in with nothing else open:
    /// reloading, or switching accounts, keeps the tabs already there.
    pub fn enter(
        &self,
        account: &str,
        open_tabs: usize,
    ) -> Option<SavedTabs> {
        let mut state = self.lock();
        let previous = state.active.replace(account.to_owned());
        let signed_in_before =
            previous.as_deref().is_some_and(|id| !id.is_empty());
        if signed_in_before
            || previous.as_deref() == Some(account)
            || open_tabs != 1
        {
            return None;
        }
        state
            .saved
            .get(account)
            .filter(|saved| !saved.tabs.is_empty())
            .cloned()
    }

    pub fn store(&self, tabs: SavedTabs) -> io::Result<()> {
        let mut state = self.lock();
        let Some(account) = state.active.clone() else {
            return Ok(());
        };
        // Closing the last tab closes the window. Keep that tab for the next
        // launch instead of remembering an empty window.
        if tabs.tabs.is_empty() || state.saved.get(&account) == Some(&tabs)
        {
            return Ok(());
        }
        state.saved.insert(account, tabs);
        write(&state.file, &state.saved)
    }
}

fn write(
    file: &Path,
    saved: &HashMap<String, SavedTabs>,
) -> io::Result<()> {
    let dir = file.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    // Private to the user, and replaced atomically so quitting during a write
    // cannot truncate it.
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec(saved)?)?;
    temp.persist(file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tabs(paths: &[&str], selected: usize) -> SavedTabs {
        SavedTabs {
            tabs: paths
                .iter()
                .map(|path| SavedTab {
                    path: (*path).to_string(),
                    local: None,
                })
                .collect(),
            selected,
        }
    }

    #[test]
    fn a_restart_reopens_the_tabs_of_the_same_account_once() {
        let dir = tempfile::tempdir().unwrap();
        let ann = tabs(&["/home", "/acme/docs/data?view=1", "/local"], 1);
        let bob = tabs(&["/chat"], 0);
        for (account, open) in [("ann", &ann), ("bob", &bob)] {
            let session = TabSession::new(dir.path());
            session.enter(account, 1);
            session.store(open.clone()).unwrap();
        }

        let session = TabSession::new(dir.path());
        assert_eq!(session.enter("ann", 1), Some(ann));
        assert_eq!(session.enter("ann", 1), None);
        assert_eq!(session.enter("bob", 1), None);
        let session = TabSession::new(dir.path());
        assert_eq!(session.enter("bob", 1), Some(bob));
    }

    #[test]
    fn signing_in_reopens_tabs_only_when_nothing_else_is_open() {
        let dir = tempfile::tempdir().unwrap();
        let ann = tabs(&["/home", "/chat"], 0);
        let session = TabSession::new(dir.path());
        session.enter("ann", 1);
        session.store(ann.clone()).unwrap();

        let session = TabSession::new(dir.path());
        assert_eq!(session.enter("", 1), None);
        assert_eq!(session.enter("ann", 1), Some(ann));

        let session = TabSession::new(dir.path());
        session.enter("", 1);
        assert_eq!(session.enter("ann", 2), None);
    }

    #[test]
    fn nothing_overwrites_the_saved_tabs_before_a_page_starts_or_on_close()
    {
        let dir = tempfile::tempdir().unwrap();
        let ann = tabs(&["/chat"], 0);
        let session = TabSession::new(dir.path());
        session.enter("ann", 1);
        session.store(ann.clone()).unwrap();
        session.store(tabs(&[], 0)).unwrap();

        let session = TabSession::new(dir.path());
        session.store(tabs(&["/"], 0)).unwrap();
        assert_eq!(session.enter("ann", 1), Some(ann));
    }

    #[test]
    fn an_unreadable_file_starts_fresh() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("window-tabs-v1.json"), "{").unwrap();
        let session = TabSession::new(dir.path());
        assert_eq!(session.enter("ann", 1), None);
        session.store(tabs(&["/home"], 0)).unwrap();
        let session = TabSession::new(dir.path());
        assert!(session.enter("ann", 1).is_some());
    }
}
