// ---------------------------------------------------------------------------
// core.test.js — unit tests for the pure logic in wwwroot/js/core.js
//
// Run with:  npm test   (→  node --test test/)
//
// core.js imports cleanly in Node with no DOM shim (its browser globals are
// only touched inside function bodies), so we import it directly.
// ---------------------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAppraisal, computeSales, computeCost, computeIncome,
  rankCompsBySimilarity, scoreComp, defaultLocationAdjustment, locationAdjAfterCityChange, cityRank,
  defaultAgeAdjustment, applyMateriality, AUTOPOPULATE,
  fmtCurrency, fmtNumber, fmtPct, fmtAcresNum, fmtCurrencyRounded,
  roundTo1000, roundTo5000, floorTo1000, titleCase, normalizeCity, fmtDate, fmtDateMDY, todayISO, compKey,
  salesBasisArea, linkSalesValue, fmtCurrencyExact,
  hasCostData, hasIncomeData, parseWipExport,
} from '../wwwroot/js/core.js';

// --- fixtures --------------------------------------------------------------

// A complete, minimal appraisal data object. Every branch the calculators read
// is present so the pure functions never hit an undefined property.
function makeData(overrides = {}) {
  return {
    property: { apn: '123-456', city: 'Corona', address: '123 Main St' },
    improvements: {
      primary: { grossFloorArea: 1000, unitCost: 100, yearBuilt: 2000 },
      outbuildings: [],
    },
    land: { acres: 1, landValue: 50000, siteAreaSqFt: 43560 },
    cost: { physicalDepreciationPct: 0, functionalDepreciation: 0, economicDepreciation: 0, includeInReport: false },
    income: { rentType: 'NNN', pgiPerSf: 0, vcPct: 0, operatingExpensePct: 0, taxRate: 0, capRate: 0 },
    sales: { comparables: [] },
    cover: { totalPosted: 0 },
    ...overrides,
  };
}

// A comp with the given building area / price and (optionally) adjustments.
function makeComp({ buildingArea = 1000, price = 100000, adj = {}, city = 'Corona', age = 25, saleDate = '2024-01-01' } = {}) {
  return {
    buildingArea, price, city, age, saleDate,
    adjBuildingSize: 0, adjLocation: 0, adjCornerSite: 0, adjAge: 0, adjQuality: 0,
    adjCondition: 0, adjTenantsUse: 0, adjOccupancy: 0, adjLandBldgRatio: 0,
    adjFreeway: 0, adjMarketConditions: 0, adjConditionOfSale: 0,
    ...adj,
  };
}

// --- formatters -------------------------------------------------------------

test('fmtCurrency formats USD with no cents', () => {
  assert.equal(fmtCurrency(1234567), '$1,234,567');
  assert.equal(fmtCurrency(0), '$0');
  assert.equal(fmtCurrency('1000'), '$1,000'); // coerces numeric strings
});

test('fmtNumber adds thousands separators', () => {
  assert.equal(fmtNumber(1234567), '1,234,567');
  assert.equal(fmtNumber(0), '0');
});

test('fmtPct appends % with configurable precision', () => {
  assert.equal(fmtPct(12.345), '12.3%');
  assert.equal(fmtPct(12.345, 2), '12.35%');
  assert.equal(fmtPct(0), '0.0%');
});

test('fmtAcresNum renders acreage', () => {
  assert.equal(fmtAcresNum(1.5), '1.5');
  assert.equal(fmtAcresNum(1234.5678), '1,234.568');
});

test('roundTo1000 / roundTo5000 / fmtCurrencyRounded', () => {
  assert.equal(roundTo1000(12345), 12000);
  assert.equal(roundTo5000(12345), 10000);
  assert.equal(fmtCurrencyRounded(12345), '$12,000');
});

test('floorTo1000 truncates toward zero (packet ROUNDDOWN convention)', () => {
  // Packet page 11: $13,201,755 capitalized → conclusion $13,201,000
  // (ROUNDDOWN to nearest $1,000, NOT nearest-rounding).
  assert.equal(floorTo1000(13201755.43), 13201000);
  assert.equal(floorTo1000(13201999), 13201000);
  assert.equal(floorTo1000(13201000), 13201000);
  assert.equal(floorTo1000(-13201755.43), -13201000); // toward zero, like ROUNDDOWN
  assert.equal(floorTo1000(0), 0);
  assert.equal(floorTo1000('abc'), 0); // safe() coercion
  // Contrast with roundTo1000, which rounds to nearest:
  assert.equal(roundTo1000(13201755.43), 13202000);
});

