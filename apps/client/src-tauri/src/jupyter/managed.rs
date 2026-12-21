//! Library-owned Jupyter. The app launches fixed executables without a
//! shell, in a private directory unrelated to the document being viewed.
use super::{discovery, Error, Server};
use std::{
    env, fs,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tempfile::TempDir;
use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};

pub(super) struct Local {
    pub dirs: Vec<PathBuf>,
    pub root: PathBuf,
    pub binaries: Vec<PathBuf>,
}

impl Local {
    pub fn new(root: PathBuf) -> Self {
        let mut binaries: Vec<_> =
            env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .collect();
        if let Some(home) = dirs::home_dir() {
            for path in [
                ".local/bin",
                "miniforge3/bin",
                "miniconda3/bin",
                "anaconda3/bin",
            ] {
                binaries.push(home.join(path));
            }
            #[cfg(windows)]
            for path in [
                "miniforge3/Scripts",
                "miniconda3/Scripts",
                "anaconda3/Scripts",
            ] {
                binaries.push(home.join(path));
            }
        }
        // Finder does not inherit a login shell's Homebrew PATH.
        #[cfg(target_os = "macos")]
        for path in ["/opt/homebrew/bin", "/usr/local/bin"] {
            binaries.push(path.into());
        }
        Self {
            dirs: discovery::runtime_dirs(),
            root,
            binaries,
        }
    }

    fn executable(&self, name: &str) -> Option<PathBuf> {
        let name = format!("{name}{}", env::consts::EXE_SUFFIX);
        self.binaries
            .iter()
            .map(|dir| dir.join(&name))
            .find(|p| p.is_file())
    }

    pub async fn launch(&self, download: bool) -> Result<Managed, Error> {
        fs::create_dir_all(self.root.join("work"))
            .map_err(|_| Error::Launch)?;
        let mut failed = None;
        if let Some(bin) = self
            .executable("jupyter-server")
            .or_else(|| self.executable("jupyter"))
        {
            let mut command = quiet(&bin);
            if bin.file_stem().is_some_and(|name| name == "jupyter") {
                command.arg("server");
            }
            match self.start(command).await {
                Ok(managed) => return Ok(managed),
                Err(error) => failed = Some(error),
            }
        }
        // A private, reusable Python environment. Never change an existing
        // project, install globally, or use the network without an opt-in.
        let env = self.root.join("python-v1");
        let python = env.join(if cfg!(windows) {
            "Scripts/python.exe"
        } else {
            "bin/python"
        });
        let marker = env.join(".ready");
        if !python.is_file() || !marker.is_file() {
            let uv = self
                .executable("uv")
                .ok_or_else(|| failed.unwrap_or(Error::Missing))?;
            let prepare = || {
                let mut cmd = quiet(&uv);
                cmd.current_dir(&self.root).arg("--no-config");
                if !download {
                    cmd.arg("--offline");
                }
                cmd
            };
            if !python.is_file() {
                install(
                    prepare()
                        .args([
                            "venv",
                            "--python",
                            "3.12",
                            "--allow-existing",
                        ])
                        .arg(&env),
                    download,
                )
                .await?;
            }
            install(
                prepare()
                    .args(["pip", "install", "--python"])
                    .arg(&python)
                    .args([
                        "--only-binary",
                        ":all:",
                        "jupyter-server==2.21.3",
                        "ipykernel==7.4.0",
                        "matplotlib==3.11.2",
                    ]),
                download,
            )
            .await?;
            fs::write(marker, b"").map_err(|_| Error::Launch)?;
        }
        let mut command = quiet(&python);
        command.args(["-I", "-m", "jupyter_server"]);
        self.start(command).await
    }

    async fn start(&self, mut command: Command) -> Result<Managed, Error> {
        let mut builder = tempfile::Builder::new();
        builder.prefix("runtime-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let runtime =
            builder.tempdir_in(&self.root).map_err(|_| Error::Launch)?;
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .and_then(|listener| listener.local_addr())
            .map_err(|_| Error::Launch)?
            .port();
        // Jupyter generates its own token and writes it to a private
        // runtime record. It never appears in arguments, logs, or IPC.
        let mut child = command
            .current_dir(runtime.path())
            .env("JUPYTER_RUNTIME_DIR", runtime.path())
            .env("JUPYTER_NO_CONFIG", "1")
            .env("JUPYTER_DATA_DIR", self.root.join("data"))
            .env("IPYTHONDIR", self.root.join("ipython"))
            .env("MPLCONFIGDIR", self.root.join("matplotlib"))
            .env_remove("JUPYTER_TOKEN")
            .env_remove("JUPYTER_TOKEN_FILE")
            .env_remove("JUPYTER_PATH")
            .env_remove("JUPYTER_CONFIG_PATH")
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONSTARTUP")
            .args([
                "--no-browser",
                "--ip=127.0.0.1",
                "--ServerApp.port_retries=5",
                "--ServerApp.allow_remote_access=False",
                "--ServerApp.base_url=/",
                "--ServerApp.root_dir",
            ])
            .arg(self.root.join("work"))
            .arg(format!("--port={port}"))
            .spawn()
            .map_err(|_| Error::Launch)?;
        let own_runtime = [runtime.path().to_owned()];
        timeout(Duration::from_secs(60), async {
            loop {
                if child.try_wait().map_err(|_| Error::Launch)?.is_some() {
                    return Err(Error::Launch);
                }
                match discovery::discover(&own_runtime).await {
                    Ok(server) => {
                        return Ok(Managed {
                            server: Arc::new(server),
                            child,
                            _runtime: runtime,
                        });
                    }
                    Err(Error::NoPython) => return Err(Error::NoPython),
                    Err(_) => sleep(Duration::from_millis(200)).await,
                }
            }
        })
        .await
        .unwrap_or(Err(Error::Launch))
    }
}

fn quiet(bin: &Path) -> Command {
    let mut command = Command::new(bin);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    command
}

async fn install(cmd: &mut Command, download: bool) -> Result<(), Error> {
    let status = timeout(Duration::from_secs(180), cmd.status()).await;
    match status {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(_)) if !download => Err(Error::SetupRequired),
        _ => Err(Error::Launch),
    }
}

pub(super) struct Managed {
    pub server: Arc<Server>,
    child: Child,
    _runtime: TempDir,
}

impl Managed {
    pub fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub async fn stop(mut self) {
        if self.running() {
            self.server.stop_server().await;
            if timeout(Duration::from_secs(2), self.child.wait())
                .await
                .is_err()
            {
                let _ = self.child.kill().await;
            }
        }
    }
}
