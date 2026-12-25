//! `library` — a command line client for Library.
//!
//! Works with Markdown files in a checkout and with repositories on the
//! Library API. Both kinds of repository can be used from an MCP client.

mod client;
mod commands;
mod config;
mod oauth;
mod output;

use std::path::PathBuf;

use anyhow::Result;
use clap::{CommandFactory, FromArgMatches, Parser, Subcommand};

use crate::commands::mcp::{McpCommand, RemoteMcpCommand};
use crate::config::ConfigOverrides;
use crate::output::Format;

#[derive(Parser)]
#[command(
    name = "library",
    version,
    about = "Work with Markdown files and Library repositories",
    long_about = "Use library.yaml in a checkout to configure Markdown file commands.\n\n\
                  Library API credentials come from --api-key, then \
                  LIBRARY_API_KEY, then Tachyon workload identity \
                  (TACHYON_WORKLOAD_IDENTITY_APP_ID), then the profile saved by `library \
                  auth login`. Pass --json for machine-readable output; \
                  the table form is for humans and is not stable."
)]
struct Cli {
    /// Base URL of the Library API. Overrides LIBRARY_API_BASE_URL and
    /// the saved profile.
    #[arg(long, global = true, value_name = "URL")]
    api_url: Option<String>,

    /// Library API key (`pk_…`). Overrides LIBRARY_API_KEY and the saved
    /// profile.
    #[arg(long, global = true, value_name = "KEY")]
    api_key: Option<String>,

    /// Tenant id sent as `x-operator-id`, for the few endpoints that do
    /// not name an organization in their path.
    #[arg(long, global = true, value_name = "ID")]
    operator_id: Option<String>,

    /// Print raw JSON instead of a table.
    #[arg(long, global = true)]
    json: bool,

    /// Use this folder for Markdown commands or MCP serve. Honors its library.yaml.
    #[arg(long, global = true, value_name = "FOLDER")]
    workspace: Option<PathBuf>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Save, inspect, and clear the API key this machine uses
    #[command(subcommand)]
    Auth(commands::auth::AuthCommand),
    /// Organizations
    #[command(subcommand)]
    Org(commands::org::OrgCommand),
    /// Repositories
    #[command(subcommand)]
    Repo(commands::repo::RepoCommand),
    /// Data records
    #[command(subcommand)]
    Data(commands::data::DataCommand),
    /// Property definitions
    #[command(subcommand)]
    Property(commands::property::PropertyCommand),
    /// Sources attached to a repository
    #[command(subcommand)]
    Source(commands::source::SourceCommand),
    /// API keys an organization authenticates with
    #[command(subcommand, name = "api-key")]
    ApiKey(commands::api_key::ApiKeyCommand),
    /// Serve Markdown files or call the Library API's MCP server
    #[command(subcommand)]
    Mcp(McpCommand),
    #[command(flatten)]
    Files(commands::files::FileCommand),
    /// Common ingredient catalog: import the MEXT food composition tables
    #[command(subcommand)]
    Food(commands::food::FoodCommand),
}

/// Run the Library CLI using the name of the selected binary.
#[tokio::main]
pub async fn run(name: &'static str) {
    let matches = Cli::command().name(name).get_matches();
    let cli = Cli::from_arg_matches(&matches)
        .unwrap_or_else(|error| error.exit());
    if let Err(error) = dispatch(cli).await {
        eprintln!("error: {error:#}");
        std::process::exit(1);
    }
}

async fn dispatch(cli: Cli) -> Result<()> {
    if cli.workspace.is_some()
        && !matches!(
            &cli.command,
            Command::Files(_) | Command::Mcp(McpCommand::Serve)
        )
    {
        anyhow::bail!(
            "--workspace applies to Markdown commands and mcp serve"
        );
    }
    let overrides = ConfigOverrides {
        api_base_url: cli.api_url.clone(),
        api_key: cli.api_key.clone(),
        operator_id: cli.operator_id.clone(),
    };
    let format = if cli.json { Format::Json } else { Format::Text };

    match cli.command {
        // `auth` writes the profile the other commands read, so it takes
        // the overrides rather than an already-built client.
        Command::Auth(command) => {
            commands::auth::run(command, &overrides, format).await
        }
        Command::Org(command) => {
            let client = build_client(&overrides).await?;
            commands::org::run(command, &client, format).await
        }
        Command::Repo(command) => {
            let client = build_client(&overrides).await?;
            commands::repo::run(command, &client, format).await
        }
        Command::Data(command) => {
            let client = build_client(&overrides).await?;
            commands::data::run(command, &client, format).await
        }
        Command::Property(command) => {
            let client = build_client(&overrides).await?;
            commands::property::run(command, &client, format).await
        }
        Command::Source(command) => {
            let client = build_client(&overrides).await?;
            commands::source::run(command, &client, format).await
        }
        Command::ApiKey(command) => {
            let client = build_client(&overrides).await?;
            commands::api_key::run(command, &client, format).await
        }
        Command::Mcp(McpCommand::Serve) => {
            commands::files::serve(cli.workspace.as_deref()).await
        }
        Command::Mcp(McpCommand::Remote(command)) => {
            let client =
                if matches!(&command, RemoteMcpCommand::Config { .. }) {
                    // The emitted config lets the MCP client perform OAuth itself
                    // instead of embedding this CLI's short-lived access token.
                    build_client(&overrides).await?
                } else {
                    build_mcp_client(&overrides).await?
                };
            commands::mcp::run(command, &client, format).await
        }
        Command::Files(command) => {
            commands::files::run(command, cli.workspace.as_deref(), format)
        }
        // `food import --offline` must work without credentials, so it
        // builds its client only when it needs the repos.
        Command::Food(command) => {
            commands::food::run(command, &overrides, format).await
        }
    }
}

async fn build_client(
    overrides: &ConfigOverrides,
) -> Result<client::LibraryClient> {
    client::LibraryClient::new(config::resolve(overrides)?)
}

async fn build_mcp_client(
    overrides: &ConfigOverrides,
) -> Result<client::LibraryClient> {
    client::LibraryClient::new(config::resolve_fresh(overrides).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_command_tree_is_well_formed() {
        Cli::command().debug_assert();
    }
}
