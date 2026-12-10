use crate::archive::{parse_trstudio, serialize_trstudio};
use crate::db::{Database, PrinterProfileInput};
use crate::document::validate_document;
use crate::state::{AppState, TrsResponse};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

const MAX_DOCUMENT_JSON_BYTES: usize = 10 * 1024 * 1024;

pub fn validate_window_title(title: &str) -> Result<(), &'static str> {
    if title.len() > 512 {
        return Err("INVALID_TITLE");
    }
    if title == "Thermal Receipt Studio" || title.starts_with("Thermal Receipt Studio - ") {
        if title.len() == "Thermal Receipt Studio - ".len() {
            return Err("INVALID_TITLE");
        }
        return Ok(());
    }
    Err("INVALID_TITLE")
}

pub fn resolve_user_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .data_dir()
        .map_err(|err| format!("Gagal menentukan direktori data pengguna: {err}"))?;
    let target = base_dir.join("ThermalReceiptStudio");
    fs::create_dir_all(&target)
        .map_err(|err| format!("Gagal membuat direktori data pengguna: {err}"))?;
    Ok(target)
}

fn with_db<T>(
    app: &AppHandle,
    state: &AppState,
    f: impl FnOnce(&Database) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state
        .db
        .lock()
        .map_err(|_| "Kunci database internal terganggu.".to_string())?;
    if guard.is_none() {
        let dir = resolve_user_data_dir(app)?;
        let db_path = dir.join("studio.db");
        *guard = Some(Database::open(&db_path)?);
    }
    let db = guard.as_ref().expect("database initialized");
    f(db)
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.trstudio");
    let temp_name = format!("{file_name}.{}.tmp", uuid::Uuid::new_v4());
    let temp_path = target.with_file_name(temp_name);

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Gagal menulis file sementara: {err}"));
    }

    if let Err(err) = fs::rename(&temp_path, target) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Gagal menyimpan file secara atomik: {err}"));
    }

    Ok(())
}

fn ensure_trstudio_extension(path: PathBuf) -> PathBuf {
    let is_trstudio = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("trstudio"))
        .unwrap_or(false);
    if is_trstudio {
        path
    } else {
        let mut os = path.into_os_string();
        os.push(".trstudio");
        PathBuf::from(os)
    }
}

#[tauri::command]
pub fn trs_get_version(app: AppHandle) -> TrsResponse<String> {
    TrsResponse::success(app.package_info().version.to_string())
}

#[tauri::command]
pub fn trs_get_user_data_dir(app: AppHandle) -> TrsResponse<String> {
    match resolve_user_data_dir(&app) {
        Ok(path) => TrsResponse::success(path.to_string_lossy().into_owned()),
        Err(msg) => TrsResponse::fail("USER_DATA_DIR_FAILED", Some(msg)),
    }
}

#[tauri::command]
pub fn trs_set_window_title(app: AppHandle, title: String) -> TrsResponse<bool> {
    if let Err(code) = validate_window_title(&title) {
        return TrsResponse::fail(code, Some("Judul jendela tidak valid.".to_string()));
    }
    match app.get_webview_window("main") {
        Some(win) => match win.set_title(&title) {
            Ok(()) => TrsResponse::success(true),
            Err(err) => TrsResponse::fail("WINDOW_TITLE_FAILED", Some(err.to_string())),
        },
        None => TrsResponse::fail(
            "WINDOW_NOT_FOUND",
            Some("Jendela utama tidak ditemukan.".to_string()),
        ),
    }
}

