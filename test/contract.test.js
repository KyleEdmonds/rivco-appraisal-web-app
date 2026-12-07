// ---------------------------------------------------------------------------
// contract.test.js — shape & convention pins for wwwroot/js/core.js
//
// core.test.js exercises each calculator in isolation. These tests guard the
// seams between modules and against silent drift:
//
//  1. ZERO_COMPUTED (computeAppraisal's catch-all fallback) must expose
//     exactly the same keys as a real computation. A drift here changes the
//     report's shape whenever a computation throws — the original income-key
//     bug (ZERO_COMPUTED missing keys computeIncome returns) slipped past 24
//     passing tests because nothing compared the two shapes.
//  2. totalAssessed's finalValue → weightedValue fallback chain.
//  3. effectiveAge — the single helper shared by form.js and report.js.
//  4. overallRate's deduction-ratio convention (deductions ÷ PGI), which is
//     NOT the standard IRV overall rate (NOI ÷ value). Pinned so a future
//     "fix" is a deliberate, reviewed change rather than a silent one.
//
// Run with:  npm test   (→ node --test test/)
// ---------------------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAppraisal, computeIncome, effectiveAge } from '../wwwroot/js/core.js';

// A complete, minimal appraisal (mirrors core.test.js's fixture).
function makeData(overrides = {}) {
  return {
    property: { apn: '123-456', city: 'Corona', address: '123 Main St', effectiveDate: '2024-06-01' },
    improvements: {
      primary: { grossFloorArea: 1000, unitCost: 100, yearBuilt: 2000 },
      outbuildings: [],
    },
    land: { acres: 1, landValue: 50000, siteAreaSqFt: 43560 },
    cost: { physicalDepreciationPct: 0, functionalDepreciation: 0, economicDepreciation: 0, includeInReport: false },
    income: { rentType: 'NNN', pgiPerSf: 1, vcPct: 5, operatingExpensePct: 30, taxRate: 1.1, capRate: 5 },
    sales: { comparables: [] },
    reconciliation: { costWeight: 0, incomeWeight: 0, salesWeight: 100, finalValue: 0 },
    cover: { totalPosted: 0 },
    ...overrides,
  };
}

// --- 1. fallback shape contract ---------------------------------------------

test('computeAppraisal({}) falls back to ZERO_COMPUTED (calculators throw on empty input)', () => {
  // computeCost destructures data.improvements, so {} throws and computeAppraisal
  // returns its catch-all. This is the path the shape tests below rely on.
  const zero = computeAppraisal({});
  assert.equal(zero.totalAssessed, 0);
  assert.equal(zero.sales.count, 0);
});

test('ZERO_COMPUTED exposes exactly the keys a real computation returns', () => {
  const zero = computeAppraisal({});
  const real = computeAppraisal(makeData());
  assert.deepEqual(Object.keys(zero).sort(), Object.keys(real).sort(), 'top-level');
  for (const section of ['cost', 'income', 'sales', 'reconciliation']) {
    assert.deepEqual(Object.keys(zero[section]).sort(), Object.keys(real[section]).sort(), section);
  }
});

test("ZERO_COMPUTED.income matches computeIncome's return shape exactly", () => {
  // The original bug: ZERO_COMPUTED.income drifted from computeIncome's keys,
  // so a thrown computation silently changed the report's income section.
  const zero = computeAppraisal({}).income;
  const real = computeIncome(makeData());
  assert.deepEqual(Object.keys(zero).sort(), Object.keys(real).sort());
});

// --- 2. totalAssessed fallback chain ----------------------------------------

test('totalAssessed falls back to the weighted value when finalValue is unset', () => {
  const data = makeData({
    sales: { comparables: [{ buildingArea: 1000, price: 100000, city: 'Corona', age: 25, saleDate: '2024-01-01' }] },
    reconciliation: { costWeight: 0, incomeWeight: 0, salesWeight: 100, finalValue: 0 },
  });
  const r = computeAppraisal(data);
  assert.equal(r.reconciliation.weightedValue, 100000);
  assert.equal(r.totalAssessed, 100000); // roundTo5000(weightedValue)
});

test('totalAssessed prefers reconciliation.finalValue over the weighted value', () => {
  const data = makeData({
    sales: { comparables: [{ buildingArea: 1000, price: 100000, city: 'Corona', age: 25, saleDate: '2024-01-01' }] },
    reconciliation: { costWeight: 0, incomeWeight: 0, salesWeight: 100, finalValue: 123456 },
  });
  const r = computeAppraisal(data);
  assert.equal(r.reconciliation.weightedValue, 100000);
  assert.equal(r.totalAssessed, 125000); // roundTo5000(finalValue)
});

// --- 3. effectiveAge (shared by form.js + report.js) -------------------------

test('effectiveAge = effective-date year − year built', () => {
  assert.equal(effectiveAge(makeData()), 24); // 2024 − 2000
});

test('effectiveAge is 0 when year built or effective date is missing', () => {
  assert.equal(effectiveAge(makeData({
    improvements: { primary: { yearBuilt: 0 }, outbuildings: [] },
  })), 0);
  assert.equal(effectiveAge(makeData({
    property: { apn: '123-456', city: 'Corona', address: '123 Main St' },
  })), 0);
});

// --- 4. overallRate convention (deductions ÷ PGI, NOT NOI ÷ value) -----------

test('overallRate is total deductions as a % of PGI (NNN: no property taxes)', () => {
  // Pinned convention: (V&C + OpEx + taxes) ÷ PGI. The standard IRV "overall
  // rate" is NOI ÷ value — this app deliberately uses the deduction-ratio
  // reading. Confirm with the appraiser before changing the formula.
  const r = computeIncome(makeData());
  assert.equal(r.totalPgi, 12000);   // 1 $/SF × 1000 SF × 12
  assert.equal(r.vcLoss, 600);       // 5%
  assert.equal(r.operatingExpenses, 3420); // 30% of EGI 11400
  assert.equal(r.propertyTaxes, 0);  // NNN
  assert.equal(r.overallRate, 33.5); // (600 + 3420) / 12000
});

test('overallRate includes landlord-paid taxes for MG / FSG leases', () => {
  const r = computeIncome(makeData({
    income: { rentType: 'MG', pgiPerSf: 1, vcPct: 5, operatingExpensePct: 30, taxRate: 1, capRate: 5 },
  }));
  assert.equal(r.propertyTaxes, 114);          // 1% of EGI 11400
  assert.equal(r.overallRate, 34.45);          // (600 + 3420 + 114) / 12000
});