test('titleCase converts ALL-CAPS to Title Case, leaves mixed case alone', () => {
  assert.equal(titleCase('363 AMERICAN CIR'), '363 American Cir');
  assert.equal(titleCase('Light Industrial'), 'Light Industrial');
  assert.equal(titleCase(''), '');
  assert.equal(titleCase(null), '');
});

test('normalizeCity strips district/year suffixes and title-cases', () => {
  assert.equal(normalizeCity('CORONA NORCO USD'), 'Corona');
  assert.equal(normalizeCity('MORENO VALLEY USD'), 'Moreno Valley');
  assert.equal(normalizeCity('PERRIS 2017'), 'Perris');
  assert.equal(normalizeCity(''), '');
});

test('fmtDate / fmtDateMDY parse ISO dates', () => {
  assert.equal(fmtDate('2024-01-15'), 'Jan 15, 2024');
  assert.equal(fmtDate(''), '—');
  assert.equal(fmtDateMDY('2024-1-5'), '01/05/2024');
  assert.equal(fmtDateMDY(''), '');
});

test('compKey separates two sales of the same parcel', () => {
  assert.notEqual(compKey('211060012', '2026-02-22'), compKey('211060012', '2025-12-30'));
  assert.equal(compKey('211060012', '2026-02-22'), compKey(' 211060012 ', '2026-02-22'));
  assert.equal(compKey('', ''), compKey(null, undefined));
});

test('todayISO returns a valid local YYYY-MM-DD', () => {
  assert.match(todayISO(), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!Number.isNaN(new Date(todayISO()).getTime()));
});

// --- calculators -------------------------------------------------------------

test('computeCost sums improvements, applies depreciation, adds land', () => {
  const data = makeData({
    improvements: {
      primary: { grossFloorArea: 1000, unitCost: 100 },
      outbuildings: [{ grossFloorArea: 500, unitCost: 50 }],
    },
    cost: { physicalDepreciationPct: 10, functionalDepreciation: 5000, economicDepreciation: 2500 },
  });
  const r = computeCost(data);
  assert.equal(r.costNewImprovements, 125000); // 1000*100 + 500*50
  assert.equal(r.physicalDepreciation, 12500);  // 10% of 125000
  assert.equal(r.totalDepreciation, 20000);     // 12500 + 5000 + 2500
  assert.equal(r.depreciatedCost, 105000);
  assert.equal(r.valueByCost, 155000);          // 50000 land + 105000
  assert.equal(r.exactValueByCost, 155000);
});

test('computeCost states the indicated value in round thousands', () => {
  // A unit cost with cents makes the schedule's sum land off a round thousand,
  // so the exact figure has to survive alongside the rounded one.
  const data = makeData({
    improvements: { primary: { grossFloorArea: 1000, unitCost: 100.5 } },
  });
  const r = computeCost(data);
  assert.equal(r.exactValueByCost, 150500);     // 100500 + 50000 land
  assert.equal(r.valueByCost, 151000);
  assert.ok(r.valueByCost % 1000 === 0, 'the carried-forward figure is a round thousand');
});

test('computeIncome walks the income schedule to value (NNN: no taxes)', () => {
  const data = makeData({
    income: { rentType: 'NNN', pgiPerSf: 1, vcPct: 5, operatingExpensePct: 30, taxRate: 1.1, capRate: 5 },
  });
  const r = computeIncome(data);
  assert.equal(r.totalPgi, 12000);              // 1 * 1000 * 12
  assert.equal(r.vcLoss, 600);                  // 5% of 12000
  assert.equal(r.effectiveGrossIncome, 11400);
  assert.equal(r.operatingExpenses, 3420);      // 30% of 11400
  assert.equal(r.propertyTaxes, 0);             // NNN tenants pay taxes
  assert.equal(r.netOperatingIncome, 7980);
  assert.equal(r.overallRate, 33.5);            // (600 + 3420) / 12000
  assert.equal(r.exactValueByIncome, 159600);   // 7980 / 0.05
  assert.equal(r.valueByIncome, 160000);        // stated in round thousands
});

