use super::*;
use library_notebook::Output;
use serde_json::json;

fn manual(port: u16, token: &str) -> Request {
    Request::Connect {
        port,
        token: token.to_owned(),
    }
}

fn auto() -> Request {
    Request::AutoConnect { download: false }
}

#[tokio::test]
async fn disabled_by_default_and_no_connection_without_opt_in() {
    let config = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let state = JupyterState::new(config.clone());
    assert!(matches!(
        state.handle("main", Request::Enabled).await,
        Ok(Response::Enabled(false))
    ));
    assert_eq!(
        state.connect("main", manual(8888, "token")).await,
        Err(Error::Disabled)
    );
    assert_eq!(state.connect("main", auto()).await, Err(Error::Disabled));
    assert!(!config.exists());
    assert!(matches!(
        state.handle("main", execute("any", "doc", "1+1")).await,
        Err(Error::Disabled)
    ));
    state.set_enabled(true).unwrap();
    assert!(matches!(
        JupyterState::new(config.clone())
            .handle("main", Request::Enabled)
            .await,
        Ok(Response::Enabled(true))
    ));
    assert!(matches!(
        state.handle("main", execute("any", "doc", "1+1")).await,
        Err(Error::Disconnected)
    ));
    state.set_enabled(false).unwrap();
    assert_eq!(fs::read_to_string(&state.flag).unwrap(), "false");
    fs::remove_file(state.flag).unwrap();
    fs::remove_dir(config).unwrap();
}

#[test]
fn only_a_numeric_port_and_a_single_token_are_allowed() {
    for token in ["", "invalid token", "a\r\nInjected: header"] {
        assert!(matches!(Server::new(8888, token), Err(Error::Auth)));
    }
    assert!(matches!(Server::new(0, "token"), Err(Error::Auth)));
    assert!(serde_json::from_str::<Request>(
        r#"{"action":"connect","port":"8888@remote","token":"test"}"#
    )
    .is_err());
}

fn execute(connection: &str, document: &str, code: &str) -> Request {
    Request::Execute {
        connection: connection.to_owned(),
        document: document.to_owned(),
        code: code.to_owned(),
    }
}

