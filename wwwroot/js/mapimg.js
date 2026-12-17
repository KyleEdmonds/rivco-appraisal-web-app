// mapimg.js — browser-side satellite map compositing + reverse geocode.
//
// Replaces the server-side /api/parcel-image/* and /api/reverse-geocode
// endpoints. The browser fetches the ArcGIS World Imagery (satellite) and
// World Transportation (street labels) PNGs directly — both services send
// `Access-Control-Allow-Origin: *` — draws the parcel outlines + APN labels
// onto a <canvas>, and returns a JPEG data URL. No server image processing and
// no server-side external HTTP calls remain.
//
// The projection, extent math, and drawing parameters mirror the former C#
// implementation (MercX/MercY, MapExtent, Centroid, DrawApnLabel) so the
// composited image is pixel-for-pixel the same.

const MERC_K = 20037508.342789244; // Web Mercator (EPSG:102100) half-world
const ASPECT = 16 / 9;

// Composites are emitted as JPEG, not PNG. Chromium embeds a PNG <img> in the
// printed PDF as FlateDecode raw RGB — roughly 3 bytes/pixel, so a 1525x900
// composite costs ~4 MB of PDF — but passes a JPEG data URL straight through as
// DCTDecode, which is 4-5x smaller for the same pixels. Measured on a full
// report: 4.60 MB -> 2.82 MB. 0.9 is well above the point where the parcel
// outlines, APN pills and pin glyphs show ringing.
const COMPOSITE_MIME = 'image/jpeg';
const COMPOSITE_QUALITY = 0.9;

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

// --- packet-map helpers (pure, unit-tested) ---------------------------------

// Greedy vertical de-collision for label pills. `boxes` are {x, y, w, h} with
// top-left anchoring; returns the adjusted y (top edge) for each box. Overlapping
// pills are pushed apart in alternating down/up steps of one pill height and
// clamped inside [0, H). Best-effort: with enough overlap a pill may still touch
// a neighbor, but the common case (two labels on the same parcel cluster) is
// resolved cleanly instead of printing on top of each other.
export function stackLabels(boxes, H, gap = 3) {
  const hits = (a, b) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const clampY = (y, h) => Math.max(0, Math.min(H - h, y));
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].y - boxes[b].y);
  const placed = [];
  const outY = new Array(boxes.length);
  for (const i of order) {
    const b = boxes[i];
    const step = b.h + gap;
    let y = clampY(b.y, b.h);
    // Try the original spot first, then alternating offsets until clear.
    for (const off of [0, step, -step, 2 * step, -2 * step, 3 * step, -3 * step, 4 * step, -4 * step]) {
      const cand = clampY(b.y + off, b.h);
      if (!placed.some((p) => hits({ x: b.x, y: cand, w: b.w, h: b.h }, p))) { y = cand; break; }
      y = cand; // remember the last clamped attempt as the fallback
    }
    outY[i] = y;
    placed.push({ x: b.x, y, w: b.w, h: b.h });
  }
  return outY;
}

// Web-Mercator meters per canvas pixel at zoom `z` for latitude `lat`
// (the standard 156543.03392 m/px at the equator, scaled by cos(lat) / 2^z).
export function metersPerPixel(z, lat) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);
}

// Largest integer zoom whose Web-Mercator footprint at `lat` still contains a
// `dx`×`dy` meter extent inside a W×H pixel canvas (clamped to Google's
// 1..20 zoom range). Pure — unit-tested without a canvas.
export function fitZoom(dx, dy, W, H, lat) {
  const mpp = Math.max(dx / W, dy / H);
  const z = Math.floor(Math.log2((156543.03392 * Math.cos((lat * Math.PI) / 180)) / mpp));
  return Math.max(1, Math.min(20, z));
}

