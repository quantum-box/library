//! Images embedded in record bodies.
//!
//! A rich text editor needs somewhere to put the picture that was just
//! dropped into it. Uploading writes the bytes to object storage under an
//! unguessable name and hands back a URL that is stable enough to live inside
//! a document: reading redirects to a freshly signed URL every time, so the
//! link in the body never expires the way a presigned URL would.
//!
//! In production the object store is Tachyon storage (`/v1/storage/*`).
//! New objects live in Library's tenant storage, partitioned by organization:
//! `{platform_tenant}/library/images/{org_tenant}/{id}`. Organizations may be
//! siblings of Library in the auth hierarchy, so their buckets cannot be
//! accessed with Library's service credential. Preview deployments set
//! `LIBRARY_TACHYON_IMAGE_PREFIX` to isolate both uploads and reads under
//! `{platform_tenant}/preview/library/images/{org_tenant}/{id}`. Requests use
//! the service account's own storage scope. Library authorizes repository writes before storing
//! bytes; the client cannot choose a storage tenant or key. Reads also try
//! the historical organization bucket for previously stored images.
//!
//! Reading is deliberately unauthenticated. The browser fetches an `<img>`
//! without the caller's bearer token, so the only credential an image URL can
//! carry is the URL itself — the 128 random bits in its name. Treat an image
//! URL as the capability it is: whoever holds it can read that one image.

use std::sync::Arc;

use axum::{
    extract::{Extension, Path as AxumPath, Query},
    http::{
        header::{CONTENT_TYPE, HOST},
        HeaderMap,
    },
    response::Redirect,
    Json,
};
use bytes::Bytes;
use hex::encode as hex_encode;
use persistence::Storage;
use serde::{Deserialize, Serialize};
use tachyon_sdk::auth::{CheckPolicyInput, MultiTenancyAction};
use url::Url;
use utoipa::{IntoParams, ToSchema};
use value_object::InMemoryFile;

use crate::app::LibraryApp;
use crate::handler::library_executor_extractor::LibraryExecutor;
use crate::usecase::{LibraryOrg, ViewRepoInputData};

/// Pictures pasted into a body are small. A larger upload is a sign the
/// caller meant to attach a file rather than embed one.
pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

/// A short screen recording for a guide (a minute of 1080p H.264) fits well
/// inside this; anything longer belongs on a video host.
pub const MAX_VIDEO_BYTES: usize = 50 * 1024 * 1024;

/// Captions are a few lines of text per minute of video.
pub const MAX_CAPTIONS_BYTES: usize = 1024 * 1024;

/// The largest body the upload route accepts; each format's own limit is
/// checked once the type is known.
pub const MAX_UPLOAD_BYTES: usize = MAX_VIDEO_BYTES;

/// How long a redirect target stays valid. Long enough for the browser to
/// follow it, short enough that a leaked storage URL stops working.
const IMAGE_URL_EXPIRES_SECS: u32 = 900;

/// How long the upload leg's presigned PUT stays valid. The API uploads the
/// bytes itself in the same request, so this only needs to survive one call.
const IMAGE_PUT_EXPIRES_SECS: u32 = 300;

/// Formats every browser renders in an `<img>`, minus SVG: SVG is a document
/// that can carry script, and these bytes are served straight from storage.
const ALLOWED_IMAGE_TYPES: &[(&str, &str)] = &[
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
    ("image/avif", "avif"),
];

/// Media a guide embeds besides pictures: a `<video>` and the WebVTT
/// captions its `<track>` reads. Accepted only on the REST upload, which a
/// person drives with a file; the MCP tool stays images-only.
const ALLOWED_MEDIA_TYPES: &[(&str, &str)] =
    &[("video/mp4", "mp4"), ("text/vtt", "vtt")];

fn max_bytes_for(extension: &str) -> usize {
    match extension {
        "mp4" => MAX_VIDEO_BYTES,
        "vtt" => MAX_CAPTIONS_BYTES,
        _ => MAX_IMAGE_BYTES,
    }
}

/// Where record body images live. One address — the organization's tenant id
/// plus the image's minted name — resolves the same object on either backing
/// store, so the handlers never know which one is behind them.
#[async_trait::async_trait]
pub trait ImageObjectStore: Send + Sync {
    async fn put(
        &self,
        org_tenant: &str,
        image_id: &str,
        content_type: &str,
        bytes: Bytes,
    ) -> errors::Result<()>;

    async fn presigned_get(
        &self,
        org_tenant: &str,
        image_id: &str,
    ) -> errors::Result<Url>;
}