test('computeIncome deducts property taxes for MG / FSG rent types', () => {
  const data = makeData({
    income: { rentType: 'MG', pgiPerSf: 1, vcPct: 5, operatingExpensePct: 30, taxRate: 1, capRate: 5 },
  });
  const r = computeIncome(data);
  assert.equal(r.propertyTaxes, 114);           // 1% of 11400 EGI
  assert.equal(r.netOperatingIncome, 7866);     // 11400 - 3420 - 114
  assert.equal(r.overallRate, 34.45);           // (600 + 3420 + 114) / 12000
  assert.equal(r.exactValueByIncome, 157320);   // 7866 / 0.05
  assert.equal(r.valueByIncome, 157000);        // stated in round thousands
});

test('computeSales correlates adjusted $/SF to the subject (and counts comps)', () => {
  const data = makeData({ sales: { comparables: [makeComp({ buildingArea: 1000, price: 100000 })] } });
  const r = computeSales(data);
  assert.equal(r.count, 1);                      // guards the old `pool.length` bug
  assert.equal(r.correlatedSF, 100);
  assert.equal(r.valueBySales, 100000);          // 100 $/SF * 1000 SF
  assert.equal(r.subjectSF, 1000);
});

test('computeSales states the indicated value in round thousands', () => {
  // 123.45 $/SF x 2,345 SF = $289,490.25 -> $289,000 carried forward, with the
  // exact product kept alongside it for the sales sheet.
  const data = makeData({
    improvements: { primary: { grossFloorArea: 2345, unitCost: 100, yearBuilt: 2000 }, outbuildings: [] },
    sales: { comparables: [makeComp({ buildingArea: 1000, price: 123450 })] },
  });
  const r = computeSales(data);
  assert.equal(r.exactValueBySales, 289490.25);
  assert.equal(r.valueBySales, 289000);
  assert.ok(r.valueBySales % 1000 === 0, 'the carried-forward figure is a round thousand');
});

test('a typed total is rounded to the nearest thousand like a derived one', () => {
  const data = makeData({ sales: { finalValue: 500437, subjectFinalValue: 0 } });
  const r = computeSales(data);
  assert.equal(r.exactValueBySales, 500437);
  assert.equal(r.valueBySales, 500000);
});

test('computeSales applies net comparability adjustments', () => {
  const data = makeData({
    sales: { comparables: [makeComp({ buildingArea: 1000, price: 100000, adj: { adjMarketConditions: 10, adjConditionOfSale: -5 } })] },
  });
  const r = computeSales(data);
  assert.equal(r.correlatedSF, 105);             // 100 * (1 + 5/100)
  assert.equal(r.valueBySales, 105000);
});

test('computeSales falls back to the computed correlated $/SF when subjectFinalValue is unset', () => {
  // A legacy parcel (no subjectFinalValue key) and an explicit 0 both fall back
  // to the computed correlated $/SF. The override only engages when > 0.
  const comp = makeComp({ buildingArea: 1000, price: 100000 });   // 100 $/SF
  const absent = computeSales(makeData({ sales: { comparables: [comp] } }));
  const zero = computeSales(makeData({ sales: { comparables: [comp], subjectFinalValue: 0 } }));
  assert.equal(absent.correlatedSF, 100);
  assert.equal(absent.valueBySales, 100000);      // 100 $/SF * 1000 SF
  assert.equal(zero.valueBySales, 100000);         // 0 override ⇒ computed value used
});

test('computeSales uses the appraiser subjectFinalValue as the basis when set (> 0)', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });   // computed 100 $/SF
  const r = computeSales(makeData({ sales: { comparables: [comp], subjectFinalValue: 150 } }));
  assert.equal(r.correlatedSF, 100);              // computed value still reported
  assert.equal(r.valueBySales, 150000);            // 150 $/SF override * 1000 SF
});

test('computeAppraisal carries the subjectFinalValue override into the sales value', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });
  const r = computeAppraisal(makeData({ sales: { comparables: [comp], subjectFinalValue: 150 } }));
  assert.equal(r.sales.valueBySales, 150000);
});

test('computeSales uses the appraiser finalValue (total $) as the sales-comparison value when set (> 0)', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });   // computed 100 $/SF
  const r = computeSales(makeData({ sales: { comparables: [comp], finalValue: 250000 } }));
  assert.equal(r.correlatedSF, 100);              // computed value still reported
  assert.equal(r.valueBySales, 250000);           // total-$ override used directly
});

