use crate::document::validate_document;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const MAX_ARCHIVE_BYTES: usize = 25 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 100;
pub const MAX_ENTRY_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrstudioManifest {
    pub app: String,
    pub format_version: i64,
    pub created_at: String,
    pub modified_at: String,
    pub document: String,
    pub assets: Vec<Value>,
    pub preview: Option<Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedTrstudio {
    pub document: Value,
    pub manifest: TrstudioManifest,
}

pub fn is_safe_entry_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('/') || name.contains('\\') {
        return false;
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    name.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

pub fn create_zip(entries: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    if entries.is_empty() || entries.len() > MAX_ENTRIES {
        return Err("Jumlah entri arsip tidak valid.".to_string());
    }
    let mut seen = HashSet::new();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    for (name, data) in entries {
        if !is_safe_entry_name(name) || !seen.insert(*name) {
            return Err("Nama entri arsip tidak aman.".to_string());
        }
        if data.len() > MAX_ENTRY_BYTES {
            return Err("Ukuran entri terlalu besar.".to_string());
        }
        writer
            .start_file(*name, options)
            .map_err(|err| format!("Gagal menulis header ZIP: {err}"))?;
        writer
            .write_all(data)
            .map_err(|err| format!("Gagal menulis data ZIP: {err}"))?;
    }

    let cursor = writer
        .finish()
        .map_err(|err| format!("Gagal menyelesaikan arsip ZIP: {err}"))?;
    let out = cursor.into_inner();
    if out.len() > MAX_ARCHIVE_BYTES {
        return Err("Ukuran arsip terlalu besar.".to_string());
    }
    Ok(out)
}

pub fn read_zip(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    if bytes.len() < 22 || bytes.len() > MAX_ARCHIVE_BYTES {
        return Err("Ukuran arsip tidak valid.".to_string());
    }

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Struktur ZIP tidak lengkap atau rusak.".to_string())?;

    let count = archive.len();
    if count == 0 || count > MAX_ENTRIES {
        return Err("Direktori ZIP tidak valid.".to_string());
    }

    let mut entries = HashMap::new();
    for i in 0..count {
        let file = archive
            .by_index(i)
            .map_err(|_| "Entri ZIP rusak.".to_string())?;

        if file.encrypted()
            || !matches!(
                file.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || file.size() > MAX_ENTRY_BYTES as u64
        {
            return Err("Entri ZIP tidak didukung atau terlalu besar.".to_string());
        }

        let name = file.name().to_string();
        if !is_safe_entry_name(&name) || entries.contains_key(&name) {
            return Err("Nama entri ZIP tidak aman atau duplikat.".to_string());
        }

        let expected_size = file.size();
        let mut data = Vec::with_capacity(expected_size.min(MAX_ENTRY_BYTES as u64) as usize);
        file.take((MAX_ENTRY_BYTES + 1) as u64)
            .read_to_end(&mut data)
            .map_err(|_| "Checksum atau ukuran entri ZIP tidak cocok.".to_string())?;

        if data.len() > MAX_ENTRY_BYTES || data.len() as u64 != expected_size {
            return Err("Checksum atau ukuran entri ZIP tidak cocok.".to_string());
        }

        entries.insert(name, data);
    }

    Ok(entries)
}

pub fn serialize_trstudio(doc: &Value, now: Option<DateTime<Utc>>) -> Result<Vec<u8>, String> {
    validate_document(doc)?;
    let ts = now.unwrap_or_else(Utc::now);
    let iso = ts.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let manifest = TrstudioManifest {
        app: "thermal-receipt-studio".to_string(),
        format_version: 1,
        created_at: iso.clone(),
        modified_at: iso,
        document: "document.json".to_string(),
        assets: Vec::new(),
        preview: None,
    };
    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|err| format!("Gagal serialisasi manifest: {err}"))?;
    let document_json = serde_json::to_string_pretty(doc)
        .map_err(|err| format!("Gagal serialisasi dokumen: {err}"))?;

    create_zip(&[
        ("manifest.json", manifest_json.as_bytes()),
        ("document.json", document_json.as_bytes()),
    ])
}

pub fn parse_trstudio(bytes: &[u8]) -> Result<ParsedTrstudio, String> {
    let entries = read_zip(bytes)?;
    let Some(manifest_bytes) = entries.get("manifest.json") else {
        return Err("Arsip tidak memuat manifest.json dan document.json.".to_string());
    };
    let Some(doc_bytes) = entries.get("document.json") else {
        return Err("Arsip tidak memuat manifest.json dan document.json.".to_string());
    };

    for name in entries.keys() {
        if !matches!(name.as_str(), "manifest.json" | "document.json" | "preview.png")
            && !name.starts_with("assets/images/")
        {
            return Err("Arsip memuat entri yang tidak dikenal.".to_string());
        }
    }

    let manifest_str = std::str::from_utf8(manifest_bytes)
        .map_err(|_| "Manifest .trstudio bukan UTF-8 yang valid.".to_string())?;
    let manifest: TrstudioManifest = serde_json::from_str(manifest_str)
        .map_err(|_| "Manifest .trstudio tidak valid.".to_string())?;

    if manifest.app != "thermal-receipt-studio"
        || manifest.format_version != 1
        || manifest.document != "document.json"
    {
        return Err("Manifest .trstudio tidak didukung.".to_string());
    }

    if !manifest.assets.is_empty() || entries.keys().any(|k| k.starts_with("assets/images/")) {
        return Err("Aset gambar belum didukung pada Fase 4.".to_string());
    }

    let doc_str = std::str::from_utf8(doc_bytes)
        .map_err(|_| "document.json bukan UTF-8 yang valid.".to_string())?;
    let document: Value = serde_json::from_str(doc_str)
        .map_err(|_| "document.json bukan JSON yang valid.".to_string())?;

    validate_document(&document)?;

    Ok(ParsedTrstudio { document, manifest })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_doc() -> Value {
        json!({
            "schemaVersion": 1,
            "title": "Struk uji",
            "paperWidthMm": 58,
            "layout": { "margins": { "top": 0, "right": 0, "bottom": 0, "left": 0 } },
            "blocks": [
                { "id": "b-1", "type": "text", "text": "TOKO UJI", "align": "center", "bold": true }
            ]
        })
    }

    #[test]
    fn roundtrip_trstudio_is_lossless() {
        let doc = sample_doc();
        let bytes = serialize_trstudio(&doc, None).unwrap();
        let parsed = parse_trstudio(&bytes).unwrap();
        assert_eq!(parsed.document, doc);
        assert_eq!(parsed.manifest.app, "thermal-receipt-studio");
        assert_eq!(parsed.manifest.format_version, 1);
    }

    #[test]
    fn rejects_path_traversal_and_corrupt_zip() {
        assert!(create_zip(&[("../outside.txt", b"no")]).is_err());
        assert!(create_zip(&[("C:\\win.txt", b"no")]).is_err());
        assert!(read_zip(&[1, 2, 3, 4]).is_err());

        let mut bytes = serialize_trstudio(&sample_doc(), None).unwrap();
        bytes[0] = 0;
        assert!(read_zip(&bytes).is_err());
    }
}