/// Tachyon storage, spoken as the Library service account.
///
/// The flow is presign → PUT → confirm; reads request a fresh GET URL.
/// New requests act only in the Library tenant and do not delegate to an
/// organization. Organization ids partition the key inside Library's bucket.
pub struct TachyonImageStore {
    base_url: String,
    auth_token: String,
    /// The Library platform tenant the service account acts as.
    platform_tenant: String,
    key_prefix: String,
    http: reqwest::Client,
}

#[derive(Debug, Deserialize)]
struct StoragePresignResponse {
    url: String,
}

impl TachyonImageStore {
    pub fn new(
        base_url: String,
        auth_token: String,
        platform_tenant: String,
        key_prefix: String,
    ) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            auth_token,
            platform_tenant,
            key_prefix,
            http: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .expect("image storage HTTP client"),
        }
    }

    fn object_key(&self, org_tenant: &str, image_id: &str) -> String {
        format!(
            "{}/{}/{org_tenant}/{image_id}",
            self.platform_tenant,
            self.key_prefix.trim_matches('/')
        )
    }

    async fn storage_call<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        body: serde_json::Value,
    ) -> errors::Result<T> {
        let response = self
            .http
            .post(format!("{}{path}", self.base_url))
            .header("authorization", format!("Bearer {}", self.auth_token))
            .header("x-operator-id", &self.platform_tenant)
            .json(&body)
            .send()
            .await
            .map_err(|e| {
                errors::Error::http_request_error(format!(
                    "tachyon storage {path}: {e}"
                ))
            })?;

        let status = response.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Err(errors::Error::not_found("image"));
        }
        if !status.is_success() {
            // 403 here means the service account is missing a storage
            // grant; 402 means the platform tenant has no billing account.
            // Neither is the caller's fault, so both surface as a plain
            // upstream failure with the status for the log line.
            return Err(errors::Error::http_request_error(format!(
                "tachyon storage {path} returned {status}"
            )));
        }
        response.json::<T>().await.map_err(|e| {
            errors::Error::http_request_error(format!(
                "tachyon storage {path}: {e}"
            ))
        })
    }
}

#[async_trait::async_trait]
impl ImageObjectStore for TachyonImageStore {
    async fn put(
        &self,
        org_tenant: &str,
        image_id: &str,
        content_type: &str,
        bytes: Bytes,
    ) -> errors::Result<()> {
        let key = self.object_key(org_tenant, image_id);
        let presign: StoragePresignResponse = self
            .storage_call(
                "/v1/storage/presigned-url",
                serde_json::json!({
                    "key": key,
                    "method": "PUT",
                    "content_type": content_type,
                    "expires_in_secs": IMAGE_PUT_EXPIRES_SECS,
                }),
            )
            .await?;

        let response = self
            .http
            .put(&presign.url)
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(bytes)
            .send()
            .await
            .map_err(|e| {
                errors::Error::http_request_error(format!(
                    "image upload PUT: {e}"
                ))
            })?;
        if !response.status().is_success() {
            return Err(errors::Error::http_request_error(format!(
                "image upload PUT returned {}",
                response.status()
            )));
        }

        // Confirm verifies the object landed; without it a failed PUT
        // would still hand the caller a URL that 404s forever.
        let _: serde_json::Value = self
            .storage_call(
                "/v1/storage/confirm",
                serde_json::json!({
                    "storage_key": key,
                }),
            )
            .await?;
        Ok(())
    }

    async fn presigned_get(
        &self,
        org_tenant: &str,
        image_id: &str,
    ) -> errors::Result<Url> {
        let key = self.object_key(org_tenant, image_id);
        let presign: errors::Result<StoragePresignResponse> = self
            .storage_call(
                "/v1/storage/get-url",
                serde_json::json!({
                    "storage_key": key,
                    "expires_in_secs": IMAGE_URL_EXPIRES_SECS,
                }),
            )
            .await;
        let presign = match presign {
            Ok(presign) => presign,
            Err(errors::Error::NotFound { .. }) => {
                // Existing documents keep their stable Library URL. Only a
                // missing new object may fall back to the old bucket; auth
                // and upstream failures must never select another scope.
                self.storage_call::<StoragePresignResponse>(
                    "/v1/storage/get-url",
                    serde_json::json!({
                        "storage_key": format!(
                            "{org_tenant}/{}/{image_id}",
                            self.key_prefix.trim_matches('/')
                        ),
                        "expires_in_secs": IMAGE_URL_EXPIRES_SECS,
                        "tenant_id": org_tenant,
                    }),
                )
                .await?
            }
            Err(error) => return Err(error),
        };
        Url::parse(&presign.url).map_err(|e| {
            errors::Error::internal_server_error(format!(
                "tachyon storage returned an unparsable URL: {e}"
            ))
        })
    }
}

