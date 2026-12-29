# Quantum Box Library connector: tool documentation

Endpoint: `https://library-api.txcloud.app/mcp` (MCP over streamable HTTP, production). 38 tools: 16 read, 14 write, 8 sensitive write. Organizations are created in the Library app, not through this connector.

## Setup

1. Connect with OAuth 2.0 (authorization code with PKCE). Metadata: `https://library-api.txcloud.app/.well-known/oauth-protected-resource/mcp`.
2. Sign in with a Library account and choose the organizations to share.
3. Call `list_orgs`, then `list_repos`. Tools take `org` and `repo` as slugs, not display names.
4. Call `list_properties` before writing a record.

## Permissions

| Scope | Allows |
| --- | --- |
| `mcp:read` | Read tools. Without `mcp:write`, other tools are not listed and are refused if called. |
| `mcp:write` | Write and sensitive write tools. It does not include reading. |

The server also checks the user's role on every call. A tool being listed does not mean the user may use it on every repository.

## Classification

- **Read**: changes nothing.
- **Write**: creates or changes data inside Library.
- **Sensitive**: deletes, publishes, shares outside the organization, or merges into the main data. Ask every time.

## Read tools

| Tool | Main inputs | Returns |
| --- | --- | --- |
| `get_me` | none | The signed-in user |
| `list_orgs` | `page`, `page_size` | Organizations chosen at sign-in |
| `get_org` | `org` | One organization and its repositories |
| `list_repos` | `org`, `page`, `page_size` | Repositories |
| `search_repos` | `org`, `query`, `limit` | Repositories in an organization the user belongs to |
| `get_repo` | `org`, `repo` | One repository |
| `list_data` | `org`, `repo`, `page`, `page_size` | Records |
| `search_data` | `org`, `repo`, `query` | Records whose name matches exactly |
| `get_data` | `org`, `repo`, `data_id`; optional relations, versions, `compare_version` | Markdown body, typed values, URL and `record_version` |
| `list_properties` | `org`, `repo` | Property definitions |
| `get_property` | `org`, `repo`, `property_id` | One property definition |
| `list_sources` | `org`, `repo` | Sources |
| `get_source` | `org`, `repo`, `source_id` | One source |
| `list_share_links` | `org`, `repo`, `data_id` | Share links of a record, without their tokens |
| `list_record_branches` | `org`, `repo`, `page` | Proposed changes and their review status |
| `get_record_branch` | `org`, `repo`, `branch_id` | One proposal: values, conflicts and reviews |

## Write tools

| Tool | Main inputs | Side effects |
| --- | --- | --- |
| `create_data` | `org`, `repo`, name, `property_data` or `markdown` | Adds a record. With a Parent relation, also adds a link to the parent's body. In a public repository anyone can read it. |
| `update_data` | `org`, `repo`, `data_id`, changed values, `expected_record_version` | Changes a record. With `restore_version`, brings an earlier version back as a new one. |
| `upsert_data` | `org`, `repo`, `data_id`, values | Creates the record, or overwrites the one with that ID |
| `update_org` | `org`, changed fields | Changes an organization's details |
| `rename_repo` | `org`, `repo`, `new_username` | Changes the repository's slug and its URLs |
| `create_property` | `org`, `repo`, `name`, `property_type` | Adds a property |
| `update_property` | `org`, `repo`, `property_id`, changes | Changes a property for all records |
| `create_source` | `org`, `repo`, `name`, `url` | Adds a source |
| `update_source` | `org`, `repo`, `source_id`, changes | Changes a source |
| `upload_image` | `org`, `repo`, `data` | Stores an image. Anyone with the returned URL can open it. |
| `upload_media` | `org`, `repo`, `source_url` | Fetches a public https file and stores it. Anyone with the returned URL can open it. |
| `revoke_share_link` | `org`, `repo`, `share_link_id` | Stops a share link from working |
| `create_record_branch` | `org`, `repo`, `input` | Starts a draft. The main data does not change. |
| `edit_record_branch` | `org`, `repo`, `branch_id`, `input` | Edits the draft. The main data does not change. |

## Sensitive write tools

| Tool | Main inputs | Why it is sensitive |
| --- | --- | --- |
| `create_repo` | `org`, `name`, `username`, `is_public` | `is_public: true` makes everything later saved there readable by anyone |
| `update_repo` | `org`, `repo`, changed fields | `is_public: true` publishes every record in the repository |
| `create_share_link` | `org`, `repo`, `data_id` | People without an account can read the record through the link |
| `review_record_branch` | `org`, `repo`, `branch_id`, `input` | Submits, comments, approves, merges or closes. Merging changes the main data. An author cannot approve their own proposal. |
| `delete_data` | `org`, `repo`, `data_id` | No tool can undo it |
| `delete_repo` | `org`, `repo` | Also deletes the records, properties and record history. Cannot be undone. Refused while a relation property links it with another repository. |
| `delete_property` | `org`, `repo`, `property_id` | Removes the property's value from every record; no tool can undo it |
| `delete_source` | `org`, `repo`, `source_id` | No tool can undo it |

## Results and errors

A successful call returns `structuredContent` that matches the tool's `outputSchema`, and the same JSON as text. Treat a change as done only after a successful result.

| Response | Meaning | What to do |
| --- | --- | --- |
| HTTP 401 | Missing, expired or invalid token | Refresh the token or sign in again |
| HTTP 403 `insufficient_scope` | The connection lacks the scope | Reconnect with the scope |
| JSON-RPC `-32001` | The user may not do this | Do not retry; tell the user |
| JSON-RPC `-32602` | Invalid input | Correct the input |
| Version conflict | Someone else changed the record | Read it again and ask the user |

## Retries and limits

- `update_data` with `expected_record_version` rejects an outdated edit.
- `upsert_data` with a fixed `data_id` does not create duplicates when retried. `create_data` does, so read the list before retrying.
- `page_size` is 1 to 100. An image can be up to 10 MiB and a video up to 50 MiB.
- We do not publish a fixed request limit. If a request is refused with HTTP 429 or 503, wait and retry with increasing delays.

## Support

info@quantum-box.com
