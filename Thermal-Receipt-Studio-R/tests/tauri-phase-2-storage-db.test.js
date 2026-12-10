import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('Cargo.toml mengunci dependensi lokal offline (rusqlite bundled & zip deflate)', () => {
  const cargo = read('src-tauri/Cargo.toml');
  assert.match(cargo, /rusqlite\s*=\s*\{[^}]*features\s*=\s*\["bundled"\]/);
  assert.match(cargo, /zip\s*=\s*\{[^}]*default-features\s*=\s*false[^}]*features\s*=\s*\["deflate"\]/);
  assert.match(cargo, /chrono\s*=/);
  assert.match(cargo, /uuid\s*=/);
});

test('tauri.conf.json mengonfigurasi offlineInstaller WebView2 dan CSP tanpa jaringan luar', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(conf.bundle?.windows?.webviewInstallMode?.type, 'offlineInstaller');
  assert.match(conf.app?.security?.csp, /default-src 'none'/);
  assert.doesNotMatch(conf.app?.security?.csp, /https?:\/\/example/);
});

test('src-tauri/src/db.rs menyamai skema SQLite v1 dan fitur recovery Electron', () => {
  const dbRs = read('src-tauri/src/db.rs');
  for (const table of ['schema_migrations', 'preferences', 'printer_profiles', 'recent_files', 'recovery_snapshots']) {
    assert.ok(dbRs.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `tabel ${table} harus ada`);
  }
  assert.match(dbRs, /\.corrupt\./, 'backup database korup harus ada');
  assert.match(dbRs, /ORDER BY last_opened_at DESC LIMIT 20/, 'batas 20 recent files harus dipertahankan');
  assert.match(dbRs, /#\[serde\(rename_all = "camelCase"\)\]/, 'struct DB harus serialize ke camelCase');
});

test('src-tauri/src/archive.rs & document.rs menegakkan batas keamanan ZIP dan skema v1', () => {
  const archiveRs = read('src-tauri/src/archive.rs');
  const documentRs = read('src-tauri/src/document.rs');
  assert.match(archiveRs, /MAX_ARCHIVE_BYTES:\s*usize\s*=\s*25 \* 1024 \* 1024/);
  assert.match(archiveRs, /MAX_ENTRIES:\s*usize\s*=\s*100/);
  assert.match(archiveRs, /MAX_ENTRY_BYTES:\s*usize\s*=\s*10 \* 1024 \* 1024/);
  assert.match(archiveRs, /is_safe_entry_name/);
  assert.match(archiveRs, /thermal-receipt-studio/);

  for (const blockType of ['text', 'paragraph', 'rule', 'spacer', 'item', 'total', 'table', 'columns', 'image', 'qrcode', 'barcode', 'section']) {
    assert.ok(documentRs.includes(`"${blockType}"`), `validator Rust harus mendukung blok ${blockType}`);
  }
  assert.match(documentRs, /DOCUMENT_SCHEMA_VERSION:\s*i64\s*=\s*1/);
});

test('src-tauri/src/commands.rs mengimplementasikan seluruh command storage & DB Tahap 2', () => {
  const commandsRs = read('src-tauri/src/commands.rs');
  for (const fnName of [
    'pub async fn trs_open_document',
    'pub async fn trs_save_document',
    'pub fn trs_get_preferences',
    'pub fn trs_set_preference',
    'pub fn trs_get_printer_profile',
    'pub fn trs_save_printer_profile',
    'pub fn trs_save_recovery_snapshot',
    'pub fn trs_get_recovery_snapshot',
    'pub fn trs_clear_recovery_snapshot',
  ]) {
    assert.ok(commandsRs.includes(fnName), `${fnName} harus diimplementasikan`);
  }
  assert.match(commandsRs, /atomic_write_bytes/, 'simpan dokumen harus memakai penulisan atomik');
  assert.match(commandsRs, /clear_recovery_snapshot/, 'simpan dokumen harus membersihkan recovery snapshot');
  assert.match(commandsRs, /add_recent_file/, 'buka/simpan dokumen harus mencatat recent file');
});

test('GitHub Actions workflow Tauri tersedia untuk test JS+Rust dan build Windows offline', () => {
  const workflowRel = '.github/workflows/tauri-build.yml';
  assert.ok(fs.existsSync(path.join(root, workflowRel)), 'workflow di subfolder repo ada');
  const rootWorkflow = path.join(root, '..', workflowRel);
  if (fs.existsSync(rootWorkflow)) {
    assert.equal(fs.readFileSync(rootWorkflow, 'utf8'), read(workflowRel), 'workflow root dan subfolder harus identik');
  }
  const yml = read(workflowRel);
  assert.match(yml, /node-version:\s*"22"/, 'Node.js 22 diperlukan oleh node:sqlite');
  assert.match(yml, /shell:\s*bash[\s\S]*node --test tests\/\*\.test\.js/, 'node --test harus memakai shell bash agar glob bekerja di Windows');
  assert.match(yml, /cargo test/);
  assert.match(yml, /cargo tauri build/);
  assert.match(yml, /windows-latest/);

  const rootGitignorePath = path.join(root, '..', '.gitignore');
  if (fs.existsSync(rootGitignorePath)) {
    const rootIgnore = fs.readFileSync(rootGitignorePath, 'utf8');
    assert.doesNotMatch(rootIgnore, /^build\/$/m, '.gitignore root tidak boleh mengabaikan Thermal-Receipt-Studio-R/build/');
  }
});
