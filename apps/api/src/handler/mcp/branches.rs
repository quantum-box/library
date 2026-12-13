//! MCP is a transport for the same editor workspace as the Library client.
//! `input` for writes uses the REST payload verbatim, including decimal CAS
//! strings and typed, nullable values. The outer repo always owns the review.
use super::*;
use crate::usecase::branches::{
    BranchActionRequest, BranchDetail, BranchPage, BranchRecordRequest,
    CreateBranchRequest,
};
use schemars::{gen::SchemaSettings, JsonSchema};

#[derive(Deserialize, JsonSchema)]
struct Args<T> {
    org: String,
    repo: String,
    #[serde(flatten)]
    params: T,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct List {
    #[schemars(range(min = 1))]
    page: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Get {
    branch_id: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Create {
    input: CreateBranchRequest,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Change<T> {
    branch_id: String,
    input: T,
}

pub(super) async fn call(
    app: &LibraryApp,
    auth: McpAuthContext,
    name: &str,
    args: Value,
) -> Result<Value, Value> {
    let Args::<Value> { org, repo, params } = parse_tool_args(args)?;
    let caller = auth
        .caller_auth
        .as_ref()
        .ok_or_else(|| {
            json_rpc_error(-32001, "Authenticated editor required")
        })?
        .auth_app();
    let executor = require_executor(auth, name)?;
    let tenant = resolve_library_org(app, &org)
        .await
        .map_err(tool_execution_error)?;
    let workspace = app
        .branches
        .open(caller.as_ref(), &executor, &tenant, &org, &repo)
        .await
        .map_err(tool_execution_error)?;
    let detail = match name {
        "list_record_branches" => {
            let List { page } = parse_tool_args(params)?;
            let result = workspace
                .list(page.unwrap_or(1))
                .await
                .map_err(tool_execution_error)?;
            return Ok(json!(result));
        }
        "get_record_branch" => {
            let Get { branch_id } = parse_tool_args(params)?;
            workspace.detail(&branch_id).await
        }
        "create_record_branch" => {
            let Create { input } = parse_tool_args(params)?;
            workspace.create(input).await
        }
        "edit_record_branch" => {
            let Change { branch_id, input } = parse_tool_args(params)?;
            workspace.edit(&branch_id, input).await
        }
        "review_record_branch" => {
            let Change { branch_id, input } = parse_tool_args(params)?;
            workspace.act(&branch_id, input).await
        }
        _ => return Err(json_rpc_error(-32601, "Unknown branch tool")),
    }
    .map_err(tool_execution_error)?;
    Ok(json!(detail))
}

// Inline component schemas so a tool can be consumed without the OpenAPI
// document. The REST structs are also the source of the MCP field names.
pub(super) fn schema<T: JsonSchema>() -> Value {
    let mut settings = SchemaSettings::draft07();
    settings.inline_subschemas = true;
    json!(settings.into_generator().into_root_schema_for::<T>().schema)
}

fn tool<T: JsonSchema>(name: &str, description: &str) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": schema::<Args<T>>(),
    })
}

pub(super) fn reads() -> [Value; 2] {
    [
        tool::<List>("list_record_branches",
            "List database record branches and review status. Requires editor rights in every repository in a proposal. Pages start at 1."),
        tool::<Get>("get_record_branch",
            "Inspect a proposal's pinned base, current main, proposed values, conflicts and reviews. Use branch.revision on the next write. Requires editor rights."),
    ]
}

pub(super) fn writes() -> [Value; 3] {
    [
        tool::<Create>("create_record_branch",
            "Start an isolated database draft. Optionally pin dataId at baseVersion. The reserved name main is unavailable."),
        tool::<Change<BranchRecordRequest>>("edit_record_branch",
            "Edit a record on your branch. Set input.repo to target another repository in this organization. Omit dataId on edit to create a record. Pass canonical typed values by propertyId, null to clear. Resolve conflicts with expectedMainVersion and a main or branch choice per conflicting field. Edits invalidate approval."),
        tool::<Change<BranchActionRequest>>("review_record_branch",
            "Submit with title, comment or request_changes with message, approve as another editor, explicitly merge an approved proposal, or close without merging. Use the inspected expectedRevision. Only merge publishes all records to main."),
    ]
}

pub(super) fn output(name: &str) -> Value {
    if name == "list_record_branches" {
        schema::<BranchPage>()
    } else {
        schema::<BranchDetail>()
    }
}
