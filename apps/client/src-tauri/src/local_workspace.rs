mod create;
mod history;
mod notebook;

use create::{Destination, DocumentKind};
#[cfg(target_os = "macos")]
pub use history::TabPlace;
use history::{History, Kind, Place, Recents, Selection};
use std::{
    collections::HashMap,
    fs, io,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex, MutexGuard,
    },
};

use library_local_workspace::{
    is_notebook, Error, FileListing, FilePreview, Note, Workspace,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, Webview};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

pub struct LocalWorkspaceState(Mutex<Registry>);

struct Registry {
    folders: HashMap<String, Arc<OpenedWorkspace>>,
    documents: HashMap<String, OpenDocument>,
    history: History,
}

// A tab can save only its current document. New paths require a folder
// grant or an explicit native picker for a single standalone document.
struct OpenDocument {
    handle: String,
    workspace: Arc<Workspace>,
    path: String,
    revision: String,
    dirty: bool,
    pending: Option<Close>,
}

#[derive(Clone, Copy)]
enum Close {
    Tab,
    Quit,
}

enum DocumentEdit {
    Notebook(Vec<notebook::CellEdit>),
    Markdown(String),
}

struct OpenedWorkspace {
    folder: Folder,
    notes: Result<Arc<Workspace>, WorkspaceError>,
    files: Arc<Workspace>,
    search: AtomicUsize,
}

impl OpenedWorkspace {
    fn notes(&self) -> Result<&Arc<Workspace>, WorkspaceError> {
        self.notes.as_ref().map_err(|err| *err)
    }
}

#[derive(Clone, Serialize)]
pub struct Folder {
    id: String,
    path: String,
    name: String,
    last: Option<Selection>,
}

