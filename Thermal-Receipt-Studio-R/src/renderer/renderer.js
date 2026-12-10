import { createSampleDocument, cloneDocument, validateDocument, migrateLegacyDocument, insertBlockAtSelection } from './document-model.js';
import { createThermalLayout } from '../layout/thermal-layout.js';
import { encodeThermalLayout } from '../encoder/receipt-printer-encoder.js';
import ReceiptPrinterEncoder from './vendor/receipt-printer-encoder.mjs';
import { ensureTrsBridge } from './trs-bridge.js';

const $ = (id) => document.getElementById(id);
const statusText = $('status-text');
const statusVersion = $('status-version');
const paperButtons = [...document.querySelectorAll('button[data-paper]')];
const designPaper = $('design-paper');
const receiptPreview = $('receipt-preview');
const previewStage = $('preview-stage');
const zoomValue = $('zoom-value');
const paperChip = $('paper-chip');
const canvasWidthLabel = $('canvas-width-label');
const previewDimensions = $('preview-dimensions');
const guideButton = $('toggle-guides');
const textInput = $('block-text-input');
const priceInput = $('block-price-input');
const alignmentButtons = [...document.querySelectorAll('[data-text-align]')];
const selectedLabel = $('selected-block-label');
const sizeInput = $('block-size-input');
const boldInput = $('block-bold-input');
const italicInput = $('block-italic-input');
const underlineInput = $('block-underline-input');
const doubleHeightInput = $('block-double-height-input');
const spacerHeightInput = $('block-spacer-height');
const imageWidthInput = $('block-image-width');
const ruleStyleInput = $('block-rule-style');
const tableBorderInput = $('block-table-border');
const totalAmountInput = $('block-total-amount');
const ruleCharacterInput = $('block-rule-character');
const imageAltInput = $('block-image-alt');
const tableHeaderInput = $('block-table-header');
const tableWrapInput = $('block-table-wrap');
const tableStructureActions = $('table-structure-actions');
const tableLayoutFields = $('table-layout-fields');
const columnsLayoutFields = $('columns-layout-fields');
const sectionLayoutFields = $('section-layout-fields');
const tableWidthInput = $('block-table-width');
const tablePaddingInput = $('block-table-padding');
const columnsWidthInput = $('block-columns-width');
const columnsPaddingInput = $('block-columns-padding');
const columnsGapInput = $('block-columns-gap');
const columnsBorderInput = $('block-columns-border');
const columnWidthsInput = $('block-column-widths');
const sectionNameInput = $('block-section-name');
const sectionChildCountInput = $('block-section-child-count');
const blockSpacingFields = $('block-spacing-fields');
const spacingSides = ['top', 'right', 'bottom', 'left'];
const marginInputs = Object.fromEntries(spacingSides.map(side => [side, $('block-margin-' + side)]));
const paddingInputs = Object.fromEntries(spacingSides.map(side => [side, $('block-padding-' + side)]));
const globalLayoutDialog = $('global-layout-dialog');
const blockContextMenu = $('block-context-menu');

let documentModel = null;
let selectedBlockId = null;
let activeInlineTarget = null;
let activeInlineEditSession = null;
let isDirty = false;
let currentFilePath = null;
// activeCellKey: kunci "rowIndex,colIndex" dari cell tabel yang aktif diklik (untuk inspector per-cell)
let activeCellKey = null;
// duplicatedBlockIds: ID blok hasil duplikasi saat layout terkunci (per-tab)
let duplicatedBlockIds = new Set();
const state = { zoom: 100, guides: false, undo: [], redo: [], layoutLocked: false };
// Helper: kembalikan status lock dari tab aktif (fallback ke state global)
function isLayoutLocked() { return hasActiveTab() ? (tabs[activeTabIdx].layoutLocked === true) : state.layoutLocked; }
function canDeleteBlock(blockId) { return !isLayoutLocked() || duplicatedBlockIds.has(blockId); }
function collectBlockIds(block, target = []) {
  if (!block) return target;
  if (block.id) target.push(block.id);
  if (Array.isArray(block.children)) block.children.forEach(child => collectBlockIds(child, target));
  return target;
}

// ── Tab state ──
let tabIdCounter = 0;
function makeTab(doc, filePath = null) {
  return {
    id: ++tabIdCounter,
    documentModel: doc,
    selectedBlockId: null,
    activeInlineTarget: null,
    activeInlineEditSession: null,
    isDirty: false,
    currentFilePath: filePath,
    undo: [],
    redo: [],
    zoom: 100,
    layoutLocked: false,
    activeCellKey: null,
    duplicatedBlockIds: new Set(),
  };
}
// Mulai dengan array tab kosong — dokumen hanya ada setelah user membuat/membuka
let tabs = [];
let activeTabIdx = -1;

function hasActiveTab() { return activeTabIdx >= 0 && activeTabIdx < tabs.length; }

