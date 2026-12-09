// mapimg.js — browser-side satellite map compositing + reverse geocode.
//
// Replaces the server-side /api/parcel-image/* and /api/reverse-geocode
// endpoints. The browser fetches the ArcGIS World Imagery (satellite) and
// World Transportation (street labels) PNGs directly — both services send
// `Access-Control-Allow-Origin: *` — draws the parcel outlines + APN labels
// onto a <canvas>, and returns a PNG data URL. No server image processing and
// no server-side external HTTP calls remain.
//
// The projection, extent math, and drawing parameters mirror the former C#
// implementation (MercX/MercY, MapExtent, Centroid, DrawApnLabel) so the
// composited image is pixel-for-pixel the same.

const MERC_K = 20037508.342789244; // Web Mercator (EPSG:102100) half-world
const ASPECT = 16 / 9;

// --- projection -------------------------------------------------------------
export function mercX(lng) { return (lng / 180) * MERC_K; }
export function mercY(lat) {
  const rad = (lat * Math.PI) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + rad / 2)) * MERC_K / Math.PI;
  return Math.max(-MERC_K, Math.min(MERC_K, y));
}
// Inverse Web-Mercator (used to map a captured viewport back to lng/lat for
// tile lookups).
export function mercToLng(x) { return (x / MERC_K) * 180; }
export function mercToLat(y) {
  const clamped = Math.max(-MERC_K, Math.min(MERC_K, y));
  const lat = 2 * Math.atan(Math.exp((clamped / MERC_K) * Math.PI)) - Math.PI / 2;
  return (lat * 180) / Math.PI;
}

// Parse a WKT POLYGON / MULTIPOLYGON into rings of [lng, lat] points. The
// innermost parenthesized groups are the rings (outer rings + holes).
export function parseWktRings(wkt) {
  const out = [];
  if (!wkt) return out;
  const s = String(wkt).trim();
  const groupRe = /\(([^()]+)\)/g;
  let m;
  while ((m = groupRe.exec(s)) !== null) {
    const coords = m[1].split(',').map((pair) => {
      const p = pair.trim().split(/\s+/);
      return [parseFloat(p[0]), parseFloat(p[1])];
    }).filter((pt) => Number.isFinite(pt[0]) && Number.isFinite(pt[1]));
    if (coords.length >= 3) out.push(coords);
  }
  return out;
}

// The 16:9 image extent (Web Mercator) + target pixel size for a set of rings.
// Mirrors the backend MapExtent: pad the bbox, then expand the shorter axis to
// a fixed 16:9 frame so the image is never stretched or cropped.
export function mapExtent(rings, { padding = 0.4, baseWidth = 1200 } = {}) {
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  for (const ring of rings)
    for (const [lng, lat] of ring) {
      const x = mercX(lng), y = mercY(lat);
      if (x < xmin) xmin = x; if (x > xmax) xmax = x;
      if (y < ymin) ymin = y; if (y > ymax) ymax = y;
    }
  // Degenerate (point) geometry: give it a small default footprint.
  if (xmax - xmin < 1e-3 && ymax - ymin < 1e-3) {
    const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
    xmin = cx - 50; xmax = cx + 50; ymin = cy - 50; ymax = cy + 50;
  }
  const dx = (xmax - xmin) * padding, dy = (ymax - ymin) * padding;
  xmin -= dx; xmax += dx; ymin -= dy; ymax += dy;
  let w = xmax - xmin, h = ymax - ymin;
  if (w / h < ASPECT) { const dw = h * ASPECT - w; xmin -= dw / 2; xmax += dw / 2; }
  else { const dh = w / ASPECT - h; ymin -= dh / 2; ymax += dh / 2; }
  const W = baseWidth;
  const H = Math.round(baseWidth / ASPECT);
  return { xmin, ymin, xmax, ymax, W, H };
}

// Average of all ring points — a fallback anchor for a parcel's APN label.
export function centroid(rings) {
  let sx = 0, sy = 0, n = 0;
  for (const ring of rings)
    for (const [lng, lat] of ring) { sx += lng; sy += lat; n++; }
  if (n === 0) return null;
  return [sx / n, sy / n];
}

