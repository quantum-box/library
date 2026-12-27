//! What a template may contain of a BlockNote document. The document is
//! rebuilt from the known text blocks, so anything else, such as files,
//! people and ids, is left behind.
use serde_json::{json, Map, Value};
use url::{Host, Url};

use crate::domain::share_link::SHARE_TOKEN_PREFIX;

const MAX_DEPTH: usize = 32;
const COLORS: [&str; 10] = [
    "default", "gray", "brown", "red", "orange", "yellow", "green", "blue",
    "purple", "pink",
];
const ID_PREFIXES: [&str; 13] = [
    "rp_", "tn_", "us_", "data_", "src_", "rtt_", "sl_", "db_", "prop_",
    "op_", "tpl_", "pol_", "sa_",
];
const ID_LENGTH: usize = 26;
/// The hosts that serve or served Library, whose links name organizations
/// and repositories. Previews are `{name}--{host}`. A list in the code
/// cannot be missing from a deployment.
const LIBRARY_HOSTS: [&str; 10] = [
    // The client
    "app.txlibrary.com",
    "planetlibrary.txcloud.app",
    "library-client.txcloud.app",
    "library-client.pages.dev",
    // The older web app
    "planet-library.txcloud.app",
    "planet-library-v2.txcloud.app",
    "planet-library.pages.dev",
    "library.n1.tachy.one",
    // The API
    "library-api.txcloud.app",
    "library.api.n1.tachy.one",
];
/// Stands in for an address or id that was cut out of a text.
const REMOVED: &str = "[removed]";

#[derive(Clone, Debug, PartialEq)]
pub struct SanitizedRichText {
    pub document: Value,
    /// Something a reader would have seen is gone: a file, a mention, a link.
    pub changed: bool,
}

/// `None` when the value is not a block document. Applying it to its own
/// result changes nothing.
pub fn sanitize_rich_text(document: &Value) -> Option<SanitizedRichText> {
    let mut sanitizer = Sanitizer {
        hosts: library_hosts(),
        changed: false,
    };
    let blocks = sanitizer.blocks(document.as_array()?, 0);
    Some(SanitizedRichText {
        document: Value::Array(blocks),
        changed: sanitizer.changed,
    })
}

fn library_hosts() -> Vec<String> {
    let configured = ["LIBRARY_CLIENT_BASE_URL", "LIBRARY_API_BASE_URL"]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .filter_map(|url| match Url::parse(url.trim()).ok()?.host()? {
            // Not `localhost`, which any text about development may name.
            Host::Domain(host) if host.contains('.') => {
                Some(host.to_owned())
            }
            _ => None,
        });
    LIBRARY_HOSTS
        .into_iter()
        .map(str::to_owned)
        .chain(configured)
        .collect()
}

struct Sanitizer {
    /// In lower case.
    hosts: Vec<String>,
    changed: bool,
}

fn keep(
    from: Option<&Value>,
    allowed: impl Fn(&str, &Value) -> bool,
) -> Value {
    let kept = from
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(name, value)| allowed(name, value))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect::<Map<_, _>>();
    Value::Object(kept)
}

fn one_of(value: &Value, allowed: &[&str]) -> bool {
    value.as_str().is_some_and(|value| allowed.contains(&value))
}

fn number(value: &Value, max: u64) -> bool {
    value.as_u64().is_some_and(|value| value <= max)
}

fn allowed_prop(block: &str, name: &str, value: &Value) -> bool {
    match (block, name) {
        ("codeBlock", "language") => value.as_str().is_some_and(|name| {
            name.len() <= 40
                && name.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || b"+#-_.".contains(&b)
                })
        }),
        ("codeBlock", "codeTheme") => one_of(value, &["dark", "light"]),
        ("codeBlock" | "divider" | "pageBreak", _) => false,
        ("heading", "level") => {
            number(value, 6) && value.as_u64() != Some(0)
        }
        ("heading", "isToggleable") | ("checkListItem", "checked") => {
            value.is_boolean()
        }
        ("numberedListItem", "start") => number(value, 1_000_000),
        ("tableCell", "colspan" | "rowspan") => number(value, 100),
        (_, "backgroundColor" | "textColor") => one_of(value, &COLORS),
        (_, "textAlignment") => {
            one_of(value, &["left", "center", "right", "justify"])
        }
        _ => false,
    }
}

