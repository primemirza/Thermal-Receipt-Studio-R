import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTauriTrsAdapter, ensureTrsBridge, MENU_ACTIONS, TRS_CHANNELS } from '../src/renderer/trs-bridge.js';
import { prepareTauriFrontend, rewriteCspForTauri } from '../scripts/prepare-tauri-frontend.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('ensureTrsBridge mempertahankan preload Electron jika window.trs sudah ada', () => {
  const existingBridge = { getVersion: () => Promise.resolve({ ok: true, value: '1.0.0' }) };
  const fakeWindow = { trs: existingBridge, __TAURI__: { core: { invoke: () => {} } } };
  const result = ensureTrsBridge(fakeWindow);
  assert.equal(result.runtime, 'electron');
  assert.equal(fakeWindow.trs, existingBridge);
});

test('ensureTrsBridge menginisialisasi adapter Tauri saat __TAURI__ tersedia dan window.trs kosong', async () => {
  const calls = [];
  const listeners = new Map();
  const fakeWindow = {
    __TAURI__: {
      core: {
        invoke: async (cmd, payload) => {
          calls.push([cmd, payload]);
          if (cmd === 'trs_get_version') return { ok: true, value: '1.0.0' };
          return { ok: true, value: true };
        },
      },
      event: {
        listen: async (eventName, handler) => {
          listeners.set(eventName, handler);
          return () => listeners.delete(eventName);
        },
      },
    },
  };

  const result = ensureTrsBridge(fakeWindow);
  assert.equal(result.runtime, 'tauri');
  assert.ok(fakeWindow.trs);

  const ver = await fakeWindow.trs.getVersion();
  assert.deepEqual(ver, { ok: true, value: '1.0.0' });
  await fakeWindow.trs.setWindowTitle('Thermal Receipt Studio - Struk 1');
  await fakeWindow.trs.saveDocument({ schemaVersion: 1 }, 'save', 'C:\\test.trstudio');
  await fakeWindow.trs.printViaDriver(new Uint8Array([27, 64]), 58, 'POS-58');

  assert.deepEqual(calls.map(([cmd]) => cmd), [
    'trs_get_version',
    'trs_set_window_title',
    'trs_save_document',
    'trs_print_via_driver',
  ]);
  assert.deepEqual(calls[3][1], {
    escposBytes: [27, 64],
    paperWidthMm: 58,
    printerName: 'POS-58',
  });

  const receivedActions = [];
  fakeWindow.trs.onMenuAction((action) => receivedActions.push(action));
  listeners.get('menu:action')({ payload: 'save' });
  listeners.get('menu:action')({ payload: 'unknownAction' });
  assert.deepEqual(receivedActions, ['save']);
});

test('createTauriTrsAdapter memvalidasi argumen invalid sebelum memanggil invoke', async () => {
  let invokeCount = 0;
  const adapter = createTauriTrsAdapter({
    core: {
      invoke: async () => {
        invokeCount += 1;
        return { ok: true, value: true };
      },
    },
  });

  assert.equal((await adapter.setWindowTitle('Aplikasi Lain')).ok, false);
  assert.equal((await adapter.saveDocument({}, 'deleteAll')).ok, false);
  assert.equal((await adapter.setPreference('', 1)).ok, false);
  assert.equal((await adapter.savePrinterProfile(null)).ok, false);
  assert.equal((await adapter.printViaDriver('not-bytes', 58, 'POS')).ok, false);
  assert.equal(invokeCount, 0);
  assert.equal(TRS_CHANNELS.length, 14);
  assert.equal(MENU_ACTIONS.length, 8);
});

test('prepareTauriFrontend hanya menyalin aset frontend dan menyesuaikan CSP untuk IPC Tauri', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trs-stage-'));
  try {
    fs.mkdirSync(path.join(tempRoot, 'src/renderer'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'src/layout'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'src/encoder'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'src/main'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'src/renderer/index.html'), read('src/renderer/index.html'));
    fs.writeFileSync(path.join(tempRoot, 'src/layout/thermal-layout.js'), '// layout');
    fs.writeFileSync(path.join(tempRoot, 'src/encoder/receipt-printer-encoder.js'), '// encoder');
    fs.writeFileSync(path.join(tempRoot, 'src/main/main.js'), '// secret main');

    const outDir = prepareTauriFrontend(tempRoot);
    assert.ok(fs.existsSync(path.join(outDir, 'renderer/index.html')));
    assert.ok(fs.existsSync(path.join(outDir, 'layout/thermal-layout.js')));
    assert.ok(fs.existsSync(path.join(outDir, 'encoder/receipt-printer-encoder.js')));
    assert.equal(fs.existsSync(path.join(outDir, 'main')), false);

    const stagedHtml = fs.readFileSync(path.join(outDir, 'renderer/index.html'), 'utf8');
    assert.match(stagedHtml, /connect-src 'self' ipc: http:\/\/ipc\.localhost/);
    assert.match(rewriteCspForTauri("connect-src 'none'; img-src 'self' data:"), /img-src 'self' data: asset:/);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('kerangka Tauri v2, konfigurasi keamanan, ikon, dan seluruh command handler terdaftar lengkap', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const cap = JSON.parse(read('src-tauri/capabilities/default.json'));
  const cargo = read('src-tauri/Cargo.toml');
  const libRs = read('src-tauri/src/lib.rs');
  const commandsRs = read('src-tauri/src/commands.rs');

  assert.equal(conf.productName, 'Thermal Receipt Studio');
  assert.equal(conf.identifier, 'com.thermalreceiptstudio.app');
  assert.equal(conf.app.withGlobalTauri, true);
  assert.equal(conf.build.frontendDist, '../dist-frontend');
  assert.equal(conf.app.windows[0].url, 'renderer/index.html');
  assert.ok(fs.existsSync(path.join(root, 'src-tauri/icons/icon.ico')));
  assert.ok(fs.existsSync(path.join(root, 'src-tauri/icons/icon.png')));

  assert.ok(cap.windows.includes('main'));
  assert.ok(cap.permissions.includes('dialog:default'));
  assert.match(cargo, /tauri = \{ version = "2\.1"/);
  assert.match(cargo, /tauri-plugin-single-instance/);
  assert.match(cargo, /tauri-plugin-dialog/);

  assert.match(libRs, /tauri_plugin_single_instance::init/);
  assert.match(libRs, /on_navigation/);
  assert.match(libRs, /on_new_window/);
  assert.match(libRs, /build_app_menu/);

  for (const cmd of [
    'trs_get_version',
    'trs_get_user_data_dir',
    'trs_set_window_title',
    'trs_open_document',
    'trs_save_document',
    'trs_list_printers',
    'trs_print_via_driver',
    'trs_get_preferences',
    'trs_set_preference',
    'trs_get_printer_profile',
    'trs_save_printer_profile',
    'trs_save_recovery_snapshot',
    'trs_get_recovery_snapshot',
    'trs_clear_recovery_snapshot',
  ]) {
    assert.ok(libRs.includes(`commands::${cmd}`), `${cmd} harus terdaftar di invoke_handler`);
    assert.match(commandsRs, new RegExp(`pub (?:async )?fn ${cmd}\\b`), `${cmd} harus didefinisikan di commands.rs`);
  }
});