test('computeSales finalValue (total $) takes precedence over subjectFinalValue ($/SF)', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });
  // Both overrides set: the total-$ finalValue wins over the $/SF subjectFinalValue.
  const r = computeSales(makeData({ sales: { comparables: [comp], subjectFinalValue: 150, finalValue: 250000 } }));
  assert.equal(r.valueBySales, 250000);           // total-$ override wins (not 150 × 1000)
});

test('computeSales falls back to the computed value when finalValue is unset or 0', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });
  const absent = computeSales(makeData({ sales: { comparables: [comp] } }));
  const zero = computeSales(makeData({ sales: { comparables: [comp], finalValue: 0 } }));
  assert.equal(absent.valueBySales, 100000);      // 100 $/SF * 1000 SF
  assert.equal(zero.valueBySales, 100000);        // 0 override ⇒ computed value used
});

test('computeAppraisal carries the finalValue override into the sales value', () => {
  const comp = makeComp({ buildingArea: 1000, price: 100000 });
  const r = computeAppraisal(makeData({ sales: { comparables: [comp], finalValue: 250000 } }));
  assert.equal(r.sales.valueBySales, 250000);
});

test('every AUTOPOPULATE entry exposes label + compute (inline Recalc button contract)', () => {
  // form.js recalcButton() reads entry.label (title + toast) and entry.compute
  // (the recompute fn) for every autopopulated adjustment. Pin the shape so a
  // future entry can't ship an inline Recalc button that throws on click.
  const keys = Object.keys(AUTOPOPULATE);
  assert.ok(keys.length > 0, 'AUTOPOPULATE should not be empty');
  for (const key of keys) {
    const entry = AUTOPOPULATE[key];
    assert.equal(typeof entry.label, 'string', `${key}.label is a string`);
    assert.ok(entry.label.length > 0, `${key}.label is non-empty`);
    assert.equal(typeof entry.compute, 'function', `${key}.compute is a function`);
  }
});

test('computeAppraisal returns the approach values for a valid appraisal', () => {
  const data = makeData({ sales: { comparables: [makeComp({ buildingArea: 1000, price: 100000 })] } });
  const r = computeAppraisal(data);
  assert.equal(r.sales.count, 1);
  assert.equal(r.sales.valueBySales, 100000);
  assert.equal(r.landAcres, 1);
});

test('totalAssessed is the enrolled value (cover.totalPosted) — nothing else', () => {
  // No fallback to computed values: unset enrolled value ⇒ $0.
  const data = makeData({ sales: { comparables: [makeComp()] } });
  assert.equal(computeAppraisal(data).totalAssessed, 0);
  data.cover.totalPosted = 250000;
  assert.equal(computeAppraisal(data).totalAssessed, 250000);
});

test('computeAppraisal degrades to zeros on malformed input (no throw)', () => {
  const r = computeAppraisal({});
  assert.equal(r.totalAssessed, 0);
  assert.equal(r.sales.count, 0);
});


// --- comp similarity ---------------------------------------------------------

test('scoreComp ranks an identical comp far above a dissimilar one', () => {
  const subject = makeData();
  const identical = makeComp({ buildingArea: 1000, price: 100000, city: 'Corona', age: 25 });
  const dissimilar = makeComp({ buildingArea: 5000, price: 500000, city: 'Perris', age: 50 });
  const sIdentical = scoreComp(subject, identical);
  const sDissimilar = scoreComp(subject, dissimilar);
  assert.ok(sIdentical > sDissimilar, `expected ${sIdentical} > ${sDissimilar}`);
  assert.ok(sIdentical >= 0 && sIdentical <= 100);
  assert.ok(sDissimilar >= 0 && sDissimilar <= 100);
});

test('rankCompsBySimilarity sorts best-first and keeps scores in [0,100]', () => {
  const subject = makeData();
  const pool = [
    makeComp({ buildingArea: 5000, price: 500000, city: 'Perris', age: 50, saleDate: '2023-01-01' }),
    makeComp({ buildingArea: 1000, price: 100000, city: 'Corona', age: 25, saleDate: '2024-01-01' }),
  ];
  const ranked = rankCompsBySimilarity(subject, pool);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].record.buildingArea, 1000); // the matching comp ranks first
  for (const { score } of ranked) assert.ok(score >= 0 && score <= 100);
  assert.ok(ranked[0].score >= ranked[1].score);     // non-increasing
});

