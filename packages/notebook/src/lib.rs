//! Read nbformat 4 for both Library Git Server and the desktop editor.
//! Arbitrary metadata and active MIME bundles stay in the original file.
mod edit;
mod output;

pub use edit::{encode, CellEdit, InvalidNotebook};
pub use output::{Execution, Output, OutputFormat};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[derive(Serialize)]
pub struct Contents {
    language: Option<String>,
    cells: Vec<Cell>,
}

#[derive(Deserialize)]
struct File<C> {
    nbformat: u32,
    #[serde(default)]
    metadata: Metadata,
    cells: Vec<C>,
}

#[derive(Default, Deserialize)]
struct Metadata {
    language_info: Option<Language>,
    kernelspec: Option<Language>,
}

#[derive(Deserialize)]
struct Language {
    name: Option<String>,
    language: Option<String>,
}

impl Metadata {
    fn language(self) -> Option<String> {
        let info = self.language_info.and_then(|l| l.name);
        let kernel = self.kernelspec;
        let name = kernel.as_ref().and_then(|k| k.name.clone());
        let language = kernel.and_then(|k| k.language);
        [info, language, name]
            .into_iter()
            .flatten()
            .find(|s| !s.trim().is_empty())
    }
}

#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[derive(Serialize, Deserialize)]
#[serde(tag = "cell_type", rename_all = "snake_case")]
enum Cell {
    Markdown {
        #[serde(
            default,
            deserialize_with = "cell_id",
            skip_serializing_if = "Option::is_none"
        )]
        id: Option<String>,
        #[serde(deserialize_with = "source")]
        source: String,
        #[serde(
            default,
            deserialize_with = "images",
            skip_serializing_if = "HashMap::is_empty"
        )]
        attachments: HashMap<String, Output>,
    },
    Code {
        #[serde(
            default,
            deserialize_with = "cell_id",
            skip_serializing_if = "Option::is_none"
        )]
        id: Option<String>,
        #[serde(deserialize_with = "source")]
        source: String,
        execution_count: Option<u64>,
        #[serde(default, deserialize_with = "outputs")]
        outputs: Execution,
    },
    Raw {
        #[serde(
            default,
            deserialize_with = "cell_id",
            skip_serializing_if = "Option::is_none"
        )]
        id: Option<String>,
        #[serde(deserialize_with = "source")]
        source: String,
    },
}

// Jupyter uses these identifiers for #cell-id= links. Files predating
// nbformat 4.5 and files with malformed IDs must still be readable.
fn cell_id<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::String(id)
            if (1..=64).contains(&id.len())
                && id.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')
                }) =>
        {
            Some(id)
        }
        _ => None,
    })
}

fn source<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Source {
        Text(String),
        Lines(Vec<String>),
    }
    Ok(match Source::deserialize(d)? {
        Source::Text(s) => s,
        Source::Lines(lines) => lines.concat(),
    })
}

fn outputs<'de, D: Deserializer<'de>>(d: D) -> Result<Execution, D::Error> {
    Ok(Execution::saved(&Vec::<Value>::deserialize(d)?))
}

fn images<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<HashMap<String, Output>, D::Error> {
    let bundles = HashMap::<String, Value>::deserialize(d)?;
    Ok(bundles
        .into_iter()
        .filter_map(|(key, bundle)| {
            Output::image(&bundle).map(|image| (key, image))
        })
        .collect())
}

pub fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)
}

#[derive(Deserialize)]
struct SourceCell {
    #[serde(deserialize_with = "source")]
    source: String,
}

// Deserialize just the sources when searching. Even large saved images
// and output logs are skipped, and can't create false search matches.
pub fn matches(bytes: &[u8], query: &str) -> bool {
    let Ok(file) =
        serde_json::from_slice::<File<SourceCell>>(strip_bom(bytes))
    else {
        return false;
    };
    file.nbformat == 4
        && file
            .cells
            .iter()
            .any(|c| c.source.to_lowercase().contains(query))
}

pub fn parse(bytes: &[u8]) -> Option<Contents> {
    let file =
        serde_json::from_slice::<File<Cell>>(strip_bom(bytes)).ok()?;
    (file.nbformat == 4).then(|| Contents {
        language: file.metadata.language(),
        cells: file.cells,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn returns_only_valid_cell_ids_and_keeps_legacy_cells_readable() {
        let file = json!({
            "nbformat": 4,
            "cells": [
                {"cell_type": "markdown", "source": "# Intro", "id": "a-1_B", "metadata": {"id": "private"}},
                {"cell_type": "code", "source": "1", "id": "x".repeat(64)},
                {"cell_type": "raw", "source": "", "id": "raw"},
                {"cell_type": "markdown", "source": ""},
                {"cell_type": "markdown", "source": "", "id": "x".repeat(65)},
                {"cell_type": "markdown", "source": "", "id": {"secret": true}},
                {"cell_type": "markdown", "source": "", "id": "a/b"},
                {"cell_type": "markdown", "source": "", "id": ""}
            ]
        });
        let contents = parse(file.to_string().as_bytes()).unwrap();
        let view = serde_json::to_value(contents).unwrap();
        let cells = view["cells"].as_array().unwrap();
        assert_eq!(cells.len(), 8);
        assert_eq!(
            cells[0],
            json!({"cell_type": "markdown", "source": "# Intro", "id": "a-1_B"})
        );
        assert_eq!(cells[1]["id"], "x".repeat(64));
        assert_eq!(cells[2]["id"], "raw");
        assert!(cells[3..].iter().all(|cell| cell.get("id").is_none()));
    }
}