/// A plain bucket (MinIO in development), for environments without a
/// Tachyon account. Keys use the same per-tenant layout as Tachyon
/// storage, with the bucket standing in for the storage service.
pub struct BucketImageStore {
    storage: Arc<dyn Storage>,
    /// Signing goes through the endpoint clients can reach, which in local
    /// development is not the endpoint the API itself talks to.
    presign_storage: Arc<dyn Storage>,
    bucket: String,
}

impl BucketImageStore {
    pub fn new(
        storage: Arc<dyn Storage>,
        presign_storage: Arc<dyn Storage>,
        bucket: String,
    ) -> Self {
        Self {
            storage,
            presign_storage,
            bucket,
        }
    }

    fn object_path(org_tenant: &str, image_id: &str) -> String {
        format!("{org_tenant}/library/images/{image_id}")
    }
}

#[async_trait::async_trait]
impl ImageObjectStore for BucketImageStore {
    async fn put(
        &self,
        org_tenant: &str,
        image_id: &str,
        content_type: &str,
        bytes: Bytes,
    ) -> errors::Result<()> {
        let file = InMemoryFile::new(
            image_id.to_string(),
            Some(content_type.to_string()),
            bytes,
        )?;
        self.storage
            .put_object(
                &self.bucket,
                &Self::object_path(org_tenant, image_id),
                &file,
            )
            .await?;
        Ok(())
    }

    async fn presigned_get(
        &self,
        org_tenant: &str,
        image_id: &str,
    ) -> errors::Result<Url> {
        self.presign_storage
            .presigned_get(
                &self.bucket,
                &Self::object_path(org_tenant, image_id),
                IMAGE_URL_EXPIRES_SECS,
            )
            .await
    }
}

#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct UploadImageQuery {
    /// Original file name, used only to keep a recognisable extension.
    pub filename: Option<String>,
    /// For WebVTT captions: the id of the video they belong to. The captions
    /// are stored next to it under the same name with `.vtt`, so a player
    /// finds them by swapping the extension of the video URL.
    pub captions_for: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ImageResponse {
    /// Storage name of the image, unique within the repository.
    pub id: String,
    /// Absolute URL to embed in a document.
    pub url: String,
}

#[utoipa::path(
    post,
    path = "/v1beta/repos/{org}/{repo}/images",
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username"),
        UploadImageQuery,
    ),
    request_body(
        content = Vec<u8>,
        description = "Raw image bytes; the Content-Type header names the format",
        content_type = "image/png",
    ),
    responses(
        (status = 200, description = "Image stored", body = ImageResponse),
        (status = 400, description = "Empty body, oversized body, or unsupported image format"),
        (status = 403, description = "Caller may not write to the repository"),
        (status = 404, description = "Repository not found")
    )
)]
// One parameter per extractor is how axum handlers are written; the count
// says nothing about the work this one does.
#[allow(clippy::too_many_arguments)]
pub async fn upload_image(
    AxumPath((org, repo)): AxumPath<(String, String)>,
    Query(query): Query<UploadImageQuery>,
    Extension(library_app): Extension<Arc<LibraryApp>>,
    Extension(image_store): Extension<Arc<dyn ImageObjectStore>>,
    executor: LibraryExecutor,
    library_org: LibraryOrg,
    headers: HeaderMap,
    body: Bytes,
) -> errors::Result<Json<ImageResponse>> {
    let declared_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let id = store_image(StoreImageInput {
        library_app: &library_app,
        image_store: image_store.as_ref(),
        executor: &executor,
        library_org: &library_org,
        org: &org,
        repo: &repo,
        declared_type,
        filename: query.filename.as_deref(),
        captions_for: query.captions_for.as_deref(),
        allow_media: true,
        bytes: body,
    })
    .await?;

    let url = image_url(
        &api_base_url(&headers, std::env::var("LIBRARY_API_BASE_URL").ok()),
        &org,
        &repo,
        &id,
    );
    Ok(Json(ImageResponse { id, url }))
}