// Pole of inaccessibility: the point inside the polygon that is farthest from
// the boundary — the true visual center. Better than a vertex average for
// irregular shapes (e.g. a triangle), where the average can sit near an edge
// and let a wide label overflow the boundary. Uses the largest ring as the
// outer boundary and the remaining rings as holes.
export function poleOfInaccessibility(rings) {
  if (!rings || rings.length === 0) return null;
  const area = (ring) => {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a) / 2;
  };
  const outer = rings.reduce((best, r) => (area(r) > area(best) ? r : best), rings[0]);
  const holes = rings.filter((r) => r !== outer);
  if (outer.length < 3) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const w = maxX - minX, h = maxY - minY;
  if (w <= 0 || h <= 0) return outer[0];

  // Point-in-ring via ray casting.
  const inRing = (x, y, ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const inside = (x, y) => inRing(x, y, outer) && holes.every((hr) => !inRing(x, y, hr));

  // Minimum distance from a point to every edge of the given rings.
  const distToSeg = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  };
  const minEdgeDist = (x, y) => {
    let d = Infinity;
    for (const ring of [outer, ...holes]) {
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[(i + 1) % ring.length];
        const dd = distToSeg(x, y, ax, ay, bx, by);
        if (dd < d) d = dd;
      }
    }
    return d;
  };

  // Coarse grid search, then progressive refinement (halving the step).
  const N = 16;
  let best = null, bestD = -1;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const x = minX + (w * i) / N, y = minY + (h * j) / N;
      if (!inside(x, y)) continue;
      const d = minEdgeDist(x, y);
      if (d > bestD) { bestD = d; best = [x, y]; }
    }
  }
  if (!best) return null;
  let step = Math.max(w, h) / N;
  for (let iter = 0; iter < 5; iter++) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const x = best[0] + i * step, y = best[1] + j * step;
        if (x < minX || x > maxX || y < minY || y > maxY) continue;
        if (!inside(x, y)) continue;
        const d = minEdgeDist(x, y);
        if (d > bestD) { bestD = d; best = [x, y]; }
      }
    }
    step /= 2;
  }
  return best;
}

// Format a 9-digit APN with standard dashes (400010006 -> 400-010-006) for
// easier scanning. Non-9-digit values are returned unchanged.
export function formatApn(apn) {
  const s = String(apn ?? '').trim();
  if (/^\d{9}$/.test(s)) return `${s.slice(0, 3)}-${s.slice(3, 6)}-${s.slice(6)}`;
  return s;
}

// --- image loading ----------------------------------------------------------
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // required so the canvas is not tainted
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = url;
  });
}

// Draw a readable APN label with a semi-transparent background box, clamped so
// it stays inside the image. Mirrors the interactive map's .apn-label-box CSS
// (app.css): bold sans-serif text (the report's font stack), 2px/7px padding,
// 4px corner radius, semi-transparent white fill, dark text, soft shadow.
function drawApnLabel(ctx, apn, px, py, W, H, fontSize) {
  ctx.save();
  ctx.font = `bold ${fontSize}px 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif`;
  const tw = ctx.measureText(apn).width;
  const th = fontSize; // em-box height
  // Padding scales with the font so the whole pill shrinks/grows as one unit
  // (~7px/9px at the old 24px size). Vertical padding is larger than the CSS
  // 2px because the CSS pill's height comes from the text line-height PLUS
  // padding, whereas the canvas box is only fontSize tall — without the extra
  // padY the pill renders flatter/shorter than the live map.
  const padX = fontSize * 0.29, padY = fontSize * 0.375;
  const boxW = tw + padX * 2, boxH = th + padY * 2;
  const r = 4; // matches the CSS `border-radius: 4px`
  let boxX = px - boxW / 2, boxY = py - boxH / 2;
  if (boxX < 2) boxX = 2;
  if (boxY < 2) boxY = 2;
  if (boxX + boxW > W - 2) boxX = W - 2 - boxW;
  if (boxY + boxH > H - 2) boxY = H - 2 - boxH;
  // Match the CSS `box-shadow: 0 1px 3px rgba(0,0,0,0.25)`, scaled to the
  // (larger) canvas font so it reads at the same strength as the live map's
  // label once the 1200px composite is displayed at ~half width.
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = fontSize * 0.2;    // ≈ 5px at 24px font
  ctx.shadowOffsetY = fontSize * 0.08; // ≈ 2px at 24px font
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, r);
    ctx.fill();
  } else {
    ctx.fillRect(boxX, boxY, boxW, boxH);
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = '#0f172a';
  // Center the text horizontally and vertically within the pill. Canvas
  // `middle` aligns to the x-height midpoint, which sits a few px ABOVE the
  // visual center of digits (no descenders) — so nudge down ~0.06em to make it
  // look optically centered.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(apn, boxX + boxW / 2, boxY + boxH / 2 + fontSize * 0.06);
  ctx.restore();
}

