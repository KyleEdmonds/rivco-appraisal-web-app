// Render check for the report sheet structure: cost sheet, income +
// reconciliation sheet, map sheet legend, and the data-anchor / data-section
// scroll targets the left-pane tabs use.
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
  get isConnected() { return true; } // mock nodes are always "attached"
  querySelectorAll(sel) {
    // Minimal support for the report's async distance-row fill: only the
    // 'td.loc-dist' selector is used (to find the distance cells to write into).
    const m = /^td\.([\w-]+)$/.exec(sel);
    if (!m) return [];
    const out = [];
    for (const n of this.walk()) {
      if (n.nodeType === 1 && n._cls.split(/\s+/).includes(m[1])) out.push(n);
    }
    return out;
  }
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
// Minimal comparable mirroring newComp() (form.js): every field the comp detail
// sheet reads is present and defaulted, photos empty so no image resolution runs.
const mkComp = (over = {}) => ({
  id: `comp-test-${Math.random().toString(36).slice(2, 7)}`,
  parcel: '', address: '', city: '', saleDate: '', price: 0,
  age: 0, yearBuilt: 0, quality: '', condition: '', landArea: 0, buildingArea: 0,
  clearHeight: 0, zoning: '', propertyType: '',
  adjBuildingSize: 0, adjLocation: 0, adjCornerSite: 0, adjAge: 0,
  adjQuality: 0, adjCondition: 0, adjTenantsUse: 0, adjOccupancy: 0,
  adjLandBldgRatio: 0, adjFreeway: 0, adjMarketConditions: 0, adjConditionOfSale: 0,
  photos: [],
  ...over,
});
// Anchors carried by a given sheet-scale node (deep walk — requires the mock
// E to have nodeType so el() keeps element children instead of stringifying).
const anchorsOf = (s) => [...s.walk()].map((c) => c.attrs?.['data-anchor']).filter(Boolean);
// Concatenated text of a subtree (element + text nodes), for label assertions.
const textOf = (n) => [...n.walk()].map((c) => (c.nodeType === 3 ? c.textContent : '')).join(' ');

test('report sheets: cost page + income/reconciliation page + scroll targets', () => {
  const scenarios = [
    // NNN with the cost approach enabled (includeInReport) so the cost sheet
    // is exercised; MG leaves cost off (the default).
    { label: 'NNN all-approaches', d: mk({ cost: { includeInReport: true } }), sheets: 6, hasIncomeSheet: true },
    { label: 'MG no-cost', d: mk({ cost: { includeInReport: false } }), sheets: 5, hasIncomeSheet: true },
    { label: 'no-income', d: mk({ income: { pgiPerSf: 0 } }), sheets: 5, hasIncomeSheet: false },
  ];
  for (const sc of scenarios) {
    state.data = sc.d;
    renderReport();
    const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
    assert.equal(sheets.length, sc.sheets, `${sc.label}: sheet count`);

    // Scroll targets (same resolution order as scrollToSection: data-anchor
    // first, then the sheet-level data-section word match). The Cost tab is
    // hidden unless the cost approach is enabled, so 'cost' is only required
    // when cost data exists.
    const targets = hasCostData(sc.d)
      ? ['income', 'cost', 'reconciliation', 'subject', 'cover']
      : ['income', 'reconciliation', 'subject', 'cover'];
    for (const t of targets) {
      const found = !!root.qsel(`[data-anchor="${t}"]`)
        || !!root.qsel(`.sheet-scale[data-section~="${t}"]`);
      assert.ok(found, `${sc.label}: scroll target "${t}"`);
    }

    // The income + reconciliation sheet always renders (reconciliation is the
    // report's final value page). Its section tag contains both words so the
    // Income and Reconciliation tabs resolve a scroll target even when the
    // income section is absent. The 'income' anchor appears iff income data
    // exists.
    const incSheet = sheets.find((s) => (s.attrs['data-section'] || '') === 'income reconciliation');
    assert.ok(incSheet, `${sc.label}: income + reconciliation sheet present`);
    assert.deepEqual(
      anchorsOf(incSheet),
      sc.hasIncomeSheet ? ['income', 'reconciliation'] : ['reconciliation'],
      `${sc.label}: income sheet anchors`,
    );

    // The cost sheet (and its anchor) appears iff the cost approach is used.
    const costSheet = sheets.find((s) => (s.attrs['data-section'] || '') === 'cost');
    assert.equal(!!costSheet, hasCostData(sc.d), `${sc.label}: cost sheet iff hasCostData`);
    if (costSheet) assert.deepEqual(anchorsOf(costSheet), ['cost'], `${sc.label}: cost anchors`);
  }
});

