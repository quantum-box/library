//! Local document handles and lossless edits for nbformat 4 files.
mod save;
use super::WorkspaceError;
use library_local_workspace::{Error, Workspace};
pub use library_notebook::matches;
use library_notebook::Contents;
pub use save::{save, CellEdit};
use serde::Serialize;

#[derive(Serialize)]
pub struct Notebook {
    pub(super) handle: String,
    path: String,
    pub(super) revision: String,
    notebook: Contents,
}

pub fn read(
    workspace: &Workspace,
    path: &str,
) -> Result<Notebook, WorkspaceError> {
    let (bytes, revision) =
        workspace.read_notebook(path).map_err(|error| match error {
            Error::TooLarge => WorkspaceError::NotebookTooLarge,
            other => other.into(),
        })?;
    let notebook = library_notebook::parse(&bytes)
        .ok_or(WorkspaceError::InvalidNotebook)?;
    Ok(Notebook {
        handle: uuid::Uuid::new_v4().to_string(),
        path: path.to_owned(),
        revision,
        notebook,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    fn parse(bytes: &[u8]) -> Result<Value, WorkspaceError> {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("book.IPYNB"), bytes).unwrap();
        let workspace = Workspace::open(root.path()).unwrap();
        Ok(serde_json::to_value(read(&workspace, "book.IPYNB")?).unwrap())
    }

    #[test]
    fn normalizes_cells_and_keeps_active_mime_types_out_of_the_webview() {
        let value = json!({
            "nbformat": 4, "nbformat_minor": 5,
            "metadata": {"kernelspec": {"name": "my-env", "language": "python"}, "secret": "do-not-send"},
            "cells": [
                {"cell_type": "markdown", "source": ["# Intro\n", "Hello"], "attachments": {
                    "chart 1.png": {"image/png": ["iVBOR\n", "w=="], "text/html": "do-not-send"},
                    "icon.svg": {"image/svg+xml": "do-not-send"},
                    "foreign": {"image/png": "iVBOR,do-not-send"}
                }},
                {"cell_type": "raw", "source": "<div>raw</div>"},
                {"cell_type": "code", "source": ["x = 1\n", "x + 2"], "execution_count": 7,
                    "outputs": [
                        {"output_type": "stream", "name": "stdout", "text": ["one\n", "two\n"]},
                        {"output_type": "stream", "name": "stderr", "text": "warning"},
                        {"output_type": "execute_result", "data": {"text/plain": ["3"], "text/html": "do-not-send"}},
                        {"output_type": "display_data", "data": {"image/png": ["iVBOR", "w=="], "text/plain": "fallback"}},
                        {"output_type": "display_data", "data": {"image/jpeg": "/9j/photo"}},
                        {"output_type": "display_data", "data": {"image/svg+xml": "do-not-send", "application/javascript": "do-not-send"}},
                        {"output_type": "error", "traceback": ["failure", "reason"]}
                    ]
                }
            ]
        });
        let text = format!("\u{feff}{value}");
        let serialized = parse(text.as_bytes()).unwrap();
        assert_eq!(serialized["path"], "book.IPYNB");
        assert!(!serialized.to_string().contains("do-not-send"));
        let notebook = &serialized["notebook"];
        assert_eq!(notebook["language"], "python");
        let cells = &notebook["cells"];
        assert_eq!(cells[0]["source"], "# Intro\nHello");
        assert_eq!(
            cells[0]["attachments"],
            json!({
                "chart 1.png":{"kind":"png","value":"iVBORw=="}
            })
        );
        assert_eq!(cells[1]["cell_type"], "raw");
        assert_eq!(cells[2]["source"], "x = 1\nx + 2");
        assert_eq!(cells[2]["execution_count"], 7);
        assert_eq!(
            cells[2]["outputs"],
            json!({
                "failed":true, "truncated":false, "unsupported":true,
                "outputs": [
                    {"kind":"text", "value":"one\ntwo\n"},
                    {"kind":"stderr", "value":"warning"},
                    {"kind":"text", "value":"3\n"},
                    {"kind":"png", "value":"iVBORw=="},
                    {"kind":"jpeg", "value":"/9j/photo"},
                    {"kind":"stderr", "value":"failure\nreason"}
                ]
            })
        );
        assert!(matches(text.as_bytes(), "intro\nhello"));
        assert!(matches(text.as_bytes(), "x + 2"));
        assert!(!matches(text.as_bytes(), "warning"));
        assert!(!matches(text.as_bytes(), "do-not-send"));
    }

    #[test]
    fn accepts_empty_notebooks_and_preserves_language_hints_and_empty_cells(
    ) {
        let empty = parse(br#"{"nbformat":4,"cells":[]}"#).unwrap();
        assert_eq!(empty["notebook"]["cells"], json!([]));
        let book = parse(br#"{"nbformat":4,"metadata":{"language_info":{"name":"R"}},
          "cells":[{"cell_type":"code","source":[],"execution_count":null,"outputs":[]}]}"#).unwrap();
        assert_eq!(book["notebook"]["language"], "R");
        assert_eq!(book["notebook"]["cells"][0]["source"], "");
        assert!(book["notebook"]["cells"][0]["execution_count"].is_null());
    }

    #[test]
    fn rejects_corrupt_or_unsupported_notebooks_and_keeps_output_bounded() {
        for text in [
            "not json",
            "{}",
            r#"{"nbformat":3,"worksheets":[]}"#,
            r#"{"nbformat":5,"cells":[]}"#,
            r#"{"nbformat":4,"cells":[{"cell_type":"code","source":["ok",false]}]}"#,
        ] {
            assert!(matches!(
                parse(text.as_bytes()),
                Err(WorkspaceError::InvalidNotebook)
            ));
        }
        let data = json!({"nbformat":4,"cells":[{
            "cell_type":"code","source":"x",
            "outputs":[{"output_type":"stream","text":"x".repeat(2 * 1024 * 1024 + 1)}]
        }]});
        let book = parse(&serde_json::to_vec(&data).unwrap()).unwrap();
        assert_eq!(
            book["notebook"]["cells"][0]["outputs"]["truncated"],
            true
        );
        assert_eq!(
            book["notebook"]["cells"][0]["outputs"]["outputs"],
            json!([])
        );
    }
}
