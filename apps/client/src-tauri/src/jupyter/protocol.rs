//! A small, token-authenticated Jupyter Server client. Neither a server URL
//! nor a kernel path comes from the document or the WebView.
use super::Error;
use futures_util::{SinkExt, StreamExt};
use library_notebook::Execution;
use reqwest::{
    header::{HeaderValue, AUTHORIZATION},
    Client, Response, StatusCode,
};
use serde_json::{json, Value};
use std::{net::Ipv4Addr, time::Duration};
use tokio::net::TcpStream;
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{
        client::IntoClientRequest, protocol::WebSocketConfig, Message,
    },
};
use uuid::Uuid;

const MAX_FRAME: usize = 8 * 1024 * 1024;
pub(super) struct Server {
    port: u16,
    auth: HeaderValue,
    client: Client,
}

impl Server {
    pub fn new(port: u16, token: &str) -> Result<Self, Error> {
        if port == 0
            || token.is_empty()
            || token.len() > 4096
            || !token.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(Error::Auth);
        }
        let mut auth = HeaderValue::from_str(&format!("token {token}"))
            .map_err(|_| Error::Auth)?;
        auth.set_sensitive(true);
        // Tauri's updater enables reqwest/rustls-no-provider. Building
        // even a loopback HTTP client before the first update check
        // needs the same provider the updater would otherwise install.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ =
                rustls::crypto::ring::default_provider().install_default();
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| Error::Unavailable)?;
        Ok(Self { port, auth, client })
    }

    fn api(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}/api/{path}", self.port)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub async fn identify(
        &self,
        expected: Option<&str>,
    ) -> Result<(), Error> {
        let response = self
            .client
            .get(format!("http://127.0.0.1:{}/api", self.port))
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        let info = read_json(response, StatusCode::OK).await?;
        let version = info["version"].as_str().ok_or(Error::Unavailable)?;
        if version.is_empty() || expected.is_some_and(|v| v != version) {
            return Err(Error::Unavailable);
        }
        Ok(())
    }

    // Called only by the owner of a running local child process.
    pub async fn stop_server(&self) {
        let _ = self
            .client
            .post(self.api("shutdown"))
            .header(AUTHORIZATION, &self.auth)
            .timeout(Duration::from_secs(2))
            .send()
            .await;
    }

    pub async fn verify(&self) -> Result<(), Error> {
        let response = self
            .client
            .get(self.api("kernelspecs"))
            .header(AUTHORIZATION, &self.auth)
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        let specs = read_json(response, StatusCode::OK).await?;
        if specs["kernelspecs"]["python3"]["spec"]["language"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case("python"))
        {
            Ok(())
        } else {
            Err(Error::NoPython)
        }
    }

    pub async fn start(&self) -> Result<Uuid, Error> {
        let response = self
            .client
            .post(self.api("kernels"))
            .header(AUTHORIZATION, &self.auth)
            .json(&json!({"name": "python3"}))
            .send()
            .await
            .map_err(|_| Error::Unavailable)?;
        let kernel = read_json(response, StatusCode::CREATED).await?;
        kernel["id"]
            .as_str()
            .and_then(|id| id.parse().ok())
            .ok_or(Error::Unavailable)
    }

    pub async fn shutdown(&self, kernel: Uuid) {
        // Only IDs returned by our own POST /kernels can reach this method.
        let _ = self
            .client
            .delete(self.api(&format!("kernels/{kernel}")))
            .header(AUTHORIZATION, &self.auth)
            .timeout(Duration::from_secs(3))
            .send()
            .await;
    }

    pub async fn execute(
        &self,
        kernel: Uuid,
        code: &str,
    ) -> Result<Execution, Error> {
        let session = Uuid::new_v4().to_string();
        let msg_id = Uuid::new_v4().to_string();
        let mut request = format!(
            "ws://127.0.0.1:{}/api/kernels/{kernel}/channels?session_id={session}",
            self.port
        ).into_client_request().map_err(|_| Error::Unavailable)?;
        request
            .headers_mut()
            .insert(AUTHORIZATION, self.auth.clone());
        // Use an explicit loopback socket. The raw handshake never follows
        // a redirect or consults DNS, browser cookies or system proxies.
        let tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port))
            .await
            .map_err(|_| Error::Unavailable)?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_FRAME))
            .max_frame_size(Some(MAX_FRAME));
        let (mut ws, _) =
            client_async_with_config(request, tcp, Some(config))
                .await
                .map_err(|_| Error::Unavailable)?;
        let message = json!({
            "header": {
                "msg_id": msg_id,
                "msg_type": "execute_request",
                "session": session,
                "username": "library",
                "date": chrono::Utc::now().to_rfc3339(),
                "version": "5.3"
            },
            "parent_header": {}, "metadata": {}, "channel": "shell",
            "content": {
                "code": code, "silent": false, "store_history": false,
                "user_expressions": {}, "allow_stdin": false,
                "stop_on_error": true
            }
        });
        ws.send(Message::Text(message.to_string().into()))
            .await
            .map_err(|_| Error::Unavailable)?;
        let mut result = Execution::default();
        while let Some(frame) = ws.next().await {
            match frame.map_err(|_| Error::Unavailable)? {
                Message::Text(text) => {
                    let msg = serde_json::from_str(&text)
                        .map_err(|_| Error::Unavailable)?;
                    if result.accept(&msg_id, &msg) {
                        let _ = ws.close(None).await;
                        return Ok(result);
                    }
                }
                Message::Close(_) => break,
                // Widget buffers are not executable or renderable output.
                _ => {}
            }
        }
        Err(Error::Unavailable)
    }
}

async fn read_json(
    mut response: Response,
    status: StatusCode,
) -> Result<Value, Error> {
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err(Error::Auth)
        }
        actual if actual != status => return Err(Error::Unavailable),
        _ => {}
    }
    let mut bytes = Vec::new();
    while let Some(chunk) =
        response.chunk().await.map_err(|_| Error::Unavailable)?
    {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err(Error::Unavailable);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| Error::Unavailable)
}