fn text(value: &str, styles: Value) -> Value {
    json!({ "type": "text", "text": value, "styles": styles })
}

/// Where the first id like `data_01hqz0p20x0bkghgzp2ajp7970`, or the token
/// of a share link, starts.
fn internal_id(text: &str) -> Option<usize> {
    text.match_indices('_').find_map(|(at, _)| {
        let (head, id) = text.split_at(at + 1);
        let length =
            id.bytes().take_while(u8::is_ascii_alphanumeric).count();
        // Tokens are longer than ids. Anyone who has one can read the record.
        if length >= ID_LENGTH && head.ends_with(SHARE_TOKEN_PREFIX) {
            return Some(head.len() - SHARE_TOKEN_PREFIX.len());
        }
        let prefix = ID_PREFIXES.iter().find(|p| head.ends_with(**p))?;
        (length == ID_LENGTH).then(|| head.len() - prefix.len())
    })
}

/// Where a part that only means something inside Library starts in a run of
/// characters without spaces. An address is taken from its scheme on.
fn internal_part(run: &str, hosts: &[String]) -> Option<usize> {
    let lower = run.to_ascii_lowercase();
    let address = hosts
        .iter()
        .filter_map(|host| {
            let at = lower.find(host.as_str())?;
            // The host alone names nobody.
            lower[at + host.len()..]
                .contains(|c: char| c.is_ascii_alphanumeric())
                .then_some(at)
        })
        .min();
    let at = match (address, internal_id(run)) {
        (Some(address), Some(id)) => address.min(id),
        (address, id) => address.or(id)?,
    };
    Some(lower[..at].rfind("http").unwrap_or(at))
}

/// Characters that an address in a text goes on with. Those of other scripts
/// end it, because Japanese puts no space after it.
fn in_address(c: char) -> bool {
    c.is_ascii_graphic() && !"\"'`<>()[]{}|\\,;".contains(c)
}

fn is_external(href: &str, hosts: &[String]) -> bool {
    // Also finds a Library address inside the query of another one.
    let lower = href.to_ascii_lowercase();
    if href.chars().any(|c| c.is_control() || c.is_whitespace())
        || !href.starts_with("https://")
        || internal_id(href).is_some()
        || hosts.iter().any(|host| lower.contains(host.as_str()))
    {
        return false;
    }
    let Ok(url) = Url::parse(href) else {
        return false;
    };
    let Some(Host::Domain(host)) = url.host() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    let public = host.contains('.')
        && ![".local", ".localhost", ".internal", ".lan", ".test"]
            .iter()
            .any(|suffix| host.ends_with(suffix));
    // `/{org}/{repo}/data/{id}` is a record on any deployment of Library.
    let record = url
        .path_segments()
        .is_some_and(|mut path| path.nth(2) == Some("data"));
    public
        && !record
        && url.username().is_empty()
        && url.password().is_none()
}

impl Sanitizer {
    /// Links are not the only place for an address: the label of a pasted
    /// one is the address itself.
    fn words(&mut self, text: &str) -> String {
        let mut clean = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(start) = rest.find(in_address) {
            let (before, tail) = rest.split_at(start);
            let end = tail.find(|c| !in_address(c)).unwrap_or(tail.len());
            let (run, after) = tail.split_at(end);
            clean.push_str(before);
            match internal_part(run, &self.hosts) {
                Some(at) => {
                    self.changed = true;
                    clean.push_str(&run[..at]);
                    clean.push_str(REMOVED);
                }
                None => clean.push_str(run),
            }
            rest = after;
        }
        clean.push_str(rest);
        clean
    }

    fn blocks(&mut self, blocks: &[Value], depth: usize) -> Vec<Value> {
        if depth >= MAX_DEPTH {
            self.changed |= !blocks.is_empty();
            return vec![];
        }
        blocks
            .iter()
            .flat_map(|block| self.block(block, depth))
            .collect()
    }