function saveTabState() {
  if (!hasActiveTab()) return;
  const tab = tabs[activeTabIdx];
  tab.documentModel = documentModel;
  tab.selectedBlockId = selectedBlockId;
  tab.activeInlineTarget = activeInlineTarget;
  tab.activeInlineEditSession = activeInlineEditSession;
  tab.isDirty = isDirty;
  tab.currentFilePath = currentFilePath;
  // Clone array undo/redo agar tidak berbagi referensi antar tab
  tab.undo = [...state.undo];
  tab.redo = [...state.redo];
  tab.zoom = state.zoom;
  tab.layoutLocked = state.layoutLocked;
  tab.activeCellKey = activeCellKey;
  tab.duplicatedBlockIds = new Set(duplicatedBlockIds);
}
function loadTabState(idx) {
  const tab = tabs[idx];
  if (!tab) return;
  activeTabIdx = idx;
  documentModel = tab.documentModel;
  selectedBlockId = tab.selectedBlockId;
  activeInlineTarget = tab.activeInlineTarget;
  activeInlineEditSession = tab.activeInlineEditSession;
  isDirty = tab.isDirty;
  currentFilePath = tab.currentFilePath;
  // Clone array undo/redo agar state global tidak berpengaruh ke tab lain saat dimodifikasi
  state.undo = [...tab.undo];
  state.redo = [...tab.redo];
  state.zoom = tab.zoom || 100;
  state.layoutLocked = tab.layoutLocked === true;
  activeCellKey = tab.activeCellKey ?? null;
  duplicatedBlockIds = new Set(tab.duplicatedBlockIds || []);
  // Sinkronkan ikon & state tombol lock sesuai tab yang diaktifkan
  const llb = $('layout-lock-button');
  if (llb) {
    llb.setAttribute('aria-pressed', String(state.layoutLocked));
    llb.classList.toggle('is-active', state.layoutLocked);
    llb.innerHTML = state.layoutLocked
      ? `<svg aria-hidden="true" class="toolbar-icon" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`
      : `<svg aria-hidden="true" class="toolbar-icon" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
    llb.title = state.layoutLocked
      ? 'Layout terkunci — klik untuk membuka kunci'
      : 'Kunci layout (mencegah perubahan properti dan drag)';
  }
}
function switchTab(idx) {
  if (idx === activeTabIdx) return;
  saveTabState();
  loadTabState(idx);
  renderTabBar();
  renderAll();
}
function addTab(doc, filePath = null) {
  saveTabState();
  tabs.push(makeTab(doc, filePath));
  loadTabState(tabs.length - 1);
  renderTabBar();
  renderAll();
}
function closeTab(idx) {
  const tab = tabs[idx];
  const isDirtyTab = idx === activeTabIdx ? isDirty : tab.isDirty;
  if (isDirtyTab && !window.confirm('Perubahan belum disimpan pada tab ini. Tutup?')) return;
  tabs.splice(idx, 1);
  if (tabs.length === 0) {
    // Semua tab ditutup — kembali ke kondisi kosong
    activeTabIdx = -1;
    documentModel = null;
    selectedBlockId = null;
    activeInlineTarget = null;
    activeInlineEditSession = null;
    isDirty = false;
    currentFilePath = null;
    state.undo = [];
    state.redo = [];
    state.layoutLocked = false;
    activeCellKey = null;
    duplicatedBlockIds = new Set();
  } else {
    const newIdx = idx >= tabs.length ? tabs.length - 1 : idx;
    loadTabState(newIdx);
  }
  renderTabBar();
  renderAll();
}
function getTabTitle(tab) {
  if (tab.currentFilePath) {
    return String(tab.currentFilePath).split(/[/\\]/).pop().replace(/\.trstudio$/i, '');
  }
  return 'Tanpa Judul';
}
function renderTabBar() {
  const bar = document.getElementById('tab-bar');
  if (!bar) return;
  const newBtn = document.getElementById('tab-new-btn');
  while (bar.firstChild && bar.firstChild !== newBtn) bar.removeChild(bar.firstChild);
  tabs.forEach((tab, idx) => {
    const el = document.createElement('div');
    el.className = 'tab-item' + (idx === activeTabIdx ? ' is-active' : '');
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', idx === activeTabIdx ? 'true' : 'false');
    el.tabIndex = idx === activeTabIdx ? 0 : -1;
    const isDirtyTab = idx === activeTabIdx ? isDirty : tab.isDirty;
    if (isDirtyTab) {
      const dot = document.createElement('span');
      dot.className = 'tab-dirty';
      dot.textContent = '•';
      dot.title = 'Ada perubahan belum disimpan';
      el.appendChild(dot);
    }
    const titleEl = document.createElement('span');
    titleEl.className = 'tab-title';
    titleEl.textContent = getTabTitle(tab);
    titleEl.title = tab.currentFilePath || 'Dokumen baru';
    el.appendChild(titleEl);
    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Tutup tab';
    closeBtn.setAttribute('aria-label', 'Tutup tab ' + getTabTitle(tab));
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeTab(idx); });
    el.appendChild(closeBtn);
    el.addEventListener('click', () => switchTab(idx));
    bar.insertBefore(el, newBtn);
  });
}
const currency = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
// Harga ditampilkan sebagai angka berkelompok; mata uang/prefix tidak dipaksakan oleh editor.
const money = (amount) => currency.format(amount);

function setStatus(message) { statusText.textContent = message; }
function findBlockEntry(id, blocks = documentModel?.blocks ?? [], parentSection = null) {
  if (!id) return null;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.id === id) return { block, list: blocks, index, parentSection };
    if (block.type === 'section' && Array.isArray(block.children)) {
      const nested = findBlockEntry(id, block.children, block);
      if (nested) return nested;
    }
  }
  return null;
}
function selectedBlock() { return findBlockEntry(selectedBlockId)?.block ?? null; }
function countAllBlocks(blocks = documentModel?.blocks ?? []) {
  return blocks.reduce((sum, block) => sum + 1 + (block.type === 'section' ? countAllBlocks(block.children) : 0), 0);
}
function insertNewBlock(block) {
  insertBlockAtSelection(documentModel, selectedBlockId, block);
  selectedBlockId = block.id;
}
function captureHistoryState() {
  return { document: documentModel ? cloneDocument(documentModel) : null, selectedBlockId };
}
function saveUndoPoint() {
  state.undo.push(captureHistoryState());
  if (state.undo.length > 80) state.undo.shift();
  state.redo = [];
  updateHistoryButtons();
}
function updateHistoryButtons() {
  $('undo-button').disabled = state.undo.length === 0;
  $('redo-button').disabled = state.redo.length === 0;
}
function mutate(mutator, message) {
  if (!documentModel) return false;
  const before = captureHistoryState();
  const undoBefore = [...state.undo];
  const redoBefore = [...state.redo];
  saveUndoPoint();
  try {
    mutator();
    validateDocument(documentModel);
  } catch (error) {
    documentModel = cloneDocument(before.document);
    selectedBlockId = before.selectedBlockId;
    state.undo = undoBefore;
    state.redo = redoBefore;
    renderAll();
    setStatus('Perubahan ditolak: ' + String(error?.message || error));
    return false;
  }
  isDirty = true;
  renderAll();
  setStatus(message);
  scheduleRecoverySnapshot();
  return true;
}
function restoreHistory(from, to, message) {
  if (!from.length) return;
  to.push(captureHistoryState());
  const snapshot = from.pop();
  documentModel = cloneDocument(snapshot.document);
  isDirty = true;
  selectedBlockId = findBlockEntry(snapshot.selectedBlockId) ? snapshot.selectedBlockId : null;
  validateDocument(documentModel);
  renderAll();
  setStatus(message);
}
function make(tag, className, value) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = value;
  return el;
}
function makeLine(className, children) {
  const line = make('div', 'receipt-line' + (className ? ' ' + className : ''));
  children.forEach(child => line.append(child));
  return line;
}
function columnWidths(block) {
  const values = block.type === 'columns' ? block.columns : block.headers;
  const count = values.length;
  if (Array.isArray(block.columnWidths) && block.columnWidths.length === count) return block.columnWidths;
  const width = Number((100 / count).toFixed(2));
  return Array.from({ length: count }, (_, index) => index === count - 1 ? Number((100 - width * (count - 1)).toFixed(2)) : width);
}
function createEditableText(value, field, extra = {}) {
  const span = make('span', '', value ?? '');
  span.contentEditable = 'false'; span.spellcheck = false; span.dataset.inlineEdit = 'true'; span.dataset.field = field;
  for (const [key, val] of Object.entries(extra)) span.dataset[key] = String(val);
  return span;
}
function styledTable(block, editable = false) {
  // cellNoWrap: object { "rowIndex,colIndex": true } — per-cell, row -1 = header
  // Fallback lama: block.wrapText === false berarti semua cell no-wrap (migrasi).
  const globalNoWrap = block.wrapText === false;
  const cellNoWrapMap = (block.cellNoWrap && typeof block.cellNoWrap === 'object') ? block.cellNoWrap : {};
  const isCellNoWrap = (rowIdx, colIdx) => globalNoWrap || cellNoWrapMap[rowIdx + ',' + colIdx] === true;
  const table = make('table', (editable ? 'canvas-table' : 'preview-table') + ' border-' + (block.border || 'all'));
  table.style.setProperty('--cell-padding', (block.padding ?? 0) + 'px');
  table.style.fontSize = ({ small: '9px', normal: '11px', large: '13px', double: '15px' })[block.size || 'normal'];
  table.style.fontWeight = block.bold === true ? '700' : '400';
  table.style.fontStyle = block.italic === true ? 'italic' : 'normal';
  table.style.textDecoration = block.underline === true ? 'underline' : 'none';
  const colgroup = document.createElement('colgroup');
  columnWidths(block).forEach(width => { const col = document.createElement('col'); col.style.width = width + '%'; colgroup.append(col); });
  table.append(colgroup);
  // Render thead hanya jika hasHeader === true
  if (block.hasHeader === true) {
    const thead = document.createElement('thead'); const headerRow = document.createElement('tr');
    block.headers.forEach((value, colIndex) => {
      const th = document.createElement('th');
      th.style.textAlign = tableCellAlignment(block, -1, colIndex);
      const noWrap = isCellNoWrap(-1, colIndex);
      if (noWrap) { th.style.whiteSpace = 'nowrap'; th.style.overflow = 'hidden'; th.style.maxWidth = '0'; }
      if (editable) {
        const placeholder = 'Kolom ' + (colIndex + 1);
        const displayValue = value !== '' ? value : '';
        const editEl = createEditableText(displayValue, 'tableCell', { rowIndex: -1, colIndex });
        if (value === '') editEl.dataset.placeholder = placeholder;
        th.append(editEl);
        if (editable && activeCellKey === (-1) + ',' + colIndex) th.classList.add('is-active-cell');
        if (colIndex < block.headers.length - 1) {
          const grip = make('span', 'column-resize-handle'); grip.dataset.colResize = String(colIndex); grip.dataset.colKind = 'table';
          grip.title = 'Tarik untuk mengubah lebar kolom'; grip.setAttribute('aria-label', 'Ubah lebar kolom'); th.append(grip);
        }
      } else th.textContent = value;
      headerRow.append(th);
    });
    thead.append(headerRow); table.append(thead);
  }
  const tbody = document.createElement('tbody');
  // Jika tidak ada header, semua rows termasuk baris pertama adalah baris data biasa
  const allRows = block.hasHeader !== true ? [block.headers, ...block.rows] : block.rows;
  const rowOffset = block.hasHeader !== true ? -1 : 0; // rowIndex offset untuk alignment
  allRows.forEach((row, rowIndex) => {
    const actualRowIndex = rowIndex + rowOffset;
    const tr = document.createElement('tr');
    row.forEach((value, colIndex) => {
      const td = document.createElement('td');
      td.style.textAlign = tableCellAlignment(block, actualRowIndex, colIndex);
      const noWrap = isCellNoWrap(actualRowIndex, colIndex);
      if (noWrap) { td.style.whiteSpace = 'nowrap'; td.style.overflow = 'hidden'; td.style.maxWidth = '0'; }
      if (editable) {
        // Kolom A=0,B=1... Row 1,2,3... → placeholder: "cell A1", "cell B1", dst
        const colLetter = String.fromCharCode(65 + colIndex);
        const rowNum = rowIndex + 1;
        const placeholder = 'cell ' + colLetter + rowNum;
        const editEl = createEditableText(value, 'tableCell', { rowIndex: actualRowIndex, colIndex });
        if (value === '') editEl.dataset.placeholder = placeholder;
        td.append(editEl);
        if (activeCellKey === actualRowIndex + ',' + colIndex) td.classList.add('is-active-cell');
        // Tambahkan grip resize pada baris pertama tbody jika tidak ada thead
        // (hasHeader=false), agar drag-resize kolom tetap berfungsi.
        if (rowIndex === 0 && block.hasHeader !== true && colIndex < row.length - 1) {
          const grip = make('span', 'column-resize-handle'); grip.dataset.colResize = String(colIndex); grip.dataset.colKind = 'table';
          grip.title = 'Tarik untuk mengubah lebar kolom'; grip.setAttribute('aria-label', 'Ubah lebar kolom'); td.append(grip);
        }
      } else td.textContent = value;
      tr.append(td);
    });
    tbody.append(tr);
  });
  table.append(tbody);
  table.style.textAlign = block.align || 'left';
  return table;
}
function createTableWrapper(block, editable) {
  const wrapper = make('div', editable ? 'table-resize-wrapper' : 'preview-table-wrapper');
  wrapper.style.width = (block.width ?? 100) + '%';
  const align = block.align || 'left';
  const offset = block.offset ?? (align === 'right' ? 100 - (block.width ?? 100) : align === 'center' ? (100 - (block.width ?? 100)) / 2 : 0);
  wrapper.style.marginLeft = offset + '%';
  wrapper.style.marginRight = 'auto';
  if (editable) {
    const left = make('span', 'table-width-handle table-width-handle-left'); left.dataset.tableWidth = 'left'; left.title = 'Tarik untuk mengubah lebar kiri tabel';
    const right = make('span', 'table-width-handle table-width-handle-right'); right.dataset.tableWidth = 'right'; right.title = 'Tarik untuk mengubah lebar kanan tabel';
    wrapper.append(left);
    wrapper.append(styledTable(block, true));
    wrapper.append(right);
  } else wrapper.append(styledTable(block, false));
  return wrapper;
}
function createColumnLayout(block, editable) {
  const container = make('div', editable ? 'object-columns' : 'object-columns-preview');
  container.dataset.columnLayout = block.id;
  container.style.width = (block.width ?? 100) + '%';
  container.style.marginLeft = block.align === 'right' ? 'auto' : block.align === 'center' ? 'auto' : '0';
  container.style.marginRight = block.align === 'left' ? 'auto' : block.align === 'center' ? 'auto' : '0';
  const columnGap = block.gap ?? 0;
  container.style.gap = columnGap + 'px';
  const widths = columnWidths(block);
  const gapShare = columnGap * Math.max(0, block.columns.length - 1) / block.columns.length;
  block.columns.forEach((value, index) => {
    const cell = make('div', 'column-cell border-' + (block.border || 'vertical'));
    cell.style.flex = '0 0 calc(' + widths[index] + '% - ' + gapShare + 'px)';
    cell.style.padding = (block.padding ?? 0) + 'px';
    cell.style.textAlign = columnCellAlignment(block, index);
    cell.style.fontWeight = block.bold === true ? '700' : '400';
    cell.style.fontStyle = block.italic === true ? 'italic' : 'normal';
    cell.style.textDecoration = block.underline === true ? 'underline' : 'none';
    if (editable) {
      const placeholder = 'col ' + (index + 1);
      const editEl = createEditableText(value, 'columnCell', { colIndex: index });
      if (value === '') editEl.dataset.placeholder = placeholder;
      // Kolom mendukung teks berbaris-baris seperti paragraph:
      // white-space: pre-wrap agar newline ditampilkan, word-break agar tidak overflow.
      editEl.style.whiteSpace = 'pre-wrap';
      editEl.style.wordBreak = 'break-word';
      cell.append(editEl);
      if (index < block.columns.length - 1) {
        const grip = make('span', 'column-resize-handle column-resize-handle-columns'); grip.dataset.colResize = String(index); grip.dataset.colKind = 'columns';
        grip.title = 'Tarik untuk mengubah lebar kolom'; grip.setAttribute('aria-label', 'Ubah lebar kolom teks'); cell.append(grip);
      }
    } else cell.textContent = value;
    container.append(cell);
  });
  return container;
}
function createCodeGraphic(block) {
  if (block.type === 'qrcode') {
    try { const qr = window.qrcode(0, 'M'); qr.addData(block.value, 'Byte'); qr.make(); const img = document.createElement('img'); img.className = 'generated-code generated-qr'; img.alt = 'QR code untuk ' + block.value; img.src = qr.createDataURL(3, 4); img.style.width = (block.width || 96) + 'px'; img.style.height = 'auto'; img.style.maxWidth = '100%'; return img; }
    catch (error) { return make('span', 'object-placeholder', 'QR tidak valid: ' + (error?.message || 'payload terlalu panjang')); }
  }
  if (block.type === 'barcode') {
    try { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); window.JsBarcode(svg, block.value, { format: 'CODE128', lineColor: '#111111', width: 1.4, height: 48, displayValue: true, font: 'monospace', fontSize: 12, margin: 4 }); svg.classList.add('generated-code', 'generated-barcode'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Barcode ' + block.value); svg.style.width = (block.width || 220) + 'px'; svg.style.maxWidth = '100%'; svg.style.height = 'auto'; return svg; }
    catch (error) { return make('span', 'object-placeholder', 'Barcode tidak valid: ' + (error?.message || 'periksa isi barcode')); }
  }
  return make('span', 'object-placeholder', 'Objek kode tidak dikenal');
}
function applyTextStyle(node, block) {
  const alignment = block.align || 'left';
  node.style.textAlign = alignment;
  node.style.justifyContent = alignment === 'right' ? 'flex-end' : alignment === 'center' ? 'center' : 'flex-start';
  node.style.fontSize = ({ small: '9px', normal: '11px', large: '14px', double: '17px' })[block.size || 'normal'];
  node.style.fontWeight = block.bold === true ? '700' : '400';
  node.style.fontStyle = block.italic === true ? 'italic' : 'normal';
  node.style.textDecoration = block.underline === true ? 'underline' : 'none';
  // Reset doubleHeight remnants: efek visual diterapkan di text child element, bukan block node.
  node.style.lineHeight = '';
  node.style.transform = '';
  node.style.transformOrigin = '';
}
function tableCellAlignment(block, rowIndex, colIndex) {
  return block.cellAlignments?.[rowIndex + 1]?.[colIndex] || block.align || 'left';
}
function columnCellAlignment(block, colIndex) {
  return block.columnAlignments?.[colIndex] || block.align || 'left';
}
function alignmentForTarget(block) {
  if (!block) return 'left';
  if (activeInlineTarget?.blockId === block.id && activeInlineTarget.field === 'tableCell' && block.type === 'table') {
    return tableCellAlignment(block, activeInlineTarget.rowIndex, activeInlineTarget.colIndex);
  }
  if (activeInlineTarget?.blockId === block.id && activeInlineTarget.field === 'columnCell' && block.type === 'columns') {
    return columnCellAlignment(block, activeInlineTarget.colIndex);
  }
  return block.align || 'left';
}
function updateAlignmentButtons() {
  const block = selectedBlock();
  const selectedAlignment = alignmentForTarget(block);
  for (const button of alignmentButtons) {
    const active = Boolean(block) && button.dataset.textAlign === selectedAlignment;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('is-active', active);
    button.disabled = !block || !['text','paragraph','item','total','table','columns','image','qrcode','barcode','rule'].includes(block.type);
  }
}
function applyAlignment(alignment) {
  const block = selectedBlock();
  if (!block || !['left','center','right'].includes(alignment)) return;
  const target = activeInlineTarget?.blockId === block.id ? activeInlineTarget : null;
  mutate(() => {
    if (block.type === 'table' && target?.field === 'tableCell') {
      const rowIndex = target.rowIndex + 1;
      if (!Array.isArray(block.cellAlignments)) {
        block.cellAlignments = Array.from({ length: block.rows.length + 1 }, () => Array(block.headers.length).fill(block.align || 'left'));
      }
      while (block.cellAlignments.length < block.rows.length + 1) {
        block.cellAlignments.push(Array(block.headers.length).fill(block.align || 'left'));
      }
      block.cellAlignments[rowIndex][target.colIndex] = alignment;
    } else if (block.type === 'columns' && target?.field === 'columnCell') {
      if (!Array.isArray(block.columnAlignments)) block.columnAlignments = Array(block.columns.length).fill(block.align || 'left');
      block.columnAlignments[target.colIndex] = alignment;
    } else {
      block.align = alignment;
      if (block.type === 'rule') {
        // Saat alignment rule berubah, tidak ada perubahan data lain — hanya block.align.
      } else if (block.type === 'table') {
        block.cellAlignments = Array.from({ length: block.rows.length + 1 }, () => Array(block.headers.length).fill(alignment));
      } else if (block.type === 'columns') {
        block.columnAlignments = Array(block.columns.length).fill(alignment);
      }
    }
  }, 'Perataan teks diperbarui.');
}
function applyBoxStyle(node, box, kind) {
  if (!box) return;
  for (const side of ['top', 'right', 'bottom', 'left']) {
    node.style[kind + side[0].toUpperCase() + side.slice(1)] = (box[side] ?? 0) + 'px';
  }
}
function createResizableObject(block, content) {
  const wrapper = make('div', 'resizable-object');
  wrapper.style.width = (block.width || (block.type === 'qrcode' ? 96 : block.type === 'barcode' ? 220 : 120)) + 'px';
  wrapper.style.maxWidth = '100%';
  content.style.width = '100%';
  content.style.maxWidth = '100%';
  content.style.height = 'auto';
  wrapper.append(content);
  const handle = make('span', 'object-resize-handle', '↘');
  handle.dataset.objectResize = 'true';
  handle.title = 'Tarik untuk mengubah ukuran objek';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-label', 'Ubah ukuran objek');
  handle.tabIndex = 0;
  wrapper.append(handle);
  return wrapper;
}
function cloneBlockWithFreshIds(block) {
  const clone = cloneDocument({ schemaVersion: 1, title: 'clone', paperWidthMm: 58, currency: 'IDR', blocks: [block] }).blocks[0];
  const refresh = item => {
    item.id = 'b-' + crypto.randomUUID();
    if (item.type === 'section') item.children.forEach(refresh);
  };
  refresh(clone);
  return clone;
}
function renderCanvasBlock(block) {
  const isSection = block.type === 'section';
  const isRule = block.type === 'rule';
  const node = make('div', 'design-block' + (isSection ? ' section-block' : '') + (isRule ? ' design-block-rule' : '') + (block.id === selectedBlockId ? ' is-selected' : ''));
  node.dataset.blockId = block.id;
  node.tabIndex = 0;
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', 'Elemen ' + (isSection ? (block.name || 'section') : block.type));
  applyTextStyle(node, block);
  if (block.margin) applyBoxStyle(node, block.margin, 'margin');
  if (isSection && block.padding) applyBoxStyle(node, block.padding, 'padding');
  if (!isSection && block.blockPadding) applyBoxStyle(node, block.blockPadding, 'padding');
  const drag = make('button', 'block-drag-handle', '⠿');
  drag.type = 'button'; drag.draggable = true; drag.dataset.dragHandle = 'true';
  drag.title = 'Tarik untuk memindahkan elemen'; drag.setAttribute('aria-label', 'Pindahkan elemen');
  node.append(drag);
  if (isSection) {
    const header = make('div', 'section-header');
    header.append(make('span', 'block-type', 'SECTION'));
    header.append(createEditableText(block.name || 'Section baru', 'name'));
    const count = make('span', 'section-child-count', String(block.children.length));
    header.append(count); node.append(header);
    const children = make('div', 'section-children'); children.dataset.sectionChildren = block.id;
    if (!block.children.length) children.append(make('div', 'section-empty', 'Section kosong — sisipkan elemen untuk memulai.'));
    else block.children.forEach(child => children.append(renderCanvasBlock(child)));
    node.append(children);
    return node;
  }
  node.append(make('span', 'block-type', block.type.toUpperCase()));
  if (block.type === 'rule') {
    const ruleWidthPct = block.width ?? 100;
    const ruleAlign = block.align || 'left';
    const rule = make('span', 'design-rule');
    rule.classList.add('rule-' + (block.style || 'solid'));
    rule.style.width = ruleWidthPct + '%';
    if (ruleAlign === 'center') rule.style.marginLeft = ((100 - ruleWidthPct) / 2) + '%';
    else if (ruleAlign === 'right') rule.style.marginLeft = (100 - ruleWidthPct) + '%';
    else rule.style.marginLeft = '0';
    const character = block.character || '-';
    if (character !== '-') { rule.classList.add('rule-character'); rule.textContent = character.repeat(documentModel.paperWidthMm === 58 ? 32 : 48); }
    node.append(rule);
    // Handle drag untuk mengubah panjang garis.
    const ruleHandle = make('span', 'rule-resize-handle');
    ruleHandle.dataset.ruleResize = 'true';
    ruleHandle.title = 'Tarik untuk mengubah panjang garis';
    node.append(ruleHandle);
  } else if (block.type === 'spacer') {
    node.append(make('span', 'object-placeholder', 'Spacer · ' + block.height + ' baris')); node.style.minHeight = (block.height * 8) + 'px';
  } else if (block.type === 'table') {
    node.append(createTableWrapper(block, true));
  } else if (block.type === 'columns') {
    node.append(createColumnLayout(block, true));
  } else if (block.type === 'image') {
    const img = document.createElement('img'); img.src = block.dataUrl; img.alt = block.alt || 'Gambar struk'; node.append(createResizableObject(block, img));
  } else if (block.type === 'qrcode' || block.type === 'barcode') {
    node.classList.add('code-block'); node.style.flexDirection = 'column';
    node.style.alignItems = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
    node.append(createResizableObject(block, createCodeGraphic(block)));
    const value = createEditableText(block.value, 'value'); value.className = 'code-value'; node.append(value);
  } else if (block.type === 'item') {
    node.append(createEditableText(block.name, 'name')); node.append(make('span', 'block-price', money(block.price)));
  } else if (block.type === 'total') {
    node.append(createEditableText(block.label, 'label'), make('strong', 'block-price', money(block.amount)));
  } else if (block.type === 'paragraph') {
    node.classList.add('design-block-paragraph');
    node.style.flexDirection = 'column';
    node.style.alignItems = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
    const paraEl = createEditableText(block.text || '', 'text');
    paraEl.style.whiteSpace = 'pre-wrap';
    paraEl.style.wordBreak = 'break-word';
    node.append(paraEl);
  } else {
    const textEl = createEditableText(block.text, 'text');
    if (block.doubleHeight === true) {
      // Terapkan doubleHeight pada text child element (bukan block node) agar layout flow
      // tetap mereservasi ruang yang cukup dan tidak tumpang tindih dengan blok berikutnya.
      const fontSizePx = { small: 9, normal: 11, large: 14, double: 17 }[block.size || 'normal'];
      textEl.style.display = 'block';
      textEl.style.width = '100%';
      textEl.style.transform = 'scaleY(2)';
      textEl.style.transformOrigin = 'top center';
      textEl.style.marginBottom = fontSizePx + 'px';
    }
    node.append(textEl);
  }
  return node;
}
function renderCanvas() {
  if (!documentModel) {
    // Kondisi kosong: tidak ada dokumen terbuka — tampilkan welcome screen
    designPaper.replaceChildren(make('div', 'welcome-screen',
      'Buka atau buat template baru untuk memulai'));
    designPaper.style.boxSizing = '';
    designPaper.style.width = '';
    designPaper.style.zoom = '';
    designPaper.style.padding = '';
    return;
  }
  const fragment = document.createDocumentFragment();
  documentModel.blocks.forEach(block => fragment.append(renderCanvasBlock(block)));
  designPaper.replaceChildren(fragment);
  const margins = documentModel.layout?.margins || { top: 0, right: 0, bottom: 0, left: 0 };
  const paperWidth = documentModel.paperWidthMm === 58 ? 284 : 364;
  designPaper.style.boxSizing = 'border-box';
  designPaper.style.width = paperWidth + 'px';
  designPaper.style.zoom = String(state.zoom / 100);
  designPaper.style.transform = 'none';
  designPaper.style.transformOrigin = '';
  designPaper.style.padding = (15 + margins.top) + 'px ' + (12 + margins.right) + 'px ' + (20 + margins.bottom) + 'px ' + (12 + margins.left) + 'px';
}
function createPreviewLeaf(block, columns) {
  let line;
  if (block.type === 'rule') {
    const character = block.character || '-';
    const lineClass = 'rule rule-' + (block.style || 'solid') + (character !== '-' ? ' rule-character' : '');
    line = makeLine(lineClass, [make('span', '', character !== '-' ? character.repeat(columns) : '')]);
  } else if (block.type === 'spacer') {
    line = make('div', 'receipt-spacer'); line.style.height = (block.height * 4) + 'px';
  } else if (block.type === 'table') {
    line = createTableWrapper(block, false);
  } else if (block.type === 'columns') {
    line = createColumnLayout(block, false);
  } else if (block.type === 'image') {
    line = makeLine(block.align === 'center' ? 'center' : '', []);
    const img = document.createElement('img'); img.src = block.dataUrl; img.alt = block.alt || 'Gambar struk'; img.style.width = block.width + 'px'; img.style.maxWidth = '100%'; line.append(img);
  } else if (block.type === 'qrcode' || block.type === 'barcode') {
    line = makeLine('code-preview-line', [createCodeGraphic(block)]);
  } else if (block.type === 'item') {
    line = makeLine('', [make('span', '', block.name), make('span', 'right', money(block.price))]);
  } else if (block.type === 'total') {
    line = makeLine('', [make(block.bold ? 'b' : 'span', '', block.label), make(block.bold ? 'b' : 'span', 'right', money(block.amount))]);
  } else if (block.type === 'text' || block.type === 'dynamic') {
    const content = make(block.bold ? 'b' : 'span', '', block.type === 'dynamic' ? block.text || ({ date: 'Tanggal: ', time: 'Waktu: ', datetime: 'Tanggal/waktu: ', receiptNumber: 'No. struk: ' })[block.field] || '' : block.text);
    line = makeLine(block.align === 'center' ? 'center' : '', [content]);
  } else if (block.type === 'paragraph') {
    // Multi-line paragraph: each \n becomes its own thermal-layout-line
    const paraLines = (block.text || '').split('\n');
    const wrapper = make('div', 'receipt-block-preview preview-paragraph');
    applyTextStyle(wrapper, block);
    if (block.margin) applyBoxStyle(wrapper, block.margin, 'margin');
    if (block.blockPadding) applyBoxStyle(wrapper, block.blockPadding, 'padding');
    wrapper.style.fontSize = ({ small: '9px', normal: '12px', large: '15px', double: '18px' })[block.size || 'normal'];
    for (const paraLine of paraLines) {
      const content = make(block.bold ? 'b' : 'span', '', paraLine);
      const lineEl = makeLine(block.align === 'center' ? 'center' : '', [content]);
      lineEl.style.justifyContent = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
      wrapper.append(lineEl);
    }
    return wrapper;
  } else return null;
  const wrapper = make('div', 'receipt-block-preview preview-' + block.type);
  applyTextStyle(wrapper, block);
  if (block.margin) applyBoxStyle(wrapper, block.margin, 'margin');
  if (block.blockPadding) applyBoxStyle(wrapper, block.blockPadding, 'padding');
  wrapper.style.fontSize = ({ small: '9px', normal: '12px', large: '15px', double: '18px' })[block.size || 'normal'];
  if (block.type === 'table') {
    wrapper.style.width = '100%';
  } else if (block.type === 'columns') {
    wrapper.style.width = '100%';
  }
  if (block.align === 'right') wrapper.style.textAlign = 'right';
  if (block.type !== 'table' && block.type !== 'columns') {
    line.style.justifyContent = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
    const price = line.querySelector('.right');
    if (price && block.align !== 'left') price.style.marginLeft = '0';
  }
  if (block.type === 'image') {
    line.style.justifyContent = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
  }
  if (block.type === 'qrcode' || block.type === 'barcode') {
    line.style.justifyContent = block.align === 'right' ? 'flex-end' : block.align === 'center' ? 'center' : 'flex-start';
  }
  wrapper.append(line);
  return wrapper;
}
function renderThermalLayoutPreview(layout, target) {
  // Add top margin spacing from profile
  if (layout.profile.topFeedLines > 0) {
    const spacer = make('div', 'thermal-layout-spacer');
    spacer.style.height = (layout.profile.topFeedLines * 3) + 'px';
    spacer.setAttribute('aria-hidden', 'true');
    target.append(spacer);
  }

  for (const operation of layout.operations) {
    if (operation.type === 'cut') continue;
    if (operation.type === 'feed') {
      // Convert feed lines to visual spacing (3px per line to match thermal printer)
      const spacingPx = Math.max(0, Math.min(20, operation.lines)) * 3;
      if (spacingPx > 0) {
        const spacer = make('div', 'thermal-layout-spacer');
        spacer.style.height = spacingPx + 'px';
        spacer.setAttribute('aria-hidden', 'true');
        target.append(spacer);
      }
      continue;
    }
    if (operation.type === 'image') {
      const line = make('div', 'thermal-layout-line thermal-layout-media');
      line.style.justifyContent = operation.align === 'right' ? 'flex-end' : operation.align === 'left' ? 'flex-start' : 'center';
      const img = document.createElement('img');
      img.src = operation.dataUrl;
      img.alt = operation.alt || 'Gambar struk';
      img.style.width = (operation.screenWidth || operation.width) + 'px';
      img.style.maxWidth = '100%';
      line.append(img);
      target.append(line);
      continue;
    }
    if (operation.type === 'qrcode' || operation.type === 'barcode') {
      const line = make('div', 'thermal-layout-line thermal-layout-media');
      line.style.justifyContent = operation.align === 'right' ? 'flex-end' : operation.align === 'left' ? 'flex-start' : 'center';
      line.append(createCodeGraphic({ type: operation.type, value: operation.value, width: operation.screenWidth || operation.width }));
      target.append(line);
      continue;
    }
    const text = operation.type === 'rule'
      ? ' '.repeat(operation.marginLeft || 0) + (operation.character || '-').slice(0, 1).repeat(Math.max(1, Math.min(layout.profile.effectiveColumns, operation.width || layout.profile.effectiveColumns)))
      : operation.text;
    const line = make('div', 'thermal-layout-line', text);
    line.style.textAlign = operation.align || 'left';
    line.style.fontWeight = operation.bold ? '700' : '400';
    line.style.fontStyle = operation.italic ? 'italic' : 'normal';
    line.style.textDecoration = operation.underline ? 'underline' : 'none';
    if (operation.size === 'double' || operation.size === 'large') line.style.fontSize = '1.2em';
    else if (operation.size === 'small') line.style.fontSize = '0.75em';
    // ukuran normal: biarkan inherit dari baseFontSize yang dihitung di renderPreview()
    if (operation.doubleHeight === true) {
      // Visualisasikan double-height di preview: scaleY(2) + marginBottom untuk mencegah overlap.
      line.style.display = 'inline-block';
      line.style.width = '100%';
      line.style.transform = 'scaleY(2)';
      line.style.transformOrigin = 'top center';
      line.style.marginBottom = '0.6em';
    }
    if (operation.type === 'rule' && operation.style === 'double') line.style.fontWeight = '700';
    target.append(line);
  }

  // Add bottom margin spacing from profile
  if (layout.profile.bottomFeedLines > 0) {
    const spacer = make('div', 'thermal-layout-spacer');
    spacer.style.height = (layout.profile.bottomFeedLines * 3) + 'px';
    spacer.setAttribute('aria-hidden', 'true');
    target.append(spacer);
  }
}
function renderPreviewBlocks(blocks, target, columns) {
  for (const block of blocks) {
    if (block.type === 'section') {
      const section = make('div', 'receipt-section-preview');
      section.dataset.sectionId = block.id;
      applyBoxStyle(section, block.margin, 'margin');
      applyBoxStyle(section, block.padding, 'padding');
      renderPreviewBlocks(block.children, section, columns);
      target.append(section);
    } else {
      const leaf = createPreviewLeaf(block, columns);
      if (leaf) target.append(leaf);
    }
  }
}
function renderPreview() {
  if (!documentModel) {
    receiptPreview.replaceChildren();
    receiptPreview.style.width = '';
    receiptPreview.style.fontSize = '';
    return;
  }
  const thermalLayout = createThermalLayout(documentModel);
  const fragment = document.createDocumentFragment();
  renderThermalLayoutPreview(thermalLayout, fragment);
  receiptPreview.replaceChildren(fragment);
  // Samakan lebar preview dengan lebar design-paper agar tampilan kertas konsisten.
  // 58mm → 284px, 80mm → 364px (sama dengan designPaper di renderCanvas).
  const paperWidth = documentModel.paperWidthMm === 58 ? 284 : 364;
  const PADDING_X = 12;
  const contentWidth = paperWidth - PADDING_X * 2;
  const columns = thermalLayout.profile.effectiveColumns;
  // Hitung font-size agar teks monospace (Courier New, char-width ≈ 0.6× font-size)
  // mengisi penuh lebar konten sehingga tidak ada whitespace di kanan preview.
  const charWidthNeeded = contentWidth / columns;
  const baseFontSize = Math.round((charWidthNeeded / 0.6) * 10) / 10;
  receiptPreview.style.boxSizing = 'border-box';
  receiptPreview.style.width = paperWidth + 'px';
  receiptPreview.style.fontSize = baseFontSize + 'px';
  // Padding sisi disesuaikan agar konten thermal pas di dalam border kertas struk.
  receiptPreview.style.paddingTop = '12px';
  receiptPreview.style.paddingRight = PADDING_X + 'px';
  receiptPreview.style.paddingBottom = '12px';
  receiptPreview.style.paddingLeft = PADDING_X + 'px';
  receiptPreview.className = 'receipt-preview zoom-' + state.zoom + ' thermal-layout-preview';
  receiptPreview.dataset.paper = String(documentModel.paperWidthMm);
  designPaper.dataset.paper = String(documentModel.paperWidthMm);
  previewStage.classList.toggle('show-guides', state.guides);
  $('editor-surface').classList.toggle('show-guides', state.guides);
  paperButtons.forEach(button => {
    const active = Number(button.dataset.paper) === documentModel.paperWidthMm;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  zoomValue.textContent = state.zoom + '%';
  paperChip.textContent = documentModel.paperWidthMm + ' mm'; canvasWidthLabel.textContent = documentModel.paperWidthMm + ' mm';
  previewDimensions.textContent = documentModel.paperWidthMm + ' mm · ' + thermalLayout.profile.columns + ' kolom · layout thermal';
}
function renderInspector() {
  const block = selectedBlock();
  selectedLabel.textContent = block ? 'Elemen: ' + block.type : 'Pilih elemen di kanvas';
  textInput.disabled = !block || !['text', 'paragraph', 'dynamic', 'item', 'total', 'qrcode', 'barcode'].includes(block.type);
  priceInput.disabled = !block || block.type !== 'item';
  textInput.value = !block ? '' : block.type === 'item' ? block.name : block.type === 'total' ? block.label : ['text','paragraph','dynamic'].includes(block.type) ? (block.text || '') : ['qrcode', 'barcode'].includes(block.type) ? (block.value || '') : '';
  priceInput.value = block?.type === 'item' ? String(block.price) : '';
  sizeInput.disabled = !block || !['text','paragraph','item','total','table','columns'].includes(block.type);
  sizeInput.value = block?.size || 'normal';
  boldInput.disabled = !block || !['text','paragraph','item','total','table','columns'].includes(block.type);
  boldInput.checked = Boolean(block?.bold);
  italicInput.disabled = !block || !['text','paragraph','item','total','table','columns'].includes(block.type);
  italicInput.checked = Boolean(block?.italic);
  underlineInput.disabled = !block || !['text','paragraph','item','total','table','columns'].includes(block.type);
  underlineInput.checked = Boolean(block?.underline);
  doubleHeightInput.disabled = !block || !['text','item','total'].includes(block.type);
  doubleHeightInput.checked = Boolean(block?.doubleHeight);
  spacerHeightInput.disabled = !block || block.type !== 'spacer';
  spacerHeightInput.value = block?.type === 'spacer' ? String(block.height) : '';
  imageWidthInput.disabled = !block || !['image','qrcode','barcode'].includes(block.type);
  imageWidthInput.value = block && ['image','qrcode','barcode'].includes(block.type) ? String(block.width || (block.type === 'qrcode' ? 96 : block.type === 'barcode' ? 220 : '')) : '';
  ruleStyleInput.disabled = !block || block.type !== 'rule';
  ruleStyleInput.value = block?.type === 'rule' ? (block.style || 'solid') : 'solid';
  tableBorderInput.disabled = !block || block.type !== 'table';
  tableBorderInput.value = block?.type === 'table' ? (block.border || 'all') : 'all';
  totalAmountInput.disabled = !block || block.type !== 'total';
  totalAmountInput.value = block?.type === 'total' ? String(block.amount) : '';
  ruleCharacterInput.disabled = !block || block.type !== 'rule';
  ruleCharacterInput.value = block?.type === 'rule' ? (block.character || '-') : '-';
  imageAltInput.disabled = !block || block.type !== 'image';
  imageAltInput.value = block?.type === 'image' ? (block.alt || '') : '';
  tableStructureActions.hidden = !block || block.type !== 'table';
  $('table-add-row').disabled = !block || block.type !== 'table' || block.rows.length >= 100;
  $('table-remove-row').disabled = !block || block.type !== 'table' || block.rows.length <= 0;
  $('table-add-column').disabled = !block || block.type !== 'table' || block.headers.length >= 6;
  $('table-remove-column').disabled = !block || block.type !== 'table' || block.headers.length <= 1;
  tableLayoutFields.hidden = !block || block.type !== 'table';
  tableHeaderInput.disabled = !block || block.type !== 'table';
  tableHeaderInput.checked = block?.type === 'table' ? (block.hasHeader === true) : false;
  // Wrap per-cell: tampilkan status wrap untuk cell yang aktif; jika tidak ada cell aktif, disabled
  if (block?.type === 'table' && activeCellKey !== null) {
    tableWrapInput.disabled = false;
    const globalNoWrap = block.wrapText === false;
    const cellNoWrapMap = (block.cellNoWrap && typeof block.cellNoWrap === 'object') ? block.cellNoWrap : {};
    const cellIsNoWrap = globalNoWrap || cellNoWrapMap[activeCellKey] === true;
    tableWrapInput.checked = !cellIsNoWrap;
    const cellInfoEl = $('cell-wrap-info');
    if (cellInfoEl) {
      const [rStr, cStr] = activeCellKey.split(',');
      const r = Number(rStr), c = Number(cStr);
      const colLetter = String.fromCharCode(65 + c);
      cellInfoEl.textContent = r < 0 ? '(Header ' + colLetter + ')' : '(Baris ' + (r + 1) + ' Kol ' + colLetter + ')';
    }
  } else {
    tableWrapInput.disabled = true;
    tableWrapInput.checked = true;
    const cellInfoEl = $('cell-wrap-info');
    if (cellInfoEl) cellInfoEl.textContent = block?.type === 'table' ? '(klik cell)' : '';
  }
  tableWidthInput.disabled = !block || block.type !== 'table';
  tableWidthInput.value = block?.type === 'table' ? String(block.width ?? 100) : '100';
  tablePaddingInput.disabled = !block || block.type !== 'table';
  tablePaddingInput.value = block?.type === 'table' ? String(block.padding ?? 0) : '0';
  columnsLayoutFields.hidden = !block || block.type !== 'columns';
  columnsWidthInput.disabled = !block || block.type !== 'columns';
  columnsWidthInput.value = block?.type === 'columns' ? String(block.width ?? 100) : '100';
  columnsPaddingInput.disabled = !block || block.type !== 'columns';
  columnsPaddingInput.value = block?.type === 'columns' ? String(block.padding ?? 0) : '0';
  columnsGapInput.disabled = !block || block.type !== 'columns';
  columnsGapInput.value = block?.type === 'columns' ? String(block.gap ?? 0) : '0';
  columnsBorderInput.disabled = !block || block.type !== 'columns';
  columnsBorderInput.value = block?.type === 'columns' ? (block.border || 'vertical') : 'vertical';
  columnWidthsInput.disabled = !block || block.type !== 'columns';
  columnWidthsInput.value = block?.type === 'columns' ? columnWidths(block).join(', ') : '';
  sectionLayoutFields.hidden = !block || block.type !== 'section';
  sectionNameInput.disabled = !block || block.type !== 'section';
  sectionNameInput.value = block?.type === 'section' ? (block.name || 'Section baru') : '';
  sectionChildCountInput.value = block?.type === 'section' ? String(block.children.length) : '0';
  blockSpacingFields.hidden = !block;
  const spacingPadding = block?.type === 'section' ? block.padding : block?.blockPadding;
  for (const side of spacingSides) {
    marginInputs[side].disabled = !block;
    marginInputs[side].value = String(block?.margin?.[side] ?? 0);
    paddingInputs[side].disabled = !block;
    paddingInputs[side].value = String(spacingPadding?.[side] ?? 0);
  }
  // Saat layout terkunci, nonaktifkan seluruh input properti (kecuali hanya duplikasi yang tetap bisa dilakukan).
  if (isLayoutLocked()) {
    const allInputs = $('block-inspector').querySelectorAll('input, select, button');
    allInputs.forEach(el => { el.disabled = true; });
  }
  updateAlignmentButtons();
}
function renderAll() {
  renderCanvas();
  renderPreview();
  if (documentModel) renderInspector();
  const countLabel = $('element-count');
  if (countLabel) countLabel.textContent = documentModel ? (countAllBlocks() + ' elemen') : '0 elemen';
  updateHistoryButtons();
}
let recoveryTimer = null;
function scheduleRecoverySnapshot() {
  if (recoveryTimer) clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(async () => {
    try {
      if (window.trs?.saveRecoverySnapshot && isDirty) {
        await window.trs.saveRecoverySnapshot(cloneDocument(documentModel), currentFilePath);
      }
    } catch {}
  }, 1000);
}

function setPaper(width) {
  if (![58, 80].includes(width)) return;
  mutate(() => { documentModel.paperWidthMm = width; }, 'Lebar kertas diubah ke ' + width + ' mm.');
  window.trs?.setPreference?.('defaultPaperWidth', width).catch(() => {});
  // Perbarui atribut max pada input margin/padding sesuai lebar kertas baru.
  updateSpacingMaxAttr(width);
}
function updateSpacingMaxAttr(paperWidthMm) {
  const max = paperWidthMm === 80 ? '120' : '60';
  for (const side of spacingSides) {
    marginInputs[side].max = max;
    paddingInputs[side].max = max;
  }
  // Perbarui juga input margin global di dialog.
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const el = $('global-margin-' + side);
    if (el) el.max = max;
  }
}
function setZoom(value) {
  state.zoom = Math.min(150, Math.max(60, value));
  designPaper.style.zoom = String(state.zoom / 100);
  renderPreview();
  zoomValue.textContent = state.zoom + '%';
  setStatus('Zoom area kerja dan preview ' + state.zoom + '%.');
  window.trs?.setPreference?.('zoom', state.zoom).catch(() => {});
}
function selectBlock(id) {
  selectedBlockId = id;
  // Never replace canvas DOM during a pointer/click sequence. Replacing the target
  // between the two click events prevents Chromium from emitting a usable dblclick
  // and destroys the node that should receive keyboard input.
  designPaper.querySelectorAll('[data-block-id]').forEach(node => node.classList.toggle('is-selected', node.dataset.blockId === id));
  renderInspector();
}
function addBlock(type) {
  if (isLayoutLocked()) { setStatus('Layout terkunci — tambah elemen tidak diizinkan.'); return; }
  const id = 'b-' + crypto.randomUUID();
  mutate(() => {
    const templates = {
      item: { id, type: 'item', name: 'Item baru', price: 0 },
      rule: { id, type: 'rule', style: 'solid', character: '-', width: 100, align: 'left' },
      spacer: { id, type: 'spacer', height: 2 },
      table: { id, type: 'table', headers: ['Kolom 1', 'Kolom 2'], rows: [['', ''], ['', '']], border: 'all', columnWidths: [50, 50], width: 100, padding: 0, align: 'left', size: 'normal', bold: false, hasHeader: false },
      columns: { id, type: 'columns', columns: ['', ''], columnWidths: [50, 50], width: 100, padding: 0, gap: 0, border: 'vertical', align: 'left' },
      section: { id, type: 'section', name: 'Section baru', children: [], margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 } },
      qrcode: { id, type: 'qrcode', value: 'https://example.invalid', width: 96, align: 'center' },
      barcode: { id, type: 'barcode', value: '1234567890', width: 220, align: 'center' },
      text: { id, type: 'text', text: 'Teks baru', align: 'left', bold: false, size: 'normal' },
      paragraph: { id, type: 'paragraph', text: 'Paragraf baru\nBaris kedua', align: 'left', bold: false, italic: false, underline: false, size: 'normal' }
    };
    insertNewBlock(templates[type] || templates.text);
  }, 'Objek ' + type + ' ditambahkan.');
}
paperButtons.forEach(button => button.addEventListener('click', () => setPaper(Number(button.dataset.paper))));
$('zoom-out').addEventListener('click', () => setZoom(state.zoom - 10));
$('zoom-in').addEventListener('click', () => setZoom(state.zoom + 10));
$('zoom-fit').addEventListener('click', () => setZoom(100));
guideButton.addEventListener('click', () => {
  state.guides = !state.guides;
  guideButton.setAttribute('aria-pressed', String(state.guides));
  guideButton.title = state.guides ? 'Sembunyikan panduan' : 'Tampilkan panduan';
  renderPreview();
  renderCanvas();
  setStatus(state.guides ? 'Panduan ukuran ditampilkan.' : 'Panduan ukuran disembunyikan.');
  window.trs?.setPreference?.('guides', state.guides).catch(() => {});
});
const layoutLockButton = $('layout-lock-button');
layoutLockButton?.addEventListener('click', () => {
  if (!hasActiveTab()) { setStatus('Buka dokumen untuk menggunakan kunci layout.'); return; }
  state.layoutLocked = !state.layoutLocked;
  // Reset pelacakan blok duplikat setiap kali status lock berubah:
  // blok yang sudah ada saat dikunci tidak dapat dihapus.
  duplicatedBlockIds = new Set();
  // Simpan status lock ke tab aktif agar per-dokumen
  tabs[activeTabIdx].layoutLocked = state.layoutLocked;
  tabs[activeTabIdx].duplicatedBlockIds = new Set();
  layoutLockButton.setAttribute('aria-pressed', String(state.layoutLocked));
  // Ikon gembok: closed-lock saat terkunci, open-lock saat bebas
  layoutLockButton.innerHTML = state.layoutLocked
    ? `<svg aria-hidden="true" class="toolbar-icon" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`
    : `<svg aria-hidden="true" class="toolbar-icon" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
  layoutLockButton.title = state.layoutLocked
    ? 'Layout terkunci — klik untuk membuka kunci'
    : 'Kunci layout (mencegah perubahan properti dan drag)';
  layoutLockButton.classList.toggle('is-active', state.layoutLocked);
  if (documentModel) renderInspector();
  setStatus(state.layoutLocked ? 'Layout terkunci. Teks masih bisa diedit.' : 'Kunci layout dibuka.');
});
let draggedBlockId = null;
designPaper.addEventListener('dragstart', event => {
  const handle = event.target.closest('[data-drag-handle]');
  if (!handle) { event.preventDefault(); return; }
  if (isLayoutLocked()) { event.preventDefault(); return; }
  const node = handle.closest('[data-block-id]');
  if (!node) { event.preventDefault(); return; }
  draggedBlockId = node.dataset.blockId;
  node.classList.add('is-dragging');
  if (event.dataTransfer) { event.dataTransfer.setData('text/plain', draggedBlockId); event.dataTransfer.effectAllowed = 'move'; }
});
designPaper.addEventListener('dragover', event => {
  if (!draggedBlockId) return;
  const target = event.target.closest('[data-block-id]');
  if (target && target.dataset.blockId !== draggedBlockId) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; }
});
designPaper.addEventListener('drop', event => {
  if (!draggedBlockId) return;
  if (isLayoutLocked()) { draggedBlockId = null; return; }
  const sourceId = draggedBlockId; const targetNode = event.target.closest('[data-block-id]');
  draggedBlockId = null;
  if (!targetNode || targetNode.dataset.blockId === sourceId) return;
  event.preventDefault();
  const initialSource = findBlockEntry(sourceId); const initialTarget = findBlockEntry(targetNode.dataset.blockId);
  if (!initialSource || !initialTarget) return;
  if (initialSource.block.type === 'section' && containsBlockId(initialSource.block.children, initialTarget.block.id)) return;
  const after = event.clientY > targetNode.getBoundingClientRect().top + targetNode.getBoundingClientRect().height / 2;
  mutate(() => {
    const source = findBlockEntry(sourceId); const target = findBlockEntry(targetNode.dataset.blockId);
    if (!source || !target) return;
    const moving = source.block;
    source.list.splice(source.index, 1);
    const refreshedTarget = findBlockEntry(target.block.id);
    if (!refreshedTarget) return;
    if (refreshedTarget.block.type === 'section') refreshedTarget.block.children.push(moving);
    else refreshedTarget.list.splice(refreshedTarget.index + (after ? 1 : 0), 0, moving);
    selectedBlockId = sourceId;
  }, 'Urutan elemen diperbarui.');
});
designPaper.addEventListener('dragend', () => { draggedBlockId = null; designPaper.querySelectorAll('.is-dragging').forEach(node => node.classList.remove('is-dragging')); });
function containsBlockId(blocks, id) {
  return blocks.some(block => block.id === id || (block.type === 'section' && containsBlockId(block.children, id)));
}
const editorSurface = $('editor-surface');
editorSurface.addEventListener('click', event => {
  if (event.target.closest('[data-block-id]') || event.target.closest('.canvas-ruler')) return;
  if (event.target === editorSurface) {
    selectedBlockId = null;
    renderCanvas();
    renderInspector();
  }
});
function resolveInlineEditor(event) {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  if (!target) return null;
  // Resize/reorder handles are controls, not text-edit targets.
  if (target.closest('[data-col-resize], [data-table-width], [data-drag-handle], [data-object-resize]')) return null;
  const direct = target.closest('[data-inline-edit]');
  if (direct) return direct;

  const cell = target.closest('td, th, .column-cell, .section-header');
  if (cell) return cell.querySelector('[data-inline-edit]');

  // A double-click can land on the block padding/type label rather than on the
  // inner span. Resolve the block's primary editable field instead of failing.
  const blockNode = target.closest('[data-block-id]');
  if (!blockNode) return null;
  const block = findBlockEntry(blockNode.dataset.blockId)?.block;
  if (!block) return null;
  const fieldByType = {
    text: 'text', paragraph: 'text', dynamic: 'text', item: 'name', total: 'label',
    section: 'name', qrcode: 'value', barcode: 'value'
  };
  const field = fieldByType[block.type];
  if (field) return blockNode.querySelector('[data-field="' + field + '"]');
  // For tables/columns, clicking a non-cell part of the block falls back to the
  // first editable cell so the whole block remains operable by double-click.
  if (block.type === 'table' || block.type === 'columns') return blockNode.querySelector('[data-inline-edit]');
  return null;
}
function trackInlineTarget(editor, blockId) {
  if (!editor) { activeInlineTarget = null; return; }
  activeInlineTarget = {
    blockId,
    field: editor.dataset.field,
    rowIndex: Number(editor.dataset.rowIndex ?? -2),
    colIndex: Number(editor.dataset.colIndex ?? -1)
  };
}
function getInlineModelValue(block, cell) {
  const field = cell.dataset.field;
  if (field === 'tableCell' && block.type === 'table') {
    const row = Number(cell.dataset.rowIndex), col = Number(cell.dataset.colIndex);
    return row < 0 ? block.headers[col] : block.rows[row]?.[col];
  }
  if (field === 'columnCell' && block.type === 'columns') return block.columns[Number(cell.dataset.colIndex)];
  return Object.hasOwn(block, field) ? block[field] : undefined;
}
function setInlineModelValue(block, cell, value) {
  const field = cell.dataset.field;
  if (field === 'tableCell' && block.type === 'table') {
    const row = Number(cell.dataset.rowIndex), col = Number(cell.dataset.colIndex);
    if (row < 0) block.headers[col] = value;
    else if (block.rows[row]) block.rows[row][col] = value;
    else return false;
    return true;
  }
  if (field === 'columnCell' && block.type === 'columns') {
    const index = Number(cell.dataset.colIndex);
    if (index < 0 || index >= block.columns.length) return false;
    block.columns[index] = value;
    return true;
  }
  if (['text','name','label','value'].includes(field) && Object.hasOwn(block, field)) {
    block[field] = value;
    return true;
  }
  return false;
}
function inlineValueForCommit(cell, block) {
  const field = cell.dataset.field;
  const max = field === 'value' && block.type === 'qrcode' ? 2000 : field === 'value' && block.type === 'barcode' ? 128 : block.type === 'paragraph' ? 2000 : field === 'columnCell' ? 2000 : 200;
  // Untuk paragraph dan columnCell: preserve newlines via innerText.
  const raw = (block.type === 'paragraph' || field === 'columnCell') ? (cell.innerText ?? cell.textContent) : cell.textContent;
  return raw.slice(0, max);
}
function ensureInlineEditSession(cell, blockId) {
  if (activeInlineEditSession?.element === cell && activeInlineEditSession.blockId === blockId) return activeInlineEditSession;
  const block = findBlockEntry(blockId)?.block;
  if (!block) return null;
  activeInlineEditSession = {
    element: cell,
    blockId,
    originalValue: String(getInlineModelValue(block, cell) ?? ''),
    wasDirty: isDirty,
    undoSaved: false,
    undoBefore: [...state.undo],
    redoBefore: [...state.redo]
  };
  return activeInlineEditSession;
}
designPaper.addEventListener('input', event => {
  const cell = event.target instanceof Element ? event.target.closest('[data-inline-edit][contenteditable="true"]') : null;
  if (!cell) return;
  const blockNode = cell.closest('[data-block-id]');
  const blockId = blockNode?.dataset.blockId;
  const block = findBlockEntry(blockId)?.block;
  if (!block) return;
  const session = ensureInlineEditSession(cell, blockId);
  const value = inlineValueForCommit(cell, block);
  if (String(getInlineModelValue(block, cell) ?? '') === value) return;
  const before = cloneDocument(documentModel);
  if (!session.undoSaved) {
    session.undoBefore = [...state.undo];
    session.redoBefore = [...state.redo];
    saveUndoPoint();
    session.undoSaved = true;
  }
  try {
    if (!setInlineModelValue(block, cell, value)) return;
    validateDocument(documentModel);
  } catch (error) {
    documentModel = before;
    cell.textContent = String(getInlineModelValue(findBlockEntry(blockId)?.block || block, cell) ?? '');
    state.undo = session.undoBefore;
    state.redo = session.redoBefore;
    session.undoSaved = false;
    updateHistoryButtons();
    setStatus('Edit tidak diterapkan: ' + String(error?.message || error));
    return;
  }
  isDirty = true;
  renderPreview();
  updateHistoryButtons();
  setStatus('Isi elemen diperbarui.');
}, true);
function beginInlineEdit(editor, blockId) {
  if (!editor || !blockId || !editor.isConnected) return false;
  trackInlineTarget(editor, blockId);
  ensureInlineEditSession(editor, blockId);
  selectedBlockId = blockId;
  designPaper.querySelectorAll('[data-block-id]').forEach(node => node.classList.toggle('is-selected', node.dataset.blockId === blockId));
  // Set editability before focusing, and leave this exact node mounted until blur.
  editor.setAttribute('contenteditable', 'true');
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('aria-label', 'Edit teks langsung');
  editor.setAttribute('spellcheck', 'false');
  editor.focus();
  // Tempatkan kursor di akhir teks (bukan select-all) agar teks yang ada tidak terhapus
  // saat pengguna langsung mengetik setelah double-klik.
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    // Cari node teks paling akhir; jika tidak ada, gunakan elemen editor itu sendiri.
    let lastNode = editor;
    let lastOffset = editor.childNodes.length;
    if (editor.lastChild) {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let node = walker.lastChild();
      if (!node) { node = editor.lastChild; lastNode = node; lastOffset = node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length; }
      else { lastNode = node; lastOffset = node.length; }
    }
    try { range.setStart(lastNode, lastOffset); range.collapse(true); } catch { range.selectNodeContents(editor); range.collapse(false); }
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return document.activeElement === editor;
}
designPaper.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  const blockNode = target?.closest('[data-block-id]');
  if (blockNode) {
    const editor = resolveInlineEditor(event);
    trackInlineTarget(editor, blockNode.dataset.blockId);
    // Selection is class-only; never render the canvas from this handler.
    selectBlock(blockNode.dataset.blockId);
    // Tracking cell aktif tabel untuk inspector per-cell
    const tableCell = target.closest('td, th');
    if (tableCell && blockNode) {
      const editEl = tableCell.querySelector('[data-inline-edit]');
      if (editEl && editEl.dataset.rowIndex !== undefined && editEl.dataset.colIndex !== undefined) {
        const newKey = editEl.dataset.rowIndex + ',' + editEl.dataset.colIndex;
        if (newKey !== activeCellKey) {
          activeCellKey = newKey;
          // Hapus highlight lama & tambahkan ke cell baru (tanpa re-render penuh)
          blockNode.querySelectorAll('.is-active-cell').forEach(el => el.classList.remove('is-active-cell'));
          tableCell.classList.add('is-active-cell');
          renderInspector();
        }
      }
    } else if (!tableCell && findBlockEntry(blockNode.dataset.blockId)?.block?.type === 'table') {
      // Klik di luar cell tabel tapi masih di block — pertahankan cell aktif
    } else if (!tableCell) {
      // Pindah ke blok non-tabel — reset cell aktif
      if (activeCellKey !== null) { activeCellKey = null; renderInspector(); }
    }
    if (event.detail >= 2 && editor) {
      event.preventDefault();
      beginInlineEdit(editor, blockNode.dataset.blockId);
    }
  } else if (target === designPaper || target?.closest('.section-children') && target.classList.contains('section-empty') === false && target.children.length === 0) {
    activeInlineTarget = null;
    selectedBlockId = null;
    activeCellKey = null;
    renderCanvas();
    renderInspector();
  }
});
// Capture dblclick on the editor surface before any child/bubble handler can alter
// the event target. This also covers nested section, table and columns content.
$('editor-surface').addEventListener('dblclick', event => {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  const blockNode = target?.closest('[data-block-id]');
  const editor = resolveInlineEditor(event);
  if (!blockNode || !editor) return;
  event.preventDefault();
  event.stopPropagation();
  beginInlineEdit(editor, blockNode.dataset.blockId);
}, true);
designPaper.addEventListener('keydown', event => {
  if (event.target.closest('[data-inline-edit]')) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const block = event.target.closest('[data-block-id]');
  if (block) { event.preventDefault(); selectBlock(block.dataset.blockId); }
});
designPaper.addEventListener('contextmenu', event => {
  const node = event.target.closest('[data-block-id]');
  if (!node) { blockContextMenu.hidden = true; return; }
  event.preventDefault();
  activeInlineTarget = null;
  selectBlock(node.dataset.blockId);
  // Sembunyikan item menu yang tidak diizinkan saat layout terkunci
  const locked = isLayoutLocked();
  blockContextMenu.querySelectorAll('[data-lock-hidden]').forEach(el => {
    el.hidden = locked;
  });
  const deleteMenuItem = blockContextMenu.querySelector('[data-context-action="delete"]');
  if (deleteMenuItem) {
    deleteMenuItem.hidden = !canDeleteBlock(node.dataset.blockId);
  }
  blockContextMenu.hidden = false;
  blockContextMenu.style.left = Math.max(8, Math.min(event.clientX, window.innerWidth - 230)) + 'px';
  blockContextMenu.style.top = Math.max(8, Math.min(event.clientY, window.innerHeight - 245)) + 'px';
});
document.addEventListener('pointerdown', event => {
  if (!blockContextMenu.hidden && !event.target.closest('#block-context-menu')) blockContextMenu.hidden = true;
});
blockContextMenu.addEventListener('click', event => {
  const action = event.target.closest('[data-context-action]')?.dataset.contextAction;
  if (!action) return;
  blockContextMenu.hidden = true;
  if (action === 'insert-text') addBlock('text');
  else if (action === 'insert-paragraph') addBlock('paragraph');
  else if (action === 'insert-section') addBlock('section');
  else if (action === 'duplicate') duplicateSelectedBlock();
  else if (action === 'delete') deleteSelectedBlock();
  else if (action === 'move-up' || action === 'move-down') {
    const entry = findBlockEntry(selectedBlockId);
    if (!entry) return;
    const next = entry.index + (action === 'move-up' ? -1 : 1);
    if (next < 0 || next >= entry.list.length) return;
    mutate(() => { const [item] = entry.list.splice(entry.index, 1); entry.list.splice(next, 0, item); }, 'Urutan elemen diperbarui.');
  }
});
textInput.addEventListener('change', () => {
  const block = selectedBlock();
  if (!block || !['text', 'paragraph', 'item', 'total', 'qrcode', 'barcode'].includes(block.type)) return;
  const value = textInput.value.slice(0, block.type === 'qrcode' ? 2000 : block.type === 'paragraph' ? 2000 : 200);
  const key = ['text', 'paragraph', 'dynamic'].includes(block.type) ? 'text' : block.type === 'item' ? 'name' : block.type === 'total' ? 'label' : 'value';
  if (block[key] === value) return;
  mutate(() => { block[key] = value; }, 'Isi elemen diperbarui.');
});
function commitInlineChange(block, apply, message, preserveCanvas) {
  const before = captureHistoryState(); const undoBefore = [...state.undo]; const redoBefore = [...state.redo];
  saveUndoPoint();
  try { apply(); validateDocument(documentModel); }
  catch (error) {
    documentModel = cloneDocument(before.document); selectedBlockId = before.selectedBlockId;
    state.undo = undoBefore; state.redo = redoBefore; renderAll();
    setStatus('Edit tidak diterapkan: ' + String(error?.message || error)); return false;
  }
  isDirty = true;
  if (preserveCanvas) { renderPreview(); renderInspector(); updateHistoryButtons(); } else renderAll();
  setStatus(message); return true;
}
function finishInlineEdit(cell) {
  if (!cell) return;
  const blockNode = cell.closest('[data-block-id]');
  const blockId = blockNode?.dataset.blockId;
  const block = findBlockEntry(blockId)?.block;
  const session = activeInlineEditSession?.element === cell ? activeInlineEditSession : null;
  if (block) {
    const value = inlineValueForCommit(cell, block);
    const oldValue = String(getInlineModelValue(block, cell) ?? '');
    // Input events sync normal typing. This is a safeguard for edits applied by
    // assistive technology or scripts that changed text without dispatching input.
    if (oldValue !== value) {
      const before = cloneDocument(documentModel);
      const undoBefore = [...state.undo];
      const redoBefore = [...state.redo];
      if (!session?.undoSaved) saveUndoPoint();
      try {
        if (!setInlineModelValue(block, cell, value)) throw new Error('Field teks tidak dapat disimpan.');
        validateDocument(documentModel);
        isDirty = true;
        renderPreview();
        updateHistoryButtons();
        setStatus('Isi elemen diperbarui.');
      } catch (error) {
        documentModel = before;
        state.undo = session?.undoBefore ?? undoBefore;
        state.redo = session?.redoBefore ?? redoBefore;
        cell.textContent = oldValue;
        updateHistoryButtons();
        setStatus('Edit tidak diterapkan: ' + String(error?.message || error));
      }
    }
    if (['qrcode','barcode'].includes(block.type) && cell.dataset.field === 'value') {
      const graphic = blockNode?.querySelector('.generated-code');
      const wrapper = graphic?.closest('.resizable-object');
      if (wrapper) wrapper.replaceWith(createResizableObject(block, createCodeGraphic(block)));
      else if (graphic) graphic.replaceWith(createCodeGraphic(block));
    }
  }
  cell.setAttribute('contenteditable', 'false');
  cell.removeAttribute('role');
  cell.removeAttribute('aria-label');
  if (activeInlineEditSession?.element === cell) activeInlineEditSession = null;
}
document.addEventListener('pointerdown', event => {
  const cell = activeInlineEditSession?.element;
  if (!cell || !cell.isConnected) {
    activeInlineEditSession = null;
    return;
  }
  const target = event.target instanceof Node ? event.target : event.target?.parentNode;
  if (target && cell.contains(target)) return;
  // A real pointer action inside this app ends editing. Losing OS/window focus
  // emits no such pointer action, so switching to Photos keeps the editor active.
  finishInlineEdit(cell);
}, true);
designPaper.addEventListener('keydown', event => {
  const cell = event.target instanceof Element
    ? event.target.closest('[data-inline-edit][contenteditable="true"]')
    : null;
  if (!cell) return;
  if (event.key === 'Enter') {
    // Paragraph dan columnCell memperbolehkan Enter untuk baris baru; blok lain commit saat Enter.
    const blockNode = cell.closest('[data-block-id]');
    const block = findBlockEntry(blockNode?.dataset.blockId)?.block;
    if (block?.type === 'paragraph' || cell.dataset.field === 'columnCell') return; // let browser handle newline
    event.preventDefault();
    finishInlineEdit(cell);
    cell.blur();
  }
  // Other keys, including Escape, leave inline mode active. The requested exit
  // conditions are Enter or an actual pointer action outside the edited element.
});