test('rankCompsBySimilarity breaks ties by most recent saleDate', () => {
  const subject = makeData();
  const a = makeComp({ buildingArea: 1000, price: 100000, city: 'Corona', age: 25, saleDate: '2023-01-01' });
  const b = makeComp({ buildingArea: 1000, price: 100000, city: 'Corona', age: 25, saleDate: '2024-01-01' });
  const ranked = rankCompsBySimilarity(subject, [a, b]);
  assert.equal(ranked[0].record.saleDate, '2024-01-01'); // newer first
});

test('scoreComp uses city rank hierarchy (Riverside rank 3 vs Corona rank 2)', () => {
  const subject = makeData(); // Corona (rank 2)
  const sameRank = makeComp({ city: 'Norco', age: 25 }); // Norco (rank 2)
  const diffRank = makeComp({ city: 'Riverside', age: 25 }); // Riverside (rank 3)
  const sSame = scoreComp(subject, sameRank);
  const sDiff = scoreComp(subject, diffRank);
  assert.ok(sSame > sDiff, `expected same-rank ${sSame} > diff-rank ${sDiff}`);
});

test('scoreComp derives comp age from yearBuilt when available', () => {
  const subject = makeData(); // yearBuilt: 2000
  const compWithYearBuilt = { buildingArea: 1000, city: 'Corona', yearBuilt: 2010, saleDate: '2024-01-01' };
  const compWithAge = { buildingArea: 1000, city: 'Corona', age: 25, saleDate: '2024-01-01' };
  const sYearBuilt = scoreComp(subject, compWithYearBuilt);
  const sAge = scoreComp(subject, compWithAge);
  // Both should score, but the yearBuilt-derived age (current year − 2010) may
  // differ from age: 25.
  assert.ok(sYearBuilt >= 0 && sYearBuilt <= 100);
  assert.ok(sAge >= 0 && sAge <= 100);
});

test('scoreComp skips missing components and renormalizes', () => {
  const subject = makeData();
  // Comp with no age data (neither yearBuilt nor age)
  const noAge = { buildingArea: 1000, city: 'Corona', saleDate: '2024-01-01' };
  const score = scoreComp(subject, noAge);
  // Should still score based on location + size (age skipped)
  assert.ok(score >= 0 && score <= 100);
  // Score should be higher than if age were included with a mismatch
  assert.ok(score > 50);
});

test('scoreComp returns 0 when nothing is scoreable', () => {
  const subject = { property: {}, improvements: { primary: {} }, sales: { comparables: [] } };
  const emptyComp = { saleDate: '2024-01-01' };
  const score = scoreComp(subject, emptyComp);
  assert.equal(score, 0);
});

// --- default location adjustment ---------------------------------------------

test('defaultLocationAdjustment returns 0 for same city rank', () => {
  const subject = makeData(); // Corona (rank 2)
  const comp = { city: 'Norco' }; // Norco (rank 2)
  const adj = defaultLocationAdjustment(subject, comp);
  assert.equal(adj, 0);
});

test('defaultLocationAdjustment returns positive for worse location', () => {
  const subject = makeData(); // Corona (rank 2)
  const comp = { city: 'Riverside' }; // Riverside (rank 3)
  const adj = defaultLocationAdjustment(subject, comp);
  assert.equal(adj, 5); // (3 - 2) * 5 = 5
});

test('defaultLocationAdjustment returns negative for better location', () => {
  const subject = makeData(); // Corona (rank 2)
  const comp = { city: 'Rancho Cucamonga' }; // Rancho Cucamonga (rank 1)
  const adj = defaultLocationAdjustment(subject, comp);
  assert.equal(adj, -5); // (1 - 2) * 5 = -5
});

test('defaultLocationAdjustment caps at ±25%', () => {
  const subject = makeData(); // Corona (rank 2)
  const comp = { city: 'San Jacinto' }; // San Jacinto (rank 7)
  const adj = defaultLocationAdjustment(subject, comp);
  assert.equal(adj, 25); // (7 - 2) * 5 = 25 (at cap)
});

