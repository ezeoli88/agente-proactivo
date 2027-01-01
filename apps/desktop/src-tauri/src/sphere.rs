use std::{fs, io::Read, path::PathBuf, sync::Mutex};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

#[derive(Default)]
pub struct Drops(Mutex<Vec<PathBuf>>);

fn sphere(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("sphere")
        .ok_or_else(|| "La esfera no está disponible.".into())
}

/// Lazily creates the floating sphere WebView2 window only when explicitly shown,
/// avoiding a second WebView2 renderer process (~50–90 MB RAM) while hidden.
fn get_or_create_sphere(app: &AppHandle) -> Result<(WebviewWindow, bool), String> {
    if let Some(existing) = app.get_webview_window("sphere") {
        return Ok((existing, false));
    }
    let created = WebviewWindowBuilder::new(app, "sphere", WebviewUrl::App("index.html".into()))
        .title("Koda · Esfera flotante")
        .inner_size(112.0, 90.0)
        .visible(false)
        .focused(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .drag_and_drop(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok((created, true))
}

fn clamp_anchor(anchor: i32, start: i32, extent: u32, size: u32) -> i32 {
    (anchor - size as i32).clamp(start, start + extent.saturating_sub(size) as i32)
}

// Keep the lower right corner fixed and keep the menu inside the monitor work area.
fn resize(w: &WebviewWindow, expanded: bool, initial: bool) -> tauri::Result<()> {
    let Some(monitor) = w.current_monitor()?.or(w.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let (width, height) = if expanded { (324., 396.) } else { (112., 90.) };
    let size = PhysicalSize::new(
        (width * scale).round() as u32,
        (height * scale).round() as u32,
    );
    let current = w.outer_position()?;
    let old = w.outer_size()?;
    let margin = (24. * scale) as i32;
    let (right, bottom) = if initial {
        (
            area.position.x + area.size.width as i32 - margin,
            area.position.y + area.size.height as i32 - margin,
        )
    } else {
        (current.x + old.width as i32, current.y + old.height as i32)
    };
    let x = clamp_anchor(right, area.position.x, area.size.width, size.width);
    let y = clamp_anchor(bottom, area.position.y, area.size.height, size.height);
    w.set_size(size)?;
    w.set_position(PhysicalPosition::new(x, y))
}

fn preference(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("sphere-visible"))
}

fn persist_visible(app: &AppHandle, visible: bool) {
    if let Some(path) = preference(app) {
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(path, if visible { "1" } else { "0" });
    }
}

pub fn restore(app: &AppHandle) {
    let should_show = preference(app)
        .and_then(|file| fs::read_to_string(file).ok())
        .as_deref()
        == Some("1");
    if should_show {
        if let Ok((w, created)) = get_or_create_sphere(app) {
            let _ = resize(&w, false, created);
            let _ = w.show();
        }
    }
}

fn show(app: &AppHandle, visible: bool) -> Result<(), String> {
    if visible {
        let (w, created) = get_or_create_sphere(app)?;
        resize(&w, false, created).map_err(|e| e.to_string())?;
        w.show().map_err(|e| e.to_string())?;
    } else {
        if let Some(w) = app.get_webview_window("sphere") {
            let _ = w.destroy();
        }
        if let Ok(mut files) = app.state::<Drops>().0.lock() {
            files.clear();
        }
    }
    persist_visible(app, visible);
    app.emit("sphere-visibility", visible)
        .map_err(|e| e.to_string())
}

pub fn toggle(app: &AppHandle) {
    let is_vis = app
        .get_webview_window("sphere")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let _ = show(app, !is_vis);
}

pub fn handle_event(window: &Window, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { .. } => {
            if let Ok(mut files) = window.state::<Drops>().0.lock() {
                files.clear();
            }
            persist_visible(window.app_handle(), false);
            let _ = window.app_handle().emit("sphere-visibility", false);
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            if let Ok(mut files) = window.state::<Drops>().0.lock() {
                *files = paths.iter().take(4).cloned().collect();
                let _ = window.emit_to("sphere", "sphere-files", &*files);
            }
        }
        _ => {}
    }
}

#[tauri::command]
pub async fn sphere_visible(app: AppHandle) -> Result<bool, String> {
    Ok(app
        .get_webview_window("sphere")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false))
}

#[tauri::command]
pub async fn set_sphere_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    show(&app, visible)
}

#[tauri::command]
pub async fn sphere_panel(app: AppHandle, expanded: bool) -> Result<(), String> {
    let w = sphere(&app)?;
    resize(&w, expanded, false).map_err(|e| e.to_string())?;
    if expanded {
        w.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sphere_main(app: AppHandle, missions: bool) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or("No se encontró la ventana principal.")?;
    main.unminimize().map_err(|e| e.to_string())?;
    main.show().map_err(|e| e.to_string())?;
    main.set_focus().map_err(|e| e.to_string())?;
    main.emit("sphere-open", missions)
        .map_err(|e| e.to_string())
}

const LIMIT: u64 = 8192;
fn read_dropped(files: &[PathBuf]) -> Result<Vec<String>, String> {
    if files.is_empty() || files.len() > 3 {
        return Err("Soltá de uno a tres archivos.".into());
    }
    let mut remaining = LIMIT;
    let mut output = Vec::new();
    for path in files {
        let err = "Solo se admite texto UTF-8 de hasta 8 KiB en total. Podés enviar las rutas.";
        if path.to_string_lossy().starts_with(r"\\")
            || !fs::symlink_metadata(path).map_err(|_| err)?.is_file()
        {
            return Err(err.into());
        }
        let mut text = String::new();
        fs::File::open(path)
            .map_err(|_| err)?
            .take(remaining + 1)
            .read_to_string(&mut text)
            .map_err(|_| err)?;
        if text.len() as u64 > remaining || text.contains('\0') {
            return Err(err.into());
        }
        remaining -= text.len() as u64;
        output.push(text);
    }
    Ok(output)
}

// Only the latest native drop in this window can be read, and only on explicit submit.
#[tauri::command]
pub async fn sphere_text(
    window: WebviewWindow,
    paths: Vec<PathBuf>,
    drops: tauri::State<'_, Drops>,
) -> Result<Vec<String>, String> {
    let files = drops
        .0
        .lock()
        .map_err(|_| "No se pudo leer la selección.")?;
    if window.label() != "sphere" || *files != paths {
        return Err("Volvé a soltar los archivos.".into());
    }
    read_dropped(&files)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_secondary_monitor_and_edges() {
        assert_eq!(clamp_anchor(-1700, -1920, 1920, 324), -1920);
        assert_eq!(clamp_anchor(2000, 0, 1920, 324), 1596);
        assert_eq!(clamp_anchor(910, 0, 1920, 324), 586);
    }
    #[test]
    fn drop_limited_to_small_text() {
        let path = std::env::temp_dir().join(format!("koda-sphere-{}.txt", std::process::id()));
        let paths = std::slice::from_ref(&path);
        fs::write(&path, "revisar").unwrap();
        assert_eq!(read_dropped(paths).unwrap(), vec!["revisar"]);
        fs::write(&path, "a\0b").unwrap();
        assert!(read_dropped(paths).is_err());
        fs::write(&path, "a".repeat(8193)).unwrap();
        assert!(read_dropped(paths).is_err());
        fs::remove_file(path).unwrap();
    }
}
