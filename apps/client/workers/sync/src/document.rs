//! Yjs v1 wire compatibility and bounded, restartable snapshot compaction.
use crate::{model::MAX_UPDATE, storage::*};
use futures::FutureExt;
use library_worker_common::now;
use serde::{Deserialize, Serialize};
use wasm_bindgen::JsValue;
use worker::*;
use yrs::{
    updates::decoder::Decode, Doc, ReadTxn, StateVector, Transact, Update,
};

mod relay_log;
pub use relay_log::{compact_relay, replay};

const SNAPSHOT: &str = "yjs:snapshot:bytes";
const SNAP_META: &str = "yjs:snapshot:meta";
const UPDATE_META: &str = "yjs:update:meta";
const CHUNK: usize = 96 * 1024;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotMeta {
    seq: u64,
    byte_length: usize,
    updated_at: String,
    #[serde(default)]
    chunks: usize,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMeta {
    next_seq: u64,
    oldest_seq: u64,
    // Loaded separately by the records relay. Preserve the two-field
    // on-disk format even when an older worker appends to a packed log.
    #[serde(skip)]
    packed_through: Option<u64>,
}
impl UpdateMeta {
    fn empty(next_seq: u64) -> Self {
        Self {
            oldest_seq: next_seq,
            next_seq,
            packed_through: None,
        }
    }

    fn unpacked_from(&self) -> u64 {
        self.packed_through
            .map_or(self.oldest_seq, |seq| seq.saturating_add(1))
    }

    fn waiting(&self) -> u64 {
        self.next_seq.saturating_sub(self.unpacked_from())
    }
}
fn update_key(seq: u64) -> String {
    format!("yjs:update:{seq:012}")
}
fn chunk_key(index: usize) -> String {
    format!("yjs:snapshot:chunk:{index:06}")
}
fn apply(doc: &Doc, bytes: &[u8]) -> Result<()> {
    let update = Update::decode_v1(bytes)
        .map_err(|_| Error::RustError("Invalid Yjs update".into()))?;
    doc.transact_mut()
        .apply_update(update)
        .map_err(|_| Error::RustError("Invalid Yjs update".into()))
}
/// Yjs v1 encoding of an empty document: what a room with nothing stored
/// sends a joining client.
pub const EMPTY_UPDATE: [u8; 2] = [0, 0];

async fn read_snapshot(
    storage: &Storage,
    meta: Option<&SnapshotMeta>,
) -> Result<Vec<u8>> {
    let mut snapshot = Vec::new();
    if let Some(meta) = meta.filter(|m| m.chunks > 0) {
        for index in 0..meta.chunks {
            let Some(raw) = get_raw(storage, &chunk_key(index)).await?
            else {
                return Err("Missing Yjs snapshot chunk".into());
            };
            snapshot.extend(bytes(&raw)?);
        }
    } else if let Some(raw) = get_raw(storage, SNAPSHOT).await? {
        snapshot = bytes(&raw)?;
    }
    if meta.is_some_and(|m| m.byte_length != snapshot.len()) {
        return Err("Invalid Yjs snapshot size".into());
    }
    Ok(snapshot)
}

enum RoomKind {
    Relay,
    Live,
}

async fn log_update(
    storage: &Storage,
    kind: RoomKind,
    update: &[u8],
    extra: Vec<(String, JsValue)>,
    delete: Vec<String>,
) -> Result<(UpdateMeta, u64)> {
    let data = binary(update);
    transaction(storage, move |tx| {
        async move {
            let mut meta = match kind {
                RoomKind::Relay => relay_log::tx_meta(&tx).await?,
                RoomKind::Live => tx_get(&tx, UPDATE_META).await?,
            }
            .unwrap_or_else(|| UpdateMeta::empty(1));
            let seq = meta.next_seq;
            meta.next_seq =
                seq.checked_add(1).ok_or("Yjs sequence limit reached")?;
            meta.oldest_seq = meta.oldest_seq.min(seq);
            let mut rows = extra;
            rows.push((update_key(seq), data));
            rows.push((UPDATE_META.into(), to_js(&meta)?));
            tx_batch(&tx, rows).await?;
            tx_delete(&tx, delete).await?;
            Ok((meta, seq))
        }
        .boxed_local()
    })
    .await
}

/// Whether a client that holds everything up to `after` can be sent only what
/// was logged since. Not once a compaction has folded anything after that
/// point into the snapshot: those rows are gone from the log. Not for a point
/// the room never reached either -- a room purged and started again counts
/// its sequence from 1 again, and the epoch check upstream may not catch a
/// client that never saw the new epoch.
pub fn resumes(after: u64, snapshot_seq: u64, next_seq: u64) -> bool {
    after >= snapshot_seq && after < next_seq
}

const EPOCH: &str = "yjs:room:epoch";

/// The room's identity across purges: `purge` deletes every key, this one
/// included, so a cursor from before it no longer matches. Made on first use.
pub async fn epoch(storage: &Storage) -> Result<String> {
    if let Some(epoch) = storage.get::<String>(EPOCH).await? {
        return Ok(epoch);
    }
    let epoch = library_worker_common::random_id(12)?;
    storage.put(EPOCH, &epoch).await?;
    Ok(epoch)
}

/// Log an update without building the document: validated on its own and
/// stored, for the next compaction to fold in. Returns how many logged
/// updates now wait for that compaction, or `None` for an invalid update.
pub async fn append_logged(
    storage: &Storage,
    update: &[u8],
) -> Result<Option<u64>> {
    if !valid_update(update) {
        return Ok(None);
    }
    let (meta, _) =
        log_update(storage, RoomKind::Relay, update, vec![], vec![])
            .await?;
    Ok(Some(meta.waiting()))
}

pub fn valid_update(bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes.len() <= MAX_UPDATE
        && apply(&Doc::with_client_id(1), bytes).is_ok()
}
#[derive(Default)]
pub struct Document {
    doc: Option<Doc>,
    pub behind: bool,
}
impl Document {
    pub fn snapshot(&self) -> Vec<u8> {
        self.doc
            .as_ref()
            .expect("hydrated document")
            .transact()
            .encode_state_as_update_v1(&StateVector::default())
    }
    pub async fn advance(&mut self, storage: &Storage) -> Result<bool> {
        if self.doc.is_some() && !self.behind {
            return Ok(false);
        }
        if self.doc.is_none() {
            // This relay never authors CRDT structures; a fixed local client ID
            // avoids platform randomness without changing incoming client IDs.
            let doc = Doc::with_client_id(1);
            let meta: Option<SnapshotMeta> = storage.get(SNAP_META).await?;
            let snapshot = read_snapshot(storage, meta.as_ref()).await?;
            if !snapshot.is_empty() {
                apply(&doc, &snapshot)?;
            }
            self.doc = Some(doc);
        }
        match self.catch_up(storage).await {
            Ok(changed) => Ok(changed),
            Err(e) => {
                self.doc = None;
                Err(e)
            }
        }
    }
    async fn catch_up(&mut self, storage: &Storage) -> Result<bool> {
        let started = now();
        let seq = storage
            .get::<SnapshotMeta>(SNAP_META)
            .await?
            .map_or(0, |m| m.seq);
        let mut meta = storage
            .get::<UpdateMeta>(UPDATE_META)
            .await?
            .unwrap_or_else(|| UpdateMeta::empty(seq + 1));
        let mut cursor = meta.oldest_seq;
        let mut batches = 0;
        let mut changed = false;
        self.behind = false;
        while cursor < meta.next_seq {
            let start = update_key(cursor);
            let end = update_key(meta.next_seq);
            let rows = entries(
                storage
                    .list_with_options(
                        ListOptions::new()
                            .start(&start)
                            .end(&end)
                            .limit(64),
                    )
                    .await?,
            )?;
            if rows.is_empty() {
                return Err("Missing Yjs update log".into());
            }
            let mut through = cursor - 1;
            for (key, raw) in rows {
                let Some(seq) = key
                    .strip_prefix("yjs:update:")
                    .and_then(|s| s.parse::<u64>().ok())
                else {
                    continue;
                };
                if seq >= meta.next_seq {
                    continue;
                }
                // Match legacy behavior for individual malformed update rows.
                if bytes(&raw)
                    .and_then(|b| {
                        apply(self.doc.as_ref().expect("hydrated"), &b)
                    })
                    .is_ok()
                {
                    changed = true;
                } else {
                    console_warn!("{{\"event\":\"corrupt_yjs_update\",\"sequence\":{}}}", seq);
                }
                through = through.max(seq);
            }
            if through < cursor {
                return Err("Invalid Yjs update log".into());
            }
            cursor = through + 1;
            batches += 1;
            // Bound CPU and row work even when the clock does not advance
            // during synchronous Wasm execution.
            let spent = now() - started >= 3000 || batches >= 8;
            if cursor >= meta.next_seq || spent || batches >= 8 {
                meta = self.compact(storage, through).await?;
                cursor = cursor.max(meta.oldest_seq);
                batches = 0;
            }
            if spent && cursor < meta.next_seq {
                self.behind = true;
                break;
            }
        }
        if self.behind {
            crate::tickets::schedule(storage, now() + 1000).await?;
        }
        Ok(changed)
    }
    pub async fn append(
        &mut self,
        storage: &Storage,
        update: &[u8],
        extra: Vec<(String, JsValue)>,
        delete: Vec<String>,
    ) -> Result<bool> {
        if !valid_update(update) {
            return Ok(false);
        }
        self.advance(storage).await?;
        apply(self.doc.as_ref().expect("hydrated"), update)?;
        let (meta, seq) = match log_update(
            storage,
            RoomKind::Live,
            update,
            extra,
            delete,
        )
        .await
        {
            Ok(v) => v,
            Err(e) => {
                self.doc = None;
                return Err(e);
            }
        };
        if !self.behind && meta.next_seq - meta.oldest_seq > 50 {
            self.compact(storage, seq).await?;
        }
        Ok(true)
    }
    async fn compact(
        &self,
        storage: &Storage,
        through: u64,
    ) -> Result<UpdateMeta> {
        Self::write_snapshot(storage, through, self.snapshot(), None).await
    }
    async fn write_snapshot(
        storage: &Storage,
        through: u64,
        snapshot: Vec<u8>,
        relay_from: Option<u64>,
    ) -> Result<UpdateMeta> {
        let chunk_count = snapshot.len().div_ceil(CHUNK);
        let meta = SnapshotMeta {
            seq: through,
            byte_length: snapshot.len(),
            updated_at: js_sys::Date::new_0().to_iso_string().into(),
            chunks: chunk_count,
        };
        transaction(storage, move |tx| {
            async move {
                let previous: Option<SnapshotMeta> =
                    tx_get(&tx, SNAP_META).await?;
                let mut updates = if relay_from.is_some() {
                    relay_log::tx_meta(&tx).await?
                } else {
                    tx_get(&tx, UPDATE_META).await?
                }
                .unwrap_or_else(|| UpdateMeta {
                    next_seq: through + 1,
                    ..UpdateMeta::empty(1)
                });
                // Concurrent appends are fine. Never replace a newer base
                // or delete rows that were not part of this relay batch.
                if relay_from.is_some_and(|from| {
                    updates.oldest_seq != from
                        || updates.packed_through.is_some()
                        || updates.next_seq <= through
                        || previous.as_ref().map_or(1, |p| p.seq + 1)
                            != from
                }) {
                    return Err("Yjs log changed during compaction".into());
                }
                let mut deleted = vec![SNAPSHOT.into()];
                for index in chunk_count..previous.map_or(0, |p| p.chunks) {
                    deleted.push(chunk_key(index));
                }
                for seq in updates.oldest_seq..=through {
                    deleted.push(update_key(seq));
                }
                updates.oldest_seq = through + 1;
                updates.next_seq = updates.next_seq.max(updates.oldest_seq);
                let mut rows: Vec<_> = snapshot
                    .chunks(CHUNK)
                    .enumerate()
                    .map(|(i, b)| (chunk_key(i), binary(b)))
                    .collect();
                rows.push((SNAP_META.into(), to_js(&meta)?));
                rows.push((UPDATE_META.into(), to_js(&updates)?));
                tx_batch(&tx, rows).await?;
                tx_delete(&tx, deleted).await?;
                Ok(updates)
            }
            .boxed_local()
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use yrs::{GetString, ReadTxn, Transact};

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// Ranges `missingUpdates` (apps/client/src/lib/yjs/initialSyncUpload.ts)
    /// cut from one client's history for a 120-byte limit: one starting inside
    /// a struct the room already holds part of, one cut through a string, and
    /// deletions on their own. The relay must take each, and together they
    /// must leave nothing pending.
    #[test]
    fn takes_one_clients_history_cut_into_ranges() {
        let base =
            hex("010107000401056e6f7465730b666972737420706172742000");
        let ranges = [
            "0101070b84070a6a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a61626364656600",
            "010107758407746a6768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a616200",
            "010207df018407de0158636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a6162636465666768696a2801016d016b01770576616c756500",
            "000107010203",
        ];
        let doc = Doc::with_client_id(1);
        apply(&doc, &base).unwrap();
        for range in ranges {
            let bytes = hex(range);
            assert!(valid_update(&bytes));
            apply(&doc, &bytes).unwrap();
        }
        let txn = doc.transact();
        assert!(!txn.has_missing_updates());
        let notes = txn.get_text("notes").unwrap();
        assert_eq!(notes.get_string(&txn), "fi part abcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij");
    }
}