test('defaultLocationAdjustment returns 0 when city rank is missing', () => {
  const subject = makeData(); // Corona (rank 2)
  const comp = { city: 'Unknown City' }; // not in rank map
  const adj = defaultLocationAdjustment(subject, comp);
  assert.equal(adj, 0);
});

test('defaultLocationAdjustment normalizes messy county city values', () => {
  const subject = makeData(); // Corona (rank 2)
  // Raw school-district values resolve to the same rank as the clean name.
  assert.equal(defaultLocationAdjustment(subject, { city: 'CORONA NORCO USD' }), 0); // Corona vs Corona
  assert.equal(defaultLocationAdjustment(subject, { city: 'PERRIS 2017' }), 15); // Perris (5) vs Corona (2)
});

test('cityRank resolves normalized county city values', () => {
  assert.equal(cityRank('CORONA NORCO USD'), 2);
  assert.equal(cityRank('PERRIS 2017'), 5);
  assert.equal(cityRank('Corona'), 2);
  assert.equal(cityRank('Unknown City'), null);
});

// --- location adjustment re-apply on city change (override protection) --------

test('locationAdjAfterCityChange re-applies the default when untouched', () => {
  const subject = makeData(); // Corona (rank 2)
  // Comp autopopulated for Riverside (rank 3) → adjLocation 5; city now Norco.
  const next = locationAdjAfterCityChange(subject, { city: 'Norco', adjLocation: 5 }, 'Riverside');
  assert.equal(next, 0); // Norco (2) vs Corona (2) → 0
});

test('locationAdjAfterCityChange keeps the value when the user overrode it', () => {
  const subject = makeData(); // Corona (rank 2)
  // Riverside default is 5, but the appraiser set 10 → overridden → keep.
  const next = locationAdjAfterCityChange(subject, { city: 'Norco', adjLocation: 10 }, 'Riverside');
  assert.equal(next, null);
});

test('locationAdjAfterCityChange keeps the value when the new city is unknown', () => {
  const subject = makeData(); // Corona (rank 2)
  // Untouched Riverside default (5), but the new city has no rank → don't reset.
  const next = locationAdjAfterCityChange(subject, { city: 'Unknown City', adjLocation: 5 }, 'Riverside');
  assert.equal(next, null);
});

// --- threshold-gated adjustment autopopulate ---------------------------------

test('applyMateriality suppresses sub-threshold suggestions and keeps material ones', () => {
  assert.equal(applyMateriality(0), 0);
  assert.equal(applyMateriality(4.9), 0);   // below 5% → suppressed
  assert.equal(applyMateriality(-4.9), 0);
  assert.equal(applyMateriality(5), 5);     // exactly 5% → kept
  assert.equal(applyMateriality(-5), -5);
  assert.equal(applyMateriality(7.5), 7.5);
  assert.equal(applyMateriality('abc'), 0); // safe() coercion → 0
});

test('defaultAgeAdjustment is whole percents (0.5%/yr, .5 dropped toward zero), positive when comp is older', () => {
  const subject = makeData(); // yearBuilt 2000
  // Comp built 1980 → 20 yrs older → 20 * 0.5 = 10 (whole) → +10%.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1980 }), 10);
  // Comp built 2010 → 10 yrs younger → -5% (whole).
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 2010 }), -5);
  // Same year built → 0.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 2000 }), 0);
  // Odd gap → X.5 loses the half toward zero, so both signs lose the same amount.
  // 11 yrs older → 5.5 → 5 (kept, >= 5% gate).
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1989 }), 5);
  // 13 yrs older → 6.5 → 6.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1987 }), 6);
  // 11 yrs younger → -5.5 → -5 (kept). Mirrors the 11-yr-older case above.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 2011 }), -5);
});

test('age adjustment rounds toward zero, so the materiality gate sees the honest magnitude', () => {
  const subject = makeData(); // yearBuilt 2000
  // 9 yrs younger → -4.5 → -4, below the 5% gate → suppressed. Under the old
  // Math.floor this became -5 and crossed the gate, suggesting an adjustment
  // for a gap that is not material in either direction.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 2009 }), 0);
  // Symmetry: 9 yrs older → 4.5 → 4, also suppressed.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1991 }), 0);
  // Symmetry: a 5.5% gap survives whichever way the comp is older.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1989 }), 5);
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 2011 }), -5);
});

