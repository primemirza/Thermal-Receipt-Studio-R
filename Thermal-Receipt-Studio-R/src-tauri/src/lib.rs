mod archive;
mod commands;
mod db;
mod document;
mod state;

use state::AppState;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, Url};

pub fn is_allowed_navigation(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "about" => url.as_str() == "about:blank",
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost")),
        _ => false,
    }
}

fn build_app_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let menu_new = MenuItemBuilder::with_id("menu:new", "Template Baru")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let menu_open = MenuItemBuilder::with_id("menu:open", "Buka...")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let menu_save = MenuItemBuilder::with_id("menu:save", "Simpan")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let menu_save_as = MenuItemBuilder::with_id("menu:saveAs", "Simpan Sebagai...")
        .accelerator("CmdOrCtrl+Shift+S")
        .build(app)?;
    let menu_quit = MenuItemBuilder::with_id("menu:quit", "Keluar")
        .accelerator("Alt+F4")
        .build(app)?;

    let file_submenu = SubmenuBuilder::new(app, "File")
        .item(&menu_new)
        .item(&menu_open)
        .separator()
        .item(&menu_save)
        .item(&menu_save_as)
        .separator()
        .item(&menu_quit)
        .build()?;

    let menu_undo = MenuItemBuilder::with_id("menu:undo", "Urungkan")
        .accelerator("CmdOrCtrl+Z")
        .build(app)?;
    let menu_redo = MenuItemBuilder::with_id("menu:redo", "Ulangi")
        .accelerator("CmdOrCtrl+Y")
        .build(app)?;

    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .item(&menu_undo)
        .item(&menu_redo)
        .build()?;

    let menu_devtools = MenuItemBuilder::with_id("menu:devtools", "Developer Tools")
        .accelerator("F12")
        .build(app)?;
    let menu_reload = MenuItemBuilder::with_id("menu:reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let menu_zoom_in = MenuItemBuilder::with_id("menu:zoomIn", "Perbesar")
        .accelerator("CmdOrCtrl+Equal")
        .build(app)?;
    let menu_zoom_out = MenuItemBuilder::with_id("menu:zoomOut", "Perkecil")
        .accelerator("CmdOrCtrl+Minus")
        .build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "Tampilan")
        .item(&menu_devtools)
        .item(&menu_reload)
        .separator()
        .item(&menu_zoom_in)
        .item(&menu_zoom_out)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&file_submenu, &edit_submenu, &view_submenu])
        .build()
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "menu:new" => {
            let _ = app.emit("menu:action", "new");
        }
        "menu:open" => {
            let _ = app.emit("menu:action", "open");
        }
        "menu:save" => {
            let _ = app.emit("menu:action", "save");
        }
        "menu:saveAs" => {
            let _ = app.emit("menu:action", "saveAs");
        }
        "menu:undo" => {
            let _ = app.emit("menu:action", "undo");
        }
        "menu:redo" => {
            let _ = app.emit("menu:action", "redo");
        }
        "menu:zoomIn" => {
            let _ = app.emit("menu:action", "zoomIn");
        }
        "menu:zoomOut" => {
            let _ = app.emit("menu:action", "zoomOut");
        }
        "menu:devtools" => {
            if let Some(win) = app.get_webview_window("main") {
                if win.is_devtools_open() {
                    win.close_devtools();
                } else {
                    win.open_devtools();
                }
            }
        }
        "menu:reload" => {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval("window.location.reload()");
            }
        }
        "menu:quit" => {
            app.exit(0);
        }
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::new())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let menu = build_app_menu(app.handle())?;
            app.set_menu(menu)?;

            let win_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "Main window config missing"))?;

            WebviewWindowBuilder::from_config(app.handle(), &win_config)?
                .on_navigation(|url| is_allowed_navigation(url))
                .on_new_window(|_url, _features| NewWindowResponse::Deny)
                .build()?;

            Ok(())
        })
        .on_menu_event(|app, event| {
            handle_menu_event(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            commands::trs_get_version,
            commands::trs_get_user_data_dir,
            commands::trs_set_window_title,
            commands::trs_open_document,
            commands::trs_save_document,
            commands::trs_list_printers,
            commands::trs_print_via_driver,
            commands::trs_get_preferences,
            commands::trs_set_preference,
            commands::trs_get_printer_profile,
            commands::trs_save_printer_profile,
            commands::trs_save_recovery_snapshot,
            commands::trs_get_recovery_snapshot,
            commands::trs_clear_recovery_snapshot,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Thermal Receipt Studio (Tauri)");
}

#[cfg(test)]
mod tests {
    use super::is_allowed_navigation;
    use tauri::Url;

    #[test]
    fn blocks_external_urls_and_allows_local_tauri() {
        assert!(is_allowed_navigation(&Url::parse("tauri://localhost/renderer/index.html").unwrap()));
        assert!(is_allowed_navigation(&Url::parse("https://tauri.localhost/renderer/index.html").unwrap()));
        assert!(is_allowed_navigation(&Url::parse("http://tauri.localhost/renderer/index.html").unwrap()));
        assert!(is_allowed_navigation(&Url::parse("about:blank").unwrap()));
        assert!(!is_allowed_navigation(&Url::parse("https://example.com").unwrap()));
        assert!(!is_allowed_navigation(&Url::parse("file:///etc/passwd").unwrap()));
    }
}
