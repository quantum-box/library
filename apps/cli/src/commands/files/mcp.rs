use std::sync::Arc;

use anyhow::Result;
use library_local_workspace::{self as local, Workspace};
use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{
        CallToolResult, Implementation, ServerCapabilities, ServerConfig,
    },
    schemars, tool, tool_handler, tool_router, ServerHandler, ServiceExt,
};
use serde::{Deserialize, Serialize};

pub async fn serve(workspace: Workspace) -> Result<()> {
    let service = LocalServer {
        workspace: Arc::new(workspace),
        tool_router: LocalServer::tool_router(),
    }
    .serve(rmcp::transport::stdio())
    .await?;
    service.waiting().await?;
    Ok(())
}

#[derive(Clone)]
struct LocalServer {
    workspace: Arc<Workspace>,
    tool_router: ToolRouter<Self>,
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for LocalServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder().enable_tools().build(),
        )
        .with_server_info(Implementation::new(
            "library-local",
            env!("CARGO_PKG_VERSION"),
        ))
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
struct Page {
    /// Offset returned by the previous call. Defaults to zero.
    offset: Option<usize>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct SearchNotes {
    /// Case-insensitive substring matched against the note path and Markdown.
    query: String,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ReadNote {
    /// Relative Markdown path returned by list_notes or search_notes.
    path: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct WriteNote {
    /// Markdown path relative to the workspace, such as docs/today.md.
    path: String,
    /// Complete UTF-8 Markdown content to save.
    markdown: String,
    /// Revision from a prior read or write. Omit to create a new file.
    revision: Option<String>,
}

#[tool_router]
impl LocalServer {
    #[tool(
        description = "List up to 100 Markdown note paths in the local workspace.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_notes(
        &self,
        Parameters(page): Parameters<Page>,
    ) -> Result<CallToolResult, String> {
        self.with_workspace(move |workspace| {
            Ok(page.result(workspace.list()?))
        })
        .await
    }

    #[tool(
        description = "Search local Markdown notes by path or content, up to 100 paths per call.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn search_notes(
        &self,
        Parameters(args): Parameters<SearchNotes>,
    ) -> Result<CallToolResult, String> {
        self.with_workspace(move |workspace| {
            Ok(args.page.result(workspace.search(&args.query)?))
        })
        .await
    }

    #[tool(
        description = "Read a local Markdown note and its revision.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn read_note(
        &self,
        Parameters(args): Parameters<ReadNote>,
    ) -> Result<CallToolResult, String> {
        self.with_workspace(move |workspace| workspace.read(&args.path))
            .await
    }

    #[tool(
        description = "Create a local Markdown note, or replace it when its current revision is supplied.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            open_world_hint = false
        )
    )]
    async fn write_note(
        &self,
        Parameters(args): Parameters<WriteNote>,
    ) -> Result<CallToolResult, String> {
        self.with_workspace(move |workspace| {
            workspace.write(
                &args.path,
                &args.markdown,
                args.revision.as_deref(),
            )
        })
        .await
    }
}

impl LocalServer {
    async fn with_workspace<T: Serialize + Send + 'static>(
        &self,
        operation: impl FnOnce(&Workspace) -> local::Result<T> + Send + 'static,
    ) -> Result<CallToolResult, String> {
        let workspace = self.workspace.clone();
        let result =
            tokio::task::spawn_blocking(move || operation(&workspace))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?;
        let value = serde_json::to_value(result)
            .map_err(|error| error.to_string())?;
        Ok(CallToolResult::structured(value))
    }
}

impl Page {
    fn result(self, paths: Vec<String>) -> serde_json::Value {
        const PAGE_SIZE: usize = 100;
        let start = self.offset.unwrap_or_default().min(paths.len());
        let end = start.saturating_add(PAGE_SIZE).min(paths.len());
        serde_json::json!({
            "paths": &paths[start..end],
            "next_offset": (end < paths.len()).then_some(end),
        })
    }
}
