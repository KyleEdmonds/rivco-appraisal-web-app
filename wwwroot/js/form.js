// ---------------------------------------------------------------------------
// form.js — left workspace: tabbed appraisal form
// 1:1 port of the original PropertyForm (Subject / Sales / Income / Reconcile / Cost)
// ---------------------------------------------------------------------------
import {
  el, toast, state, markDirty, computeAppraisal, hasCostData, hasIncomeData,
  fmtCurrency, fmtCurrencyRounded, fmtNumber, fmtPct, fmtAcresNum, fmtDate, fmtDateMDY, normalizeCity, titleCase, api,
  getLocalComps, setLocalComps, clearLocalComps, importLocalComps, scheduleAutosave,
  parseCostarRows, diffCostarVsParcel, resolveCostarSources,
  resolveCoverPhotoUrl, resolvePhotoUrl, resolveCompPhotoUrl, staticMapUrl, photoImg, rankCompsBySimilarity, defaultLocationAdjustment, locationAdjAfterCityChange,
  AUTOPOPULATE, APPEAL_TYPES,
  isPortfolio, selectParcel, addParcel, removeParcel, computePortfolioAggregate,
  setCustomMapView, clearCustomMapView, effectiveAge, compKey,
  salesBasisArea, linkSalesValue,
} from './core.js';
import { renderReport, scrollToSection } from './report.js';
import { interactiveParcelMap, formatApn } from './mapimg.js';
import {
  addAttachmentFile, moveAttachment, removeAttachment, setAttachmentTitle,
  resolveAttachmentUrl, getCachedPages, openAttachment,
} from './attachments.js';

const TABS = [
  { id: 'cover', label: 'Cover' },
  { id: 'subject', label: 'Subject' },
  { id: 'sales', label: 'Sales' },
  { id: 'comps', label: 'Comps' },
  { id: 'income', label: 'Income' },
  { id: 'cost', label: 'Cost' },
  { id: 'attachments', label: 'Attachments' },
];
// Appeal-only tabs, spliced into the bar right after Cover when the case type
// is appeal. They back the two extra report pages (Overview, Appraisal
// Narrative), which are not rendered for any other case type.
const APPEAL_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'narrative', label: 'Narrative' },
];
// Form section tab. (core.js exports an unrelated activeTab() for the
// workspace tabs — hence the distinct name.)
let formTab = 'cover';
let activeCompIdx = 0;

const TYPE_OPTIONS = [
  'Commercial / Office-Retail', 'Office', 'Retail', 'Multi-Family',
  'Industrial / Warehouse', 'Single-Family', 'Accessory', 'Vacant Land',
];
const CONDITION_OPTIONS = ['New', 'Excellent', 'Good', 'Average', 'Fair', 'Poor'];
// BOE structural class prefix for the Quality field. The class reflects the
// building's structural frame / fire resistance (not market prestige); the
// rating (1.0–4.0) is the quality grade. The two are stored combined in the
// single `quality` string, e.g. "C2.0" (Class C, grade 2.0).
const QUALITY_CLASSES = [
  ['A', 'Fireproofed structural steel'],
  ['B', 'Reinforced concrete'],
  ['C', 'Masonry / tilt-up concrete'],
  ['D', 'Wood / light-gauge steel'],
  ['S', 'Pre-engineered metal'],
];
const QUALITY_RATINGS = ['1.0', '1.5', '2.0', '2.5', '3.0', '3.5', '4.0'];
const COMP_CONDITION = ['Above Average', 'Average', 'Below Average'];
const ADJ_FIELDS = [
  ['adjBuildingSize', 'Building Size'],
  ['adjLocation', 'Location'],
  ['adjCornerSite', 'Corner Site / Access'],
  ['adjAge', 'Age'],
  ['adjQuality', 'Quality'],
  ['adjCondition', 'Condition'],
  ['adjTenantsUse', 'Tenants / Use'],
  ['adjOccupancy', 'Occupancy'],
  ['adjLandBldgRatio', 'Land to Bldg. Ratio'],
  ['adjFreeway', 'Freeway Exposure'],
  ['adjMarketConditions', 'Market Conditions'],
  ['adjConditionOfSale', 'Condition of Sale'],
];

// --- state path binding ------------------------------------------------------

// Fields normally bind to the active parcel (state.data). When rendering a
// per-parcel section (e.g. the portfolio Subject tab), `bindRoot` is
// temporarily set to that parcel so the same field helpers target it.
let bindRoot = null;
function resolvePath(path) {
  const parts = path.split('.');
  const key = parts.pop();
  let parent = bindRoot || state.data;
  for (const p of parts) parent = parent[p];
  return [parent, key];
}

// --- computed value formatting (live [data-calc] / [data-data] updates) ------

function fmtVal(v, fmt) {
  const n = Number(v) || 0;
  switch (fmt) {
    case 'curR': return fmtCurrencyRounded(n);
    case 'neg': return `(${fmtCurrency(n)})`;
    case 'pct1': return fmtPct(n, 1);
    case 'pct0': return fmtPct(n, 0);
    case 'sf2': return n > 0 ? n.toFixed(2) : '—';
    case 'num': return fmtNumber(n);
    case 'raw': return v == null || v === '' ? '—' : String(v);
    default: return fmtCurrency(n);
  }
}

function calcValue(path) {
  if (path === 'effAge') return effectiveAge(state.data);
  if (path === 'finalValue') return state.data.cover?.totalPosted || 0;
  if (path === 'landValue') return state.data.land.landValue || 0;
  if (path === 'functionalDep') return state.data.cost.functionalDepreciation || 0;
  if (path === 'economicDep') return state.data.cost.economicDepreciation || 0;
  if (path === 'cover.rollTotal') return (state.data.cover.valueCategories || []).reduce((s, r) => s + (r.rollValue || 0), 0);
  if (path === 'cover.stipTotal') return (state.data.cover.valueCategories || []).reduce((s, r) => s + (r.stipulatedValue || 0), 0);
  const c = computeAppraisal(state.data);
  let v = c;
  for (const p of path.split('.')) v = v?.[p];
  return v;
}

function dataValue(path) {
  let v = state.data;
  for (const p of path.split('.')) v = v?.[p];
  return v;
}

// Re-render all live computed values in the form, then the report.
function refreshComputed() {
  document.querySelectorAll('[data-calc]').forEach((n) => {
    const v = fmtVal(calcValue(n.dataset.calc), n.dataset.fmt || 'cur');
    // <input> fields (e.g. Effective Age) display .value, not textContent.
    if (n.tagName === 'INPUT') n.value = v;
    else n.textContent = v;
  });
  document.querySelectorAll('[data-data]').forEach((n) => {
    n.textContent = fmtVal(dataValue(n.dataset.data), n.dataset.fmt || 'raw');
  });
  // Per-parcel effective age (portfolio Subject tab): each input carries the
  // parcel index so it tracks that parcel's year built / effective date.
  document.querySelectorAll('[data-parcel-effage]').forEach((n) => {
    const parcel = state.portfolio.parcels[Number(n.dataset.parcelEffage)];
    if (parcel) n.value = fmtNumber(effectiveAge(parcel));
  });
  updateCoverComplete();
  updateTabStatus();
  refreshSalesGridDerivedLive();
  renderReport();
  window.dispatchEvent(new CustomEvent('appraisal:changed'));
}

// Keep the editable sales-comparison grid's derived cells (unadjusted $/SF, net
// adjustment, adjusted $/SF) in sync after any comp edit. The grid is built once
// per Sales-tab render, so we locate its wrapper in the live DOM and patch the
// derived cells in place (compSet does not re-render the form).
function refreshSalesGridDerivedLive() {
  // The form's editable grid carries a .sg-edit marker class so we target it
  // without colliding with the report preview's own .sales-grid-wrap.
  const wrap = document.querySelector('.sales-grid-wrap.sg-edit');
  if (wrap) refreshSalesGridDerived(wrap);
}

// --- field builders ----------------------------------------------------------

function bindInput(input, apply) {
  input.addEventListener('input', () => { apply(input.value); markDirty(); refreshComputed(); });
}

// --- thousands-separator (comma) formatting for numeric inputs ---------------
// <input type="number"> can't display commas, so numeric fields use a text
// input (inputmode=decimal) that live-formats the integer part with commas
// while still storing a plain number in state.

// Format a numeric string (digits, optional leading '-', at most one '.') with
// thousands separators.
function formatCommas(str) {
  const neg = str.startsWith('-');
  let s = neg ? str.slice(1) : str;
  const dot = s.indexOf('.');
  let intPart = dot === -1 ? s : s.slice(0, dot);
  const decPart = dot === -1 ? null : s.slice(dot + 1);
  intPart = intPart.replace(/^0+(?=\d)/, ''); // strip leading zeros, keep one
  const grouped = intPart === '' ? '' : intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let out = (neg ? '-' : '') + grouped;
  if (decPart !== null) out += '.' + decPart;
  return out;
}

// Parse a (possibly comma-formatted) numeric string back to a number.
function parseComma(str) {
  const c = String(str).replace(/[^0-9.-]/g, '');
  if (c === '' || c === '-' || c === '.') return 0;
  const n = Number(c);
  return Number.isFinite(n) ? n : 0;
}

// Live comma formatting for a numeric text input. On every change it strips the
// value to a valid number, re-inserts thousands separators, restores the caret,
// then calls `commit(parsedNumber)`. `group=false` keeps the value plain (no
// commas) — used for fields like Year Built where a comma would be wrong.
function bindCommaInput(input, commit, group = true) {
  input.addEventListener('input', () => {
    const raw = input.value;
    const caret = input.selectionStart ?? raw.length;
    const digitsBefore = raw.slice(0, caret).replace(/,/g, '').length;

    // Reduce to a valid numeric string: digits, one '.', optional leading '-'.
    let s = raw.replace(/,/g, '').replace(/[^0-9.-]/g, '');
    const dot = s.indexOf('.');
    if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
    if (s.indexOf('-') !== 0) s = s.replace(/-/g, '');

    const formatted = group ? formatCommas(s) : s;
    input.value = formatted;

    // Restore the caret after the same count of real (non-comma) characters.
    let pos = 0, seen = 0;
    while (pos < formatted.length && seen < digitsBefore) {
      if (formatted[pos] !== ',') seen++;
      pos++;
    }
    try { input.setSelectionRange(pos, pos); } catch { /* not focusable */ }

    commit(parseComma(s));
  });
}

// 9px uppercase label + h-5 text input (fields.tsx TextField)
function textField(label, path, opts = {}) {
  const [parent, key] = resolvePath(path);
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const input = el('input', { class: 'inp', type: opts.type || 'text' });
  if (opts.placeholder) input.placeholder = opts.placeholder;
  input.value = parent[key] ?? '';
  if (opts.selectOnFocus) input.addEventListener('focus', () => input.select());
  bindInput(input, (v) => { parent[key] = v; });
  wrap.append(input);
  return wrap;
}

// Final Sales Approach Value: a total $ and the rate it implies, side by side.
// The appraiser works out whichever one they have, so typing either fills the
// other from the subject's basis area (building SF, or site SF for vacant land).
// Clearing either clears both, which hands the value back to the computed
// correlated rate. The pair lives in sales.finalValue / sales.subjectFinalValue,
// the same two keys the sales grid's FINAL-row Subject cell writes.
function finalValuePair() {
  const grid = el('div', { class: 'field-grid c2' });
  const isVacant = /vacant/i.test(state.data.improvements?.primary?.type || '');
  const rateUnit = isVacant ? '/Land SF' : '/SF';

  const mkField = (labelText, prefix, suffix) => {
    const wrap = el('div', { class: 'field' }, el('label', {}, labelText));
    const box = el('div', { class: 'numwrap' });
    if (prefix) box.append(el('span', { class: 'chip-pre' }, prefix));
    const input = el('input', { type: 'text', inputmode: 'decimal' });
    box.append(input);
    if (suffix) box.append(el('span', { class: 'chip-post' }, suffix));
    wrap.append(box);
    grid.append(wrap);
    return input;
  };

  const totalInput = mkField('Total $', '$', '');
  const rateInput = mkField(`Rate ${rateUnit}`, '', rateUnit);

  // Paint both from state, leaving whichever one the user is typing in alone.
  // The total carries cents whenever it was derived from a rate, so it is shown
  // with two decimals rather than as a bare trailing digit ("968,094.9").
  const paint = (skip) => {
    const t = Number(state.data.sales.finalValue) || 0;
    const r = Number(state.data.sales.subjectFinalValue) || 0;
    if (skip !== 'total') totalInput.value = t > 0 ? formatCommas(t.toFixed(2)) : '';
    if (skip !== 'rate') rateInput.value = r > 0 ? String(r) : '';
  };

  const commit = (which) => (n) => {
    const { total, rate } = linkSalesValue(which, n, salesBasisArea(state.data));
    state.data.sales.finalValue = total;
    state.data.sales.subjectFinalValue = rate;
    paint(which);
    // The grid's FINAL-row Subject cell edits the same rate; keep it in step.
    const gi = document.querySelector('.sales-grid-wrap.sg-edit input[data-subject-final]');
    if (gi && gi !== document.activeElement) gi.value = rate > 0 ? String(rate) : '';
    markDirty();
    refreshComputed();
  };

  bindCommaInput(totalInput, commit('total'), true);
  bindCommaInput(rateInput, commit('rate'), false);
  paint();
  return grid;
}

// 9px uppercase label + h-7 number wrapper with $ / % chips (fields.tsx NumberField)
function numField(label, path, opts = {}) {
  const [parent, key] = resolvePath(path);
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const box = el('div', { class: 'numwrap' });
  if (opts.prefix) box.append(el('span', { class: 'chip-pre' }, opts.prefix));
  const group = opts.group !== false;
  const input = el('input', { type: 'text', inputmode: 'decimal' });
  // Show blank (not 0) for empty/default numeric fields; a real 0 the user
  // types still reads back as 0 while editing.
  input.value = (Number.isFinite(parent[key]) && parent[key] !== 0)
    ? (group ? formatCommas(String(parent[key])) : String(parent[key]))
    : '';
  input.addEventListener('focus', () => input.select());
  bindCommaInput(input, (n) => { parent[key] = n; markDirty(); refreshComputed(); }, group);
  box.append(input);
  if (opts.suffix) box.append(el('span', { class: 'chip-post' }, opts.suffix));
  wrap.append(box);
  return wrap;
}

// 9px uppercase label + h-7 select (fields.tsx SelectField)
// A current value outside the option list (e.g. a county class description
// like "Office - General") is added so it displays instead of blank.
function selectField(label, path, options) {
  const [parent, key] = resolvePath(path);
  const cur = parent[key];
  const opts = cur && !options.includes(cur) ? [cur, ...options] : options;
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const sel = el('select', { class: 'inp' });
  sel.append(el('option', { value: '' }, 'Select…'));
  for (const o of opts) {
    const opt = el('option', { value: o }, o);
    if (cur === o) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => { parent[key] = sel.value; markDirty(); refreshComputed(); });
  wrap.append(sel);
  return wrap;
}

// textarea (ui/textarea)
function areaField(label, path, rows = 3) {
  const [parent, key] = resolvePath(path);
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const ta = el('textarea', { class: 'inp', rows });
  ta.value = parent[key] ?? '';
  bindInput(ta, (v) => { parent[key] = v; });
  wrap.append(ta);
  return wrap;
}

// section box with navy header bar (fields.tsx Section)
function section(title, desc, right, ...body) {
  return el('section', { class: 'section' },
    el('header', {},
      el('div', {}, el('h3', {}, title), desc ? el('div', { class: 'desc' }, desc) : null),
      right ? el('div', {}, right) : null,
    ),
    el('div', { class: 'section-body' }, body),
  );
}

// read-only computed chip (fields.tsx ComputedChip)
function chip(label, calcPath, opts = {}) {
  return el('div', { class: `chip ${opts.emphasis ? 'emphasis' : ''}` },
    el('span', { class: 'chip-label' }, label),
    el('span', { class: 'chip-value', 'data-calc': calcPath, 'data-fmt': opts.fmt || 'cur' },
      fmtVal(calcValue(calcPath), opts.fmt || 'cur')),
  );
}

// schedule row (IncomeTab/CostTab Row)
function schedRow(label, calcPath, opts = {}) {
  return el('div', { class: `sched-row ${opts.strong ? 'strong' : ''}` },
    el('span', { class: 's-label' }, label),
    el('span', { class: `s-value ${opts.neg ? 'neg' : ''}`, 'data-calc': calcPath, 'data-fmt': opts.fmt || 'cur' },
      fmtVal(calcValue(calcPath), opts.fmt || 'cur')),
  );
}

// dense label + bare input pair (PropertyTab dense grid)
function denseInput(path, type = 'text') {
  const [parent, key] = resolvePath(path);
  const input = el('input', { class: 'inp', type });
  input.value = parent[key] ?? '';
  input.addEventListener('focus', () => input.select());
  bindInput(input, (v) => { parent[key] = v; });
  return input;
}
function denseNum(path, opts = {}) {
  const [parent, key] = resolvePath(path);
  const group = opts.group !== false;
  const input = el('input', { class: 'inp', type: 'text', inputmode: 'decimal' });
  input.value = (Number.isFinite(parent[key]) && parent[key] !== 0)
    ? (group ? formatCommas(String(parent[key])) : String(parent[key]))
    : '';
  input.addEventListener('focus', () => input.select());
  bindCommaInput(input, (n) => { parent[key] = n; markDirty(); refreshComputed(); }, group);
  return input;
}
// Like selectField: a current value outside the option list is added so it
// displays instead of blank.
function denseSelect(path, options) {
  const [parent, key] = resolvePath(path);
  const cur = parent[key];
  const opts = cur && !options.includes(cur) ? [cur, ...options] : options;
  const sel = el('select', { class: 'inp' });
  sel.append(el('option', { value: '' }, ''));
  for (const o of opts) {
    const opt = el('option', { value: o }, o);
    if (cur === o) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => { parent[key] = sel.value; markDirty(); refreshComputed(); });
  return sel;
}

// --- Subject tab (PropertyTab) ------------------------------------------------

// --- subject photo upload (browse / drag-drop / paste) ------------------------
// --- subject image panel (GIS map / upload) -----------------------------------
// Two-mode image selector: "GIS Map" fetches the cached satellite snapshot,
// "Upload / Paste" accepts browse, drag-drop, or Ctrl+V. Stores a reference
// (not base64) in state.data.property.subjectImage.
let imagePasteBound = false;

