# Library Rust Workers (PLT-4464)

Both Workers are implemented in Rust and compiled to Wasm with
`worker` / `worker-build` 0.8.5. The generated JavaScript contains the
Cloudflare/wasm-bindgen adapters; request handling and Durable Object state
machines live in Rust. This Cargo workspace is separate from the API and
Tauri workspaces so their native dependencies do not enter the Wasm build.

- `sync/src`: Engine proxy, generic Yjs relay, Live authorization/tickets,
  room generations and checkpoint journal. `yrs` reads and writes Yjs v1.
- `public-docs/src`: anonymous API reads, public HTML/SEO, robots and sitemap.
  `lol_html` rewrites the bounded app shell in Rust.
- `common/src`: bounded streams, HTTP helpers, URL encoding and cryptography.
- `tests/runtime.mjs`: test-only storage fixtures. Never included in deployments.

## Build and verify

From `apps/client`, with Rust `nightly-2026-06-04` and Node 24.22.1 installed:

```sh
rustup target add wasm32-unknown-unknown --toolchain nightly-2026-06-04
cargo install worker-build --version 0.8.5 --locked
npm ci
npm run build:worker
npm run build:public-docs
npm run test:worker
node --test scripts/test-sync-memory.mjs scripts/test-sync-queue.mjs
npm run type-check:worker
cargo +nightly-2026-06-04 fmt --manifest-path workers/Cargo.toml --all --check
cargo +nightly-2026-06-04 clippy --manifest-path workers/Cargo.toml --target wasm32-unknown-unknown --workspace --locked -- -D warnings
npm run test:e2e:live
```

`worker:dev` builds the Rust Worker through Wrangler's custom build command
and loads `wrangler.local.jsonc`. That local-only config enables Live for
localhost and Tauri origins, points the Engine proxy and Library API at local
servers, and uses its own Worker name and Durable Object namespace.
Production deployments are handled by Tachyon, which generates Wrangler's
configuration from the `library-client-sync` declaration in the root
`tachyon.yaml`; there is no direct production deploy script.
Deploy Tachyon's support for `worker.observability.invocationLogs` first.
Setting it to `false` turns off automatic invocation logs for all statuses
in production and preview. Keep `enabled: true` for explicit diagnostics.
A failed room upgrade emits the fixed route and status without the ticket or
room name. Failures after the upgrade use the separate replay diagnostic.
Check Durable Objects metrics for `PhotonSyncRoom` memory failures alongside
`sync_response_failed`, `sync_room_replay_failed`, and ticket refusals.
Engine 403/429 responses stay in the existing bounded diagnostic history
without a console entry per rejection. Omit `invocationLogs` and rebuild to
restore automatic logs without reverting the storage fixes.
The separate preview and Live E2E configs still load
`workers/sync/build/index.js` and its Wasm module. Their Durable Object
migration histories are independent from production.