#[derive(
    Clone, Copy, Debug, Deserialize, Default, PartialEq, Serialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Root {
    #[default]
    Notes,
    Files,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum WorkspaceRequest {
    ChooseFile,
    ChooseFolder,
    Create {
        kind: DocumentKind,
        destination: Destination,
    },
    Restore,
    Recent,
    Reopen {
        id: String,
    },
    ClearRecent,
    BackToNote {
        folder: String,
        path: String,
        root: Root,
    },
    List {
        folder: String,
        query: String,
    },
    Read {
        folder: String,
        path: String,
        #[serde(default)]
        root: Root,
    },
    SaveNotebook {
        handle: String,
        revision: String,
        cells: Vec<notebook::CellEdit>,
    },
    SaveMarkdown {
        handle: String,
        revision: String,
        markdown: String,
    },
    DocumentDirty {
        handle: String,
        dirty: bool,
    },
    FinishDocumentClose {
        handle: String,
        confirmed: bool,
    },
    Explore {
        folder: String,
        path: String,
        query: String,
    },
    Preview {
        folder: String,
        path: String,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum WorkspaceResponse {
    Folder(Option<Folder>),
    Paths(Vec<String>),
    Note {
        handle: String,
        #[serde(flatten)]
        note: Note,
    },
    Notebook(notebook::Notebook),
    Saved {
        revision: String,
    },
    Listing(FileListing),
    Preview(FilePreview),
    Recent(Recents),
    Done,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceError {
    InvalidPath,
    Missing,
    TooLarge,
    InvalidEncoding,
    InvalidNotebook,
    NotebookTooLarge,
    AlreadyExists,
    CreateFailed,
    DocumentConflict,
    DocumentSave,
    InvalidManifest,
    FolderChanged,
    History,
    Unavailable,
}

impl From<io::Error> for WorkspaceError {
    fn from(error: io::Error) -> Self {
        Self::from(Error::Io(error))
    }
}

impl From<Error> for WorkspaceError {
    fn from(error: Error) -> Self {
        match error {
            Error::InvalidPath => Self::InvalidPath,
            Error::TooLarge => Self::TooLarge,
            Error::InvalidEncoding => Self::InvalidEncoding,
            Error::InvalidManifest { .. } => Self::InvalidManifest,
            Error::Io(error) if error.kind() == io::ErrorKind::NotFound => {
                Self::Missing
            }
            Error::Conflict | Error::Io(_) => Self::Unavailable,
        }
    }
}

#[tauri::command]
pub async fn local_workspace(
    app: AppHandle,
    webview: Webview,
    request: WorkspaceRequest,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let url = webview.url().map_err(|_| WorkspaceError::Unavailable)?;
    if !local_entry(&url, app.config().build.dev_url.as_ref()) {
        return Err(WorkspaceError::Unavailable);
    }
    let tab = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let response = handle_request(&app, &tab, request);
        // Opening a folder or file moves the tab without a navigation.
        #[cfg(target_os = "macos")]
        crate::macos_tabs::save_tabs(&app);
        response
    })
    .await
    .map_err(|_| WorkspaceError::Unavailable)?
}

// Keep persistent access to local folders in the desktop's local document.
// The cloud, shared pages, and external navigations have no history API.
fn local_entry(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    let packaged = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost"))
            | ("http" | "https", Some("tauri.localhost"))
    );
    let development = cfg!(debug_assertions)
        && dev.is_some_and(|origin| url.origin() == origin.origin());
    (packaged || development) && matches!(url.path(), "/local" | "/local/")
}

fn handle_request(
    app: &AppHandle,
    tab: &str,
    request: WorkspaceRequest,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let state = app.state::<LocalWorkspaceState>();
    match request {
        WorkspaceRequest::ChooseFile => {
            choose(app, &state, tab, Kind::File)
        }
        WorkspaceRequest::ChooseFolder => {
            choose(app, &state, tab, Kind::Folder)
        }
        WorkspaceRequest::Create { kind, destination } => {
            create::request(app, &state, tab, kind, destination)
        }
        WorkspaceRequest::Restore => {
            let place = state.lock()?.history.resume(tab);
            match place {
                Some(place) => state.reopen(tab, place),
                None => Ok(WorkspaceResponse::Done),
            }
        }
        WorkspaceRequest::Recent => {
            Ok(WorkspaceResponse::Recent(state.lock()?.history.recent()))
        }
        WorkspaceRequest::Reopen { id } => {
            let place = state
                .lock()?
                .history
                .find(&id)
                .ok_or(WorkspaceError::Missing)?;
            state.reopen(tab, place)
        }
        WorkspaceRequest::ClearRecent => {
            state.lock()?.history.clear()?;
            Ok(WorkspaceResponse::Done)
        }
        WorkspaceRequest::BackToNote { folder, path, root } => {
            let opened = state.opened(tab, &folder)?;
            let selected = Selection { path, root };
            state.remember(tab, &opened, selected, true)?;
            Ok(WorkspaceResponse::Done)
        }
        WorkspaceRequest::List { folder, query } => {
            let opened = state.opened(tab, &folder)?;
            opened.search.fetch_add(1, Ordering::Relaxed);
            Ok(WorkspaceResponse::Paths(
                opened
                    .notes()?
                    .search_documents(&query, notebook::matches)?,
            ))
        }
        WorkspaceRequest::Read { folder, path, root } => {
            state.read(tab, &folder, Selection { root, path })
        }
        WorkspaceRequest::SaveNotebook {
            handle,
            revision,
            cells,
        } => state.save(
            tab,
            &handle,
            &revision,
            DocumentEdit::Notebook(cells),
        ),
        WorkspaceRequest::SaveMarkdown {
            handle,
            revision,
            markdown,
        } => state.save(
            tab,
            &handle,
            &revision,
            DocumentEdit::Markdown(markdown),
        ),
        WorkspaceRequest::DocumentDirty { handle, dirty } => {
            state.lock()?.document(tab, &handle)?.dirty = dirty;
            Ok(WorkspaceResponse::Done)
        }
        WorkspaceRequest::FinishDocumentClose { handle, confirmed } => {
            let intent = {
                let mut registry = state.lock()?;
                let book = registry.document(tab, &handle)?;
                let intent = book
                    .pending
                    .take()
                    .ok_or(WorkspaceError::Unavailable)?;
                if !confirmed {
                    return Ok(WorkspaceResponse::Done);
                }
                book.dirty = false;
                intent
            };
            match intent {
                Close::Quit => {
                    // If another tab prompts and the user cancels there,
                    // do not leave an already discarded editor open.
                    #[cfg(target_os = "macos")]
                    if state
                        .lock()?
                        .documents
                        .values()
                        .any(|file| file.dirty)
                    {
                        crate::macos_tabs::close_tab_webview(app, tab)
                            .map_err(|_| WorkspaceError::Unavailable)?;
                    }
                    app.exit(0);
                }
                Close::Tab => {
                    #[cfg(target_os = "macos")]
                    crate::macos_tabs::close_tab_webview(app, tab)
                        .map_err(|_| WorkspaceError::Unavailable)?;
                    #[cfg(not(target_os = "macos"))]
                    app.get_webview(tab)
                        .ok_or(WorkspaceError::Unavailable)?
                        .window()
                        .destroy()
                        .map_err(|_| WorkspaceError::Unavailable)?;
                }
            }
            Ok(WorkspaceResponse::Done)
        }
        WorkspaceRequest::Explore {
            folder,
            path,
            query,
        } => {
            let opened = state.opened(tab, &folder)?;
            let list = if query.trim().is_empty() {
                if path.is_empty() {
                    opened.search.fetch_add(1, Ordering::Relaxed);
                }
                opened.files.children(&path)?
            } else {
                let version = opened
                    .search
                    .fetch_add(1, Ordering::Relaxed)
                    .wrapping_add(1);
                opened.files.find_files(&query, || {
                    opened.search.load(Ordering::Relaxed) != version
                })?
            };
            Ok(WorkspaceResponse::Listing(list))
        }
        WorkspaceRequest::Preview { folder, path } => {
            let opened = state.opened(tab, &folder)?;
            let preview = opened.files.preview_file(&path)?;
            state.remember(
                tab,
                &opened,
                Selection {
                    root: Root::Files,
                    path,
                },
                false,
            )?;
            Ok(WorkspaceResponse::Preview(preview))
        }
    }
}

// A native window close/quit bypasses WebView beforeunload, in particular
// when a tab is a child WebView. Let the owning editor ask before closing.
pub fn guard_close<R: Runtime>(
    app: &AppHandle<R>,
    tab: Option<&str>,
) -> bool {
    let state = app.state::<LocalWorkspaceState>();
    let target = {
        let Ok(mut registry) = state.lock() else {
            return false;
        };
        registry
            .documents
            .iter_mut()
            .find(|(label, book)| {
                book.dirty && tab.is_none_or(|tab| label.as_str() == tab)
            })
            .map(|(label, book)| {
                book.pending = Some(if tab.is_some() {
                    Close::Tab
                } else {
                    Close::Quit
                });
                (label.clone(), book.handle.clone())
            })
    };
    let Some((label, handle)) = target else {
        return false;
    };
    #[cfg(target_os = "macos")]
    if app
        .state::<crate::macos_tabs::WindowTabsState>()
        .selected_label()
        != label
    {
        let _ = crate::macos_tabs::activate_tab(app, &label);
    }
    if let Err(error) = app.emit_to(
        tauri::EventTarget::webview(label),
        "library-document-close",
        handle,
    ) {
        log::error!("failed to request document close: {error}");
    }
    true
}

fn read_document(
    workspace: &Workspace,
    path: &str,
) -> Result<WorkspaceResponse, WorkspaceError> {
    if is_notebook(path) {
        Ok(WorkspaceResponse::Notebook(notebook::read(
            workspace, path,
        )?))
    } else {
        Ok(WorkspaceResponse::Note {
            handle: Uuid::new_v4().to_string(),
            note: workspace.read(path)?,
        })
    }
}

impl LocalWorkspaceState {
    pub fn new(data: &Path) -> Self {
        Self(Mutex::new(Registry {
            folders: HashMap::new(),
            documents: HashMap::new(),
            history: History::new(data),
        }))
    }

    fn lock(&self) -> Result<MutexGuard<'_, Registry>, WorkspaceError> {
        self.0.lock().map_err(|_| WorkspaceError::Unavailable)
    }

    pub fn release_folder(&self, tab: &str) {
        if let Ok(mut state) = self.lock() {
            state.release(tab);
        }
    }

    pub fn close_tab(&self, tab: &str) {
        if let Ok(mut state) = self.lock() {
            state.release(tab);
            state.history.closed(tab);
        }
    }

    /// The folder or file a tab would resume.
    #[cfg(target_os = "macos")]
    pub fn tab_place(&self, tab: &str) -> Option<TabPlace> {
        self.lock().ok()?.history.tab(tab)
    }

    #[cfg(target_os = "macos")]
    pub fn restore_tab(&self, tab: &str, place: Option<TabPlace>) {
        if let (Ok(mut state), Some(place)) = (self.lock(), place) {
            state.history.restore_tab(tab, place);
        }
    }

    fn reopen(
        &self,
        tab: &str,
        place: Place,
    ) -> Result<WorkspaceResponse, WorkspaceError> {
        let path = Path::new(&place.path);
        // Do not grant access through a symlink substituted for a remembered
        // folder, file or parent directory after the original selection.
        if fs::canonicalize(path)? != path {
            return Err(WorkspaceError::InvalidPath);
        }
        self.open(tab, path, place.kind, Some(&place))
    }

    fn open(
        &self,
        tab: &str,
        path: &Path,
        kind: Kind,
        previous: Option<&Place>,
    ) -> Result<WorkspaceResponse, WorkspaceError> {
        let path_text = path.to_str().ok_or(WorkspaceError::InvalidPath)?;
        match kind {
            Kind::Folder => {
                let opened = open_folder(path)?;
                let mut state = self.lock()?;
                state.check_history(previous)?;
                Ok(WorkspaceResponse::Folder(Some(
                    state.select(tab, opened, previous),
                )))
            }
            Kind::File => {
                let parent =
                    path.parent().ok_or(WorkspaceError::InvalidPath)?;
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or(WorkspaceError::InvalidPath)?;
                let workspace = Arc::new(Workspace::open(parent)?);
                let mut document = read_document(&workspace, name)?;
                let mut state = self.lock()?;
                state.check_history(previous)?;
                state.release(tab);
                state.bind(tab, &mut document, &workspace, name);
                state.history.record(tab, path_text, Kind::File, None);
                Ok(document)
            }
        }
    }

    fn read(
        &self,
        tab: &str,
        folder: &str,
        selection: Selection,
    ) -> Result<WorkspaceResponse, WorkspaceError> {
        self.open_selection(tab, folder, selection, None)
    }

    fn open_selection(
        &self,
        tab: &str,
        folder: &str,
        selection: Selection,
        create: Option<DocumentKind>,
    ) -> Result<WorkspaceResponse, WorkspaceError> {
        let opened = self.opened(tab, folder)?;
        let workspace = match selection.root {
            Root::Notes => opened.notes()?,
            Root::Files => &opened.files,
        };
        // A stale tab cannot create a file under a previous folder grant.
        if let Some(kind) = create {
            let state = self.lock()?;
            state.check_folder(tab, &opened)?;
            kind.create(workspace, &selection.path)?;
        }
        let mut document = read_document(workspace, &selection.path)?;
        let mut state = self.lock()?;
        state.check_folder(tab, &opened)?;
        state.bind(tab, &mut document, workspace, &selection.path);
        state.history.record(
            tab,
            &opened.folder.path,
            Kind::Folder,
            Some(selection),
        );
        Ok(document)
    }

    fn save(
        &self,
        tab: &str,
        handle: &str,
        revision: &str,
        edit: DocumentEdit,
    ) -> Result<WorkspaceResponse, WorkspaceError> {
        let mut state = self.lock()?;
        let opened = state.document(tab, handle)?;
        if opened.revision != revision {
            return Err(WorkspaceError::DocumentConflict);
        }
        let revision = match edit {
            DocumentEdit::Notebook(cells) if is_notebook(&opened.path) => {
                notebook::save(
                    &opened.workspace,
                    &opened.path,
                    revision,
                    cells,
                )?
            }
            DocumentEdit::Markdown(markdown)
                if !is_notebook(&opened.path) =>
            {
                opened
                    .workspace
                    .replace_markdown(&opened.path, revision, &markdown)
                    .map_err(|error| match error {
                        Error::TooLarge => WorkspaceError::TooLarge,
                        Error::Conflict => WorkspaceError::DocumentConflict,
                        _ => WorkspaceError::DocumentSave,
                    })?
            }
            _ => return Err(WorkspaceError::InvalidPath),
        };
        opened.revision.clone_from(&revision);
        opened.dirty = false;
        Ok(WorkspaceResponse::Saved { revision })
    }

    fn opened(
        &self,
        tab: &str,
        folder: &str,
    ) -> Result<Arc<OpenedWorkspace>, WorkspaceError> {
        self.lock()?
            .folders
            .get(tab)
            .filter(|opened| opened.folder.id == folder)
            .cloned()
            .ok_or(WorkspaceError::FolderChanged)
    }

    fn remember(
        &self,
        tab: &str,
        opened: &OpenedWorkspace,
        selection: Selection,
        returning: bool,
    ) -> Result<(), WorkspaceError> {
        let mut state = self.lock()?;
        let folder = &opened.folder;
        state.check_folder(tab, opened)?;
        // A return from a preview reuses a mounted note. Only accept a
        // selection which was previously read through this directory grant.
        if !returning || state.history.contains(&folder.path, &selection) {
            state.history.record(
                tab,
                &folder.path,
                Kind::Folder,
                Some(selection),
            );
        }
        Ok(())
    }
}

