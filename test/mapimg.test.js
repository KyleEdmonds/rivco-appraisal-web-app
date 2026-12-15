// mapimg.test.js — unit tests for the pure geometry/chrome helpers in
// wwwroot/js/mapimg.js (label de-collision + scale bar math).
//
// Run with:  npm test   (→ node --test test/)
// ---------------------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stackLabels, metersPerPixel, scaleBarFor, formatApn, fitZoom,
  sanitizeEntries, parseArcGISCandidate, entryDistancesMiles } from '../wwwroot/js/mapimg.js';

test('stackLabels: overlapping pills are pushed apart and stay inside the frame', () => {
  const H = 200;
  const boxes = [
    { x: 10, y: 90, w: 80, h: 20 },
    { x: 10, y: 90, w: 80, h: 20 }, // identical spot → must be de-collided
  ];
  const ys = stackLabels(boxes, H);
  assert.notEqual(ys[0], ys[1], 'identical pills separated');
  for (const y of ys) {
    assert.ok(y >= 0 && y + 20 <= H, `pill stays inside frame (y=${y})`);
  }
  // The two pills must not overlap after stacking.
  assert.ok(Math.abs(ys[0] - ys[1]) >= 20, 'stacked pills do not overlap');
});

test('stackLabels: non-overlapping pills keep their positions', () => {
  const boxes = [
    { x: 0, y: 10, w: 50, h: 16 },
    { x: 0, y: 100, w: 50, h: 16 },
  ];
  const ys = stackLabels(boxes, 300);
  assert.deepEqual(ys, [10, 100]);
});

test('stackLabels: clamps pills that would fall outside the frame', () => {
  const H = 100;
  const boxes = [
    { x: 0, y: 95, w: 40, h: 20 }, // near the bottom edge
    { x: 0, y: 95, w: 40, h: 20 },
  ];
  const ys = stackLabels(boxes, H);
  for (const y of ys) assert.ok(y >= 0 && y + 20 <= H, `clamped inside frame (y=${y})`);
});

test('metersPerPixel: shrinks with zoom and matches the equator constant', () => {
  assert.ok(Math.abs(metersPerPixel(0, 0) - 156543.03392) < 1e-6);
  assert.ok(metersPerPixel(12, 33.8) < metersPerPixel(11, 33.8));
  assert.ok(metersPerPixel(12, 33.8) > 0);
});

test('scaleBarFor: picks the largest round mile value that fits the bar', () => {
  // Riverside County latitude at zoom 12: ~31.8 m/px → 2 mi ≈ 101 px, 5 mi ≈ 253 px.
  const bar = scaleBarFor(12, 33.8, 180);
  assert.equal(bar.miles, 2);
  assert.equal(bar.text, '2 mi');
  assert.ok(bar.pixels > 0 && bar.pixels <= 180);
  // A very tight maxPx falls back to the smallest round value.
  const tiny = scaleBarFor(12, 33.8, 10);
  assert.equal(tiny.miles, 0.25);
  assert.equal(tiny.text, '1320 ft');
});

test('fitZoom: chosen zoom keeps the extent inside the canvas', () => {
  // ~1 km × 0.5 km extent at Riverside latitude on a 1200×800 canvas.
  const z = fitZoom(1000, 500, 1200, 800, 33.8);
  const mpp = metersPerPixel(z, 33.8);
  assert.ok(mpp * 1200 >= 1000, 'width fits at chosen zoom');
  assert.ok(mpp * 800 >= 500, 'height fits at chosen zoom');
  // One zoom level tighter must overflow (fitZoom picks the largest fitting z).
  const tighter = metersPerPixel(z + 1, 33.8);
  assert.ok(tighter * 1200 < 1000 || tighter * 800 < 500, 'next zoom up overflows');
});

test('fitZoom: clamps to the 1..20 Google zoom range', () => {
  assert.equal(fitZoom(1e9, 1e9, 100, 100, 0), 1);
  assert.equal(fitZoom(1, 1, 4000, 4000, 0), 20);
});

test('formatApn: dashes 9-digit APNs and passes others through', () => {
  assert.equal(formatApn('400010006'), '400-010-006');
  assert.equal(formatApn('123456789'), '123-456-789');
  assert.equal(formatApn('ABC'), 'ABC');
  assert.equal(formatApn(''), '');
});

// --- live comp map helpers (sanitizeEntries) ---------------------------------

test('sanitizeEntries: drops wild anchors, keeps the local cluster', () => {
  const pt = (lng, lat) => ({ kind: 'comp', n: 0, label: 'x', addr: '', rings: null, point: { lng, lat } });
  const entries = [
    pt(-117.4, 33.9),
    pt(-117.3, 33.95),
    pt(2.35, 48.85), // Paris — a wild geocode, far beyond any comp packet
  ];
  const kept = sanitizeEntries(entries, 150);
  assert.equal(kept.length, 2, 'wild anchor dropped');
  assert.deepEqual(kept.map((e) => e.point), [{ lng: -117.4, lat: 33.9 }, { lng: -117.3, lat: 33.95 }]);
});

test('sanitizeEntries: clamps out-of-range coordinates instead of poisoning the median', () => {
  const pt = (lng, lat) => ({ kind: 'comp', n: 0, label: 'x', addr: '', rings: null, point: { lng, lat } });
  const entries = [
    pt(-117.4, 33.9),
    pt(-117.35, 33.92),
    pt(999, -999), // clamps to (180, -90) — still ~13,000 km from the median
  ];
  const kept = sanitizeEntries(entries, 150);
  assert.equal(kept.length, 2, 'clamped wild anchor dropped, cluster kept');
});

