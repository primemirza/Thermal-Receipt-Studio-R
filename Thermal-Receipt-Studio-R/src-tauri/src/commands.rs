use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrsResponse<T: Serialize> {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl<T: Serialize> TrsResponse<T> {
    pub fn success(value: T) -> Self {
        Self {
            ok: true,
            value: Some(value),
            error: None,
            message: None,
        }
    }

    pub fn fail(error: impl Into<String>, message: Option<String>) -> Self {
        Self {
            ok: false,
            value: None,
            error: Some(error.into()),
            message,
        }
    }
}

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
        None => TrsResponse::fail("WINDOW_NOT_FOUND", Some("Jendela utama tidak ditemukan.".to_string())),
    }
}

#[tauri::command]
pub fn trs_open_document() -> TrsResponse<Value> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Buka dokumen .trstudio akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_save_document(
    document: Value,
    mode: String,
    _file_path: Option<String>,
) -> TrsResponse<Value> {
    if !document.is_object() || (mode != "save" && mode != "saveAs") {
        return TrsResponse::fail("INVALID_ARGS", Some("Argumen simpan dokumen tidak valid.".to_string()));
    }
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Simpan dokumen .trstudio akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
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
pub fn trs_get_preferences() -> TrsResponse<Value> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Preferensi SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_set_preference(key: String, _value: Value) -> TrsResponse<bool> {
    if key.is_empty() {
        return TrsResponse::fail("INVALID_ARGS", Some("Key preferensi kosong.".to_string()));
    }
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Preferensi SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_get_printer_profile() -> TrsResponse<Value> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Profil printer SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_save_printer_profile(profile: Value) -> TrsResponse<bool> {
    if !profile.is_object() {
        return TrsResponse::fail("INVALID_ARGS", Some("Profil printer harus objek.".to_string()));
    }
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Profil printer SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_save_recovery_snapshot(document: Value, _file_path: Option<String>) -> TrsResponse<bool> {
    if !document.is_object() {
        return TrsResponse::fail("INVALID_ARGS", Some("Dokumen recovery harus objek.".to_string()));
    }
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Recovery snapshot SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_get_recovery_snapshot() -> TrsResponse<Value> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Recovery snapshot SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[tauri::command]
pub fn trs_clear_recovery_snapshot() -> TrsResponse<bool> {
    TrsResponse::fail(
        "NOT_IMPLEMENTED_PHASE_2",
        Some("Recovery snapshot SQLite akan diimplementasikan pada Tahap 2 migrasi.".to_string()),
    )
}

#[cfg(test)]
mod tests {
    use super::validate_window_title;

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
}