/// One image to store, from whichever transport carried it.
pub(crate) struct StoreImageInput<'a> {
    pub library_app: &'a LibraryApp,
    pub image_store: &'a dyn ImageObjectStore,
    pub executor: &'a LibraryExecutor,
    pub library_org: &'a LibraryOrg,
    pub org: &'a str,
    pub repo: &'a str,
    /// The content type the caller declared; may be empty.
    pub declared_type: &'a str,
    pub filename: Option<&'a str>,
    /// See [`UploadImageQuery::captions_for`].
    pub captions_for: Option<&'a str>,
    /// Whether video and captions are accepted besides pictures.
    pub allow_media: bool,
    pub bytes: Bytes,
}

/// Checks the caller may write to the repository, then stores the bytes
/// under a freshly minted name and returns it. REST uploads and the MCP
/// `upload_image` tool both go through here, so they cannot disagree on
/// size limits, accepted formats or who may upload.
pub(crate) async fn store_image(
    input: StoreImageInput<'_>,
) -> errors::Result<String> {
    let StoreImageInput {
        library_app,
        image_store,
        executor,
        library_org,
        org,
        repo,
        declared_type,
        filename,
        captions_for,
        allow_media,
        bytes,
    } = input;
    if bytes.is_empty() {
        return Err(errors::Error::bad_request("image body is empty"));
    }

    let (content_type, extension) =
        resolve_upload_type(declared_type, filename, allow_media)?;
    let max_bytes = max_bytes_for(extension);
    if bytes.len() > max_bytes {
        return Err(errors::Error::bad_request(format!(
            "{extension} file is larger than {max_bytes} bytes"
        )));
    }
    let captions_name = captions_name(extension, captions_for)?;

    // Existence and read access first, so a caller who cannot see the
    // repository learns nothing beyond "not found".
    let repo_output = library_app
        .view_repo
        .execute(&ViewRepoInputData {
            executor,
            multi_tenancy: library_org,
            organization_username: org.to_string(),
            repo_username: repo.to_string(),
        })
        .await?;
    let scope = crate::usecase::authorization_scope_for_org(
        library_org,
        repo_output.repo.organization_id(),
    )?;
    library_app
        .auth_app
        .check_policy(&CheckPolicyInput {
            executor,
            multi_tenancy: &scope,
            action: "library:UpdateRepo",
        })
        .await?;

    // The organization's tenant id, not its username, addresses the object:
    // usernames can be renamed, tenant ids cannot.
    let org_tenant = repo_output.repo.organization_id().to_string();

    let id = captions_name.unwrap_or_else(|| {
        format!("{}.{extension}", hex_encode(rand::random::<[u8; 16]>()))
    });
    image_store
        .put(&org_tenant, &id, content_type, bytes)
        .await?;
    Ok(id)
}

/// A file fetched from a public URL for `upload_media`.
pub(crate) struct FetchedMedia {
    /// The `Content-Type` the server answered with, if any.
    pub content_type: Option<String>,
    /// The last path segment of the URL, to infer the format from.
    pub filename: Option<String>,
    pub bytes: Bytes,
}

/// Downloads a file the caller named by URL, so an agent can store a video
/// without sending megabytes of base64 through a tool call.
///
/// The API runs inside a cloud network, so a caller-chosen URL must not
/// reach anything a stranger could not: only `https`, only a host name that
/// resolves to public addresses, the connection pinned to the address that
/// was checked, and no redirects (each hop would need the same check).
pub(crate) async fn fetch_media(
    source_url: &str,
) -> errors::Result<FetchedMedia> {
    let url = Url::parse(source_url).map_err(|e| {
        errors::Error::bad_request(format!("source_url is not a URL: {e}"))
    })?;
    if url.scheme() != "https" {
        return Err(errors::Error::bad_request(
            "source_url must use https",
        ));
    }
    let host = match url.host() {
        Some(url::Host::Domain(host)) => host.to_string(),
        _ => {
            return Err(errors::Error::bad_request(
                "source_url must name a host, not an address",
            ))
        }
    };
    let port = url.port_or_known_default().unwrap_or(443);
    let addresses: Vec<std::net::SocketAddr> =
        tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| {
                errors::Error::bad_request(format!(
                    "source_url host does not resolve: {e}"
                ))
            })?
            .collect();
    let Some(address) = addresses.first().copied() else {
        return Err(errors::Error::bad_request(
            "source_url host does not resolve",
        ));
    };
    if addresses.iter().any(|a| !is_public_address(a.ip())) {
        return Err(errors::Error::bad_request(
            "source_url must resolve to a public address",
        ));
    }

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .resolve(&host, address)
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| {
            errors::Error::internal_server_error(format!(
                "media fetch client: {e}"
            ))
        })?;
    let mut response =
        client.get(url.clone()).send().await.map_err(|e| {
            errors::Error::bad_request(format!(
                "could not fetch source_url: {e}"
            ))
        })?;
    if !response.status().is_success() {
        return Err(errors::Error::bad_request(format!(
            "source_url returned {}",
            response.status()
        )));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| {
        errors::Error::bad_request(format!(
            "could not read source_url: {e}"
        ))
    })? {
        if body.len() + chunk.len() > MAX_UPLOAD_BYTES {
            return Err(errors::Error::bad_request(format!(
                "source_url is larger than {MAX_UPLOAD_BYTES} bytes"
            )));
        }
        body.extend_from_slice(&chunk);
    }
    let filename = url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .filter(|name| !name.is_empty())
        .map(str::to_string);
    Ok(FetchedMedia {
        content_type,
        filename,
        bytes: body.into(),
    })
}