// Read an image file into a base64 data URL and hand back a "pending" photo
// reference. Pending photos live in the appraisal data (NOT the parcel page)
// while the report is being worked on — they're uploaded to the parcel page
// only when the report is finalized (see flushPendingPhotos in main.js).
// `source` is 'upload' by default; Google map images use 'map' so they stay
// with the report on the user's PC and are never uploaded to the parcel page
// (flushPendingPhotos only uploads source 'upload' photos).
function readPendingPhoto(f, onDone, source = 'upload') {
  const reader = new FileReader();
  reader.onload = () => {
    const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    onDone({ source, file: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`, dataUrl: reader.result });
  };
  reader.onerror = () => toast('Upload failed', true);
  reader.readAsDataURL(f);
}

// Shared drag & drop binding for the photo panels. Files dragged from the OS
// file manager arrive in dataTransfer.files; images dragged from a browser
// tab / another app arrive only in dataTransfer.items (via getAsFile). A
// depth counter keeps the highlight solid while the cursor moves over child
// elements (dragleave fires on every child boundary).
function bindPhotoDrop(wrap, onFiles) {
  let depth = 0;
  wrap.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth += 1;
    wrap.classList.add('drag');
  });
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); });
  wrap.addEventListener('dragleave', (e) => {
    e.preventDefault();
    depth = Math.max(0, depth - 1);
    if (depth === 0) wrap.classList.remove('drag');
  });
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    wrap.classList.remove('drag');
    const seen = new Set();
    const files = [];
    for (const f of e.dataTransfer.files || []) {
      if (!seen.has(f)) { seen.add(f); files.push(f); }
    }
    for (const it of e.dataTransfer.items || []) {
      if (it.kind !== 'file') continue;
      const f = it.getAsFile();
      if (f && !seen.has(f)) { seen.add(f); files.push(f); }
    }
    if (files.length > 0) onFiles(files);
  });
}

// Add a pasted image to the current parcel's Subject Photos list.
// Shared by the Subject tab's Paste button and the global Ctrl+V handler.
function pasteImageToSubjectPhotos(f) {
  const p = state.data.property;
  const apn = String(p.apn || '').trim();
  if (!apn) { toast('Set an APN first', true); return; }
  if (!Array.isArray(p.subjectPhotos)) p.subjectPhotos = [];
  readPendingPhoto(f, (photo) => {
    p.subjectPhotos.push(photo);
    markDirty();
    renderForm();
    refreshComputed();
  });
}

// Single-photo panel for the cover page. Manages property.subjectImage — the
// one image shown on the cover. Auto-populates with the GIS satellite map; the
// user can replace it with an uploaded/pasted photo or remove it (back to GIS).
// Interactive Leaflet map for the cover's GIS photo. The report cover prints a
// static composite (mapimg.js), but the form's Cover tab shows a live map so the
// user can zoom/pan. Leaflet keeps window listeners alive until destroy() is
// called, so we tear down the previous instance on every re-render.
let _coverMapCleanup = null;
// Handle to the live Cover-tab map (exposes getView()) so the "Use this view
// in report" button can capture the current pan/zoom. Cleared on re-render.
let _coverMapHandle = null;
function destroyCoverMap() {
  if (_coverMapCleanup) { _coverMapCleanup(); _coverMapCleanup = null; }
  _coverMapHandle = null;
}

function coverPhotoPanel() {
  destroyCoverMap();
  const d = state.data;
  const p = d.property;
  const apn = String(p.apn || '').trim();

  const wrap = el('div', { class: 'img-panel' });
  const preview = el('div', { class: 'cover-photo-preview' });
  const modeBtns = el('div', { class: 'img-panel-modes' });

  // The cover page shows the explicit subjectImage, falling back to the GIS
  // parcel map when none is set — so the GIS map is the default ("auto-populated").
  // An explicit { source: "none" } means the user removed the photo (no GIS fallback).
  const currentUrl = () => resolveCoverPhotoUrl(d);
  const isCustom = () => !!(p.subjectImage && p.subjectImage.source === 'upload');
  const isNone = () => !!(p.subjectImage && p.subjectImage.source === 'none');

  const reRender = () => {
    preview.replaceChildren();
    const url = currentUrl();
    const custom = isCustom();
    const none = isNone();
    if (custom) {
      // Explicit uploaded/pasted photo: show the static image.
      preview.append(url ? photoImg(url, 'Cover photo') : el('div', { class: 'cover-photo-ph' }, 'No image'));
    } else if (none) {
      // User removed the photo: no GIS fallback.
      preview.append(el('div', { class: 'cover-photo-ph' }, 'No image'));
    } else if (apn) {
      // GIS default: interactive Leaflet map (matches the PIN page). Fetch the
      // parcel shape and build a live map; guard against a re-render that
      // outpaces the fetch (the box may be detached by the time it resolves).
      // Match the PIN page exactly: use the .pin-map wrapper directly (no extra
      // .cover-photo-map box). Nesting a 16/9 box inside another 16/9 box with
      // overflow:hidden mis-sizes the Leaflet tile grid and leaves the satellite
      // base blank. A .pin-map loading placeholder stands in until the fetch.
      const box = el('div', { class: 'pin-map pin-map-loading' }, 'Loading map…');
      preview.append(box);
      api.getParcelData(apn).then((parcel) => {
        if (!box.isConnected) return;
        const handle = interactiveParcelMap(parcel?.shape || '', apn);
        _coverMapCleanup = handle.destroy;
        _coverMapHandle = handle;
        box.replaceWith(handle.el);
      }).catch(() => {
        if (box.isConnected) box.replaceWith(el('div', { class: 'cover-photo-ph' }, 'No parcel geometry'));
      });
    } else {
      preview.append(el('div', { class: 'cover-photo-ph' }, 'Set an APN to load the GIS map'));
    }
    preview.append(el('div', { class: 'cover-photo-label' },
      none ? 'No image'
        : custom ? 'Custom photo'
        : (apn ? 'GIS Map' : 'Set an APN to load the GIS map')));
    // Toggle button: "Remove" when a photo is showing, "GIS Map" to restore it.
    removeBtn.textContent = none ? 'GIS Map' : 'Remove';
    removeBtn.classList.toggle('danger', !none);
    removeBtn.style.display = (url || none) ? '' : 'none';
    // "Use this view" / "Reset map" only make sense when the GIS map is showing
    // (no explicit photo). "Reset" only when a custom view is currently set.
    const showMap = !custom && !none && apn;
    useViewBtn.style.display = showMap ? '' : 'none';
    resetViewBtn.style.display = (showMap && p.customMapView) ? '' : 'none';
  };

  const setPhoto = (photo) => {
    p.subjectImage = photo;
    markDirty(); refreshComputed(); reRender();
  };

  const uploadFile = (f) => {
    if (!f || !f.type || !f.type.startsWith('image/')) return;
    if (!apn) { toast('Set an APN first', true); return; }
    readPendingPhoto(f, (photo) => setPhoto(photo));
  };

  // Google Images button — opens a Google image search for the address + city.
  const searchBtn = googleImagesBtn(() => p.address, () => p.city);

  // Upload / Paste button + hidden file input.
  const fileInput = el('input', { type: 'file', accept: 'image/*' });
  fileInput.style.display = 'none';
  const uploadBtn = el('button', { class: 'btn tiny img-mode-btn' }, '📷 Upload / Paste');
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    if (fileInput.files[0]) uploadFile(fileInput.files[0]);
    fileInput.value = '';
  };

  // Remove / restore button — toggles between "no photo" and the GIS map.
  // Shows "Remove" when a photo is present; "GIS Map" when none is set.
  const removeBtn = el('button', { class: 'btn tiny danger img-mode-btn' }, 'Remove');
  removeBtn.onclick = () => setPhoto(isNone() ? { source: 'gis' } : { source: 'none' });

  // "Reset map" — clear the captured view, restoring the default parcel framing.
  // Defined before useViewBtn so the "Use this view" handler can reveal it.
  const resetViewBtn = el('button', { class: 'btn tiny img-mode-btn', title: 'Reset the report map to the default parcel framing' }, '↺ Reset map');
  resetViewBtn.onclick = () => {
    clearCustomMapView(state.data);
    markDirty();
    renderReport();
    resetViewBtn.style.display = 'none'; // hide the reset button
    toast('Report map reset to default');
  };

  // "Use this view in report" — capture the live map's current pan/zoom and use
  // it for the report's satellite image instead of the default parcel framing.
  const useViewBtn = el('button', { class: 'btn tiny img-mode-btn', title: 'Use the current map view for the report’s satellite image' }, '📍 Use this view');
  useViewBtn.onclick = () => {
    const view = _coverMapHandle && _coverMapHandle.getView();
    if (!view || !view.bounds) { toast('Map not ready yet', true); return; }
    setCustomMapView(state.data, view.bounds);
    markDirty();
    renderReport();
    resetViewBtn.style.display = ''; // reveal the reset button
    toast('Report map set to current view');
  };

  // Drag & drop onto the panel (OS files + images dragged from a browser tab).
  bindPhotoDrop(wrap, (files) => { for (const f of files) uploadFile(f); });

  // Paste handler (module-level, bound once). Reads the current APN at paste
  // time so it stays correct across re-renders. Routes to the Subject Photos
  // panel when the Subject tab is active, otherwise to the Cover photo.
  if (!imagePasteBound) {
    imagePasteBound = true;
    document.addEventListener('paste', (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          const curApn = String(state.data.property.apn || '').trim();
          if (f && curApn) {
            if (formTab === 'subject') {
              pasteImageToSubjectPhotos(f);
            } else {
              readPendingPhoto(f, (photo) => {
                state.data.property.subjectImage = photo;
                markDirty();
                renderForm();
                refreshComputed();
              });
            }
            e.preventDefault();
            break;
          }
        }
      }
    });
  }

  modeBtns.append(searchBtn, uploadBtn, removeBtn, useViewBtn, resetViewBtn);
  wrap.append(
    el('div', { class: 'img-panel-head' }, el('span', { class: 'img-panel-title' }, 'Cover Photo'), modeBtns),
    preview,
    fileInput,
  );
  reRender();
  return wrap;
}

// Multi-photo panel for the subject (Subject tab). Manages
// property.subjectPhotos — the uploaded photos shown in the report's
// "Subject Photos" box. Uploads only (no GIS satellite — that belongs to the
// cover). Supports multi-select upload and drag & drop; each photo can be
// removed individually.
// "🔍 Google Images" button: opens a Google image search for the address + city
// (read live at click time). Shared by the cover, subject, and comp photo panels.
function googleImagesBtn(getAddr, getCity) {
  const btn = el('button', { class: 'btn tiny img-mode-btn', title: 'Search Google Images for this address' }, '🔍 Google Images');
  btn.onclick = () => {
    const q = [titleCase(getAddr()), normalizeCity(getCity())].map((v) => (v ?? '').trim()).filter(Boolean).join(' ');
    if (!q) { toast('Enter an address first', true); return; }
    window.open(`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`, '_blank', 'noopener');
  };
  return btn;
}

// "🗺 Map" button: fetch a Google Static Map image of the given address + city
// (read live at click time) and hand it to addPhoto as a pending photo tagged
// source 'map' — so it stays with the report on the user's PC (form, report
// preview, PDF) and is never uploaded to the server's parcel page. Shared by
// the Subject Photos panel and each Comparable's photos panel. The Google
// Static Maps key lives server-side: the browser calls the /api/staticmap
// proxy (Program.cs), which appends the key and streams the image back. The
// key is never exposed to page visitors.
function googleMapBtn(getAddr, getCity, addPhoto, label = '🗺 Map') {
  const btn = el('button', { class: 'btn tiny img-mode-btn', title: 'Add a Google map image of the address + city' }, label);
  btn.onclick = async () => {
    const url = staticMapUrl(getAddr(), getCity());
    if (!url) { toast('Set an address first', true); return; }
    btn.disabled = true;
    try {
      const r = await fetch(url);
      if (!r.ok) {
        let msg = `status ${r.status}`;
        try { const j = await r.json(); if (j && j.error) msg = j.error; } catch { /* not JSON */ }
        throw new Error(msg);
      }
      const blob = await r.blob();
      if (!blob.type.startsWith('image/')) throw new Error('response was not an image');
      readPendingPhoto(new File([blob], `map-${Date.now()}.png`, { type: blob.type }), (photo) => addPhoto(photo), 'map');
    } catch (e) {
      toast(`Map image failed: ${e.message}`, true);
    } finally {
      btn.disabled = false;
    }
  };
  return btn;
}

// Build a "📋 Clipboard" paste button wired to uploadFile(f). Shared by the
// Subject Photos panel and each Comparable's photos panel so both offer the
// same one-click clipboard paste. The read() runs directly inside the click
// gesture (no intervening await) so Chromium pastes silently once permission is
// granted; if the read throws, the button doubles as a paste target — click it,
// then Ctrl+V. `uploadFile` adds the pasted image to the right photo list.
function clipboardPasteBtn(uploadFile, label = '📋 Clipboard') {
  const pasteBtn = el('button', { class: 'btn tiny img-mode-btn', title: 'Paste an image from the clipboard' }, label);
  const doClipboardPaste = async () => {
    const items = await navigator.clipboard.read();
    let found = false;
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (!type) continue;
      const blob = await item.getType(type);
      const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      uploadFile(new File([blob], `pasted-${Date.now()}.${ext}`, { type }));
      found = true;
    }
    if (!found) toast('No image found on the clipboard', true);
  };
  pasteBtn.onclick = async () => {
    // Clipboard APIs only exist in secure contexts (https or 127.0.0.1/localhost).
    if (!window.isSecureContext || !navigator.clipboard) {
      toast('Clipboard unavailable — open the app via http://127.0.0.1:5000 (not a network IP), or use Upload / drag-drop', true);
      return;
    }
    // Call read() directly inside the click gesture — no await before it. An
    // intervening await (e.g. a permissions.query) drops the user activation,
    // and Chromium then treats the read as non-user-initiated and shows its
    // "allow paste?" prompt instead of pasting silently. navigator.clipboard
    // .requestPermission() is not implemented in Chromium/Edge, so there is
    // nothing to gate on; read() either succeeds (permission already granted,
    // or auto-granted on localhost) or throws, which the catch below handles.
    try {
      await doClipboardPaste();
    } catch (e) {
      console.warn('clipboard paste failed', e);
      toast(`Paste failed (${e && e.name ? e.name : 'error'}) — click the button and press Ctrl+V instead`, true);
      pasteBtn.focus();
    }
  };
  // No-permission fallback: click the button, then Ctrl+V.
  pasteBtn.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const it of items) {
      if (it.type && it.type.startsWith('image/')) {
        const f = it.getAsFile();
        if (f) { uploadFile(f); e.preventDefault(); break; }
      }
    }
  });
  return pasteBtn;
}

// Build a "🗂 Parcel Photos" button offering the images already saved to a
// parcel's photo store (storage/parcel_photos/{apn} — attached from the parcel
// page, or written there by an earlier finalize). Picking one adds a *reference*
// to the existing file: no copy is made, and because the ref carries no dataUrl
// flushPendingPhotos() skips it, so finalize never re-uploads what is already
// on the server. `isAdded(name)` lets the picker grey out files already in the
// list, so the same photo cannot be added twice.
function parcelPhotosBtn(getApn, isAdded, addPhoto, label = '🗂 Parcel Photos') {
  const btn = el('button', { class: 'btn tiny img-mode-btn', title: 'Add a photo already saved to this parcel' }, label);
  btn.onclick = async () => {
    const apn = String(getApn() || '').trim();
    if (!apn) { toast('Set a parcel # first', true); return; }
    let list;
    try {
      const r = await fetch(`/api/parcel-photos/${encodeURIComponent(apn)}`);
      if (!r.ok) throw new Error(`status ${r.status}`);
      list = await r.json();
    } catch (e) {
      toast(`Could not read the photos saved to ${apn}: ${e.message}`, true);
      return;
    }
    if (!Array.isArray(list) || !list.length) {
      toast(`No photos saved to ${apn} yet — attach them with Upload, or from the parcel page`, true);
      return;
    }
    openParcelPhotoPicker(apn, list, isAdded, addPhoto);
  };
  return btn;
}

// Thumbnail picker for the parcel-photo store. One click adds the photo and
// closes; Escape or a backdrop click cancels.
function openParcelPhotoPicker(apn, list, isAdded, addPhoto) {
  const grid = el('div', { class: 'overlay-body parcel-pick-grid' });
  // Size the dialog to the store rather than always 720px: a parcel with a
  // single photo otherwise renders a 150px thumbnail in a mostly-empty panel.
  // 158px is one grid track (150px cell + 8px gap); 24px is the body padding.
  const cols = Math.min(list.length, 4);
  const width = Math.min(720, Math.max(320, cols * 158 + (cols - 1) * 8 + 24));
  const panel = el('div', { class: 'overlay-panel parcel-pick-panel', style: `width:${width}px` }, [
    el('div', { class: 'overlay-head' }, el('h2', {}, `Photos saved to ${apn}`)),
    grid,
  ]);
  const backdrop = el('div', { class: 'overlay-backdrop' }, panel);
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

  for (const p of list) {
    const added = isAdded(p.name);
    const cell = el('button', {
      class: `parcel-pick-cell${added ? ' added' : ''}`,
      type: 'button',
      disabled: added,
      title: added ? 'Already added to this comp' : 'Add this photo',
    }, photoImg(p.url, p.name), el('div', { class: 'parcel-pick-cap' }, added ? 'Added' : (p.added || '')));
    if (!added) cell.onclick = () => { addPhoto({ source: 'upload', file: p.name }); close(); };
    grid.append(cell);
  }

  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
}

function subjectPhotosPanel() {
  const d = state.data;
  const p = d.property;
  const apn = String(p.apn || '').trim();
  if (!Array.isArray(p.subjectPhotos)) p.subjectPhotos = [];

  const wrap = el('div', { class: 'img-panel' });
  const grid = el('div', { class: 'img-panel-grid' });
  const modeBtns = el('div', { class: 'img-panel-modes' });

  const reRender = () => {
    grid.replaceChildren();
    p.subjectPhotos.forEach((ph, i) => {
      const url = resolvePhotoUrl(d, ph);
      const cell = el('div', { class: 'img-thumb' });
      cell.append(url
        ? photoImg(url, `Subject photo ${i + 1}`)
        : el('div', { class: 'img-thumb-ph' }, 'Photo'));
      const rm = el('button', { class: 'btn tiny danger img-thumb-rm' }, 'Remove');
      rm.onclick = () => { p.subjectPhotos.splice(i, 1); markDirty(); refreshComputed(); reRender(); };
      cell.append(rm);
      grid.append(cell);
    });
    const add = el('div', { class: 'img-thumb img-thumb-add' },
      el('div', { class: 'img-thumb-add-inner' },
        el('div', { class: 'img-thumb-add-plus' }, '+'),
        el('div', { class: 'img-thumb-add-label' }, 'Add photo'),
      ),
    );
    add.onclick = () => fileInput.click();
    grid.append(add);
  };

  const addPhoto = (photo) => {
    p.subjectPhotos.push(photo);
    markDirty(); refreshComputed(); reRender();
  };

  const uploadFile = (f) => {
    if (!f || !f.type || !f.type.startsWith('image/')) return;
    if (!apn) { toast('Set an APN first', true); return; }
    readPendingPhoto(f, (photo) => addPhoto(photo));
  };

  const fileInput = el('input', { type: 'file', accept: 'image/*', multiple: true });
  fileInput.style.display = 'none';
  const uploadBtn = el('button', { class: 'btn tiny img-mode-btn' }, '📷 Upload');
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    for (const f of fileInput.files) uploadFile(f);
    fileInput.value = '';
  };

  // One-click clipboard paste (shared helper; wired to this panel's uploadFile).
  const pasteBtn = clipboardPasteBtn(uploadFile);

  // Add a Google Static Map image of the property's address + city as a
  // subject photo (shared helper — tagged source 'map', never uploaded).
  const mapBtn = googleMapBtn(() => p.address, () => p.city, addPhoto);

  const searchBtn = googleImagesBtn(() => p.address, () => p.city);

  // Drag & drop onto the panel (OS files + images dragged from a browser tab).
  bindPhotoDrop(wrap, (files) => { for (const f of files) uploadFile(f); });

  modeBtns.append(uploadBtn, pasteBtn, mapBtn, searchBtn);
  wrap.append(
    el('div', { class: 'img-panel-head' }, el('span', { class: 'img-panel-title' }, 'Subject Photos'), modeBtns),
    grid,
    fileInput,
  );
  reRender();
  return wrap;
}

// --- shared dense-grid building blocks (Property Summary) --------------------
// Hoisted to module scope so both the single-parcel Subject tab and the
// per-parcel portfolio Subject sections can reuse them.
function dgCell(label, node) {
  return el('div', { class: 'dg-cell' }, el('span', { class: 'dg-cell-label' }, label), node);
}
function psGroup(title, fields, extra) {
  return el('div', { class: 'ps-group' },
    el('div', { class: 'ps-group-title' }, title),
    el('div', { class: 'ps-group-grid' }, ...fields),
    extra || null,
  );
}

// Property Summary for one parcel (Property / Building / Land groups). Used by
// both the single-parcel Subject tab and each per-APN section in the portfolio.
function propertySummaryGroups() {
  return [
    psGroup('Property', [
      dgCell('Parcel Number', denseInput('property.apn')),
      dgCell('Address', denseInput('property.address')),
      dgCell('City', denseInput('property.city')),
      dgCell('Property Type', denseSelect('improvements.primary.type', TYPE_OPTIONS)),
    ]),
    psGroup('Building', [
      dgCell('Building Area (SF)', denseNum('improvements.primary.grossFloorArea')),
      dgCell('Leasable Area (SF)', denseNum('improvements.primary.nla')),
      dgCell('Year Built', denseNum('improvements.primary.yearBuilt', { group: false })),
      dgCell('Effective Age', el('input', { class: 'inp', readonly: true, 'data-calc': 'effAge', 'data-fmt': 'num', value: fmtVal(calcValue('effAge'), 'num') })),
      ...subjectQualityCells(),
      dgCell('Condition', denseSelect('improvements.primary.condition', CONDITION_OPTIONS)),
    ]),
    psGroup('Land', [
      dgCell('Site Area (Acres)', denseNum('land.acres')),
      dgCell('Site Area (SF)', denseNum('land.siteAreaSqFt')),
      dgCell('Zoning', denseInput('land.zoning')),
    ]),
  ];
}

// Portfolio Subject tab: one section per APN, each editing that parcel's
// characteristics. Fields bind to the parcel via `bindRoot`.
function portfolioSubjectTab() {
  const parcels = state.portfolio.parcels;
  return parcels.map((parcel, i) => {
    const apn = parcel.property?.apn || '—';
    const addr = parcel.property?.address || '—';
    const title = `${i === 0 ? 'Main Subject' : 'Associated'} · APN ${apn}`;
    bindRoot = parcel;
    const groups = propertySummaryGroups();
    bindRoot = null;
    // The shared Effective Age input uses the global data-calc (active parcel);
    // swap it for a per-parcel one so it tracks this parcel.
    const effCell = groups[1].querySelector('[data-calc="effAge"]');
    if (effCell) {
      effCell.removeAttribute('data-calc');
      effCell.setAttribute('data-parcel-effage', String(i));
      effCell.value = fmtNumber(effectiveAge(parcel));
    }
    return section(title, addr, null, ...groups);
  });
}

function subjectTab() {
  const d = state.data;
  const { outbuildings } = d.improvements;

  // Property Summary — combined site + building characteristics (dense grid)
  const summary = section('Property Summary', null, null, ...propertySummaryGroups());

  // Outbuildings
  const obSection = outbuildings.length > 0
    ? section('Outbuildings', null, null,
        outbuildings.map((o) => {
          const remove = () => {
            d.improvements.outbuildings = d.improvements.outbuildings.filter((x) => x.id !== o.id);
            markDirty();
            renderForm();
            refreshComputed();
          };
          return el('div', { class: 'ob-row' },
            el('div', { class: 'ob-head' },
              el('span', {}, o.name || 'Outbuilding'),
              el('button', { class: 'btn tiny danger', onclick: remove }, 'Remove'),
            ),
            el('div', { class: 'field-grid c3' },
              numField('Gross Floor Area (sq ft)', `improvements.outbuildings.${d.improvements.outbuildings.indexOf(o)}.grossFloorArea`),
              selectField('Condition', `improvements.outbuildings.${d.improvements.outbuildings.indexOf(o)}.condition`, CONDITION_OPTIONS),
              numField('Unit Cost ($/sq ft)', `improvements.outbuildings.${d.improvements.outbuildings.indexOf(o)}.unitCost`, { prefix: '$' }),
            ),
          );
        }),
      )
    : null;

  // Subject Photos — uploaded photos shown in the report's Subject Photos box.
  const photosSection = section('Subject Photos', null, null, subjectPhotosPanel());

  return [summary, photosSection, obSection];
}

// --- Sales tab (SalesTab + SalesGrid + CompForm) -------------------------------

function newComp() {
  return {
    id: `comp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    parcel: '', address: '', city: '', saleDate: '', price: 0,
    age: 0, yearBuilt: 0, quality: '', condition: '', landArea: 0, buildingArea: 0,
    clearHeight: 0, zoning: '', propertyType: '',
    adjBuildingSize: 0, adjLocation: 0, adjCornerSite: 0, adjAge: 0,
    adjQuality: 0, adjCondition: 0, adjTenantsUse: 0, adjOccupancy: 0,
    adjLandBldgRatio: 0, adjFreeway: 0, adjMarketConditions: 0, adjConditionOfSale: 0,
    photos: [],
  };
}

// CompRecord → ComparableSale (ported from src/data/compDataSource.ts)
function toComparableSale(record) {
  const c = newComp();
  Object.assign(c, {
    parcel: record.apn || '', address: record.address || '', city: record.city || '',
    saleDate: record.saleDate || '', price: record.price || 0,
    age: record.age || 0, yearBuilt: record.yearBuilt || 0,
    quality: record.quality || '', condition: record.condition || '',
    landArea: record.landArea || 0, buildingArea: record.buildingArea || 0,
    clearHeight: record.clearHeight || 0, zoning: record.zoning || '',
    propertyType: record.propertyType || '',
  });
  // Pre-populate default location adjustment based on city rank hierarchy.
  const defaultAdj = defaultLocationAdjustment(state.data, record);
  c.adjLocation = defaultAdj;
  // Gate-populate the Age adjustment (0.5%/yr rounded to whole percents,
  // suppressed below the 5% materiality threshold). Same registry the Recalc
  // button uses, so import and manual recalc agree.
  c.adjAge = AUTOPOPULATE.adjAge.compute(state.data, record);
  // Copy any other adjustment fields from the record (if present).
  for (const [key] of ADJ_FIELDS) {
    if (key !== 'adjLocation' && key !== 'adjAge') c[key] = record[key] || 0;
  }
  return c;
}

function compSet(comp, patch) {
  const s = state.data.sales;
  s.comparables = s.comparables.map((c) => (c.id === comp.id ? { ...c, ...patch } : c));
  markDirty();
  refreshComputed();
}

function removeComp(id) {
  const s = state.data.sales;
  const idx = s.comparables.findIndex((c) => c.id === id);
  s.comparables = s.comparables.filter((c) => c.id !== id);
  if (idx === activeCompIdx) activeCompIdx = Math.max(0, activeCompIdx - 1);
  else if (idx < activeCompIdx) activeCompIdx -= 1;
  markDirty();
  renderForm();
  refreshComputed();
}

// Reorder the comparables: move the comp at `from` to position `to`. The
// comparables array order IS the comp number (Comp 1, Comp 2, …), so this is
// how an appraiser swaps e.g. Comp 1 and Comp 2. The active sub-tab follows the
// moved comp so the detail form stays on the same sale.
function moveComp(from, to) {
  const s = state.data.sales;
  const comps = s.comparables;
  if (from === to || from < 0 || from >= comps.length || to < 0 || to >= comps.length) return;
  const moved = comps[from];
  s.comparables = comps.filter((_, i) => i !== from);
  s.comparables.splice(to, 0, moved);
  // Keep the active sub-tab on the moved comp.
  if (activeCompIdx === from) activeCompIdx = to;
  else if (from < activeCompIdx && to >= activeCompIdx) activeCompIdx -= 1;
  else if (from > activeCompIdx && to <= activeCompIdx) activeCompIdx += 1;
  markDirty();
  renderForm();
  refreshComputed();
}

// repository state (module-level so it survives re-renders)
// Three sources, merged:
//   - permanent: finalized appraisals, server-side (shared across machines)
//   - transfer:  Rule 2 auto-enrolled transfers, server-side (read-only)
//   - local:     CSV-imported comps, machine-local (browser localStorage)
let repoRecords = [];
let repoQuery = '';
let repoCity = '';
let repoType = '';
let repoMinPSF = '';
let repoMaxPSF = '';
let repoMinDate = '';
let repoMaxDate = '';
let repoSortKey = 'similarity';
let repoSortDir = 'desc';

async function loadRepo() {
  let perm = [], trans = [];
  try { perm = await api.getPermanentComps(); } catch { perm = []; }
  try { trans = await api.getTransferComps(); } catch { trans = []; }
  const local = getLocalComps();
  repoRecords = [
    ...(Array.isArray(perm) ? perm : []).map((r) => ({ ...r, origin: 'permanent' })),
    ...(Array.isArray(trans) ? trans : []).map((r) => ({ ...r, origin: 'transfer' })),
    ...local.map((r) => ({ ...r, origin: 'local' })),
  ];
  renderRepoResults();
  refreshRepoFilterOptions();
}

// Filter dropdown options are derived from the loaded records. loadRepo()
// resolves asynchronously after the form has already rendered, so
// refreshRepoFilterOptions() rebuilds the dropdowns once the records arrive.
function repoCityOptions() {
  // normalizeCity() cleans raw county values ("CORONA NORCO USD", "PERRIS 2017",
  // "CATHEDRAL CITY 2016") into proper-case city names ("Corona", "Perris",
  // "Cathedral City"). It's idempotent, so dropdown values line up exactly
  // with the normalized filter comparison in renderRepoResults().
  const cities = [...new Set(repoRecords.map((r) => normalizeCity(r.city)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (repoCity && !cities.includes(repoCity)) cities.unshift(repoCity);
  return [{ value: '', label: 'Any' }, ...cities.map((c) => ({ value: c, label: c }))];
}

function repoTypeOptions() {
  const types = [...new Set(repoRecords.map((r) => String(r.propertyType || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const eff = (repoType || (state.data.improvements?.primary?.type || '')).trim();
  if (eff && !types.includes(eff)) types.unshift(eff);
  return [{ value: '', label: 'Any' }, ...types.map((t) => ({ value: t, label: t }))];
}

// Custom single-select dropdown for the repo filter bar. A native <select>
// popup is OS-rendered and gets cut off at the screen edge when the list is
// long; this one is a bounded in-page panel (internal scroll) that flips
// above the button when there's no room below.
const repoSelectInstances = new Set();
document.addEventListener('mousedown', (e) => {
  for (const inst of [...repoSelectInstances]) {
    if (!inst.wrap.isConnected) { repoSelectInstances.delete(inst); continue; }
    if (!inst.wrap.contains(e.target)) inst.close();
  }
});

function repoFilterSelect(id, getOptions, getCurrent, onPick) {
  const wrap = el('div', { class: 'repo-select', id });
  const btn = el('button', { class: 'repo-select-btn', type: 'button' });
  const panel = el('div', { class: 'repo-select-panel', hidden: true, tabindex: -1 });
  let hi = -1;

  const syncBtn = () => {
    const opt = getOptions().find((o) => o.value === getCurrent());
    btn.textContent = opt ? opt.label : 'Any';
  };

  const renderPanel = () => {
    const opts = getOptions();
    const cur = getCurrent();
    if (hi < 0 || hi >= opts.length) hi = Math.max(0, opts.findIndex((o) => o.value === cur));
    panel.replaceChildren(...opts.map((o, i) => {
      const b = el('button', {
        class: `repo-select-opt${o.value === cur ? ' sel' : ''}${i === hi ? ' hi' : ''}`,
        type: 'button',
      }, o.label);
      b.addEventListener('click', () => { onPick(o.value); close(); btn.focus(); });
      return b;
    }));
  };

  const open = () => {
    renderPanel();
    panel.hidden = false;
    wrap.classList.add('open');
    // Flip above the button when the panel would run off the bottom of the
    // window and there's more room above.
    const rect = btn.getBoundingClientRect();
    const want = Math.min(240, panel.scrollHeight);
    const below = window.innerHeight - rect.bottom;
    panel.classList.toggle('up', below < want + 8 && rect.top > below);
    panel.focus({ preventScroll: true });
  };
  const close = () => {
    if (panel.hidden) return;
    panel.hidden = true;
    wrap.classList.remove('open');
    hi = -1;
  };

  btn.addEventListener('click', () => (panel.hidden ? open() : close()));
  btn.addEventListener('keydown', (e) => {
    if (panel.hidden && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
    else if (e.key === 'Escape') close();
  });
  panel.addEventListener('keydown', (e) => {
    const opts = getOptions();
    if (e.key === 'ArrowDown') { e.preventDefault(); hi = Math.min(opts.length - 1, hi + 1); renderPanel(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(0, hi - 1); renderPanel(); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = opts[hi]; if (o) { onPick(o.value); close(); } btn.focus(); }
    else if (e.key === 'Escape') { close(); btn.focus(); }
  });

  syncBtn();
  wrap.append(btn, panel);
  const inst = { wrap, close, refresh: () => { syncBtn(); if (!panel.hidden) renderPanel(); } };
  repoSelectInstances.add(inst);
  return inst;
}

let repoCitySelect = null;
let repoTypeSelect = null;

function refreshRepoFilterOptions() {
  if (repoCitySelect) repoCitySelect.refresh();
  if (repoTypeSelect) repoTypeSelect.refresh();
}

const repoPSF = (r) => (r.buildingArea > 0 ? (r.price || 0) / r.buildingArea : 0);
// Year built: prefer the stored value (transfer comps carry it); otherwise
// derive it from the comp's age. 0 = unknown.
const repoYearBuilt = (r) => (r.yearBuilt > 0 ? r.yearBuilt : (r.age > 0 ? new Date().getFullYear() - r.age : 0));

function repoSortVal(r, key) {
  switch (key) {
    case 'apn': return String(r.apn || '');
    case 'address': return String(r.address || '');
    case 'saleDate': return String(r.saleDate || '');
    case 'price': return Number(r.price) || 0;
    case 'psf': return repoPSF(r);
    case 'buildingArea': return Number(r.buildingArea) || 0;
    case 'landArea': return Number(r.landArea) || 0;
    case 'age': return Number(r.age) || 0;
    case 'yearBuilt': return Number(r.yearBuilt) || 0;
    case 'quality': return String(r.quality || '');
    case 'propertyType': return String(r.propertyType || '');
    case 'similarity': return r.__sim ?? 0;
    default: return 0;
  }
}

function toggleRepoSort(key) {
  if (repoSortKey === key) {
    repoSortDir = repoSortDir === 'asc' ? 'desc' : 'asc';
  } else {
    repoSortKey = key;
    repoSortDir = (key === 'similarity' || key === 'price' || key === 'psf') ? 'desc' : 'asc';
  }
  renderRepoResults();
}

// Parse a free-text date (YYYY-MM-DD or M/D/YYYY, 2- or 4-digit year) into
// YYYY-MM-DD so it compares correctly against the ISO sale dates. Returns ''
// when the value is empty or unparseable.
function parseRepoDate(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (m) {
    let y = m[3];
    if (y.length === 2) y = (Number(y) > 50 ? '19' : '20') + y;
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return '';
}

function renderRepoResults() {
  const box = document.getElementById('repo-results');
  if (!box) return;
  const q = repoQuery.trim().toLowerCase();
  const city = repoCity.trim().toLowerCase();
  // Type filter defaults to the subject's property type so comp results match
  // the subject; an explicit dropdown selection overrides it.
  const subjectType = (state.data.improvements?.primary?.type || '').trim();
  const type = (repoType || subjectType).trim().toLowerCase();
  const loPSF = repoMinPSF === '' ? null : Number(repoMinPSF);
  const hiPSF = repoMaxPSF === '' ? null : Number(repoMaxPSF);
  const loDate = parseRepoDate(repoMinDate);
  const hiDate = parseRepoDate(repoMaxDate);
  // Keyed on APN + sale date, not APN alone: the repository can hold two sales
  // of the same parcel, and selecting one must not pin the other.
  const selectedKeys = new Set(state.data.sales.comparables.map((c) => compKey(c.parcel, c.saleDate)).filter((k) => !k.endsWith('|')));

  // Filter
  let rows = repoRecords.filter((r) => {
    if (q && !(String(r.apn || '').toLowerCase().includes(q) || String(r.address || '').toLowerCase().includes(q))) return false;
    // Compare normalized city names so a dropdown value like "Cathedral City"
    // also matches records stored as "CATHEDRAL CITY 2016".
    if (city && normalizeCity(r.city).toLowerCase() !== city) return false;
    // Keep comps with no recorded type; drop only those with a different type.
    if (type && r.propertyType && String(r.propertyType).trim().toLowerCase() !== type) return false;
    const psf = repoPSF(r);
    if (loPSF != null && psf < loPSF) return false;
    if (hiPSF != null && psf > hiPSF) return false;
    if (loDate && String(r.saleDate || '') < loDate) return false;
    if (hiDate && String(r.saleDate || '') > hiDate) return false;
    return true;
  });

  // Score similarity against the subject (only when the subject has data).
  const subject = state.data;
  const hasSubject = (subject.improvements?.primary?.grossFloorArea || 0) > 0 || subject.property?.city;
  if (hasSubject) {
    const ranked = new Map(rankCompsBySimilarity(subject, rows).map((x) => [x.record, x.score]));
    rows = rows.map((r) => ({ ...r, __sim: ranked.get(r) ?? 0 }));
  } else {
    rows = rows.map((r) => ({ ...r, __sim: 0 }));
  }

  // Sort
  const dir = repoSortDir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const av = repoSortVal(a, repoSortKey);
    const bv = repoSortVal(b, repoSortKey);
    if (typeof av === 'string') return av.localeCompare(bv) * dir;
    return (av - bv) * dir;
  });
  rows = rows.slice(0, 100);

  if (rows.length === 0) {
    box.replaceChildren(el('div', { class: 'repo-empty' },
      repoRecords.length === 0
        ? 'No comps in the repository. Finalize an appraisal to archive a permanent comp, or import a CSV.'
        : 'No matches.'));
    return;
  }

  // Eight columns (land/clear height live in the comp form). Each fixed width is
  // the column's measured floor at the table's 12px font — the widest of its
  // header and its cell content, plus padding — so nothing ellipsizes. The
  // table's min-width (app.css) then reserves room for the address column, the
  // only flexible one. City is folded into Address: it is the widest column and
  // its information is already in the street address, so one location reads
  // better than two fragments.
  const COLS = [
    ['similarity', 'Sim', 45],
    ['apn', 'APN', 71],
    ['address', 'Address', null],
    ['saleDate', 'Date', 74],
    ['price', 'Price', 74],
    ['psf', '$/SF', 52],
    ['buildingArea', 'Bldg SF', 58],
    ['yearBuilt', 'Yr Bld', 52],
  ];

  const header = el('tr', {},
    ...COLS.map(([key, label, width]) => {
      const th = el('th', { class: `sortable ${repoSortKey === key ? 'sorted' : ''}`, onclick: () => toggleRepoSort(key) },
        label,
        el('span', { class: 'sort-ind' }, repoSortKey === key ? (repoSortDir === 'asc' ? '▲' : '▼') : '↕'),
      );
      if (width) th.style.width = `${width}px`;
      if (key === 'price' || key === 'psf' || key === 'buildingArea' || key === 'yearBuilt' || key === 'similarity') th.style.textAlign = 'right';
      return th;
    }),
    el('th', { class: 'repo-act', style: 'width:80px' }, ''),
  );

  // Fixed subject row — quick-glance reference for the subject's characteristics
  // while selecting comps. Always pinned above the comp rows (not filtered/sorted).
  const p = state.data.property;
  const imp = state.data.improvements.primary;
  const hasSubjectData = !!(p.apn || p.address || (imp.grossFloorArea || 0) > 0 || (p.salePrice || 0) > 0);
  const subjectPSF = (imp.grossFloorArea || 0) > 0 && (p.salePrice || 0) > 0 ? p.salePrice / imp.grossFloorArea : 0;
  const subjectPlace = [titleCase(p.address), normalizeCity(p.city)].filter(Boolean).join(', ');
  const subjectRow = hasSubjectData ? el('tr', { class: 'subject-row' },
    el('td', { class: 'sim' }, '—'),
    el('td', {}, p.apn || '—'),
    el('td', { title: subjectPlace || '' }, subjectPlace || '—'),
    // Transfers: the subject's transfer date (effective date, matching the
    // report's "Date of Transfer") + transfer price in the Date/Price cells.
    el('td', {}, (p.caseType || 'transfer') === 'transfer' && p.effectiveDate ? fmtDateMDY(p.effectiveDate) : '—'),
    el('td', { class: 'num' }, (p.salePrice || 0) > 0 ? fmtCurrency(p.salePrice) : '—'),
    el('td', { class: 'num' }, subjectPSF > 0 ? subjectPSF.toFixed(2) : '—'),
    el('td', { class: 'num' }, (imp.grossFloorArea || 0) > 0 ? fmtNumber(imp.grossFloorArea) : '—'),
    el('td', { class: 'num' }, (imp.yearBuilt || 0) > 0 ? String(imp.yearBuilt) : '—'),
    el('td', {}, el('span', { class: 'subject-badge' }, 'SUBJECT')),
  ) : null;

  // Separate selected comps from candidates so they stay pinned under the subject row.
  const selectedRows = [];
  const candidateRows = [];
  rows.forEach((r) => {
    if (selectedKeys.has(compKey(r.apn, r.saleDate))) {
      selectedRows.push(r);
    } else {
      candidateRows.push(r);
    }
  });
  // Order the pinned selected comps by their comp number (the comparables array
  // order), NOT by the filtered/sorted result order, so the pins read Comp 1,
  // Comp 2, Comp 3… top-to-bottom and the ▲▼ reorder controls map to real moves.
  const compNumByKey = new Map();
  state.data.sales.comparables.forEach((c, i) => {
    if (!c.parcel) return;
    compNumByKey.set(compKey(c.parcel, c.saleDate), i);
  });
  selectedRows.sort((a, b) => (compNumByKey.get(compKey(a.apn, a.saleDate)) ?? 1e9)
    - (compNumByKey.get(compKey(b.apn, b.saleDate)) ?? 1e9));

  // Reorder controls for a selected comp: ▲/▼ move it one comp number up/down
  // (swap with its neighbor). Disabled at the ends of the list. This is the only
  // reorder UI in the app — the Comps tab and the grid only pick the active comp.
  const reorderControls = (r) => {
    const idx = compNumByKey.get(compKey(r.apn, r.saleDate));
    if (idx == null) return el('span', { class: 'comp-order-none' }, '—');
    const last = state.data.sales.comparables.length - 1;
    return el('span', { class: 'comp-order' },
      el('button', {
        class: 'btn tiny comp-order-btn', title: 'Move up (swap with the previous comp)',
        disabled: idx === 0 ? '' : null,
        onclick: () => moveComp(idx, idx - 1),
      }, '▲'),
      el('span', { class: 'comp-order-num', title: `Comp ${idx + 1} of ${state.data.sales.comparables.length}` }, String(idx + 1)),
      el('button', {
        class: 'btn tiny comp-order-btn', title: 'Move down (swap with the next comp)',
        disabled: idx === last ? '' : null,
        onclick: () => moveComp(idx, idx + 1),
      }, '▼'),
    );
  };

  const place = (r) => [titleCase(r.address), normalizeCity(r.city)].filter(Boolean).join(', ');

  const makeRow = (r, isSelected) => el('tr', { class: isSelected ? 'selected' : '' },
    el('td', { class: 'sim' }, r.__sim > 0 ? `${Math.round(r.__sim)}%` : '—'),
    el('td', {}, r.apn || '—'),
    el('td', { title: place(r) || '' }, place(r) || '—'),
    el('td', {}, r.saleDate ? fmtDateMDY(r.saleDate) : '—'),
    el('td', { class: 'num', title: r.price > 0 ? fmtCurrency(r.price) : '' }, r.price > 0 ? fmtCurrency(r.price) : '—'),
    el('td', { class: 'num' }, repoPSF(r) > 0 ? repoPSF(r).toFixed(2) : '—'),
    el('td', { class: 'num' }, r.buildingArea > 0 ? fmtNumber(r.buildingArea) : '—'),
    el('td', { class: 'num' }, repoYearBuilt(r) > 0 ? String(repoYearBuilt(r)) : '—'),
    el('td', { class: 'repo-act' }, isSelected
      ? el('span', { class: 'comp-row-actions' },
          reorderControls(r),
          el('button', { class: 'btn tiny danger comp-remove', title: 'Remove this comp', onclick: () => removeRepoComp(r) }, '×'))
      : el('button', { class: 'btn tiny', title: 'Add as a comp', onclick: () => addRepoComp(r) }, '+ Add')),
  );

  // Pinned tbody: subject row + selected comps (always visible, not affected by sort/filter)
  const pinnedBody = el('tbody', { class: 'pinned' },
    subjectRow,
    ...selectedRows.map((r) => makeRow(r, true)),
  );

  // Scrollable tbody: candidate comps (sorted/filtered as usual)
  const candidateBody = el('tbody', {},
    ...candidateRows.map((r) => makeRow(r, false)),
  );

  box.replaceChildren(el('table', {}, el('thead', {}, header), pinnedBody, candidateBody));
}

function addRepoComp(r) {
  const comp = toComparableSale(r);
  state.data.sales.comparables = [...state.data.sales.comparables, comp];
  activeCompIdx = state.data.sales.comparables.length - 1;
  // Stay on the Sales tab (repository) so the appraiser can keep selecting
  // comps; the new comp is pinned in the repository table. Edit its details on
  // the Comps tab.
  formTab = 'sales';
  markDirty();
  renderForm();
  refreshComputed();
}

// Removes the one sale record, not every sale of the parcel — a parcel with two
// recorded sales must keep its other comp.
function removeRepoComp(r) {
  const s = state.data.sales;
  const key = compKey(r.apn, r.saleDate);
  const idx = s.comparables.findIndex((c) => compKey(c.parcel, c.saleDate) === key);
  s.comparables = s.comparables.filter((c) => compKey(c.parcel, c.saleDate) !== key);
  if (idx === activeCompIdx) activeCompIdx = Math.max(0, activeCompIdx - 1);
  else if (idx < activeCompIdx) activeCompIdx -= 1;
  markDirty();
  renderForm();
  refreshComputed();
}

// CSV import (machine-local only) + clear local comps.
async function onRepoCsvFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const { added, skipped } = importLocalComps(await file.text());
    toast(`Imported ${added} local comp${added === 1 ? '' : 's'}${skipped ? ` · ${skipped} skipped` : ''} (this machine only).`);
    loadRepo();
  } catch (err) {
    toast(`CSV import failed: ${err.message}`, true);
  }
}

function onClearLocalComps() {
  const n = getLocalComps().length;
  if (n === 0) { toast('No local comps to clear.'); return; }
  if (!confirm(`Remove ${n} CSV-imported local comp${n === 1 ? '' : 's'} from this machine? Permanent comps are not affected.`)) return;
  clearLocalComps();
  toast('Local comps cleared.');
  loadRepo();
}

// --- CoStar import -----------------------------------------------------------
// The appraiser exports comps from CoStar as a spreadsheet and uploads it here.
// The server hands back raw rows (Costar.cs); core.js maps the headers onto
// comp fields. Each row is then matched against the county parcel index and the
// two sources are shown side by side so the appraiser picks which one wins —
// per field, or wholesale.

// Find the county record for a CoStar row: APN is exact when present, otherwise
// fall back to an address search. Returns null when neither matches.
async function resolveParcelFor(rec) {
  const normAddr = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (rec.apn) {
    try {
      const p = await api.getParcelData(rec.apn);
      if (p) return { parcel: p, matchBy: 'apn' };
    } catch { /* not in the index — try the address */ }
  }
  if (rec.address) {
    try {
      const hits = await api.parcelSearch(rec.address);
      const list = Array.isArray(hits) ? hits : [];
      const want = normAddr(rec.address);
      // Prefer an exact street-number/street match; otherwise take the nearest
      // hit the index returned (it is address-ordered) and let the diff show it.
      const hit = list.find((h) => normAddr(h.address) === want) || list[0];
      if (hit) {
        const p = await api.getParcelData(hit.apn);
        if (p) return { parcel: p, matchBy: 'address' };
      }
    } catch { /* no county record — CoStar stands alone */ }
  }
  return { parcel: null, matchBy: 'none' };
}

// A blank numeric arrives as 0 (parseNum's empty value), which reads as a real
// zero on the sheet — show an em-dash instead, matching the diff's own notion
// of "blank".
function costarDisplay(field, v) {
  if (v === '' || v === null || v === undefined) return '—';
  if (field === 'price') return v ? fmtCurrency(v) : '—';
  if (field === 'buildingArea') return v ? fmtNumber(v) : '—';
  if (field === 'landArea') return v ? fmtAcresNum(v, 2) : '—';
  // parseNum turns a blank cell into 0, which would otherwise read as a real
  // zero-year-old building or a zero-foot ceiling.
  if (field === 'age' || field === 'clearHeight') return v ? String(v) : '—';
  return String(v);
}

// One row of the Field | CoStar | County | Source table.
function costarDiffRow(idx, f, choices, rerender) {
  const pick = choices.get(`${idx}|${f.field}`) || 'costar';
  const cls = f.conflict ? ' conflict' : (f.missing ? ' gap' : '');
  const radio = (src) => el('input', {
    type: 'radio',
    name: `costar-src-${idx}-${f.field}`,
    checked: pick === src,
    onchange: () => { choices.set(`${idx}|${f.field}`, src); rerender(); },
  }, src);
  return el('tr', { class: cls.trim() },
    el('td', { class: 'cf-label' }, f.label),
    el('td', { class: 'cf-costar' }, costarDisplay(f.field, f.costar)),
    el('td', { class: 'cf-county' }, f.costarOnly ? '' : costarDisplay(f.field, f.county)),
    el('td', { class: 'cf-src' }, f.costarOnly
      // No county value exists to choose, so the row is shown for confirmation
      // only — CoStar's value is used unconditionally.
      ? el('span', { class: 'cf-only' }, 'CoStar only')
      : [
          el('label', { class: 'cf-opt' }, radio('costar'), el('span', {}, 'CoStar')),
          el('label', { class: 'cf-opt' }, radio('county'), el('span', {}, 'County')),
        ]),
  );
}

// The review dialog: one card per imported comp, each with its own field table
// and the two wholesale shortcuts. `choices` lives outside the render so the
// appraiser's picks survive a re-render.
function openCostarReview(items) {
  const choices = new Map();
  const body = el('div', { class: 'overlay-body costar-body' });

  const renderBody = () => {
    body.replaceChildren(...items.map((item, idx) => {
      const head = el('div', { class: 'costar-comp-head' },
        el('div', { class: 'costar-comp-title' },
          el('strong', {}, item.rec.address || item.rec.apn || `Comp ${idx + 1}`),
          el('span', { class: 'costar-comp-sub' },
            [item.rec.city, item.rec.apn].filter(Boolean).join(' · ')),
        ),
        el('div', { class: 'costar-comp-match' }, matchBadge(item.matchBy)),
        el('div', { class: 'costar-comp-wholesale' },
          el('button', {
            class: 'btn tiny', type: 'button',
            onclick: () => { for (const f of item.fields) choices.set(`${idx}|${f.field}`, 'costar'); renderBody(); },
          }, 'Use all CoStar'),
          el('button', {
            class: 'btn tiny', type: 'button',
            onclick: () => { for (const f of item.fields) choices.set(`${idx}|${f.field}`, 'county'); renderBody(); },
          }, 'Use all County'),
        ),
      );
      if (!item.county) {
        return el('div', { class: 'costar-comp' }, head,
          el('div', { class: 'costar-comp-none' },
            'No county parcel record matched — the CoStar values are used as-is.'));
      }
      return el('div', { class: 'costar-comp' }, head,
        el('table', { class: 'costar-diff' },
          el('thead', {}, el('tr', {},
            el('th', {}, 'Field'), el('th', {}, 'CoStar'), el('th', {}, 'County'), el('th', {}, 'Source'))),
          el('tbody', {}, item.fields.map((f) => costarDiffRow(idx, f, choices, renderBody))),
        ),
      );
    }));
  };

  const cancel = el('button', { class: 'btn tiny' }, 'Cancel');
  const ok = el('button', { class: 'btn tiny' }, `Add ${items.length} comp${items.length === 1 ? '' : 's'}`);
  const panel = el('div', { class: 'overlay-panel costar-panel' }, [
    el('div', { class: 'overlay-head' }, el('h2', {}, 'Review CoStar Comps'),
      el('span', { class: 'costar-legend' },
        el('i', { class: 'lg conflict' }), 'disagrees',
        el('i', { class: 'lg gap' }), 'CoStar is blank')),
    body,
    el('div', { class: 'confirm-actions' }, [cancel, ok]),
  ]);
  const backdrop = el('div', { class: 'overlay-backdrop' }, panel);

  const done = (v) => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    if (v) commitCostarComps(items, choices);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
  cancel.onclick = () => done(false);
  ok.onclick = () => done(true);
  backdrop.onclick = (e) => { if (e.target === backdrop) done(false); };
  document.addEventListener('keydown', onKey);

  renderBody();
  document.body.append(backdrop);
  ok.focus();
}

function matchBadge(matchBy) {
  if (matchBy === 'apn') return el('span', { class: 'match-badge ok' }, 'matched by APN');
  if (matchBy === 'address') return el('span', { class: 'match-badge warn' }, 'matched by address');
  return el('span', { class: 'match-badge none' }, 'no county record');
}

// Apply the picks: build a ComparableSale per comp, add it to the grid, and
// mirror it into the machine-local comp store so it shows up on other appraisals
// here (same store the CSV import writes to).
function commitCostarComps(items, choices) {
  const added = [];
  items.forEach((item, idx) => {
    const rec = item.county
      ? resolveCostarSources(item.rec, item.county,
          Object.fromEntries([...choices].filter(([k]) => k.startsWith(`${idx}|`))
            .map(([k, v]) => [k.split('|')[1], v])))
      : { ...item.rec };
    added.push(rec);
    state.data.sales.comparables = [...state.data.sales.comparables, toComparableSale(rec)];
  });
  activeCompIdx = state.data.sales.comparables.length - 1;

  // Local mirror — dedup on APN + sale date, the same key the CSV import uses.
  const local = getLocalComps();
  const seen = new Set(local.map((r) => `${r.apn}|${r.saleDate}`));
  for (const rec of added) {
    const key = `${rec.apn}|${rec.saleDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    local.push(rec);
  }
  setLocalComps(local);

  formTab = 'sales';
  markDirty();
  renderForm();
  refreshComputed();
  loadRepo();
  toast(`Added ${added.length} CoStar comp${added.length === 1 ? '' : 's'} and saved ${local.length} local comp${local.length === 1 ? '' : 's'}.`);
}

async function onCostarFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  let res;
  try {
    res = await api.parseCostarFile(file);
  } catch (err) {
    toast(`CoStar import failed: ${err.message}`, true);
    return;
  }
  const { records, unmatchedHeaders } = parseCostarRows(res?.rows);
  if (records.length === 0) {
    toast('No comp rows found — the file had no recognizable APN or address column.', true);
    return;
  }
  if (unmatchedHeaders.length) {
    toast(`Read ${records.length} comp${records.length === 1 ? '' : 's'} · ${unmatchedHeaders.length} column${unmatchedHeaders.length === 1 ? '' : 's'} not recognized.`);
  }
  // Match each row against the county index before opening the dialog so the
  // diff is already populated.
  const items = [];
  for (const rec of records) {
    const { parcel, matchBy } = await resolveParcelFor(rec);
    items.push({ rec, matchBy, ...diffCostarVsParcel(rec, parcel) });
  }
  openCostarReview(items);
}

// comp editor (CompForm.tsx) — fields bind directly to the comp object
function compTextField(label, comp, key) {
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const input = el('input', { class: 'inp' });
  input.value = comp[key] ?? '';
  input.addEventListener('focus', () => input.select());
  input.addEventListener('input', () => compSet(comp, { [key]: input.value }));
  wrap.append(input);
  return wrap;
}
function compNumField(label, comp, key, opts = {}) {
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const box = el('div', { class: 'numwrap' });
  if (opts.prefix) box.append(el('span', { class: 'chip-pre' }, opts.prefix));
  const group = opts.group !== false;
  const input = el('input', { type: 'text', inputmode: 'decimal' });
  // Match numField: blank (not 0) for empty/default numeric fields; a real 0
  // the user types still reads back as 0 while editing.
  input.value = (Number.isFinite(comp[key]) && comp[key] !== 0)
    ? (group ? formatCommas(String(comp[key])) : String(comp[key]))
    : '';
  input.addEventListener('focus', () => input.select());
  bindCommaInput(input, (n) => compSet(comp, { [key]: n }), group);
  box.append(input);
  if (opts.suffix) box.append(el('span', { class: 'chip-post' }, opts.suffix));
  wrap.append(box);
  return wrap;
}
function compSelectField(label, comp, key, options) {
  const wrap = el('div', { class: 'field' }, el('label', {}, label));
  const sel = el('select', { class: 'inp' });
  sel.append(el('option', { value: '' }, 'Select…'));
  for (const o of options) {
    const opt = el('option', { value: o }, o);
    if (comp[key] === o) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => compSet(comp, { [key]: sel.value }));
  wrap.append(sel);
  return wrap;
}

// City field with location-hierarchy autopopulate: when the city changes,
// re-apply the default Location adjustment — but only if the appraiser hasn't
// overridden it (see locationAdjAfterCityChange). Re-applies on `change`
// (blur) so the form can re-render to reflect the new Location value without
// stealing focus mid-typing.
function compCityField(comp) {
  const wrap = el('div', { class: 'field' }, el('label', {}, 'City'));
  const input = el('input', { class: 'inp' });
  input.value = comp.city ?? '';
  // The city at the start of this editing session (before any keystrokes).
  let sessionStartCity = comp.city ?? '';
  input.addEventListener('focus', () => input.select());
  input.addEventListener('input', () => compSet(comp, { city: input.value }));
  input.addEventListener('change', () => {
    // compSet replaces the array entry with a new object, so re-fetch the live
    // comp by id before deciding whether to re-apply the location default.
    const live = state.data.sales.comparables.find((c) => c.id === comp.id);
    if (!live) return;
    const next = locationAdjAfterCityChange(state.data, live, sessionStartCity);
    sessionStartCity = live.city;
    if (next !== null && next !== live.adjLocation) {
      compSet(live, { adjLocation: next });
      renderForm(); // reflect the updated Location adjustment
    }
  });
  wrap.append(input);
  return wrap;
}

// --- Quality field (structural class + rating) --------------------------------
// The Quality field is a single string combining a BOE structural class letter
// (A/B/C/D/S) and a quality rating (1.0–4.0), e.g. "C2.0". Two selects edit the
// two halves; each change re-reads the current value, updates one half, and
// writes the combined string back.
function parseQuality(q) {
  const m = /^([A-Z])\s*([0-9]+(?:\.[0-9]+)?)?/.exec(String(q || '').trim());
  return m ? { cls: m[1], rating: m[2] || '' } : { cls: '', rating: '' };
}
// Build the class + rating <select> pair bound to a quality string via get/set.
function qualitySelects(get, set) {
  const { cls, rating } = parseQuality(get());
  const update = (part, value) => {
    const cur = parseQuality(get());
    if (part === 'cls') cur.cls = value; else cur.rating = value;
    set((cur.cls || '') + (cur.rating || ''));
  };
  const clsSel = el('select', { class: 'inp' });
  clsSel.append(el('option', { value: '' }, ''));
  for (const [c, desc] of QUALITY_CLASSES) {
    const opt = el('option', { value: c }, `${c} — ${desc}`);
    if (cls === c) opt.selected = true;
    clsSel.append(opt);
  }
  if (cls && !QUALITY_CLASSES.some(([c]) => c === cls)) {
    const opt = el('option', { value: cls }, cls);
    opt.selected = true;
    clsSel.append(opt);
  }
  clsSel.addEventListener('change', () => update('cls', clsSel.value));

  const ratSel = el('select', { class: 'inp' });
  ratSel.append(el('option', { value: '' }, ''));
  for (const r of QUALITY_RATINGS) {
    const opt = el('option', { value: r }, r);
    if (rating === r) opt.selected = true;
    ratSel.append(opt);
  }
  if (rating && !QUALITY_RATINGS.includes(rating)) {
    const opt = el('option', { value: rating }, rating);
    opt.selected = true;
    ratSel.append(opt);
  }
  ratSel.addEventListener('change', () => update('rating', ratSel.value));

  return [clsSel, ratSel];
}
// Comp form: two labeled fields (Quality Class + Quality) for one comp.
function compQualityFields(comp) {
  const [clsSel, ratSel] = qualitySelects(
    // compSet replaces the array entry with a new object, so read the live
    // quality by id (same pattern as compCityField) — otherwise editing the
    // class then the rating (or vice versa) clobbers the first edit.
    () => {
      const live = state.data.sales.comparables.find((c) => c.id === comp.id);
      return live ? live.quality : comp.quality;
    },
    (v) => compSet(comp, { quality: v }),
  );
  return [
    el('div', { class: 'field' }, el('label', {}, 'Quality Class'), clsSel),
    el('div', { class: 'field' }, el('label', {}, 'Quality'), ratSel),
  ];
}
// Subject dense grid: two cells (Quality Class + Quality) bound to the parcel's
// improvements.primary.quality (respects bindRoot for portfolio per-parcel views).
function subjectQualityCells() {
  const [parent, key] = resolvePath('improvements.primary.quality');
  const [clsSel, ratSel] = qualitySelects(
    () => parent[key],
    (v) => { parent[key] = v; markDirty(); refreshComputed(); },
  );
  return [
    dgCell('Quality Class', clsSel),
    dgCell('Quality', ratSel),
  ];
}

// Multi-photo panel for a comparable. Manages comp.photos (a list of
// { source: "gis" } | { source: "upload", file }) keyed by the comp's own APN.
// Supports the GIS satellite, uploading (multi-select), and drag & drop; each
// photo can be removed individually. (Paste is handled globally for the subject.)
function compPhotosPanel(comp) {
  const apn = String(comp.parcel || '').trim();
  if (!Array.isArray(comp.photos)) comp.photos = [];

  const wrap = el('div', { class: 'img-panel' });
  const grid = el('div', { class: 'img-panel-grid' });
  const modeBtns = el('div', { class: 'img-panel-modes' });

  const reRender = () => {
    grid.replaceChildren();
    comp.photos.forEach((ph, i) => {
      const url = resolveCompPhotoUrl(comp, ph);
      const cell = el('div', { class: 'img-thumb' });
      cell.append(url
        ? photoImg(url, `Comp photo ${i + 1}`)
        : el('div', { class: 'img-thumb-ph' }, ph.source === 'gis' ? 'GIS Map' : 'Photo'));
      const rm = el('button', { class: 'btn tiny danger img-thumb-rm' }, 'Remove');
      rm.onclick = () => { comp.photos.splice(i, 1); markDirty(); refreshComputed(); reRender(); };
      cell.append(rm);
      grid.append(cell);
    });
    const add = el('div', { class: 'img-thumb img-thumb-add' },
      el('div', { class: 'img-thumb-add-inner' },
        el('div', { class: 'img-thumb-add-plus' }, '+'),
        el('div', { class: 'img-thumb-add-label' }, 'Add photo'),
      ),
    );
    add.onclick = () => fileInput.click();
    grid.append(add);
  };

  const addPhoto = (photo) => {
    comp.photos.push(photo);
    markDirty(); refreshComputed(); reRender();
  };

  const uploadFile = (f) => {
    if (!f || !f.type || !f.type.startsWith('image/')) return;
    if (!apn) { toast('Set a parcel # first', true); return; }
    readPendingPhoto(f, (photo) => addPhoto(photo));
  };

  const gisBtn = el('button', { class: 'btn tiny img-mode-btn' }, '📍 Add Parcel Map');
  gisBtn.onclick = () => {
    if (!apn) { toast('Set a parcel # first', true); return; }
    if (comp.photos.some((ph) => ph.source === 'gis')) { toast('Parcel map already added', true); return; }
    addPhoto({ source: 'gis' });
  };

  const fileInput = el('input', { type: 'file', accept: 'image/*', multiple: true });
  fileInput.style.display = 'none';
  const uploadBtn = el('button', { class: 'btn tiny img-mode-btn' }, '📤 Upload');
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    for (const f of fileInput.files) uploadFile(f);
    fileInput.value = '';
  };

  // Drag & drop onto the panel (OS files + images dragged from a browser tab).
  bindPhotoDrop(wrap, (files) => { for (const f of files) uploadFile(f); });

  // One-click clipboard paste (shared helper; wired to this comp's uploadFile,
  // which adds the pasted image to comp.photos). Uses the default "📋 Clipboard"
  // label so the comp tabs match the Subject tab's button.
  const pasteBtn = clipboardPasteBtn(uploadFile);

  // Add a Google Static Map image of the comp's address + city (shared helper;
  // tagged source 'map' so it stays with the report and is never uploaded).
  const mapBtn = googleMapBtn(() => comp.address, () => comp.city, addPhoto, '🌐 Add Google Map');

  // Reuse an image already saved to this comp's parcel (attached from the parcel
  // page, or written there by an earlier finalize) instead of uploading a copy.
  const parcelBtn = parcelPhotosBtn(
    () => apn,
    (name) => comp.photos.some((ph) => ph.source === 'upload' && ph.file === name),
    addPhoto,
  );

  // The Google Images search button lives in the comp form head (next to View
  // Parcel), not in this photo-mode row — see compForm().
  modeBtns.append(pasteBtn, uploadBtn, parcelBtn, gisBtn, mapBtn);
  wrap.append(
    el('div', { class: 'img-panel-head' }, el('span', { class: 'img-panel-title' }, 'Comparable Photos'), modeBtns),
    grid,
    fileInput,
  );
  reRender();
  return wrap;
}

function compForm(comp, compIndex) {
  return el('div', { class: 'comp-form' },
    el('div', { class: 'comp-form-head' },
      el('h3', {}, `Comparable #${compIndex + 1}`),
      el('div', { style: 'display:flex; gap:6px; align-items:center' },
        el('button', {
          class: 'cs-apn-chip-view', type: 'button',
          title: 'View the county parcel page for this comparable',
          onclick: () => window.dispatchEvent(new CustomEvent('appraisal:view-parcel', { detail: { apn: comp.parcel } })),
        }, '📍 View Parcel'),
        googleImagesBtn(() => comp.address, () => comp.city),
        el('button', { class: 'btn tiny danger', onclick: () => removeComp(comp.id) }, 'Remove'),
      ),
    ),
    compPhotosPanel(comp),
    section('Identification', null, null,
      el('div', { class: 'field-grid c2' },
        compTextField('Parcel #', comp, 'parcel'),
        compCityField(comp),
        el('div', { style: 'grid-column: span 2' }, compTextField('Address', comp, 'address')),
        el('div', { class: 'field' }, el('label', {}, 'Sale Date'),
          (() => {
            const input = el('input', { class: 'inp', type: 'text', placeholder: 'MM/DD/YYYY' });
            input.value = comp.saleDate ? fmtDateMDY(comp.saleDate) : '';
            input.addEventListener('input', () => {
              const iso = parseRepoDate(input.value);
              compSet(comp, { saleDate: iso });
            });
            return input;
          })()),
        compNumField('Price ($)', comp, 'price', { prefix: '$' }),
      ),
    ),
    section('Characteristics', null, null,
      el('div', { class: 'field-grid c3' },
        compNumField('Age (yrs)', comp, 'age'),
        ...compQualityFields(comp),
        compSelectField('Condition', comp, 'condition', COMP_CONDITION),
        compNumField('Land (Acres)', comp, 'landArea'),
        compNumField('Bldg Area (SF)', comp, 'buildingArea'),
        compNumField('Clear Height (ft)', comp, 'clearHeight'),
        compTextField('Zoning', comp, 'zoning'),
        compTextField('Property Type', comp, 'propertyType'),
      ),
    ),
    section('Adjustments (%)', 'Positive = comp superior to subject', null,
      el('div', { class: 'field-grid c3' },
        ADJ_FIELDS.map(([key, label]) => compNumField(label, comp, key, { suffix: '%' })),
      ),
    ),
  );
}

// Sales tab (SalesTab.tsx)
function salesTab() {
  const d = state.data;
  const s = d.sales;

  // Section heading + toolbar + repository panel
  const repo = section('Sales Comparison', null, null,
    el('div', { class: 'repo-panel', style: 'border:0' },
      el('div', { class: 'repo-filters' },
        el('div', { class: 'repo-filter repo-filter-search' },
          el('label', {}, 'Search'),
          el('input', {
            placeholder: 'APN or address…',
            value: repoQuery,
            oninput: (e) => { repoQuery = e.target.value; renderRepoResults(); },
          }),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'City'),
          (() => {
            repoCitySelect = repoFilterSelect('repo-city-select', repoCityOptions, () => repoCity, (v) => { repoCity = v; renderRepoResults(); });
            return repoCitySelect.wrap;
          })(),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'Type'),
          (() => {
            // Display the effective type (explicit selection, else the
            // subject's type — the same fallback the filter itself applies).
            repoTypeSelect = repoFilterSelect('repo-type-select', repoTypeOptions,
              () => repoType || (state.data.improvements?.primary?.type || '').trim(),
              (v) => { repoType = v; renderRepoResults(); });
            return repoTypeSelect.wrap;
          })(),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'Min $/SF'),
          el('input', { type: 'number', value: repoMinPSF, placeholder: '0', oninput: (e) => { repoMinPSF = e.target.value; renderRepoResults(); } }),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'Max $/SF'),
          el('input', { type: 'number', value: repoMaxPSF, placeholder: '∞', oninput: (e) => { repoMaxPSF = e.target.value; renderRepoResults(); } }),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'From'),
          el('input', { type: 'date', placeholder: 'Date', value: repoMinDate, oninput: (e) => { repoMinDate = e.target.value; renderRepoResults(); } }),
        ),
        el('div', { class: 'repo-filter' },
          el('label', {}, 'To'),
          el('input', { type: 'date', placeholder: 'Date', value: repoMaxDate, oninput: (e) => { repoMaxDate = e.target.value; renderRepoResults(); } }),
        ),
      ),
      el('div', { class: 'repo-actions' },
        el('button', { class: 'btn sm', onclick: () => {
          const comp = newComp();
          s.comparables = [...s.comparables, comp];
          activeCompIdx = s.comparables.length - 1;
          // Manual entry means the appraiser is about to type — land on the
          // Comps tab where the new comp's data-entry form lives.
          formTab = 'comps';
          markDirty();
          renderForm();
          refreshComputed();
        } }, '+ Manual Comp'),
        el('button', { class: 'btn sm', title: 'Import comps from a CoStar spreadsheet export — each comp is checked against the county parcel record', onclick: () => document.getElementById('repo-costar-input')?.click() }, '⬆ CoStar Comp'),
        el('button', { class: 'btn sm', title: 'Import comps from a CSV file (stored on this machine only)', onclick: () => document.getElementById('repo-csv-input')?.click() }, '⬆ Import CSV'),
        el('button', { class: 'btn sm dark-ghost', title: 'Remove CSV-imported comps from this machine', onclick: onClearLocalComps }, 'Clear Local'),
        el('button', { class: 'btn sm dark-ghost', title: 'Reload comps from the repository', onclick: () => { loadRepo(); } }, '⟳ Reload'),
        el('input', { type: 'file', accept: '.csv,text/csv', id: 'repo-csv-input', style: 'display:none', onchange: onRepoCsvFile }),
        el('input', { type: 'file', accept: '.xlsx,.csv', id: 'repo-costar-input', style: 'display:none', onchange: onCostarFile }),
      ),
      el('div', { class: 'repo-results', id: 'repo-results' }),
    ),
  );

  // --- Editable sales-comparison grid (Excel-style data entry) --------------
  // Mirrors the report's sales comparison grid (report.js salesSheet): rows are
  // attributes, columns are Subject | Comp 1 | Comp 2 | …. The Comp cells are
  // editable inputs so coworkers can type adjustments directly into the grid the
  // way they would in Excel; the Subject column and the computed rows
  // (unadjusted / adjusted $/SF, net) are read-only. Edits commit through
  // compSet() and the PDF preview mirrors the same state.data automatically.
  const grid = section('Sales Comparison Grid', 'Edit cells directly — the report mirrors this grid', null,
    buildSalesGrid());

  const remarks = section('Sales Remarks', null, null, areaField('', 'sales.remarks', 3));

  // Final sales-approach value. The appraiser has whichever one they worked
  // out — a total $ or a rate — so both are offered and linkSalesValue() keeps
  // the pair consistent off the subject's basis area. Clearing either clears
  // both, which hands the value back to the computed correlated rate.
  const finalValueSection = section('Final Sales Approach Value',
    'Enter a total $ or a $/SF — the other fills in from the subject area. Clear both to use the computed correlated rate.',
    null,
    finalValuePair(),
  );

  return [repo, grid, finalValueSection, remarks];
}

// --- Comps tab: per-comp detail forms (Comp 1/2/3 sub-tabs) --------------------
// Split out of the Sales tab so the left pane stays short: Sales holds the comp
// selection surface (repository + grid + final value + remarks); this tab holds
// the individual comps' data-entry forms. A sub-tab click surgically swaps only
// #comp-panel in place (a full renderForm() would rebuild the tab bar and jump
// the preview scroll), then scrolls the preview to that comp's detail page.
function compsTab() {
  const buildCompSubtabs = () => {
    const cs = state.data.sales;
    if (cs.comparables.length === 0) {
      return el('p', { id: 'comp-panel', style: 'font-size:11px;color:#94a3b8' },
        'No comparables. Search an APN on the Sales tab to auto-populate, or add one manually.');
    }
    const activeComp = cs.comparables[activeCompIdx] || cs.comparables[0];
    return el('div', { id: 'comp-panel' },
      el('div', { class: 'comp-subtabs' },
        cs.comparables.map((comp, i) => el('button', {
          class: i === activeCompIdx ? 'active' : '',
          onclick: () => {
            activeCompIdx = i;
            // Swap only this panel in place (tab bar untouched), then scroll the
            // preview to this comp's detail page.
            const host = document.getElementById('comp-panel');
            if (host) host.replaceWith(buildCompSubtabs());
            scrollToSection(`comp-${i}`);
          },
        }, `Comp ${i + 1}${comp.parcel ? ` · ${comp.parcel}` : ''}`)),
      ),
      el('div', {}, compForm(activeComp, activeCompIdx)),
    );
  };
  return [
    section('Comparable Details',
      'Comp 1 / 2 / 3 — pick a tab to edit that comparable\'s data-entry form.',
      null, buildCompSubtabs()),
  ];
}

// --- Editable sales-comparison grid (data-entry view) -------------------------
// A faithful duplicate of the report's sales comparison grid (report.js
// salesSheet): same rows, same columns (Subject | Comp 1 | Comp 2 | …), same
// classes (.sales-grid), so it looks identical to the PDF. The only difference
// is that the comp cells are editable inputs — coworkers can type adjustments
// directly, Excel-style. The Subject column and the derived rows (unadjusted /
// adjusted $/SF, land-to-bldg ratio, net) are read-only and recompute from
// state.data. Edits commit through compSet(), so the PDF preview mirrors the
// same state automatically.
// Building-related adjustments dropped from the grid (and the net total) when
// the subject is vacant land — mirrors report.js BUILDING_ADJ.
const BUILDING_ADJ = new Set(['adjBuildingSize', 'adjAge', 'adjQuality', 'adjCondition', 'adjLandBldgRatio']);

// Year Built mirrors report.js salesSheet: prefer the comp's stored year, else
// derive it from the comp's age (current year − age). Returns 0 when neither is
// available (the cell then renders blank, matching the report's '—').
const compYearBuilt = (c) => {
  const yb = Number(c.yearBuilt) || 0;
  if (yb > 0) return yb;
  const age = Number(c.age) || 0;
  return age > 0 ? new Date().getFullYear() - age : 0;
};
// Strip currency symbols / thousands separators and parse to a number (0 on
// garbage), so a "$12,607,000" cell round-trips back to 12607000.
const parseMoney = (raw) => {
  const n = Number(String(raw).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
// The display string for an editable grid cell. Mirrors the report's cell text
// (report.js salesSheet) so the grid and the PDF read identically: price via
// fmtCurrency, building area via fmtNumber, year built derived, APN dashed, and
// address/city capitalized. Used both when the grid is built and by
// refreshSalesGridDerived's input sync, so the two never drift.
//
// Capitalizing here means an edit stores the capitalized form. That is safe
// because the report title-cases on render regardless of the stored case — the
// grid and the PDF print the same string either way, so what you see is what
// gets saved.
const gridInputValue = (c, field) => {
  if (field === 'yearBuilt') { const yb = compYearBuilt(c); return yb > 0 ? String(yb) : ''; }
  if (field === 'price') { const v = Number(c.price) || 0; return v > 0 ? fmtCurrency(v) : ''; }
  if (field === 'buildingArea') { const v = Number(c.buildingArea) || 0; return v > 0 ? fmtNumber(v) : ''; }
  if (field === 'parcel') return formatApn(c.parcel);
  if (field === 'address') return titleCase(c.address);
  if (field === 'city') return normalizeCity(c.city);
  const v = c[field];
  return v == null ? '' : String(v);
};

// "Recalc" button for one autopopulated adjustment, rendered inline beside that
// adjustment's row label in the COMPARABILITY ADJUSTMENTS section. Driven by
// AUTOPOPULATE so a future autopopulated adjustment is a single line in core.js
// and its button appears here automatically — no grid rework (the contract
// documented at core.js AUTOPOPULATE). Clicking recomputes that adjustment for
// every comparable and commits through compSet(); compSet() → refreshComputed()
// → refreshSalesGridDerivedLive() then updates the grid inputs, the derived
// cells, and the PDF preview in place (the grid is built once per render).
function recalcButton(key) {
  const entry = AUTOPOPULATE[key];
  return el('button', {
    class: 'btn tiny sg-recalc-btn',
    title: `Recalculate ${entry.label} adjustments for all comps`,
    onclick: () => {
      // Re-read the live comparables each click (compSet reassigns the array).
      const comps = state.data.sales.comparables;
      comps.forEach((c) => compSet(c, { [key]: entry.compute(state.data, c) }));
      toast(`Recalculated ${entry.label} for ${comps.length} comp${comps.length === 1 ? '' : 's'}.`);
    },
  }, 'Recalc');
}

function buildSalesGrid() {
  const d = state.data;
  const p = d.property;
  const imp = d.improvements.primary;
  const land = d.land;
  const comps = d.sales.comparables;
  // Vacant land: the subject has no building, so the grid drops building
  // characteristics and prices on land area (mirrors report.js salesSheet).
  const isVacant = /vacant/i.test(imp.type || '');

  // Subject column values (read-only), mirroring report.js salesSheet.
  const subjectSF = imp.grossFloorArea || 0;
  const subjectSiteSqFt = land.siteAreaSqFt || 0;
  const subjectAcres = subjectSiteSqFt / 43560;
  const subjectRatio = subjectSF > 0 ? subjectSiteSqFt / subjectSF : 0;
  const subjectAge = imp.yearBuilt ? String(new Date().getFullYear() - imp.yearBuilt) : '—';
  const isTransfer = (p.caseType || 'transfer') === 'transfer';

  const wrap = el('div', { class: 'sales-grid-wrap sg-edit' });
  const table = el('table', { class: 'sales-grid' });
  wrap.appendChild(table);
  table.appendChild(el('thead', {}, el('tr', {},
    el('th', {}, 'Description'),
    el('th', {}, 'Subject'),
    ...comps.map((c, i) => el('th', {}, `Comp ${i + 1}`)),
  )));
  const tbody = el('tbody');
  table.appendChild(tbody);

  // Editable comp cell. Commits through compSet on change (blur / Enter).
  // Three kinds of control, chosen by what the field holds:
  //   • Transfer Date → <input type="date">, so it always yields an ISO
  //     yyyy-MM-dd string and gets the browser's calendar picker.
  //   • Year Built / Age / Land Area → <input type="number"> (step="any").
  //   • everything else → an auto-growing <textarea>. A street address or a
  //     property type is longer than the column, and an <input> cannot wrap —
  //     it just clips. A textarea with `field-sizing: content` (app.css) wraps
  //     and grows to fit, matching the read-only cells' own wrapping.
  const editCell = (comp, i, field, num) => {
    const isDate = field === 'saleDate';
    const isPrice = field === 'price';
    const isArea = field === 'buildingArea';
    // Formatted values hold "$" and ",", so price and building area cannot be
    // type="number"; yearBuilt's display value is derived by gridInputValue().
    const isNumber = num && !isPrice && !isArea;
    const input = isDate || isNumber
      ? el('input', {
          class: 'sg-cell' + (num ? ' sg-num' : ''),
          'data-comp': String(i), 'data-field': field,
          type: isDate ? 'date' : 'number',
          ...(isNumber ? { step: 'any' } : {}),
        })
      : el('textarea', {
          class: 'sg-cell sg-wrap', rows: '1',
          'data-comp': String(i), 'data-field': field,
        });
    input.value = gridInputValue(comp, field);
    // app.css hides the date input's calendar indicator so the year fits in the
    // column; that also removes the only thing that opened the picker, so open
    // it from the click instead.
    if (isDate) input.addEventListener('click', () => input.showPicker?.());
    input.addEventListener('change', () => {
      const raw = String(input.value).trim();
      // Date inputs already hold ISO (or ''), so store verbatim.
      if (isDate) { compSet(comp, { [field]: raw }); return; }
      if (isPrice || isArea) { compSet(comp, { [field]: parseMoney(raw) }); return; }
      // The cell displays a dashed APN; store the bare digits so the stored
      // value stays comparable with the parcel index and the other comp stores.
      if (field === 'parcel') { compSet(comp, { parcel: raw.replace(/[^0-9]/g, '') }); return; }
      compSet(comp, { [field]: num ? (raw === '' ? 0 : Number(raw)) : raw });
    });
    // sg-edit-cell zeroes the td padding so the control's own padding (4px 10px)
    // keeps its text aligned with the read-only .sales-grid cells.
    return el('td', { class: 'sg-edit-cell' }, input);
  };

  // Read-only derived cell. Patched in place by refreshSalesGridDerived.
  const derivedCell = (key) => el('td', { 'data-derived': key }, '—');

  // Row builder mirroring report.js salesSheet row(): section rows span the
  // full width; data rows get zebra striping + optional bold emphasis.
  let rowNum = 0;
  const row = (label, subject, cells, opts = {}) => {
    if (opts.section) {
      return el('tr', { class: 'section-row' }, el('td', { colspan: 2 + comps.length }, label));
    }
    const cls = [rowNum++ % 2 === 1 ? 'stripe' : '', opts.bold ? 'bold-row' : ''].filter(Boolean).join(' ');
    const labelCell = el('td', { class: 'row-label' }, label);
    // Inline extra (e.g. a per-field "Recalc" button) sits beside the label.
    if (opts.labelExtra) labelCell.appendChild(opts.labelExtra);
    return el('tr', { class: cls },
      labelCell,
      el('td', { class: opts.subjectClass || 'subject' }, subject ?? '—'),
      ...cells,
    );
  };

  const bodyRows = [
    row('Parcel #', formatApn(p.apn), comps.map((c, i) => editCell(c, i, 'parcel'))),
    row('Property Type', imp.type, comps.map((c, i) => editCell(c, i, 'propertyType'))),
    row('Location', p.address ? titleCase(p.address) : undefined, comps.map((c, i) => editCell(c, i, 'address'))),
    row('City', normalizeCity(p.city), comps.map((c, i) => editCell(c, i, 'city'))),
  ];
  if (!isVacant) {
    bodyRows.push(
      row('Year Built', (imp.yearBuilt || 0) > 0 ? String(imp.yearBuilt) : '—', comps.map((c, i) => editCell(c, i, 'yearBuilt', true))),
      row('Age', subjectAge, comps.map((c, i) => editCell(c, i, 'age', true))),
      row('Quality', imp.quality, comps.map((c, i) => editCell(c, i, 'quality'))),
      row('Condition', imp.condition, comps.map((c, i) => editCell(c, i, 'condition'))),
    );
  }
  bodyRows.push(
    row('Land Area (Acres)', subjectAcres > 0 ? subjectAcres.toFixed(2) : '—', comps.map((c, i) => editCell(c, i, 'landArea', true))),
  );
  if (!isVacant) {
    bodyRows.push(
      row('Building Area (SF)', subjectSF > 0 ? fmtNumber(subjectSF) : '—', comps.map((c, i) => editCell(c, i, 'buildingArea', true))),
      row('Land to Bldg. Ratio', subjectRatio > 0 ? subjectRatio.toFixed(2) : '—', comps.map((c, i) => derivedCell(`ratio-${i}`))),
    );
  }
  bodyRows.push(
    // mm/dd/yyyy, matching the date inputs in the comp columns and the report's
    // own sales grid — the subject cell should not read differently from them.
    row('Transfer Date', isTransfer && p.effectiveDate ? fmtDateMDY(p.effectiveDate) : '', comps.map((c, i) => editCell(c, i, 'saleDate'))),
    row('Cash Eq. Sale Price', '', comps.map((c, i) => editCell(c, i, 'price', true))),
    row('UNADJUSTED VALUE INDICATORS', null, [], { section: true }),
  );
  if (isVacant) {
    bodyRows.push(
      row('Unadjusted $/Land SF', '', comps.map((c, i) => derivedCell(`unadjlsf-${i}`))),
      row('Unadjusted $/Land Acre', '', comps.map((c, i) => derivedCell(`unadjlac-${i}`))),
    );
  } else {
    bodyRows.push(
      row('Unadjusted Price / SF', '', comps.map((c, i) => derivedCell(`unadjpsf-${i}`))),
    );
  }
  bodyRows.push(
    row('Market Conditions', '', comps.map((c, i) => editCell(c, i, 'adjMarketConditions', true))),
    row('Condition of Sale', '', comps.map((c, i) => editCell(c, i, 'adjConditionOfSale', true))),
  );
  if (isVacant) {
    bodyRows.push(
      row('Adjusted $/Land SF', '', comps.map((c, i) => derivedCell(`adjlsf-${i}`))),
      row('Adjusted $/Land Acre', '', comps.map((c, i) => derivedCell(`adjlac-${i}`))),
    );
  } else {
    bodyRows.push(
      row('Adjusted Price / SF', '', comps.map((c, i) => derivedCell(`adjpsf-${i}`))),
    );
  }
  // Building-related adjustments are dropped for vacant land (no building to
  // compare). Market Conditions / Condition of Sale are shown above, so the
  // grid lists the first ten adjustment fields (mirrors report.js).
  const adjRows = ADJ_FIELDS.slice(0, 10)
    .filter(([f]) => !isVacant || !BUILDING_ADJ.has(f))
    .map(([f, label]) => row(label, '', comps.map((c, i) => editCell(c, i, f, true)),
      // Auto-populated adjustments get an inline "Recalc" button beside the label.
      AUTOPOPULATE[f] ? { labelExtra: recalcButton(f) } : {}));
  bodyRows.push(
    row('COMPARABILITY ADJUSTMENTS (%)', null, [], { section: true }),
    ...adjRows,
    row('NET ADJUSTMENTS', '', comps.map((c, i) => derivedCell(`net-${i}`)), { bold: true }),
    row('FINAL', null, [], { section: true }),
  );
  // Editable subject final value (FINAL row Subject cell). Routes through
  // linkSalesValue so the rate typed here also rewrites the linked total on the
  // Sales tab, keeping all three entry points (total, rate, grid cell) in step.
  // Blank / 0 falls back to the computed correlated $/SF.
  const subjectFinalInput = el('input', {
    class: 'sg-cell sg-subject-final',
    'data-subject-final': '1',
    type: 'number',
    step: 'any',
    'aria-label': 'Subject final value indicator',
  });
  const initFinal = Number(state.data.sales.subjectFinalValue) || 0;
  subjectFinalInput.value = initFinal > 0 ? String(initFinal) : '';
  subjectFinalInput.addEventListener('change', () => {
    const raw = String(subjectFinalInput.value).trim();
    const { total, rate } = linkSalesValue('rate', raw === '' ? 0 : Number(raw), salesBasisArea(state.data));
    state.data.sales.subjectFinalValue = rate;
    state.data.sales.finalValue = total;
    markDirty();
    refreshComputed();
  });
  if (isVacant) {
    bodyRows.push(
      row('Adj. $/Land SF', subjectFinalInput, comps.map((c, i) => derivedCell(`adjlsf2-${i}`)),
        { bold: true, subjectClass: 'subject sg-edit-cell' }),
      row('Adj. $/Land Acre', '', comps.map((c, i) => derivedCell(`adjlac2-${i}`)), { bold: true }),
    );
  } else {
    bodyRows.push(
      row('Adj. Price / SF', subjectFinalInput, comps.map((c, i) => derivedCell(`adjpsf2-${i}`)),
        { bold: true, subjectClass: 'subject sg-edit-cell' }),
    );
  }
  tbody.append(...bodyRows);

  // Populate the derived cells from current state, then keep them in sync on
  // future edits (compSet does not re-render the form, so we patch in place).
  refreshSalesGridDerived(wrap);
  return wrap;
}

// Recompute the derived grid cells from state.data and write them into the
// matching [data-derived] cells. Also syncs the editable input values so edits
// made in the left-side comp form show up in the grid. Called once at build
// time and again on every comp edit so the grid stays live without a full
// re-render (compSet does not re-render the form). Formulas mirror report.js
// salesSheet exactly.
function refreshSalesGridDerived(wrap) {
  const comps = state.data.sales.comparables;
  const imp = state.data.improvements.primary;
  const isVacant = /vacant/i.test(imp.type || '');
  // Same percent formatting as the report grid (negative values get a '-').
  const pct = (v) => (v !== 0 ? `${v > 0 ? '' : '-'}${Math.abs(v)}%` : '');
  const set = (key, text) => {
    const cell = wrap.querySelector(`[data-derived="${key}"]`);
    if (cell) cell.textContent = text;
  };
  comps.forEach((c, i) => {
    const price = Number(c.price) || 0;
    const area = Number(c.buildingArea) || 0;
    const landArea = Number(c.landArea) || 0;
    const unadjSF = area > 0 ? price / area : 0;
    const net = ADJ_FIELDS
      .filter(([f]) => !isVacant || !BUILDING_ADJ.has(f))
      .reduce((sum, [f]) => sum + (Number(c[f]) || 0), 0);
    const adjSF = unadjSF * (1 + net / 100);
    const ratio = area > 0 ? landArea * 43560 / area : 0;
    const landSF = landArea * 43560;
    const unadjLandSF = landSF > 0 ? price / landSF : 0;
    const unadjLandAcre = landArea > 0 ? price / landArea : 0;
    const adjLandSF = unadjLandSF * (1 + net / 100);
    const adjLandAcre = unadjLandAcre * (1 + net / 100);

    if (isVacant) {
      set(`unadjlsf-${i}`, unadjLandSF > 0 ? unadjLandSF.toFixed(2) : '—');
      set(`unadjlac-${i}`, unadjLandAcre > 0 ? unadjLandAcre.toFixed(2) : '—');
      set(`adjlsf-${i}`, adjLandSF > 0 ? adjLandSF.toFixed(2) : '—');
      set(`adjlac-${i}`, adjLandAcre > 0 ? adjLandAcre.toFixed(2) : '—');
      set(`adjlsf2-${i}`, adjLandSF > 0 ? adjLandSF.toFixed(2) : '—');
      set(`adjlac2-${i}`, adjLandAcre > 0 ? adjLandAcre.toFixed(2) : '—');
    } else {
      set(`ratio-${i}`, ratio > 0 ? ratio.toFixed(2) : '—');
      set(`unadjpsf-${i}`, unadjSF > 0 ? unadjSF.toFixed(2) : '—');
      set(`adjpsf-${i}`, adjSF > 0 ? adjSF.toFixed(2) : '—');
      set(`adjpsf2-${i}`, adjSF > 0 ? adjSF.toFixed(2) : '—');
    }
    set(`net-${i}`, net !== 0 ? pct(net) : '0%');
  });
  // Sync editable control values from state (so edits made in the left-side comp
  // form show up in the grid). Skip the focused control so we don't stomp on
  // what the user is currently typing. Text cells are textareas (they wrap),
  // the rest are inputs, so the selector has to cover both.
  wrap.querySelectorAll('input[data-comp][data-field], textarea[data-comp][data-field]').forEach((input) => {
    if (input === document.activeElement) return;
    const c = comps[Number(input.getAttribute('data-comp'))];
    if (!c) return;
    // Same display logic as build time (formatted price/area, derived year), so
    // editing age re-derives Year Built and edits re-render price/area cleanly.
    input.value = gridInputValue(c, input.getAttribute('data-field'));
  });
  // Sync the editable subject final-value input (skip if focused).
  const subjInput = wrap.querySelector('input[data-subject-final]');
  if (subjInput && subjInput !== document.activeElement) {
    const v = Number(state.data.sales.subjectFinalValue) || 0;
    subjInput.value = v > 0 ? String(v) : '';
  }
}

// --- Income tab (IncomeTab.tsx) ------------------------------------------------

function incomeTab() {
  const d = state.data;
  const i = d.income;
  const RENT_TYPES = ['NNN', 'MG', 'FSG'];
  const seg = el('div', { class: 'rent-seg' },
    RENT_TYPES.map((rt) => el('button', {
      class: (i.rentType || 'NNN') === rt ? 'active' : '',
      onclick: () => { i.rentType = rt; markDirty(); refreshComputed(); renderForm(); },
    }, rt)),
  );
  const rentField = el('div', { class: 'field' }, el('label', {}, 'Rent Type'), seg);
  // Property taxes are landlord-paid only under modified-gross / full-service
  // gross leases — the tax-rate input shows for those rent types only.
  const grossLease = i.rentType === 'MG' || i.rentType === 'FSG';

  return [
    section('Income & Expenses', 'Annual figures', null,
      el('div', { class: 'field-grid c2' },
        rentField,
        numField('PGI ($/SF/mo)', 'income.pgiPerSf', { prefix: '$', step: 0.05 }),
        numField('Vacancy & Collection', 'income.vcPct', { suffix: '%', step: 0.5 }),
        numField('Operating Expense Rate', 'income.operatingExpensePct', { suffix: '%', step: 0.5 }),
        grossLease ? numField('Tax Rate', 'income.taxRate', { suffix: '%', step: 0.1 }) : null,
        numField('Capitalization Rate', 'income.capRate', { suffix: '%', step: 0.1 }),
      ),
    ),
    section('Income Approach Schedule', 'Live computation', null,
      el('div', { class: 'sched' },
        schedRow('Potential Gross Income', 'income.totalPgi'),
        schedRow('Less: Vacancy & Collection', 'income.vcLoss', { neg: true, fmt: 'neg' }),
        schedRow('Effective Gross Income', 'income.effectiveGrossIncome'),
        schedRow('Less: Operating Expenses', 'income.operatingExpenses', { neg: true, fmt: 'neg' }),
        grossLease ? schedRow('Less: Property Taxes', 'income.propertyTaxes', { neg: true, fmt: 'neg' }) : null,
        schedRow('Net Operating Income', 'income.netOperatingIncome'),
        schedRow('Overall Rate', 'income.overallRate', { fmt: 'pct1' }),
        schedRow('Capitalization Rate', 'income.capRate', { fmt: 'pct1' }),
        schedRow('Value by Income Approach', 'income.valueByIncome', { strong: true }),
      ),
    ),
    section('Income Notes', null, null, areaField('', 'income.incomeNotes', 3)),
    chip('Value by Income Approach', 'income.valueByIncome', { emphasis: true, fmt: 'curR' }),
  ];
}

// --- Cost tab (CostTab.tsx) ------------------------------------------------------

function costTab() {
  const d = state.data;
  // "Include Cost Approach" — the on/off switch for the cost approach (moved
  // here from the old Reconcile tab). Checking it sets cost.includeInReport,
  // which makes hasCostData() true and renders the cost sheet in the report.
  const costToggle = el('label', { class: 'cost-toggle' },
    el('input', { type: 'checkbox' }),
    el('span', {}, 'Include Cost Approach'),
  );
  const costToggleInput = costToggle.querySelector('input');
  costToggleInput.checked = !!d.cost.includeInReport;
  costToggleInput.addEventListener('change', (e) => {
    d.cost.includeInReport = e.target.checked;
    markDirty();
    renderForm();
    refreshComputed();
    scheduleAutosave();
  });
  return [
    section('Cost Approach', 'Include this approach in the report', null, costToggle),
    section('Depreciation', 'Deductions from cost new', null,
      el('div', { class: 'field-grid c3' },
        numField('Physical Depreciation', 'cost.physicalDepreciationPct', { suffix: '%', step: 0.5 }),
        numField('Functional Obsolescence', 'cost.functionalDepreciation', { prefix: '$' }),
        numField('Economic / External', 'cost.economicDepreciation', { prefix: '$' }),
      ),
    ),
    section('Cost Approach Schedule', 'Live computation', null,
      el('div', { class: 'sched' },
        schedRow('Land Value', 'landValue'),
        schedRow('Cost New — Improvements', 'cost.costNewImprovements'),
        schedRow('Less: Physical Depreciation', 'cost.physicalDepreciation', { neg: true, fmt: 'neg' }),
        schedRow('Less: Functional Obsolescence', 'functionalDep', { neg: true, fmt: 'neg' }),
        schedRow('Less: Economic / External', 'economicDep', { neg: true, fmt: 'neg' }),
        schedRow('Depreciated Cost of Improvements', 'cost.depreciatedCost'),
        schedRow('Value by Cost Approach', 'cost.valueByCost', { strong: true }),
      ),
    ),
    section('Cost Notes', null, null, areaField('', 'cost.costNotes', 3)),
    chip('Value by Cost Approach', 'cost.valueByCost', { emphasis: true }),
  ];
}

// --- Attachments tab -----------------------------------------------------------
// Per-parcel supporting PDFs (CoStar cap-rate / lease-rate comps, broker
// packets). Each attachment's pages are appended to the END of the exported
// report as full 8.5x11" sheets (one sheet per PDF page). While the report is
// being worked on the whole PDF is kept client-side as a base64 data URL; it is
// uploaded to the server (storage/attachments/{apn}/) only on Save-as-WIP /
// Finalize (see flushPendingAttachments in main.js). Reordering is per-
// attachment (a whole PDF moves as a unit) — pdf.js renders pages, it does not
// split a PDF, so per-page reorder is not supported.
function attachmentsTab() {
  const d = state.data;
  if (!Array.isArray(d.attachments)) d.attachments = [];
  const apn = String(d.property?.apn || '').trim();

  const list = el('div', { class: 'att-list' });

  const reRender = () => {
    list.replaceChildren();
    if (d.attachments.length === 0) {
      list.append(el('div', { class: 'att-empty' },
        'No attachments yet. Upload a CoStar cap-rate or lease-rate comp PDF (or any supporting PDF) — its pages are appended to the end of the report.'));
      return;
    }
    d.attachments.forEach((att, i) => {
      const row = el('div', { class: 'att-row' });

      // Editable display title — the report caption uses title || name. The
      // source file name is shown as a secondary hint below (and as the input
      // tooltip) so the originating document stays identifiable without the
      // file name being the primary label.
      const titleInput = el('input', {
        class: 'att-title', type: 'text', value: att.title || '',
        placeholder: 'Type a title for the report page…', title: att.name || '',
      });
      // Live data sync as the user types (so an autosave mid-edit keeps the
      // title); the full report refresh happens on change / Enter.
      titleInput.addEventListener('input', () => {
        setAttachmentTitle(att, titleInput.value);
        markDirty();
      });
      titleInput.addEventListener('change', () => {
        setAttachmentTitle(att, titleInput.value);
        markDirty(); refreshComputed(); reRender();
      });
      // Enter commits + blurs (a standalone input does not fire change on Enter).
      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
      });

      // Source badge + cached page-count hint.
      const badge = el('span', { class: `att-badge ${att.source === 'server' ? 'server' : 'pending'}` },
        att.source === 'server' ? 'On server' : 'Not uploaded');
      const pages = getCachedPages(att);
      const hint = el('span', { class: 'att-pages' },
        pages ? `${pages.length} page${pages.length > 1 ? 's' : ''}` : '');

      // Actions: view, move earlier / later, remove.
      const viewBtn = el('button', { class: 'btn tiny', title: 'Open the PDF in a new tab' }, 'View');
      viewBtn.disabled = !resolveAttachmentUrl(att, apn);
      viewBtn.onclick = () => { openAttachment(att, apn); };

      const upBtn = el('button', { class: 'btn tiny', title: 'Move earlier in the report' }, '↑');
      upBtn.disabled = i === 0;
      upBtn.onclick = () => { moveAttachment(d, i, i - 1); markDirty(); refreshComputed(); reRender(); };

      const downBtn = el('button', { class: 'btn tiny', title: 'Move later in the report' }, '↓');
      downBtn.disabled = i === d.attachments.length - 1;
      downBtn.onclick = () => { moveAttachment(d, i, i + 1); markDirty(); refreshComputed(); reRender(); };

      const delBtn = el('button', { class: 'btn tiny danger', title: 'Remove this attachment' }, 'Remove');
      delBtn.onclick = () => { removeAttachment(d, i); markDirty(); refreshComputed(); reRender(); };

      // Title line: explicit "Title" label + the editable input.
      const titleLine = el('div', { class: 'att-title-line' },
        el('label', { class: 'att-title-label' }, 'Title'),
        titleInput,
      );
      // Meta line: source file name (secondary hint) + badge + pages + actions.
      const metaLine = el('div', { class: 'att-meta-line' },
        el('span', { class: 'att-file', title: att.name || '' }, att.name || 'attachment'),
        badge, hint,
        el('div', { class: 'att-actions' }, viewBtn, upBtn, downBtn, delBtn),
      );

      row.append(titleLine, metaLine);
      list.append(row);
    });
  };

  // Upload button + hidden file input (PDF only, multiple).
  const fileInput = el('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true });
  fileInput.style.display = 'none';
  const uploadBtn = el('button', { class: 'btn primary', title: 'Attach supporting PDFs (cap-rate / lease-rate comps, broker packets)' }, '📎 Attach PDFs');
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    for (const f of fileInput.files) {
      if (!f) continue;
      if (f.type && f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
        toast(`Skipped "${f.name}" — not a PDF`, true);
        continue;
      }
      try {
        await addAttachmentFile(d, f);
      } catch (e) {
        toast(`Could not read "${f.name}": ${e.message}`, true);
      }
    }
    fileInput.value = '';
    markDirty(); refreshComputed(); reRender();
  };

  const note = apn ? null : el('div', { class: 'att-note' },
    'Set the parcel APN on the Cover tab before saving — attachments are stored on the server under the APN folder.');

  reRender();
  return [
    section('Supporting Attachments',
      'CoStar cap-rate / lease-rate comp PDFs and other supporting documents — each PDF page is appended to the end of the report as a full 8.5×11″ sheet.',
      uploadBtn, note, list),
  ];
}

// --- render ----------------------------------------------------------------------

// Top-of-cover setup bar: APN/Address search + Effective/Report dates on the
// left, the case-type selector on the right. The search box itself is injected
// by main.js (it owns the navigation callbacks) into #cover-search-slot after
// each render.
// APN chip state: when the APN is set we show a read-only badge; the user can
// click "Change" to reveal the search box. `coverApnLast` auto-exits editing
// mode whenever the APN value changes (opening another appraisal, importing
// WIP, etc.). main.js calls commitCoverApn() after a search selection.
let coverApnEditing = false;
let coverApnLast = null;
export function commitCoverApn() { coverApnEditing = false; }

// Which "key" fields count toward a complete cover, per case type. The badge
// shows how many are filled so the appraiser knows when they can move on.
function coverCompletion() {
  const d = state.data;
  const p = d.property;
  const c = d.cover;
  const key = (v) => (v == null ? '' : String(v)).trim();
  const sets = {
    transfer: [
      key(p.transferDocumentNumber), key(p.ratioCode),
      (p.salePrice ?? 0) > 0 ? '1' : '',
      key(p.appraiserId), key(p.section),
    ],
    appeal: [
      key(p.taxYear), key(c.hearingDate), key(c.caseNumber),
      key(c.applicant), key(c.agent), key(c.presentedBy),
    ],
    stipulation: [
      key(p.stipulationDate), key(c.hearingDate), key(c.applicationNumber),
      key(c.applicantName), key(c.agentName),
    ],
    general: [
      key(p.purpose), key(p.reportType), key(p.client),
      key(p.appraiser), key(p.appraiserId), key(p.section),
    ],
  };
  const fields = sets[p.caseType || 'transfer'] || sets.transfer;
  const filled = fields.filter(Boolean).length;
  return { filled, total: fields.length, done: filled === fields.length };
}

// Live-update the cover completion badge (called from refreshComputed so it
// tracks field edits without a full re-render).
function updateCoverComplete() {
  const badge = document.getElementById('cover-complete');
  if (!badge) return;
  const { filled, total, done } = coverCompletion();
  badge.textContent = done ? '✓ Cover complete' : `${filled}/${total} filled`;
  badge.classList.toggle('done', done);
}

// Per-tab completion state for the tab-bar status glyphs.
function tabStatus(tabId) {
  const d = state.data;
  const p = d.property;
  const n = d.narrative;
  const key = (v) => (v == null ? '' : String(v)).trim();
  let done = false;
  switch (tabId) {
    // In a multi-parcel portfolio the Cover tab is the Combined Portfolio
    // Summary (always populated), so it reads as complete.
    case 'cover': done = isPortfolio() ? true : coverCompletion().done; break;
    case 'subject':
      done = !!(key(p.address) || key(p.apn) || key(p.legalDescription) || key(d.improvements?.primary?.type));
      break;
    case 'sales': done = (d.sales?.comparables || []).length > 0; break;
    case 'comps': done = (d.sales?.comparables || []).length > 0; break;
    case 'income': done = hasIncomeData(d); break;
    case 'cost': done = hasCostData(d); break;
    case 'attachments': done = (d.attachments || []).length > 0; break;
    // Appeal tabs: complete once the values the page prints are entered.
    case 'overview':
      done = ['currentRollValue', 'applicantOpinionValue', 'assessorOpinionValue', 'concludedValue']
        .some((k) => Number(d.cover?.[k]) > 0); break;
    case 'narrative':
      done = ['introductionOverride', 'subjectOverride', 'valuationOverride', 'conclusionOverride', 'occupant']
        .some((k) => key(n?.[k])); break;
  }
  return done ? 'done' : 'empty';
}

// Live-update the tab-bar status glyphs (called from refreshComputed).
function updateTabStatus() {
  document.querySelectorAll('.tab-status').forEach((n) => {
    const st = tabStatus(n.dataset.tab);
    n.textContent = st === 'done' ? '✓' : '•';
    n.classList.toggle('done', st === 'done');
  });
}

function coverSetupBar(caseSeg) {
  const p = state.data.property;
  const apn = String(p.apn || '').trim();
  if (apn !== coverApnLast) { coverApnEditing = false; coverApnLast = apn; }

  const dateField = (label, path) => {
    const [parent, key] = resolvePath(path);
    const input = el('input', { class: 'cs-date', type: 'date' });
    input.value = parent[key] || '';
    input.addEventListener('change', () => {
      parent[key] = input.value;
      markDirty();
      refreshComputed();
    });
    return el('div', { class: 'cs-field' },
      el('div', { class: 'cs-label' }, label),
      input,
    );
  };

  // APN chip: read-only badge when set, search input when empty (or editing).
  let apnField;
  if (apn && !coverApnEditing) {
    const addr = [titleCase(p.address), normalizeCity(p.city)]
      .map((v) => (v ?? '').trim()).filter(Boolean).join(', ');
    apnField = el('div', { class: 'cs-apn-chip' },
      el('span', { class: 'cs-apn-chip-apn' }, apn),
      addr ? el('span', { class: 'cs-apn-chip-addr' }, addr) : null,
      el('button', { class: 'cs-apn-chip-view', type: 'button', title: 'View the county parcel page for this APN',
        onclick: () => window.dispatchEvent(new CustomEvent('appraisal:view-parcel')) }, '📍 View Parcel'),
      el('button', { class: 'cs-apn-chip-change', type: 'button', title: 'Change APN',
        onclick: () => { coverApnEditing = true; renderForm(); } }, 'Change'),
    );
  } else {
    apnField = el('div', { class: 'cs-search-slot', id: 'cover-search-slot' });
  }

  return el('div', { class: 'cover-setup' },
    el('div', { class: 'cs-field cs-search' },
      el('div', { class: 'cs-label' }, 'APN / Address'),
      apnField,
    ),
    el('div', { class: 'cs-row' },
      dateField('Effective Date', 'property.effectiveDate'),
      dateField('Report Date', 'property.reportDate'),
      el('div', { class: 'cs-case' }, caseSeg),
      el('div', { class: 'cs-complete', id: 'cover-complete' }, '0/0 filled'),
    ),
  );
}

function appealTypeSeg(d) {
  const cur = d.property.appealType || '';
  const seg = el('div', { class: 'rent-seg' },
    APPEAL_TYPES.map(([value, label]) => el('button', {
      class: cur === value ? 'active' : '',
      type: 'button',
      onclick: () => {
        d.property.appealType = value;
        markDirty();
        try {
          renderForm();
          renderReport();
        } catch (e) {
          toast(`Switching appeal type failed: ${e.message}`, true);
        }
        scheduleAutosave();
      },
    }, label)),
  );
  return el('div', { class: 'field' }, el('label', {}, 'Appeal Type'), seg);
}

function coverTab() {
  const d = state.data;
  const caseType = d.property.caseType || 'transfer';

  // Case-type selector (moved here from the top bar).
  const caseSeg = el('div', { class: 'case-seg', title: 'Case type' },
    ['transfer', 'appeal', 'stipulation', 'general'].map((value) => el('button', {
      class: `case-btn ${value === caseType ? 'active' : ''}`,
      type: 'button',
      onclick: () => {
        d.property.caseType = value;
        markDirty();
        // Render defensively: a render error must never skip the autosave or
        // leave the case-type change un-persisted (that is what made the
        // selector "unrevertable" — the state flipped but the UI got stuck).
        try {
          renderForm();
          renderReport();
        } catch (e) {
          toast(`Switching to ${value} failed: ${e.message}`, true);
        }
        scheduleAutosave();
      },
    }, value[0].toUpperCase() + value.slice(1))),
  );

  const sections = [coverSetupBar(caseSeg)];

  // Case-specific details are pushed by the branches below; the cover photo
  // panel is appended last so the details sit above it.
  const detailsFields = [
    el('div', { class: 'field-grid c3' },
      textField('Transfer Document #', 'property.transferDocumentNumber', { placeholder: 'e.g. 2026-SR00015' }),
      textField('Ratio Code', 'property.ratioCode', { placeholder: 'e.g. STT' }),
      numField('Sale Price', 'property.salePrice', { prefix: '$' }),
    ),
    el('div', { class: 'field-grid c3' },
      textField('Appraiser ID', 'property.appraiserId', { placeholder: 'e.g. 677' }),
      textField('Section', 'property.section', { placeholder: 'e.g. Riverside Commercial' }),
    ),
    areaField('Appraiser Notes', 'property.appraiserNotes', 3),
  ];

  if (caseType === 'transfer') {
    sections.push(
      section('Transfer Details', 'Transfer-specific fields shown on the report', null,
        el('div', { class: 'field-group' },
          el('div', { class: 'field-group-label' }, 'Transfer'),
          el('div', { class: 'field-grid c3' },
            textField('Transfer Document #', 'property.transferDocumentNumber', { placeholder: 'e.g. 2026-SR00015' }),
            textField('Ratio Code', 'property.ratioCode', { placeholder: 'e.g. STT' }),
            selectField('Property Type', 'improvements.primary.type', TYPE_OPTIONS),
          ),
        ),
        el('div', { class: 'field-group' },
          el('div', { class: 'field-group-label' }, 'Valuation'),
          el('div', { class: 'field-grid c4' },
            numField('Sale Price', 'property.salePrice', { prefix: '$' }),
            numField('Enrolled Value', 'cover.totalPosted', { prefix: '$' }),
            textField('Appraiser ID', 'property.appraiserId', { placeholder: 'e.g. 677' }),
            textField('Section', 'property.section', { placeholder: 'e.g. Riverside Commercial' }),
          ),
        ),
        areaField('Appraiser Notes', 'property.appraiserNotes', 3),
      ),
    );
  } else if (caseType === 'appeal') {
    sections.push(
      section('Appeal Details', 'Appeal-specific fields shown on the report', null,
        el('div', { class: 'field-grid c3' },
          appealTypeSeg(d),
          textField('Tax Year', 'property.taxYear'),
        ),
        el('div', { class: 'field-grid c3' },
          textField('Hearing Date', 'cover.hearingDate', { type: 'date' }),
          textField('Case Number', 'cover.caseNumber', { placeholder: 'e.g. 25-03890' }),
          textField('Applicant', 'cover.applicant'),
        ),
        el('div', { class: 'field-grid c3' },
          textField('Agent', 'cover.agent'),
          numField('Current Roll Value', 'cover.currentRollValue', { prefix: '$' }),
          textField('Presented By', 'cover.presentedBy', { placeholder: 'e.g. Kyle Edmonds - Appraiser' }),
        ),
        el('div', { class: 'field-grid c3' },
          numField("Applicant's Opinion of Value", 'cover.applicantOpinionValue', { prefix: '$' }),
          numField("Assessor's Opinion of Value", 'cover.assessorOpinionValue', { prefix: '$' }),
        ),
        ...detailsFields,
      ),
    );
  } else if (caseType === 'stipulation') {
    sections.push(
      section('Stipulation Details', 'Stipulation-specific fields shown on the report', null,
        el('div', { class: 'field-grid c3' },
          textField('Stipulation Date', 'property.stipulationDate', { type: 'date' }),
        ),
        el('div', { class: 'field-grid c3' },
          textField('Hearing Date', 'cover.hearingDate', { type: 'date' }),
          textField('Application Number', 'cover.applicationNumber', { placeholder: 'e.g. 24-03096' }),
          textField('Applicant Name', 'cover.applicantName'),
        ),
        el('div', { class: 'field-grid c3' },
          textField('Applicant Address', 'cover.applicantAddress'),
          textField('Agent Name', 'cover.agentName'),
          textField('Agent Address', 'cover.agentAddress'),
        ),
        el('div', { class: 'field-grid c4' },
          textField('TRA', 'cover.tra', { placeholder: 'e.g. 004-018' }),
          textField('Assessment No.', 'cover.assessmentNo'),
          textField('ARB No.', 'cover.arbNo'),
          textField('Year ARB Created', 'cover.yearArbCreated'),
        ),
        el('div', { class: 'field-grid c4' },
          textField('Location', 'cover.location'),
          textField('Supplemental No.', 'cover.supplementalNo'),
          textField('Acreage', 'cover.acreage'),
          textField('Use', 'cover.use'),
        ),
        valueCategoriesTable(),
        areaField('Facts Justifying Reduced Assessment', 'cover.factsJustifying', 3),
        ...detailsFields,
      ),
    );
  } else if (caseType === 'general') {
    sections.push(
      section('General Appraisal', 'A valuation as of a specific date — no transfer, appeal, or stipulation', null,
        el('div', { class: 'field-grid c3' },
          textField('Purpose', 'property.purpose', { placeholder: 'e.g. Refinance, estate, insurance, purchase' }),
          textField('Report Type', 'property.reportType', { placeholder: 'e.g. Appraisal, Broker Price Opinion' }),
          textField('Client', 'property.client'),
        ),
        el('div', { class: 'field-grid c3' },
          textField('Prepared By', 'property.appraiser'),
          textField('Appraiser ID', 'property.appraiserId', { placeholder: 'e.g. 677' }),
          textField('Section', 'property.section', { placeholder: 'e.g. Riverside Commercial' }),
        ),
        areaField('Appraiser Notes', 'property.appraiserNotes', 3),
      ),
    );
  }
  // Cover photo / satellite map — appended last, below the case details.
  sections.push(coverPhotoPanel());
  return sections;
}

// Stipulation value-category rows (Land / Structures / …) with a live TOTAL.
function valueCategoriesTable() {
  const rows = state.data.cover.valueCategories || [];
  return el('div', { class: 'vc-wrap' },
    el('table', { class: 'vc-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, 'Value Category'),
        el('th', {}, 'Code'),
        el('th', { class: 'num' }, "Assessor's Roll Value"),
        el('th', { class: 'num' }, 'Stipulated Value'),
      )),
      el('tbody', {},
        ...rows.map((row, i) => el('tr', {},
          el('td', {}, row.category),
          el('td', {}, row.code || '—'),
          el('td', { class: 'num' }, denseNum(`cover.valueCategories.${i}.rollValue`)),
          el('td', { class: 'num' }, denseNum(`cover.valueCategories.${i}.stipulatedValue`)),
        )),
        el('tr', { class: 'total' },
          el('td', {}, 'TOTAL'),
          el('td', {}, ''),
          el('td', { class: 'num', 'data-calc': 'cover.rollTotal', 'data-fmt': 'cur' }, fmtVal(calcValue('cover.rollTotal'), 'cur')),
          el('td', { class: 'num', 'data-calc': 'cover.stipTotal', 'data-fmt': 'cur' }, fmtVal(calcValue('cover.stipTotal'), 'cur')),
        ),
      ),
    ),
  );
}

// Appeal-only tabs. The Overview page shows land/building facts that no other
// tab exposes, so they are edited here rather than widening the Subject tab.
const TOPOGRAPHY_OPTIONS = ['Flat', 'Slightly Sloping', 'Rolling', 'Hilly', 'Steep'];
const SHAPE_OPTIONS = ['Regular', 'Irregular', 'Rectangular', 'Corner', 'Odd'];
const CONSTRUCTION_OPTIONS = ['Tilt-Up Concrete', 'Fireproof Steel', 'Reinforced Concrete', 'Masonry', 'Wood Frame', 'Pre-Engineered Metal'];
const UTILITIES = ['Water', 'Sewer', 'Gas', 'Electric', 'Phone', 'Gas Line'];

function overviewTab() {
  const d = state.data;
  const l = d.land;
  return [
    section('Appeal Values', 'Shown on the Overview page value table', null,
      el('div', { class: 'field-grid c3' },
        numField('Current Roll Value', 'cover.currentRollValue', { prefix: '$' }),
        numField("Applicant's Opinion of Value", 'cover.applicantOpinionValue', { prefix: '$' }),
        numField("Assessor's Opinion of Value", 'cover.assessorOpinionValue', { prefix: '$' }),
      ),
      el('div', { class: 'field-grid c3' },
        numField('Concluded Value', 'cover.concludedValue', { prefix: '$' }),
        el('div', { class: 'field-note' }, 'Blank falls back to the enrolled value.'),
      ),
    ),
    section('Land', 'Overview page land facts', null,
      el('div', { class: 'field-grid c4' },
        numField('Site Sq Ft', 'land.siteAreaSqFt'),
        numField('Acres', 'land.acres'),
        numField('Frontage (Ft.)', 'land.frontageFt'),
        numField('Depth (Ft.)', 'land.depthFt'),
      ),
      el('div', { class: 'field-grid c4' },
        selectField('Zoning', 'land.zoning', []),
        selectField('Topography', 'land.topography', TOPOGRAPHY_OPTIONS),
        selectField('Shape', 'land.shape', SHAPE_OPTIONS),
        numField('Lot Count', 'land.lotCount'),
      ),
      el('div', { class: 'field' }, el('label', {}, 'Utilities'),
        el('div', { class: 'check-row' },
          ...UTILITIES.map((u) => {
            const box = el('input', { type: 'checkbox' });
            box.checked = (l.utilities || []).includes(u);
            box.addEventListener('change', () => {
              const list = new Set(l.utilities || []);
              if (box.checked) list.add(u); else list.delete(u);
              l.utilities = [...list];
              markDirty(); refreshComputed();
            });
            return el('label', { class: 'check' }, box, el('span', {}, u));
          }),
        ),
      ),
    ),
    section('Building', 'Overview page building facts', null,
      el('div', { class: 'field-grid c4' },
        numField('Building SF', 'improvements.primary.grossFloorArea'),
        numField('NLA', 'improvements.primary.nla'),
        numField('Stories', 'improvements.primary.stories'),
        numField('Year Built', 'improvements.primary.yearBuilt'),
      ),
      el('div', { class: 'field-grid c3' },
        selectField('Construction', 'improvements.primary.constructionType', CONSTRUCTION_OPTIONS),
        selectField('Quality', 'improvements.primary.quality', []),
        selectField('Condition', 'improvements.primary.condition', CONDITION_OPTIONS),
      ),
    ),
    section('Identification', 'Overview page identification facts', null,
      el('div', { class: 'field-grid c2' },
        textField('APN', 'property.apn'),
        textField('Intersection', 'property.intersection'),
      ),
      el('div', { class: 'field-grid c2' },
        numField('Last Sale Price', 'property.salePrice', { prefix: '$' }),
        textField('Last Sale Date', 'property.saleDate', { type: 'date' }),
      ),
      el('div', { class: 'field-note' }, 'Both feed the narrative’s “last sold on … for …” sentence.'),
      areaField('Legal Description', 'property.legalDescription', 2),
    ),
  ];
}

function narrativeTab() {
  return [
    section('Narrative', 'The Appraisal Narrative page. Each section is generated from the parcel data; filling an override replaces that section wholesale.', null,
      el('div', { class: 'field-grid c2' },
        textField('Occupant', 'narrative.occupant', { placeholder: 'e.g. GTR Solutions, Inc.' }),
        textField("Occupant's Business", 'narrative.occupantBusiness', { placeholder: 'e.g. IT asset disposition' }),
      ),
      areaField('Introduction Override', 'narrative.introductionOverride', 4),
      areaField('Subject Property Override', 'narrative.subjectOverride', 4),
      areaField('Valuation Override', 'narrative.valuationOverride', 4),
      areaField('Conclusion Override', 'narrative.conclusionOverride', 4),
    ),
  ];
}

const TAB_BUILDERS = {
  cover: coverTab,
  overview: overviewTab,
  narrative: narrativeTab,
  subject: subjectTab,
  sales: salesTab,
  comps: compsTab,
  income: incomeTab,
  cost: costTab,
  attachments: attachmentsTab,
};

// --- portfolio summary panel (input-side view for the "Combined Portfolio
// Summary" tab) ---------------------------------------------------------------
// Surfaces the live aggregate and lets the appraiser manage associated parcels.
function staticChip(label, value, emphasis = false) {
  return el('div', { class: `chip ${emphasis ? 'emphasis' : ''}` },
    el('span', { class: 'chip-label' }, label),
    el('span', { class: 'chip-value' }, value),
  );
}

// Re-render the form + report and ask main.js to refresh the parcel strip +
// top bar (those live in main.js, so we signal via an event).
function afterPortfolioChange() {
  renderForm();
  renderReport();
  document.dispatchEvent(new CustomEvent('portfolio:changed'));
}

function portfolioSummaryPanel() {
  const parcels = state.portfolio.parcels;
  const agg = computePortfolioAggregate(parcels);
  const chips = el('div', { class: 'chip-grid' },
    staticChip('Total Gross Floor Area', `${fmtNumber(agg.totalSqft)} sq ft`),
    staticChip('Total Net Leasable Area', `${fmtNumber(agg.totalNla)} sq ft`),
    staticChip('Total Site Area', `${fmtNumber(agg.totalSiteSqFt)} sq ft`),
    staticChip('Total Acreage', fmtAcresNum(agg.totalAcres)),
    staticChip('Total Land Value', fmtCurrency(agg.totalLandValue)),
    staticChip('Total Final Value', fmtCurrency(agg.totalFinalValue), true),
  );
  const list = el('div', { class: 'parcel-list' },
    parcels.map((p, i) => el('div', { class: 'parcel-row' },
      el('button', {
        class: 'parcel-row-main',
        onclick: () => { selectParcel(i); afterPortfolioChange(); },
      },
        el('div', { class: 'parcel-row-title' }, `${i === 0 ? 'Main Subject' : 'Associated'} · APN ${p.property?.apn || '—'}`),
        el('div', { class: 'parcel-row-sub' }, p.property?.address || '—'),
      ),
      parcels.length > 1 ? el('button', {
        class: 'parcel-row-remove', title: 'Remove parcel',
        onclick: () => { removeParcel(i); afterPortfolioChange(); },
      }, '×') : null,
    )),
  );
  return [
    section('Combined Portfolio Summary', 'Aggregate across all associated parcels', null, chips),
    section('Associated Parcels', 'Select a parcel to edit its characteristics',
      el('button', { class: 'btn tiny', onclick: () => { addParcel(''); afterPortfolioChange(); } }, '+ Add Parcel'),
      list),
  ];
}

export function renderForm() {
  const root = document.getElementById('form-root');
  if (!root) return;
  // Multi-parcel portfolios use the same tab set as a single parcel (Cover,
  // Subject, Sales, Comps, Income, Cost, Attachments). The Cover tab is the
  // Combined Portfolio Summary; the other tabs edit the active parcel.
  const isPf = isPortfolio();
  // The Reconcile tab was removed (weights / final value are no longer entered
  // on the left pane); if a stale formTab points at it, fall back to Sales.
  if (formTab === 'reconciliation') formTab = 'sales';

  // The Overview and Narrative tabs exist only for appeal cases — they back the
  // two extra report pages, which are not rendered for any other case type.
  const appeal = !isPf && (state.data.property.caseType || '') === 'appeal';
  const tabs = appeal
    ? TABS.flatMap((t) => (t.id === 'cover' ? [t, ...APPEAL_TABS] : [t]))
    : TABS;
  // A tab that no longer applies (case type switched away from appeal) must not
  // leave the pane rendering an empty body.
  if (appeal) {
    if (!TABS.some((t) => t.id === formTab) && !APPEAL_TABS.some((t) => t.id === formTab)) formTab = 'cover';
  } else if (APPEAL_TABS.some((t) => t.id === formTab)) {
    formTab = 'cover';
  }

  const tabsEl = el('div', { class: 'tab-bar' },
    el('div', { class: 'tabs-box' },
      tabs.map((t) => {
        const st = tabStatus(t.id);
        return el('button', {
          class: `tab ${t.id === formTab ? 'active' : ''}`,
          onclick: () => {
            formTab = t.id;
            // The Comps tab edits one comparable at a time, and activeCompIdx is
            // left pointing at whatever was touched last (adding a comp jumps it
            // to the end). Opening the tab always lands on Comp 1 instead. The
            // report has no 'comps' anchor — comp detail sheets are anchored
            // comp-0, comp-1, … — so scroll to the first one explicitly.
            const first = t.id === 'comps';
            if (first) activeCompIdx = 0;
            renderForm();
            scrollToSection(first ? 'comp-0' : t.id);
          },
        }, t.label, el('span', { class: `tab-status ${st === 'done' ? 'done' : ''}`, 'data-tab': t.id }, st === 'done' ? '✓' : '•'));
      }),
    ),
  );

  const body = el('div', { class: 'tab-content' });
  // Portfolio: Cover = Combined Portfolio Summary, Subject = one section per APN.
  const builders = isPf
    ? { ...TAB_BUILDERS, cover: portfolioSummaryPanel, subject: portfolioSubjectTab }
    : TAB_BUILDERS;
  for (const node of builders[formTab]()) {
    if (node) body.append(node);
  }

  // Swap in only after the content built successfully, so a render error
  // leaves the previous UI in place instead of an empty, unusable pane.
  root.replaceChildren(tabsEl, body);

  // Let main.js inject the APN/Address search box into the cover setup bar
  // (it owns the navigation callbacks, so it can't live in this module).
  document.dispatchEvent(new CustomEvent('form:rendered'));

  // Refresh the cover completion badge + tab status glyphs now that the DOM is
  // in place (they also track live edits via refreshComputed).
  updateCoverComplete();
  updateTabStatus();

  // Load the comp repository when the Sales tab is active.
  if (formTab === 'sales') loadRepo();
}

export function setTab(t) { formTab = t; }
export { loadRepo };