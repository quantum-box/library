//! The records relay never needs a materialized Y.Doc. Keep its base
//! snapshot small and store later ranges as ordinary Yjs v1 update rows.
//! Live editing has its own checkpoint protocol and still uses Document.
use super::*;
use js_sys::{ArrayBuffer, Uint8Array};
use std::time::Duration;
use wasm_bindgen::JsCast;

const PAGE_ROWS: usize = 8;
const ROWS_PER_ALARM: usize = 512;
const BATCHES_PER_ALARM: usize = 8;
const MAX_BYTES: usize = 512 * 1024;
// Older workers replace UPDATE_META on each edit. Keep the packing
// cursor out of that value so a rollback cannot erase the meaning of gaps.
const PACKED_THROUGH: &str = "yjs:relay:packedThrough";

fn decode_meta(values: js_sys::Map) -> Result<Option<UpdateMeta>> {
    let raw = values.get(&UPDATE_META.into());
    if raw.is_undefined() {
        return Ok(None);
    }
    let mut meta: UpdateMeta = serde_wasm_bindgen::from_value(raw)?;
    let packed: Option<u64> =
        serde_wasm_bindgen::from_value(values.get(&PACKED_THROUGH.into()))?;
    // An older worker may also have advanced the base past the marker.
    meta.packed_through = packed.filter(|&n| n >= meta.oldest_seq);
    if meta.packed_through.is_some_and(|n| n >= meta.next_seq) {
        return Err("Invalid Yjs packing cursor".into());
    }
    Ok(Some(meta))
}

async fn read_meta(storage: &Storage) -> Result<Option<UpdateMeta>> {
    decode_meta(
        storage
            .get_multiple(vec![UPDATE_META, PACKED_THROUGH])
            .await?,
    )
}

pub(super) async fn tx_meta(
    tx: &Transaction,
) -> Result<Option<UpdateMeta>> {
    decode_meta(tx.get_multiple(vec![UPDATE_META, PACKED_THROUGH]).await?)
}

pub struct Replay {
    pub cursor: u64,
    pub resumed: bool,
    pub streamed_snapshot: bool,
    pub waiting: u64,
}

async fn page(
    storage: &Storage,
    from: u64,
    end: u64,
) -> Result<Vec<(u64, JsValue)>> {
    let rows = storage
        .list_with_options(
            ListOptions::new()
                .start(&update_key(from))
                .end(&update_key(end))
                .limit(PAGE_ROWS),
        )
        .await?;
    entries(rows)?
        .into_iter()
        .map(|(key, raw)| {
            let seq = key
                .strip_prefix("yjs:update:")
                .and_then(|s| s.parse().ok())
                .filter(|n| (from..end).contains(n))
                .ok_or("Invalid Yjs update index")?;
            Ok((seq, raw))
        })
        .collect()
}

async fn snapshot_seq(storage: &Storage) -> Result<Option<u64>> {
    Ok(storage.get::<SnapshotMeta>(SNAP_META).await?.map(|m| m.seq))
}

fn ensure_open(socket: &WebSocket) -> Result<()> {
    if socket.as_ref().ready_state() != web_sys::WebSocket::OPEN {
        return Err("Room client left during replay".into());
    }
    Ok(())
}

// workerd charges queued sends to the isolate. Limit the bytes one
// replay can leave behind when releasing the room's replay lock.
const REPLAY_HIGH_WATER: u32 = 1024 * 1024;
const REPLAY_LOW_WATER: u32 = 512 * 1024;
const REPLAY_TAIL: u32 = 64 * 1024;
const POLL_MS: u64 = 50;
const STALL_POLLS: u64 = 30_000 / POLL_MS;

async fn drain(socket: &WebSocket, target: u32) -> Result<()> {
    let mut lowest = socket.as_ref().buffered_amount();
    let mut stalled = 0;
    while lowest > target {
        ensure_open(socket)?;
        Delay::from(Duration::from_millis(POLL_MS)).await;
        ensure_open(socket)?;
        // Peers can still edit. Draining just those newer writes must
        // not reset the timeout while the original backlog remains.
        let queued = socket.as_ref().buffered_amount();
        if queued < lowest {
            lowest = queued;
            stalled = 0;
        } else {
            stalled += 1;
            if stalled >= STALL_POLLS {
                return Err("Room client stalled during replay".into());
            }
        }
    }
    Ok(())
}

// Keep the rate limit for older runtimes without bufferedAmount.
#[derive(Default)]
struct SendPace {
    bytes: u64,
}

