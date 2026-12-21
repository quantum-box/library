//! Normalize saved nbformat outputs and live Jupyter messages to the
//! same bounded, passive representation, without any network access.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

const MAX_OUTPUT: usize = 2 * 1024 * 1024;
const MAX_ITEMS: usize = 128;

#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum Output {
    Text(String),
    Stderr(String),
    Png(String),
    Jpeg(String),
}

impl Output {
    fn byte_len(&self) -> usize {
        match self {
            Self::Text(s)
            | Self::Stderr(s)
            | Self::Png(s)
            | Self::Jpeg(s) => s.len(),
        }
    }

    fn display(data: &Value) -> Option<Self> {
        Self::image(data).or_else(|| {
            multiline(&data["text/plain"])
                .map(|text| Self::Text(format!("{text}\n")))
        })
    }

    // Only accept inline raster images. A MIME bundle can also contain
    // HTML, JavaScript, SVG or widget state, none of which we need here.
    pub fn image(data: &Value) -> Option<Self> {
        fn base64(value: &Value, signature: &str) -> Option<String> {
            let mut text = multiline(value)?;
            text.retain(|c| !c.is_ascii_whitespace());
            (text.starts_with(signature)
                && text.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || b"+/=".contains(&b)
                }))
            .then_some(text)
        }
        base64(&data["image/png"], "iVBOR")
            .map(Self::Png)
            .or_else(|| base64(&data["image/jpeg"], "/9j/").map(Self::Jpeg))
    }
}

// Preserve the Jupyter meaning of passive outputs without shipping a
// second copy of large figures or any arbitrary kernel-provided MIME data.
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutputFormat {
    Stream,
    Display,
    Result,
    Error { ename: String, evalue: String },
}

#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[derive(Default, Debug, Serialize)]
pub struct Execution {
    pub outputs: Vec<Output>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    formats: Vec<OutputFormat>,
    pub failed: bool,
    pub truncated: bool,
    unsupported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    execution_count: Option<u64>,
    #[serde(skip)]
    size: usize,
    // A display ID can name several positions in one cell. The IDs are
    // transient kernel state, never part of a notebook or IPC response.
    #[serde(skip)]
    displays: HashMap<String, Vec<usize>>,
    #[serde(skip)]
    clear_next: bool,
    #[serde(skip)]
    idle: bool,
    #[serde(skip)]
    replied: bool,
}

impl Execution {
    fn clear(&mut self) {
        self.outputs.clear();
        self.formats.clear();
        self.displays.clear();
        self.clear_next = false;
        self.size = 0;
        self.truncated = false;
        self.unsupported = false;
    }

    fn push(&mut self, output: Output) {
        self.push_as(output, OutputFormat::Stream)
    }

    fn push_as(&mut self, output: Output, format: OutputFormat) {
        let mut len = output.byte_len();
        if let OutputFormat::Error { ename, evalue } = &format {
            len += ename.len() + evalue.len();
        }
        if self.truncated
            || self.size + len > MAX_OUTPUT
            || self.outputs.len() >= MAX_ITEMS
        {
            self.truncated = true;
            return;
        }
        self.size += len;
        if matches!(format, OutputFormat::Stream)
            && matches!(self.formats.last(), Some(OutputFormat::Stream))
        {
            match (self.outputs.last_mut(), &output) {
                (Some(Output::Text(last)), Output::Text(text))
                | (Some(Output::Stderr(last)), Output::Stderr(text)) => {
                    last.push_str(text);
                    return;
                }
                _ => {}
            }
        }
        self.outputs.push(output);
        self.formats.push(format);
    }

    fn accept_live_output(&mut self, kind: &str, content: &Value) {
        if self.clear_next {
            self.clear();
        }
        if self.truncated {
            return;
        }
        let id = content["transient"]["display_id"]
            .as_str()
            .filter(|s| !s.is_empty());
        if kind == "update_display_data" {
            // Updates to a different cell, or to a display that was
            // cleared, cannot be safely captured by this execution.
            let Some(slots) = id.and_then(|id| self.displays.get(id))
            else {
                self.unsupported = true;
                return;
            };
            let Some(next) = Output::display(&content["data"]) else {
                self.unsupported = true;
                return;
            };
            let previous: usize =
                slots.iter().map(|&i| self.outputs[i].byte_len()).sum();
            let size = self.size - previous + next.byte_len() * slots.len();
            if size > MAX_OUTPUT {
                self.truncated = true;
                return;
            }
            // Preserve the order and original display/result formats.
            for &i in slots {
                self.outputs[i] = next.clone();
            }
            self.size = size;
            return;
        }

        let index = self.outputs.len();
        self.accept_output(kind, content);
        let Some(id) = id else { return };
        if index == self.outputs.len()
            || !matches!(kind, "display_data" | "execute_result")
        {
            return;
        }
        // Count transient data too, so large IDs cannot defeat the
        // memory bound even for otherwise tiny displays.
        if self.size + id.len() > MAX_OUTPUT {
            self.truncated = true;
            return;
        }
        self.size += id.len();
        self.displays.entry(id.to_owned()).or_default().push(index);
    }

