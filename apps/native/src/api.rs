//! The Library calls the screens make.
//!
//! The sign-in token is issued for the MCP resource, and library-api only
//! accepts it at `/mcp` (the CLI sends it nowhere else). So every read goes
//! through the MCP tools over their plain JSON-RPC transport.

use serde::Deserialize;
use serde_json::{Value, json};
use whisker::prelude::*;

use crate::auth::{self, API_BASE_URL, Session};
use crate::http::{self, Body};

/// The largest page the MCP list tools serve.
const PAGE_SIZE: u32 = 100;

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Org {
    pub username: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Repo {
    pub username: String,
    pub name: String,
    pub description: Option<String>,
    pub is_public: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct DataSummary {
    pub id: String,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DataPage {
    pub items: Vec<DataSummary>,
    pub total: u32,
}

/// A token that is good for at least another minute, renewing it if needed.
async fn access_token(
    session: RwSignal<Option<Session>>,
) -> Result<String, String> {
    let current = session.get_untracked().ok_or("ログインしていません")?;
    if !current.needs_refresh(auth::now_unix()) {
        return Ok(current.access_token);
    }
    match auth::refresh(&current).await {
        Ok(renewed) => {
            let token = renewed.access_token.clone();
            session.set(Some(renewed));
            Ok(token)
        }
        Err(error) => {
            session.set(None);
            Err(error)
        }
    }
}

/// Call one MCP tool and return the JSON its text content carries.
async fn call_tool(
    session: RwSignal<Option<Session>>,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    let token = access_token(session).await?;
    let response = http::send(
        "POST",
        format!("{API_BASE_URL}/mcp"),
        vec![
            ("Authorization", format!("Bearer {token}")),
            ("Accept", "application/json".into()),
        ],
        Body::Json(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments },
        })),
    )
    .await?;
    if response.status == 401 {
        session.set(None);
    }
    let value: Value = http::parse("/mcp", response)?;
    tool_result(&value)
}

/// The tool's own JSON, or the error the server or the tool reported.
pub fn tool_result(value: &Value) -> Result<Value, String> {
    if let Some(error) = value.get("error") {
        return Err(error
            .get("message")
            .and_then(Value::as_str)
            .map_or_else(|| error.to_string(), str::to_string));
    }
    let result =
        value.get("result").ok_or("MCP の応答に結果がありません")?;
    let text = result
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .ok_or("MCP の応答に本文がありません")?;
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        return Err(text.to_string());
    }
    serde_json::from_str(text).map_err(|e| e.to_string())
}

fn field<T: for<'de> Deserialize<'de>>(
    value: &Value,
    name: &str,
) -> Result<T, String> {
    serde_json::from_value(value.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|e| e.to_string())
}

pub async fn organizations(
    session: RwSignal<Option<Session>>,
) -> Result<Vec<Org>, String> {
    let value =
        call_tool(session, "list_orgs", json!({ "page_size": PAGE_SIZE }))
            .await?;
    field(&value, "organizations")
}

pub async fn repos(
    session: RwSignal<Option<Session>>,
    org: String,
) -> Result<Vec<Repo>, String> {
    let value = call_tool(
        session,
        "list_repos",
        json!({ "org": org, "page_size": PAGE_SIZE }),
    )
    .await?;
    let mut repos: Vec<Repo> = field(&value, "repos")?;
    repos.sort_by_key(|repo| repo.name.to_lowercase());
    Ok(repos)
}

pub async fn data_list(
    session: RwSignal<Option<Session>>,
    org: String,
    repo: String,
) -> Result<DataPage, String> {
    let value = call_tool(
        session,
        "list_data",
        json!({ "org": org, "repo": repo, "page": 1, "page_size": PAGE_SIZE }),
    )
    .await?;
    parse_data_page(&value)
}

pub fn parse_data_page(value: &Value) -> Result<DataPage, String> {
    let items: Vec<DataSummary> = field(value, "data")?;
    let total = value
        .pointer("/paginator/total_items")
        .and_then(Value::as_u64)
        .map_or(items.len() as u32, |n| n as u32);
    Ok(DataPage { items, total })
}

