use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrinterProfile {
    #[serde(default = "default_profile_id")]
    pub id: String,
    pub mode: String,
    pub driver_name: Option<String>,
    pub raw_host: Option<String>,
    pub raw_port: Option<i64>,
    pub is_default: bool,
    pub updated_at: String,
}

fn default_profile_id() -> String {
    "default".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrinterProfileInput {
    pub id: Option<String>,
    pub mode: Option<String>,
    pub driver_name: Option<String>,
    pub raw_host: Option<String>,
    pub raw_port: Option<i64>,
    pub is_default: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub title: String,
    pub paper_width: i64,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySnapshot {
    pub document: Value,
    pub file_path: Option<String>,
    pub updated_at: String,
}

pub struct Database {
    conn: Connection,
}

impl Database {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                fs::create_dir_all(parent)
                    .map_err(|err| format!("Gagal membuat folder database: {err}"))?;
            }
        }

        let conn = match Self::try_open_file(db_path) {
            Ok(c) => c,
            Err(_) => {
                if db_path.exists() {
                    let backup = format!(
                        "{}.corrupt.{}",
                        db_path.to_string_lossy(),
                        Utc::now().timestamp_millis()
                    );
                    let _ = fs::rename(db_path, backup);
                }
                Self::try_open_file(db_path).map_err(|err| {
                    format!("Gagal menginisialisasi database SQLite: {err}")
                })?
            }
        };

        let mut db = Self { conn };
        db.run_migrations()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|err| format!("Gagal membuka SQLite in-memory: {err}"))?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|err| format!("Gagal mengatur PRAGMA SQLite: {err}"))?;
        let mut db = Self { conn };
        db.run_migrations()?;
        Ok(db)
    }

    fn try_open_file(db_path: &Path) -> Result<Connection, rusqlite::Error> {
        let conn = Connection::open(db_path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA quick_check;")?;
        Ok(conn)
    }

    fn run_migrations(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );",
            )
            .map_err(|err| format!("Gagal membuat tabel schema_migrations: {err}"))?;

        let has_v1: Option<i64> = self
            .conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| format!("Gagal membaca versi migrasi: {err}"))?;

        if has_v1.is_none() {
            self.conn
                .execute_batch(
                    "CREATE TABLE IF NOT EXISTS preferences (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS printer_profiles (
                        id TEXT PRIMARY KEY,
                        mode TEXT NOT NULL,
                        driver_name TEXT,
                        raw_host TEXT,
                        raw_port INTEGER,
                        is_default INTEGER DEFAULT 1,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS recent_files (
                        path TEXT PRIMARY KEY,
                        title TEXT NOT NULL,
                        paper_width INTEGER NOT NULL,
                        last_opened_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS recovery_snapshots (
                        id TEXT PRIMARY KEY,
                        document_json TEXT NOT NULL,
                        file_path TEXT,
                        updated_at TEXT NOT NULL
                    );",
                )
                .map_err(|err| format!("Gagal menjalankan migrasi v1: {err}"))?;

            let now = Utc::now().to_rfc3339();
            self.conn
                .execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?1)",
                    params![now],
                )
                .map_err(|err| format!("Gagal mencatat versi migrasi v1: {err}"))?;
        }

        Ok(())
    }

    pub fn get_preference(&self, key: &str) -> Result<Option<Value>, String> {
        if key.is_empty() {
            return Err("Key preferensi harus tidak kosong.".to_string());
        }
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM preferences WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| format!("Gagal membaca preferensi: {err}"))?;

        Ok(raw.map(|text| serde_json::from_str(&text).unwrap_or(Value::String(text))))
    }

    pub fn set_preference(&self, key: &str, value: &Value) -> Result<(), String> {
        if key.is_empty() {
            return Err("Key preferensi harus tidak kosong.".to_string());
        }
        let serialized = serde_json::to_string(value)
            .map_err(|err| format!("Gagal serialisasi preferensi: {err}"))?;
        let now = Utc::now().to_rfc3339();
        self.conn
            .execute(
                "INSERT INTO preferences (key, value, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![key, serialized, now],
            )
            .map_err(|err| format!("Gagal menyimpan preferensi: {err}"))?;
        Ok(())
    }

    pub fn get_all_preferences(&self) -> Result<Map<String, Value>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM preferences")
            .map_err(|err| format!("Gagal menyiapkan query preferensi: {err}"))?;

        let rows = stmt
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let raw: String = row.get(1)?;
                Ok((key, raw))
            })
            .map_err(|err| format!("Gagal mengambil preferensi: {err}"))?;

        let mut map = Map::new();
        for item in rows {
            let (key, raw) = item.map_err(|err| format!("Gagal membaca baris preferensi: {err}"))?;
            let parsed = serde_json::from_str(&raw).unwrap_or(Value::String(raw));
            map.insert(key, parsed);
        }
        Ok(map)
    }

    pub fn get_printer_profile(&self, id: &str) -> Result<Option<PrinterProfile>, String> {
        let row = self
            .conn
            .query_row(
                "SELECT id, mode, driver_name, raw_host, raw_port, is_default, updated_at
                 FROM printer_profiles WHERE id = ?1",
                params![id],
                |r| {
                    let is_def: i64 = r.get(5)?;
                    Ok(PrinterProfile {
                        id: r.get(0)?,
                        mode: r.get(1)?,
                        driver_name: r.get(2)?,
                        raw_host: r.get(3)?,
                        raw_port: r.get(4)?,
                        is_default: is_def != 0,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|err| format!("Gagal membaca profil printer: {err}"))?;
        Ok(row)
    }

    pub fn save_printer_profile(&self, input: &PrinterProfileInput) -> Result<(), String> {
        let id = input
            .id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("default");
        let mode = if input.mode.as_deref() == Some("raw") {
            "raw"
        } else {
            "driver"
        };
        let driver_name = input.driver_name.as_deref().unwrap_or("");
        let raw_host = input.raw_host.as_deref().unwrap_or("127.0.0.1");
        let raw_port = input.raw_port.unwrap_or(9100);
        let is_default = if input.is_default == Some(false) { 0 } else { 1 };
        let now = Utc::now().to_rfc3339();

        self.conn
            .execute(
                "INSERT INTO printer_profiles (id, mode, driver_name, raw_host, raw_port, is_default, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                   mode = excluded.mode,
                   driver_name = excluded.driver_name,
                   raw_host = excluded.raw_host,
                   raw_port = excluded.raw_port,
                   is_default = excluded.is_default,
                   updated_at = excluded.updated_at",
                params![id, mode, driver_name, raw_host, raw_port, is_default, now],
            )
            .map_err(|err| format!("Gagal menyimpan profil printer: {err}"))?;
        Ok(())
    }

    pub fn add_recent_file(
        &self,
        file_path: &str,
        title: &str,
        paper_width: i64,
    ) -> Result<(), String> {
        if file_path.is_empty() {
            return Err("Path file harus string tidak kosong.".to_string());
        }
        let now = Utc::now().to_rfc3339();
        let safe_title = if title.is_empty() { "Tanpa Judul" } else { title };
        self.conn
            .execute(
                "INSERT INTO recent_files (path, title, paper_width, last_opened_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(path) DO UPDATE SET
                   title = excluded.title,
                   paper_width = excluded.paper_width,
                   last_opened_at = excluded.last_opened_at",
                params![file_path, safe_title, paper_width, now],
            )
            .map_err(|err| format!("Gagal menambah recent file: {err}"))?;

        self.conn
            .execute_batch(
                "DELETE FROM recent_files
                 WHERE path NOT IN (
                   SELECT path FROM recent_files ORDER BY last_opened_at DESC LIMIT 20
                 );",
            )
            .map_err(|err| format!("Gagal membatasi recent files: {err}"))?;
        Ok(())
    }

    pub fn get_recent_files(&self, limit: i64) -> Result<Vec<RecentFile>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT path, title, paper_width, last_opened_at
                 FROM recent_files
                 ORDER BY last_opened_at DESC
                 LIMIT ?1",
            )
            .map_err(|err| format!("Gagal menyiapkan query recent files: {err}"))?;

        let rows = stmt
            .query_map(params![limit.max(1)], |row| {
                Ok(RecentFile {
                    path: row.get(0)?,
                    title: row.get(1)?,
                    paper_width: row.get(2)?,
                    last_opened_at: row.get(3)?,
                })
            })
            .map_err(|err| format!("Gagal membaca recent files: {err}"))?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item.map_err(|err| format!("Gagal membaca baris recent file: {err}"))?);
        }
        Ok(list)
    }

    pub fn save_recovery_snapshot(
        &self,
        document: &Value,
        file_path: Option<&str>,
    ) -> Result<(), String> {
        if !document.is_object() {
            return Err("Dokumen recovery harus berupa objek.".to_string());
        }
        let serialized = serde_json::to_string(document)
            .map_err(|err| format!("Gagal serialisasi recovery snapshot: {err}"))?;
        let now = Utc::now().to_rfc3339();
        self.conn
            .execute(
                "INSERT INTO recovery_snapshots (id, document_json, file_path, updated_at)
                 VALUES ('active', ?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET
                   document_json = excluded.document_json,
                   file_path = excluded.file_path,
                   updated_at = excluded.updated_at",
                params![serialized, file_path, now],
            )
            .map_err(|err| format!("Gagal menyimpan recovery snapshot: {err}"))?;
        Ok(())
    }

    pub fn get_recovery_snapshot(&self) -> Result<Option<RecoverySnapshot>, String> {
        let row: Option<(String, Option<String>, String)> = self
            .conn
            .query_row(
                "SELECT document_json, file_path, updated_at FROM recovery_snapshots WHERE id = 'active'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|err| format!("Gagal membaca recovery snapshot: {err}"))?;

        let Some((doc_json, file_path, updated_at)) = row else {
            return Ok(None);
        };
        match serde_json::from_str::<Value>(&doc_json) {
            Ok(document) => Ok(Some(RecoverySnapshot {
                document,
                file_path,
                updated_at,
            })),
            Err(_) => Ok(None),
        }
    }

    pub fn clear_recovery_snapshot(&self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM recovery_snapshots WHERE id = 'active'", [])
            .map_err(|err| format!("Gagal menghapus recovery snapshot: {err}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preferences_roundtrip_and_upsert() {
        let db = Database::open_in_memory().unwrap();
        db.set_preference("zoom", &json!(120)).unwrap();
        db.set_preference("guides", &json!(true)).unwrap();
        db.set_preference("zoom", &json!(140)).unwrap();

        assert_eq!(db.get_preference("zoom").unwrap(), Some(json!(140)));
        assert_eq!(db.get_preference("missing").unwrap(), None);

        let all = db.get_all_preferences().unwrap();
        assert_eq!(all.get("zoom"), Some(&json!(140)));
        assert_eq!(all.get("guides"), Some(&json!(true)));
    }

    #[test]
    fn printer_profile_and_recent_files_lifecycle() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.get_printer_profile("default").unwrap(), None);

        db.save_printer_profile(&PrinterProfileInput {
            id: Some("default".into()),
            mode: Some("driver".into()),
            driver_name: Some("POS-58".into()),
            raw_host: None,
            raw_port: None,
            is_default: Some(true),
        })
        .unwrap();

        let profile = db.get_printer_profile("default").unwrap().unwrap();
        assert_eq!(profile.mode, "driver");
        assert_eq!(profile.driver_name.as_deref(), Some("POS-58"));

        for i in 0..25 {
            db.add_recent_file(&format!("C:\\struk-{i}.trstudio"), "Struk", 58)
                .unwrap();
        }
        let recents = db.get_recent_files(30).unwrap();
        assert_eq!(recents.len(), 20);
    }

    #[test]
    fn recovery_snapshot_save_load_and_clear() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.get_recovery_snapshot().unwrap(), None);

        let doc = json!({ "schemaVersion": 1, "paperWidthMm": 58, "blocks": [] });
        db.save_recovery_snapshot(&doc, Some("C:\\temp.trstudio")).unwrap();

        let loaded = db.get_recovery_snapshot().unwrap().unwrap();
        assert_eq!(loaded.document, doc);
        assert_eq!(loaded.file_path.as_deref(), Some("C:\\temp.trstudio"));

        db.clear_recovery_snapshot().unwrap();
        assert_eq!(db.get_recovery_snapshot().unwrap(), None);
    }

    #[test]
    fn corrupt_database_file_is_backed_up_and_recreated() {
        let temp_dir = std::env::temp_dir().join(format!("trs_corrupt_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("studio.db");
        fs::write(&db_path, b"not-a-sqlite-file").unwrap();

        let db = Database::open(&db_path).unwrap();
        db.set_preference("zoom", &json!(100)).unwrap();
        assert_eq!(db.get_preference("zoom").unwrap(), Some(json!(100)));

        let backups: Vec<_> = fs::read_dir(&temp_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt."))
            .collect();
        assert_eq!(backups.len(), 1);

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
