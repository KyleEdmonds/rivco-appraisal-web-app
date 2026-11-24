// Temporary render check for the combined approaches/reconciliation sheet.
import { createEmptyParcel, state } from '../wwwroot/js/core.js';

class E {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this._cls = ''; }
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
const run = (label, d) => {
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  const combined = sheets.find((s) => (s.attrs['data-section'] || '').includes('income'));
  const anchors = [...combined.walk()].map((c) => c.attrs?.['data-anchor']).filter(Boolean);
  const ok = {};
  for (const t of ['income', 'cost', 'reconciliation', 'subject', 'cover']) {
    ok[t] = !!root.qsel(`[data-anchor="${t}"]`) || !!root.qsel(`.sheet-scale[data-section~="${t}"]`);
  }
  console.log(label, JSON.stringify({ sheets: sheets.length, anchors, scrollTargets: ok }));
};
run('NNN all-approaches', mk({}));
run('MG no-cost', mk({ cost: { includeCost: false } }));
run('no-income', mk({ income: { pgiPerSf: 0 } }));
