#[cfg(target_os = "macos")]
mod macos_menu;

#[cfg(target_os = "macos")]
mod macos_tabs;

#[cfg(target_os = "ios")]
mod ios_webview;

#[cfg(desktop)]
mod jupyter;

#[cfg(desktop)]
mod local_workspace;

#[cfg(desktop)]
use tauri::Manager;
#[cfg(desktop)]
use tauri::WindowEvent;

/// Lets the shared frontend enable platform-specific native controls without
/// sniffing the user agent.
#[tauri::command]
fn app_target_os() -> String {
    std::env::consts::OS.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The WebView has no browser chrome, so `target="_blank"` is inert there;
    // external links go through this plugin to the OS default browser instead.
    let builder = tauri::Builder::default();
    // Must be the first plugin.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(
        |app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        },
    ));
    let builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(desktop)]
            {
                app.manage(local_workspace::LocalWorkspaceState::new(
                    &app.path().app_local_data_dir()?,
                ));
                #[cfg(target_os = "macos")]
                app.manage(macos_tabs::TabSession::new(
                    &app.path().app_local_data_dir()?,
                ));
                app.manage(jupyter::JupyterState::new(
                    app.path().app_config_dir()?,
                ));
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }
            #[cfg(target_os = "ios")]
            {
                use tauri::Manager;
                match app.get_webview_window("main") {
                    Some(window) => {
                        ios_webview::configure_for_window(&window)
                    }
                    None => log::error!(
                        "no main window to resize the iOS webview in"
                    ),
                }
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        });

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init()).on_page_load(
        |webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                if let Some(state) = webview
                    .try_state::<local_workspace::LocalWorkspaceState>(
                ) {
                    state.release_folder(webview.label());
                }
                if let Some(state) =
                    webview.try_state::<jupyter::JupyterState>()
                {
                    state.close_tab(webview.label());
                }
            }
        },
    );

    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(macos_tabs::WindowTabsState::default())
        .invoke_handler(tauri::generate_handler![
            app_target_os,
            jupyter::local_jupyter,
            local_workspace::local_workspace,
            macos_tabs::list_window_tabs,
            macos_tabs::create_window_tab,
            macos_tabs::restore_window_tabs,
            macos_tabs::mark_window_tab_content_ready,
            macos_tabs::activate_window_tab,
            macos_tabs::close_window_tab,
            macos_tabs::update_window_tab_title,
            macos_menu::app_product_name,
            macos_menu::set_menu_labels
        ])
        .menu(macos_menu::build)
        .on_menu_event(|app, event| {
            if event.id() == macos_menu::QUIT_MENU_ID {
                app.exit(0);
            } else if event.id() == macos_tabs::NEW_TAB_MENU_ID {
                if let Err(error) =
                    macos_tabs::open_new_tab(app, None, true)
                {
                    log::error!("failed to open a new tab: {error}");
                } else if let Err(error) =
                    macos_tabs::emit_tabs_changed(app)
                {
                    log::error!("failed to emit tab change: {error}");
                }
            } else if event.id() == macos_menu::CHECK_FOR_UPDATES_MENU_ID {
                if let Err(error) = macos_menu::request_update_check(app) {
                    log::error!(
                        "failed to request an update check: {error}"
                    );
                }
            }
        })
        .on_window_event(|window, event| match event {
            // ⌘W and the window close button close the selected tab first; the
            // window itself only goes away with its last tab.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let app = window.app_handle();
                let label = app
                    .state::<macos_tabs::WindowTabsState>()
                    .selected_label();
                if let Err(error) =
                    macos_tabs::close_tab_webview(app, &label)
                {
                    log::error!("failed to close tab: {error}");
                }
            }
            WindowEvent::Destroyed => {
                if let Err(error) =
                    macos_tabs::emit_window_destroyed(window.app_handle())
                {
                    log::error!("failed to emit tab change: {error}");
                }
            }
            _ => {}
        });

    #[cfg(not(target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        app_target_os,
        #[cfg(desktop)]
        jupyter::local_jupyter,
        #[cfg(desktop)]
        local_workspace::local_workspace,
    ]);

    #[cfg(all(desktop, not(target_os = "macos")))]
    let builder = builder.on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if local_workspace::guard_close(
                window.app_handle(),
                Some(window.label()),
            ) {
                api.prevent_close();
            }
        }
    });

    builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // iOS may disconnect a backgrounded scene to free memory, which
            // destroys the only window. Stay alive and give the next scene a
            // new one, or the app comes back blank.
            #[cfg(target_os = "ios")]
            match _event {
                tauri::RunEvent::ExitRequested {
                    code: None,
                    ref api,
                    ..
                } => api.prevent_exit(),
                tauri::RunEvent::SceneRequested { .. } => {
                    ios_webview::restore_main_window(_app)
                }
                _ => {}
            }
            #[cfg(desktop)]
            if let tauri::RunEvent::ExitRequested { ref api, .. } = _event {
                if local_workspace::guard_close(_app, None) {
                    api.prevent_exit();
                }
            }
            #[cfg(desktop)]
            if matches!(_event, tauri::RunEvent::Exit) {
                let state = _app.state::<jupyter::JupyterState>();
                tauri::async_runtime::block_on(state.shutdown());
            }
        });
}