designPaper.addEventListener('pointerdown', event => {
  // Saat layout terkunci, semua drag resize (kolom, tabel, rule, objek) diblokir
  if (isLayoutLocked() && event.target.closest('[data-col-resize],[data-table-width],[data-rule-resize],[data-object-resize]')) {
    event.preventDefault(); event.stopPropagation();
    setStatus('Layout terkunci — ubah ukuran tidak diizinkan.');
    return;
  }
  const objectHandle = event.target.closest('[data-object-resize]');
  if (objectHandle) {
    event.preventDefault(); event.stopPropagation();
    const wrapper = objectHandle.closest('.resizable-object');
    const blockId = objectHandle.closest('[data-block-id]')?.dataset.blockId;
    const block = findBlockEntry(blockId)?.block;
    if (!wrapper || !block || !['image', 'qrcode', 'barcode'].includes(block.type)) return;
    const startWidth = Number(block.width || (block.type === 'qrcode' ? 96 : block.type === 'barcode' ? 220 : 120));
    const startX = event.clientX, startY = event.clientY;
    const minWidth = block.type === 'qrcode' ? 32 : block.type === 'barcode' ? 64 : 1;
    const getWidth = moveEvent => {
      const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY;
      const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      return Math.max(minWidth, Math.min(512, Math.round(startWidth + delta)));
    };
    const move = moveEvent => { wrapper.style.width = getWidth(moveEvent) + 'px'; };
    const finish = upEvent => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel);
      if (Math.abs(upEvent.clientX - startX) < 1 && Math.abs(upEvent.clientY - startY) < 1) return;
      const width = getWidth(upEvent);
      mutate(() => {
        const current = findBlockEntry(blockId)?.block;
        if (current && ['image', 'qrcode', 'barcode'].includes(current.type)) current.width = width;
      }, 'Ukuran objek diperbarui.');
    };
    const cancel = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel);
      wrapper.style.width = startWidth + 'px';
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish, { once: true });
    document.addEventListener('pointercancel', cancel, { once: true });
    return;
  }
  const widthHandle = event.target.closest('[data-table-width]');
  if (widthHandle) {
    event.preventDefault(); event.stopPropagation();
    const wrapper = widthHandle.closest('.table-resize-wrapper');
    const blockId = widthHandle.closest('[data-block-id]')?.dataset.blockId;
    const block = findBlockEntry(blockId)?.block;
    if (!wrapper || !block || block.type !== 'table') return;
    const startX = event.clientX;
    const paperStyle = window.getComputedStyle(designPaper);
    const paperWidth = Math.max(1, designPaper.clientWidth - parseFloat(paperStyle.paddingLeft) - parseFloat(paperStyle.paddingRight));
    const originalWidth = block.width ?? 100;
    const align = block.align || 'left';
    const originalOffset = block.offset ?? (align === 'right' ? 100 - originalWidth : align === 'center' ? (100 - originalWidth) / 2 : 0);
    const side = widthHandle.dataset.tableWidth;
    const nextSize = clientX => {
      const delta = (clientX - startX) / paperWidth * 100;
      if (side === 'left') {
        const offset = Math.max(0, Math.min(originalOffset + originalWidth - 20, originalOffset + delta));
        return { width: originalWidth + originalOffset - offset, offset };
      }
      const width = Math.max(20, Math.min(100 - originalOffset, originalWidth + delta));
      return { width, offset: originalOffset };
    };
    const move = moveEvent => {
      const next = nextSize(moveEvent.clientX);
      wrapper.style.width = next.width + '%';
      wrapper.style.marginLeft = next.offset + '%';
      wrapper.style.marginRight = 'auto';
    };
    const finish = upEvent => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      if (Math.abs(upEvent.clientX - startX) < 1) return;
      const next = nextSize(upEvent.clientX);
      mutate(() => {
        const current = findBlockEntry(blockId)?.block;
        if (current?.type !== 'table') return;
        current.width = Number(next.width.toFixed(2));
        current.offset = Number(next.offset.toFixed(2));
        current.align = 'left';
      }, 'Lebar dan posisi tepi tabel diperbarui.');
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish, { once: true });
    return;
  }
  // --- Drag handle untuk mengatur panjang garis (rule block) ---
  const ruleResizeHandle = event.target.closest('[data-rule-resize]');
  if (ruleResizeHandle) {
    event.preventDefault(); event.stopPropagation();
    const blockId = ruleResizeHandle.closest('[data-block-id]')?.dataset.blockId;
    const block = findBlockEntry(blockId)?.block;
    if (!block || block.type !== 'rule') return;
    const startX = event.clientX;
    const paperStyle = window.getComputedStyle(designPaper);
    const paperWidth = Math.max(1, designPaper.clientWidth - parseFloat(paperStyle.paddingLeft) - parseFloat(paperStyle.paddingRight));
    const startWidth = block.width ?? 100;
    const ruleEl = ruleResizeHandle.closest('[data-block-id]')?.querySelector('.design-rule');
    const computeWidth = clientX => Math.max(10, Math.min(100, startWidth + (clientX - startX) / paperWidth * 100));
    const move = moveEvent => {
      if (ruleEl) ruleEl.style.width = computeWidth(moveEvent.clientX) + '%';
    };
    const finish = upEvent => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel);
      if (Math.abs(upEvent.clientX - startX) < 1) return;
      const newWidth = Number(computeWidth(upEvent.clientX).toFixed(1));
      mutate(() => {
        const cur = findBlockEntry(blockId)?.block;
        if (cur?.type === 'rule') cur.width = newWidth;
      }, 'Panjang garis diperbarui.');
    };
    const cancel = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel);
      if (ruleEl) ruleEl.style.width = startWidth + '%';
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish, { once: true });
    document.addEventListener('pointercancel', cancel, { once: true });
    return;
  }
  const grip = event.target.closest('[data-col-resize]');
  if (!grip) return;
  event.preventDefault(); event.stopPropagation();
  const parent = grip.closest('[data-block-id]');
  const blockId = parent?.dataset.blockId;
  const block = findBlockEntry(blockId)?.block;
  const kind = grip.dataset.colKind;
  if (!block || !['table', 'columns'].includes(block.type) || block.type !== kind) return;
  const values = kind === 'table' ? block.headers : block.columns;
  if (values.length < 2) return;
  const index = Number(grip.dataset.colResize);
  if (index < 0 || index >= values.length - 1) return;
  const original = columnWidths(block);
  const container = kind === 'table' ? grip.closest('table') : grip.closest('[data-column-layout]');
  if (!container) return;
  const startX = event.clientX;
  const widthPx = Math.max(1, container.getBoundingClientRect().width);
  const pairWidth = original[index] + original[index + 1];
  const sizingElements = kind === 'table'
    ? [...container.querySelectorAll('col')]
    : [...container.querySelectorAll(':scope > .column-cell')];
  const setWidth = (element, width) => {
    if (kind === 'table') element.style.width = width + '%';
    else { const gapShare = (block.gap ?? 0) * Math.max(0, block.columns.length - 1) / block.columns.length; element.style.flex = '0 0 calc(' + width + '% - ' + gapShare + 'px)'; }
  };
  const move = moveEvent => {
    const delta = (moveEvent.clientX - startX) / widthPx * 100;
    const left = Math.max(10, Math.min(pairWidth - 10, original[index] + delta));
    setWidth(sizingElements[index], left);
    setWidth(sizingElements[index + 1], pairWidth - left);
  };
  const finish = upEvent => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', finish);
    if (Math.abs(upEvent.clientX - startX) < 1) return;
    const delta = (upEvent.clientX - startX) / widthPx * 100;
    const left = Number(Math.max(10, Math.min(pairWidth - 10, original[index] + delta)).toFixed(2));
    const next = [...original];
    next[index] = left;
    next[index + 1] = Number((pairWidth - left).toFixed(2));
    mutate(() => { const current = findBlockEntry(blockId)?.block; if (current?.type === kind) current.columnWidths = next; }, kind === 'table' ? 'Lebar kolom tabel diubah.' : 'Lebar kolom teks diubah.');
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', finish, { once: true });
});
sizeInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['text','paragraph','item','total','table','columns','qrcode','barcode'].includes(block.type)) return; if (!['small','normal','large','double'].includes(sizeInput.value)) return; mutate(() => { block.size = sizeInput.value; }, 'Ukuran teks diperbarui.'); });
boldInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['text','paragraph','item','total','table','columns'].includes(block.type)) return; mutate(() => { block.bold = boldInput.checked; }, 'Format tebal diperbarui.'); });
italicInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['text','paragraph','item','total','table','columns'].includes(block.type)) return; mutate(() => { block.italic = italicInput.checked; }, 'Format miring diperbarui.'); });
underlineInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['text','paragraph','item','total','table','columns'].includes(block.type)) return; mutate(() => { block.underline = underlineInput.checked; }, 'Garis bawah diperbarui.'); });
doubleHeightInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['text','item','total'].includes(block.type)) return; mutate(() => { block.doubleHeight = doubleHeightInput.checked; }, 'Tinggi ganda diperbarui.'); });
spacerHeightInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'spacer') return; const value = Math.max(1, Math.min(20, Math.round(Number(spacerHeightInput.value) || 1))); mutate(() => { block.height = value; }, 'Tinggi spacer diperbarui.'); });
imageWidthInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || !['image','qrcode','barcode'].includes(block.type)) return; const min = block.type === 'qrcode' ? 32 : block.type === 'barcode' ? 64 : 1; const value = Math.max(min, Math.min(512, Math.round(Number(imageWidthInput.value) || min))); mutate(() => { block.width = value; }, 'Lebar ' + (block.type === 'image' ? 'gambar' : block.type === 'qrcode' ? 'QR code' : 'barcode') + ' diperbarui.'); });
ruleStyleInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'rule' || !['solid','dashed','double'].includes(ruleStyleInput.value)) return; mutate(() => { block.style = ruleStyleInput.value; }, 'Gaya garis diperbarui.'); });
tableBorderInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'table' || !['all','horizontal','vertical','none'].includes(tableBorderInput.value)) return; mutate(() => { block.border = tableBorderInput.value; }, 'Border tabel diperbarui.'); });
totalAmountInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'total') return; const value = Math.max(0, Math.min(1000000000, Math.round(Number(totalAmountInput.value) || 0))); if (block.amount === value) return; mutate(() => { block.amount = value; }, 'Nilai total diperbarui.'); });
ruleCharacterInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'rule') return; const value = (ruleCharacterInput.value || '-').slice(0, 1); mutate(() => { block.character = value; }, 'Karakter garis diperbarui.'); });
imageAltInput.addEventListener('change', () => { const block = selectedBlock(); if (!block || block.type !== 'image') return; const value = imageAltInput.value.slice(0, 200); if (block.alt === value) return; mutate(() => { block.alt = value; }, 'Deskripsi gambar diperbarui.'); });
$('table-add-row').addEventListener('click', () => { const block = selectedBlock(); if (!block || block.type !== 'table' || block.rows.length >= 100) return; mutate(() => { block.rows.push(Array(block.headers.length).fill('')); if (Array.isArray(block.cellAlignments)) block.cellAlignments.push(Array(block.headers.length).fill(block.align || 'left')); }, 'Baris tabel ditambahkan.'); });
$('table-remove-row').addEventListener('click', () => { const block = selectedBlock(); if (!block || block.type !== 'table' || block.rows.length <= 0) return; mutate(() => { block.rows.pop(); if (Array.isArray(block.cellAlignments)) block.cellAlignments.pop(); }, 'Baris terakhir tabel dihapus.'); });
$('table-add-column').addEventListener('click', () => { const block = selectedBlock(); if (!block || block.type !== 'table' || block.headers.length >= 6) return; mutate(() => { block.headers.push('Kolom ' + (block.headers.length + 1)); block.rows.forEach(row => row.push('')); if (Array.isArray(block.cellAlignments)) block.cellAlignments.forEach(row => row.push(block.align || 'left')); const count = block.headers.length; block.columnWidths = Array(count).fill(Number((100/count).toFixed(2))); block.columnWidths[count-1] = Number((100-block.columnWidths.slice(0,-1).reduce((sum,width)=>sum+width,0)).toFixed(2)); }, 'Kolom tabel ditambahkan.'); });
$('table-remove-column').addEventListener('click', () => { const block = selectedBlock(); if (!block || block.type !== 'table' || block.headers.length <= 1) return; mutate(() => { const oldWidths = columnWidths(block); block.headers.pop(); block.rows.forEach(row => row.pop()); if (Array.isArray(block.cellAlignments)) block.cellAlignments.forEach(row => row.pop()); const widths = oldWidths.slice(0, -1); const widthSum = widths.reduce((sum,v)=>sum+v,0); const normalized = widths.map(width => width / widthSum * 100); block.columnWidths = normalized.map(width => Number(width.toFixed(2))); block.columnWidths[block.columnWidths.length-1] = Number((100-block.columnWidths.slice(0,-1).reduce((sum,width)=>sum+width,0)).toFixed(2)); }, 'Kolom terakhir tabel dihapus.'); });

tableWidthInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'table') return;
  const fixedOffset = block.offset ?? 0;
  const value = Math.max(20, Math.min(100 - fixedOffset, Math.round(Number(tableWidthInput.value) || 20)));
  mutate(() => { block.width = value; }, 'Lebar tabel diperbarui.');
});
tablePaddingInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'table') return;
  const value = Math.max(0, Math.min(20, Math.round(Number(tablePaddingInput.value) || 0)));
  mutate(() => { block.padding = value; }, 'Padding sel tabel diperbarui.');
});
tableHeaderInput?.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'table') return;
  mutate(() => { block.hasHeader = tableHeaderInput.checked; }, tableHeaderInput.checked ? 'Header tabel diaktifkan.' : 'Header tabel dinonaktifkan.');
});
tableWrapInput?.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'table') return;
  if (activeCellKey === null) return; // Butuh cell aktif untuk mengubah wrap per-cell
  const key = activeCellKey;
  mutate(() => {
    if (!block.cellNoWrap || typeof block.cellNoWrap !== 'object') block.cellNoWrap = {};
    if (tableWrapInput.checked) {
      delete block.cellNoWrap[key]; // Hapus no-wrap → kembali ke wrap
    } else {
      block.cellNoWrap[key] = true; // Set no-wrap untuk cell ini
    }
    // Bersihkan legacy block.wrapText agar tidak override per-cell
    delete block.wrapText;
  }, tableWrapInput.checked ? 'Wrap teks cell diaktifkan.' : 'Wrap teks cell dinonaktifkan.');
});
columnsWidthInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'columns') return;
  const value = Math.max(20, Math.min(100, Math.round(Number(columnsWidthInput.value) || 20)));
  mutate(() => { block.width = value; }, 'Lebar objek kolom diperbarui.');
});
columnsPaddingInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'columns') return;
  const value = Math.max(0, Math.min(30, Math.round(Number(columnsPaddingInput.value) || 0)));
  mutate(() => { block.padding = value; }, 'Padding kolom diperbarui.');
});
columnsGapInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'columns') return;
  const value = Math.max(0, Math.min(30, Math.round(Number(columnsGapInput.value) || 0)));
  mutate(() => { block.gap = value; }, 'Jarak antar kolom diperbarui.');
});
columnsBorderInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'columns' || !['all','vertical','none'].includes(columnsBorderInput.value)) return;
  mutate(() => { block.border = columnsBorderInput.value; }, 'Border kolom diperbarui.');
});
columnWidthsInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'columns') return;
  const widths = columnWidthsInput.value.split(',').map(value => Number(value.trim()));
  if (widths.length !== block.columns.length || widths.some(value => !Number.isFinite(value))) { setStatus('Masukkan satu angka lebar untuk setiap kolom, dipisah koma.'); renderInspector(); return; }
  mutate(() => { block.columnWidths = widths; }, 'Lebar tiap kolom diperbarui.');
});
sectionNameInput.addEventListener('change', () => {
  const block = selectedBlock(); if (!block || block.type !== 'section') return;
  const value = sectionNameInput.value.trim().slice(0, 200) || 'Section baru';
  if (block.name === value) return;
  mutate(() => { block.name = value; }, 'Nama section diperbarui.');
});
for (const side of spacingSides) {
  marginInputs[side].addEventListener('change', () => {
    const block = selectedBlock(); if (!block) return;
    const maxSpacing = documentModel.paperWidthMm === 80 ? 120 : 60;
    const value = Math.max(0, Math.min(maxSpacing, Math.round(Number(marginInputs[side].value) || 0)));
    mutate(() => {
      block.margin = { top: 0, right: 0, bottom: 0, left: 0, ...(block.margin || {}), [side]: value };
    }, 'Margin ' + side + ' diperbarui.');
  });
  paddingInputs[side].addEventListener('change', () => {
    const block = selectedBlock(); if (!block) return;
    const maxSpacing = documentModel.paperWidthMm === 80 ? 120 : 60;
    const value = Math.max(0, Math.min(maxSpacing, Math.round(Number(paddingInputs[side].value) || 0)));
    const key = block.type === 'section' ? 'padding' : 'blockPadding';
    mutate(() => {
      const defaultBox = block.type === 'section'
        ? { top: 8, right: 8, bottom: 8, left: 8 }
        : { top: 0, right: 0, bottom: 0, left: 0 };
      block[key] = { ...defaultBox, ...(block[key] || {}), [side]: value };
    }, 'Padding ' + side + ' diperbarui.');
  });
}
$('global-layout-button').addEventListener('click', () => {
  const margins = documentModel.layout?.margins || { top: 0, right: 0, bottom: 0, left: 0 };
  for (const side of ['top','right','bottom','left']) $('global-margin-' + side).value = String(margins[side] ?? 0);
  globalLayoutDialog.showModal();
});
$('global-layout-cancel').addEventListener('click', () => globalLayoutDialog.close());
$('global-layout-form').addEventListener('submit', event => {
  event.preventDefault();
  const margins = {};
  for (const side of ['top','right','bottom','left']) margins[side] = Math.max(0, Math.min(60, Math.round(Number($('global-margin-' + side).value) || 0)));
  mutate(() => { documentModel.layout = documentModel.layout || {}; documentModel.layout.margins = margins; }, 'Margin global diperbarui.');
  globalLayoutDialog.close();
});
$('add-section-button').addEventListener('click', () => addBlock('section'));
priceInput.addEventListener('change', () => {
  const block = selectedBlock();
  if (!block || block.type !== 'item') return;
  const value = Math.max(0, Math.min(1_000_000_000, Math.round(Number(priceInput.value) || 0)));
  if (block.price === value) return;
  mutate(() => { block.price = value; }, 'Harga item diperbarui.');
});
alignmentButtons.forEach(button => button.addEventListener('click', () => applyAlignment(button.dataset.textAlign)));
$('add-text-button').addEventListener('click', () => addBlock('text'));
$('add-paragraph-button')?.addEventListener('click', () => addBlock('paragraph'));
$('add-item-button').addEventListener('click', () => addBlock('item'));
$('add-image-button')?.addEventListener('click', () => $('image-file-input').click());
$('image-file-input')?.addEventListener('change', async event => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    setStatus('Gambar harus PNG/JPEG/WebP/GIF dan maksimal 5 MiB.'); return;
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);
  }).catch(() => null);
  if (!dataUrl) { setStatus('Gagal membaca file gambar.'); return; }
  const id = 'b-' + crypto.randomUUID();
  mutate(() => { insertNewBlock({ id, type: 'image', dataUrl, alt: file.name.slice(0, 200), width: 180, align: 'center' }); }, 'Gambar ditambahkan ke dokumen.');
});
for (const [id, type] of [['add-rule-button','rule'], ['add-spacer-button','spacer'], ['add-qr-button','qrcode'], ['add-barcode-button','barcode']]) { const button = $(id); if (button) button.addEventListener('click', () => addBlock(type)); }
$('add-columns-button').addEventListener('click', () => $('columns-dialog').showModal());
$('columns-dialog-cancel').addEventListener('click', () => $('columns-dialog').close());
$('columns-dialog-form').addEventListener('submit', event => {
  event.preventDefault(); const count = Math.max(2, Math.min(4, Number($('columns-count').value) || 2));
  const id = 'b-' + crypto.randomUUID();
  const widths = Array(count).fill(Number((100 / count).toFixed(2)));
  widths[count - 1] = Number((100 - widths.slice(0, -1).reduce((sum, width) => sum + width, 0)).toFixed(2));
  // Kolom dimulai kosong; placeholder 'col 1', 'col 2', dll. tampil di kanvas
  const block = { id, type: 'columns', columns: Array(count).fill(''), columnWidths: widths, width: 100, padding: 0, gap: 0, border: 'vertical', align: 'left', size: 'normal', bold: false };
  $('columns-dialog').close(); mutate(() => insertNewBlock(block), count + ' kolom teks disisipkan.');
});
$('add-table-button').addEventListener('click', () => $('table-dialog').showModal());
$('table-dialog-cancel').addEventListener('click', () => $('table-dialog').close());
$('table-dialog-form').addEventListener('submit', event => {
  event.preventDefault();
  const cols = Math.max(1, Math.min(6, Number($('table-columns-count').value) || 1));
  const rows = Math.max(1, Math.min(50, Number($('table-rows-count').value) || 1));
  const border = $('table-insert-border').value;
  const useHeader = false; // header selalu false saat insert; aktifkan via inspector
  const id = 'b-' + crypto.randomUUID();
  const headers = Array.from({length: cols}, (_, i) => 'Kolom ' + (i + 1));
  const widths = Array(cols).fill(Number((100 / cols).toFixed(2)));
  widths[cols - 1] = Number((100 - widths.slice(0, -1).reduce((sum, width) => sum + width, 0)).toFixed(2));
  // Semua baris adalah baris data (hasHeader: false secara default)
  const block = { id, type: 'table', headers, rows: Array.from({length: rows}, () => Array(cols).fill('')), border, columnWidths: widths, width: 100, padding: 0, align: 'left', size: 'normal', bold: false, hasHeader: useHeader };
  $('table-dialog').close(); mutate(() => insertNewBlock(block), 'Tabel ' + rows + ' × ' + cols + ' disisipkan.');
});
function duplicateSelectedBlock() {
  const sourceId = selectedBlockId;
  const entry = findBlockEntry(sourceId);
  if (!entry) return;
  const duplicate = cloneBlockWithFreshIds(entry.block);
  mutate(() => {
    const current = findBlockEntry(sourceId);
    if (!current) return;
    current.list.splice(current.index + 1, 0, duplicate);
    selectedBlockId = duplicate.id;
    // Tandai blok hasil duplikasi saat layout terkunci agar tetap bisa dihapus
    if (isLayoutLocked()) {
      collectBlockIds(duplicate).forEach(id => duplicatedBlockIds.add(id));
    }
  }, 'Elemen diduplikasi.');
}
function deleteSelectedBlock() {
  if (!selectedBlock()) return;
  if (!canDeleteBlock(selectedBlockId)) {
    setStatus('Layout terkunci — hanya blok hasil duplikasi yang dapat dihapus.');
    return;
  }
  const targetId = selectedBlockId;
  mutate(() => {
    const entry = findBlockEntry(targetId);
    if (!entry) return;
    const parentId = entry.parentSection?.id || null;
    const [removed] = entry.list.splice(entry.index, 1);
    collectBlockIds(removed).forEach(id => duplicatedBlockIds.delete(id));
    selectedBlockId = parentId;
  }, 'Elemen dihapus.');
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Delete' && event.key !== 'Del') return;
  if (event.target.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
  if (!selectedBlock()) return;
  if (!canDeleteBlock(selectedBlockId)) {
    setStatus('Layout terkunci — hanya blok hasil duplikasi yang dapat dihapus.');
    return;
  }
  event.preventDefault(); deleteSelectedBlock();
});
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey && ['l','e','r'].includes(key)) {
    event.preventDefault();
    applyAlignment(({ l: 'left', e: 'center', r: 'right' })[key]);
    return;
  }
  if (key === 's') { event.preventDefault(); document.activeElement?.blur?.(); saveCurrent(event.shiftKey ? 'saveAs' : 'save'); }
  else if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  else if (key === 'z') { event.preventDefault(); restoreHistory(state.undo, state.redo, 'Perubahan diurungkan.'); }
  else if (key === 'y') { event.preventDefault(); restoreHistory(state.redo, state.undo, 'Perubahan diulangi.'); }
  // Ctrl+T = tab baru, Ctrl+W = tutup tab aktif
  if (event.ctrlKey && key === 't') { event.preventDefault(); addTab(createSampleDocument()); setStatus('Tab baru dibuat.'); }
  if (event.ctrlKey && key === 'w') { event.preventDefault(); closeTab(activeTabIdx); }
});
$('undo-button').addEventListener('click', () => restoreHistory(state.undo, state.redo, 'Perubahan diurungkan.'));
$('redo-button').addEventListener('click', () => restoreHistory(state.redo, state.undo, 'Perubahan diulangi.'));


