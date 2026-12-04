mod mcp;

use std::path::Path;

use anyhow::{Context, Result};
use clap::Subcommand;
use library_local_workspace::Workspace;

use crate::commands::read_possible_file;
use crate::output::{print_json, Format};

#[derive(Subcommand)]
pub enum FileCommand {
    /// List Markdown paths in the folder and its subfolders
    List,
    /// Find notes by file path or Markdown content
    Search { query: String },
    /// Read a Markdown note (use --json to include its revision)
    Read { path: String },
    /// Create a note, or replace it when its current revision is supplied
    Write {
        /// Note path relative to the workspace, ending in .md
        path: String,
        /// Markdown text, @file to read a file, or @- to read standard input
        #[arg(long)]
        markdown: String,
        /// Revision from a previous read or write. Omit to create a new note.
        #[arg(long)]
        revision: Option<String>,
    },
}

pub fn run(
    command: FileCommand,
    folder: Option<&Path>,
    format: Format,
) -> Result<()> {
    let workspace = open_workspace(folder)?;
    match command {
        FileCommand::List => print_paths(workspace.list()?, format),
        FileCommand::Search { query } => {
            print_paths(workspace.search(&query)?, format)
        }
        FileCommand::Read { path } => {
            let note = workspace.read(&path)?;
            match format {
                Format::Json => print_json(&serde_json::to_value(&note)?),
                Format::Text => print!("{}", note.markdown),
            }
        }
        FileCommand::Write {
            path,
            markdown,
            revision,
        } => {
            let markdown = read_possible_file(&markdown)?;
            let saved =
                workspace.write(&path, &markdown, revision.as_deref())?;
            match format {
                Format::Json => print_json(&serde_json::to_value(&saved)?),
                Format::Text => println!("Saved {}", saved.path),
            }
        }
    }
    Ok(())
}

pub async fn serve(folder: Option<&Path>) -> Result<()> {
    mcp::serve(open_workspace(folder)?).await
}

fn open_workspace(folder: Option<&Path>) -> Result<Workspace> {
    if let Some(folder) = folder {
        return Workspace::open_folder(folder).with_context(|| {
            format!("could not open workspace {}", folder.display())
        });
    }
    let current = std::env::current_dir()
        .context("could not resolve the current directory")?;
    Workspace::discover(&current)?.context(
        "no library.yaml found. Add one with 'root: docs' or use --workspace <folder>",
    )
}

fn print_paths(paths: Vec<String>, format: Format) {
    match format {
        Format::Json => print_json(&serde_json::json!(paths)),
        Format::Text => {
            for path in paths {
                println!("{path}");
            }
        }
    }
}