#[tokio::test]
async fn cancelled_start_does_not_leave_a_connection() {
    let tmp = tempfile::tempdir().unwrap();
    let mut state = JupyterState::new(tmp.path().to_owned());
    state.local.dirs.clear();
    state.local.binaries.clear();
    state.set_enabled(true).unwrap();
    let guard = state.startup.lock().await;
    let cancel = async {
        tokio::task::yield_now().await;
        assert_eq!(state.connect("main", auto()).await, Err(Error::Busy));
        state.handle("main", Request::Disconnect).await.unwrap();
    };
    let (result, ()) = tokio::join!(state.connect("main", auto()), cancel);
    assert_eq!(result, Err(Error::Stopped));
    drop(guard);
    assert_eq!(state.connect("main", auto()).await, Err(Error::Missing));
    assert!(state.registry.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn quit_cancels_an_inflight_connection_and_preserves_opt_in() {
    let tmp = tempfile::tempdir().unwrap();
    let state = JupyterState::new(tmp.path().to_owned());
    state.set_enabled(true).unwrap();
    let _guard = state.startup.lock().await;
    let exit = async {
        tokio::task::yield_now().await;
        assert!(!state.registry.lock().unwrap().pending.is_empty());
        state.shutdown().await;
        assert!(state.tasks.is_empty());
    };
    let (result, ()) = tokio::join!(state.handle("main", auto()), exit);
    assert!(matches!(result, Err(Error::Stopped)));
    assert!(state.registry.lock().unwrap().pending.is_empty());
    assert!(matches!(state.set_enabled(true), Err(Error::Stopped)));
    assert_eq!(state.connect("main", auto()).await, Err(Error::Disabled));
    assert_eq!(fs::read_to_string(&state.flag).unwrap(), "true");
}

#[tokio::test]
#[ignore = "requires a disposable running Jupyter Server with a private runtime dir"]
async fn detect_external_server_without_taking_ownership() {
    let tmp = tempfile::tempdir().unwrap();
    let mut state = JupyterState::new(tmp.path().to_owned());
    state.local.dirs =
        vec![std::env::var_os("LIBRARY_TEST_JUPYTER_RUNTIME")
            .unwrap()
            .into()];
    state.local.binaries.clear();
    state.set_enabled(true).unwrap();
    let info = state.connect("main", auto()).await.unwrap();
    assert_eq!(info.source, Source::Detected);
    let port: u16 = std::env::var("LIBRARY_TEST_JUPYTER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(info.port, port);
    let serialized = serde_json::to_value(&info).unwrap();
    assert_eq!(serialized.as_object().unwrap().len(), 3);
    assert!(serialized.get("token").is_none());
    let Ok(Response::Executed(run)) =
        state.handle("main", execute(&info.id, "a", "6 * 7")).await
    else {
        panic!()
    };
    assert_eq!(run.outputs, vec![Output::Text("42\n".into())]);
    state
        .handle("main", Request::SetEnabled { enabled: false })
        .await
        .unwrap();
    assert!(discovery::discover(&state.local.dirs).await.is_ok());
    assert!(!state.local.root.exists());
}

#[tokio::test]
#[ignore = "requires uv with cached Python and Jupyter packages or jupyter-server"]
async fn automatic_server_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let mut state = JupyterState::new(tmp.path().join("Library Test"));
    state.local.dirs.clear();
    if let Some(bin) = std::env::var_os("LIBRARY_TEST_JUPYTER_BIN") {
        state.local.binaries = vec![bin.into()];
    }
    state.set_enabled(true).unwrap();
    let (a, b) = tokio::join!(
        state.connect("a", auto()),
        state.connect("b", auto())
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.source, Source::Managed);
    assert_eq!(b.source, Source::Managed);
    assert_eq!(a.port, b.port);
    assert_ne!(a.id, b.id);
    let Ok(Response::Executed(first)) = state
        .handle("a", execute(&a.id, "one", "n = 7\nn * 6"))
        .await
    else {
        panic!()
    };
    assert_eq!(first.outputs, vec![Output::Text("42\n".into())]);
    state.handle("a", Request::Disconnect).await.unwrap();
    let Ok(Response::Executed(second)) = state
        .handle("b", execute(&b.id, "one", "'n' in globals()"))
        .await
    else {
        panic!()
    };
    assert_eq!(second.outputs, vec![Output::Text("False\n".into())]);
    state.handle("b", Request::Disconnect).await.unwrap();
    assert!(tokio::net::TcpStream::connect((
        std::net::Ipv4Addr::LOCALHOST,
        b.port
    ))
    .await
    .is_err());
    let again = state.connect("a", auto()).await.unwrap();
    state
        .handle("a", Request::SetEnabled { enabled: false })
        .await
        .unwrap();
    assert!(tokio::net::TcpStream::connect((
        std::net::Ipv4Addr::LOCALHOST,
        again.port
    ))
    .await
    .is_err());
    let has_runtime = || {
        fs::read_dir(&state.local.root).unwrap().flatten().any(|f| {
            f.file_name().to_string_lossy().starts_with("runtime-")
        })
    };
    assert!(!has_runtime());

    // Quit while the new child is starting, before its first connection
    // is registered. The startup future owns the runtime directory.
    state.set_enabled(true).unwrap();
    let quit = async {
        timeout(Duration::from_secs(15), async {
            while !has_runtime() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        state.shutdown().await;
        assert!(!has_runtime());
    };
    let (result, ()) = tokio::join!(state.handle("a", auto()), quit);
    assert!(matches!(result, Err(Error::Stopped)));
}

#[tokio::test]
#[ignore = "requires a disposable Jupyter Server with ipykernel and matplotlib"]
async fn real_jupyter_server() {
    let port = std::env::var("LIBRARY_TEST_JUPYTER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let token = std::env::var("LIBRARY_TEST_JUPYTER_TOKEN").unwrap();
    let config = tempfile::tempdir().unwrap();
    let state = JupyterState::new(config.path().to_owned());
    state.set_enabled(true).unwrap();
    assert_eq!(
        state.connect("main", manual(port, "invalid")).await,
        Err(Error::Auth)
    );
    let id = state
        .connect("main", manual(port, &token))
        .await
        .unwrap()
        .id;
    assert!(matches!(
        state.handle("other-tab", execute(&id, "doc", "1")).await,
        Err(Error::Disconnected)
    ));
    let run = |doc, code| state.handle("main", execute(&id, doc, code));
    let Ok(Response::Executed(first)) =
        run("a", "x = 40\nprint('hello')\nx + 2").await
    else {
        panic!("initial execution failed");
    };
    assert_eq!(
        first.outputs,
        vec![Output::Text("hello\n".into()), Output::Text("42\n".into())]
    );
    let saved = serde_json::to_value(&first).unwrap();
    assert_eq!(saved["formats"][0]["kind"], "stream");
    assert_eq!(saved["formats"][1]["kind"], "result");
    let Ok(Response::Executed(second)) = run("a", "x + 3").await else {
        panic!()
    };
    assert_eq!(second.outputs, vec![Output::Text("43\n".into())]);
    let code = "from IPython.display import display\nprogress = display(0, display_id=True)\nprogress.update(42)";
    let Response::Executed(progress) = run("a", code).await.unwrap() else {
        panic!("expected an updated display")
    };
    assert_eq!(progress.outputs, [Output::Text("42\n".into())]);
    let result = serde_json::to_value(progress).unwrap();
    assert_eq!(result["unsupported"], false);
    assert_eq!(result["truncated"], false);
    let edit = serde_json::from_value(json!({
        "kind":"code", "source": code, "result": {
            "outputs": result["outputs"], "formats": result["formats"],
            "execution_count": result["execution_count"]
        }
    }))
    .unwrap();
    let bytes = library_notebook::encode(
        br#"{"nbformat":4,"nbformat_minor":5,"cells":[]}"#,
        vec![edit],
    )
    .unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        saved["cells"][0]["outputs"],
        json!([{
            "output_type": "display_data", "data": {"text/plain": "42"}, "metadata": {}
        }])
    );
    let Ok(Response::Executed(error)) = run("b", "x").await else {
        panic!()
    };
    assert!(error.failed);
    assert!(
        matches!(&error.outputs[0], Output::Stderr(s) if s.contains("NameError"))
    );
    let plot_code = "%matplotlib inline\nimport matplotlib.pyplot as plt\nplt.plot([1, 2]); plt.show()";
    let Response::Executed(plot) =
        run("a", plot_code).await.expect("plot execution failed")
    else {
        panic!("expected a plot execution response")
    };
    assert!(!plot.failed, "Matplotlib failed to render the plot");
    assert!(plot
        .outputs
        .iter()
        .any(|o| matches!(o, Output::Png(s) if s.starts_with("iVBOR"))));
    let slow = run("a", "import time\ntime.sleep(30)");
    let stop = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(matches!(run("a", "1").await, Err(Error::Busy)));
        state
            .handle(
                "main",
                Request::Release {
                    connection: id.clone(),
                    document: "a".into(),
                },
            )
            .await
            .unwrap();
    };
    let (result, ()) = tokio::join!(slow, stop);
    assert!(matches!(result, Err(Error::Stopped)));
    let Ok(Response::Executed(reset)) = run("a", "'x' in globals()").await
    else {
        panic!()
    };
    assert_eq!(reset.outputs, vec![Output::Text("False\n".into())]);
    state
        .handle("main", Request::SetEnabled { enabled: false })
        .await
        .unwrap();
    assert!(matches!(run("a", "1").await, Err(Error::Disabled)));
}