const toolbarPrinterDevice = $('toolbar-printer-device');
async function refreshPrinterList() {
  if (!toolbarPrinterDevice) return;
  toolbarPrinterDevice.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Printer default Windows';
  toolbarPrinterDevice.append(placeholder);
  const result = await window.trs.listPrinters();
  if (!result?.ok) {
    placeholder.textContent = 'Printer tidak tersedia';
    setStatus('Deteksi printer gagal: ' + (result?.message || result?.error || 'kesalahan tidak diketahui'));
    return;
  }
  for (const printer of result.value || []) {
    const option = document.createElement('option');
    option.value = printer.name;
    option.textContent = (printer.displayName || printer.name) + (printer.isDefault ? ' (default)' : '');
    toolbarPrinterDevice.append(option);
    if (printer.isDefault) toolbarPrinterDevice.value = printer.name;
  }
}
toolbarPrinterDevice?.addEventListener('change', () => {
  const printerName = toolbarPrinterDevice.value;
  if (!printerName) return;
  window.trs.savePrinterProfile({ id: 'default', mode: 'driver', driverName: printerName }).catch(() => {});
  setStatus('Printer dipilih: ' + printerName);
});
$('printer-button').addEventListener('click', async () => {
  const button = $('printer-button');
  button.disabled = true;
  try {
    // Encode layout ke ESC/POS bytes di renderer, lalu kirim raw bytes ke main process
    // untuk dikirim via Windows API RAW (bukan webContents.print) untuk kompatibilitas
    // dengan driver thermal seperti XPrinter/EPPOS yang tidak merender HTML dengan benar.
    // feedBeforeCut disesuaikan per ukuran kertas:
    // - 58mm: butuh 3 baris eksplisit agar tidak terpotong saat kertas dipotong
    // - 80mm: printer menambah ~2 baris ekstra sendiri → cukup 0 baris eksplisit → total 2 baris
    const feedBeforeCutByWidth = { 58: 3, 80: 0 };
    const feedBeforeCut = feedBeforeCutByWidth[documentModel.paperWidthMm] ?? 2;
    const layout = createThermalLayout(documentModel, { feedBeforeCut, cut: true });
    // IPC hanya mendukung nilai yang dapat di-serialize (JSON); konversi ke plain object.
    const layoutPlain = JSON.parse(JSON.stringify(layout));
    // Lengkapi grafik QR code dan Barcode di sisi renderer sebelum dikirim ke main process
    for (const op of layoutPlain.operations) {
      if (op.type === 'qrcode' && !op.dataUrl && typeof window.qrcode === 'function') {
        try {
          const qr = window.qrcode(0, 'M');
          qr.addData(op.value, 'Byte');
          qr.make();
          op.dataUrl = qr.createDataURL(3, 4);
        } catch {}
      } else if (op.type === 'barcode' && !op.svg && typeof window.JsBarcode === 'function') {
        try {
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          window.JsBarcode(svg, op.value, {
            format: 'CODE128',
            lineColor: '#000000',
            width: 1.4,
            height: 48,
            displayValue: true,
            font: 'monospace',
            fontSize: 12,
            margin: 4
          });
          op.svg = svg.outerHTML;
        } catch {}
      }
    }
    const resolveImage = async (dataUrl, operation) => {
      if (!dataUrl) return null;
      const img = new Image();
      img.src = dataUrl;
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
      });
      const naturalW = Math.max(1, img.naturalWidth || 1);
      const naturalH = Math.max(1, img.naturalHeight || 1);
      const maxDots = documentModel.paperWidthMm === 80 ? 576 : 384;
      const targetWidth = operation?.width
        ? Math.max(1, Math.min(maxDots, Math.round(operation.width)))
        : Math.min(maxDots, naturalW);
      const targetHeight = Math.max(1, Math.round((targetWidth * naturalH) / naturalW));
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      // Isi latar putih agar area transparan pada PNG tidak tercetak hitam solid
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      return ctx.getImageData(0, 0, targetWidth, targetHeight);
    };
    const escposBytes = await encodeThermalLayout(layoutPlain, ReceiptPrinterEncoder, {
      language: 'esc-pos',
      columns: layoutPlain.profile.columns,
      feedBeforeCut: 0,
      resolveImage
    });
    const printerName = toolbarPrinterDevice?.value || '';
    const result = await window.trs.printViaDriver(Array.from(escposBytes), documentModel.paperWidthMm, printerName);
    if (!result?.ok) throw new Error(result?.message || result?.error || 'Driver printer gagal.');
    // Simpan profil printer yang berhasil digunakan
    window.trs.savePrinterProfile({ id: 'default', mode: 'driver', driverName: printerName }).catch(() => {});
    setStatus('Job dikirim ke driver Windows (RAW API): ' + (printerName || 'printer default') + '.');
  } catch (error) {
    setStatus('Cetak gagal: ' + String(error?.message || error));
  } finally {
    button.disabled = false;
  }
});