test('defaultAgeAdjustment applies the 5% materiality gate', () => {
  const subject = makeData(); // yearBuilt 2000
  // 8 yrs older → 4% → below threshold → suppressed to 0.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1992 }), 0);
  // 9 yrs older → 4.5 → rounds down to 4 → below threshold → suppressed.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1991 }), 0);
  // 10 yrs older → 5% → exactly at threshold → kept.
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 1990 }), 5);
});

test('defaultAgeAdjustment returns 0 when a yearBuilt is missing', () => {
  const subject = makeData();
  assert.equal(defaultAgeAdjustment(subject, { yearBuilt: 0 }), 0);
  assert.equal(defaultAgeAdjustment(subject, {}), 0);
  // Missing subject yearBuilt → no defensible suggestion.
  const noSubjYB = makeData({ improvements: { primary: { grossFloorArea: 1000, unitCost: 100 }, outbuildings: [] } });
  assert.equal(defaultAgeAdjustment(noSubjYB, { yearBuilt: 1980 }), 0);
});

test('AUTOPOPULATE registry exposes Location + Age with gated compute', () => {
  assert.deepEqual(Object.keys(AUTOPOPULATE), ['adjLocation', 'adjAge']);
  const subject = makeData(); // Corona (rank 2), yearBuilt 2000
  // Location: comp in Riverside (rank 3) → +5 (material, kept).
  assert.equal(AUTOPOPULATE.adjLocation.compute(subject, { city: 'Riverside' }), 5);
  // Location: same rank → 0.
  assert.equal(AUTOPOPULATE.adjLocation.compute(subject, { city: 'Norco' }), 0);
  // Age: comp 20 yrs older → +10.
  assert.equal(AUTOPOPULATE.adjAge.compute(subject, { yearBuilt: 1980 }), 10);
  // Age: comp 8 yrs older → 4% → gated to 0.
  assert.equal(AUTOPOPULATE.adjAge.compute(subject, { yearBuilt: 1992 }), 0);
});

// --- approach "used" predicates ---------------------------------------------

test('hasCostData is true only when cost data is actually present', () => {
  assert.equal(hasCostData(makeData()), false);
  assert.equal(hasCostData(makeData({ cost: { includeInReport: true } })), true);
  assert.equal(hasCostData(makeData({ cost: { physicalDepreciationPct: 10 } })), true);
});

test('hasIncomeData requires both a PGI rate and building area', () => {
  assert.equal(hasIncomeData(makeData()), false);
  assert.equal(hasIncomeData(makeData({ income: { pgiPerSf: 1 } })), true);
  assert.equal(hasIncomeData(makeData({
    income: { pgiPerSf: 1 },
    improvements: { primary: { grossFloorArea: 0 } },
  })), false);
});


// --- open-tab workspace ------------------------------------------------------
// A tab is a whole report, not a pointer at "whatever is on screen". These
// guard the corruption where opening a second report rewrote the first tab's
// APN, and where two reports for one parcel could not both stay open.

const tabCore = await import('../wwwroot/js/core.js');
const {
  workspace, addTab, snapshotActiveTab, tabCaseType, applyPortfolio, normalizePortfolio, createEmptyParcel,
} = tabCore;

// Put a fresh single-parcel appraisal on screen and make it the active tab.
function screenParcel({ apn, caseType = 'transfer' }) {
  const parcel = createEmptyParcel(apn);
  parcel.property.caseType = caseType;
  applyPortfolio(normalizePortfolio(parcel));
  tabCore.state.id = null;
  tabCore.state.dirty = false;
  workspace.tabs.length = 0;
  workspace.activeKey = null;
  return addTab({ apn, address: '', dirty: false });
}

test('a new tab carries its own data instead of borrowing the screen later', () => {
  const t = screenParcel({ apn: '111' });
  assert.equal(t.data.property.apn, '111', 'tab holds the parcel it was born on');
  assert.ok(t.portfolio, 'tab holds a portfolio payload');
  assert.equal(tabCaseType(t), 'transfer');
});

