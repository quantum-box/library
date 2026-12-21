//! Desktop preview. Only the opt-in flag persists. Each WebView owns its
//! connection and each open document gets a fresh, Library-owned kernel.
mod discovery;
mod managed;
mod protocol;
#[cfg(test)]
mod tests;

use futures_util::future::join_all;
use library_notebook::Execution;
use managed::{Local, Managed};
use protocol::Server;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager, State, Webview};
use tokio::time::timeout;
use tokio_util::{sync::CancellationToken, task::TaskTracker};
use uuid::Uuid;

// A first plot can spend several minutes indexing system fonts. Keep a
// finite bound, with cancellation available throughout the first import.
const EXECUTION_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Request {
    Enabled,
    SetEnabled {
        enabled: bool,
    },
    AutoConnect {
        #[serde(default)]
        download: bool,
    },
    Connect {
        port: u16,
        token: String,
    },
    Disconnect,
    Execute {
        connection: String,
        document: String,
        code: String,
    },
    Release {
        connection: String,
        document: String,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Response {
    Enabled(bool),
    Connected(Connected),
    Executed(Execution),
    Done,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Detected,
    Managed,
    Manual,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Connected {
    id: String,
    port: u16,
    source: Source,
}

// Never propagate raw HTTP/WebSocket errors, headers or response bodies.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Disabled,
    Preference,
    Unavailable,
    Auth,
    NoPython,
    Missing,
    SetupRequired,
    Launch,
    Disconnected,
    InvalidCode,
    Busy,
    Stopped,
    Timeout,
}

struct Document {
    server: Arc<Server>,
    kernel: tokio::sync::Mutex<Option<Uuid>>,
    closed: CancellationToken,
}

impl Document {
    fn new(server: Arc<Server>) -> Self {
        Self {
            server,
            kernel: Default::default(),
            closed: CancellationToken::new(),
        }
    }

    async fn execute(&self, code: &str) -> Result<Execution, Error> {
        let mut kernel = self.kernel.try_lock().map_err(|_| Error::Busy)?;
        if self.closed.is_cancelled() {
            return Err(Error::Stopped);
        }
        let id = match *kernel {
            Some(id) => id,
            None => {
                // Finish the POST even on cancellation so close() can DELETE
                // the new kernel. Never send code after cancellation.
                let id = self.server.start().await?;
                *kernel = Some(id);
                id
            }
        };
        let result = tokio::select! {
            biased;
            _ = self.closed.cancelled() => return Err(Error::Stopped),
            result = timeout(EXECUTION_TIMEOUT, self.server.execute(id, code)) =>
                result.unwrap_or(Err(Error::Timeout)),
        };
        if result.is_err() {
            // The request may already have executed. Do not retry it.
            *kernel = None;
            self.server.shutdown(id).await;
        }
        result
    }

    async fn close(&self) {
        self.closed.cancel();
        if let Some(id) = self.kernel.lock().await.take() {
            self.server.shutdown(id).await;
        }
    }
}

struct Connection {
    id: String,
    server: Arc<Server>,
    documents: HashMap<String, Arc<Document>>,
}

#[derive(Default)]
struct Registry {
    enabled: bool,
    tabs: HashMap<String, Connection>,
    pending: HashMap<String, CancellationToken>,
    managed: Option<Managed>,
}

impl Registry {
    fn connection(
        &mut self,
        tab: &str,
        id: &str,
    ) -> Result<&mut Connection, Error> {
        if !self.enabled {
            return Err(Error::Disabled);
        }
        self.tabs
            .get_mut(tab)
            .filter(|c| c.id == id)
            .ok_or(Error::Disconnected)
    }

    fn unused_server(&mut self) -> Option<Managed> {
        let managed = self.managed.as_ref()?;
        if !self.pending.is_empty()
            || self
                .tabs
                .values()
                .any(|c| Arc::ptr_eq(&c.server, &managed.server))
        {
            return None;
        }
        self.managed.take()
    }

    fn remove_tab(&mut self, tab: &str) -> Cleanup {
        if let Some(cancel) = self.pending.remove(tab) {
            cancel.cancel();
        }
        let docs = self
            .tabs
            .remove(tab)
            .map(|c| c.documents.into_values().collect())
            .unwrap_or_default();
        Cleanup {
            docs,
            server: self.unused_server(),
        }
    }

    fn drain(&mut self) -> Cleanup {
        for (_, cancel) in self.pending.drain() {
            cancel.cancel();
        }
        let docs = self
            .tabs
            .drain()
            .flat_map(|(_, c)| c.documents.into_values())
            .collect();
        Cleanup {
            docs,
            server: self.managed.take(),
        }
    }
}

#[derive(Default)]
struct Cleanup {
    docs: Vec<Arc<Document>>,
    server: Option<Managed>,
}

impl Cleanup {
    fn is_empty(&self) -> bool {
        self.docs.is_empty() && self.server.is_none()
    }

    async fn finish(self) {
        join_all(self.docs.iter().map(|doc| doc.close())).await;
        if let Some(server) = self.server {
            server.stop().await;
        }
    }
}

pub struct JupyterState {
    flag: PathBuf,
    local: Local,
    startup: tokio::sync::Mutex<()>,
    tasks: TaskTracker,
    registry: Mutex<Registry>,
}

impl JupyterState {
    pub fn new(config: PathBuf) -> Self {
        let flag = config.join("jupyter-preview.enabled");
        let enabled = fs::read_to_string(&flag).is_ok_and(|v| v == "true");
        Self {
            flag,
            local: Local::new(config.join("jupyter")),
            startup: Default::default(),
            tasks: TaskTracker::new(),
            registry: Mutex::new(Registry {
                enabled,
                ..Default::default()
            }),
        }
    }

    fn set_enabled(&self, enabled: bool) -> Result<Cleanup, Error> {
        let mut registry = self.registry.lock().unwrap();
        if self.tasks.is_closed() {
            return Err(Error::Stopped);
        }
        fs::create_dir_all(self.flag.parent().unwrap())
            .map_err(|_| Error::Preference)?;
        fs::write(&self.flag, enabled.to_string())
            .map_err(|_| Error::Preference)?;
        registry.enabled = enabled;
        Ok(if enabled {
            Cleanup::default()
        } else {
            registry.drain()
        })
    }

    fn remove_tab(&self, tab: &str) -> Cleanup {
        self.registry.lock().unwrap().remove_tab(tab)
    }

    pub fn close_tab(&self, tab: &str) {
        let cleanup = self.remove_tab(tab);
        if !cleanup.is_empty() {
            tauri::async_runtime::spawn(
                self.tasks.track_future(cleanup.finish()),
            );
        }
    }

    pub async fn shutdown(&self) {
        let cleanup = {
            let mut registry = self.registry.lock().unwrap();
            self.tasks.close();
            // Keep the saved preference, but reject further launches.
            registry.enabled = false;
            registry.drain()
        };
        // A cancelled startup or a recently closed tab may still own a
        // child. Give those tasks time to drop it before Tauri exits.
        let _ = timeout(Duration::from_secs(7), async {
            tokio::join!(cleanup.finish(), self.tasks.wait());
        })
        .await;
    }

    async fn resolve(
        &self,
        request: Request,
    ) -> Result<(Arc<Server>, Source, Option<Managed>), Error> {
        if let Request::Connect { port, token } = request {
            let server = Server::new(port, &token)?;
            server.verify().await?;
            return Ok((Arc::new(server), Source::Manual, None));
        }
        let Request::AutoConnect { download } = request else {
            unreachable!()
        };
        {
            let mut registry = self.registry.lock().unwrap();
            if let Some(managed) = registry.managed.as_mut() {
                if managed.running() {
                    return Ok((
                        managed.server.clone(),
                        Source::Managed,
                        None,
                    ));
                }
                registry.managed = None;
            }
        }
        if let Ok(server) = discovery::discover(&self.local.dirs).await {
            return Ok((Arc::new(server), Source::Detected, None));
        }
        let managed = self.local.launch(download).await?;
        Ok((managed.server.clone(), Source::Managed, Some(managed)))
    }

    async fn connect(
        &self,
        tab: &str,
        request: Request,
    ) -> Result<Connected, Error> {
        let cancel = CancellationToken::new();
        {
            let mut registry = self.registry.lock().unwrap();
            if !registry.enabled {
                return Err(Error::Disabled);
            }
            if registry.tabs.contains_key(tab)
                || registry.pending.contains_key(tab)
            {
                return Err(Error::Busy);
            }
            registry.pending.insert(tab.to_owned(), cancel.clone());
        }
        // Keep the startup lock through registration so concurrent WebViews
        // never launch duplicate servers. Closing a tab cancels queued starts.
        let _guard = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Error::Stopped),
            guard = self.startup.lock() => guard,
        };
        let resolved = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Error::Stopped),
            result = self.resolve(request) => result,
        };
        let (result, unused) = {
            let mut registry = self.registry.lock().unwrap();
            if cancel.is_cancelled() || !registry.enabled {
                return Err(Error::Stopped);
            }
            registry.pending.remove(tab);
            let result = resolved.map(|(server, source, managed)| {
                if managed.is_some() {
                    registry.managed = managed;
                }
                let id = Uuid::new_v4().to_string();
                let port = server.port();
                registry.tabs.insert(
                    tab.to_owned(),
                    Connection {
                        id: id.clone(),
                        server,
                        documents: HashMap::new(),
                    },
                );
                Connected { id, port, source }
            });
            (result, registry.unused_server())
        };
        if let Some(server) = unused {
            server.stop().await;
        }
        result
    }

    async fn handle(
        &self,
        tab: &str,
        request: Request,
    ) -> Result<Response, Error> {
        let _task = self.tasks.token();
        match request {
            Request::Enabled => {
                Ok(Response::Enabled(self.registry.lock().unwrap().enabled))
            }
            Request::SetEnabled { enabled } => {
                self.set_enabled(enabled)?.finish().await;
                // A different tab may have toggled the flag while waiting
                // for Jupyter to shut down the previous kernels.
                Ok(Response::Enabled(self.registry.lock().unwrap().enabled))
            }
            Request::Connect { .. } | Request::AutoConnect { .. } => {
                self.connect(tab, request).await.map(Response::Connected)
            }
            Request::Disconnect => {
                self.remove_tab(tab).finish().await;
                Ok(Response::Done)
            }
            Request::Execute {
                connection,
                document,
                code,
            } => {
                if code.trim().is_empty() || code.len() > 256 * 1024 {
                    return Err(Error::InvalidCode);
                }
                let doc = {
                    let mut registry = self.registry.lock().unwrap();
                    let tab = registry.connection(tab, &connection)?;
                    tab.documents
                        .entry(document)
                        .or_insert_with(|| {
                            Arc::new(Document::new(tab.server.clone()))
                        })
                        .clone()
                };
                doc.execute(&code).await.map(Response::Executed)
            }
            Request::Release {
                connection,
                document,
            } => {
                let doc = self
                    .registry
                    .lock()
                    .unwrap()
                    .connection(tab, &connection)?
                    .documents
                    .remove(&document);
                if let Some(doc) = doc {
                    doc.close().await;
                }
                Ok(Response::Done)
            }
        }
    }
}

#[tauri::command]
pub async fn local_jupyter(
    webview: Webview,
    state: State<'_, JupyterState>,
    request: Request,
) -> Result<Response, Error> {
    let notify = matches!(request, Request::SetEnabled { .. });
    let result = state.handle(webview.label(), request).await?;
    if notify {
        let enabled = state.registry.lock().unwrap().enabled;
        let _ = webview
            .app_handle()
            .emit("jupyter-preview-changed", enabled);
    }
    Ok(result)
}