async function saveCurrent(mode = 'save') {
  if (!documentModel) { setStatus('Tidak ada dokumen yang aktif.'); return false; }
  // Kirim currentFilePath per-tab ke main process (parameter ke-3).
  // mode='save' + filePath terisi → simpan langsung ke file yang ada (tidak ada dialog).
  // mode='save' + filePath null → dokumen baru, tampilkan dialog simpan.
  // mode='saveAs' → selalu tampilkan dialog simpan (kirim null agar main tampilkan dialog).
  const filePathToSend = mode === 'saveAs' ? null : (currentFilePath || null);
  const result = await window.trs.saveDocument(cloneDocument(documentModel), mode, filePathToSend);
  if (!result?.ok) { setStatus('Gagal menyimpan: ' + (result?.message || result?.error || 'kesalahan tidak diketahui')); return false; }
  if (!result.value) { setStatus('Penyimpanan dibatalkan.'); return false; }
  currentFilePath = result.value.path;
  isDirty = false;
  // Sync state terbaru ke objek tab agar switch tab tidak memuat state lama
  saveTabState();
  updateWindowTitle();
  setStatus('Dokumen tersimpan: ' + currentFilePath);
  window.trs.clearRecoverySnapshot().catch(() => {});
  renderTabBar();
  return true;
}
function updateWindowTitle() {
  // Title bar hanya menampilkan nama aplikasi; nama file tampil di tab.
  const title = 'Thermal Receipt Studio';
  document.title = title;
  window.trs.setWindowTitle(title).catch(() => {});
  renderTabBar();
}
function confirmDiscard() { return !isDirty || window.confirm('Perubahan belum disimpan. Buang perubahan?'); }
$('new-document-button').addEventListener('click', () => {
  addTab(createSampleDocument());
  isDirty = false;
  saveTabState();
  setStatus('Dokumen baru dibuat di tab baru.');
});
$('open-document-button').addEventListener('click', async () => {
  const result = await window.trs.openDocument();
  if (!result?.ok) { setStatus('Gagal membuka file: ' + (result?.message || result?.error || 'file tidak valid')); return; }
  if (!result.value) { setStatus('Buka file dibatalkan.'); return; }
  try {
    const openedPath = result.value.path;
    // Cek apakah file sudah terbuka di tab lain — aktifkan tab itu jika ada
    const existingIdx = tabs.findIndex(t => {
      const p = t.currentFilePath || (t === tabs[activeTabIdx] ? currentFilePath : null);
      return p && p.toLowerCase() === openedPath.toLowerCase();
    });
    if (existingIdx >= 0) {
      switchTab(existingIdx);
      setStatus('Template sudah terbuka di tab yang ada.');
      return;
    }
    const openedDocument = migrateLegacyDocument(result.value.document);
    validateDocument(openedDocument);
    addTab(cloneDocument(openedDocument), openedPath);
    isDirty = false;
    saveTabState();
    setStatus('Dokumen dibuka: ' + openedPath);
  } catch (err) { setStatus('Dokumen tidak valid: ' + String(err?.message || err)); }
});
$('save-document-button').addEventListener('click', () => saveCurrent('save'));
$('save-as-document-button').addEventListener('click', () => saveCurrent('saveAs'));