// Pick the largest round mile value whose scale bar fits `maxPx` at the given
// zoom/latitude. Returns { miles, pixels, text } — the text is the bar label
// ("2 mi", or feet below a mile).
export function scaleBarFor(z, lat, maxPx) {
  const mpp = metersPerPixel(z, lat);
  const NICE = [0.25, 0.5, 1, 2, 5, 10, 20, 50];
  let best = { miles: NICE[0], pixels: (NICE[0] * 1609.344) / mpp };
  for (const mi of NICE) {
    const px = (mi * 1609.344) / mpp;
    if (px <= maxPx) best = { miles: mi, pixels: px };
  }
  const text = best.miles < 1 ? `${Math.round(best.miles * 5280)} ft` : `${best.miles} mi`;
  return { ...best, text };
}

// Format a 9-digit APN with standard dashes (400010006 -> 400-010-006) for
// easier scanning. Non-9-digit values are returned unchanged.
export function formatApn(apn) {
  const s = String(apn ?? '').trim();
  if (/^\d{9}$/.test(s)) return `${s.slice(0, 3)}-${s.slice(3, 6)}-${s.slice(6)}`;
  return s;
}

// Google Static Maps basemap through the /api/staticmap proxy (the API key
// stays server-side — see Program.cs). The size is capped at Google's 640×640
// limit and requested aspect-preserving at scale=2, so the returned image
// covers the canvas at ~2× resolution. Returns { img, z } — the fitted zoom
// drives the scale bar — or null when the proxy is unconfigured/offline so
// the caller can fall back to the ArcGIS street tiles.
async function fetchGoogleBase(W, H, xmin, ymin, xmax, ymax) {
  // The extent arrives in Web-Mercator meters (mapExtent already projected it) —
  // convert back to lng/lat ONCE for the center, and use the meter deltas
  // directly for the zoom. Re-applying mercX/mercY here would double-project.
  const lng = mercToLng((xmin + xmax) / 2);
  const lat = mercToLat((ymin + ymax) / 2);
  const z = fitZoom(xmax - xmin, ymax - ymin, W, H, lat);
  const k = Math.min(640 / W, 640 / H);
  const sw = Math.max(1, Math.floor(W * k));
  const sh = Math.max(1, Math.floor(H * k));
  // Google Static Maps expects center=lat,lng — lng-first is a map error.
  const url = '/api/staticmap?center=' + lat.toFixed(6) + ',' + lng.toFixed(6)
    + '&zoom=' + z + '&size=' + sw + 'x' + sh + '&scale=2&maptype=roadmap&format=png';
  let res;
  try { res = await fetch(url); } catch { return null; }
  if (!res.ok) return null;
  const blob = await res.blob();
  const img = await new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = URL.createObjectURL(blob);
  });
  return img ? { img, z } : null;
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
  // JPEG has no alpha, so paint the page colour first: a tile that fails to
  // fetch would otherwise reach the printed page as a black rectangle.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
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
  return canvas.toDataURL(COMPOSITE_MIME, COMPOSITE_QUALITY);
}

// Assessor-packet style composite for the Map of Comparable Sales sheet.
// `entries` is an ordered array of { kind: 'subject'|'comp', n, label, rings,
// point } — the subject first, comps numbered 1..N. Unlike the satellite GIS
// photo composite, this draws a Google Static Maps road base (via the
// /api/staticmap proxy; ArcGIS street tiles are the offline fallback) with
// packet chrome: numbered dome badges, a north arrow, and a scale bar.
//
// One ROYGBIV color per entry, indexed by the entry's own number (subject = 0 =
// red, comp 1 = orange, …), so a pin's color says which comp it is without a
// legend. The same seven values drive the Locations-table swatches, which
// report.js reads back through packetPinColor().
export const PACKET_PIN_COLORS = [
  '#dc2626', // 0 subject — red
  '#f97316', // 1 orange
  '#eab308', // 2 yellow
  '#16a34a', // 3 green
  '#2563eb', // 4 blue
  '#4f46e5', // 5 indigo
  '#9333ea', // 6 violet
];
export function packetPinColor(n) {
  const i = Number.isFinite(n) ? Math.abs(Math.round(n)) : 0;
  return PACKET_PIN_COLORS[i % PACKET_PIN_COLORS.length];
}
// amt > 0 lightens toward white, amt < 0 darkens toward black. Used for the
// dome's gradient stops, which have to be derived from the pin color rather
// than hardcoded so a new palette entry still shades correctly.
function shadeHex(hex, amt) {
  const v = parseInt(hex.slice(1), 16);
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) =>
    Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt)));
  return `rgb(${ch[0]},${ch[1]},${ch[2]})`;
}
const PACKET_INK = '#0f172a';