    fn block(&mut self, block: &Value, depth: usize) -> Vec<Value> {
        let children = block
            .get("children")
            .and_then(Value::as_array)
            .map(|children| self.blocks(children, depth + 1));
        let typ = block.get("type").and_then(Value::as_str);
        let content = block.get("content");
        let content = match typ {
            Some(
                "paragraph" | "heading" | "bulletListItem"
                | "numberedListItem" | "checkListItem" | "toggleListItem"
                | "codeBlock" | "quote",
            ) => content.map(|content| self.inline(content, true)),
            Some("divider" | "pageBreak") => None,
            Some("table") => match self.table(content) {
                Some(table) => Some(table),
                None => {
                    self.changed = true;
                    return children.unwrap_or_default();
                }
            },
            // Files, embeds and blocks this version does not know. Text
            // nested below them is still worth keeping.
            _ => {
                self.changed = true;
                return children.unwrap_or_default();
            }
        };
        let typ = typ.unwrap_or_default();
        let mut clean = Map::new();
        clean.insert("type".into(), typ.into());
        if let Some(props) = block.get("props") {
            clean.insert(
                "props".into(),
                keep(Some(props), |name, value| {
                    allowed_prop(typ, name, value)
                }),
            );
        }
        if let Some(content) = content {
            clean.insert("content".into(), content);
        }
        if let Some(children) = children {
            clean.insert("children".into(), children.into());
        }
        vec![Value::Object(clean)]
    }

    /// `links` is false inside a link, which holds text only.
    fn inline(&mut self, content: &Value, links: bool) -> Value {
        if let Some(content) = content.as_str() {
            return self.words(content).into();
        }
        let Some(items) = content.as_array() else {
            self.changed = true;
            return json!([]);
        };
        let mut clean = Vec::with_capacity(items.len());
        for item in items {
            let typ = item.get("type").and_then(Value::as_str);
            match (typ, item.get("text").and_then(Value::as_str)) {
                (Some("text"), Some(value)) => {
                    let styles =
                        keep(
                            item.get("styles"),
                            |name, value| match name {
                                "bold" | "italic" | "underline"
                                | "strike" | "code" => value.is_boolean(),
                                "textColor" | "backgroundColor" => {
                                    one_of(value, &COLORS)
                                }
                                _ => false,
                            },
                        );
                    clean.push(text(&self.words(value), styles));
                }
                (Some("link"), _) if links => {
                    let label = item
                        .get("content")
                        .map(|content| self.inline(content, false))
                        .unwrap_or_else(|| json!([]));
                    let href = item
                        .get("href")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if is_external(href, &self.hosts) {
                        clean.push(json!({
                            "type": "link", "href": href, "content": label,
                        }));
                        continue;
                    }
                    self.changed = true;
                    match label {
                        Value::Array(label) => clean.extend(label),
                        Value::String(label) => {
                            clean.push(text(&label, json!({})))
                        }
                        _ => {}
                    }
                }
                (Some("userMention"), _) => {
                    self.changed = true;
                    clean.push(text("@member", json!({})));
                }
                _ => self.changed = true,
            }
        }
        clean.into()
    }

