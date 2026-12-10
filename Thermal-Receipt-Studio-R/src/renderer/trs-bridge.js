// Adaptor runtime bridge untuk menyamakan kontrak `window.trs` antara Electron preload dan Tauri v2.
// Di Electron, `window.trs` sudah disuntikkan oleh `src/preload/preload.cjs`.
// Di Tauri v2 (`withGlobalTauri: true`), modul ini memetakan kontrak yang sama ke `window.__TAURI__`.

export const TRS_CHANNELS = Object.freeze([
  'app:getVersion',
  'app:getUserDataDir',
  'document:open',
  'document:save',
  'window:setTitle',
  'printer:list',
  'printer:driver',
  'prefs:getAll',
  'prefs:set',
  'printerProfile:get',
  'printerProfile:save',
  'recovery:save',
  'recovery:get',
  'recovery:clear',
]);

export const MENU_ACTIONS = Object.freeze([
  'new',
  'open',
  'save',
  'saveAs',
  'undo',
  'redo',
  'zoomIn',
  'zoomOut',
]);

const ALLOWED_TITLE_RE = /^Thermal Receipt Studio(?: - .+)?$/;

function normalizeInvokeError(err) {
  if (err && typeof err === 'object' && typeof err.error === 'string') {
    return {
      ok: false,
      error: err.error,
      message: typeof err.message === 'string' ? err.message : err.error,
    };
  }
  const message = String(err?.message || err || 'TAURI_INVOKE_FAILED');
  return { ok: false, error: 'TAURI_INVOKE_FAILED', message };
}

async function callTauri(invoke, command, payload) {
  try {
    const response = payload === undefined
      ? await invoke(command)
      : await invoke(command, payload);
    if (response && typeof response === 'object' && typeof response.ok === 'boolean') {
      return response;
    }
    return { ok: true, value: response };
  } catch (err) {
    return normalizeInvokeError(err);
  }
}

export function createTauriTrsAdapter(tauriApi) {
  const invoke = tauriApi?.core?.invoke;
  const listen = tauriApi?.event?.listen;
  if (typeof invoke !== 'function') {
    throw new TypeError('Tauri core.invoke API tidak tersedia.');
  }

  return Object.freeze({
    onMenuAction: (callback) => {
      if (typeof callback !== 'function' || typeof listen !== 'function') return () => {};
      const unlistenPromise = listen('menu:action', (event) => {
        const action = event?.payload;
        if (typeof action === 'string' && MENU_ACTIONS.includes(action)) {
          callback(action);
        }
      });
      return () => {
        Promise.resolve(unlistenPromise).then((unlisten) => {
          if (typeof unlisten === 'function') unlisten();
        }).catch(() => {});
      };
    },
    getVersion: () => callTauri(invoke, 'trs_get_version'),
    getUserDataDir: () => callTauri(invoke, 'trs_get_user_data_dir'),
    openDocument: () => callTauri(invoke, 'trs_open_document'),
    saveDocument: (document, mode = 'save', filePath = null) => {
      if (!['save', 'saveAs'].includes(mode)) {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS' });
      }
      return callTauri(invoke, 'trs_save_document', {
        document,
        mode,
        filePath: filePath ?? null,
      });
    },
    setWindowTitle: (title) => {
      if (typeof title !== 'string' || title.length > 512 || !ALLOWED_TITLE_RE.test(title)) {
        return Promise.resolve({ ok: false, error: 'INVALID_TITLE' });
      }
      return callTauri(invoke, 'trs_set_window_title', { title });
    },
    listPrinters: () => callTauri(invoke, 'trs_list_printers'),
    printViaDriver: (escposBytes, paperWidthMm, printerName = '') => {
      if (typeof printerName !== 'string' || printerName.length > 512) {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS', message: 'Nama printer tidak valid.' });
      }
      const bytes = Array.isArray(escposBytes)
        ? escposBytes
        : (escposBytes instanceof Uint8Array ? Array.from(escposBytes) : null);
      if (!bytes) {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS', message: 'ESC/POS bytes tidak valid.' });
      }
      return callTauri(invoke, 'trs_print_via_driver', {
        escposBytes: bytes,
        paperWidthMm,
        printerName,
      });
    },
    getPreferences: () => callTauri(invoke, 'trs_get_preferences'),
    setPreference: (key, value) => {
      if (typeof key !== 'string' || !key) {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS' });
      }
      return callTauri(invoke, 'trs_set_preference', { key, value });
    },
    getPrinterProfile: () => callTauri(invoke, 'trs_get_printer_profile'),
    savePrinterProfile: (profile) => {
      if (!profile || typeof profile !== 'object') {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS' });
      }
      return callTauri(invoke, 'trs_save_printer_profile', { profile });
    },
    saveRecoverySnapshot: (document, filePath = null) => {
      if (!document || typeof document !== 'object') {
        return Promise.resolve({ ok: false, error: 'INVALID_ARGS' });
      }
      return callTauri(invoke, 'trs_save_recovery_snapshot', {
        document,
        filePath: filePath ?? null,
      });
    },
    getRecoverySnapshot: () => callTauri(invoke, 'trs_get_recovery_snapshot'),
    clearRecoverySnapshot: () => callTauri(invoke, 'trs_clear_recovery_snapshot'),
  });
}

export function ensureTrsBridge(target = globalThis) {
  if (target?.trs) {
    return { runtime: 'electron', bridge: target.trs };
  }
  if (target?.__TAURI__?.core?.invoke) {
    const adapter = createTauriTrsAdapter(target.__TAURI__);
    target.trs = adapter;
    return { runtime: 'tauri', bridge: adapter };
  }
  return { runtime: 'standalone', bridge: null };
}

if (typeof window !== 'undefined') {
  ensureTrsBridge(window);
}