// Mutates `pts` in place so no two badges land on top of each other. Each point
// closer than `gap` to an earlier one is pushed away along the vector between
// them (a golden-angle bearing when they are exactly coincident), then clamped
// back inside the canvas. Bounded passes keep it cheap and deterministic — the
// realistic input is five entries.
const GOLDEN_ANGLE = 137.508; // deg — bearing for exactly-coincident badges
function spreadBadgePts(pts, badgeR, W, H, gap = badgeR * 2.2) {
  if (pts.length < 2) return pts;
  const margin = badgeR + 6;
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 1; i < pts.length; i++) {
      for (let j = 0; j < i; j++) {
        let dx = pts[i][0] - pts[j][0];
        let dy = pts[i][1] - pts[j][1];
        let d = Math.hypot(dx, dy);
        if (d >= gap) continue;
        if (d < 1e-6) {
          const ang = (i * GOLDEN_ANGLE) * Math.PI / 180;
          dx = Math.cos(ang); dy = Math.sin(ang); d = 1;
        }
        const push = (gap - d) / d;
        pts[i][0] += dx * push;
        pts[i][1] += dy * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (const p of pts) {
    p[0] = Math.min(W - margin, Math.max(margin, p[0]));
    p[1] = Math.min(H - margin, Math.max(margin, p[1]));
  }
  return pts;
}

export async function compositePacketMap(entries, { padding = 0.1, baseWidth = 1200, basemap = 'google' } = {}) {
  const usable = entries.filter((e) => (e.rings && e.rings.length > 0) || e.point);
  if (usable.length === 0) return null;
  const allRings = [];
  for (const e of usable) {
    if (e.rings && e.rings.length > 0) allRings.push(...e.rings);
    else allRings.push([[e.point.lng, e.point.lat]]);
  }
  const { xmin, ymin, xmax, ymax, W, H } = mapExtent(allRings, { padding, baseWidth });
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  // Basemap: Google Static Maps through the server-side proxy when configured;
  // ArcGIS street tiles otherwise. The fitted zoom drives the scale bar.
  let baseZ = zoomForWidth(xmin, xmax, W);
  const g = basemap !== 'arcgis'
    ? await fetchGoogleBase(W, H, xmin, ymin, xmax, ymax)
    : null;
  if (g) {
    ctx.drawImage(g.img, 0, 0, W, H);
    baseZ = g.z;
  } else {
    const [minTx, minTy] = tileXY(mercToLng(xmin), mercToLat(ymax), baseZ);
    const [maxTx, maxTy] = tileXY(mercToLng(xmax), mercToLat(ymin), baseZ);
    await drawTiles(ctx, STREET_TILE_URL, xmin, ymin, xmax, ymax, W, H, baseZ, minTx, maxTx, minTy, maxTy);
  }

  const Pt = ([lng, lat]) => {
    const mx = mercX(lng), my = mercY(lat);
    return [(mx - xmin) / (xmax - xmin) * W, (ymax - my) / (ymax - ymin) * H];
  };
  // Numbered badge per entry (no text labels — the parcel table on the sheet
  // carries the APNs). Badge anchor: the parcel's pole of inaccessibility
  // (visual center), or the geocoded point for address-only comps (drawn as a
  // dot in the entry color).
  //
  // There is deliberately no parcel outline. A county-wide comp packet frames at
  // a low zoom (~10) where a parcel measures a few pixels across, so the badge
  // that sits on it covers the outline completely — measured on a real render,
  // the only pixels in the composite matching a pin color were the badge cores.
  // The badge is the location read; sizes are generous for that reason.
  const badgeR = Math.max(14, W * 0.019);
  const anchors = usable.map((e) => {
    if (e.point) return { e, c: [e.point.lng, e.point.lat], dot: true };
    const c = poleOfInaccessibility(e.rings) || centroid(e.rings);
    return { e, c, dot: false };
  }).filter((a) => a.c);
  // Adjacent parcels put their poles of inaccessibility within a few pixels of
  // each other at a packet zoom, so one badge lands squarely on top of the next
  // and disappears — a comp that is on the map but unreadable is worse than no
  // badge, because the reader cannot tell whether it resolved at all. The
  // separation runs in this composite's own pixel space, so the gap tracks the
  // badge size instead of a fixed degree offset that would vanish at a different
  // zoom.
  const pts = anchors.map((a) => Pt(a.c));
  spreadBadgePts(pts, badgeR, W, H);
  // Two passes: every shadow first, then every dome. Drawing them per-pin would
  // let one pin's cast shadow darken the neighbor sitting just below it.
  for (const [idx, a] of anchors.entries()) {
    const [px, py] = pts[idx];
    drawPinShadow(ctx, px, py, a.dot ? badgeR * 0.6 : badgeR);
  }
  anchors.forEach((a, idx) => {
    const [px, py] = pts[idx];
    const hex = packetPinColor(a.e.n);
    const r = a.dot ? badgeR * 0.6 : badgeR;
    drawDomePin(ctx, px, py, r, hex);
    if (!a.dot) {
      ctx.font = `bold ${Math.round(r * 1.05)}px 'Inter', 'Segoe UI', system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Dark halo under the white glyph: the yellow pin is light enough that
      // white-on-yellow alone disappears at packet size.
      ctx.lineWidth = Math.max(2, r * 0.22);
      ctx.strokeStyle = 'rgba(15,23,42,0.85)';
      ctx.lineJoin = 'round';
      const glyph = a.e.kind === 'subject' ? 'S' : String(a.e.n);
      ctx.strokeText(glyph, px, py + r * 0.06);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(glyph, px, py + r * 0.06);
    }
  });
  drawPacketChrome(ctx, W, H, baseZ, (ymin + ymax) / 2);
  return canvas.toDataURL(COMPOSITE_MIME, COMPOSITE_QUALITY);
}

// A soft ellipse under the pin, offset down-right as if lit from the upper left.
// Flat circles read as stickers on the basemap; the shadow is what makes the
// pin sit on the ground.
function drawPinShadow(ctx, px, py, r) {
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(px + r * 0.22, py + r * 1.35, r * 0.95, r * 0.34, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,23,42,0.30)';
  ctx.fill();
  ctx.restore();
}

// A sphere: radial gradient from a lit upper-left highlight through the pin
// color to a darkened lower-right limb, plus a dark rim and a specular dot.
function drawDomePin(ctx, px, py, r, hex) {
  const g = ctx.createRadialGradient(
    px - r * 0.34, py - r * 0.4, r * 0.08,
    px, py, r * 1.02,
  );
  g.addColorStop(0, shadeHex(hex, 0.62));
  g.addColorStop(0.42, hex);
  g.addColorStop(1, shadeHex(hex, -0.48));
  ctx.beginPath();
  ctx.arc(px, py, r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, r * 0.13);
  ctx.strokeStyle = 'rgba(15,23,42,0.55)';
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(px - r * 0.33, py - r * 0.4, r * 0.3, r * 0.19, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.fill();
}

// North arrow (top-right) and scale bar (bottom-right) — the chrome that makes
// a composite read as a county assessor packet map.
//
// There is no color legend. Each pin carries its own entry number and its own
// ROYGBIV color, and the Locations table below the map repeats that color as a
// swatch, so a key would only restate what is already on the page — and a
// near-opaque box anywhere on the map risks covering the very comps it is
// meant to explain.
function drawPacketChrome(ctx, W, H, z, centerLat) {
  const font = Math.max(13, W * 0.0145);
  ctx.save();
  ctx.font = `bold ${font}px 'Inter', 'Segoe UI', system-ui, sans-serif`;
  const ah = font * 2.2;
  const bar = scaleBarFor(z, centerLat, W * 0.18);
  const barX1 = W - 18, barX0 = barX1 - bar.pixels, barY = H - 22;
  // --- north arrow ---
  const nx = W - 34, ny = 18;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(nx - font * 0.9, ny - 6, font * 1.8, ah + font + 12, 4);
  else ctx.rect(nx - font * 0.9, ny - 6, font * 1.8, ah + font + 12);
  ctx.fill();
  ctx.strokeStyle = PACKET_INK;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(nx, ny);
  ctx.lineTo(nx - font * 0.55, ny + ah * 0.62);
  ctx.lineTo(nx + font * 0.55, ny + ah * 0.62);
  ctx.closePath();
  ctx.fillStyle = PACKET_INK;
  ctx.fill();
  ctx.font = `bold ${font}px 'Inter', 'Segoe UI', system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('N', nx, ny + ah * 0.62 + 2);
  // --- scale bar ---
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(barX0 - 8, barY - font - 10, bar.pixels + 16, font + 22, 4);
  else ctx.rect(barX0 - 8, barY - font - 10, bar.pixels + 16, font + 22);
  ctx.fill();
  ctx.strokeStyle = PACKET_INK;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(barX0, barY);
  ctx.lineTo(barX1, barY);
  ctx.moveTo(barX0, barY - 5);
  ctx.lineTo(barX0, barY + 5);
  ctx.moveTo(barX1, barY - 5);
  ctx.lineTo(barX1, barY + 5);
  ctx.stroke();
  ctx.font = `bold ${font}px 'Inter', 'Segoe UI', system-ui, sans-serif`;
  ctx.fillStyle = PACKET_INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(bar.text, (barX0 + barX1) / 2, barY - 4);
  ctx.restore();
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

// Geocode a street address for the comp map. Primary: the /api/geocode proxy
// (Google, same key pattern as /api/staticmap). Fallback: the keyless ArcGIS
// World Geocoder (findAddressCandidates), which places out-of-county /
// address-only comps even when the Google key is referer-restricted or unset —
// Google answers such keys with HTTP 200 + REQUEST_DENIED (an empty result, not
// a throw), so the fallback engages automatically and Google takes over again
// the moment the key is fixed. Returns { lat, lng } for the best match, or null
// when nothing resolves. Session-cached per address so repeated report renders
// don't re-hit the APIs.
const geoCache = new Map();

// California bounding box (mirrors the legacy VBA sanity check): rejects a wild
// geocode before it can blow the comp-map bbox to globe size. Covers all of
// California with margin.
const CA_BBOX = { latMin: 32, latMax: 42, lonMin: -125, lonMax: -114 };
// Minimum ArcGIS match score (0..100) to trust a candidate; a low score means
// the geocoder only loosely matched the address. Only applied when a score is
// present, so a scoreless response is never rejected on this alone.
const ARC_MIN_SCORE = 60;

// Pure: parse an ArcGIS findAddressCandidates response into { lat, lng } or
// null, applying the CA bbox + minimum-score gates. Unit-tested.
export function parseArcGISCandidate(json) {
  const c = json?.candidates?.[0];
  if (!c || !c.location) return null;
  const lng = c.location.x;
  const lat = c.location.y;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (typeof c.score === 'number' && c.score < ARC_MIN_SCORE) return null;
  if (lat < CA_BBOX.latMin || lat > CA_BBOX.latMax) return null;
  if (lng < CA_BBOX.lonMin || lng > CA_BBOX.lonMax) return null;
  return { lat, lng };
}

// Keyless ArcGIS World Geocoder fallback (no API key; CORS-enabled for the
// loopback origin, same direct-fetch pattern as reverseGeocode below). Returns
// { lat, lng } or null on any failure.
async function geocodeArcGIS(address, city = '') {
  const addr = String(address || '').trim();
  if (!addr) return null;
  const cty = String(city || '').trim();
  const q = cty ? `${addr}, ${cty}` : addr;
  const url = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/'
    + 'findAddressCandidates?SingleLine=' + encodeURIComponent(q) + '&maxLocations=1&f=json';
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return parseArcGISCandidate(await r.json());
  } catch { return null; }
}

export async function geocodeAddress(address, city = '') {
  const addr = String(address || '').trim();
  if (!addr) return null;
  const cty = String(city || '').trim();
  const key = `${addr}|${cty}`.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  const q = cty ? `${addr}, ${cty}` : addr;
  // Primary: Google via the server-side /api/geocode proxy.
  let loc = null;
  try {
    const r = await fetch('/api/geocode?address=' + encodeURIComponent(q));
    if (r.ok) {
      const j = await r.json();
      const g = j?.results?.[0]?.geometry?.location;
      if (g && Number.isFinite(g.lat) && Number.isFinite(g.lng)) loc = { lat: g.lat, lng: g.lng };
    }
  } catch { /* offline */ }
  // Fallback: keyless ArcGIS (out-of-county / address-only comps).
  if (!loc) loc = await geocodeArcGIS(addr, cty);
  geoCache.set(key, loc);
  return loc;
}

// --- shared sales-entry resolution ------------------------------------------
// Resolve the subject + comps into ordered map entries: { kind, n, label, addr,
// rings, point }. Entries with a numeric county APN use their WKT geometry from
// /api/parcel-data; entries without geometry (address-only comps) are geocoded
// through /api/geocode and carry a point. Shared by the map composite
// (compositeSalesMap) and the distance table (salesDistancesMiles) so the pins
// and the mile figures resolve anchors identically. Order is preserved
// (Promise.all results, not completion order) so the subject stays first and
// comp numbers match the Locations table.
export async function resolveSalesEntries(items) {
  const list = (items || []).filter((it) =>
    it && (String(it.apn || '').trim() || String(it.address || '').trim()));
  if (list.length === 0) return [];
  const resolved = await Promise.all(list.map(async (it, i) => {
    const apn = String(it.apn || '').trim();
    const addr = String(it.address || '').trim();
    const entry = {
      kind: i === 0 ? 'subject' : 'comp', n: i,
      label: apn ? formatApn(apn) : addr, addr,
      rings: null, point: null,
    };
    if (/^\d+$/.test(apn)) {
      let shape = '';
      try {
        const r = await fetch('/api/parcel-data/' + encodeURIComponent(apn));
        if (r.ok) { const j = await r.json(); shape = j.shape || ''; }
      } catch { /* offline */ }
      const rings = parseWktRings(shape);
      if (rings.length > 0) { entry.rings = rings; return entry; }
    }
    // No APN geometry (or no APN at all) — fall back to geocoding the address.
    const loc = await geocodeAddress(it.address, it.city);
    if (loc) { entry.point = { lng: loc.lng, lat: loc.lat }; return entry; }
    return null;
  }));
  return resolved.filter(Boolean);
}

// Great-circle distance in km (haversine). Used by sanitizeEntries.
function haversineKm(a, b) {
  const R = 6371.0088;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Median of a numeric array (middle value; average of the two middle values
// for even lengths). Robust anchor for the outlier filter below.
function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Guard against the world-map bug class: a single wild coordinate (bad
// address-only geocode, or an APN whose shape is empty and falls into the
// geocode path) blows the bbox to globe size. Drop any entry whose anchor
// (ring centroid or geocoded point) sits farther than `maxKm` from the median
// anchor — a comp packet never spans more than ~150 km. Pure + unit-tested.
export function sanitizeEntries(entries, maxKm = 150) {
  const anchorOf = (e) => {
    if (e.rings && e.rings.length > 0) return centroid(e.rings);
    if (e.point) return [e.point.lng, e.point.lat];
    return null;
  };
  const clamp = (a) => [
    Math.max(-180, Math.min(180, a[0])),
    Math.max(-90, Math.min(90, a[1])),
  ];
  const anchors = [];
  for (const e of entries || []) {
    const a = anchorOf(e);
    if (a && Number.isFinite(a[0]) && Number.isFinite(a[1])) anchors.push(clamp(a));
  }
  if (anchors.length === 0) return [];
  const med = [median(anchors.map((a) => a[0])), median(anchors.map((a) => a[1]))];
  return (entries || []).filter((e) => {
    const a = anchorOf(e);
    if (!a || !Number.isFinite(a[0]) || !Number.isFinite(a[1])) return false;
    return haversineKm(clamp(a), med) <= maxKm;
  });
}

// Great-circle distance from the subject anchor to each entry, in miles.
// Pure + unit-tested: the Locations table's "Distance from Subject" row reads
// these. The subject is always 0; a comp without a resolvable anchor (or any
// entry missing an anchor) reports null so the cell renders an em dash.
// Reuses the same anchor logic as sanitizeEntries (ring centroid, else the
// sanitized point), so the reported distance matches the plotted pin.
export function entryDistancesMiles(entries) {
  const anchorOf = (e) => {
    if (e.rings && e.rings.length > 0) return centroid(e.rings);
    if (e.point && Number.isFinite(e.point.lng) && Number.isFinite(e.point.lat)) {
      return [e.point.lng, e.point.lat];
    }
    return null;
  };
  const subj = (entries || []).find((e) => e.kind === 'subject');
  const sa = subj ? anchorOf(subj) : null;
  return (entries || []).map((e) => {
    if (!sa) return null; // no subject anchor — nothing to measure from
    const a = anchorOf(e);
    if (!a) return null;
    return Math.round(haversineKm(sa, a) / 1.609344 * 10) / 10;
  });
}

// Distance row source for the report's Locations table: resolves the same
// subject + comp anchors the map pins use (APN geometry, else geocode) and
// returns the per-entry great-circle distance from the subject, in miles.
// Session-cached (bounded LRU) so repeated report renders don't re-hit the
// parcel-data / geocode endpoints. Returns nulls for entries that never
// resolve; the caller renders those as an em dash.
const distCache = new Map();
const DIST_CACHE_MAX = 12;
function distCacheKey(items) {
  return (items || [])
    .map((it) => `${String(it.apn || '').trim()}|${String(it.address || '').trim()}`)
    .join(';');
}
export async function salesDistancesMiles(items) {
  const key = distCacheKey(items);
  if (distCache.has(key)) {
    const v = distCache.get(key);
    distCache.delete(key); distCache.set(key, v); // touch (LRU)
    return v;
  }
  let miles = null;
  try { miles = entryDistancesMiles(sanitizeEntries(await resolveSalesEntries(items))); }
  catch { miles = null; }
  if (distCache.has(key)) distCache.delete(key);
  distCache.set(key, miles);
  while (distCache.size > DIST_CACHE_MAX) distCache.delete(distCache.keys().next().value);
  return miles;
}

// Map of Comparable Sales: the subject + every comp in one composite. Each item
// gets its own ROYGBIV color keyed to its position (subject = red + "S" badge,
// comp 1 = orange, comp 2 = yellow, …) so the outline, the dome badge, and the
// matching swatch in the Locations table all read as the same parcel. Entries
// with a county APN use their geometry; entries without geometry (address-only
// comps) are geocoded and drawn as colored dots. `items` is an array of
// { apn, address, city }. Returns a PNG data URL, or null when nothing
// resolves. Cached on the item list like compositeParcelMap. `opts` (e.g.
// { padding, street, packet }) is forwarded to the renderer and folded into the
// cache key so a different framing/layer never reuses a stale image. With
// `packet: true` the assessor-packet chrome (north arrow, scale bar, dome
// badges) is drawn; without it the map keeps the plain outline+label look used
// by older callers.
export async function compositeSalesMap(items, opts = {}) {
  const list = (items || []).filter((it) =>
    it && (String(it.apn || '').trim() || String(it.address || '').trim()));
  if (list.length === 0) return null;
  const key = 'sales|' + list
    .map((it) => `${String(it.apn || '').trim()}:${String(it.address || '').trim()}`)
    .join('_') + '|' + (opts.baseWidth ?? 1200) + '|' + (opts.padding ?? 0.4) + '|' +
    (opts.street ? 'street' : 'imagery') + '|' + (opts.packet ? 'packet' : 'plain') +
    '|' + (opts.basemap ?? 'google');
  if (!opts.noCache) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }
  const entries = sanitizeEntries(await resolveSalesEntries(list));
  if (entries.length === 0) return null;
  const url = opts.packet
    ? await compositePacketMap(entries, opts)
    : await compositeRings(
        entries.filter((e) => e.rings).map((e) => ({ apn: e.label, rings: e.rings })),
        { ...opts, points: entries.filter((e) => e.point).map((e) => ({ label: e.label, ...e.point })) },
      );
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