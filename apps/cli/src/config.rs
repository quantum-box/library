//! Where the CLI gets its API base URL and credentials.
//!
//! Three sources, in order: an explicit flag, the environment, then the
//! saved profile written by `library auth login`. The flag wins so a
//! single command can reach a different environment without disturbing
//! the saved profile, and the environment wins over the file so CI and
//! agent runners never need to write to a home directory at all.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use tachyon_sdk::workload_identity::{
    validate_api_url, WorkloadIdentityConfig, WorkloadIdentityCredentials,
    DEFAULT_API_URL,
};

/// Production. Local development points elsewhere with `--api-url`,
/// `LIBRARY_API_BASE_URL`, or `library auth login --api-url`.
pub const DEFAULT_API_BASE_URL: &str = "https://library-api.txcloud.app";

/// The saved profile on disk. Nothing here is required: a file holding
/// only a base URL is valid, and so is one holding only a key.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct StoredConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    /// Tenant id sent as `x-operator-id`. Only the endpoints that do not
    /// name an organization in their path need it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator_id: Option<String>,
    /// Browser sign-in for MCP, used when no API key is configured anywhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth: Option<crate::oauth::OAuthSession>,
}

/// What a command actually runs with, after all three sources are merged.
#[derive(Debug, Clone)]
pub struct ResolvedConfig {
    pub api_base_url: String,
    /// API key sent to REST and GraphQL requests.
    pub api_key: Option<String>,
    /// In-memory credentials. Never serialized to the login profile or MCP config.
    pub workload: Option<Arc<WorkloadIdentityCredentials>>,
    /// MCP-resource token sent only to `/mcp` requests.
    pub mcp_access_token: Option<String>,
    pub operator_id: Option<String>,
}

/// Overrides supplied on the command line.
#[derive(Debug, Default, Clone)]
pub struct ConfigOverrides {
    pub api_base_url: Option<String>,
    pub api_key: Option<String>,
    pub operator_id: Option<String>,
}

pub fn config_path() -> Result<PathBuf> {
    if let Ok(explicit) = std::env::var("LIBRARY_CONFIG") {
        if !explicit.is_empty() {
            return Ok(PathBuf::from(explicit));
        }
    }

    let base = match std::env::var("XDG_CONFIG_HOME") {
        Ok(value) if !value.is_empty() => PathBuf::from(value),
        _ => {
            let home = std::env::var("HOME").map_err(|_| {
                anyhow!(
                    "cannot locate a config directory: neither \
                     LIBRARY_CONFIG, XDG_CONFIG_HOME, nor HOME is set"
                )
            })?;
            PathBuf::from(home).join(".config")
        }
    };

    Ok(base.join("library").join("config.json"))
}

pub fn load_stored() -> Result<StoredConfig> {
    let path = config_path()?;
    match fs::read_to_string(&path) {
        Ok(contents) => parse_stored(&contents).with_context(|| {
            format!("{} is not valid CLI config JSON", path.display())
        }),
        // A missing profile is the normal state before the first login.
        Err(error) if error.kind() == ErrorKind::NotFound => {
            Ok(StoredConfig::default())
        }
        Err(error) => Err(error)
            .with_context(|| format!("failed to read {}", path.display())),
    }
}

/// Decode the profile file's contents.
///
/// An empty file counts as no profile rather than as corruption: a
/// `touch` on the config path, or a truncated write, would otherwise
/// make every command fail with a parse error instead of falling
/// through to the environment.
fn parse_stored(contents: &str) -> Result<StoredConfig> {
    if contents.trim().is_empty() {
        return Ok(StoredConfig::default());
    }
    Ok(serde_json::from_str(contents)?)
}

pub fn save_stored(config: &StoredConfig) -> Result<PathBuf> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).with_context(|| {
            format!("failed to create {}", parent.display())
        })?;
    }

    let mut contents = serde_json::to_string_pretty(config)?;
    contents.push('\n');
    fs::write(&path, contents)
        .with_context(|| format!("failed to write {}", path.display()))?;
    restrict_to_owner(&path)?;

    Ok(path)
}

pub fn delete_stored() -> Result<Option<PathBuf>> {
    let path = config_path()?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(Some(path)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| {
            format!("failed to remove {}", path.display())
        }),
    }
}

/// The config file holds an API key or tokens, so it must not be
/// world-readable.
#[cfg(unix)]
fn restrict_to_owner(path: &PathBuf) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .with_context(|| {
            format!("failed to restrict permissions on {}", path.display())
        })
}

#[cfg(not(unix))]
fn restrict_to_owner(_path: &PathBuf) -> Result<()> {
    Ok(())
}