/// A record as the editor needs it.
#[derive(Clone, Debug, PartialEq)]
pub struct Document {
    pub title: String,
    /// The front matter's inner lines, kept as they came.
    pub frontmatter: String,
    pub body: String,
    /// Sent back on save so an edit made elsewhere is not overwritten.
    pub version: String,
}

pub async fn document(
    session: RwSignal<Option<Session>>,
    org: String,
    repo: String,
    id: String,
) -> Result<Document, String> {
    let value = call_tool(
        session,
        "get_data",
        json!({ "org": org, "repo": repo, "data_id": id }),
    )
    .await?;
    parse_document(&value)
}

pub fn parse_document(value: &Value) -> Result<Document, String> {
    let data = value.get("data").ok_or("ドキュメントがありません")?;
    let text = |name: &str| {
        data.get(name).and_then(Value::as_str).unwrap_or("").to_string()
    };
    let markdown = text("markdown");
    let (frontmatter, body) = crate::markdown::split_frontmatter(&markdown);
    let frontmatter = frontmatter.unwrap_or("").to_string();
    let title = crate::markdown::title_of(&frontmatter)
        .unwrap_or_else(|| text("title"));
    Ok(Document {
        title,
        body: body.to_string(),
        frontmatter,
        version: text("record_version"),
    })
}

/// Saves the whole markdown document and returns the record's new version.
pub async fn save_document(
    session: RwSignal<Option<Session>>,
    org: String,
    repo: String,
    id: String,
    markdown: String,
    expected_version: String,
) -> Result<String, String> {
    let mut arguments = json!({
        "org": org, "repo": repo, "data_id": id, "markdown": markdown,
    });
    if !expected_version.is_empty() {
        arguments["expected_record_version"] = json!(expected_version);
    }
    let value = call_tool(session, "update_data", arguments).await?;
    Ok(value
        .pointer("/data/record_version")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rpc(content: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": 1, "result": {
            "content": [{"type": "text", "text": content.to_string()}]
        }})
    }

    #[test]
    fn tool_text_is_parsed_as_json() {
        let value = rpc(json!({"organizations": [
            {"id": "tn_1", "username": "acme", "name": "Acme", "description": null, "website": null}
        ]}));
        let result = tool_result(&value).unwrap();
        let orgs: Vec<Org> = field(&result, "organizations").unwrap();
        assert_eq!(
            orgs,
            vec![Org {
                username: "acme".into(),
                name: "Acme".into()
            }]
        );
    }

    #[test]
    fn rpc_and_tool_errors_surface() {
        let rpc_error = json!({"jsonrpc": "2.0", "id": 1, "error": {"code": -32001, "message": "nope"}});
        assert_eq!(tool_result(&rpc_error).unwrap_err(), "nope");
        let tool_error = json!({"jsonrpc": "2.0", "id": 1, "result": {
            "isError": true, "content": [{"type": "text", "text": "not found"}]
        }});
        assert_eq!(tool_result(&tool_error).unwrap_err(), "not found");
    }

    #[test]
    fn data_page_reads_titles_and_total() {
        let value = json!({
            "data": [{"id": "d1", "title": "Hello", "url": "https://x"}],
            "paginator": {"current_page": 1, "items_per_page": 100, "total_items": 42, "total_pages": 1}
        });
        let page = parse_data_page(&value).unwrap();
        assert_eq!(page.total, 42);
        assert_eq!(page.items[0].title, "Hello");
    }

    #[test]
    fn a_document_keeps_its_front_matter_and_version() {
        let value = json!({"data": {
            "id": "d1", "title": "Hello", "record_version": "7",
            "markdown": "---\nid: d1\ntitle: Hello\n---\n# Body\n"
        }});
        let doc = parse_document(&value).unwrap();
        assert_eq!(doc.title, "Hello");
        assert_eq!(doc.frontmatter, "id: d1\ntitle: Hello");
        assert_eq!(doc.body, "# Body\n");
        assert_eq!(doc.version, "7");
    }

    #[test]
    fn a_document_without_front_matter_takes_the_record_title() {
        let value = json!({"data": {"title": "Plain", "markdown": "text"}});
        let doc = parse_document(&value).unwrap();
        assert_eq!(doc.title, "Plain");
        assert_eq!(doc.frontmatter, "");
        assert_eq!(doc.body, "text");
    }
}
