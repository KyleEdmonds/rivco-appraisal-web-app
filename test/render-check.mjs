// Render check for the report sheet structure: standalone income sheet
// (packet page 11), cost + reconciliation combined sheet, map sheet legend,
// and the data-anchor / data-section scroll targets the left-pane tabs use.
// Run via: npm test  (node --test picks this up as a test file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyParcel, state, hasCostData } from '../wwwroot/js/core.js';

class E {
  constructor(tag) { this.tagName = tag; this.nodeType = 1; this.children = []; this.attrs = {}; this._cls = ''; }
  set className(v) { this._cls = v; }
  get className() { return this._cls; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'class') this._cls = v; }
  append(...cs) { this.children.push(...cs.filter(Boolean)); }
  replaceChildren(...cs) { this.children = cs.filter(Boolean); }
  remove() { /* no-op in the mock DOM */ }
  get classList() {
    const self = this;
    const c = () => self._cls.split(/\s+/).filter(Boolean);
    return {
      contains: (x) => c().includes(x),
      add: (...xs) => { self._cls = [...c(), ...xs].join(' '); },
      remove: (...xs) => { self._cls = c().filter((x) => !xs.includes(x)).join(' '); },
    };
  }
  *walk() { for (const ch of this.children) { yield ch; if (ch.walk) yield* ch.walk(); } }
  qsel(sel) { for (const n of this.walk()) { if (match(n, sel)) return n; } return null; }
}
function match(n, sel) {
  if (!n.attrs) return false; // text nodes
  if (sel.startsWith('[data-anchor=')) {
    const v = sel.match(/="(.+)"/)[1];
    return n.attrs['data-anchor'] === v;
  }
  if (sel.startsWith('.sheet-scale[data-section~=')) {
    const v = sel.match(/~="(.+)"/)[1];
    return n._cls.split(/\s+/).includes('sheet-scale') && (n.attrs['data-section'] || '').split(/\s+/).includes(v);
  }
  return false;
}
const root = new E('div');
globalThis.document = {
  createElement: (t) => new E(t),
  createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  getElementById: (id) => (id === 'report-root' ? root : null),
  querySelector: () => null,
  querySelectorAll: () => [],
};
const { renderReport } = await import('../wwwroot/js/report.js');

const mk = (over) => {
  const d = createEmptyParcel('123');
  d.improvements.primary.grossFloorArea = 1000;
  d.improvements.primary.unitCost = 100;
  d.land.landValue = 50000;
  d.income = { ...d.income, ...(over.income || {}) };
  d.cost = { ...d.cost, ...(over.cost || {}) };
  return d;
};
// Anchors carried by a given sheet-scale node (deep walk — requires the mock
// E to have nodeType so el() keeps element children instead of stringifying).
const anchorsOf = (s) => [...s.walk()].map((c) => c.attrs?.['data-anchor']).filter(Boolean);

test('report sheets: standalone income page + cost/reconciliation page + scroll targets', () => {
  const scenarios = [
    // NNN with the cost approach enabled (includeInReport) so the combined
    // sheet's cost anchor is exercised; MG leaves cost off (the default).
    { label: 'NNN all-approaches', d: mk({ cost: { includeInReport: true } }), sheets: 6, hasIncomeSheet: true },
    { label: 'MG no-cost', d: mk({ cost: { includeInReport: false } }), sheets: 6, hasIncomeSheet: true },
    { label: 'no-income', d: mk({ income: { pgiPerSf: 0 } }), sheets: 5, hasIncomeSheet: false },
  ];
  for (const sc of scenarios) {
    state.data = sc.d;
    renderReport();
    const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
    assert.equal(sheets.length, sc.sheets, `${sc.label}: sheet count`);

    // Scroll targets (same resolution order as scrollToSection: data-anchor
    // first, then the sheet-level data-section word match).
    for (const t of ['income', 'cost', 'reconciliation', 'subject', 'cover']) {
      const found = !!root.qsel(`[data-anchor="${t}"]`)
        || !!root.qsel(`.sheet-scale[data-section~="${t}"]`);
      assert.ok(found, `${sc.label}: scroll target "${t}"`);
    }

    // Standalone income sheet (packet page 11) present only when income data
    // exists, and it carries the single 'income' anchor.
    const incomeSheet = sheets.find((s) => (s.attrs['data-section'] || '') === 'income');
    assert.equal(!!incomeSheet, sc.hasIncomeSheet, `${sc.label}: standalone income sheet presence`);
    if (incomeSheet) assert.deepEqual(anchorsOf(incomeSheet), ['income'], `${sc.label}: income anchors`);

    // The combined sheet keeps cost + reconciliation only — its income anchor
    // moved to the standalone sheet. Its section tag still contains "income"
    // so the Income tab resolves a scroll target even with no income data.
    const combined = sheets.find((s) => (s.attrs['data-section'] || '') === 'income cost reconciliation');
    assert.ok(combined, `${sc.label}: combined sheet present`);
    assert.ok(!anchorsOf(combined).includes('income'), `${sc.label}: combined sheet has no income anchor`);
    const anchors = anchorsOf(combined);
    assert.ok(anchors.includes('reconciliation'), `${sc.label}: combined sheet keeps reconciliation anchor`);
    // The cost anchor appears iff the cost approach is actually used.
    assert.equal(anchors.includes('cost'), hasCostData(sc.d), `${sc.label}: cost anchor iff hasCostData`);
  }
});