impl Registry {
    fn check_folder(
        &self,
        tab: &str,
        opened: &OpenedWorkspace,
    ) -> Result<(), WorkspaceError> {
        self.folders
            .get(tab)
            .filter(|current| current.folder.id == opened.folder.id)
            .map(|_| ())
            .ok_or(WorkspaceError::FolderChanged)
    }

    fn bind(
        &mut self,
        tab: &str,
        document: &mut WorkspaceResponse,
        workspace: &Arc<Workspace>,
        path: &str,
    ) {
        let (handle, revision) = match document {
            WorkspaceResponse::Notebook(book) => {
                (&mut book.handle, &book.revision)
            }
            WorkspaceResponse::Note { handle, note } => {
                (handle, &note.revision)
            }
            _ => return,
        };
        if let Some(previous) = self.documents.get(tab).filter(|previous| {
            !previous.dirty
                && Arc::ptr_eq(workspace, &previous.workspace)
                && path == previous.path
                && revision == &previous.revision
        }) {
            handle.clone_from(&previous.handle);
            return;
        }
        self.documents.insert(
            tab.to_owned(),
            OpenDocument {
                handle: handle.clone(),
                workspace: workspace.clone(),
                path: path.to_owned(),
                revision: revision.clone(),
                dirty: false,
                pending: None,
            },
        );
    }