    // The shell reply and IOPub idle may arrive in either order. Ignore
    // late output, kernel startup traffic, and other clients' executions.
    pub fn accept(&mut self, id: &str, msg: &Value) -> bool {
        if msg["parent_header"]["msg_id"] != id {
            return false;
        }
        let content = &msg["content"];
        let channel = msg["channel"].as_str();
        let kind = msg["header"]["msg_type"].as_str();
        match (channel, kind) {
            (Some("shell"), Some("execute_reply")) => {
                self.replied = true;
                self.execution_count =
                    content["execution_count"].as_u64().filter(|n| *n > 0);
                self.failed |= content["status"] != "ok";
            }
            (Some("iopub"), Some("status")) => {
                self.idle = content["execution_state"] == "idle";
            }
            (Some("iopub"), Some("clear_output")) => {
                if content["wait"] == true {
                    self.clear_next = true;
                } else {
                    self.clear();
                }
            }
            (
                Some("iopub"),
                Some(
                    kind @ ("stream"
                    | "error"
                    | "display_data"
                    | "execute_result"
                    | "update_display_data"),
                ),
            ) => {
                self.accept_live_output(kind, content);
            }
            _ => {}
        }
        self.idle && self.replied
    }

    // Saved nbformat outputs and live IOPub messages use the same MIME
    // allowlist and size limits. Notebook content never controls a channel.
    pub(crate) fn saved(items: &[Value]) -> Self {
        let mut result = Self::default();
        for item in items {
            if result.truncated {
                break;
            }
            let kind = item["output_type"].as_str().unwrap_or_default();
            result.accept_output(kind, item);
        }
        // The source file is authoritative for every unmodified output.
        result.formats.clear();
        result
    }

