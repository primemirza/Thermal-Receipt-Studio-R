use serde_json::{Map, Value};
use std::collections::HashSet;

pub const DOCUMENT_SCHEMA_VERSION: i64 = 1;
const BLOCK_TYPES: &[&str] = &[
    "text",
    "paragraph",
    "rule",
    "spacer",
    "item",
    "total",
    "table",
    "columns",
    "image",
    "qrcode",
    "barcode",
    "section",
];
const ALIGNMENTS: &[&str] = &["left", "center", "right"];

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn as_finite_f64(val: &Value) -> Option<f64> {
    val.as_f64().filter(|n| n.is_finite())
}

fn assert_string(val: Option<&Value>, label: &str, max: usize) -> Result<String, String> {
    let Some(s) = val.and_then(Value::as_str) else {
        return Err(format!("{label} tidak valid."));
    };
    if utf16_len(s) > max {
        return Err(format!("{label} tidak valid."));
    }
    Ok(s.to_string())
}

fn assert_box(val: &Value, label: &str, max: f64) -> Result<(), String> {
    let Some(obj) = val.as_object() else {
        return Err(format!("{label} tidak valid."));
    };
    for side in ["top", "right", "bottom", "left"] {
        let Some(num) = obj.get(side).and_then(as_finite_f64) else {
            return Err(format!("{label} harus 0–{max} px pada semua sisi."));
        };
        if num < 0.0 || num > max {
            return Err(format!("{label} harus 0–{max} px pada semua sisi."));
        }
    }
    Ok(())
}

fn assert_widths(val: &Value, count: usize, label: &str) -> Result<(), String> {
    let Some(arr) = val.as_array() else {
        return Err(format!(
            "{label} harus berjumlah 100% dan tiap kolom minimal 10%."
        ));
    };
    if arr.len() != count {
        return Err(format!(
            "{label} harus berjumlah 100% dan tiap kolom minimal 10%."
        ));
    }
    let min_w = if count == 1 { 100.0 } else { 10.0 };
    let max_w = if count == 1 { 100.0 } else { 90.0 };
    let mut sum = 0.0;
    for item in arr {
        let Some(w) = as_finite_f64(item) else {
            return Err(format!(
                "{label} harus berjumlah 100% dan tiap kolom minimal 10%."
            ));
        };
        if w < min_w || w > max_w {
            return Err(format!(
                "{label} harus berjumlah 100% dan tiap kolom minimal 10%."
            ));
        }
        sum += w;
    }
    if (sum - 100.0).abs() > 1.0 {
        return Err(format!(
            "{label} harus berjumlah 100% dan tiap kolom minimal 10%."
        ));
    }
    Ok(())
}

fn assert_alignments(val: &Value, count: usize, label: &str) -> Result<(), String> {
    let Some(arr) = val.as_array() else {
        return Err(format!(
            "{label} tidak valid; tiap sel harus kiri, tengah, atau kanan."
        ));
    };
    if arr.len() != count {
        return Err(format!(
            "{label} tidak valid; tiap sel harus kiri, tengah, atau kanan."
        ));
    }
    for item in arr {
        let Some(s) = item.as_str() else {
            return Err(format!(
                "{label} tidak valid; tiap sel harus kiri, tengah, atau kanan."
            ));
        };
        if !ALIGNMENTS.contains(&s) {
            return Err(format!(
                "{label} tidak valid; tiap sel harus kiri, tengah, atau kanan."
            ));
        }
    }
    Ok(())
}

fn is_valid_image_data_url(data_url: &str) -> bool {
    let Some((prefix, b64)) = data_url.split_once(',') else {
        return false;
    };
    if !matches!(
        prefix,
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/webp;base64"
            | "data:image/gif;base64"
    ) {
        return false;
    }
    let bytes = b64.as_bytes();
    let Some(first_eq) = bytes.iter().position(|&b| b == b'=') else {
        return bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/');
    };
    let (head, tail) = bytes.split_at(first_eq);
    head.iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/')
        && tail.iter().all(|&b| b == b'=')
}