    fn document(
        &mut self,
        tab: &str,
        handle: &str,
    ) -> Result<&mut OpenDocument, WorkspaceError> {
        self.documents
            .get_mut(tab)
            .filter(|book| book.handle == handle)
            .ok_or(WorkspaceError::FolderChanged)
    }

    fn release(&mut self, tab: &str) {
        self.documents.remove(tab);
        if let Some(previous) = self.folders.remove(tab) {
            previous.search.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn check_history(
        &self,
        previous: Option<&Place>,
    ) -> Result<(), WorkspaceError> {
        if previous
            .is_some_and(|place| self.history.find(&place.id).is_none())
        {
            return Err(WorkspaceError::FolderChanged);
        }
        Ok(())
    }

    fn select(
        &mut self,
        tab: &str,
        opened: OpenedWorkspace,
        previous: Option<&Place>,
    ) -> Folder {
        let mut folder = opened.folder.clone();
        let last = previous.and_then(|place| place.files.first().cloned());
        folder.last =
            self.history.record(tab, &folder.path, Kind::Folder, last);
        self.release(tab);
        self.folders.insert(tab.to_owned(), Arc::new(opened));
        folder
    }
}

fn choose(
    app: &AppHandle,
    state: &LocalWorkspaceState,
    tab: &str,
    kind: Kind,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let picker = app.dialog().file();
    let selected = match kind {
        Kind::Folder => picker.blocking_pick_folder(),
        Kind::File => picker
            .add_filter("Markdown / Jupyter Notebook", &["md", "ipynb"])
            .blocking_pick_file(),
    };
    let Some(selection) = selected else {
        return Ok(WorkspaceResponse::Done);
    };
    let path = selection
        .into_path()
        .map_err(|_| WorkspaceError::InvalidPath)?;
    if !path.is_absolute()
        || (kind == Kind::File && !fs::symlink_metadata(&path)?.is_file())
    {
        return Err(WorkspaceError::InvalidPath);
    }
    state.open(tab, &fs::canonicalize(path)?, kind, None)
}

fn open_folder(
    path: &std::path::Path,
) -> Result<OpenedWorkspace, WorkspaceError> {
    if !path.is_absolute() {
        return Err(WorkspaceError::InvalidPath);
    }
    let path_text =
        path.to_str().ok_or(WorkspaceError::InvalidPath)?.to_owned();
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(&path_text)
        .to_owned();
    Ok(OpenedWorkspace {
        folder: Folder {
            id: Uuid::new_v4().to_string(),
            path: path_text,
            name,
            last: None,
        },
        // An invalid library.yaml is an error in Notes only. Files can
        // still show the selected folder, including the manifest itself.
        files: Arc::new(Workspace::open(path)?),
        notes: Workspace::open_folder(path)
            .map(Arc::new)
            .map_err(WorkspaceError::from),
        search: AtomicUsize::new(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_desktop_local_entry_can_resume_a_workspace() {
        for url in
            ["tauri://localhost/local/", "http://tauri.localhost/local"]
        {
            assert!(local_entry(&url.parse().unwrap(), None), "{url}");
        }
        for url in [
            "tauri://localhost",
            "tauri://localhost/home",
            "tauri://localhost/public/page",
            "https://example.org/local",
        ] {
            assert!(!local_entry(&url.parse().unwrap(), None), "{url}");
        }
    }

    #[test]
    fn restart_restores_a_folder_and_selection_under_a_fresh_grant() {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(root.path()).unwrap();
        fs::write(path.join("main.py"), "private contents").unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let WorkspaceResponse::Folder(Some(first)) =
            state.open("main", &path, Kind::Folder, None).unwrap()
        else {
            panic!()
        };
        let grant = state.opened("main", &first.id).unwrap();
        let file = Selection {
            root: Root::Files,
            path: "main.py".to_owned(),
        };
        state.remember("main", &grant, file.clone(), false).unwrap();
        state.release_folder("main");
        assert!(state.opened("main", &first.id).is_err());
        assert!(state
            .remember("main", &grant, file.clone(), false)
            .is_err());
        drop(state);
        let saved =
            fs::read_to_string(data.path().join("local-workspace-v1.json"))
                .unwrap();
        assert!(!saved.contains("private contents"));
        assert!(!saved.contains(&first.id));
        let state = LocalWorkspaceState::new(data.path());
        let place = state.lock().unwrap().history.resume("main").unwrap();
        assert!(state.lock().unwrap().history.resume("other").is_none());
        assert!(state.lock().unwrap().history.find(&first.path).is_none());
        let WorkspaceResponse::Folder(Some(reopened)) =
            state.reopen("main", place.clone()).unwrap()
        else {
            panic!()
        };
        assert_eq!(reopened.path, first.path);
        assert_ne!(reopened.id, first.id);
        assert_eq!(reopened.last, Some(file));
        assert!(state.opened("other", &reopened.id).is_err());
        state.lock().unwrap().history.clear().unwrap();
        assert!(state.reopen("main", place).is_err());
        assert!(state.opened("main", &reopened.id).is_ok());
        assert!(LocalWorkspaceState::new(data.path())
            .lock()
            .unwrap()
            .history
            .resume("main")
            .is_none());
        assert!(path.join("main.py").is_file());
    }

    #[test]
    fn direct_and_folder_reads_agree_and_notebook_history_uses_the_file_on_disk(
    ) {
        let root = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(root.path()).unwrap();
        let name = "sample.ipynb";
        let file = path.join(name);
        fs::write(
            &file,
            include_bytes!("../../docs/jupyter-preview.ipynb"),
        )
        .unwrap();
        let opened = open_folder(&path).unwrap();
        let from_folder = read_document(&opened.files, name).unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let direct = state.open("main", &file, Kind::File, None).unwrap();
        let serialized = serde_json::to_value(direct).unwrap();
        let folder = serde_json::to_value(from_folder).unwrap();
        assert_ne!(serialized["handle"], folder["handle"]);
        assert_eq!(serialized["notebook"], folder["notebook"]);
        assert_eq!(serialized["revision"], folder["revision"]);
        assert_eq!(serialized["notebook"]["language"], "python");
        assert!(serialized["notebook"]["cells"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["outputs"]["outputs"][0]["kind"] == "png"));
        assert!(state.lock().unwrap().folders.is_empty());
        let history =
            fs::read_to_string(data.path().join("local-workspace-v1.json"))
                .unwrap();
        assert!(!history.contains("sales"));
        assert!(!history.contains("iVBOR"));
        let state = LocalWorkspaceState::new(data.path());
        let place = state.lock().unwrap().history.resume("main").unwrap();
        fs::write(&file, br#"{"nbformat":4,"cells":[]}"#).unwrap();
        let updated =
            serde_json::to_value(state.reopen("main", place).unwrap())
                .unwrap();
        assert_ne!(updated["revision"], serialized["revision"]);
        assert_eq!(updated["notebook"]["cells"], serde_json::json!([]));
        let broken = path.join("broken.ipynb");
        fs::write(&broken, b"not a notebook").unwrap();
        assert!(matches!(
            state.open("main", &broken, Kind::File, None),
            Err(WorkspaceError::InvalidNotebook)
        ));
        assert_eq!(state.lock().unwrap().history.recent().places.len(), 1);
    }

    #[test]
    fn only_the_bound_notebook_is_writable_and_changes_are_detected() {
        let root = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let repo = fs::canonicalize(root.path()).unwrap();
        fs::create_dir(repo.join("docs")).unwrap();
        fs::write(repo.join("library.yaml"), "root: docs").unwrap();
        let original = include_bytes!("../../docs/jupyter-preview.ipynb");
        let name = "analysis.ipynb";
        let path = repo.join("docs").join(name);
        fs::write(&path, original).unwrap();
        fs::write(repo.join(name), original).unwrap();
        let WorkspaceResponse::Notebook(direct) =
            state.open("main", &path, Kind::File, None).unwrap()
        else {
            panic!()
        };
        let handle = &direct.handle;
        let rev = &direct.revision;
        let edits = || {
            let mut cells: Vec<_> =
                (0..serde_json::from_slice::<serde_json::Value>(original)
                    .unwrap()["cells"]
                    .as_array()
                    .unwrap()
                    .len())
                    .map(|index| notebook::CellEdit::Existing {
                        index,
                        source: None,
                        result: None,
                    })
                    .collect();
            cells.push(notebook::CellEdit::Markdown {
                source: "追加したセル".into(),
            });
            DocumentEdit::Notebook(cells)
        };
        assert!(state.save("other", handle, rev, edits()).is_err());
        assert!(state.save("main", "bad", rev, edits()).is_err());
        assert!(state.save("main", handle, "bad", edits()).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let WorkspaceResponse::Saved { revision } =
            state.save("main", handle, rev, edits()).unwrap()
        else {
            panic!()
        };
        assert_ne!(&revision, rev);
        let saved: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let before: serde_json::Value =
            serde_json::from_slice(original).unwrap();
        assert_eq!(saved["metadata"], before["metadata"]);
        let cells = saved["cells"].as_array().unwrap();
        assert_eq!(
            &cells[..cells.len() - 1],
            before["cells"].as_array().unwrap()
        );
        assert_eq!(cells.last().unwrap()["source"][0], "追加したセル");
        assert!(state.save("main", handle, rev, edits()).is_err());
        let WorkspaceResponse::Folder(Some(folder)) =
            state.open("main", &repo, Kind::Folder, None).unwrap()
        else {
            panic!()
        };
        assert!(state.save("main", handle, &revision, edits()).is_err());
        let WorkspaceResponse::Notebook(notes) = state
            .read(
                "main",
                &folder.id,
                Selection {
                    root: Root::Notes,
                    path: name.into(),
                },
            )
            .unwrap()
        else {
            panic!()
        };
        state
            .save(
                "main",
                &notes.handle,
                &revision,
                DocumentEdit::Notebook(vec![]),
            )
            .unwrap();
        assert_eq!(fs::read(repo.join(name)).unwrap(), original);
        let WorkspaceResponse::Notebook(files) = state
            .read(
                "main",
                &folder.id,
                Selection {
                    root: Root::Files,
                    path: "docs/analysis.ipynb".into(),
                },
            )
            .unwrap()
        else {
            panic!()
        };
        assert_ne!(files.revision, revision);
        fs::write(&path, "modified outside").unwrap();
        assert!(matches!(
            state.save(
                "main",
                &files.handle,
                &files.revision,
                DocumentEdit::Notebook(vec![])
            ),
            Err(WorkspaceError::DocumentConflict)
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), "modified outside");
        state.close_tab("main");
        assert!(state.lock().unwrap().documents.is_empty());
    }

    #[test]
    fn standalone_markdown_saves_are_scoped_and_conflict_checked() {
        let root = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let path = fs::canonicalize(root.path()).unwrap().join("README.md");
        fs::write(&path, "# First\n").unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let WorkspaceResponse::Note { handle, note } =
            state.open("main", &path, Kind::File, None).unwrap()
        else {
            panic!()
        };
        assert!(state
            .save(
                "main",
                &handle,
                &note.revision,
                DocumentEdit::Notebook(vec![])
            )
            .is_err());
        let content = "# 第二章\n\n**編集**\n";
        let edit = || DocumentEdit::Markdown(content.to_owned());
        assert!(state
            .save("other", &handle, &note.revision, edit())
            .is_err());
        let WorkspaceResponse::Saved { revision } =
            state.save("main", &handle, &note.revision, edit()).unwrap()
        else {
            panic!()
        };
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        assert_ne!(revision, note.revision);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        fs::write(&path, "new content").unwrap();
        assert!(matches!(
            state.save("main", &handle, &revision, edit()),
            Err(WorkspaceError::DocumentConflict)
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), "new content");
        state.release_folder("main");
        assert!(state.save("main", &handle, &revision, edit()).is_err());
    }

    #[test]
    fn standalone_files_are_read_again_and_never_grant_the_parent_directory(
    ) {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let file = fs::canonicalize(root.path()).unwrap().join("notes.md");
        fs::write(&file, "previous text").unwrap();
        LocalWorkspaceState::new(data.path())
            .open("main", &file, Kind::File, None)
            .unwrap();
        fs::write(&file, "current text").unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let place = state.lock().unwrap().history.resume("main").unwrap();
        let WorkspaceResponse::Note { note, .. } =
            state.reopen("main", place.clone()).unwrap()
        else {
            panic!()
        };
        assert_eq!(note.markdown, "current text");
        assert!(state.lock().unwrap().folders.is_empty());
        fs::remove_file(&file).unwrap();
        assert!(matches!(
            state.reopen("main", place),
            Err(WorkspaceError::Missing)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn replacing_a_saved_directory_with_a_symlink_does_not_redirect_access()
    {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let target = fs::canonicalize(root.path()).unwrap().join("repo");
        fs::create_dir(&target).unwrap();
        let state = LocalWorkspaceState::new(data.path());
        state.open("main", &target, Kind::Folder, None).unwrap();
        state.release_folder("main");
        let place = state.lock().unwrap().history.resume("main").unwrap();
        fs::rename(&target, root.path().join("moved")).unwrap();
        std::os::unix::fs::symlink(data.path(), &target).unwrap();
        assert!(matches!(
            state.reopen("main", place),
            Err(WorkspaceError::InvalidPath)
        ));
        assert!(state.lock().unwrap().folders.is_empty());
    }

    #[test]
    fn a_folder_grant_belongs_to_one_tab_and_expires_on_replacement_or_close(
    ) {
        let root = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let pick = |tab| {
            state.lock().unwrap().select(
                tab,
                open_folder(root.path()).unwrap(),
                None,
            )
        };
        let a = pick("first");
        let b = pick("second");
        assert_ne!(a.id, b.id);
        assert!(state.opened("first", &a.path).is_err());
        assert!(state.opened("first", &b.id).is_err());
        let previous = state.opened("first", &a.id).unwrap();
        let replacement = pick("first");
        assert_ne!(previous.search.load(Ordering::Relaxed), 0);
        assert!(state.opened("first", &a.id).is_err());
        assert!(state.opened("first", &replacement.id).is_ok());
        state.close_tab("first");
        assert!(state.opened("first", &replacement.id).is_err());
        assert!(state.opened("second", &b.id).is_ok());
    }

    #[test]
    fn notes_follow_the_manifest_and_files_start_at_the_selected_folder() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        std::fs::create_dir(dir.join("docs")).unwrap();
        std::fs::write(dir.join("library.yaml"), "root: docs").unwrap();
        std::fs::write(dir.join("docs/hello.md"), "hello").unwrap();
        std::fs::write(dir.join("main.py"), "print('hello')").unwrap();
        let opened = open_folder(dir).unwrap();
        let notes = opened.notes().unwrap();
        assert_eq!(notes.list().unwrap(), ["hello.md"]);
        assert_eq!(opened.files.list().unwrap(), ["docs/hello.md"]);
        assert!(notes.preview_file("main.py").is_err());
        assert!(opened.files.preview_file("main.py").is_ok());
    }

    #[test]
    fn an_invalid_manifest_blocks_notes_but_not_file_browsing() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("library.yaml"), "root: ../bad")
            .unwrap();
        let opened = open_folder(root.path()).unwrap();
        assert!(matches!(
            opened.notes(),
            Err(WorkspaceError::InvalidManifest)
        ));
        let files = opened.files.children("").unwrap();
        assert_eq!(files.entries[0].path, "library.yaml");
        assert!(opened.files.preview_file("library.yaml").is_ok());
    }
}