    fn table(&mut self, content: Option<&Value>) -> Option<Value> {
        let content = content?;
        let rows = content
            .get("rows")?
            .as_array()?
            .iter()
            .map(|row| {
                let cells = row
                    .get("cells")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|cell| self.cell(cell))
                    .collect::<Vec<_>>();
                json!({ "cells": cells })
            })
            .collect::<Vec<_>>();
        let mut clean = Map::new();
        clean.insert("type".into(), "tableContent".into());
        clean.insert("rows".into(), rows.into());
        if let Some(widths) =
            content.get("columnWidths").and_then(Value::as_array)
        {
            let widths = widths
                .iter()
                .map(|width| {
                    if number(width, 10_000) {
                        width.clone()
                    } else {
                        Value::Null
                    }
                })
                .collect::<Vec<_>>();
            clean.insert("columnWidths".into(), widths.into());
        }
        for name in ["headerRows", "headerCols"] {
            if let Some(count) =
                content.get(name).filter(|count| number(count, 100))
            {
                clean.insert(name.into(), count.clone());
            }
        }
        Some(clean.into())
    }

    /// Older documents hold the inline content directly.
    fn cell(&mut self, cell: &Value) -> Value {
        if !cell.is_object() {
            return self.inline(cell, true);
        }
        let empty = json!([]);
        let content =
            self.inline(cell.get("content").unwrap_or(&empty), true);
        let mut clean = json!({ "type": "tableCell", "content": content });
        if let Some(props) = cell.get("props") {
            clean["props"] = keep(Some(props), |name, value| {
                allowed_prop("tableCell", name, value)
            });
        }
        clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(document: Value) -> SanitizedRichText {
        let clean = sanitize_rich_text(&document).unwrap();
        // The same check that accepts a manifest.
        assert_eq!(
            sanitize_rich_text(&clean.document).unwrap(),
            SanitizedRichText {
                document: clean.document.clone(),
                changed: false
            }
        );
        clean
    }

    #[test]
    fn known_text_blocks_survive_without_their_ids() {
        for name in [
            "01-paragraph-blank-paragraph",
            "02-headings",
            "03-nested-lists",
            "04-inline-styles",
            "05-code-quote-divider",
            "06-table",
            "07-nested-and-breaks",
            "09-toggle-and-quote-children",
            "10-numbered-list-start",
            "11-combined-styles-and-links",
            "12-code-block-no-language",
        ] {
            let path = format!(
                "{}/../../packages/blocknote/tests/fixtures/{name}.json",
                env!("CARGO_MANIFEST_DIR")
            );
            let source: Value = serde_json::from_str(
                &std::fs::read_to_string(path).unwrap(),
            )
            .unwrap();
            let result = clean(source.clone());
            assert!(!result.changed, "{name}");
            assert!(!result.document.to_string().contains("block-1"));
            assert_eq!(
                blocknote_text(&result.document),
                blocknote_text(&source),
                "{name}"
            );
        }
    }

    fn blocknote_text(document: &Value) -> String {
        database_manager::domain::rich_text::to_markdown(document)
    }

    #[test]
    fn people_files_and_internal_links_are_left_behind() {
        let result = clean(json!([
            {"id": "a", "type": "image", "props": {"url": "https://files.example.com/x.png"},
             "children": [{"type": "paragraph", "content": "nested"}]},
            {"type": "htmlPreview", "props": {"source": "<p>secret</p>"}},
            {"type": "somethingNew", "content": [{"type": "text", "text": "secret"}]},
            {"type": "paragraph", "props": {"childPage": true, "textColor": "rgb(1, 2, 3)"}, "content": [
                {"type": "userMention", "props": {"userId": "us_01hqz0p20x0bkghgzp2ajp7970", "name": "Aki"}},
                {"type": "link", "href": "/acme/private-repo/data/data_1",
                 "content": [{"type": "text", "text": "Page", "styles": {"bold": true, "note": "secret"}}]},
                {"type": "link", "href": "https://example.com/guide", "content": "Guide"}
            ]}
        ]));
        assert!(result.changed);
        assert_eq!(
            result.document,
            json!([
                {"type": "paragraph", "content": "nested"},
                {"type": "paragraph", "props": {}, "content": [
                    {"type": "text", "text": "@member", "styles": {}},
                    {"type": "text", "text": "Page", "styles": {"bold": true}},
                    {"type": "link", "href": "https://example.com/guide", "content": "Guide"}
                ]}
            ])
        );
    }

    #[test]
    fn only_public_https_links_are_external() {
        let own = &library_hosts();
        for good in [
            "https://example.com",
            "https://docs.example.co.jp/a/b?c=d#e",
        ] {
            assert!(is_external(good, own), "{good}");
        }
        for bad in [
            "",
            "/acme/repo/data/data_1",
            "//example.com",
            "http://example.com",
            "javascript:alert(1)",
            "https:alert(1)",
            "java\nscript:alert(1)",
            "https://exa mple.com",
            "https://user:secret@example.com",
            "https://localhost/a",
            "https://192.168.0.1/a",
            "https://[::1]/a",
            "https://wiki.internal/a",
            "https://planetlibrary.txcloud.app/acme/secret-acquisition",
            "https://library-client.txcloud.app/acme/secret-acquisition",
            "https://Planet-Library.txcloud.app/acme/secret-acquisition",
            "https://library-api.txcloud.app./v1beta/orgs/acme",
            "https://pr12--library-client.txcloud.app/acme",
            "https://example.com/go?to=https%3A%2F%2Flibrary-client.txcloud.app%2Facme",
            "https://example.com/go?to=%2Fdata_01hqz0p20x0bkghgzp2ajp7970",
            "https://other.example.com/acme/repo/data/abc",
            "https://api.example.com/v1/data_01hqz0p20x0bkghgzp2ajp7970",
        ] {
            assert!(!is_external(bad, own), "{bad}");
        }
    }

    #[test]
    fn share_tokens_never_leave_a_link_a_label_or_a_text() {
        let token = crate::domain::ShareToken::generate();
        let token = token.as_str();
        for host in [
            "planetlibrary.txcloud.app",
            "library-client.txcloud.app",
            "library.example.com",
        ] {
            let url = format!("https://{host}/s/{token}");
            let result = clean(json!([
                {"type": "paragraph", "content": [
                    {"type": "link", "href": url, "content": [{"type": "text", "text": url, "styles": {}}]},
                    {"type": "link", "href": "https://example.com", "content": url},
                    {"type": "text", "text": format!("詳細は{url}を参照 ({token})"), "styles": {}}
                ]},
                {"type": "codeBlock", "content": format!("open {url}\n{token}x")},
                {"type": "table", "content": {"type": "tableContent", "rows": [{"cells": [url]}]}}
            ]));
            assert!(result.changed);
            assert_eq!(
                result.document,
                json!([
                    {"type": "paragraph", "content": [
                        {"type": "text", "text": "[removed]", "styles": {}},
                        {"type": "link", "href": "https://example.com", "content": "[removed]"},
                        {"type": "text", "text": "詳細は[removed]を参照 ([removed])", "styles": {}}
                    ]},
                    {"type": "codeBlock", "content": "open [removed]\n[removed]"},
                    {"type": "table", "content": {"type": "tableContent", "rows": [{"cells": ["[removed]"]}]}}
                ])
            );
        }
    }

    #[test]
    fn only_addresses_and_ids_of_library_are_cut_out_of_a_text() {
        let words = |text: &str| {
            clean(json!([{"type": "paragraph", "content": text}])).document
                [0]["content"]
                .clone()
        };
        for (text, expected) in [
            ("See https://library-client.txcloud.app/acme/secret, then", "See [removed], then"),
            ("HTTP://Planet-Library.txcloud.app/v1beta/acme/secret.", "[removed]"),
            ("planetlibrary.txcloud.app/acme/secret", "[removed]"),
            ("id=data_01hqz0p20x0bkghgzp2ajp7970", "id=[removed]"),
            ("https://library.example.com/acme/secret/data/data_01hqz0p20x0bkghgzp2ajp7970", "[removed]"),
        ] {
            assert_eq!(words(text), json!(expected));
        }
        for kept in [
            "Sign in at https://planetlibrary.txcloud.app/.",
            "GET https://example.com/api/v1/data?limit=1, data_id, shr_1",
            "http://localhost:5173/a　user@example.com __init__ 日本語",
        ] {
            assert_eq!(words(kept), json!(kept));
        }
    }

    #[test]
    fn malformed_documents_never_panic() {
        assert!(sanitize_rich_text(&json!({"type": "paragraph"})).is_none());
        for bad in [
            json!([null, 1, "a", [], {}, {"type": 4}]),
            json!([{"type": "table"}, {"type": "table", "content": {"rows": 1}}]),
            json!([{"type": "table", "content": {"rows": [1, {"cells": 2}, {"cells": [1, {"props": 3}]}],
                "columnWidths": ["x", -1, 1.5], "headerRows": "x"}}]),
            json!([{"type": "paragraph", "content": {"a": 1}, "props": 3, "children": 5}]),
            json!([{"type": "paragraph", "content": [1, {"type": "text"}, {"type": "link"}, {"type": "link", "href": 3, "content": 3}]}]),
            json!([{"type": "heading", "props": {"level": 0}}, {"type": "heading", "props": {"level": -3}}]),
        ] {
            clean(bad);
        }
        let mut deep = json!([{"type": "paragraph", "content": "end"}]);
        for _ in 0..500 {
            deep = json!([{"type": "paragraph", "children": deep}]);
        }
        assert!(clean(deep).changed);
    }
}
