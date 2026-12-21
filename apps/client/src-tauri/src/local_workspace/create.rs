//! Only the native side supplies initial bytes. A destination provided by
//! the WebView is always relative to a folder already selected in this tab.
use super::{
    history::Kind, LocalWorkspaceState, Selection, WorkspaceError,
    WorkspaceResponse,
};
use library_local_workspace::{Error, Workspace};
use serde::Deserialize;
use std::{fs, path::Path};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentKind {
    Markdown,
    Notebook,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Destination {
    Folder {
        folder: String,
        #[serde(flatten)]
        selection: Selection,
    },
    Picker {
        suggested_name: String,
    },
}

impl DocumentKind {
    fn extension(self) -> &'static str {
        match self {
            Self::Markdown => "md",
            Self::Notebook => "ipynb",
        }
    }

    pub(super) fn create(
        self,
        workspace: &Workspace,
        path: &str,
    ) -> Result<(), WorkspaceError> {
        if !Path::new(path)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(self.extension()))
        {
            return Err(WorkspaceError::InvalidPath);
        }
        let bytes = match self {
            Self::Markdown => Vec::new(),
            Self::Notebook => {
                let mut bytes = serde_json::to_vec_pretty(&serde_json::json!({
                    "nbformat": 4,
                    "nbformat_minor": 5,
                    "metadata": {
                        "kernelspec": {"name":"python3", "language":"python", "display_name":"Python 3"},
                        "language_info": {"name":"python"}
                    },
                    "cells": [{
                        "cell_type":"code",
                        "id": uuid::Uuid::new_v4().simple().to_string(),
                        "metadata": {}, "source": [], "execution_count": null, "outputs": []
                    }]
                })).map_err(|_| WorkspaceError::CreateFailed)?;
                bytes.push(b'\n');
                bytes
            }
        };
        workspace
            .create_document(path, &bytes)
            .map_err(|error| match error {
                Error::Conflict => WorkspaceError::AlreadyExists,
                Error::InvalidPath => WorkspaceError::InvalidPath,
                _ => WorkspaceError::CreateFailed,
            })
    }
}

pub(super) fn request(
    app: &AppHandle,
    state: &LocalWorkspaceState,
    tab: &str,
    kind: DocumentKind,
    destination: Destination,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let suggestion = match destination {
        Destination::Folder { folder, selection } => {
            return state.open_selection(
                tab,
                &folder,
                selection,
                Some(kind),
            );
        }
        Destination::Picker { suggested_name } => suggested_name,
    };
    // Only a localized stem is suggested. The native dialog supplies the
    // directory and final filename, and the native kind selects the suffix.
    if suggestion.trim().is_empty()
        || suggestion.len() > 128
        || !suggestion.chars().all(|c| c.is_alphanumeric() || c == ' ')
    {
        return Err(WorkspaceError::InvalidPath);
    }
    let ext = kind.extension();
    let Some(file) = app
        .dialog()
        .file()
        .add_filter(ext, &[ext])
        .set_file_name(format!("{suggestion}.{ext}"))
        .blocking_save_file()
    else {
        return Ok(WorkspaceResponse::Done);
    };
    let path = file.into_path().map_err(|_| WorkspaceError::InvalidPath)?;
    standalone(state, tab, kind, &path)
}