/// Whether an address is reachable from the public internet, so fetching it
/// cannot touch the API's own network.
fn is_public_address(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || a == 0
                || (a == 100 && (64..128).contains(&b)))
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_address(std::net::IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80)
        }
    }
}

/// The URL a document embeds for a stored image.
pub(crate) fn image_url(
    base: &str,
    org: &str,
    repo: &str,
    id: &str,
) -> String {
    format!("{base}/v1beta/repos/{org}/{repo}/images/{id}")
}

#[utoipa::path(
    get,
    path = "/v1beta/repos/{org}/{repo}/images/{image_id}",
    params(
        ("org" = String, Path, description = "Organization username"),
        ("repo" = String, Path, description = "Repository username"),
        ("image_id" = String, Path, description = "Image id returned by the upload")
    ),
    responses(
        (status = 307, description = "Redirect to the stored image"),
        (status = 400, description = "Malformed image id"),
        (status = 404, description = "Organization or image not found")
    )
)]
pub async fn view_image(
    AxumPath((_org, _repo, image_id)): AxumPath<(String, String, String)>,
    Extension(image_store): Extension<Arc<dyn ImageObjectStore>>,
    library_org: LibraryOrg,
) -> errors::Result<Redirect> {
    if !is_image_id(&image_id) {
        return Err(errors::Error::bad_request("malformed image id"));
    }

    // The extractor resolved the organization username in the path to its
    // tenant id; a URL naming an organization that does not exist stops
    // here rather than probing storage.
    let org_tenant = library_org
        .operator_id()
        .ok_or_else(|| errors::Error::not_found("organization"))?
        .to_string();

    let url = image_store.presigned_get(&org_tenant, &image_id).await?;
    Ok(Redirect::temporary(url.as_str()))
}

/// The origin this API is reached at, so the URL stored in a document works
/// from every client. The proxy headers are what a load balancer rewrites;
/// the environment variable wins because only it knows the public name when
/// the API sits behind something that does not forward them.
pub(crate) fn api_base_url(
    headers: &HeaderMap,
    configured: Option<String>,
) -> String {
    if let Some(configured) = configured {
        let trimmed = configured.trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(HOST))
        .and_then(|value| value.to_str().ok())
        .unwrap_or("localhost:50055");
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_else(|| {
            if host.starts_with("localhost")
                || host.starts_with("127.0.0.1")
            {
                "http"
            } else {
                "https"
            }
        });
    format!("{scheme}://{host}")
}

/// Where captions go: next to their video, under the video's name with
/// `.vtt`. Captions must name the video; nothing else may.
fn captions_name(
    extension: &str,
    captions_for: Option<&str>,
) -> errors::Result<Option<String>> {
    match (extension, captions_for) {
        ("vtt", Some(video_id)) => {
            let name = video_id
                .strip_suffix(".mp4")
                .filter(|_| is_image_id(video_id))
                .ok_or_else(|| {
                    errors::Error::bad_request(
                        "captions_for must name a video id",
                    )
                })?;
            Ok(Some(format!("{name}.vtt")))
        }
        ("vtt", None) => Err(errors::Error::bad_request(
            "captions need captions_for naming their video",
        )),
        (_, Some(_)) => Err(errors::Error::bad_request(
            "captions_for applies to WebVTT captions only",
        )),
        (_, None) => Ok(None),
    }
}

/// Like [`resolve_image_type`], and also accepts video and captions when
/// `allow_media` is set.
fn resolve_upload_type(
    declared_type: &str,
    filename: Option<&str>,
    allow_media: bool,
) -> errors::Result<(&'static str, &'static str)> {
    let mut allowed = ALLOWED_IMAGE_TYPES.to_vec();
    if allow_media {
        allowed.extend_from_slice(ALLOWED_MEDIA_TYPES);
    }
    resolve_type_from(&allowed, declared_type, filename)
}