impl SendPace {
    async fn sent(&mut self, socket: &WebSocket, bytes: u32) -> Result<()> {
        self.bytes += u64::from(bytes);
        if self.bytes >= 512 * 1024 {
            let millis = (self.bytes * 1000).div_ceil(8 * 1024 * 1024);
            self.bytes = 0;
            Delay::from(Duration::from_millis(millis)).await;
            ensure_open(socket)?;
            if socket.as_ref().buffered_amount() > REPLAY_HIGH_WATER {
                drain(socket, REPLAY_LOW_WATER).await?;
            }
        }
        Ok(())
    }
}

async fn snapshot_chunk(
    storage: &Storage,
    i: usize,
) -> Result<ArrayBuffer> {
    get_raw(storage, &chunk_key(i))
        .await?
        .ok_or("Missing Yjs snapshot chunk")?
        .dyn_into::<ArrayBuffer>()
        .map_err(|_| Error::from("Invalid Yjs snapshot chunk"))
}

// bufferedAmount can remain unchanged for an entire large message, even
// while the client is reading. Stream the existing storage chunks when the
// client can reassemble them. No part is itself a valid Yjs update.
async fn stream_snapshot(
    storage: &Storage,
    socket: &WebSocket,
    meta: &SnapshotMeta,
    pace: &mut SendPace,
) -> Result<()> {
    if meta.byte_length > meta.chunks.saturating_mul(CHUNK) {
        return Err("Invalid Yjs snapshot length".into());
    }
    let mut offset = 0;
    for i in 0..meta.chunks {
        ensure_open(socket)?;
        let chunk = snapshot_chunk(storage, i).await?;
        ensure_open(socket)?;
        let length = chunk.byte_length() as usize;
        if !(1..=CHUNK).contains(&length)
            || length > meta.byte_length - offset
        {
            return Err("Invalid Yjs snapshot size".into());
        }
        // No await between these two sends: a peer edit can only arrive
        // between complete pairs, never as a chunk's payload.
        socket.send_with_str(
            serde_json::json!({
                "type": "snapshot-chunk",
                "offset": offset,
                "length": length,
                "total": meta.byte_length,
            })
            .to_string(),
        )?;
        socket.as_ref().send_with_array_buffer(&chunk)?;
        offset += length;
        pace.sent(socket, chunk.byte_length()).await?;
    }
    if offset != meta.byte_length {
        return Err("Invalid Yjs snapshot size".into());
    }
    Ok(())
}

// Older clients need a single Yjs frame even across many storage keys.
// Assemble it in a single JS buffer instead of growing Wasm memory and
// then copying the full result back to JS to send it.
async fn snapshot_frame(
    storage: &Storage,
    socket: &WebSocket,
    meta: Option<&SnapshotMeta>,
) -> Result<Option<ArrayBuffer>> {
    ensure_open(socket)?;
    let Some(meta) = meta.filter(|m| m.chunks != 0) else {
        let frame = get_raw(storage, SNAPSHOT)
            .await?
            .map(|v| {
                v.dyn_into::<ArrayBuffer>()
                    .map_err(|_| Error::from("Invalid Yjs snapshot"))
            })
            .transpose()?;
        if meta.is_some_and(|m| {
            m.byte_length
                != frame.as_ref().map_or(0, |b| b.byte_length() as usize)
        }) {
            return Err("Invalid Yjs snapshot size".into());
        }
        return Ok(frame);
    };
    if meta.byte_length > meta.chunks.saturating_mul(CHUNK) {
        return Err("Invalid Yjs snapshot length".into());
    }
    let frame = Uint8Array::new_with_length(
        meta.byte_length
            .try_into()
            .map_err(|_| "Invalid Yjs snapshot length")?,
    );
    let mut offset: u32 = 0;
    for i in 0..meta.chunks {
        let raw = snapshot_chunk(storage, i).await?;
        ensure_open(socket)?;
        let chunk = Uint8Array::new(&raw);
        if chunk.length() > frame.length() - offset {
            return Err("Invalid Yjs snapshot size".into());
        }
        frame.set(&chunk, offset);
        offset += chunk.length();
    }
    if offset != frame.length() {
        return Err("Invalid Yjs snapshot size".into());
    }
    Ok(Some(frame.buffer()))
}