    fn accept_output(&mut self, kind: &str, content: &Value) {
        match kind {
            "stream" => {
                if let Some(text) = multiline(&content["text"]) {
                    self.push(if content["name"] == "stderr" {
                        Output::Stderr(text)
                    } else {
                        Output::Text(text)
                    });
                }
            }
            "error" => {
                self.failed = true;
                let traceback = content["traceback"]
                    .as_array()
                    .map(|lines| {
                        lines
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| {
                        format!(
                            "{}: {}",
                            content["ename"].as_str().unwrap_or_default(),
                            content["evalue"].as_str().unwrap_or_default()
                        )
                    });
                self.push_as(
                    Output::Stderr(traceback),
                    OutputFormat::Error {
                        ename: content["ename"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned(),
                        evalue: content["evalue"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned(),
                    },
                );
            }
            "display_data" | "execute_result" => {
                // Never return HTML, script, SVG, URLs or widget payloads.
                let data = &content["data"];
                let format = if kind == "execute_result" {
                    OutputFormat::Result
                } else {
                    OutputFormat::Display
                };
                if let Some(output) = Output::display(data) {
                    self.push_as(output, format);
                } else {
                    self.unsupported = true;
                }
            }
            _ => self.unsupported = true,
        }
    }
}

// Notebook writers can split any multiline string into chunks. They
// already contain their own newlines, including inside Python literals.
fn multiline(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Array(parts) => parts.iter().map(Value::as_str).collect(),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn message(channel: &str, kind: &str, content: Value) -> Value {
        json!({
            "parent_header": {"msg_id": "ours"},
            "header": {"msg_type": kind},
            "channel": channel, "content": content
        })
    }

    fn display(kind: &str, id: &str, data: Value) -> Value {
        message(
            "iopub",
            kind,
            json!({
                "transient": {"display_id": id}, "data": data
            }),
        )
    }

    #[test]
    fn replaces_every_matching_display_in_place_before_saving() {
        let mut run = Execution::default();
        for (kind, id) in [
            ("display_data", "progress"),
            ("display_data", "other"),
            ("execute_result", "progress"),
        ] {
            run.accept(
                "ours",
                &display(kind, id, json!({"text/plain":id})),
            );
        }
        let update = display(
            "update_display_data",
            "progress",
            json!({
                "image/png":"iVBORw==", "text/html":"do-not-forward"
            }),
        );
        run.accept("theirs", &update);
        assert_eq!(run.outputs[0], Output::Text("progress\n".into()));
        run.accept("ours", &update);
        assert_eq!(run.outputs[0], Output::Png("iVBORw==".into()));
        run.accept(
            "ours",
            &display(
                "update_display_data",
                "progress",
                json!({"text/plain":["4","2"]}),
            ),
        );
        assert_eq!(
            run.outputs,
            [
                Output::Text("42\n".into()),
                Output::Text("other\n".into()),
                Output::Text("42\n".into()),
            ]
        );
        let saved = serde_json::to_value(&run).unwrap();
        assert_eq!(
            saved["formats"],
            json!([
                {"kind":"display"}, {"kind":"display"}, {"kind":"result"}
            ])
        );
        assert!(!saved.to_string().contains("progress"));
        assert!(!run.unsupported && !run.truncated);
    }

    #[test]
    fn unsupported_or_oversized_updates_are_not_saveable() {
        let mut run = Execution::default();
        let initial =
            display("display_data", "a", json!({"text/plain":"first"}));
        let update = |data| display("update_display_data", "a", data);
        run.accept("ours", &initial);
        run.accept("ours", &update(json!({"text/html":"<script/>"})));
        assert!(run.unsupported);
        run.accept(
            "ours",
            &message("iopub", "clear_output", json!({"wait":true})),
        );
        run.accept(
            "ours",
            &display("display_data", "b", json!({"text/plain":"new"})),
        );
        assert!(!run.unsupported);
        run.accept("ours", &update(json!({"text/plain":"stale"})));
        assert!(run.unsupported);
        assert_eq!(run.outputs, [Output::Text("new\n".into())]);
        run.clear();
        run.accept("ours", &initial);
        run.accept("ours", &initial);
        run.accept(
            "ours",
            &update(json!({"text/plain":"x".repeat(MAX_OUTPUT/2)})),
        );
        assert!(run.truncated);
        assert_eq!(
            run.outputs,
            [
                Output::Text("first\n".into()),
                Output::Text("first\n".into())
            ]
        );
    }

    #[test]
    fn waits_for_both_channels_and_filters_by_parent() {
        let idle =
            message("iopub", "status", json!({"execution_state":"idle"}));
        let reply =
            message("shell", "execute_reply", json!({"status":"ok"}));
        for (first, second) in [(&idle, &reply), (&reply, &idle)] {
            let mut result = Execution::default();
            assert!(!result.accept("ours", first));
            assert!(!result.accept("other", second));
            assert!(!result.accept(
                "other",
                &message("iopub", "stream", json!({"text":"private"}))
            ));
            assert!(result.accept("ours", second));
            assert!(result.outputs.is_empty());
            assert!(!result.failed);
        }
    }

    #[test]
    fn limits_output_honours_clear_and_skips_active_mime_types() {
        let mut result = Execution::default();
        result.push(Output::Text("before".into()));
        result.push(Output::Text("a".repeat(MAX_OUTPUT)));
        assert!(result.truncated);
        result.accept(
            "ours",
            &message("iopub", "clear_output", json!({"wait":true})),
        );
        assert_eq!(result.outputs, [Output::Text("before".into())]);
        result.accept("ours", &message("iopub", "display_data", json!({
            "data": {"text/html": "<script>bad()</script>", "image/svg+xml": "<svg/>", "text/plain": "after"}
        })));
        result.accept(
            "ours",
            &message(
                "iopub",
                "display_data",
                json!({
                    "data": {"application/javascript": "bad()"}
                }),
            ),
        );
        assert!(!result.truncated);
        assert_eq!(result.outputs, [Output::Text("after\n".into())]);
        result.accept(
            "ours",
            &message(
                "iopub",
                "error",
                json!({"traceback": ["line 1", "line 2"]}),
            ),
        );
        assert!(result.failed);
        assert_eq!(
            result.outputs[1],
            Output::Stderr("line 1\nline 2".into())
        );
    }
}