// --- compositing ------------------------------------------------------------
// The composite renders the SAME ArcGIS tiles the interactive Leaflet map uses
// (World_Imagery + World_Transportation tile/{z}/{y}/{x}) so the report image
// matches the cover/parcel page exactly — same imagery (same capture time),
// same zoom, and full-resolution street labels. The old approach fetched a
// single `export` PNG (a different resolution → different imagery) and upscaled
// the labels, which is why the PDF looked different.
const TILE = 256;
const MAX_ZOOM = 19; // matches the interactive map's maxZoom
const IMG_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const LABEL_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
// Road-map layer (labels baked in) — used by the comparable-sales map for a
// non-satellite, street-level read. Same ArcGIS tile family / CORS policy.
const STREET_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';

// Integer zoom level that makes the bounds' width fill `W` pixels (capped to
// the interactive map's maxZoom so the imagery matches the live map).
function zoomForWidth(xmin, xmax, W) {
  const z = Math.log2((W * 2 * MERC_K) / ((xmax - xmin) * TILE));
  return Math.min(MAX_ZOOM, Math.max(0, Math.round(z)));
}
// Slippy-map tile coordinate for a lng/lat at zoom z.
function tileXY(lng, lat, z) {
  const n = Math.pow(2, z);
  const tx = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const ty = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return [tx, ty];
}
// The Web-Mercator [xmin, ymin, xmax, ymax] covered by tile (tx, ty) at zoom z.
function tileBounds(tx, ty, z) {
  const n = Math.pow(2, z);
  const x0 = (tx / n) * 2 * MERC_K - MERC_K;
  const x1 = ((tx + 1) / n) * 2 * MERC_K - MERC_K;
  const latOf = (t) => (180 / Math.PI) * (2 * Math.atan(Math.exp((1 - (2 * t) / n) * Math.PI)) - Math.PI / 2);
  const yTop = mercY(latOf(ty));       // north edge (max y)
  const yBot = mercY(latOf(ty + 1));   // south edge (min y)
  return [x0, yBot, x1, yTop];
}
// Draw every tile in [minTx..maxTx] × [minTy..maxTy] from a tile URL template
// onto the canvas, positioned by the shared Web-Mercator → pixel mapping.
async function drawTiles(ctx, url, xmin, ymin, xmax, ymax, W, H, z, minTx, maxTx, minTy, maxTy) {
  const jobs = [];
  for (let ty = minTy; ty <= maxTy; ty++)
    for (let tx = minTx; tx <= maxTx; tx++) {
      const [bx0, by0, bx1, by1] = tileBounds(tx, ty, z);
      // Skip tiles that don't overlap the view.
      if (bx1 <= xmin || bx0 >= xmax || by1 <= ymin || by0 >= ymax) continue;
      const px = (bx0 - xmin) / (xmax - xmin) * W;
      const py = (ymax - by1) / (ymax - ymin) * H;
      const pw = (bx1 - bx0) / (xmax - xmin) * W;
      const ph = (by1 - by0) / (ymax - ymin) * H;
      const src = url.replace('{z}', z).replace('{y}', ty).replace('{x}', tx);
      jobs.push(loadImage(src).then((img) => ctx.drawImage(img, px, py, pw, ph)).catch(() => {}));
    }
  await Promise.all(jobs);
}

