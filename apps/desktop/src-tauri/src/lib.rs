use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};
mod sphere;

struct DaemonState(Mutex<Option<Child>>);

fn daemon_is_running(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port).parse().unwrap(),
        Duration::from_millis(80),
    )
    .is_ok()
}

/// Spawns the local Bun daemon silently in the background when not already running.
/// Uses Win32 CREATE_NO_WINDOW on Windows so no console window flashes on startup.
fn maybe_spawn_daemon() -> Option<Child> {
    let port = std::env::var("AGENTE_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3742);
    if daemon_is_running(port) {
        return None;
    }

    let mut cmd = Command::new("bun");
    // An executable opened from Explorer has a different cwd than 'bun run dev:desktop'.
    let sibling = std::env::current_exe().ok().and_then(|exe| {
        let desktop = exe.ancestors().nth(4)?;
        let daemon = desktop.parent()?.join("daemon");
        (desktop.ends_with("apps/desktop") && daemon.join("src/index.ts").is_file())
            .then_some(daemon)
    });
    if let Some(dir) = sibling {
        cmd.current_dir(dir).args(["run", "src/index.ts"]);
    } else {
        cmd.args(["run", "--cwd", "../daemon", "start"]);
    }
    cmd.stdout(Stdio::null()).stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().ok()
}

fn shutdown_daemon(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<DaemonState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(DaemonState(Mutex::new(None)))
        .manage(sphere::Drops::default())
        .invoke_handler(tauri::generate_handler![
            sphere::sphere_visible,
            sphere::set_sphere_visible,
            sphere::sphere_panel,
            sphere::sphere_main,
            sphere::sphere_text,
        ])
        .setup(|app| {
            // Spawn/check the Bun daemon asynchronously so window creation never stalls on TCP connect
            let daemon_handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Some(child) = maybe_spawn_daemon() {
                    if let Some(state) = daemon_handle.try_state::<DaemonState>() {
                        if let Ok(mut guard) = state.0.lock() {
                            *guard = Some(child);
                        }
                    }
                }
            });
            sphere::restore(app.handle());
            let show_item = MenuItem::with_id(app, "show", "Abrir", true, None::<&str>)?;
            let sphere_item = MenuItem::with_id(
                app,
                "sphere",
                "Mostrar u ocultar esfera",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &sphere_item, &quit_item])?;

            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Agente Proactivo")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "sphere" => sphere::toggle(app),
                    "quit" => {
                        shutdown_daemon(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                let _ = window.hide();
                            } else {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "sphere" {
                sphere::handle_event(window, event);
                return;
            }
            // Keep watching GitHub repos in the Windows System Tray when closing the window
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Agente Proactivo desktop");
}