#[tauri::command]
pub async fn trs_open_document(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TrsResponse<Value>, ()> {
    let last_open_dir = with_db(&app, &state, |db| db.get_preference("lastOpenDir"))
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(PathBuf::from))
        .filter(|p| p.exists());

    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Buka dokumen struk")
        .add_filter("Thermal Receipt Studio", &["trstudio"]);
    if let Some(dir) = last_open_dir {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_file(move |picked| {
        let _ = tx.send(picked);
    });

    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .unwrap_or(None);

    let Some(file_path) = picked else {
        return Ok(TrsResponse::success(Value::Null));
    };

    let Ok(path_buf) = file_path.into_path() else {
        return Ok(TrsResponse::fail(
            "FILE_INVALID",
            Some("Path file tidak didukung pada platform ini.".to_string()),
        ));
    };

    let raw_bytes = match fs::read(&path_buf) {
        Ok(b) => b,
        Err(err) => {
            return Ok(TrsResponse::fail(
                "FILE_INVALID",
                Some(format!("Gagal membaca file: {err}")),
            ));
        }
    };

    let parsed = match parse_trstudio(&raw_bytes) {
        Ok(p) => p,
        Err(err) => return Ok(TrsResponse::fail("FILE_INVALID", Some(err))),
    };

    let path_str = path_buf.to_string_lossy().into_owned();
    let title = parsed
        .document
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Tanpa Judul")
        .to_string();
    let paper_width = parsed
        .document
        .get("paperWidthMm")
        .and_then(Value::as_i64)
        .unwrap_or(58);

    let _ = with_db(&app, &state, |db| {
        if let Some(parent) = path_buf.parent() {
            let _ = db.set_preference(
                "lastOpenDir",
                &Value::String(parent.to_string_lossy().into_owned()),
            );
        }
        let _ = db.add_recent_file(&path_str, &title, paper_width);
        Ok(())
    });

    Ok(TrsResponse::success(json!({
        "document": parsed.document,
        "path": path_str
    })))
}

#[tauri::command]
pub async fn trs_save_document(
    app: AppHandle,
    state: State<'_, AppState>,
    document: Value,
    mode: String,
    file_path: Option<String>,
) -> Result<TrsResponse<Value>, ()> {
    if mode != "save" && mode != "saveAs" {
        return Ok(TrsResponse::fail("INVALID_ARGS", None));
    }
    if let Err(err) = validate_document(&document) {
        return Ok(TrsResponse::fail("SAVE_FAILED", Some(err)));
    }

    let serialized_size = serde_json::to_vec(&document)
        .map(|v| v.len())
        .unwrap_or(usize::MAX);
    if serialized_size > MAX_DOCUMENT_JSON_BYTES {
        return Ok(TrsResponse::fail("DOCUMENT_TOO_LARGE", None));
    }

    let existing_path = if mode == "saveAs" {
        None
    } else {
        file_path.filter(|p| !p.trim().is_empty()).map(PathBuf::from)
    };

    let target_path = if let Some(p) = existing_path {
        p
    } else {
        let last_open_dir = with_db(&app, &state, |db| db.get_preference("lastOpenDir"))
            .ok()
            .flatten()
            .and_then(|v| v.as_str().map(PathBuf::from))
            .filter(|p| p.exists());

        let dialog_title = if mode == "saveAs" {
            "Simpan dokumen sebagai"
        } else {
            "Simpan dokumen struk"
        };

        let (tx, rx) = std::sync::mpsc::channel();
        let mut dialog = app
            .dialog()
            .file()
            .set_title(dialog_title)
            .set_file_name("Struk baru.trstudio")
            .add_filter("Thermal Receipt Studio", &["trstudio"]);
        if let Some(dir) = last_open_dir {
            dialog = dialog.set_directory(dir);
        }
        dialog.save_file(move |picked| {
            let _ = tx.send(picked);
        });

        let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
            .await
            .unwrap_or(None);

        let Some(picked_file) = picked else {
            return Ok(TrsResponse::success(Value::Null));
        };
        let Ok(picked_buf) = picked_file.into_path() else {
            return Ok(TrsResponse::fail(
                "SAVE_FAILED",
                Some("Path penyimpanan tidak didukung pada platform ini.".to_string()),
            ));
        };
        ensure_trstudio_extension(picked_buf)
    };

    let bytes = match serialize_trstudio(&document, None) {
        Ok(b) => b,
        Err(err) => return Ok(TrsResponse::fail("SAVE_FAILED", Some(err))),
    };

    if let Err(err) = atomic_write_bytes(&target_path, &bytes) {
        return Ok(TrsResponse::fail("SAVE_FAILED", Some(err)));
    }

    let path_str = target_path.to_string_lossy().into_owned();
    let title = document
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Tanpa Judul")
        .to_string();
    let paper_width = document
        .get("paperWidthMm")
        .and_then(Value::as_i64)
        .unwrap_or(58);

    let _ = with_db(&app, &state, |db| {
        let _ = db.add_recent_file(&path_str, &title, paper_width);
        let _ = db.clear_recovery_snapshot();
        if let Some(parent) = target_path.parent() {
            let _ = db.set_preference(
                "lastOpenDir",
                &Value::String(parent.to_string_lossy().into_owned()),
            );
        }
        Ok(())
    });

    Ok(TrsResponse::success(json!({ "path": path_str })))
}

#[tauri::command]
pub fn trs_list_printers() -> TrsResponse<Vec<Value>> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_3",
        Some("Enumerasi printer native Windows akan diimplementasikan pada Tahap 3 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_print_via_driver(
    _escpos_bytes: Vec<u8>,
    paper_width_mm: u16,
    printer_name: String,
) -> TrsResponse<Value> {
    if ![58, 80].contains(&paper_width_mm) || printer_name.len() > 512 {
        return TrsResponse::fail("INVALID_ARGS", Some("Parameter cetak tidak valid.".to_string()));
    }
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_3",
        Some("Cetak RAW via winspool.Drv akan diimplementasikan pada Tahap 3 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_get_preferences(app: AppHandle, state: State<'_, AppState>) -> TrsResponse<Value> {
    match with_db(&app, &state, |db| db.get_all_preferences()) {
        Ok(map) => TrsResponse::success(Value::Object(map)),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_set_preference(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> TrsResponse<bool> {
    if key.is_empty() {
        return TrsResponse::fail("INVALID_ARGS", Some("Key preferensi kosong.".to_string()));
    }
    match with_db(&app, &state, |db| db.set_preference(&key, &value)) {
        Ok(()) => TrsResponse::success(true),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_get_printer_profile(app: AppHandle, state: State<'_, AppState>) -> TrsResponse<Value> {
    match with_db(&app, &state, |db| db.get_printer_profile("default")) {
        Ok(Some(profile)) => match serde_json::to_value(profile) {
            Ok(v) => TrsResponse::success(v),
            Err(err) => TrsResponse::fail("DB_ERROR", Some(err.to_string())),
        },
        Ok(None) => TrsResponse::success(Value::Null),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_save_printer_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    profile: Value,
) -> TrsResponse<bool> {
    let Ok(input) = serde_json::from_value::<PrinterProfileInput>(profile) else {
        return TrsResponse::fail("INVALID_ARGS", Some("Profil printer harus objek valid.".to_string()));
    };
    match with_db(&app, &state, |db| db.save_printer_profile(&input)) {
        Ok(()) => TrsResponse::success(true),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_save_recovery_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    document: Value,
    file_path: Option<String>,
) -> TrsResponse<bool> {
    if !document.is_object() {
        return TrsResponse::fail("INVALID_ARGS", Some("Dokumen recovery harus objek.".to_string()));
    }
    match with_db(&app, &state, |db| {
        db.save_recovery_snapshot(&document, file_path.as_deref())
    }) {
        Ok(()) => TrsResponse::success(true),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_get_recovery_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
) -> TrsResponse<Value> {
    match with_db(&app, &state, |db| db.get_recovery_snapshot()) {
        Ok(Some(snap)) => match serde_json::to_value(snap) {
            Ok(v) => TrsResponse::success(v),
            Err(err) => TrsResponse::fail("DB_ERROR", Some(err.to_string())),
        },
        Ok(None) => TrsResponse::success(Value::Null),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[tauri::command]
pub fn trs_clear_recovery_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
) -> TrsResponse<bool> {
    match with_db(&app, &state, |db| db.clear_recovery_snapshot()) {
        Ok(()) => TrsResponse::success(true),
        Err(err) => TrsResponse::fail("DB_ERROR", Some(err)),
    }
}

#[cfg(test)]
mod tests {
    use super::{atomic_write_bytes, ensure_trstudio_extension, validate_window_title};
    use std::fs;
    use std::path::PathBuf;

    #[test]
    fn accepts_valid_titles() {
        assert!(validate_window_title("Thermal Receipt Studio").is_ok());
        assert!(validate_window_title("Thermal Receipt Studio - Struk Toko").is_ok());
    }

    #[test]
    fn rejects_invalid_titles() {
        assert!(validate_window_title("Other App").is_err());
        assert!(validate_window_title("Thermal Receipt Studio - ").is_err());
        let too_long = format!("Thermal Receipt Studio - {}", "a".repeat(500));
        assert!(validate_window_title(&too_long).is_err());
    }

    #[test]
    fn appends_trstudio_extension_when_missing() {
        assert_eq!(
            ensure_trstudio_extension(PathBuf::from("C:\\struk")),
            PathBuf::from("C:\\struk.trstudio")
        );
        assert_eq!(
            ensure_trstudio_extension(PathBuf::from("C:\\struk.TRSTUDIO")),
            PathBuf::from("C:\\struk.TRSTUDIO")
        );
    }

    #[test]
    fn atomic_write_writes_and_overwrites_cleanly() {
        let dir = std::env::temp_dir().join(format!("trs_atomic_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("test.trstudio");

        atomic_write_bytes(&target, b"first").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");

        atomic_write_bytes(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");

        let _ = fs::remove_dir_all(&dir);
    }
}
