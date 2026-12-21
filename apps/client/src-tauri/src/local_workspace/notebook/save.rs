//! Bind edits to the local document revision before and during the write.
use super::{Workspace, WorkspaceError};
use library_local_workspace::Error;
pub use library_notebook::CellEdit;

pub fn save(
    workspace: &Workspace,
    path: &str,
    revision: &str,
    edits: Vec<CellEdit>,
) -> Result<String, WorkspaceError> {
    let (bytes, current) =
        workspace.read_notebook(path).map_err(|e| match e {
            Error::TooLarge => WorkspaceError::DocumentConflict,
            Error::Io(e) if e.kind() == std::io::ErrorKind::NotFound => {
                WorkspaceError::DocumentConflict
            }
            _ => WorkspaceError::DocumentSave,
        })?;
    if current != revision {
        return Err(WorkspaceError::DocumentConflict);
    }
    let encoded = library_notebook::encode(&bytes, edits)
        .map_err(|_| WorkspaceError::InvalidNotebook)?;
    // Validate the actual serialized notebook before the atomic replacement.
    library_notebook::parse(&encoded)
        .ok_or(WorkspaceError::InvalidNotebook)?;
    workspace
        .replace_notebook(path, revision, &encoded)
        .map_err(|e| match e {
            Error::TooLarge => WorkspaceError::NotebookTooLarge,
            Error::Conflict => WorkspaceError::DocumentConflict,
            _ => WorkspaceError::DocumentSave,
        })
}