fn is_json_integer_in_range(val: &Value, min: i64, max: i64) -> bool {
    if let Some(i) = val.as_i64() {
        return i >= min && i <= max;
    }
    if let Some(f) = as_finite_f64(val) {
        return f.fract() == 0.0 && f >= min as f64 && f <= max as f64;
    }
    false
}

fn validate_block(
    block: &Map<String, Value>,
    depth: usize,
    max_spacing: f64,
    ids: &mut HashSet<String>,
    total_blocks: &mut usize,
) -> Result<(), String> {
    *total_blocks += 1;
    if *total_blocks > 500 {
        return Err("Dokumen maksimal 500 elemen.".to_string());
    }

    let Some(id) = block.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Err("ID elemen tidak valid atau duplikat.".to_string());
    };
    if !ids.insert(id.to_string()) {
        return Err("ID elemen tidak valid atau duplikat.".to_string());
    }

    let Some(block_type) = block.get("type").and_then(Value::as_str) else {
        return Err("Jenis elemen tidak didukung.".to_string());
    };
    if !BLOCK_TYPES.contains(&block_type) && block_type != "dynamic" {
        return Err("Jenis elemen tidak didukung.".to_string());
    }

    if let Some(align) = block.get("align") {
        let Some(a) = align.as_str() else {
            return Err("Perataan elemen tidak valid.".to_string());
        };
        if !ALIGNMENTS.contains(&a) {
            return Err("Perataan elemen tidak valid.".to_string());
        }
    }

    if let Some(margin) = block.get("margin") {
        let label = if block_type == "section" {
            "Margin section"
        } else {
            "Margin blok"
        };
        assert_box(margin, label, max_spacing)?;
    }

    if let Some(bp) = block.get("blockPadding") {
        assert_box(bp, "Padding blok", max_spacing)?;
    }

    if block_type == "section" {
        if let Some(name) = block.get("name") {
            if !name.is_null() && name.as_str() != Some("") {
                assert_string(Some(name), "Nama section", 200)?;
            }
        }
        if let Some(padding) = block.get("padding") {
            assert_box(padding, "Padding section", max_spacing)?;
        }
        let children = block.get("children");
        return validate_blocks(children, depth + 1, max_spacing, ids, total_blocks);
    }

    if block_type == "text" {
        assert_string(block.get("text"), "Teks elemen", 200)?;
    }
    if block_type == "paragraph" {
        assert_string(block.get("text"), "Teks paragraf", 2000)?;
    }
    if block_type == "dynamic" {
        if let Some(field) = block.get("field") {
            if !matches!(
                field.as_str(),
                Some("date" | "time" | "datetime" | "receiptNumber")
            ) {
                return Err("Placeholder lama tidak valid.".to_string());
            }
        }
        if let Some(text) = block.get("text") {
            assert_string(Some(text), "Teks placeholder lama", 200)?;
        }
    }

    if let Some(size) = block.get("size") {
        if !matches!(size.as_str(), Some("small" | "normal" | "large" | "double")) {
            return Err("Ukuran teks tidak valid.".to_string());
        }
    }
    for key in ["bold", "italic", "underline"] {
        if let Some(v) = block.get(key) {
            if !v.is_boolean() {
                return Err("Opsi format teks tidak valid.".to_string());
            }
        }
    }
    if let Some(dh) = block.get("doubleHeight") {
        if !dh.is_boolean() {
            return Err("Tinggi ganda harus boolean.".to_string());
        }
    }

    match block_type {
        "rule" => {
            if let Some(style) = block.get("style") {
                if !matches!(style.as_str(), Some("solid" | "dashed" | "double")) {
                    return Err("Gaya separator tidak valid.".to_string());
                }
            }
            if let Some(ch) = block.get("character") {
                assert_string(Some(ch), "Karakter separator", 1)?;
            }
            if let Some(w) = block.get("width") {
                let Some(num) = as_finite_f64(w) else {
                    return Err("Lebar garis harus 10–100%.".to_string());
                };
                if !(10.0..=100.0).contains(&num) {
                    return Err("Lebar garis harus 10–100%.".to_string());
                }
            }
            if let Some(align) = block.get("align") {
                if !matches!(align.as_str(), Some("left" | "center" | "right")) {
                    return Err("Perataan garis tidak valid.".to_string());
                }
            }
        }
        "spacer" => {
            let Some(h) = block.get("height") else {
                return Err("Tinggi spacer harus 1–20 baris.".to_string());
            };
            if !is_json_integer_in_range(h, 1, 20) {
                return Err("Tinggi spacer harus 1–20 baris.".to_string());
            }
        }
        "item" => {
            assert_string(block.get("name"), "Data item", 200)?;
            let Some(price) = block.get("price").and_then(as_finite_f64) else {
                return Err("Data item tidak valid.".to_string());
            };
            if price < 0.0 {
                return Err("Data item tidak valid.".to_string());
            }
        }
        "total" => {
            if block.get("label").and_then(Value::as_str).is_none() {
                return Err("Data total tidak valid.".to_string());
            }
            let Some(amount) = block.get("amount").and_then(as_finite_f64) else {
                return Err("Data total tidak valid.".to_string());
            };
            if amount < 0.0 {
                return Err("Data total tidak valid.".to_string());
            }
        }
        "table" => {
            let Some(headers) = block.get("headers").and_then(Value::as_array) else {
                return Err("Struktur tabel tidak valid.".to_string());
            };
            if headers.is_empty() || headers.len() > 6 {
                return Err("Struktur tabel tidak valid.".to_string());
            }
            for cell in headers {
                if assert_string(Some(cell), "Struktur tabel", 200).is_err() {
                    return Err("Struktur tabel tidak valid.".to_string());
                }
            }
            let Some(rows) = block.get("rows").and_then(Value::as_array) else {
                return Err("Struktur tabel tidak valid.".to_string());
            };
            if rows.len() > 100 {
                return Err("Struktur tabel tidak valid.".to_string());
            }
            for row in rows {
                let Some(cells) = row.as_array() else {
                    return Err("Sel tabel tidak valid.".to_string());
                };
                if cells.len() != headers.len() {
                    return Err("Sel tabel tidak valid.".to_string());
                }
                for cell in cells {
                    if assert_string(Some(cell), "Sel tabel", 200).is_err() {
                        return Err("Sel tabel tidak valid.".to_string());
                    }
                }
            }
            if let Some(border) = block.get("border") {
                if !matches!(border.as_str(), Some("all" | "horizontal" | "none" | "vertical")) {
                    return Err("Border tabel tidak valid.".to_string());
                }
            }
            if let Some(cw) = block.get("columnWidths") {
                assert_widths(cw, headers.len(), "Lebar kolom tabel")?;
            }
            if let Some(size) = block.get("size") {
                if !matches!(size.as_str(), Some("small" | "normal" | "large" | "double")) {
                    return Err("Ukuran teks tabel tidak valid.".to_string());
                }
            }
            let table_width = if let Some(w) = block.get("width") {
                let Some(num) = as_finite_f64(w) else {
                    return Err("Lebar tabel harus 20–100%.".to_string());
                };
                if !(20.0..=100.0).contains(&num) {
                    return Err("Lebar tabel harus 20–100%.".to_string());
                }
                num
            } else {
                100.0
            };
            if let Some(offset) = block.get("offset") {
                let Some(off) = as_finite_f64(offset) else {
                    return Err("Posisi tabel tidak valid untuk lebar yang dipilih.".to_string());
                };
                if !(0.0..=80.0).contains(&off) || off + table_width > 100.0 {
                    return Err("Posisi tabel tidak valid untuk lebar yang dipilih.".to_string());
                }
            }
            if let Some(padding) = block.get("padding") {
                let Some(pad) = as_finite_f64(padding) else {
                    return Err("Padding sel tabel harus 0–20 px.".to_string());
                };
                if !(0.0..=20.0).contains(&pad) {
                    return Err("Padding sel tabel harus 0–20 px.".to_string());
                }
            }
            if let Some(hh) = block.get("hasHeader") {
                if !hh.is_boolean() {
                    return Err("hasHeader tabel harus boolean.".to_string());
                }
            }
            if let Some(ca) = block.get("cellAlignments") {
                let Some(ca_arr) = ca.as_array() else {
                    return Err("Perataan sel tabel tidak valid.".to_string());
                };
                if ca_arr.len() != rows.len() + 1 {
                    return Err("Perataan sel tabel tidak valid.".to_string());
                }
                for (row_idx, row_aligns) in ca_arr.iter().enumerate() {
                    assert_alignments(
                        row_aligns,
                        headers.len(),
                        &format!("Perataan baris tabel {row_idx}"),
                    )?;
                }
            }
        }
        "columns" => {
            let Some(cols) = block.get("columns").and_then(Value::as_array) else {
                return Err("Kolom tidak valid.".to_string());
            };
            if cols.len() < 2 || cols.len() > 4 {
                return Err("Kolom tidak valid.".to_string());
            }
            for col in cols {
                if assert_string(Some(col), "Kolom", 200).is_err() {
                    return Err("Kolom tidak valid.".to_string());
                }
            }
            if let Some(cw) = block.get("columnWidths") {
                assert_widths(cw, cols.len(), "Lebar kolom teks")?;
            }
            if let Some(pad) = block.get("padding") {
                let Some(p) = as_finite_f64(pad) else {
                    return Err("Padding kolom harus 0–30 px.".to_string());
                };
                if !(0.0..=30.0).contains(&p) {
                    return Err("Padding kolom harus 0–30 px.".to_string());
                }
            }
            if let Some(gap) = block.get("gap") {
                let Some(g) = as_finite_f64(gap) else {
                    return Err("Jarak antar kolom harus 0–30 px.".to_string());
                };
                if !(0.0..=30.0).contains(&g) {
                    return Err("Jarak antar kolom harus 0–30 px.".to_string());
                }
            }
            if let Some(border) = block.get("border") {
                if !matches!(border.as_str(), Some("all" | "vertical" | "none")) {
                    return Err("Border kolom tidak valid.".to_string());
                }
            }
            if let Some(w) = block.get("width") {
                let Some(num) = as_finite_f64(w) else {
                    return Err("Lebar objek kolom harus 20–100%.".to_string());
                };
                if !(20.0..=100.0).contains(&num) {
                    return Err("Lebar objek kolom harus 20–100%.".to_string());
                }
            }
            if let Some(ca) = block.get("columnAlignments") {
                assert_alignments(ca, cols.len(), "Perataan kolom teks")?;
            }
        }
        "image" => {
            let data_url = assert_string(block.get("dataUrl"), "Data gambar", 8_000_000)?;
            if !is_valid_image_data_url(&data_url) {
                return Err("Format gambar harus data URL base64 PNG/JPEG/WebP/GIF.".to_string());
            }
            let Some(w) = block.get("width") else {
                return Err("Lebar gambar harus 1–512 px.".to_string());
            };
            if !is_json_integer_in_range(w, 1, 512) {
                return Err("Lebar gambar harus 1–512 px.".to_string());
            }
            if let Some(alt) = block.get("alt") {
                assert_string(Some(alt), "Deskripsi gambar", 200)?;
            }
        }
        "qrcode" => {
            let value = assert_string(block.get("value"), "Isi QR", 2000)?;
            if value.is_empty() {
                return Err("Isi QR tidak boleh kosong.".to_string());
            }
            if let Some(w) = block.get("width") {
                if !is_json_integer_in_range(w, 32, 512) {
                    return Err("Lebar QR harus 32–512 px.".to_string());
                }
            }
        }
        "barcode" => {
            let value = assert_string(block.get("value"), "Isi barcode", 128)?;
            if !value.bytes().all(|b| (0x20..=0x7E).contains(&b)) {
                return Err(
                    "Isi barcode harus berisi karakter ASCII yang dapat dicetak.".to_string(),
                );
            }
            if let Some(w) = block.get("width") {
                if !is_json_integer_in_range(w, 64, 512) {
                    return Err("Lebar barcode harus 64–512 px.".to_string());
                }
            }
        }
        _ => {}
    }

    Ok(())
}

