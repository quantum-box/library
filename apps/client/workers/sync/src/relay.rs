use crate::{document, maintenance, model::INTERNAL};
use futures::lock::Mutex;
use library_worker_common::{header, now};
use serde_json::{json, Value};
use std::{cell::Cell, rc::Rc};
use worker::*;

pub fn send(ws: &WebSocket, value: &Value) {
    let _ = ws.send_with_str(value.to_string());
}
pub fn broadcast(state: &State, value: &Value) {
    for ws in state.get_websockets() {
        send(&ws, value)
    }
}
pub fn binary(state: &State, update: &[u8], except: Option<&WebSocket>) {
    for ws in state.get_websockets() {
        if except != Some(&ws) {
            let _ = ws.send_with_bytes(update);
        }
    }
}
pub fn presence(state: &State, except: Option<&WebSocket>) {
    let sockets: Vec<_> = state
        .get_websockets()
        .into_iter()
        .filter(|s| except != Some(s))
        .collect();
    let frame = json!({"type":"presence","onlineCount":sockets.len()});
    for ws in sockets {
        send(&ws, &frame)
    }
}
pub fn text(state: &State, sender: &WebSocket, text: &str) {
    for ws in state.get_websockets() {
        if ws != *sender {
            let _ = ws.send_with_str(text);
        }
    }
}
/// `code` is one of the recoverable `CHECKPOINT_*` codes; `None` is terminal.
pub fn error_frame(
    message: &str,
    operation: Option<&str>,
    code: Option<&str>,
) -> Value {
    let mut frame = json!({"type":"live-error","message":message});
    if let Some(id) = operation {
        frame["operation_id"] = json!(id)
    }
    if let Some(code) = code {
        frame["code"] = json!(code)
    }
    frame
}
pub fn error(
    ws: &WebSocket,
    message: &str,
    operation: Option<&str>,
    code: Option<&str>,
) {
    send(ws, &error_frame(message, operation, code));
}

/// Where a client asks to resume: `since=<epoch>:<seq>`, honoured only for
/// this room's current epoch. Anything else joins from the snapshot.
fn resume_point(request: &Request, epoch: &str) -> Option<u64> {
    let url = request.url().ok()?;
    let since = url
        .query_pairs()
        .find(|(key, _)| key == "since")
        .map(|(_, value)| value.into_owned())?;
    parse_since(&since, epoch)
}

fn parse_since(since: &str, epoch: &str) -> Option<u64> {
    let (asked, seq) = since.rsplit_once(':')?;
    (asked == epoch).then(|| seq.parse().ok()).flatten()
}

/// Unprocessed updates a room lets build up before scheduling compaction.
const COMPACT_AFTER: u64 = 50;