The production sync cron calls the native `TACHYON_WIF.getToken()` binding
and exchanges the assertion for a scanner-only Tachyon bearer. Local and
preview scripts cannot assume the production Worker identity. With scanning
disabled, the first five minutes of a production version use an authenticated
HEAD request to verify the binding without dispatching work. For a preview,
`LIBRARY_WIF_PREVIEW_PROBE=true` checks issuance for the first 20 minutes
to allow [up to 15 minutes for a new cron to propagate](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
It discards each assertion locally without exchanging it or calling Library.
The log records the failing stage without including exception details. See the
[rollout checks](../../../docs/specs/integrations/workload-identity.md).

The binding exposes a callable RPC proxy. Invoke it with `Reflect.apply`
and await its result. Reading `getToken.call` or `getToken.apply` may
resolve a remote method instead of a JavaScript function helper.

`build:cloud` resolves the same Vite environment for the browser and the
public-docs Rust build, including the preview overrides. It emits the Pages
advanced-mode directory `dist/_worker.js/` (`index.js`, `index_bg.wasm`) and
`dist/_routes.json`. Upload the entire directory through a Pages Functions
capable deployment path. Cloud App install commands install the Rust build
toolchain using `scripts/install-worker-toolchain.sh`; CI provisions it too.

The old private package's TypeScript `./worker` export is removed. Worker
consumers now build the Rust crate and deploy the generated module directory;
`build:package` continues to build the browser-facing package without Rust.
Tauri uses `build:native` to bundle only the app frontend; native release jobs
do not build or bundle the server-side Workers.

## Persistence and concurrency

The Rust implementation preserves the TypeScript JSON field names, ArrayBuffer
values, snapshot/update keys, pending-checkpoint chunks, one-time tickets,
session references, WebSocket attachments, result index and generation pointer.
It reads both legacy single-value snapshots and chunked snapshots. Binary
updates are validated before storage; snapshot compaction and log removal are
one transaction. A corrupt/missing snapshot fails closed instead of replacing
a persisted document with an empty snapshot.

Each document has a storage mutex. Checkpoints have a separate queue; neither
authorization nor checkpoint HTTP calls hold the document mutex. Editing can
continue during a save. Updates and their working-version metadata commit
atomically. A pending initialization is replayed idempotently after restart.
The checkpoint journal survives failures, preserves operation identity, pins
results needed for ACK-loss recovery, and rejects stale or conflicting saves.
A reservation whose body is already canonical at a newer record version is
settled as saved (on join, on replacement and after an API 409) instead of
being reported as a conflict. Transient or unknown checkpoint outcomes keep
the reservation and answer `live-error` with `code: CHECKPOINT_RETRY`. A
reservation whose request got no answer (timeout, transport failure, 5xx)
stays in doubt for two minutes after it was sent: another participant's
checkpoint is answered `CHECKPOINT_RETRY` instead of replacing it, because an
unchanged record version does not yet prove it never committed. A record
version that moved while the base body stayed canonical (a title or property
save) rebases the reservation with `CHECKPOINT_STALE` instead of a conflict.

A join whose canonical body differs at a strictly newer record version
rotates the room to a new generation even when it has unsaved edits; those
stay in the old generation's storage. Peers are closed with 4410 only after
the base room's pointer commits, and a superseded generation keeps a marker
that redirects late joins. A generation's metadata comes from the state its
name encodes, never from the first session to arrive, so a stale ticket cannot
seed it. Stale or same-version bodies are refused with 409, also at a pointer
or retired-by hop instead of being forwarded.
Every refused join is logged (`live_join_refused` / `live_open_refused`) with
its status and a fixed reason, never a ticket, session or credential.

The generic relay (`/ws`) admits only the holder of a one-time ticket. A
client trades its Library bearer token for one at `POST /ws/ticket` with the
room it wants; the Worker resolves the caller with library-api's `me` query
and issues tickets only for that user's own records room,
`tenant:{t}:workspace:{w}:user:{userId}:records`. Tickets live 60 seconds in
the Live ticket store (`sync:ticket:` rows) and are consumed on connect. The
workspace-wide room every account used to share can no longer be named; its
removal is in `docs/legacy-records-room-removal.md`.

The records relay (`/ws`) accepts the socket before replaying stored state.
It sends the base snapshot followed by update rows read eight at a time.
Only `synced` acknowledges the cursor. A failed replay sends `sync-error`
and closes with 1011. The client discards incomplete frames and keeps
backing off until a complete join. A local edit sent before `synced` stays
marked for comparison with the room on the next full join. If replay
fails after that edit, the retry requests the full room and uploads any
missing changes. A client that offers `snapshotChunks=1` receives a stored
base larger than 512 KiB as pairs of a `snapshot-chunk` marker (byte
offset, length and total) and a binary message of at most 96 KiB. Peer
updates can arrive between pairs. The client reassembles one Yjs update
before applying it and rejects an incomplete join. Older clients receive
one frame, assembled in JavaScript. An older relay ignores the parameter.
No stored keys change.

The first complete chunked replay per active room instance emits
`sync_room_snapshot_streamed` after sending `synced`. This confirms the
server sent the history. Applying it on the client is a separate step.
Failed replays include the event name and whether the client offered
chunk support.

The room runs one initial replay at a time and reschedules compaction
while it is busy. Peers can still send edits. The relay checks for
disconnects as it reads and paces large sends at approximately 8 MiB/s,
including a pause after a legacy single-frame snapshot. When workerd
reports more than 1 MiB in `WebSocket.bufferedAmount` at a pacing check,
the relay waits for the queue to fall to 512 KiB. It waits for at most
64 KiB to remain before acknowledging the cursor and starting another
join. After 30 seconds without a new queue low it fails the replay so a
stalled client cannot indefinitely block other joins. A drained queue
does not prove the client applied the updates. Runtimes without the
counter retain the fixed rate limit.

More than 50 unprocessed updates schedule an alarm. Each alarm merges Yjs
v1 updates in up to eight 512 KiB batches, at most 512 rows in total. A
small base can grow to 512 KiB. Beyond that, consecutive updates are packed
into ordinary update frames at the last sequence number of each range.
The transaction stores the new frames and `yjs:relay:packedThrough`
together before discarding the source rows. This separate key survives an
older worker rewriting the update metadata during a rollback. A resume
cursor inside a range receives the whole frame. Yjs ignores the known
prefix. Incompressible rows stay in place and do not keep alarms
running. This bounds work per batch, while
the total log, network transfer and client memory can still grow.

Live room replay uses batches of 64 rows and folds at most 512 per pass.
Snapshots use 96 KiB chunks and checkpoint bodies use 64 KiB chunks. Live
checkpoint results are capped at 128 entries and 15 minutes, except a
result pinned by a pending operation. Ticket and session cleanup scans
at most 128 keys per prefix per alarm.

The optional memory suite seeds a local workerd instance with synthetic
records and checks the allocated Wasm linear memory against a 32 MiB
regression budget. It covers wide updates, dense edits and a join larger
than 128 MiB. The measurement excludes JS, storage and network buffers. The separate
queue suite runs the same Wasm with a simulated slow receiver. It checks
four simultaneous joins, alarm deferral, delivered frames, cursor
acknowledgements, slow and stalled sockets, and disconnects.

The integration suites execute the compiled Wasm in Miniflare/workerd, with
JavaScript Yjs clients and a fixture API. They exercise multiple sockets,
process restart with the same persistent directory, legacy storage, concurrent
network waits, retries, generation rotation, UTF-16 text and multi-value
snapshots. They do not constitute production deployment or real-data proof.
