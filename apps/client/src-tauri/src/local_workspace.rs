use std::{
    io,
    sync::{Arc, Mutex},
};

use library_local_workspace::{Error, Note, Workspace};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct LocalWorkspaceState(Mutex<Option<Arc<OpenedWorkspace>>>);

struct OpenedWorkspace {
    folder: Folder,
    workspace: Workspace,
}

#[derive(Clone, Serialize)]
pub struct Folder {
    path: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum WorkspaceRequest {
    ChooseFile,
    ChooseFolder,
    List { folder: String, query: String },
    Read { folder: String, path: String },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum WorkspaceResponse {
    Folder(Option<Folder>),
    Paths(Vec<String>),
    Note(Option<Note>),
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceError {
    InvalidPath,
    Missing,
    TooLarge,
    InvalidEncoding,
    InvalidManifest,
    FolderChanged,
    Unavailable,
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
    request: WorkspaceRequest,
) -> Result<WorkspaceResponse, WorkspaceError> {
    tauri::async_runtime::spawn_blocking(move || {
        handle_request(&app, request)
    })
    .await
    .map_err(|_| WorkspaceError::Unavailable)?
}

fn handle_request(
    app: &AppHandle,
    request: WorkspaceRequest,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let state = app.state::<LocalWorkspaceState>();
    match request {
        WorkspaceRequest::ChooseFile => {
            choose_file(app).map(WorkspaceResponse::Note)
        }
        WorkspaceRequest::ChooseFolder => {
            choose_folder(app, &state).map(WorkspaceResponse::Folder)
        }
        WorkspaceRequest::List { folder, query } => {
            let opened = state.opened(&folder)?;
            Ok(WorkspaceResponse::Paths(opened.workspace.search(&query)?))
        }
        WorkspaceRequest::Read { folder, path } => {
            let opened = state.opened(&folder)?;
            Ok(WorkspaceResponse::Note(Some(opened.workspace.read(&path)?)))
        }
    }
}

impl LocalWorkspaceState {
    fn opened(
        &self,
        folder: &str,
    ) -> Result<Arc<OpenedWorkspace>, WorkspaceError> {
        self.0
            .lock()
            .map_err(|_| WorkspaceError::Unavailable)?
            .as_ref()
            .filter(|opened| opened.folder.path == folder)
            .cloned()
            .ok_or(WorkspaceError::FolderChanged)
    }
}

fn choose_file(app: &AppHandle) -> Result<Option<Note>, WorkspaceError> {
    let Some(selection) = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = selection
        .into_path()
        .map_err(|_| WorkspaceError::InvalidPath)?;
    let parent = path.parent().ok_or(WorkspaceError::InvalidPath)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(WorkspaceError::InvalidPath)?;
    Ok(Some(Workspace::open(parent)?.read(name)?))
}

fn choose_folder(
    app: &AppHandle,
    state: &LocalWorkspaceState,
) -> Result<Option<Folder>, WorkspaceError> {
    let Some(selection) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = selection
        .into_path()
        .map_err(|_| WorkspaceError::InvalidPath)?;
    let opened = open_folder(&path)?;
    let folder = opened.folder.clone();
    let mut selected =
        state.0.lock().map_err(|_| WorkspaceError::Unavailable)?;
    *selected = Some(Arc::new(opened));
    Ok(Some(folder))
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
            path: path_text,
            name,
        },
        workspace: Workspace::open_folder(path)?,
    })
}
