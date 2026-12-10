// ---------------------------------------------------------------------------
// attachments.js — supporting PDF attachments (cap-rate / lease-rate comps,
// broker packets) for the appraisal report.
//
// Storage model (mirrors the photo pipeline in core.js / main.js):
//   While the report is being worked on, each attachment is a base64 data URL
//   of the WHOLE pdf kept client-side (state.data + IndexedDB). It is uploaded
//   to the server (storage/attachments/{apn}/) ONLY on an explicit Save-as-WIP
//   or Finalize (main.js flushPendingAttachments), at which point source flips
//   to 'server' and file is set.
//
// Rendering: pdf.js (vendored at /lib/pdfjs) rasterizes each page to a PNG
// data URL. The report (report.js) appends one full 8.5x11" sheet per page at
// the end. Rendering is cached per attachment id so the report's every-keystroke
// re-render never re-rasterizes.
//
// This module imports cleanly in Node (the test harness imports core.js with no
// DOM): pdf.js is loaded lazily inside render functions, and every DOM/global
// touch is inside a function body.
// ---------------------------------------------------------------------------

// --- pure data helpers (no DOM, no pdf.js) ----------------------------------

let idSeq = 0;
function nextAttachmentId() {
  idSeq += 1;
  return `att-${Date.now()}-${idSeq}`;
}

// Read a File/Blob as a base64 data URL (browser only — called from the tab UI).
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