async function boot() {
  ensureTrsBridge();
  updateWindowTitle();
  renderAll();     // akan menampilkan welcome screen karena tabs kosong
  renderTabBar();
  document.getElementById('tab-new-btn')?.addEventListener('click', () => {
    addTab(createSampleDocument());
    isDirty = false;
    saveTabState();
    setStatus('Tab baru dibuat.');
  });
  // Daftarkan pendengar untuk aksi dari menu bar native (main → renderer via IPC).
  window.trs?.onMenuAction?.((action) => {
    switch (action) {
      case 'new':
        $('new-document-button')?.click();
        break;
      case 'open':
        $('open-document-button')?.click();
        break;
      case 'save':
        saveCurrent('save');
        break;
      case 'saveAs':
        saveCurrent('saveAs');
        break;
      case 'undo':
        restoreHistory(state.undo, state.redo, 'Perubahan diurungkan.');
        break;
      case 'redo':
        restoreHistory(state.redo, state.undo, 'Perubahan diulangi.');
        break;
      case 'zoomIn':
        if (state.zoom < 150) { state.zoom = Math.min(150, state.zoom + 10); designPaper.style.zoom = String(state.zoom / 100); zoomValue.textContent = state.zoom + '%'; window.trs?.setPreference?.('zoom', state.zoom).catch(() => {}); }
        break;
      case 'zoomOut':
        if (state.zoom > 60) { state.zoom = Math.max(60, state.zoom - 10); designPaper.style.zoom = String(state.zoom / 100); zoomValue.textContent = state.zoom + '%'; window.trs?.setPreference?.('zoom', state.zoom).catch(() => {}); }
        break;
    }
  });
  try {
    const ver = await window.trs.getVersion();
    if (ver.ok) statusVersion.textContent = 'v' + ver.value;
    const dir = await window.trs.getUserDataDir();
    if (dir.ok) console.info('User data dir:', dir.value);

    // --- Fase 8: Muat preferensi dari database ---
    try {
      const prefsResult = await window.trs.getPreferences();
      if (prefsResult?.ok && prefsResult.value) {
        const prefs = prefsResult.value;
        // Pulihkan zoom terakhir
        if (typeof prefs.zoom === 'number' && prefs.zoom >= 60 && prefs.zoom <= 150) {
          state.zoom = prefs.zoom;
          designPaper.style.zoom = String(state.zoom / 100);
          zoomValue.textContent = state.zoom + '%';
        }
        // Pulihkan status panduan
        if (typeof prefs.guides === 'boolean' && prefs.guides) {
          state.guides = true;
          guideButton.setAttribute('aria-pressed', 'true');
          guideButton.title = 'Sembunyikan panduan';
        }
        // Pulihkan lebar kertas default jika dokumen baru (sample) dan ada dokumen aktif
        if (documentModel && (prefs.defaultPaperWidth === 80 || prefs.defaultPaperWidth === 58) &&
            documentModel.paperWidthMm !== prefs.defaultPaperWidth) {
          documentModel.paperWidthMm = prefs.defaultPaperWidth;
          paperButtons.forEach(b => {
            const active = Number(b.dataset.paper) === prefs.defaultPaperWidth;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          });
        }
        // Perbarui atribut max margin/padding sesuai lebar kertas yang dimuat.
        if (documentModel) updateSpacingMaxAttr(documentModel.paperWidthMm);
        renderAll();
      }
    } catch (e) { console.warn('Gagal memuat preferensi:', e); }

    // --- Fase 8: Muat profil printer ---
    let savedDriverName = null;
    try {
      const profileResult = await window.trs.getPrinterProfile();
      if (profileResult?.ok && profileResult.value) {
        const profile = profileResult.value;
        if (profile.mode === 'driver' && profile.driverName) {
          savedDriverName = profile.driverName;
        }
      }
    } catch (e) { console.warn('Gagal memuat profil printer:', e); }

    // Load daftar printer ke dropdown toolbar
    await refreshPrinterList();
    if (savedDriverName && toolbarPrinterDevice) {
      const option = Array.from(toolbarPrinterDevice.options).find(opt => opt.value === savedDriverName);
      if (option) toolbarPrinterDevice.value = savedDriverName;
    }

    // --- Fase 8: Periksa recovery snapshot ---
    try {
      const snapResult = await window.trs.getRecoverySnapshot();
      if (snapResult?.ok && snapResult.value) {
        const snap = snapResult.value;
        const recoveryDialog = $('recovery-dialog');
        const recoveryMeta = $('recovery-meta');
        if (recoveryDialog) {
          if (recoveryMeta) {
            const date = snap.updatedAt ? new Date(snap.updatedAt).toLocaleString('id-ID') : 'tidak diketahui';
            const filePart = snap.filePath ? ' (file: ' + String(snap.filePath).split(/[\\/]/).pop() + ')' : ' (dokumen baru)';
            recoveryMeta.textContent = 'Terakhir disimpan otomatis: ' + date + filePart;
          }
          recoveryDialog.showModal();
          // Tombol pulihkan — buka dokumen recovery sebagai tab baru
          $('recovery-restore').onclick = () => {
            try {
              validateDocument(snap.document);
              addTab(cloneDocument(snap.document), snap.filePath || null);
              isDirty = true;
              saveTabState();
              renderAll();
              updateWindowTitle();
              setStatus('Dokumen dipulihkan dari autosave terakhir.');
            } catch (err) {
              setStatus('Pemulihan gagal: ' + String(err?.message || err));
            }
            recoveryDialog.close();
          };
          // Tombol abaikan
          $('recovery-discard').onclick = () => {
            window.trs.clearRecoverySnapshot().catch(() => {});
            setStatus('Sesi sebelumnya diabaikan. Dokumen baru disiapkan.');
            recoveryDialog.close();
          };
        }
      }
    } catch (e) { console.warn('Gagal memeriksa recovery snapshot:', e); }

    setStatus('Dokumen siap · perubahan belum disimpan');
  } catch (err) {
    console.error(err);
    setStatus('Model dokumen siap; metadata aplikasi tidak tersedia.');
  }
}
boot();