/// The environment half of the three sources, read once so the merge
/// itself stays a pure function that tests can drive directly.
#[derive(Debug, Default, Clone)]
pub struct EnvConfig {
    pub api_base_url: Option<String>,
    pub api_key: Option<String>,
    pub operator_id: Option<String>,
}

impl EnvConfig {
    pub fn from_process() -> Self {
        Self {
            api_base_url: non_empty_env("LIBRARY_API_BASE_URL"),
            api_key: non_empty_env("LIBRARY_API_KEY"),
            operator_id: non_empty_env("LIBRARY_OPERATOR_ID"),
        }
    }
}

pub fn resolve(overrides: &ConfigOverrides) -> Result<ResolvedConfig> {
    let env = EnvConfig::from_process();
    if let Some(config) = resolve_workload(overrides, &env)? {
        return Ok(config);
    }
    Ok(merge(overrides, &env, &load_stored()?))
}

/// CI must not borrow a developer's saved tenant, API origin, key or
/// OAuth session. Explicit Library keys retain their normal precedence.
fn resolve_workload(
    overrides: &ConfigOverrides,
    env: &EnvConfig,
) -> Result<Option<ResolvedConfig>> {
    if overrides.api_key.is_some() || env.api_key.is_some() {
        return Ok(None);
    }
    let mut resolved = merge(overrides, env, &StoredConfig::default());
    let tenant = resolved
        .operator_id
        .take()
        .or_else(|| non_empty_env("TACHYON_TENANT_ID"))
        .unwrap_or_default();
    let tachyon = non_empty_env("TACHYON_API_URL")
        .unwrap_or_else(|| DEFAULT_API_URL.to_owned());
    let Some(config) =
        WorkloadIdentityConfig::from_env(&tachyon, &tenant, None)?
    else {
        return Ok(None);
    };
    validate_api_url(&resolved.api_base_url)?;
    resolved.operator_id = Some(tenant);
    resolved.workload =
        Some(Arc::new(WorkloadIdentityCredentials::new(config)?));
    Ok(Some(resolved))
}

/// Like `resolve`, but renews the browser sign-in first when it is the
/// credential in use and about to expire, and saves the renewed tokens.
pub(crate) async fn acquire_refresh_lock() -> Result<File> {
    let path = config_path()?;
    let mut lock_name = path.as_os_str().to_os_string();
    lock_name.push(".refresh.lock");
    let lock_path = PathBuf::from(lock_name);
    if let Some(parent) = lock_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent).with_context(|| {
            format!("failed to create {}", parent.display())
        })?;
    }
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)
        .with_context(|| {
            format!("failed to open {}", lock_path.display())
        })?;
    tokio::task::spawn_blocking(move || {
        lock.lock().with_context(|| {
            format!("failed to lock {}", lock_path.display())
        })?;
        Ok(lock)
    })
    .await
    .context("refresh lock worker failed")?
}

pub async fn resolve_fresh(
    overrides: &ConfigOverrides,
) -> Result<ResolvedConfig> {
    let env = EnvConfig::from_process();
    if let Some(config) = resolve_workload(overrides, &env)? {
        return Ok(config);
    }
    let mut stored = load_stored()?;

    // A stale read only decides whether to enter the critical section.
    // Reload after acquiring the OS lock because another CLI process may
    // already have rotated and saved the refresh token.
    let uses_session =
        merge(overrides, &env, &stored).mcp_access_token.is_some();
    let needs_refresh = stored.oauth.as_ref().is_some_and(|session| {
        session.needs_refresh(crate::oauth::now_unix())
    });
    if uses_session && needs_refresh {
        let _refresh_lock = acquire_refresh_lock().await?;
        stored = load_stored()?;
        let still_uses_session =
            merge(overrides, &env, &stored).mcp_access_token.is_some();
        let now = crate::oauth::now_unix();
        let session = stored
            .oauth
            .as_ref()
            .filter(|session| session.needs_refresh(now))
            .cloned();
        if still_uses_session {
            if let Some(session) = session {
                stored.oauth = Some(crate::oauth::refresh(&session).await?);
                save_stored(&stored)?;
            }
        }
    }
    Ok(merge(overrides, &env, &stored))
}