// Convert a base64 data URL back to a Blob (synchronous; browser only). Used to
// re-host a pending attachment's data URL as a blob URL so it can be opened in
// a new tab — Chrome refuses top-level navigation to data: URLs.
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(0, comma);
  const b64 = dataUrl.slice(comma + 1);
  const mimeMatch = meta.match(/^data:([^;,]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/pdf';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

// Add an uploaded PDF file to the parcel's attachment list as a pending
// (client-side) attachment. Returns the new attachment.
export async function addAttachmentFile(data, file) {
  if (!data || !Array.isArray(data.attachments)) return null;
  const dataUrl = await fileToDataUrl(file);
  const att = {
    id: nextAttachmentId(),
    name: (file.name || 'attachment.pdf').replace(/\.pdf$/i, ''),
    source: 'pending',
    dataUrl,
    createdAt: new Date().toISOString().slice(0, 10),
  };
  data.attachments.push(att);
  return att;
}

// Reorder: move the attachment at `from` to position `to`.
export function moveAttachment(data, from, to) {
  const list = data && Array.isArray(data.attachments) ? data.attachments : null;
  if (!list || from < 0 || from >= list.length) return;
  if (to < 0 || to >= list.length) return;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
}

// Remove the attachment at `idx`.
export function removeAttachment(data, idx) {
  const list = data && Array.isArray(data.attachments) ? data.attachments : null;
  if (!list || idx < 0 || idx >= list.length) return;
  list.splice(idx, 1);
}

// Rename an attachment (display name only).
export function renameAttachment(att, name) {
  if (att) att.name = String(name || '').trim() || att.name;
}

// Set the user-editable display title. Unlike the file name (which doubles as
// the server storage name), the title is free-form and may be empty — the
// report caption then falls back to the file name.
export function setAttachmentTitle(att, title) {
  if (att) att.title = String(title || '').trim();
}

// Resolve an attachment to a fetchable URL:
//   pending → its base64 dataUrl (client-side, never hits the server)
//   server  → /api/attachments/{apn}/{file}
export function resolveAttachmentUrl(att, apn) {
  if (!att) return null;
  if (att.source === 'server' && apn && att.file) {
    return `/api/attachments/${encodeURIComponent(apn)}/${encodeURIComponent(att.file)}`;
  }
  return att.dataUrl || null;
}

// Open an attachment in a new browser tab (PDF viewer). Pending attachments are
// base64 data URLs, which Chrome refuses to navigate to top-level, so they are
// re-hosted as a blob URL. The blob is built synchronously so window.open stays
// inside the user-gesture tick (popup blockers allow it). Server URLs open
// directly. Returns false if there is nothing to open.
export function openAttachment(att, apn) {
  const url = resolveAttachmentUrl(att, apn);
  if (!url) return false;
  if (url.startsWith('data:')) {
    const objUrl = URL.createObjectURL(dataUrlToBlob(url));
    window.open(objUrl, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
  } else {
    window.open(url, '_blank', 'noopener');
  }
  return true;
}

// --- server flush (called by main.js on Save-as-WIP / Finalize) --------------

// Upload every pending attachment's whole PDF to the server and flip its ref to
// { source: 'server', file }. Mirrors flushPendingPhotos in main.js: aborts on
// any failure so nothing is lost (the WIP keeps its pending PDFs to retry).
export async function flushPendingAttachments(data) {
  const apn = String(data?.property?.apn || '').trim();
  const list = Array.isArray(data?.attachments) ? data.attachments : [];
  const pending = list.filter((a) => a && a.source === 'pending' && a.dataUrl && apn);
  const failed = [];
  for (const att of pending) {
    try {
      const blob = await (await fetch(att.dataUrl)).blob();
      const fd = new FormData();
      fd.append('file', new File([blob], `${att.name || 'attachment'}.pdf`, { type: 'application/pdf' }));
      const r = await fetch(`/api/attachments/${encodeURIComponent(apn)}`, { method: 'POST', body: fd });
      const res = await r.json();
      if (res.saved && res.saved[0]) {
        att.file = res.saved[0];
        att.source = 'server';
        delete att.dataUrl;
      } else throw new Error('upload rejected');
    } catch {
      failed.push(att.name || att.id);
    }
  }
  if (failed.length) {
    throw new Error(
      `${failed.length} attachment${failed.length > 1 ? 's' : ''} could not be saved to the server` +
      ` (${failed.join(', ')}) — save aborted so nothing is lost; retry once the uploads succeed`);
  }
}

// --- pdf.js rendering (browser only; lazy import) ----------------------------

// Cache of rendered pages per attachment id, so the report's every-keystroke
// re-render reuses the rasterized pages instead of re-rendering the PDF.
//   inflight: id -> Promise<[{ dataUrl, w, h }]>  (dedupes concurrent renders)
//   resolved: id -> [{ dataUrl, w, h }]           (sync-readable once done)
const inflight = new Map();
const resolved = new Map();

function cacheKey(att) {
  return String(att?.id || '');
}

// Lazily import pdf.js and rasterize every page of the attachment's PDF to a
// PNG data URL. Resolution width is capped so a 300-dpi CoStar page doesn't
// produce a megabyte-scale bitmap; the sheet CSS scales it to fit regardless.
async function renderPdfPages(att, apn) {
  const url = resolveAttachmentUrl(att, apn);
  if (!url) throw new Error('attachment has no resolvable url');
  const pdfjs = await import('/lib/pdfjs/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/lib/pdfjs/pdf.worker.mjs';
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
  const buf = await resp.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pages = [];
  const MAX_W = 1600;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, MAX_W / base.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    pages.push({ dataUrl: canvas.toDataURL('image/png'), w: canvas.width, h: canvas.height });
    page.cleanup();
  }
  try { doc.destroy(); } catch { /* older pdf.js: no destroy */ }
  return pages;
}

// Return the cached (or in-flight) render promise for an attachment. Kicks off
// rendering on first call; subsequent calls reuse the same promise.
export function ensureAttachmentRendered(att, apn) {
  const key = cacheKey(att);
  const existing = resolved.get(key) ? Promise.resolve(resolved.get(key)) : inflight.get(key);
  if (existing) return existing;
  const p = renderPdfPages(att, apn)
    .then((pages) => { resolved.set(key, pages); inflight.delete(key); return pages; })
    .catch((err) => { inflight.delete(key); throw err; });
  inflight.set(key, p);
  return p;
}

// Synchronously return already-rendered pages for an attachment, or null if not
// yet rendered. Used by report.js to decide between filling a sheet now or
// showing a placeholder and scheduling a render.
export function getCachedPages(att) {
  return resolved.get(cacheKey(att)) || null;
}

// Drop the cached render for an attachment (e.g. after a re-upload replaces it).
export function invalidateAttachmentCache(id) {
  const key = String(id || '');
  resolved.delete(key);
  inflight.delete(key);
}