// Composite one or more parcels into a single satellite image and return a PNG
// data URL. `ringsByApn` is an array of { apn, rings } (rings = [lng,lat][]).
// A single parcel uses the default 0.4 padding and a 15px label; a clustered
// portfolio passes a tighter padding (0.15) and labels scale with the frame.
export async function compositeRings(ringsByApn, { padding = 0.4, baseWidth = 1200, bounds = null, points = [], street = false } = {}) {
  const allRings = [];
  for (const { rings } of ringsByApn) allRings.push(...rings);
  // Geocoded points (address-only comps) contribute a single-point ring so the
  // extent covers them too.
  for (const { lng, lat } of points) allRings.push([[lng, lat]]);
  if (allRings.length === 0) return null;
  // When explicit bounds are supplied (a captured interactive-map view), use
  // them verbatim instead of deriving a parcel-bbox extent. The pixel size is
  // derived from the bounds' own aspect ratio so the composite is never
  // stretched — it matches the live map's viewport framing exactly.
  let xmin, ymin, xmax, ymax, W, H;
  if (Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite)) {
    [xmin, ymin, xmax, ymax] = bounds;
    const w = xmax - xmin, h = ymax - ymin;
    if (w <= 0 || h <= 0) return null;
    W = baseWidth;
    H = Math.max(1, Math.round((baseWidth * h) / w));
  } else {
    ({ xmin, ymin, xmax, ymax, W, H } = mapExtent(allRings, { padding, baseWidth }));
  }

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  // Default: the same ArcGIS tiles the interactive map uses (World Imagery +
  // World Transportation labels) so the report matches the live map. When
  // `street` is set (comparable-sales map), draw the World Street Map road
  // layer instead — its labels are baked in, so the separate label pass is skipped.
  const z = zoomForWidth(xmin, xmax, W);
  const [minTx, minTy] = tileXY(mercToLng(xmin), mercToLat(ymax), z);
  const [maxTx, maxTy] = tileXY(mercToLng(xmax), mercToLat(ymin), z);
  if (street) {
    await drawTiles(ctx, STREET_TILE_URL, xmin, ymin, xmax, ymax, W, H, z, minTx, maxTx, minTy, maxTy);
  } else {
    await drawTiles(ctx, IMG_TILE_URL, xmin, ymin, xmax, ymax, W, H, z, minTx, maxTx, minTy, maxTy);
    await drawTiles(ctx, LABEL_TILE_URL, xmin, ymin, xmax, ymax, W, H, z, minTx, maxTx, minTy, maxTy);
  }

  const Pt = ([lng, lat]) => {
    const mx = mercX(lng), my = mercY(lat);
    return [(mx - xmin) / (xmax - xmin) * W, (ymax - my) / (ymax - ymin) * H];
  };
  // Outlines for every parcel first (under the labels).
  for (const { rings } of ringsByApn)
    for (const ring of rings) {
      const pts = ring.map(Pt);
      if (pts.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = 'rgba(37,99,235,0.28)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(37,99,235,0.95)';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  // Label font scales with the frame for a clustered portfolio / multi-point
  // map so it stays proportional; a single parcel uses 21px so the APN pill
  // reads clearly once the 1200px composite is displayed at ~half width. The
  // pill padding scales with this size (see drawApnLabel), so the whole pill
  // grows/shrinks as one unit.
  const labelFont = (ringsByApn.length + points.length) > 1 ? W * 0.011 : 21;
  // Red markers for geocoded points (address-only comps), drawn above the
  // outlines: a filled dot with a white ring, and the label pill just above.
  const markerR = Math.max(4, W * 0.0045);
  for (const { label, lng, lat } of points) {
    const [px, py] = Pt([lng, lat]);
    ctx.beginPath();
    ctx.arc(px, py, markerR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(220,38,38,0.95)';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.5, markerR * 0.4);
    ctx.stroke();
    drawApnLabel(ctx, label, px, py - markerR * 2.4, W, H, labelFont);
  }
  // APN labels at each parcel's visual center.
  for (const { apn, rings } of ringsByApn) {
    // Same anchor as the interactive map: pole of inaccessibility (visual
    // center), falling back to the centroid for degenerate geometry.
    const c = poleOfInaccessibility(rings) || centroid(rings);
    if (!c) continue;
    const [px, py] = Pt(c);
    // Format the APN with dashes (107110015 -> 107-110-015) to match the
    // interactive map's label.
    drawApnLabel(ctx, formatApn(apn), px, py, W, H, labelFont);
  }
  return canvas.toDataURL('image/png');
}

// Session cache of composited data URLs, keyed by sorted APNs + options. The
// report re-renders on every edit, so caching avoids re-fetching ArcGIS and
// re-compositing a multi-MB image on each keystroke. Bounded to the most
// recent entries (Map preserves insertion order).
const imgCache = new Map();
const IMG_CACHE_MAX = 24;
function cacheKey(apns, opts) {
  return [...apns].sort().join('_') + '|' + (opts.padding ?? 0.4) + '|' + (opts.baseWidth ?? 1200);
}
function cacheGet(key) {
  const v = imgCache.get(key);
  if (v !== undefined) { imgCache.delete(key); imgCache.set(key, v); } // touch (LRU)
  return v;
}
function cacheSet(key, val) {
  if (imgCache.has(key)) imgCache.delete(key);
  imgCache.set(key, val);
  while (imgCache.size > IMG_CACHE_MAX) imgCache.delete(imgCache.keys().next().value);
}

// Fetch each APN's WKT shape from the local parcel-data endpoint and composite
// them into one image. `apns` may be an array or a comma-separated string.
// Returns a PNG data URL, or null when no APN has geometry / imagery fails.
export async function compositeParcelMap(apns, opts = {}) {
  const list = (Array.isArray(apns) ? apns : String(apns).split(','))
    .map((a) => String(a).trim()).filter((a) => /^\d+$/.test(a));
  if (list.length === 0) return null;
  const key = cacheKey(list, opts);
  if (!opts.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }
  const ringsByApn = [];
  await Promise.all(list.map(async (apn) => {
    let shape = '';
    try {
      const r = await fetch('/api/parcel-data/' + encodeURIComponent(apn));
      if (r.ok) { const j = await r.json(); shape = j.shape || ''; }
    } catch { /* offline */ }
    const rings = parseWktRings(shape);
    if (rings.length > 0) ringsByApn.push({ apn, rings });
  }));
  if (ringsByApn.length === 0) return null;
  const url = await compositeRings(ringsByApn, opts);
  if (url && !opts.noCache) cacheSet(key, url);
  return url;
}

// Geocode a street address through the /api/geocode proxy (same key pattern as
// /api/staticmap). Returns { lat, lng } for the first result, or null when the
// proxy is unconfigured / offline / no match. Session-cached per address so
// repeated report renders don't re-hit the API.
const geoCache = new Map();
export async function geocodeAddress(address, city = '') {
  const addr = String(address || '').trim();
  if (!addr) return null;
  const cty = String(city || '').trim();
  const key = `${addr}|${cty}`.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  const q = cty ? `${addr}, ${cty}` : addr;
  let loc = null;
  try {
    const r = await fetch('/api/geocode?address=' + encodeURIComponent(q));
    if (r.ok) {
      const j = await r.json();
      const g = j?.results?.[0]?.geometry?.location;
      if (g && Number.isFinite(g.lat) && Number.isFinite(g.lng)) loc = { lat: g.lat, lng: g.lng };
    }
  } catch { /* offline */ }
  geoCache.set(key, loc);
  return loc;
}

// Map of Comparable Sales: the subject + every comp in one composite. Parcels
// with a county APN use their geometry (blue outline + APN label); entries
// without geometry (address-only comps) are geocoded and drawn as red markers.
// `items` is an array of { apn, address, city }. Returns a PNG data URL, or
// null when nothing resolves. Cached on the item list like compositeParcelMap.
// `opts` (e.g. { padding, street }) is forwarded to compositeRings and folded
// into the cache key so a different framing/layer never reuses a stale image.
export async function compositeSalesMap(items, opts = {}) {
  const list = (items || []).filter((it) =>
    it && (String(it.apn || '').trim() || String(it.address || '').trim()));
  if (list.length === 0) return null;
  const key = 'sales|' + list
    .map((it) => `${String(it.apn || '').trim()}:${String(it.address || '').trim()}`)
    .join('_') + '|' + (opts.baseWidth ?? 1200) + '|' + (opts.padding ?? 0.4) + '|' + (opts.street ? 'street' : 'imagery');
  if (!opts.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }
  const ringsByApn = [];
  const points = [];
  await Promise.all(list.map(async (it) => {
    const apn = String(it.apn || '').trim();
    const label = apn ? formatApn(apn) : String(it.address || '').trim();
    if (/^\d+$/.test(apn)) {
      let shape = '';
      try {
        const r = await fetch('/api/parcel-data/' + encodeURIComponent(apn));
        if (r.ok) { const j = await r.json(); shape = j.shape || ''; }
      } catch { /* offline */ }
      const rings = parseWktRings(shape);
      if (rings.length > 0) { ringsByApn.push({ apn, rings }); return; }
    }
    // No APN geometry (or no APN at all) — fall back to geocoding the address.
    const loc = await geocodeAddress(it.address, it.city);
    if (loc) points.push({ label, lng: loc.lng, lat: loc.lat });
  }));
  if (ringsByApn.length === 0 && points.length === 0) return null;
  const url = await compositeRings(ringsByApn, { ...opts, points });
  if (url && !opts.noCache) cacheSet(key, url);
  return url;
}

// Composite a satellite image using an explicit Web-Mercator viewport (the
// bounds of a captured interactive-map view) instead of a parcel-bbox extent.
// `ringsByApn` supplies the outlines + APN labels to draw over the imagery.
// Cached on the rounded bounds + APNs so re-renders don't re-fetch ArcGIS.
export async function compositeBounds(bounds, ringsByApn, opts = {}) {
  if (!Array.isArray(bounds) || bounds.length !== 4) return null;
  const apns = ringsByApn.map((r) => r.apn).sort();
  const key =
    'vb|' + apns.join('_') + '|' +
    bounds.map((b) => Math.round(b * 1e4) / 1e4).join('_') + '|' + (opts.baseWidth ?? 1200);
  if (!opts.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }
  const url = await compositeRings(ringsByApn, { ...opts, bounds });
  if (url && !opts.noCache) cacheSet(key, url);
  return url;
}

// --- interactive parcel map (Leaflet) ---------------------------------------
// Live zoom/pan map for the PIN page: ArcGIS World Imagery + World
// Transportation (street labels) tiles fetched by the browser, the parcel
// polygon overlaid, and a permanent APN label at the centroid. Leaflet is
// vendored locally (wwwroot/lib/leaflet). Returns a wrapper element; call
// the returned `destroy()` when the element leaves the DOM (Leaflet tracks
// window listeners that must be released).
export function interactiveParcelMap(wkt, apn) {
  const wrap = document.createElement('div');
  wrap.className = 'pin-map';
  const canvas = document.createElement('div');
  canvas.className = 'pin-map-canvas';
  wrap.appendChild(canvas);
  const rings = parseWktRings(wkt);
  if (rings.length === 0 || typeof L === 'undefined') {
    canvas.classList.add('pin-map-loading');
    canvas.textContent = 'No parcel geometry available.';
    return { el: wrap, destroy: () => {} };
  }
  const compass = document.createElement('div');
  compass.className = 'pin-map-compass';
  compass.textContent = 'N ▲';
  canvas.appendChild(compass);

  // Leaflet needs a sized container: fitBounds() derives the zoom from the
  // container size, and this element is not in the DOM (size 0) until the PIN
  // page is rendered. Defer map creation until the canvas first reports a
  // non-zero size (ResizeObserver fires on attach; rAF covers the case where
  // it is already attached, e.g. the Refresh button).
  let map = null;
  let ro = null;
  const init = () => {
    if (map) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    if (ro) { ro.disconnect(); ro = null; }
    map = L.map(canvas, { zoomControl: true });
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Imagery © Esri/World Imagery' }).addTo(map);
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }).addTo(map);
    const layers = [];
    for (const ring of rings) {
      // WKT rings are [lng, lat]; Leaflet wants [lat, lng].
      const pts = ring.map(([lng, lat]) => [lat, lng]);
      const poly = L.polygon(pts, {
        color: '#2563eb', weight: 3, opacity: 0.95,
        fillColor: '#2563eb', fillOpacity: 0.28,
      }).addTo(map);
      layers.push(poly);
    }
    // APN label: a plain divIcon (no marker dot) anchored at the pole of
    // inaccessibility (the polygon's visual center) so it sits cleanly inside
    // the shape rather than near an edge. iconSize [0,0] keeps Leaflet from
    // imposing a size; the label centers itself on the point via CSS transform.
    const c = poleOfInaccessibility(rings) || centroid(rings);
    if (c) {
      const icon = L.divIcon({
        className: 'apn-label',
        html: `<div class="apn-label-box">${formatApn(apn)}</div>`,
        iconSize: [0, 0],
      });
      L.marker([c[1], c[0]], { icon, interactive: false, keyboard: false }).addTo(map);
    }
    map.fitBounds(L.featureGroup(layers).getBounds().pad(0.35), { maxZoom: 19 });
    // The container may still be settling its final size (e.g. the Cover tab
    // builds the map in an async callback). invalidateSize() forces Leaflet to
    // recompute the tile grid for the real container size so the satellite base
    // layer isn't left mis-sized/blank.
    map.invalidateSize();
  };
  // Before the map exists, a size change means "now is the time to init".
  // After it exists, a size change (layout shift, pane resize) means Leaflet's
  // tile grid is stale — invalidateSize() recomputes it so tiles stay aligned.
  ro = new ResizeObserver(() => { if (!map) init(); else map.invalidateSize(); });
  ro.observe(canvas);
  requestAnimationFrame(init);

  return {
    el: wrap,
    // The map's current viewport as Web-Mercator bounds [xmin, ymin, xmax,
    // ymax] + zoom, or null until the map is initialized. Used to capture the
    // user's pan/zoom so the report can composite the exact same view.
    getView: () => {
      if (!map) return null;
      const b = map.getBounds();
      const sw = b.getSouthWest(), ne = b.getNorthEast();
      // Web Mercator y is inverted (north = +y), so southwest is the min corner
      // and northeast the max: [xmin, ymin, xmax, ymax].
      return {
        bounds: [mercX(sw.lng), mercY(sw.lat), mercX(ne.lng), mercY(ne.lat)],
        zoom: map.getZoom(),
      };
    },
    destroy: () => {
      if (ro) { ro.disconnect(); ro = null; }
      if (map) { try { map.remove(); } catch { /* already removed */ } map = null; }
    },
  };
}