fn validate_blocks(
    blocks_val: Option<&Value>,
    depth: usize,
    max_spacing: f64,
    ids: &mut HashSet<String>,
    total_blocks: &mut usize,
) -> Result<(), String> {
    if depth > 20 {
        return Err("Section hanya boleh bertingkat maksimal 20 level.".to_string());
    }
    let Some(blocks) = blocks_val.and_then(Value::as_array) else {
        return Err("Daftar elemen tidak valid.".to_string());
    };
    for block_val in blocks {
        let Some(block) = block_val.as_object() else {
            return Err("ID elemen tidak valid atau duplikat.".to_string());
        };
        validate_block(block, depth, max_spacing, ids, total_blocks)?;
    }
    Ok(())
}

pub fn validate_document(doc: &Value) -> Result<(), String> {
    let Some(obj) = doc.as_object() else {
        return Err("Versi dokumen tidak didukung.".to_string());
    };
    if obj.get("schemaVersion").and_then(Value::as_i64) != Some(DOCUMENT_SCHEMA_VERSION) {
        return Err("Versi dokumen tidak didukung.".to_string());
    }
    let Some(paper_width) = obj.get("paperWidthMm").and_then(Value::as_i64) else {
        return Err("Lebar kertas harus 58 atau 80 mm.".to_string());
    };
    if paper_width != 58 && paper_width != 80 {
        return Err("Lebar kertas harus 58 atau 80 mm.".to_string());
    }

    let max_spacing = if paper_width == 80 { 120.0 } else { 60.0 };

    if let Some(layout) = obj.get("layout") {
        let Some(layout_obj) = layout.as_object() else {
            return Err("Layout dokumen tidak valid.".to_string());
        };
        if let Some(margins) = layout_obj.get("margins") {
            assert_box(margins, "Margin global", max_spacing)?;
        }
    }

    let mut ids = HashSet::new();
    let mut total_blocks = 0usize;
    validate_blocks(obj.get("blocks"), 0, max_spacing, &mut ids, &mut total_blocks)
}