/// Send each page as it is read. A new snapshot or a range packed beyond
/// our original end can move rows past the read cursor. In that case replay
/// again before acknowledging a cursor. Yjs updates are idempotent.
pub async fn replay(
    storage: &Storage,
    socket: &WebSocket,
    after: Option<u64>,
    snapshot_chunks: bool,
) -> Result<Replay> {
    let mut pace = SendPace::default();
    for _ in 0..3 {
        ensure_open(socket)?;
        let snapshot = storage.get::<SnapshotMeta>(SNAP_META).await?;
        let version = snapshot.as_ref().map(|m| m.seq);
        let seq = version.unwrap_or(0);
        let log = read_meta(storage)
            .await?
            .unwrap_or_else(|| UpdateMeta::empty(seq + 1));
        if log.oldest_seq != seq + 1 || log.next_seq < log.unpacked_from() {
            if snapshot_seq(storage).await? != version {
                continue;
            }
            return Err("Inconsistent Yjs update log".into());
        }
        let resume = after.filter(|&n| resumes(n, seq, log.next_seq));
        let stream = snapshot.as_ref().filter(|m| {
            snapshot_chunks
                && resume.is_none()
                && m.chunks > 0
                && m.byte_length > MAX_BYTES
        });
        if let Some(meta) = stream {
            stream_snapshot(storage, socket, meta, &mut pace).await?;
            // A partial/mixed base is not idempotent. Discard the entire
            // join if storage changed while sending it.
            if snapshot_seq(storage).await? != version {
                return Err("Yjs snapshot changed during replay".into());
            }
        } else if resume.is_none() {
            let frame =
                snapshot_frame(storage, socket, snapshot.as_ref()).await;
            if snapshot_seq(storage).await? != version {
                continue;
            }
            ensure_open(socket)?;
            let sent = match frame? {
                Some(buf) if buf.byte_length() != 0 => {
                    socket.as_ref().send_with_array_buffer(&buf)?;
                    buf.byte_length()
                }
                _ => {
                    socket.send_with_bytes(EMPTY_UPDATE)?;
                    EMPTY_UPDATE.len() as u32
                }
            };
            pace.sent(socket, sent).await?;
        }
        let mut cursor = resume.map_or(log.oldest_seq, |n| n + 1);
        let mut gap_through = 0;
        while cursor < log.next_seq {
            ensure_open(socket)?;
            let rows = page(storage, cursor, log.next_seq).await?;
            ensure_open(socket)?;
            if rows.is_empty() {
                break;
            }
            for (row, raw) in rows {
                if row > cursor {
                    gap_through = row;
                }
                // The client applies every frame. Skip a malformed legacy
                // row just as the old relay did, even if it decodes but
                // cannot be applied to a scratch document.
                if let Some(buf) =
                    raw.dyn_ref::<ArrayBuffer>().filter(|v| {
                        apply(
                            &Doc::with_client_id(1),
                            &Uint8Array::new(v).to_vec(),
                        )
                        .is_ok()
                    })
                {
                    socket.as_ref().send_with_array_buffer(buf)?;
                    pace.sent(socket, buf.byte_length()).await?;
                } else {
                    console_warn!("{{\"event\":\"corrupt_yjs_update\",\"sequence\":{}}}", row);
                }
                cursor = row + 1;
            }
        }
        // Check the tail even when a small delta never hit the pacing
        // threshold. Do not acknowledge an incomplete, stalled replay.
        drain(socket, REPLAY_TAIL).await?;
        let current = read_meta(storage).await?;
        if snapshot_seq(storage).await? != version
            || current
                .as_ref()
                .and_then(|m| m.packed_through)
                .is_some_and(|n| n >= log.next_seq)
        {
            continue;
        }
        if cursor != log.next_seq
            || gap_through
                > current.and_then(|m| m.packed_through).unwrap_or(0)
        {
            return Err("Missing Yjs update log".into());
        }
        ensure_open(socket)?;
        return Ok(Replay {
            cursor: log.next_seq - 1,
            resumed: resume.is_some(),
            streamed_snapshot: stream.is_some(),
            waiting: log.waiting(),
        });
    }
    Err("Yjs room storage kept changing while it was read".into())
}

type Row = (u64, Vec<u8>);

async fn batch(
    storage: &Storage,
    log: &UpdateMeta,
    max_rows: usize,
) -> Result<Vec<Row>> {
    let mut cursor = log.unpacked_from();
    let mut batch = Vec::new();
    let mut used = 0;
    while cursor < log.next_seq && batch.len() < max_rows {
        let rows = page(storage, cursor, log.next_seq).await?;
        if rows.is_empty() {
            return Err("Missing Yjs update log".into());
        }
        for (seq, raw) in rows {
            // Only the already packed prefix may contain gaps.
            if seq != cursor {
                return Err("Missing Yjs update row".into());
            }
            // An invalid legacy row prevents this group from being merged.
            // Leave the source rows intact for the replay checks.
            let b = bytes(&raw).unwrap_or_default();
            if !batch.is_empty()
                && (batch.len() == max_rows || used + b.len() > MAX_BYTES)
            {
                return Ok(batch);
            }
            used += b.len();
            batch.push((seq, b));
            cursor += 1;
        }
    }
    Ok(batch)
}