// --- reverse geocode --------------------------------------------------------
// True street name? Rejects route numbers (I-15, US-60, SR-74, Rte 60),
// all-digit labels (2016, 2064), and the city name itself (Corona).
function isStreetName(name, city) {
  const n = String(name).trim();
  if (n.length < 3) return false;
  if (/^[\d\-. ]+$/.test(n)) return false;
  if (/^(I|II|III|IV|US|SR|CA|S-|Rte|Route|Hwy|Highway)\s*[-.]?\s*\d+/i.test(n)) return false;
  if (city) {
    const c = String(city).trim();
    if (n.toLowerCase() === c.toLowerCase()) return false;
    if (n.length <= c.length + 4 && n.toLowerCase().includes(c.toLowerCase())) return false;
  }
  return true;
}

// Reverse-geocode lat/lng to the nearest street via Nominatim (OpenStreetMap).
// Best-effort: returns null on any failure so callers can degrade gracefully.
export async function reverseGeocode(lat, lng, city) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const url =
    `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&zoom=18`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'AppraisalWorkbench/1.0 (contact: local)' } });
    if (!r.ok) return null;
    const json = await r.json();
    const addr = json?.address;
    if (!addr) return null;
    for (const k of ['road', 'residential', 'pedestrian', 'footway', 'path']) {
      const v = addr[k];
      if (v && isStreetName(v, city)) return v;
    }
    return null;
  } catch { return null; }
}