test('a transfer and an appeal for one parcel are two distinct tabs', () => {
  const transfer = screenParcel({ apn: '222', caseType: 'transfer' });
  const parcel = createEmptyParcel('222');
  parcel.property.caseType = 'appeal';
  applyPortfolio(normalizePortfolio(parcel));
  const appeal = addTab({ apn: '222' });
  assert.notEqual(transfer.key, appeal.key, 'both tabs exist');
  assert.equal(workspace.tabs.length, 2);
  assert.equal(tabCaseType(transfer), 'transfer');
  assert.equal(tabCaseType(appeal), 'appeal');
  // Switching away and back must not let the second report's APN bleed into the
  // first tab.
  snapshotActiveTab();
  assert.equal(transfer.data.property.apn, '222');
  assert.equal(tabCaseType(transfer), 'transfer', 'case type stays with its own tab');
});

test('re-opening a saved appraisal focuses its existing tab', () => {
  const t = screenParcel({ apn: '333' });
  t.id = 'saved-1';
  const again = addTab({ id: 'saved-1', apn: '333' });
  assert.equal(again.key, t.key, 'no duplicate tab');
  assert.equal(workspace.tabs.length, 1);
});

// --- sales value link ------------------------------------------------------

const parcelWith = (improvements, land) => ({ improvements: { primary: improvements }, land });

test('the sales basis is building area, or site area for vacant land', () => {
  const d = parcelWith({ type: 'Retail', grossFloorArea: 2000 }, { siteAreaSqFt: 9000 });
  assert.equal(salesBasisArea(d), 2000);
  const vacant = parcelWith({ type: 'Vacant Land', grossFloorArea: 0 }, { siteAreaSqFt: 9000 });
  assert.equal(salesBasisArea(vacant), 9000, 'vacant land rates off the site');
});

test('typing a total derives the rate off the basis area', () => {
  const { total, rate } = linkSalesValue('total', 246900, 2000);
  assert.equal(total, 246900);
  assert.equal(rate, 123.45);
});

test('typing a rate derives the total off the basis area', () => {
  const { total, rate } = linkSalesValue('rate', 123.45, 2000);
  assert.equal(rate, 123.45);
  assert.equal(total, 246900);
});

test('clearing either field clears both, handing the value back to the computed rate', () => {
  for (const which of ['total', 'rate']) {
    assert.deepEqual(linkSalesValue(which, 0, 2000), { total: 0, rate: 0 });
    assert.deepEqual(linkSalesValue(which, '', 2000), { total: 0, rate: 0 });
  }
});

test('a missing basis area keeps the typed value rather than zeroing it', () => {
  const t = linkSalesValue('total', 246900, 0);
  assert.equal(t.total, 246900, 'a meaningful total survives without an area');
  assert.equal(t.rate, 0);
  const r = linkSalesValue('rate', 123.45, 0);
  assert.equal(r.rate, 123.45);
  assert.equal(r.total, 0);
});

test('fmtCurrencyExact keeps the cents fmtCurrency drops', () => {
  assert.equal(fmtCurrencyExact(278421.856), '$278,421.86');
  assert.equal(fmtCurrency(278421.856), '$278,422');
});

// --- WIP export / import round trip -----------------------------------------

test('parseWipExport reads the export envelope back to its appraisal', () => {
  const parcel = createEmptyParcel('123-456-789');
  const doc = parseWipExport(JSON.stringify({
    app: 'rivco-appraisal', version: 2, exportedAt: '2026-12-16T00:00:00.000Z',
    data: { parcels: [parcel], activeParcelIndex: 0, viewMode: 'parcel' },
  }));
  assert.equal(doc.parcels[0].property.apn, '123-456-789');
});

test('parseWipExport accepts a bare appraisal or portfolio document', () => {
  const single = { property: { apn: 'AAA' } };
  assert.deepEqual(parseWipExport(JSON.stringify(single)), single);
  const pf = { parcels: [{ property: { apn: 'BBB' } }], activeParcelIndex: 0 };
  assert.equal(parseWipExport(JSON.stringify(pf)).parcels[0].property.apn, 'BBB');
});

test('parseWipExport rejects anything that is not one of our exports', () => {
  for (const [text, why] of [
    ['not json', 'garbage'],
    ['[1,2,3]', 'a bare array'],
    ['{"app":"rivco-appraisal"}', 'an envelope with no data'],
    ['{"app":"other","data":{"nope":1}}', 'a foreign document'],
    ['{"data":{"property":null}}', 'a data node with no parcel'],
  ]) {
    assert.throws(() => parseWipExport(text), { message: /.+/ }, why);
  }
});