#[cfg(test)]
mod tests {
    use super::validate_document;
    use serde_json::json;

    fn sample_doc() -> serde_json::Value {
        json!({
            "schemaVersion": 1,
            "title": "Struk baru",
            "paperWidthMm": 58,
            "currency": "IDR",
            "layout": { "margins": { "top": 0, "right": 0, "bottom": 0, "left": 0 } },
            "blocks": [
                { "id": "b-store", "type": "text", "text": "WARUNG CONTOH", "align": "center", "bold": true, "size": "normal" },
                { "id": "b-rule-1", "type": "rule", "style": "solid", "character": "-" },
                { "id": "b-item-1", "type": "item", "name": "Teh hangat", "price": 5000 },
                { "id": "b-total", "type": "total", "label": "Total", "amount": 5000, "bold": true }
            ]
        })
    }

    #[test]
    fn validates_sample_and_complex_blocks() {
        let mut doc = sample_doc();
        doc["blocks"].as_array_mut().unwrap().extend([
            json!({ "id": "s-1", "type": "spacer", "height": 2 }),
            json!({
                "id": "t-1", "type": "table", "headers": ["Item", "Qty"], "rows": [["Teh", "1"]],
                "columnWidths": [60, 40], "cellAlignments": [["left", "right"], ["left", "right"]]
            }),
            json!({ "id": "c-1", "type": "columns", "columns": ["Kiri", "Kanan"], "columnWidths": [50, 50] }),
            json!({ "id": "q-1", "type": "qrcode", "value": "INV-01" }),
            json!({ "id": "b-1", "type": "barcode", "value": "ABC-123" }),
            json!({ "id": "i-1", "type": "image", "dataUrl": "data:image/png;base64,iVBORw0KGgo=", "width": 64 })
        ]);
        assert!(validate_document(&doc).is_ok());
    }

    #[test]
    fn rejects_invalid_paper_duplicate_id_and_bad_barcode() {
        let mut bad_width = sample_doc();
        bad_width["paperWidthMm"] = json!(76);
        assert!(validate_document(&bad_width).is_err());

        let mut dup = sample_doc();
        let first = dup["blocks"][0].clone();
        dup["blocks"].as_array_mut().unwrap().push(first);
        assert!(validate_document(&dup).is_err());

        let mut bad_barcode = sample_doc();
        bad_barcode["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "bc-bad", "type": "barcode", "value": "INV\n001" }));
        assert!(validate_document(&bad_barcode).is_err());
    }
}