test('sanitizeEntries: ring anchors use the ring centroid', () => {
  const ring = [[[-117.4, 33.9], [-117.39, 33.9], [-117.39, 33.91], [-117.4, 33.9]]];
  const entries = [
    { kind: 'subject', n: 0, label: 's', addr: '', rings: ring, point: null },
    { kind: 'comp', n: 1, label: 'c', addr: '', rings: null, point: { lng: -117.35, lat: 33.92 } },
    { kind: 'comp', n: 2, label: 'w', addr: '', rings: null, point: { lng: -100, lat: 40 } },
  ];
  const kept = sanitizeEntries(entries, 150);
  assert.equal(kept.length, 2, 'distant point dropped, ring + local comp kept');
  assert.equal(kept[0].label, 's');
});

test('sanitizeEntries: entries without any anchor are dropped', () => {
  const entries = [
    { kind: 'subject', n: 0, label: 's', addr: '', rings: null, point: null },
    { kind: 'comp', n: 1, label: 'c', addr: '', rings: null, point: { lng: -117.4, lat: 33.9 } },
  ];
  const kept = sanitizeEntries(entries, 150);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].label, 'c');
});

// --- distance-from-subject math (entryDistancesMiles) ------------------------

test('entryDistancesMiles: subject is 0, comps measure from the subject anchor', () => {
  const ring = [[[-117.4, 33.9], [-117.39, 33.9], [-117.39, 33.91], [-117.4, 33.9]]];
  const entries = [
    { kind: 'subject', n: 0, label: 's', addr: '', rings: ring, point: null },
    // ~9.3 km due east of the subject centroid → ~5.8 mi.
    { kind: 'comp', n: 1, label: 'c1', addr: '', rings: null, point: { lng: -117.3, lat: 33.9 } },
    // ~11.1 km due north → ~6.9 mi.
    { kind: 'comp', n: 2, label: 'c2', addr: '', rings: null, point: { lng: -117.4, lat: 34.0 } },
  ];
  const miles = entryDistancesMiles(entries);
  assert.equal(miles.length, 3);
  assert.equal(miles[0], 0, 'subject distance is 0');
  assert.ok(miles[1] > 5 && miles[1] < 7, `comp 1 ≈ 5.8 mi (got ${miles[1]})`);
  assert.ok(miles[2] > 6 && miles[2] < 8, `comp 2 ≈ 6.9 mi (got ${miles[2]})`);
});

test('entryDistancesMiles: unresolvable anchors report null (em dash)', () => {
  const entries = [
    { kind: 'subject', n: 0, label: 's', addr: '', rings: null, point: null }, // no anchor
    { kind: 'comp', n: 1, label: 'c', addr: '', rings: null, point: null },
  ];
  const miles = entryDistancesMiles(entries);
  assert.deepEqual(miles, [null, null], 'no subject anchor → every distance is null');
});
// --- ArcGIS geocode fallback parser (parseArcGISCandidate) ------------------

test('parseArcGISCandidate: reads the top candidate location (x=lng, y=lat)', () => {
  const json = {
    spatialReference: { wkid: 4326 },
    candidates: [{ address: 'x', location: { x: -117.027, y: 34.899 }, score: 99.5 }],
  };
  assert.deepEqual(parseArcGISCandidate(json), { lat: 34.899, lng: -117.027 });
});

test('parseArcGISCandidate: empty / missing candidates return null', () => {
  assert.equal(parseArcGISCandidate({ candidates: [] }), null);
  assert.equal(parseArcGISCandidate({}), null);
  assert.equal(parseArcGISCandidate(null), null);
  assert.equal(parseArcGISCandidate({ candidates: [{ location: null }] }), null);
});

test('parseArcGISCandidate: rejects coordinates outside the California bbox', () => {
  const out = (lat, lng) => ({ candidates: [{ location: { x: lng, y: lat }, score: 90 }] });
  assert.equal(parseArcGISCandidate(out(48.85, 2.35)), null, 'Paris rejected');
  assert.equal(parseArcGISCandidate(out(30.0, -117.0)), null, 'lat below 32 rejected');
  assert.equal(parseArcGISCandidate(out(34.0, -113.0)), null, 'lon east of -114 rejected');
  // A valid in-CA point still passes.
  assert.deepEqual(parseArcGISCandidate(out(33.9, -117.4)), { lat: 33.9, lng: -117.4 });
});

test('parseArcGISCandidate: rejects a low match score but trusts a scoreless response', () => {
  const low = { candidates: [{ location: { x: -117.4, y: 33.9 }, score: 20 }] };
  assert.equal(parseArcGISCandidate(low), null, 'score 20 < 60 rejected');
  const noScore = { candidates: [{ location: { x: -117.4, y: 33.9 } }] };
  assert.deepEqual(parseArcGISCandidate(noScore), { lat: 33.9, lng: -117.4 },
    'no score field → not rejected on score alone');
});

test('parseArcGISCandidate: rejects non-finite coordinates', () => {
  const bad = { candidates: [{ location: { x: 'abc', y: 33.9 }, score: 90 }] };
  assert.equal(parseArcGISCandidate(bad), null);
});
