//! Discover only the current user's Jupyter runtime records. Never scan
//! ports or use the address or a command supplied by a Library page.
use super::{Error, Server};
use serde::Deserialize;
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::time::timeout;

pub(super) fn runtime_dirs() -> Vec<PathBuf> {
    if let Some(dir) = env_dir("JUPYTER_RUNTIME_DIR") {
        return vec![dir];
    }
    if let Some(dir) = env_dir("JUPYTER_DATA_DIR") {
        return vec![dir.join("runtime")];
    }
    let mut dirs = Vec::new();
    // jupyter_core's legacy and platformdirs locations differ on macOS
    // and Windows. GUI launches do not always inherit the shell's env.
    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join("Library/Jupyter/runtime"));
        // platformdirs capitalizes Jupyter outside Homebrew. Include
        // both spellings on case-sensitive volumes.
        dirs.push(home.join("Library/Application Support/Jupyter/runtime"));
    }
    for base in [dirs::data_dir(), dirs::data_local_dir()]
        .into_iter()
        .flatten()
    {
        let dir = base.join("jupyter/runtime");
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

fn env_dir(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .map(PathBuf::from)
        .filter(|d| d.is_absolute())
}

#[derive(Deserialize)]
struct Record {
    pid: u32,
    port: u16,
    hostname: String,
    url: String,
    base_url: String,
    secure: bool,
    #[serde(default)]
    sock: String,
    token: String,
    version: Option<String>,
}

#[cfg(unix)]
fn running(pid: u32) -> bool {
    // SAFETY: signal zero probes a single, positive PID without sending a
    // signal. Access to the private file is checked separately.
    pid > 0
        && pid <= i32::MAX as u32
        && unsafe { libc::kill(pid as i32, 0) == 0 }
}

#[cfg(windows)]
fn running(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, STILL_ACTIVE},
        System::Threading::{
            GetExitCodeProcess, OpenProcess,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };
    // SAFETY: query-only access. Close the handle exactly once on success.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0;
        let live = GetExitCodeProcess(handle, &mut code) != 0
            && code == STILL_ACTIVE as u32;
        CloseHandle(handle);
        live
    }
}

fn read_record(path: &Path) -> Option<Record> {
    const LIMIT: u64 = 64 * 1024;
    let filename = path.file_name()?.to_str()?;
    let pid: u32 = filename
        .strip_prefix("jpserver-")
        .or_else(|| filename.strip_prefix("nbserver-"))?
        .strip_suffix(".json")?
        .parse()
        .ok()?;
    if !fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no preconditions or side effects.
        if metadata.uid() != unsafe { libc::geteuid() }
            || metadata.mode() & 0o077 != 0
        {
            return None;
        }
    }
    let record: Record = serde_json::from_reader(file.take(LIMIT)).ok()?;
    if record.pid != pid
        || record.secure
        || !record.sock.is_empty()
        || record.base_url != "/"
        || !matches!(record.hostname.as_str(), "127.0.0.1" | "localhost")
        || !["127.0.0.1", "localhost"].iter().any(|host| {
            record.url == format!("http://{host}:{}/", record.port)
        })
        || !running(pid)
    {
        return None;
    }
    Some(record)
}

fn records(dirs: &[PathBuf]) -> Vec<Record> {
    let mut records: Vec<_> = dirs
        .iter()
        .filter_map(|dir| fs::read_dir(dir).ok())
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let record = read_record(&entry.path())?;
            Some((entry.metadata().ok()?.modified().ok()?, record))
        })
        .collect();
    records.sort_by_key(|(modified, r)| {
        (std::cmp::Reverse(*modified), r.port)
    });
    records.dedup_by_key(|(_, r)| (r.pid, r.port));
    records.into_iter().map(|(_, r)| r).collect()
}

pub(super) async fn discover(dirs: &[PathBuf]) -> Result<Server, Error> {
    let mut error = Error::Unavailable;
    for record in records(dirs) {
        let Ok(server) = Server::new(record.port, &record.token) else {
            continue;
        };
        // Check Jupyter's public endpoint before sending credentials. A
        // stale PID or port by itself is not proof of a running server.
        let probe = async {
            server.identify(record.version.as_deref()).await?;
            server.verify().await
        };
        match timeout(Duration::from_secs(3), probe).await {
            Ok(Ok(())) => return Ok(server),
            // A server can be healthy but missing ipykernel. Continue
            // looking for another one and let managed startup distinguish
            // this from a server that is still warming up.
            Ok(Err(Error::NoPython)) => error = Error::NoPython,
            _ => {}
        }
    }
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_only_private_live_loopback_jupyter_records() {
        let temp = tempfile::tempdir().unwrap();
        let pid = std::process::id();
        let path = temp.path().join(format!("jpserver-{pid}.json"));
        let valid = json!({
            "pid":pid, "port":8888, "hostname":"localhost",
            "url":"http://localhost:8888/", "secure":false,
            "base_url":"/", "token":"local-only"
        });
        fs::write(&path, valid.to_string()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644))
                .unwrap();
            assert!(read_record(&path).is_none());
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
                .unwrap();
            let link = temp.path().join(format!("nbserver-{pid}.json"));
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert!(read_record(&link).is_none());
        }
        assert_eq!(read_record(&path).unwrap().port, 8888);
        for (key, value) in [
            ("pid", json!(0)),
            ("hostname", json!("0.0.0.0")),
            ("url", json!("http://localhost:8888@example.com/")),
            ("url", json!("http://127.0.0.1:8080/")),
            ("base_url", json!("/custom/")),
            ("secure", json!(true)),
            ("sock", json!("/tmp/jupyter.sock")),
        ] {
            let mut invalid = valid.clone();
            invalid[key] = value;
            fs::write(&path, invalid.to_string()).unwrap();
            assert!(read_record(&path).is_none(), "{key}");
        }
        fs::write(&path, "not json").unwrap();
        assert!(read_record(&path).is_none());
    }
}