fn standalone(
    state: &LocalWorkspaceState,
    tab: &str,
    kind: DocumentKind,
    path: &Path,
) -> Result<WorkspaceResponse, WorkspaceError> {
    let invalid = WorkspaceError::InvalidPath;
    if !path.is_absolute() {
        return Err(invalid);
    }
    // Resolve the parent only. Never follow or replace the selected leaf.
    let parent = fs::canonicalize(path.parent().ok_or(invalid)?)?;
    let mut path = parent.join(path.file_name().ok_or(invalid)?);
    if path.extension().is_none() {
        path.set_extension(kind.extension());
    }
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(invalid)?;
    kind.create(&Workspace::open(&parent)?, name)?;
    state.open(tab, &path, Kind::File, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_workspace::{DocumentEdit, Root};
    use serde_json::Value;

    #[test]
    fn create_requests_distinguish_native_picker_from_a_folder_grant() {
        use crate::local_workspace::WorkspaceRequest;
        let parse = |destination: Value| {
            serde_json::from_value::<WorkspaceRequest>(serde_json::json!({
                "action":"create", "kind":"notebook", "destination":destination
            }))
        };
        assert!(matches!(
            parse(serde_json::json!({"suggested_name":"無題"})),
            Ok(WorkspaceRequest::Create {
                destination: Destination::Picker { .. },
                ..
            })
        ));
        assert!(matches!(
            parse(
                serde_json::json!({"path":"a.ipynb","root":"notes","folder":"grant"})
            ),
            Ok(WorkspaceRequest::Create {
                destination: Destination::Folder { .. },
                ..
            })
        ));
        assert!(
            parse(serde_json::json!({"path":"/ungranted.ipynb"})).is_err()
        );
    }

    #[test]
    fn standalone_creates_only_the_picked_file_and_restores_saved_changes()
    {
        let data = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let dest = root.path().join("計画");
        let WorkspaceResponse::Note { handle, note } =
            standalone(&state, "main", DocumentKind::Markdown, &dest)
                .unwrap()
        else {
            panic!()
        };
        assert_eq!(note.path, "計画.md");
        assert!(note.markdown.is_empty());
        assert!(state.lock().unwrap().folders.is_empty());
        assert!(matches!(
            standalone(&state, "main", DocumentKind::Markdown, &dest),
            Err(WorkspaceError::AlreadyExists)
        ));
        assert!(matches!(
            standalone(
                &state,
                "main",
                DocumentKind::Notebook,
                &dest.with_extension("md")
            ),
            Err(WorkspaceError::InvalidPath)
        ));
        state
            .save(
                "main",
                &handle,
                &note.revision,
                DocumentEdit::Markdown("# テスト".into()),
            )
            .unwrap();
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        let restored = LocalWorkspaceState::new(data.path());
        let place =
            restored.lock().unwrap().history.resume("main").unwrap();
        let WorkspaceResponse::Note { note, .. } =
            restored.reopen("main", place).unwrap()
        else {
            panic!()
        };
        assert_eq!(note.markdown, "# テスト");
    }

    #[test]
    fn create_uses_the_selected_root_and_binds_the_new_notebook() {
        let data = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir(root.join("docs")).unwrap();
        fs::write(root.join("library.yaml"), "root: docs").unwrap();
        let state = LocalWorkspaceState::new(data.path());
        let WorkspaceResponse::Folder(Some(folder)) =
            state.open("main", &root, Kind::Folder, None).unwrap()
        else {
            panic!()
        };
        let path = "分析/結果.IPYNB";
        let selection = Selection {
            root: Root::Notes,
            path: path.into(),
        };
        let create = |tab: &str| {
            state.open_selection(
                tab,
                &folder.id,
                selection.clone(),
                Some(DocumentKind::Notebook),
            )
        };
        assert!(matches!(
            create("elsewhere"),
            Err(WorkspaceError::FolderChanged)
        ));
        let WorkspaceResponse::Notebook(book) = create("main").unwrap()
        else {
            panic!()
        };
        let new_file = root.join("docs").join(path);
        assert!(!root.join(path).exists());
        let read = || {
            serde_json::from_slice::<Value>(&fs::read(&new_file).unwrap())
                .unwrap()
        };
        let json = read();
        assert_eq!(json["nbformat"], 4);
        assert_eq!(json["nbformat_minor"], 5);
        assert_eq!(json["metadata"]["kernelspec"]["name"], "python3");
        let cell = &json["cells"][0];
        assert_eq!(cell["cell_type"], "code");
        assert!(cell["id"].as_str().is_some_and(|id| !id.is_empty()));
        assert_eq!(cell["source"], serde_json::json!([]));
        assert!(cell["execution_count"].is_null());
        assert!(matches!(
            create("main"),
            Err(WorkspaceError::AlreadyExists)
        ));
        assert_eq!(json, read());
        let edits = serde_json::from_str(
            r#"[{"kind":"existing","index":0,"source":"print(42)"}]"#,
        )
        .unwrap();
        state
            .save(
                "main",
                &book.handle,
                &book.revision,
                DocumentEdit::Notebook(edits),
            )
            .unwrap();
        let changed = read();
        assert_eq!(changed["cells"][0]["id"], cell["id"]);
        assert!(changed["cells"][0]["source"]
            .to_string()
            .contains("print(42)"));
        let history = state.lock().unwrap().history.resume("main").unwrap();
        assert_eq!(history.files.first(), Some(&selection));
        let other = Selection {
            root: Root::Files,
            path: "tasks.md".into(),
        };
        state
            .open_selection(
                "main",
                &folder.id,
                other,
                Some(DocumentKind::Markdown),
            )
            .unwrap();
        assert!(root.join("tasks.md").is_file());
        state.release_folder("main");
        assert!(matches!(
            create("main"),
            Err(WorkspaceError::FolderChanged)
        ));
    }
}