/// Picks the stored content type and file extension, preferring what the
/// caller declared and falling back to the file name when a client sends
/// `application/octet-stream` for a picture it clearly named `.png`.
#[cfg(test)]
fn resolve_image_type(
    declared_type: &str,
    filename: Option<&str>,
) -> errors::Result<(&'static str, &'static str)> {
    resolve_type_from(ALLOWED_IMAGE_TYPES, declared_type, filename)
}

fn resolve_type_from(
    allowed: &[(&'static str, &'static str)],
    declared_type: &str,
    filename: Option<&str>,
) -> errors::Result<(&'static str, &'static str)> {
    let declared = declared_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if let Some(found) = allowed
        .iter()
        .find(|(content_type, _)| *content_type == declared)
    {
        return Ok(*found);
    }

    let extension = filename
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    let extension = if extension == "jpeg" {
        "jpg".to_string()
    } else {
        extension
    };
    if let Some(found) =
        allowed.iter().find(|(_, known)| *known == extension)
    {
        return Ok(*found);
    }

    Err(errors::Error::bad_request(format!(
        "unsupported image type: {}",
        if declared.is_empty() {
            "unknown"
        } else {
            &declared
        }
    )))
}

/// Whether an id is one this handler could have minted. Guards the object
/// path against `..` and anything else a caller might try to address.
fn is_image_id(image_id: &str) -> bool {
    let Some((name, extension)) = image_id.rsplit_once('.') else {
        return false;
    };
    name.len() == 32
        && name.chars().all(|c| c.is_ascii_hexdigit())
        && ALLOWED_IMAGE_TYPES
            .iter()
            .chain(ALLOWED_MEDIA_TYPES)
            .any(|(_, known)| *known == extension)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[test]
    fn declared_content_type_decides_the_extension() {
        assert_eq!(
            resolve_image_type("image/png", None).unwrap(),
            ("image/png", "png")
        );
        assert_eq!(
            resolve_image_type("image/jpeg; charset=binary", None).unwrap(),
            ("image/jpeg", "jpg")
        );
    }

    #[test]
    fn file_name_stands_in_for_an_unhelpful_content_type() {
        assert_eq!(
            resolve_image_type(
                "application/octet-stream",
                Some("holiday.JPEG")
            )
            .unwrap(),
            ("image/jpeg", "jpg")
        );
    }

    #[test]
    fn formats_that_are_not_pictures_are_refused() {
        assert!(
            resolve_image_type("image/svg+xml", Some("logo.svg")).is_err()
        );
        assert!(resolve_image_type("text/html", Some("page.html")).is_err());
        assert!(resolve_image_type("", None).is_err());
    }

    #[test]
    fn video_and_captions_are_accepted_only_where_media_is_allowed() {
        assert_eq!(
            resolve_upload_type("video/mp4", None, true).unwrap(),
            ("video/mp4", "mp4")
        );
        assert_eq!(
            resolve_upload_type(
                "application/octet-stream",
                Some("guide.vtt"),
                true
            )
            .unwrap(),
            ("text/vtt", "vtt")
        );
        assert!(resolve_upload_type("video/mp4", None, false).is_err());
        assert!(resolve_upload_type("video/quicktime", None, true).is_err());
    }

    #[test]
    fn each_format_has_its_own_size_limit() {
        assert_eq!(max_bytes_for("png"), MAX_IMAGE_BYTES);
        assert_eq!(max_bytes_for("mp4"), MAX_VIDEO_BYTES);
        assert_eq!(max_bytes_for("vtt"), MAX_CAPTIONS_BYTES);
    }

    #[test]
    fn captions_are_stored_next_to_their_video() {
        let name = hex_encode(rand::random::<[u8; 16]>());
        let video = format!("{name}.mp4");
        assert_eq!(
            captions_name("vtt", Some(&video)).unwrap(),
            Some(format!("{name}.vtt"))
        );
        assert!(is_image_id(&format!("{name}.vtt")));
        assert!(captions_name("vtt", None).is_err());
        assert!(captions_name("vtt", Some("../x.mp4")).is_err());
        assert!(captions_name("vtt", Some(&format!("{name}.png"))).is_err());
        assert!(captions_name("mp4", Some(&video)).is_err());
        assert_eq!(captions_name("mp4", None).unwrap(), None);
    }

    #[test]
    fn media_is_fetched_only_from_public_addresses() {
        for public in ["104.16.0.1", "2606:4700::1"] {
            assert!(is_public_address(public.parse().unwrap()), "{public}");
        }
        for internal in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(
                !is_public_address(internal.parse().unwrap()),
                "{internal}"
            );
        }
    }

    #[tokio::test]
    async fn media_urls_must_be_https_host_names() {
        assert!(fetch_media("http://example.com/a.mp4").await.is_err());
        assert!(fetch_media("https://127.0.0.1/a.mp4").await.is_err());
        assert!(fetch_media("https://[::1]/a.mp4").await.is_err());
        assert!(fetch_media("https://localhost/a.mp4").await.is_err());
        assert!(fetch_media("not a url").await.is_err());
    }

    #[test]
    fn only_minted_ids_address_an_object() {
        let id = format!("{}.png", hex_encode(rand::random::<[u8; 16]>()));
        assert!(is_image_id(&id));

        assert!(!is_image_id("../../secret.png"));
        assert!(!is_image_id("short.png"));
        assert!(!is_image_id(&format!(
            "{}.svg",
            hex_encode(rand::random::<[u8; 16]>())
        )));
        assert!(!is_image_id("0123456789abcdef0123456789abcdef"));
    }

    #[test]
    fn base_url_follows_the_proxy_headers() {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-proto", "https".parse().unwrap());
        headers
            .insert("x-forwarded-host", "api.example.com".parse().unwrap());
        assert_eq!(api_base_url(&headers, None), "https://api.example.com");
        assert_eq!(
            api_base_url(&headers, Some("https://library.example/".into())),
            "https://library.example"
        );

        let mut local = HeaderMap::new();
        local.insert(HOST, "localhost:50055".parse().unwrap());
        assert_eq!(api_base_url(&local, None), "http://localhost:50055");
    }

    /// What one storage-facing request looked like, captured by the stub.
    #[derive(Debug, Default)]
    struct SeenStorageCalls {
        presign: Option<(String, String, serde_json::Value)>,
        put: Option<(String, Vec<u8>)>,
        confirm: Option<serde_json::Value>,
        get_url: Option<(String, String, serde_json::Value)>,
    }

    fn auth_headers(headers: &HeaderMap) -> (String, String) {
        let header = |name: &str| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string()
        };
        (header("authorization"), header("x-operator-id"))
    }

    /// A stub tachyon-api serving the three storage calls the store makes,
    /// recording what reached it.
    async fn stub_tachyon(
        seen: Arc<Mutex<SeenStorageCalls>>,
    ) -> std::net::SocketAddr {
        let listener =
            tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let presign_seen = seen.clone();
        let put_seen = seen.clone();
        let confirm_seen = seen.clone();
        let get_seen = seen;
        let app = axum::Router::new()
            .route(
                "/v1/storage/presigned-url",
                axum::routing::post(
                    move |headers: HeaderMap,
                          Json(body): Json<serde_json::Value>| {
                        let (bearer, operator) = auth_headers(&headers);
                        presign_seen.lock().unwrap().presign =
                            Some((bearer, operator, body));
                        async move {
                            Json(serde_json::json!({
                                "url": format!("http://{addr}/r2/put-target"),
                                "expires_in_secs": 300,
                            }))
                        }
                    },
                ),
            )
            .route(
                "/r2/put-target",
                axum::routing::put(
                    move |headers: HeaderMap, body: Bytes| {
                        let content_type = headers
                            .get(CONTENT_TYPE)
                            .and_then(|value| value.to_str().ok())
                            .unwrap_or_default()
                            .to_string();
                        put_seen.lock().unwrap().put =
                            Some((content_type, body.to_vec()));
                        async move { "ok" }
                    },
                ),
            )
            .route(
                "/v1/storage/confirm",
                axum::routing::post(
                    move |Json(body): Json<serde_json::Value>| {
                        confirm_seen.lock().unwrap().confirm =
                            Some(body.clone());
                        async move {
                            Json(serde_json::json!({
                                "storage_key": body["storage_key"],
                                "url": "http://unused.example/",
                                "content_type": "image/png",
                                "content_length": 9,
                            }))
                        }
                    },
                ),
            )
            .route(
                "/v1/storage/get-url",
                axum::routing::post(
                    move |headers: HeaderMap,
                          Json(body): Json<serde_json::Value>| {
                        let (bearer, operator) = auth_headers(&headers);
                        get_seen.lock().unwrap().get_url =
                            Some((bearer, operator, body));
                        async move {
                            Json(serde_json::json!({
                                "url": "http://signed.example/obj?sig=abc",
                                "expires_in_secs": 900,
                            }))
                        }
                    },
                ),
            );

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        addr
    }

    #[tokio::test]
    async fn tachyon_store_partitions_org_keys_in_platform_storage() {
        assert_tachyon_store_namespace("library/images").await;
    }

    #[tokio::test]
    async fn preview_images_use_isolated_keys_for_upload_and_download() {
        assert_tachyon_store_namespace("preview/library/images").await;
    }

    #[tokio::test]
    async fn legacy_read_fallback_is_only_used_for_missing_objects() {
        use axum::http::StatusCode;
        for status in [StatusCode::NOT_FOUND, StatusCode::FORBIDDEN] {
            let calls = Arc::new(Mutex::new(Vec::new()));
            let seen = calls.clone();
            let listener =
                tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let app = axum::Router::new().route(
                "/v1/storage/get-url",
                axum::routing::post(move |Json(body): Json<serde_json::Value>| {
                    let mut calls = seen.lock().unwrap();
                    calls.push(body);
                    let first = calls.len() == 1;
                    async move {
                        if first {
                            (status, Json(serde_json::json!({})))
                        } else {
                            (StatusCode::OK, Json(serde_json::json!({
                                "url": "https://legacy.example/image.png"
                            })))
                        }
                    }
                }),
            );
            let server =
                tokio::spawn(
                    async move { axum::serve(listener, app).await },
                );
            let store = TachyonImageStore::new(
                format!("http://{addr}"),
                "token".into(),
                "tn_platform".into(),
                "library/images".into(),
            );
            let result = store.presigned_get("tn_org", "image.png").await;
            let calls = calls.lock().unwrap();
            assert_eq!(
                calls[0]["storage_key"],
                "tn_platform/library/images/tn_org/image.png"
            );
            assert!(calls[0].get("tenant_id").is_none());
            if status == StatusCode::NOT_FOUND {
                assert_eq!(
                    result.unwrap().as_str(),
                    "https://legacy.example/image.png"
                );
                assert_eq!(calls.len(), 2);
                assert_eq!(
                    calls[1]["storage_key"],
                    "tn_org/library/images/image.png"
                );
                assert_eq!(calls[1]["tenant_id"], "tn_org");
            } else {
                assert!(result.is_err());
                assert_eq!(calls.len(), 1);
            }
            server.abort();
        }
    }

    async fn assert_tachyon_store_namespace(key_prefix: &str) {
        let seen = Arc::new(Mutex::new(SeenStorageCalls::default()));
        let addr = stub_tachyon(seen.clone()).await;

        let store = TachyonImageStore::new(
            format!("http://{addr}"),
            "svc-token".to_string(),
            "tn_01platform".to_string(),
            key_prefix.to_string(),
        );

        store
            .put(
                "tn_01orgtenant",
                "0123456789abcdef0123456789abcdef.png",
                "image/png",
                Bytes::from_static(b"png-bytes"),
            )
            .await
            .unwrap();
        let url = store
            .presigned_get(
                "tn_01orgtenant",
                "0123456789abcdef0123456789abcdef.png",
            )
            .await
            .unwrap();

        let expected_key = format!(
            "tn_01platform/{key_prefix}/tn_01orgtenant/0123456789abcdef0123456789abcdef.png"
        );
        let seen = seen.lock().unwrap();

        let (bearer, operator, presign_body) =
            seen.presign.as_ref().unwrap();
        assert_eq!(bearer, "Bearer svc-token");
        assert_eq!(operator, "tn_01platform");
        assert_eq!(presign_body["key"], expected_key);
        assert_eq!(presign_body["method"], "PUT");
        assert_eq!(presign_body["content_type"], "image/png");
        assert!(presign_body.get("tenant_id").is_none());

        let (put_content_type, put_body) = seen.put.as_ref().unwrap();
        assert_eq!(put_content_type, "image/png");
        assert_eq!(put_body, b"png-bytes");

        let confirm_body = seen.confirm.as_ref().unwrap();
        assert_eq!(confirm_body["storage_key"], expected_key);
        assert!(confirm_body.get("tenant_id").is_none());

        let (get_bearer, get_operator, get_body) =
            seen.get_url.as_ref().unwrap();
        assert_eq!(get_bearer, "Bearer svc-token");
        assert_eq!(get_operator, "tn_01platform");
        assert_eq!(get_body["storage_key"], expected_key);
        assert!(get_body.get("tenant_id").is_none());

        assert_eq!(url.as_str(), "http://signed.example/obj?sig=abc");
    }
}
