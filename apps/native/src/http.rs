//! Blocking HTTP on a worker thread, so screens can `.await` it.

use std::time::Duration;

pub struct Response {
    pub status: u16,
    pub body: String,
}

pub enum Body {
    None,
    Json(serde_json::Value),
    Form(Vec<(String, String)>),
}

pub async fn send(
    method: &'static str,
    url: String,
    headers: Vec<(&'static str, String)>,
    body: Body,
) -> Result<Response, String> {
    whisker::run_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(30))
            // OAuth responses carry codes and tokens; never follow them elsewhere.
            .redirects(0)
            .build();
        let mut request = agent.request(method, &url).set(
            "User-Agent",
            concat!("library-native/", env!("CARGO_PKG_VERSION")),
        );
        for (name, value) in &headers {
            request = request.set(name, value);
        }
        let result = match body {
            Body::None => request.call(),
            Body::Json(value) => request.send_json(value),
            Body::Form(pairs) => {
                let pairs: Vec<(&str, &str)> = pairs
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str()))
                    .collect();
                request.send_form(&pairs)
            }
        };
        match result {
            Ok(response) | Err(ureq::Error::Status(_, response)) => {
                let status = response.status();
                let body =
                    response.into_string().map_err(|e| e.to_string())?;
                Ok(Response { status, body })
            }
            Err(error) => Err(format!("通信できませんでした: {error}")),
        }
    })
    .await
}

pub async fn get_json<T: serde::de::DeserializeOwned>(
    url: String,
    headers: Vec<(&'static str, String)>,
) -> Result<T, String> {
    let response = send("GET", url.clone(), headers, Body::None).await?;
    parse(&url, response)
}

pub fn parse<T: serde::de::DeserializeOwned>(
    url: &str,
    response: Response,
) -> Result<T, String> {
    if !(200..300).contains(&response.status) {
        return Err(describe_status(response.status, &response.body));
    }
    serde_json::from_str(&response.body)
        .map_err(|e| format!("{url} の応答を読めませんでした: {e}"))
}

pub fn describe_status(status: u16, body: &str) -> String {
    match status {
        401 => {
            "ログインの有効期限が切れました。もう一度ログインしてください。"
                .into()
        }
        403 => "このページを見る権限がありません。".into(),
        404 => "見つかりませんでした。".into(),
        _ => {
            let snippet: String = body.chars().take(160).collect();
            format!("HTTP {status}: {snippet}")
        }
    }
}