test('report sheets: each comparable detail sheet carries a comp-N scroll anchor', () => {
  const d = mk({});
  d.sales.comparables = [
    mkComp({ parcel: '1141 California Ave', address: '1141 California Ave', city: 'Irvine', price: 250000, buildingArea: 2000 }),
    mkComp({ parcel: '2420 Railroad St', address: '2420 Railroad St', city: 'Corona', price: 180000, buildingArea: 1500 }),
  ];
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  // Only the comp detail sheets carry a wrapper-level data-anchor (el() skips
  // undefined attrs, so the other sheets stay anchor-free). They resolve through
  // the same [data-anchor] lookup scrollToSection uses for the comp sub-tabs.
  const anchored = sheets.filter((s) => s.attrs['data-anchor']);
  assert.deepEqual(anchored.map((s) => s.attrs['data-anchor']), ['comp-0', 'comp-1'], 'comp anchors present in order');
  for (const i of [0, 1]) {
    assert.ok(!!root.qsel(`[data-anchor="comp-${i}"]`), `comp-${i} resolves via data-anchor`);
  }
});

test('report sheets: Locations table spells out Subject / Comparable N with per-column thumbnails', () => {
  const d = mk({});
  d.property.apn = '123-456-789';
  d.property.address = '123 Main St';
  d.property.city = 'Riverside';
  d.sales.comparables = [
    mkComp({ parcel: '111', address: '111 First Ave', city: 'Riverside', price: 250000, buildingArea: 2000 }),
    mkComp({ parcel: '222', address: '222 Second Ave', city: 'Riverside', price: 180000, buildingArea: 1500 }),
  ];
  state.data = d;
  renderReport();
  // The Locations table renders bare (no surrounding cov-box header bar).
  const boxes = [...root.walk()].filter((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes('cov-box'));
  assert.ok(!boxes.some((b) => textOf(b).includes('Locations')), 'Locations cov-box is gone');
  const locBox = [...root.walk()].find((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes('loc-grid'));
  assert.ok(locBox, 'Locations table present');
  const txt = textOf(locBox);
  assert.ok(txt.includes('Subject'), 'Locations box labels the subject row');
  assert.ok(txt.includes('Comparable 1'), 'Locations box spells out Comparable 1');
  assert.ok(txt.includes('Comparable 2'), 'Locations box spells out Comparable 2');
  // Each parcel column has a thumbnail cell (loc-cell-thumb) on top: with no
  // photos it shows the "No image" placeholder, otherwise the resolved first
  // photo from that page.
  const thumbCells = [...locBox.walk()].filter((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes('loc-cell-thumb'));
  assert.ok(thumbCells.length === 3, 'Locations table has one thumbnail cell per column (Subject + 2 Comps)');
  // A leading label column (loc-rowk) names every row: Photo / Parcel # /
  // Address / Distance from Subject.
  for (const label of ['Photo', 'Parcel #', 'Address', 'Distance from Subject']) {
    assert.ok(txt.includes(label), `Locations table labels the "${label}" row`);
  }
  // The Distance from Subject row renders one cell per column (Subject + 2
  // Comps). In this offline harness the anchors never resolve, so the async
  // fill leaves the em-dash placeholders in place. The subject column is
  // blank — its distance from itself is never printed.
  const distCells = [...locBox.walk()].filter((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes('loc-dist'));
  assert.equal(distCells.length, 3, 'Locations table has one distance cell per column');
  assert.equal(textOf(distCells[0]), '', 'Subject distance cell is blank');
  for (const c of distCells.slice(1)) {
    assert.equal(textOf(c), '—', 'Comp distance cells hold the em-dash placeholder');
  }
});

// Income notes lead the income section (right below the "Income Capitalization
// Approach" header) when populated; nothing renders when the field is empty.
test('report income page: income notes are the first section when populated', () => {
  const noteText = 'Rent derived from comparable leases.';
  const d = mk({ income: { pgiPerSf: 5, capRate: 6, incomeNotes: noteText } });
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  const incSheet = sheets.find((s) => (s.attrs['data-section'] || '') === 'income reconciliation');
  assert.ok(incSheet, 'income + reconciliation sheet present');

  const walk = [...incSheet.walk()];
  const firstIdx = (cls) => walk.findIndex((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes(cls));
  const notesIdx = firstIdx('notes');
  const narrativeIdx = firstIdx('narrative');
  assert.ok(notesIdx >= 0, 'income notes paragraph present');
  assert.ok(narrativeIdx >= 0, 'narrative present');
  // Notes lead the section: they come before the narrative.
  assert.ok(notesIdx < narrativeIdx, 'notes precede the narrative');
  assert.ok(textOf(walk[notesIdx]).includes(noteText), 'notes carry the entered text');
});

test('report income page: no income notes block when the field is empty', () => {
  const d = mk({ income: { pgiPerSf: 5, capRate: 6, incomeNotes: '' } });
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  const incSheet = sheets.find((s) => (s.attrs['data-section'] || '') === 'income reconciliation');
  assert.ok(incSheet, 'income + reconciliation sheet present');
  const hasNotes = [...incSheet.walk()].some((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes('notes'));
  assert.ok(!hasNotes, 'no notes block when income notes are empty');
});

// --- appeal pages -------------------------------------------------------------

const mkAppeal = (over = {}) => {
  const d = mk(over);
  d.property.caseType = 'appeal';
  d.property.taxYear = '2025/2026';
  d.improvements.primary.type = 'Industrial / Warehouse';
  d.improvements.primary.yearBuilt = 1990;
  d.improvements.primary.condition = 'Average';
  d.cover.currentRollValue = 20000000;
  d.cover.applicantOpinionValue = 14000000;
  d.cover.assessorOpinionValue = 16000000;
  d.cover.concludedValue = 15700000;
  return d;
};
const sectionOf = (sheets, name) => sheets.find((s) => (s.attrs['data-section'] || '') === name);

test('report appeal: overview + narrative sheets follow the cover', () => {
  const d = mkAppeal({});
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  assert.deepEqual(
    sheets.slice(0, 3).map((s) => s.attrs['data-section']),
    ['cover', 'overview', 'narrative'],
    'appeal pages lead the report',
  );
  // The Overview and Narrative tabs resolve a scroll target by section word.
  for (const t of ['overview', 'narrative']) {
    assert.ok(sectionOf(sheets, t), `scroll target "${t}"`);
  }
});

test('report appeal: the cover mirrors the county packet, not the transfer cover', () => {
  const d = mkAppeal({});
  d.property.appealType = 'proposition8';
  d.cover.caseNumber = '25-03890';
  d.cover.hearingDate = '2026-08-12';
  d.cover.applicant = 'USPF RAILROAD LP';
  d.cover.agent = 'MIKE MARTINEZ';
  state.data = d;
  renderReport();
  const cover = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'cover');
  const hasClass = (cls) => [...cover.walk()].some((n) => n.nodeType === 1 && n._cls.split(/\s+/).includes(cls));
  // The county's own appeal-case cover: seal beside a centered letterhead, then
  // the case facts down the page. No masthead, no footer, no parcel photo.
  for (const cls of ['ap-cover', 'ap-letterhead', 'ap-seal', 'ap-body', 'ap-casenum', 'ap-values']) {
    assert.ok(hasClass(cls), `cover carries .${cls}`);
  }
  for (const cls of ['sheet-masthead', 'sheet-footer', 'cov-photo']) {
    assert.ok(!hasClass(cls), `cover has no .${cls}`);
  }
  const text = textOf(cover);
  assert.ok(text.includes('25-03890'), 'case number');
  assert.ok(text.includes('USPF RAILROAD LP'), 'applicant');
  assert.ok(text.includes('MIKE MARTINEZ'), 'agent');
  // The packet's cover carries three opinions of value, each with its unit rate.
  for (const v of ['20,000,000', '14,000,000', '16,000,000']) {
    assert.ok(text.includes(`$${v}`), `value ${v}`);
  }
  assert.ok(text.includes('/sqft'), 'unit rate beside each value');
  // The concluded value belongs to the overview, not the cover.
  assert.ok(!text.includes('$15,700,000'), 'concluded value stays off the cover');
});

test('report appeal: overview value table carries all four values', () => {
  const d = mkAppeal({});
  state.data = d;
  renderReport();
  const ov = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'overview');
  const text = textOf(ov);
  for (const label of ['Current Roll Value', "Applicant's Opinion of Value", "Assessor's Opinion of Value", 'Concluded Value']) {
    assert.ok(text.includes(label), `overview lists ${label}`);
  }
  assert.ok(text.includes('$20,000,000'), 'current roll value formatted');
  assert.ok(text.includes('$15,700,000'), 'concluded value formatted');
});

test('report appeal: concluded value falls back to the enrolled value', () => {
  const d = mkAppeal({});
  d.cover.concludedValue = 0;
  d.cover.totalPosted = 17500000;
  state.data = d;
  renderReport();
  const ov = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'overview');
  assert.ok(textOf(ov).includes('$17,500,000'), 'enrolled value used when concluded is blank');
});

test('report appeal: narrative generates its sections from the parcel data', () => {
  const d = mkAppeal({});
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  const text = textOf(nar);
  for (const h of ['Introduction', 'Subject Property', 'Valuation', 'Conclusion']) {
    assert.ok(text.includes(h), `narrative has a ${h} section`);
  }
  assert.ok(text.includes('48,336') || text.includes('1,000'), 'narrative quotes the building size');
  assert.ok(text.includes('1990'), 'narrative quotes the year built');
  assert.ok(text.includes('Concluded Value = $15,700,000'), 'narrative closes with the concluded value');
});

test('report appeal: narrative overrides replace the generated sections', () => {
  const d = mkAppeal({});
  d.narrative.introductionOverride = 'CUSTOM INTRODUCTION TEXT';
  d.narrative.conclusionOverride = 'CUSTOM CONCLUSION TEXT';
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  const text = textOf(nar);
  assert.ok(text.includes('CUSTOM INTRODUCTION TEXT'), 'introduction override wins');
  assert.ok(!text.includes('Article XIII'), 'generated introduction is replaced, not appended');
  assert.ok(text.includes('CUSTOM CONCLUSION TEXT'), 'conclusion override wins');
});

test('report appeal: occupant feeds the subject property paragraph', () => {
  const d = mkAppeal({});
  d.narrative.occupant = 'GTR Solutions, Inc.';
  d.narrative.occupantBusiness = 'IT asset disposition';
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  const text = textOf(nar);
  assert.ok(text.includes('GTR Solutions, Inc.'), 'occupant named');
  assert.ok(text.includes('IT asset disposition'), "occupant's business named");
});

test('report appeal: narrative quotes the last sale with a per-sqft figure', () => {
  const d = mkAppeal({});
  d.improvements.primary.grossFloorArea = 48336;
  d.property.saleDate = '2022-03-03';
  d.property.salePrice = 15300000;
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  const text = textOf(nar);
  assert.ok(text.includes('last sold on 03/03/2022 for $15,300,000'), 'date and price quoted');
  assert.ok(text.includes('$317/Sq. Ft.'), 'price per sqft derived from the building area');
});

test('report appeal: no last-sale sentence without both a date and a price', () => {
  const d = mkAppeal({});
  d.property.saleDate = '2022-03-03';
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  assert.ok(!textOf(nar).includes('last sold'), 'date alone does not trigger the sentence');
});

test('report appeal: conclusion names the tax year', () => {
  const d = mkAppeal({});
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  assert.ok(textOf(nar).includes('reduction for the 2025/2026 tax year'), 'tax year named');
});

test('report appeal: the narrative names the selected appeal type', () => {
  const cases = [
    ['proposition8', 'This is a Proposition 8 appeal contesting the roll value for the 2025/2026 tax assessment year.'],
    ['baseYear', 'This is a base-year appeal contesting the roll value for the 2025/2026 tax assessment year.'],
    ['supplemental', 'This is a supplemental appeal contesting the roll value for the 2025/2026 tax assessment year.'],
    ['', 'This is an appeal contesting the roll value for the 2025/2026 tax assessment year.'],
  ];
  for (const [appealType, expected] of cases) {
    const d = mkAppeal({});
    d.property.appealType = appealType;
    state.data = d;
    renderReport();
    const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
    assert.ok(textOf(nar).includes(expected), `appealType "${appealType}" reads "${expected}"`);
  }
});

test('report appeal: a narrative override still wins over the appeal type', () => {
  const d = mkAppeal({});
  d.property.appealType = 'proposition8';
  d.narrative.introductionOverride = 'CUSTOM INTRODUCTION TEXT';
  state.data = d;
  renderReport();
  const nar = sectionOf([...root.children].filter((c) => c._cls.includes('sheet-scale')), 'narrative');
  assert.ok(textOf(nar).includes('CUSTOM INTRODUCTION TEXT'), 'override used');
  assert.ok(!textOf(nar).includes('Proposition 8'), 'generated intro suppressed');
});

test('report: non-appeal cases render no overview or narrative sheet', () => {
  const d = mk({});
  state.data = d;
  renderReport();
  const sheets = [...root.children].filter((c) => c._cls.includes('sheet-scale'));
  assert.equal(sectionOf(sheets, 'overview'), undefined, 'no overview sheet');
  assert.equal(sectionOf(sheets, 'narrative'), undefined, 'no narrative sheet');
});