pub fn merge(
    overrides: &ConfigOverrides,
    env: &EnvConfig,
    stored: &StoredConfig,
) -> ResolvedConfig {
    let api_base_url = overrides
        .api_base_url
        .clone()
        .or_else(|| env.api_base_url.clone())
        .or_else(|| stored.api_base_url.clone())
        .unwrap_or_else(|| DEFAULT_API_BASE_URL.to_string());

    let api_base_url = api_base_url.trim_end_matches('/').to_string();
    let api_key = overrides
        .api_key
        .clone()
        .or_else(|| env.api_key.clone())
        .or_else(|| stored.api_key.clone());
    let mcp_resource = format!("{api_base_url}/mcp");
    let mcp_access_token = if api_key.is_none() {
        stored
            .oauth
            .as_ref()
            .filter(|session| {
                session.resource.trim_end_matches('/') == mcp_resource
            })
            .map(|session| session.access_token.clone())
    } else {
        None
    };

    let operator_id = overrides
        .operator_id
        .clone()
        .or_else(|| env.operator_id.clone())
        .or_else(|| stored.operator_id.clone());

    ResolvedConfig {
        api_base_url,
        api_key,
        workload: None,
        mcp_access_token,
        operator_id,
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// Show enough of a key to tell two of them apart, and no more.
pub fn redact_key(key: &str) -> String {
    // `pk_` plus a few characters identifies a key without disclosing
    // anything usable.
    let visible = key.chars().take(7).collect::<String>();
    format!("{visible}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_url(value: &str) -> Option<String> {
        Some(value.to_string())
    }

    #[test]
    fn a_trailing_slash_on_the_base_url_is_dropped() {
        let overrides = ConfigOverrides {
            api_base_url: base_url("https://api.example.com/"),
            ..Default::default()
        };

        let resolved = merge(
            &overrides,
            &EnvConfig::default(),
            &StoredConfig::default(),
        );

        assert_eq!(resolved.api_base_url, "https://api.example.com");
    }

    #[test]
    fn a_flag_beats_the_environment_and_the_saved_profile() {
        let overrides = ConfigOverrides {
            api_base_url: base_url("https://flag.example.com"),
            ..Default::default()
        };
        let env = EnvConfig {
            api_base_url: base_url("https://env.example.com"),
            ..Default::default()
        };
        let stored = StoredConfig {
            api_base_url: base_url("https://stored.example.com"),
            ..Default::default()
        };

        let resolved = merge(&overrides, &env, &stored);

        assert_eq!(resolved.api_base_url, "https://flag.example.com");
    }

    #[test]
    fn the_environment_beats_the_saved_profile() {
        let env = EnvConfig {
            api_key: Some("pk_env".to_string()),
            ..Default::default()
        };
        let stored = StoredConfig {
            api_key: Some("pk_stored".to_string()),
            ..Default::default()
        };

        let resolved = merge(&ConfigOverrides::default(), &env, &stored);

        assert_eq!(resolved.api_key.as_deref(), Some("pk_env"));
    }

    #[test]
    fn an_api_key_beats_the_browser_sign_in() {
        let stored = StoredConfig {
            api_key: Some("pk_stored".to_string()),
            oauth: Some(session("access")),
            ..Default::default()
        };
        let resolved = merge(
            &ConfigOverrides::default(),
            &EnvConfig::default(),
            &stored,
        );
        assert_eq!(resolved.api_key.as_deref(), Some("pk_stored"));
    }

    #[test]
    fn the_browser_sign_in_is_used_when_no_key_is_set() {
        let stored = StoredConfig {
            oauth: Some(session("access")),
            ..Default::default()
        };
        let resolved = merge(
            &ConfigOverrides::default(),
            &EnvConfig::default(),
            &stored,
        );
        assert!(resolved.api_key.is_none());
        assert_eq!(resolved.mcp_access_token.as_deref(), Some("access"));
    }

    fn session(access_token: &str) -> crate::oauth::OAuthSession {
        crate::oauth::OAuthSession {
            issuer: "https://issuer".into(),
            token_endpoint: "https://issuer/token".into(),
            revocation_endpoint: None,
            client_id: "c".into(),
            resource: format!("{}/mcp", DEFAULT_API_BASE_URL),
            access_token: access_token.into(),
            refresh_token: None,
            expires_at: None,
        }
    }

    #[test]
    fn nothing_configured_falls_back_to_the_production_api() {
        let resolved = merge(
            &ConfigOverrides::default(),
            &EnvConfig::default(),
            &StoredConfig::default(),
        );

        assert_eq!(resolved.api_base_url, DEFAULT_API_BASE_URL);
        assert!(resolved.api_key.is_none());
    }

    #[test]
    fn an_empty_profile_file_reads_as_no_profile() {
        // `touch ~/.config/library/config.json` used to make every
        // command fail with "is not valid CLI config JSON".
        assert!(parse_stored("").unwrap().api_key.is_none());
        assert!(parse_stored("   \n").unwrap().api_key.is_none());
    }

    #[test]
    fn a_malformed_profile_file_is_still_an_error() {
        assert!(parse_stored("{not json").is_err());
    }

    #[test]
    fn redacting_a_key_keeps_only_its_prefix() {
        assert_eq!(redact_key("pk_live_abcdefghijklmnop"), "pk_live…");
    }
}