fn merge(base: &[u8], rows: &[Row], limit: usize) -> Option<Vec<u8>> {
    let base = (!base.is_empty()).then_some(base);
    let updates = base
        .into_iter()
        .chain(rows.iter().map(|(_, b)| b.as_slice()));
    // Binary merging retains dependencies that have not arrived yet. A
    // materialized document can grow far larger than its encoded input.
    let merged = yrs::merge_updates_v1(updates).ok()?;
    (merged.len() <= limit
        && apply(&Doc::with_client_id(1), &merged).is_ok())
    .then_some(merged)
}

/// Above the snapshot budget, pack adjacent updates at the *last* sequence
/// of each range. An older cursor inside a range receives the whole frame:
/// applying an already known prefix again is safe. Keeping ordinary update
/// keys and v1 frames also lets an older reader replay the room.
async fn pack(
    storage: &Storage,
    log: &UpdateMeta,
    rows: &[Row],
    through: u64,
) -> Result<UpdateMeta> {
    let mut writes = Vec::new();
    let mut deletes = Vec::new();
    let mut rest = rows;
    while let Some((_, first)) = rest.first() {
        let mut size = first.len();
        let mut n = 1;
        while n < rest.len() && size + rest[n].1.len() <= CHUNK {
            size += rest[n].1.len();
            n += 1;
        }
        let (group, next) = rest.split_at(n);
        if n > 1 {
            if let Some(merged) = merge(&[], group, CHUNK) {
                writes.push((update_key(group[n - 1].0), binary(&merged)));
                deletes.extend(
                    group[..n - 1].iter().map(|(seq, _)| update_key(*seq)),
                );
            }
        }
        rest = next;
    }
    let from = log.unpacked_from();
    transaction(storage, move |tx| {
        async move {
            let mut meta =
                tx_meta(&tx).await?.ok_or("Missing Yjs update log")?;
            if meta.unpacked_from() != from || meta.next_seq <= through {
                return Err("Yjs log changed during compaction".into());
            }
            // Even incompressible rows have now been considered. Rejoining
            // must not reschedule an alarm for this same prefix forever.
            meta.packed_through = Some(through);
            writes.push((PACKED_THROUGH.into(), to_js(&through)?));
            tx_batch(&tx, writes).await?;
            tx_delete(&tx, deletes).await?;
            Ok(meta)
        }
        .boxed_local()
    })
    .await
}

/// Limit both total work and live memory. A storage await yields to the
/// runtime clock, but a long synchronous merge need not advance it.
pub async fn compact_relay(storage: &Storage) -> Result<u64> {
    let Some(mut log) = read_meta(storage).await? else {
        return Ok(0);
    };
    let mut left = ROWS_PER_ALARM;
    let started = now();
    for _ in 0..BATCHES_PER_ALARM {
        if log.waiting() == 0 || left == 0 || now() - started >= 3000 {
            break;
        }
        let rows = batch(storage, &log, left).await?;
        let through = rows.last().ok_or("Empty Yjs compaction batch")?.0;
        left -= rows.len();
        log = fold_batch(storage, &log, &rows, through).await?;
    }
    Ok(log.waiting())
}

async fn fold_batch(
    storage: &Storage,
    log: &UpdateMeta,
    rows: &[Row],
    through: u64,
) -> Result<UpdateMeta> {
    let size: usize = rows.iter().map(|(_, b)| b.len()).sum();
    if log.packed_through.is_none() {
        let snap = storage.get::<SnapshotMeta>(SNAP_META).await?;
        if snap.as_ref().map_or(1, |m| m.seq + 1) != log.oldest_seq {
            return Err("Inconsistent Yjs snapshot cursor".into());
        }
        let remaining = MAX_BYTES.saturating_sub(size);
        if snap.as_ref().is_none_or(|s| s.byte_length <= remaining) {
            let base = read_snapshot(storage, snap.as_ref()).await?;
            if base.len() <= remaining {
                if let Some(bytes) = merge(&base, rows, MAX_BYTES) {
                    return Document::write_snapshot(
                        storage,
                        through,
                        bytes,
                        Some(log.oldest_seq),
                    )
                    .await;
                }
            }
        }
    }
    pack(storage, log, rows, through).await
}