/// A relay for a user's workspace Yjs state (records, views, presence).
///
/// Joins stream stored frames after the upgrade. Alarms merge bounded
/// batches in binary form. Neither operation materializes the whole room.
#[durable_object]
pub struct PhotonSyncRoom {
    state: Rc<State>,
    // Only one join or compaction can own large buffers in a given room.
    // Peers can still edit, receive updates, and leave while it runs.
    replay_lock: Rc<Mutex<()>>,
    reported_stream: Rc<Cell<bool>>,
}
impl PhotonSyncRoom {
    async fn compact_later(storage: &Storage, waiting: u64) -> Result<()> {
        if waiting > COMPACT_AFTER {
            crate::tickets::schedule(storage, now() + 1000).await?;
        }
        Ok(())
    }
}
impl DurableObject for PhotonSyncRoom {
    fn new(state: State, _env: Env) -> Self {
        Self {
            state: Rc::new(state),
            replay_lock: Rc::new(Mutex::new(())),
            reported_stream: Rc::new(Cell::new(false)),
        }
    }
    async fn fetch(&self, request: Request) -> Result<Response> {
        if header(&request, INTERNAL).as_deref() == Some("1") {
            match request.path().as_str() {
                maintenance::INSPECT => {
                    return Response::from_json(
                        &maintenance::inspect(&self.state).await?,
                    )
                }
                maintenance::PURGE => {
                    return Response::from_json(
                        &maintenance::purge(&self.state).await?,
                    )
                }
                _ => {}
            }
        }
        if !header(&request, "upgrade")
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
        {
            return Response::error("Expected WebSocket upgrade", 426);
        }
        // Accepted before the state is read: an update another client sends
        // while the reads are in flight is relayed to this socket too.
        // Otherwise it could be logged after the reads and relayed before
        // the accept, reaching this client by neither path. An update that
        // arrives both ways is applied twice, which Yjs ignores.
        let storage = self.state.storage();
        let epoch = document::epoch(&storage).await?;
        let after = resume_point(&request, &epoch);
        let snapshot_chunks = request
            .url()?
            .query_pairs()
            .any(|(k, v)| k == "snapshotChunks" && v == "1");
        let reported_stream = Rc::clone(&self.reported_stream);
        let pair = WebSocketPair::new()?;
        self.state.accept_web_socket(&pair.server);
        let state = Rc::clone(&self.state);
        let replay_lock = Rc::clone(&self.replay_lock);
        // Return the upgrade before replay. Otherwise workerd queues every
        // outgoing frame until the response, even with paged storage reads.
        self.state.wait_until(async move {
            let server = pair.server;
            let _guard = replay_lock.lock().await;
            if server.as_ref().ready_state() != web_sys::WebSocket::OPEN {
                return;
            }
            let replay = async {
                let stored =
                    document::replay(&storage, &server, after, snapshot_chunks).await?;
                Self::compact_later(&storage, stored.waiting).await?;
                // Only this frame, never a peer's edit or presence, tells
                // the client it may record a cursor and upload its delta.
                server.send_with_str(
                    json!({
                        "type": "synced",
                        "epoch": epoch,
                        "seq": stored.cursor,
                        "resumed": stored.resumed,
                    })
                    .to_string(),
                )?;
                // At most once per active room instance, without ticket,
                // cursor, sizes or room information.
                if stored.streamed_snapshot && !reported_stream.replace(true) {
                    console_log!("{{\"event\":\"sync_room_snapshot_streamed\"}}");
                }
                presence(&state, None);
                Ok::<_, Error>(())
            }
            .await;
            if replay.is_err()
                && server.as_ref().ready_state() == web_sys::WebSocket::OPEN
            {
                console_error!("{{\"event\":\"sync_room_replay_failed\",\"snapshotChunks\":{}}}", snapshot_chunks);
                // A proxy can delay the closing handshake. Let a client
                // discard the partial replay and back off immediately.
                send(&server, &json!({"type": "sync-error"}));
                let _ = server.close(Some(1011), Some("Room unavailable"));
            }
        });
        Response::from_websocket(pair.client)
    }
    async fn websocket_message(
        &self,
        sender: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> Result<()> {
        match message {
            WebSocketIncomingMessage::String(value) => {
                if serde_json::from_str::<Value>(&value)
                    .ok()
                    .is_some_and(|v| v["type"] == "awareness")
                {
                    text(&self.state, &sender, &value)
                }
            }
            WebSocketIncomingMessage::Binary(bytes) => {
                if let Some(waiting) =
                    document::append_logged(&self.state.storage(), &bytes)
                        .await?
                {
                    binary(&self.state, &bytes, Some(&sender));
                    Self::compact_later(&self.state.storage(), waiting)
                        .await?;
                }
            }
        }
        Ok(())
    }
    async fn websocket_close(
        &self,
        ws: WebSocket,
        code: usize,
        _reason: String,
        _clean: bool,
    ) -> Result<()> {
        // Some hibernating sockets still wait for the reciprocal Close.
        // Never send a reserved status (e.g. 1005 for an empty Close).
        if ws.as_ref().ready_state() == web_sys::WebSocket::CLOSING {
            let reply = match code {
                1000..=1003 | 1007..=1014 | 3000..=4999 => {
                    Some(code as u16)
                }
                _ => None,
            };
            let _ = ws.close::<&str>(reply, None);
        }
        presence(&self.state, Some(&ws));
        Ok(())
    }
    async fn websocket_error(
        &self,
        ws: WebSocket,
        _error: Error,
    ) -> Result<()> {
        presence(&self.state, Some(&ws));
        Ok(())
    }
    async fn alarm(&self) -> Result<Response> {
        let storage = self.state.storage();
        // Never wait behind a slow reader inside the alarm handler.
        let Some(_guard) = self.replay_lock.try_lock() else {
            crate::tickets::set_alarm_at(&storage, now() + 5000).await?;
            return Response::empty();
        };
        if document::compact_relay(&storage).await? > 0 {
            crate::tickets::schedule(&storage, now() + 1000).await?;
        }
        Response::empty()
    }
}

#[cfg(test)]
mod tests {
    use super::parse_since;
    use crate::document::resumes;

    #[test]
    fn resumes_only_from_this_rooms_epoch() {
        assert_eq!(parse_since("abc:42", "abc"), Some(42));
        assert_eq!(parse_since("old:42", "abc"), None);
        assert_eq!(parse_since("abc:x", "abc"), None);
        assert_eq!(parse_since("abc", "abc"), None);
    }

    #[test]
    fn resumes_only_while_the_log_still_holds_what_came_after() {
        // Snapshot through 10, log 11..=20 (next 21).
        assert!(resumes(10, 10, 21));
        assert!(resumes(15, 10, 21));
        assert!(resumes(20, 10, 21));
        // Compacted past the client's point: rows 6..=10 are gone.
        assert!(!resumes(5, 10, 21));
        // A point the room never reached: purged and counting again.
        assert!(!resumes(21, 10, 21));
        assert!(!resumes(99, 10, 21));
    }
}
