//! Apply cell edits to the original nbformat JSON. Preserve opaque metadata,
//! attachment bundles, IDs, and numbers which need more precision than f64.
use crate::{strip_bom, Output, OutputFormat};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug)]
pub struct InvalidNotebook;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CellEdit {
    Existing {
        index: usize,
        source: Option<String>,
        result: Option<CellResult>,
    },
    Code {
        source: String,
        result: Option<CellResult>,
    },
    Markdown {
        source: String,
    },
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct CellResult {
    outputs: Vec<Output>,
    #[serde(default)]
    formats: Vec<OutputFormat>,
    execution_count: Option<u64>,
}

impl CellResult {
    // Encode only the passive output types that were visible at save time.
    // The WebView cannot replace metadata or inject an active MIME bundle.
    fn into_values(self) -> Result<(Value, Value), InvalidNotebook> {
        use OutputFormat::{Display, Error, Result as Expression, Stream};
        if !self.formats.is_empty()
            && self.formats.len() != self.outputs.len()
        {
            return Err(InvalidNotebook);
        }
        let mut values = Vec::new();
        for (index, output) in self.outputs.into_iter().enumerate() {
            let format = self.formats.get(index).unwrap_or(match output {
                Output::Png(_) | Output::Jpeg(_) => &Display,
                _ => &Stream,
            });
            let value = match (format, &output) {
                (Stream, Output::Text(text)) => {
                    json!({"name":"stdout", "output_type":"stream", "text":text})
                }
                (Stream, Output::Stderr(text)) => {
                    json!({"name":"stderr", "output_type":"stream", "text":text})
                }
                (Error { ename, evalue }, Output::Stderr(text)) => json!({
                    "output_type":"error","ename":ename,"evalue":evalue,
                    "traceback":text.split('\n').collect::<Vec<_>>()
                }),
                (Expression | Display, _) => {
                    let data = match &output {
                        Output::Text(text) => {
                            json!({"text/plain":text.strip_suffix('\n').unwrap_or(text)})
                        }
                        Output::Png(png) => json!({"image/png":png}),
                        Output::Jpeg(jpeg) => json!({"image/jpeg":jpeg}),
                        _ => return Err(InvalidNotebook),
                    };
                    if !matches!(output, Output::Text(_))
                        && Output::image(&data).as_ref() != Some(&output)
                    {
                        return Err(InvalidNotebook);
                    }
                    if matches!(format, Expression) {
                        json!({"output_type":"execute_result","execution_count":self.execution_count, "metadata":{}, "data":data})
                    } else {
                        json!({"output_type":"display_data", "metadata":{}, "data":data})
                    }
                }
                _ => return Err(InvalidNotebook),
            };
            values.push(value);
        }
        Ok((json!(self.execution_count), Value::Array(values)))
    }
}

type Fields<'a> = BTreeMap<String, &'a RawValue>;

#[derive(Serialize)]
struct Updated<'a> {
    cells: Vec<WrittenCell<'a>>,
    #[serde(flatten)]
    rest: Fields<'a>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum WrittenCell<'a> {
    Original(&'a RawValue),
    Modified(BTreeMap<String, Field<'a>>),
    New(Value),
}

#[derive(Serialize)]
#[serde(untagged)]
enum Field<'a> {
    Original(&'a RawValue),
    Modified(Value),
}

fn parse<'a, T: Deserialize<'a>>(
    json: &'a str,
) -> Result<T, InvalidNotebook> {
    serde_json::from_str(json).map_err(|_| InvalidNotebook)
}

fn lines(source: &str) -> Value {
    Value::Array(
        source
            .split_inclusive('\n')
            .map(|s| Value::String(s.into()))
            .collect(),
    )
}

/// Apply ordered edits against the original notebook without reserializing
/// unmodified cells. Callers must bind the input to the requested revision.
pub fn encode(
    bytes: &[u8],
    edits: Vec<CellEdit>,
) -> Result<Vec<u8>, InvalidNotebook> {
    let body = std::str::from_utf8(strip_bom(bytes))
        .map_err(|_| InvalidNotebook)?;
    let mut rest: Fields = parse(body)?;
    if rest.get("nbformat").map(|v| v.get()) != Some("4") {
        return Err(InvalidNotebook);
    }
    let minor = *rest.entry("nbformat_minor".into()).or_insert(parse("0")?);
    let ids = parse::<u32>(minor.get())? >= 5;
    rest.entry("metadata".into()).or_insert(parse("{}")?);
    let raw = rest.remove("cells").ok_or(InvalidNotebook)?;
    let mut originals = parse::<Vec<&RawValue>>(raw.get())?
        .into_iter()
        .map(Some)
        .collect::<Vec<_>>();
    let mut changed = edits.len() != originals.len();
    let mut cells = Vec::with_capacity(edits.len());
    for edit in edits {
        let written = match edit {
            CellEdit::Existing {
                index,
                source,
                result,
            } => {
                // An index can only be used once. Missing indices mean
                // deliberate deletion. Array order is the editor's order.
                changed |= index != cells.len();
                let original = originals
                    .get_mut(index)
                    .and_then(Option::take)
                    .ok_or(InvalidNotebook)?;
                // A client can submit the full source even if it has not
                // changed. Preserve the original output in that case too.
                let source = match source {
                    Some(text) => {
                        let previous: crate::SourceCell =
                            parse(original.get())?;
                        (text != previous.source).then_some(text)
                    }
                    None => None,
                };
                if source.is_none() && result.is_none() {
                    WrittenCell::Original(original)
                } else {
                    changed = true;
                    let original: Fields = parse(original.get())?;
                    let kind =
                        original.get("cell_type").ok_or(InvalidNotebook)?;
                    let code = parse::<String>(kind.get())? == "code";
                    if !code && result.is_some() {
                        return Err(InvalidNotebook);
                    }
                    let mut fields: BTreeMap<_, _> = original
                        .into_iter()
                        .map(|(key, value)| (key, Field::Original(value)))
                        .collect();
                    if let Some(text) = source {
                        let source = match fields.get("source") {
                            Some(Field::Original(old))
                                if old.get().starts_with('"') =>
                            {
                                Value::String(text)
                            }
                            _ => lines(&text),
                        };
                        fields.insert(
                            "source".into(),
                            Field::Modified(source),
                        );
                    }
                    if code {
                        // An edited source cannot inherit the previous run.
                        let (count, outputs) =
                            result.unwrap_or_default().into_values()?;
                        fields.insert(
                            "execution_count".into(),
                            Field::Modified(count),
                        );
                        fields.insert(
                            "outputs".into(),
                            Field::Modified(outputs),
                        );
                    }
                    WrittenCell::Modified(fields)
                }
            }
            new => {
                changed = true;
                let mut value = match new {
                    CellEdit::Markdown { source } => json!({
                        "cell_type":"markdown", "metadata":{}, "source":lines(&source)
                    }),
                    CellEdit::Code { source, result } => {
                        let (count, outputs) =
                            result.unwrap_or_default().into_values()?;
                        json!({"cell_type":"code", "metadata":{}, "source":lines(&source),
                            "execution_count":count, "outputs":outputs})
                    }
                    CellEdit::Existing { .. } => unreachable!(),
                };
                if ids {
                    value["id"] =
                        json!(Uuid::new_v4().simple().to_string());
                }
                WrittenCell::New(value)
            }
        };
        cells.push(written);
    }

    if !changed {
        return Ok(bytes.to_vec());
    }

    // Match the usual Jupyter one-space format and the indentation of
    // other common writers. Keep the BOM and trailing newline if present.
    let indent = body
        .lines()
        .nth(1)
        .map(|line| {
            let whitespace =
                line.len() - line.trim_start_matches([' ', '\t']).len();
            &line.as_bytes()[..whitespace.min(8)]
        })
        .filter(|indent| !indent.is_empty())
        .unwrap_or(b" ");
    let mut encoded = bytes[..bytes.len() - body.len()].to_vec();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(indent);
    Updated { cells, rest }
        .serialize(&mut serde_json::Serializer::with_formatter(
            &mut encoded,
            formatter,
        ))
        .map_err(|_| InvalidNotebook)?;
    if body.ends_with('\n') {
        encoded.push(b'\n');
    }
    Ok(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edits(value: Value) -> Vec<CellEdit> {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn preserves_unedited_notebook_data_when_reordering_and_inserting_cells(
    ) {
        let data = r#"{
 "cells": [
  {"cell_type":"raw","source":["remove me"],"metadata":{},"id":"remove"},
  {"cell_type":"code","id":"keep","execution_count":7,"source":["foo()"],"metadata":{"tags":["keep"]},"outputs":[{"output_type":"display_data","metadata":{"x":"custom"},"data":{"text/html":"<b>keep</b>","application/x-custom":{"secret":"opaque"}}}]},
  {"cell_type":"markdown","id":"edit","source":["test"],"metadata":{"foo":true},"attachments":{"img":{"image/png":"iVBORw=="}}}
 ],
 "metadata": {"custom":123456789012345678901234567890,"kernelspec":{"name":"local","language":"python","display_name":"Test"}},
 "nbformat": 4,
 "nbformat_minor": 5
}
"#;
        let encoded = encode(data.as_bytes(), edits(json!([
            {"kind":"existing","index":2,"source":"# 新しい説明\n\n添付画像"},
            {"kind":"code","source":"print(42)\n"},
            {"kind":"existing","index":1},
            {"kind":"markdown","source":"**ok**"}
        ]))).unwrap();
        let text = std::str::from_utf8(&encoded).unwrap();
        assert!(text.contains("123456789012345678901234567890"));
        let old: Value = parse(data).unwrap();
        let new: Value = parse(text).unwrap();
        assert_eq!(new["metadata"], old["metadata"]);
        assert_eq!(new["cells"][2], old["cells"][1]);
        let cells = &new["cells"];
        assert_eq!(cells.as_array().unwrap().len(), 4);
        assert_eq!(cells[0]["id"], "edit");
        assert_eq!(
            cells[0]["source"],
            json!(["# 新しい説明\n", "\n", "添付画像"])
        );
        assert_eq!(cells[0]["attachments"], old["cells"][2]["attachments"]);
        assert_eq!(cells[0]["metadata"], old["cells"][2]["metadata"]);
        assert_eq!(cells[1]["outputs"], json!([]));
        assert!(cells[1]["execution_count"].is_null());
        assert!(cells[1]["id"].as_str().is_some());
        assert_ne!(cells[1]["id"], cells[3]["id"]);
        assert_eq!(cells[3]["cell_type"], "markdown");
        assert!(cells[3].get("outputs").is_none());
    }

    #[test]
    fn edits_clear_stale_results_and_can_store_fresh_passive_outputs() {
        let data = br#"{"nbformat":4,"nbformat_minor":4,"metadata":{},"cells":[
            {"cell_type":"code","metadata":{},"execution_count":7,"outputs":[{"output_type":"stream","name":"stdout","text":"old"}],"source":"1"}
        ]}"#;
        let encoded = encode(data, edits(json!([
            {"kind":"existing","index":0,"source":"2"},
            {"kind":"code","source":"plot()","result":{"execution_count":4,"outputs":[
                {"kind":"text","value":"ok\n"},{"kind":"stderr","value":"warning"},
                {"kind":"png","value":"iVBORw=="},{"kind":"jpeg","value":"/9j/photo"}
            ]}}
        ]))).unwrap();
        let doc: Value = serde_json::from_slice(&encoded).unwrap();
        let cells = &doc["cells"];
        assert_eq!(cells[0]["source"], "2");
        assert!(cells[0]["execution_count"].is_null());
        assert_eq!(cells[0]["outputs"], json!([]));
        assert!(cells[1].get("id").is_none());
        assert_eq!(cells[1]["execution_count"], 4);
        assert_eq!(cells[1]["outputs"][1]["name"], "stderr");
        assert_eq!(cells[1]["outputs"][2]["data"]["image/png"], "iVBORw==");
        assert_eq!(
            cells[1]["outputs"][3]["data"]["image/jpeg"],
            "/9j/photo"
        );
    }

    #[test]
    fn retains_stream_expression_and_error_semantics() {
        let data=br#"{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[]}"#;
        let encoded=encode(data,edits(json!([
            {"kind":"code","source":"print('hello')\n6 * 7","result":{
                "execution_count":3,
                "outputs":[{"kind":"text","value":"hello\n"},{"kind":"text","value":"42\n"}],
                "formats":[{"kind":"stream"},{"kind":"result"}]
            }},
            {"kind":"code","source":"missing","result":{
                "outputs":[{"kind":"stderr","value":"error\nmissing"}],
                "formats":[{"kind":"error","ename":"NameError","evalue":"missing"}]
            }}
        ]))).unwrap();
        let value: Value = serde_json::from_slice(&encoded).unwrap();
        let first = &value["cells"][0]["outputs"];
        assert_eq!(first[0]["output_type"], "stream");
        assert_eq!(first[0]["text"], "hello\n");
        assert_eq!(first[1]["output_type"], "execute_result");
        assert_eq!(first[1]["execution_count"], 3);
        assert_eq!(first[1]["data"]["text/plain"], "42");
        let error = &value["cells"][1]["outputs"][0];
        assert_eq!(error["output_type"], "error");
        assert_eq!(error["ename"], "NameError");
        assert_eq!(error["traceback"], json!(["error", "missing"]));
    }

    #[test]
    fn refuses_ambiguous_edits_and_active_payloads() {
        let data = br#"{"nbformat":4,"cells":[{"cell_type":"markdown","source":"abc"}]}"#;
        for edit in [
            json!([{"kind":"existing","index":1}]),
            json!([{"kind":"existing","index":0},{"kind":"existing","index":0}]),
            json!([{"kind":"existing","index":0,"result":{"outputs":[]}}]),
            json!([{"kind":"code","source":"x","result":{"outputs":[{"kind":"png","value":"text/html,<svg>"}]}}]),
        ] {
            assert!(encode(data, edits(edit)).is_err());
        }
        assert!(serde_json::from_value::<CellEdit>(
            json!({"kind":"code","source":"x","metadata":{"bad":1}})
        )
        .is_err());
    }
}
