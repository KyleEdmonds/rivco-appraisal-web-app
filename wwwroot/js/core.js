// ---------------------------------------------------------------------------
// core.js — calculations, model, API, state (ported from src/lib + src/data)
// ---------------------------------------------------------------------------

import { compositeParcelMap, compositeBounds, parseWktRings } from './mapimg.js';

const SQFT_PER_ACRE = 43560;
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
// Coerce to a finite number (county data arrives as strings like "1.760").
const safe = (n) => { const v = Number(n); return Number.isFinite(v) ? v : 0; };

// --- location data (ported from appraiser's Excel macros + book assignment chart) ---
// City rank map: lower = superior location. Ported from CalculateLocationAdjustment macro.
const CITY_RANK = {
  'rancho cucamonga': 1, 'rancho mirage': 1,
  'ontario': 2, 'corona': 2, 'temecula': 2, 'bloomington': 2, 'norco': 2,
  'fontana': 3, 'palm desert': 3, 'rialto': 3, 'eastvale': 3, 'riverside': 3,
  'moreno valley': 3, 'menifee': 3, 'san bernardino': 3,
  'jurupa valley': 4, 'beaumont': 4, 'cathedral city': 4,
  'victorville': 5, 'hesperia': 5, 'apple valley': 5, 'perris': 5, 'lake elsinore': 5,
  'san jacinto': 7,
};

// Book→area map: hardcoded from the appraiser's book assignment chart.
// Used as a fallback when city name is missing/messy.
const BOOK_AREAS = {
  corona: [101,102,103,107,108,109,110,111,112,113,114,116,117,118,119,120,275,277,279,281,282,283],
  norco: [115,121,122,123,125,126,127,129,130,131,133,135,140,141,142,168,172,278,285,287,289],
  west_riv: [132,136,138,143,145,146,147,149,150,151,153,154,155,157,162,163,185,186,269,270,271,273,274],
  mira_loma: [144,152,156,159,160,161,164,165,166,167,169,170,171,173,174,175,177,178,179,181,182,183],
  riv_mo_val: [246,247,249,255,256,257,258,259,260,264,266,284,291,292,294,295,296,297,300,302,303,305,307,320],
  central_riv: [187,189,190,206,207,209,210,211,213,214,215,217,218,219,221,222,223,225,226,227,229,250,251],
  riv_mo_val2: [191,193,230,231,233,234,235,237,238,239,241,242,243,245,252,253,254,263,267,268,272,276,280],
  mo_val_perr: [304,308,312,316,422,423,425,426,427,429,471,473,474,475,478,479,481,482,484,485,486,487,488],
};

// Helper: get city rank from city name. Runs normalizeCity first so raw county
// school-district values ("CORONA NORCO USD", "PERRIS 2017") resolve to the
// same rank as the clean city name ("Corona", "Perris"). Returns null if the
// city isn't in the hierarchy.
export function cityRank(city) {
  if (!city) return null;
  const normalized = normalizeCity(String(city)).toLowerCase().trim();
  return CITY_RANK[normalized] ?? null;
}

// Helper: get area from APN book number. Returns null if not found.
function areaFromBook(apn) {
  if (!apn) return null;
  // APN format: XXX-XXX-XXX. Extract the first part (book number).
  const parts = String(apn).split('-');
  if (parts.length < 3) return null;
  const book = parseInt(parts[0], 10);
  if (!Number.isFinite(book)) return null;
  // Find which area contains this book number.
  for (const [area, books] of Object.entries(BOOK_AREAS)) {
    if (books.includes(book)) return area;
  }
  return null;
}

// --- shared DOM helpers ------------------------------------------------------
// Tiny hyperscript-style element builder shared by main.js / form.js / report.js
// (previously copy-pasted into each of those modules).
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    // false omits the attribute, matching how children treat it. HTML boolean
    // attributes are present-or-absent, so setAttribute('checked', false) would
    // check the box — a caller passing a boolean means "off", not the string.
    else if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Transient toast notification (auto-dismisses after 3s).
export function toast(msg, isError = false) {
  const t = el('div', { class: `toast ${isError ? 'error' : ''}` }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 3000);
}

// Keep the top-bar headline + total assessed in sync with the form. Single
// source of truth for the top bar (previously duplicated as refreshTopBar in
// main.js and updateTopBar in report.js, which disagreed on the headline text).
export function refreshTopBar() {
  const addr = document.getElementById('tb-addr');
  const sub = document.getElementById('tb-sub');
  const val = document.getElementById('tb-value');
  const label = document.querySelector('.tb-value .label');
  if (reportMode() === 'portfolio') {
    const agg = computePortfolioAggregate(state.portfolio.parcels);
    if (addr) addr.textContent = `Portfolio (${agg.parcelCount} parcels)`;
    if (sub) sub.textContent = 'MULTI-PARCEL';
    if (val) val.textContent = fmtCurrency(agg.totalFinalValue);
    if (label) label.textContent = 'Total Portfolio Value';
    return;
  }
  const d = state.data;
  if (addr) addr.textContent = d.property.address || d.property.apn || '—';
  if (sub) sub.textContent = [normalizeCity(d.property.city), d.property.apn].filter(Boolean).join(' · ');
  if (val) val.textContent = fmtCurrency(computeAppraisal(d).totalAssessed);
  if (label) label.textContent = 'Total Assessed';
}

// --- calculations -----------------------------------------------------------

export function computeCost(data) {
  const { primary, outbuildings } = data.improvements;
  const costNewImprovements = safe(
    primary.grossFloorArea * primary.unitCost +
      (outbuildings || []).reduce((sum, o) => sum + safe(o.grossFloorArea * o.unitCost), 0),
  );
  const physicalDepreciation = safe((costNewImprovements * data.cost.physicalDepreciationPct) / 100);
  const totalDepreciation = safe(
    physicalDepreciation + data.cost.functionalDepreciation + data.cost.economicDepreciation,
  );
  const depreciatedCost = safe(costNewImprovements - totalDepreciation);
  const valueByCost = safe(data.land.landValue + depreciatedCost);
  return {
    costNewImprovements: round2(costNewImprovements),
    physicalDepreciation: round2(physicalDepreciation),
    totalDepreciation: round2(totalDepreciation),
    depreciatedCost: round2(depreciatedCost),
    // Stated in round thousands, like the other two approaches. The exact sum is
    // kept because the cost schedule's own rows are line items that must still
    // add up to something a reader can check.
    valueByCost: roundTo1000(valueByCost),
    exactValueByCost: round2(valueByCost),
  };
}

// The cost approach is "used" only when the appraiser actually opts in or
// enters cost data — NOT merely because the property has building area (that
// made the cost sheet + weight row appear on nearly every report). Mirrors the
// hasIncomeData pattern of requiring a real input.
export function hasCostData(data) {
  return !!(
    (data.cost?.includeInReport ?? false) ||
    (data.cost?.physicalDepreciationPct ?? 0) > 0 ||
    (data.cost?.functionalDepreciation ?? 0) > 0 ||
    (data.cost?.economicDepreciation ?? 0) > 0
  );
}

// The income approach is only "used" when a PGI rate was entered for a
// property with building area — never for land, and often skipped otherwise.
export function hasIncomeData(data) {
  return !!(
    (data.income?.pgiPerSf ?? 0) > 0 &&
    (data.improvements?.primary?.grossFloorArea ?? 0) > 0
  );
}

// Effective age of a parcel: calendar year of the effective date minus the
// year the primary building was built. Returns 0 when either input is
// missing. Single source of truth — form.js (Subject tab, Reconcile) and
// report.js (cover sheets, portfolio subject sheet) all read through this.
export function effectiveAge(parcel) {
  const yb = parcel?.improvements?.primary?.yearBuilt;
  const ed = parcel?.property?.effectiveDate;
  return yb && ed ? parseInt(String(ed).slice(0, 4), 10) - yb : 0;
}

export function computeIncome(data) {
  const { pgiPerSf, vcPct, operatingExpensePct, taxRate, capRate, rentType } = data.income;
  const gfa = data.improvements.primary.grossFloorArea ?? 0;
  const totalPgi = safe(pgiPerSf * gfa * 12);
  // Vacancy & collection is a single deduction, applied to PGI.
  const vcLoss = safe(totalPgi * (safe(vcPct) / 100));
  const effectiveGrossIncome = safe(totalPgi - vcLoss);
  const operatingExpenses = safe(effectiveGrossIncome * (safe(operatingExpensePct) / 100));
  // Property taxes are landlord-paid only under modified-gross / full-service
  // gross leases; NNN tenants pay them, so they're excluded there.
  const grossLease = rentType === 'MG' || rentType === 'FSG';
  const propertyTaxes = grossLease ? safe(effectiveGrossIncome * (safe(taxRate) / 100)) : 0;
  const netOperatingIncome = safe(effectiveGrossIncome - operatingExpenses - propertyTaxes);
  // Overall rate: total deductions expressed as a % of PGI. NOTE: this is the
  // app's own convention (a deduction/expense ratio against PGI), NOT the
  // standard IRV "overall rate" (NOI ÷ value). Pinned by test/contract.test.js
  // — change the formula only after confirming the intended label with the
  // appraiser.
  const overallRate = totalPgi > 0 ? safe(((vcLoss + operatingExpenses + propertyTaxes) / totalPgi) * 100) : 0;
  const valueByIncome = capRate > 0 ? safe(netOperatingIncome / (capRate / 100)) : 0;
  return {
    totalPgi: round2(totalPgi),
    vcLoss: round2(vcLoss),
    effectiveGrossIncome: round2(effectiveGrossIncome),
    operatingExpenses: round2(operatingExpenses),
    propertyTaxes: round2(propertyTaxes),
    overallRate: round2(overallRate),
    netOperatingIncome: round2(netOperatingIncome),
    // NOI / cap rate carries cents; the indicated value is stated in round
    // thousands. The income sheet shows the exact figure over the rounded one,
    // so both are returned.
    valueByIncome: roundTo1000(valueByIncome),
    exactValueByIncome: round2(valueByIncome),
  };
}

const ADJ_FIELDS = [
  'adjBuildingSize', 'adjLocation', 'adjCornerSite', 'adjAge', 'adjQuality',
  'adjCondition', 'adjTenantsUse', 'adjOccupancy', 'adjLandBldgRatio',
  'adjFreeway', 'adjMarketConditions', 'adjConditionOfSale',
];

export function computeSales(data) {
  const comps = data.sales.comparables || [];
  const subjectSF = safe(data.improvements.primary.grossFloorArea);
  const compValues = comps.map((c) => {
    const unadjSF = c.buildingArea > 0 ? safe(c.price / c.buildingArea) : 0;
    const netAdjPct = safe(ADJ_FIELDS.reduce((s, f) => s + safe(c[f]), 0));
    const adjSF = safe(unadjSF * (1 + netAdjPct / 100));
    return { unadjSF, netAdjPct, adjSF };
  });
  const validAdjSF = compValues.filter((v) => v.adjSF > 0);
  const correlatedSF = validAdjSF.length > 0
    ? safe(validAdjSF.reduce((s, v) => s + v.adjSF, 0) / validAdjSF.length)
    : 0;
  // Appraiser overrides, in precedence order:
  //   1. finalValue — a positive TOTAL $ (left-pane Sales tab field) is used
  //      directly as the sales-comparison value.
  //   2. subjectFinalValue — a positive $/SF (sales grid's FINAL Subject cell)
  //      replaces the computed correlated $/SF as the value basis.
  //   3. otherwise the computed correlated $/SF × subject area.
  const manualTotal = safe(data.sales.finalValue);
  const manualSF = safe(data.sales.subjectFinalValue);
  const effectiveSF = manualSF > 0 ? manualSF : correlatedSF;
  const valueBySales = manualTotal > 0 ? manualTotal : safe(effectiveSF * subjectSF);
  return {
    // A rate x area product carries cents, but an indicated value is stated in
    // round thousands. valueBySales is the figure every downstream consumer
    // carries forward (reconciliation, appeal summary, portfolio rollup);
    // exactValueBySales keeps the unrounded product for the sales sheet, which
    // shows it over the rounded figure so nothing is quietly lost.
    valueBySales: roundTo1000(valueBySales),
    exactValueBySales: round2(valueBySales),
    count: comps.length,
    correlatedSF: round2(correlatedSF),
    subjectSF: round2(subjectSF),
  };
}

// The area a sales-comparison $/SF is applied to: building area for an improved
// property, site area for vacant land. Single source of truth so the left pane's
// two-way total/$-per-SF link and the report's correlated-value line cannot
// disagree about what the rate multiplies.
export function salesBasisArea(data) {
  const imp = data?.improvements?.primary || {};
  const land = data?.land || {};
  return /vacant/i.test(imp.type || '') ? safe(land.siteAreaSqFt) : safe(imp.grossFloorArea);
}

// Two-way link between the sales-comparison total and its $/SF basis. The
// appraiser types whichever one they have; the other is derived from the basis
// area. A zero or blank input clears both, which is how the appraiser hands the
// value back to the computed correlated rate.
// `which` is 'total' or 'rate'. Returns the pair to store, never a partial.
export function linkSalesValue(which, value, area) {
  const v = safe(value);
  const a = safe(area);
  // A zero or blank input is the appraiser handing the value back to the
  // computed rate, so both keys clear together.
  if (v <= 0) return { total: 0, rate: 0 };
  // No basis area means the pair cannot be derived; keep what was typed rather
  // than zeroing a total that is still meaningful on its own.
  if (which === 'total') return { total: v, rate: a > 0 ? round2(v / a) : 0 };
  return { rate: v, total: a > 0 ? round2(v * a) : 0 };
}

// --- comp similarity scoring (rebuilt with appraiser's location hierarchy) ---
// Weighted distance across location, building size, and age. Each sub-score is
// in [0,1] where 1 = identical; the weighted average is the overall similarity.
// Pure and deterministic — no I/O. Missing-data policy: skip component and
// renormalize denominator; score 0 if nothing is scoreable.

const SIM_WEIGHTS = { location: 0.40, size: 0.35, age: 0.25 };
const SIM_AGE_WINDOW_YEARS = 30;

// Helper: get comp age from yearBuilt (preferred) or age (fallback). Returns -1 if neither.
function compAge(comp) {
  if (comp.yearBuilt) {
    const currentYear = new Date().getFullYear();
    return currentYear - comp.yearBuilt;
  }
  if (comp.age != null && comp.age >= 0) return comp.age;
  return -1;
}

// Location score: city rank proximity + area match.
// Rank diff 0 → 1.0, diff 1 → 0.7, diff 2 → 0.4, etc. (aligned with 5%-per-tier adjustment).
// Area match (book→area or city→area) provides a fallback when city rank is missing.
function simLocationScore(subject, comp) {
  const subjRank = cityRank(subject.property?.city);
  const compRank = cityRank(comp.city);
  const subjArea = areaFromBook(subject.property?.apn);
  const compArea = areaFromBook(comp.apn);

  // If both have city ranks, use rank proximity.
  if (subjRank != null && compRank != null) {
    const rankDiff = Math.abs(subjRank - compRank);
    return Math.max(0, 1 - rankDiff * 0.3); // diff 0→1.0, 1→0.7, 2→0.4, 3→0.1, 4+→0
  }

  // Fallback: if both have areas (from APN), check area match.
  if (subjArea && compArea) {
    return subjArea === compArea ? 1.0 : 0.3; // same area = 1.0, different = 0.3
  }

  // Last resort: city name match (normalized).
  const subjCity = (subject.property?.city || '').toLowerCase().trim();
  const compCity = (comp.city || '').toLowerCase().trim();
  if (subjCity && compCity && subjCity === compCity) return 1.0;

  return 0.0;
}

// Size score: ratio-based similarity. 1 − |a−b|/max(a,b).
function simSizeScore(a, b) {
  if (a <= 0 || b <= 0) return null; // missing data
  return 1 - Math.abs(a - b) / Math.max(a, b);
}

// Age score: 30-year window. 1 − min(|diff|/30, 1).
function simAgeScore(subjectAge, compAgeVal) {
  if (subjectAge < 0 || compAgeVal < 0) return null; // missing data
  return 1 - Math.min(Math.abs(subjectAge - compAgeVal) / SIM_AGE_WINDOW_YEARS, 1);
}

/**
 * Score a single comp against the subject. Returns a similarity in [0, 100].
 * `subject` is the live appraisal data; `comp` is a CompRecord (or comparable).
 */
export function scoreComp(subject, comp) {
  const imp = subject.improvements?.primary || {};
  const subjectSF = safe(imp.grossFloorArea);
  const compSF = safe(comp.buildingArea);
  const currentYear = new Date().getFullYear();
  const subjectAge = imp.yearBuilt ? currentYear - imp.yearBuilt : -1;
  const compAgeVal = compAge(comp);

  const loc = simLocationScore(subject, comp);
  const size = simSizeScore(subjectSF, compSF);
  const age = simAgeScore(subjectAge, compAgeVal);

  let totalWeight = 0;
  let weightedSum = 0;

  // Location: always scoreable (has fallback logic).
  if (loc != null) {
    weightedSum += loc * SIM_WEIGHTS.location;
    totalWeight += SIM_WEIGHTS.location;
  }

  // Size: skip if either SF is missing.
  if (size != null) {
    weightedSum += size * SIM_WEIGHTS.size;
    totalWeight += SIM_WEIGHTS.size;
  }

  // Age: skip if either age is missing.
  if (age != null) {
    weightedSum += age * SIM_WEIGHTS.age;
    totalWeight += SIM_WEIGHTS.age;
  }

  if (totalWeight === 0) return 0;
  return round2((weightedSum / totalWeight) * 100); // percent 0–100
}

/**
 * Rank a pool of comps by similarity to the subject (descending).
 * Returns [{ record, score }] sorted best-first.
 */
export function rankCompsBySimilarity(subject, pool) {
  return pool
    .map((record) => ({ record, score: scoreComp(subject, record) }))
    .sort((a, b) => (b.score - a.score) || (String(b.record.saleDate || '').localeCompare(String(a.record.saleDate || ''))));
}

/**
 * Calculate the default location adjustment for a comp based on city rank hierarchy.
 * Formula: (compRank − subjRank) × 5%, capped at ±25%.
 * Returns 0 if either rank is missing.
 */
export function defaultLocationAdjustment(subject, comp) {
  const subjRank = cityRank(subject.property?.city);
  const compRank = cityRank(comp.city);
  if (subjRank == null || compRank == null) return 0;
  const raw = (compRank - subjRank) * 5; // positive = comp is worse location
  return Math.max(-25, Math.min(25, raw)); // cap at ±25%
}

/**
 * Decide the Location adjustment to use after a comp's city changes.
 *
 * Respects user overrides (stateless — no extra model field): if the comp's
 * current adjLocation equals the hierarchy default for the OLD city, the value
 * was never touched by the appraiser, so recompute it for the new city. If it
 * differs, the appraiser has overridden it and we leave it alone (null).
 *
 * Also returns null when the new city doesn't resolve to a rank — we never
 * reset a valid prior adjustment to 0 just because the new city is unknown.
 *
 * Returns the new adjLocation value, or null to keep the current one.
 */
export function locationAdjAfterCityChange(subject, comp, oldCity) {
  const oldDefault = defaultLocationAdjustment(subject, { city: oldCity });
  if (comp.adjLocation !== oldDefault) return null; // user overrode → keep
  if (cityRank(comp.city) == null) return null;      // new city unknown → keep
  return defaultLocationAdjustment(subject, { city: comp.city });
}

// --- threshold-gated adjustment autopopulate ---------------------------------
// The app only *suggests* an adjustment when it is material (|value| >= the
// threshold). A suggestion below the threshold is not defensible, so it is
// suppressed to 0. The appraiser may still type any value manually — this gate
// governs only the autopopulate / Recalc suggestions, never manual entry.
const MATERIALITY_THRESHOLD = 5;
export function applyMateriality(value, threshold = MATERIALITY_THRESHOLD) {
  const v = safe(value);
  return Math.abs(v) >= threshold ? v : 0;
}

/**
 * Round an adjustment to a whole percent toward zero, so a .5 fraction never
 * survives and both signs lose the same amount: 4.5 → 4, 5.5 → 5, −4.5 → −4,
 * −5.5 → −5. The age basis is 0.5%/yr, so an odd year gap always yields X.5.
 *
 * Toward zero, not down. Math.floor would round negatives AWAY from zero
 * (−4.5 → −5), which made the two signs behave differently and — worse — let a
 * raw −4.5% cross the 5% materiality gate as a −5% suggestion. Truncating keeps
 * the gate looking at the honest magnitude: a 4.5% gap is suppressed whichever
 * way the comp is older, and a 5.5% gap survives whichever way.
 */
function roundTowardZero(v) {
  return Math.trunc(v);
}

/**
 * Age adjustment: 0.5% per year of age difference, rounded to whole percents
 * toward zero (a .5 fraction is dropped — see roundTowardZero). Positive = comp older
 * (inferior) → adjust up. Both ages are measured at the effective date, but
 * that reference year cancels out, so when both buildings have a yearBuilt the
 * gap is simply (subject yearBuilt − comp yearBuilt). Comps imported from the
 * repository carry only `age` (CompRecord has no yearBuilt column), so a comp
 * without yearBuilt falls back to its stored age, measured against the subject
 * age at the effective date (current year when no effective date is set).
 * Returns 0 (no suggestion) when neither age basis is available — a
 * mixed-basis age comparison is not defensible.
 */
export function defaultAgeAdjustment(subject, comp) {
  const subjYB = subject?.improvements?.primary?.yearBuilt;
  if (!subjYB) return 0;
  // Preferred basis: both yearBuilt values on the same reference — the
  // effective-date year cancels out, so the raw yearBuilt gap is exact.
  if (comp.yearBuilt) return applyMateriality(roundTowardZero((subjYB - comp.yearBuilt) * 0.5));
  // Fallback basis: the comp carries only a stored age (repository import).
  // Measure the subject's age at the effective date (current year when unset)
  // and subtract the comp's age; both are "years old" so the units match.
  const compAgeVal = compAge(comp);
  if (compAgeVal < 0) return 0;
  const effYear = subject?.property?.effectiveDate
    ? parseInt(String(subject.property.effectiveDate).slice(0, 4), 10)
    : new Date().getFullYear();
  return applyMateriality(roundTowardZero(((effYear - subjYB) - compAgeVal) * 0.5));
}

// Registry of autopopulated adjustments. Each entry: { label, compute(subject, comp) }.
// The Sales grid renders a "Recalc" button for every entry, and comp import
// gate-populates each one; adding a future autopopulated adjustment is a single
// line here — no grid or form rework. `compute` must apply the materiality gate
// so the button, the import path, and any future caller behave identically.
export const AUTOPOPULATE = {
  adjLocation: {
    label: 'Location',
    compute: (subject, comp) => applyMateriality(defaultLocationAdjustment(subject, comp)),
  },
  adjAge: {
    label: 'Age',
    compute: (subject, comp) => defaultAgeAdjustment(subject, comp),
  },
};

const ZERO_COMPUTED = {
  landAcres: 0,
  cost: { costNewImprovements: 0, physicalDepreciation: 0, totalDepreciation: 0, depreciatedCost: 0, valueByCost: 0, exactValueByCost: 0 },
  income: { totalPgi: 0, vcLoss: 0, effectiveGrossIncome: 0, operatingExpenses: 0, propertyTaxes: 0, overallRate: 0, netOperatingIncome: 0, valueByIncome: 0, exactValueByIncome: 0 },
  sales: { valueBySales: 0, exactValueBySales: 0, count: 0, correlatedSF: 0, subjectSF: 0 },
  totalAssessed: 0,
};

export function computeAppraisal(data) {
  try {
    const cost = computeCost(data);
    const income = computeIncome(data);
    const sales = computeSales(data);
    const landAcres = data.land.acres > 0 ? data.land.acres : safe(data.land.siteAreaSqFt / SQFT_PER_ACRE);
    return {
      landAcres: round2(landAcres),
      cost, income, sales,
      // Total Assessed is the Enrolled Value (cover.totalPosted) — the final
      // reconciled value matches it. Blank/$0 when not set.
      totalAssessed: safe(data.cover?.totalPosted),
    };
  } catch {
    return ZERO_COMPUTED;
  }
}

// --- portfolio aggregation (pure, defensive — isolates per-parcel failures) ---
// Sums site/GFA/land/cost/income/sales/final across the parcels of a
// multi-parcel appraisal. Per-parcel compute is isolated in try/catch so a
// corrupt parcel cannot throw and crash the whole portfolio rollup.
export function computePortfolioAggregate(parcels) {
  const list = Array.isArray(parcels) ? parcels : [];
  let totalSiteSqFt = 0, totalGfa = 0, totalLandValue = 0;
  let totalCost = 0, totalIncome = 0, totalSales = 0, totalExactSales = 0, totalFinal = 0;
  for (const parcel of list) {
    if (!parcel) continue;
    totalSiteSqFt += safe(parcel.land?.siteAreaSqFt);
    totalLandValue += safe(parcel.land?.landValue);
    const primaryGfa = safe(parcel.improvements?.primary?.grossFloorArea);
    const outGfa = (parcel.improvements?.outbuildings ?? []).reduce((sum, o) => sum + safe(o?.grossFloorArea), 0);
    totalGfa += safe(primaryGfa + outGfa);
    let c;
    try { c = computeAppraisal(parcel); } catch { c = ZERO_COMPUTED; }
    totalCost += safe(c.cost.valueByCost);
    totalIncome += safe(c.income.valueByIncome);
    totalSales += safe(c.sales.valueBySales);
    totalExactSales += safe(c.sales.exactValueBySales);
    totalFinal += safe(c.totalAssessed);
  }
  return {
    parcelCount: list.length,
    totalSiteSqFt: round2(totalSiteSqFt),
    totalAcres: round2(totalSiteSqFt / SQFT_PER_ACRE),
    totalSqft: round2(totalGfa),
    totalNla: round2(totalGfa),
    totalLandValue: round2(totalLandValue),
    totalCostValue: round2(totalCost),
    totalIncomeValue: round2(totalIncome),
    totalSalesValue: round2(totalSales),
    totalExactSalesValue: round2(totalExactSales),
    totalFinalValue: round2(totalFinal),
  };
}


// --- formatting --------------------------------------------------------------

const currencyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const numberFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });

export function fmtCurrency(n) { return currencyFmt.format(safe(n)); }
// Every approach's indicated value is stated in round thousands, which drops the
// cents a rate × area or NOI ÷ cap product carries. The sheets show both: the
// exact figure and the rounded one the report carries forward.
const currencyFmtExact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function fmtCurrencyExact(n) { return currencyFmtExact.format(safe(n)); }
export function fmtNumber(n) { return numberFmt.format(safe(n)); }
export function fmtPct(n, digits = 1) { return `${safe(n).toFixed(digits)}%`; }
export function roundTo1000(n) { return Math.round(safe(n) / 1000) * 1000; }
export function roundTo5000(n) { return Math.round(safe(n) / 5000) * 5000; }
// Assessor-packet convention (page 11 of the reference packet): the income
// approach's market-value conclusion TRUNCATES (Excel ROUNDDOWN) to the
// nearest $1,000 — e.g. $13,201,755 → $13,201,000 — rather than rounding to
// nearest like roundTo1000. Truncation is toward zero, matching ROUNDDOWN.
export function floorTo1000(n) { return Math.trunc(safe(n) / 1000) * 1000; }
export function fmtCurrencyRounded(n) { return currencyFmt.format(roundTo1000(n)); }

// Acres as a plain number with thousands separators (no unit suffix).
export function fmtAcresNum(n, digits = 3) {
  return safe(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

// Smart Title Case: converts an ALL-CAPS (or mostly-caps) string to Title
// Case so raw county data ("363 AMERICAN CIR", "CORONA") reads naturally.
// Already-mixed-case values ("Light Industrial", "2410 Wardlow RD") are left
// untouched. Idempotent, so it's safe to apply at both ingestion and display.
const SMALL_WORDS = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'but', 'by', 'vs', 'per']);
export function titleCase(s) {
  if (s == null) return '';
  const str = String(s).trim();
  if (!str) return str;
  const letters = str.replace(/[^A-Za-z]/g, '');
  if (!letters) return str;
  const upper = letters.replace(/[^A-Z]/g, '').length;
  if (upper / letters.length < 0.5) return str; // already mixed / lower case
  return str.split(/\s+/).map((w, i, arr) => {
    if (!/[A-Za-z]/.test(w)) return w; // pure number / punctuation token
    const isSmall = SMALL_WORDS.has(w.toLowerCase()) && i !== 0 && i !== arr.length - 1;
    return isSmall ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');
}

// Normalize a raw county "City" value — which is really a school-district name
// like "CORONA NORCO USD", "MORENO VALLEY USD", or "PERRIS 2017" — into a clean
// city name ("Corona", "Moreno Valley", "Perris"). Strips district/year
// suffixes, collapses "Corona-Norco" to "Corona", then title-cases. Idempotent,
// so it's safe to apply at both ingestion and display.
export function normalizeCity(s) {
  if (s == null) return '';
  let c = String(s).trim();
  if (!c) return c;
  c = c.replace(/CORONA[\s-]*NORCO/gi, 'CORONA');
  c = c.replace(/\s+(USD|UNIFIED|ELEM|UNION\s+ELEM|UNION)\b/gi, '');
  c = c.replace(/\s*[-–]?\s*\d{4}\s*$/, '');
  c = c.replace(/\s{2,}/g, ' ').trim();
  return titleCase(c);
}

export function todayISO() {
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().split('T')[0];
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(
      'en-US', { year: 'numeric', month: 'short', day: 'numeric' },
    );
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// Zero-padded MM/DD/YYYY (used for sale dates on the Sales tab).
export function fmtDateMDY(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(iso));
  if (m) return `${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}/${m[1]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

export function generateReconciliationNarrative(p) {
  const parts = [];
  if (p.includeCost)
    parts.push(`The Cost Approach indicates a value of ${fmtCurrency(p.costValue)}.`);
  if (p.includeIncome)
    parts.push(`The Income Approach indicates a value of ${fmtCurrency(p.incomeValue)}.`);
  parts.push(`The Sales Comparison Approach indicates a value of ${fmtCurrency(p.salesValue)}.`);
  parts.push(`After consideration of the relative reliability and precision of each approach, the final reconciled market value is determined to be ${fmtCurrency(p.finalValue)}.`);
  return parts.join(' ');
}


// --- model -------------------------------------------------------------------

// Which kind of appeal. Shared by the Cover form (the selector) and the report
// (the cover facts and the narrative's opening sentence).
export const APPEAL_TYPES = [
  ['proposition8', 'Proposition 8'],
  ['baseYear', 'Base Year'],
  ['supplemental', 'Supplemental'],
];

export function appealTypeLabel(value) {
  const hit = APPEAL_TYPES.find(([v]) => v === value);
  return hit ? hit[1] : '';
}

export function createEmptyParcel(apn) {
  return {
    property: {
      apn: apn || '', parcelId: '', address: '', city: '', zip: '', county: '',
      intersection: '', legalDescription: '', effectiveDate: '2025-01-01',
      reportDate: todayISO(), appraiser: '', appraiserLicense: '', reportType: '',
      purpose: '', client: '',
      transferDocumentNumber: '', ratioCode: '', salePrice: 0,
      // Date of the subject's own last arm's-length sale. The appeal narrative
      // quotes it ("last sold on ... for ..."); the transfer cover quotes the
      // price alone.
      saleDate: '',
      appraiserId: '', section: '', appraiserNotes: '',
      caseType: 'transfer',
      taxYear: '', stipulationDate: '', // appeal / stipulation case metadata
      // Which kind of appeal: '' (unspecified), 'proposition8', 'baseYear',
      // 'supplemental'. Names the appeal in the narrative's opening sentence.
      appealType: '',
      subjectImage: null, // legacy single ref (kept for migration); superseded by subjectPhotos
      subjectPhotos: [], // list of { source: "gis" } or { source: "upload", file: "..." }
    },
    land: {
      siteAreaSqFt: 0, acres: 0, zoning: '', topography: '', shape: '',
      frontageFt: 0, depthFt: 0, lotCount: 0, utilities: [], landValue: 0,
      landValueMethod: '', landValueNotes: '',
    },
    improvements: {
      primary: {
        id: `imp-${Date.now()}`, name: 'Building 1', type: '', yearBuilt: 0,
        grossFloorArea: 0, nla: 0, quality: '', constructionType: '', stories: 0,
        condition: '', unitCost: 0,
      },
      outbuildings: [],
    },
    cost: {
      physicalDepreciationPct: 0, functionalDepreciation: 0,
      economicDepreciation: 0, costNotes: '', includeInReport: false,
    },
    income: {
      rentType: 'NNN', pgiPerSf: 1, vcPct: 5,
      operatingExpensePct: 5, taxRate: 1.1, capRate: 6, incomeNotes: '',
    },
    // subjectFinalValue: the $/SF basis ($/SF for improved property, $/Land SF
    // for vacant land). finalValue: the TOTAL $ it implies. The two are linked —
    // linkSalesValue() keeps them consistent, so either one can be typed and the
    // other fills in from salesBasisArea(). 0/0 = not set, so the computed
    // correlated rate is used. computeSales still honours the old precedence
    // (total first, then rate) for data saved before the link existed.
    sales: { remarks: '', subjectFinalValue: 0, finalValue: 0, comparables: [] },
    cover: {
      // transfer
      totalPosted: 0,
      // appeal
      hearingDate: '', caseNumber: '', applicant: '', agent: '',
      currentRollValue: 0, applicantOpinionValue: 0, assessorOpinionValue: 0,
      presentedBy: '',
      // Appeal: the appraiser's own conclusion, shown as the CONCLUDED VALUE
      // row on the overview page and the narrative's closing figure. Blank
      // falls back to the enrolled value, matching the reconciliation page.
      concludedValue: 0,
      // stipulation
      applicationNumber: '', applicantName: '', applicantAddress: '',
      agentName: '', agentAddress: '',
      tra: '', assessmentNo: '', arbNo: '', yearArbCreated: '',
      location: '', supplementalNo: '', acreage: '', use: '',
      factsJustifying: '',
      valueCategories: [
        { category: 'Land', code: '01', rollValue: 0, stipulatedValue: 0 },
        { category: 'Structures', code: '02', rollValue: 0, stipulatedValue: 0 },
        { category: 'Fixtures', code: '03', rollValue: 0, stipulatedValue: 0 },
        { category: 'Trees & Vines', code: '05', rollValue: 0, stipulatedValue: 0 },
        { category: 'Business Pers. Prop.', code: '08', rollValue: 0, stipulatedValue: 0 },
        { category: 'Other', code: '', rollValue: 0, stipulatedValue: 0 },
      ],
    },
    // Appeal narrative page. Each section is generated from the parcel data
    // (size, type, year built, condition, last sale, the approach values);
    // the four *Override strings replace a generated section wholesale when
    // filled, so boilerplate can be reworded per case without losing the
    // defaults for every other case. occupant/occupantBusiness feed the
    // SUBJECT PROPERTY paragraph, which cannot be derived from any field.
    narrative: {
      occupant: '', occupantBusiness: '',
      introductionOverride: '', subjectOverride: '',
      valuationOverride: '', conclusionOverride: '',
    },
    // Supporting PDF attachments (cap-rate / lease-rate comps, broker packets).
    // Each attachment: { id, name, title?, source: 'pending'|'server',
    // dataUrl?, file?, createdAt }. While source is 'pending' the whole PDF is a
    // base64 data URL
    // kept client-side (state.data + IndexedDB); it is uploaded to the server
    // only on an explicit Save-as-WIP / Finalize (main.js flushPendingAttachments),
    // at which point source flips to 'server' and file is set. Each page is
    // appended to the end of the report as a full 8.5x11" sheet (report.js).
    attachments: [],
  };
}

export function normalizeParcel(parcel) {
  const base = createEmptyParcel('');
  if (!parcel || typeof parcel !== 'object') return base;
  const p = parcel;
  // Income: spread-merge, then migrate the legacy split vacancy/collection
  // fields into the single V&C rate and fill the tax-rate default.
  const income = { ...base.income, ...(p.income ?? {}) };
  if (income.vcPct == null) income.vcPct = safe(income.vacancyPct) + safe(income.collectionLossPct) || base.income.vcPct;
  if (income.taxRate == null) income.taxRate = base.income.taxRate;
  return {
    property: { ...base.property, ...(p.property ?? {}) },
    land: { ...base.land, ...(p.land ?? {}) },
    improvements: {
      primary: { ...base.improvements.primary, ...(p.improvements?.primary ?? {}) },
      outbuildings: Array.isArray(p.improvements?.outbuildings) ? p.improvements.outbuildings : base.improvements.outbuildings,
    },
    cost: { ...base.cost, ...(p.cost ?? {}) },
    income,
    sales: {
      ...base.sales, ...(p.sales ?? {}),
      comparables: Array.isArray(p.sales?.comparables) ? p.sales.comparables : base.sales.comparables,
    },
    cover: {
      ...base.cover, ...(p.cover ?? {}),
      valueCategories: Array.isArray(p.cover?.valueCategories)
        ? base.cover.valueCategories.map((row, i) => ({ ...row, ...(p.cover.valueCategories[i] ?? {}) }))
        : base.cover.valueCategories,
    },
    narrative: { ...base.narrative, ...(p.narrative ?? {}) },
    // Attachments: carry the provided list through (default = []). Mirrors the
    // C# AppraisalData.Normalize Attachments passthrough.
    attachments: Array.isArray(p.attachments) ? p.attachments : base.attachments,
  };
}

// --- GIS (satellite) photo resolution ---------------------------------------
// GIS photos are composited in the browser (see mapimg.js) instead of being
// rendered server-side. The resolve*() functions return a lightweight marker
// for a GIS photo so the report/panels render instantly; photoImg()/
// loadGisImage() then swap in the composited data URL once it's ready (cached
// per APN in mapimg.js).
export const GIS_MARKER = 'gis:';
const gisUrl = (apn) => GIS_MARKER + encodeURIComponent(String(apn).trim());

// A captured interactive-map view (the user's pan/zoom) is stored on the
// parcel as property.customMapView = { bounds: [xmin, ymin, xmax, ymax] }.
// The cover photo resolves to this marker so the report composites the exact
// viewport instead of the default parcel-bbox framing.
export const CUSTOM_VIEW_MARKER = 'gis:custom:';
const customViewUrl = (apn, bounds) =>
  CUSTOM_VIEW_MARKER + encodeURIComponent(String(apn).trim()) + ':' +
  bounds.map((b) => Math.round(b * 1e6) / 1e6).join(',');

// Swap a GIS marker into a real composited satellite data URL on an <img>.
// No-op for non-GIS urls. Best-effort: on failure (no geometry / imagery) the
// image element is removed.
export async function loadGisImage(imgEl, url) {
  if (!imgEl || typeof url !== 'string' || !url.startsWith(GIS_MARKER)) return;
  // Custom-view marker: composite the captured interactive-map viewport.
  if (url.startsWith(CUSTOM_VIEW_MARKER)) {
    const rest = url.slice(CUSTOM_VIEW_MARKER.length);
    const sep = rest.indexOf(':');
    const apn = decodeURIComponent(rest.slice(0, sep));
    const bounds = rest.slice(sep + 1).split(',').map(Number);
    try {
      let rings = [];
      const r = await fetch('/api/parcel-data/' + encodeURIComponent(apn));
      if (r.ok) { const j = await r.json(); rings = parseWktRings(j.shape || ''); }
      const dataUrl = await compositeBounds(bounds, [{ apn, rings }]);
      if (dataUrl) imgEl.src = dataUrl;
      else imgEl.remove();
    } catch { imgEl.remove(); }
    return;
  }
  const apn = decodeURIComponent(url.slice(GIS_MARKER.length));
  try {
    const dataUrl = await compositeParcelMap(apn);
    if (dataUrl) imgEl.src = dataUrl;
    else imgEl.remove();
  } catch { imgEl.remove(); }
}

// Create an <img> for a resolved photo url. GIS markers get a placeholder and
// are filled in asynchronously by loadGisImage; other urls are set directly.
export function photoImg(url, alt = '') {
  const img = document.createElement('img');
  img.alt = alt;
  if (typeof url === 'string' && url.startsWith(GIS_MARKER)) {
    img.src = ''; // placeholder; loadGisImage fills it (avoids a broken image)
    loadGisImage(img, url);
  } else {
    img.src = url;
  }
  return img;
}

// --- Google static map ---------------------------------------------------------
// The /api/staticmap proxy (key stays server-side — see Program.cs) framed on
// an address + city with a red pin. A 'map' photo is fully determined by the
// address it was captured from, so this is also its fallback when the embedded
// data URL is missing.
export function staticMapUrl(addr, city) {
  const center = [addr, city].map((v) => String(v ?? '').trim()).filter(Boolean).join(', ');
  if (!center) return null;
  return '/api/staticmap'
    + `?center=${encodeURIComponent(center)}`
    + '&zoom=14&size=560x400&scale=2&maptype=hybrid'
    + `&markers=${encodeURIComponent(`size:mid|color:0xFF0000|${center}`)}`;
}

// --- subject image resolution -------------------------------------------------
// Resolves a single photo reference to a displayable URL.
//   { source: "gis" }              → a GIS marker (composited in the browser)
//   { source: "upload", file }     → /api/parcel-photos/{apn}/{file}
//   { source: "map", dataUrl }     → the data URL (Google map, stays local)
//   null / undefined               → null (no image)
export function resolvePhotoUrl(data, photo) {
  const p = data?.property;
  if (!p || !photo) return null;
  // Pending photo (not yet finalized): the image is a base64 data URL kept in
  // the appraisal data. 'upload' photos are uploaded to the parcel page on
  // finalize; 'map' photos (Google Static Map) stay with the report on the
  // user's PC and are never uploaded.
  if (photo.dataUrl) return photo.dataUrl;
  if (photo.source === 'gis' && p.apn) return gisUrl(p.apn);
  if (photo.source === 'upload' && p.apn && photo.file)
    return `/api/parcel-photos/${encodeURIComponent(p.apn)}/${encodeURIComponent(photo.file)}`;
  // A 'map' photo with no embedded data URL (saved before data URLs were
  // persisted) re-derives the same image from the address it was captured from.
  if (photo.source === 'map') return staticMapUrl(p.address, p.city);
  return null;
}

// Resolves the subject's explicit photos (uploads and Google maps — never the
// GIS satellite, which belongs to the cover) to displayable URLs. Combines the
// legacy single subjectImage with the subjectPhotos list, deduped.
// Returns [] when there are no explicit photos.
export function resolveSubjectPhotoUrls(data) {
  const p = data?.property;
  if (!p) return [];
  const urls = [];
  const push = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  if (p.subjectImage && p.subjectImage.source !== 'gis') push(resolvePhotoUrl(data, p.subjectImage));
  for (const ph of Array.isArray(p.subjectPhotos) ? p.subjectPhotos : []) {
    if (ph && ph.source !== 'gis') push(resolvePhotoUrl(data, ph));
  }
  return urls;
}

// Resolves the legacy single subjectImage reference to a displayable URL.
// Kept for the cover's satellite fallback and the map sheet.
//   { source: "gis" }              → a GIS marker (composited in the browser)
//   { source: "upload", file }     → /api/parcel-photos/{apn}/{file}
//   legacy base64 data URL         → returned as-is (migration path)
//   null / undefined               → null (no image)
export function resolveSubjectImageUrl(data) {
  const p = data?.property;
  if (!p) return null;
  if (p.subjectImage) return resolvePhotoUrl(data, p.subjectImage);
  if (p.subjectPhotoUrl) return p.subjectPhotoUrl;
  return null;
}

// Resolves the effective cover/subject photo URL, honoring an explicit
// "none" choice. When subjectImage is { source: "none" } the user has
// deliberately removed the photo, so we return null (no GIS fallback).
// Precedence: an explicit photo (upload/Google map/data URL) > a captured
// interactive-map view (customMapView) > the default GIS parcel framing.
export function resolveCoverPhotoUrl(data) {
  const p = data?.property;
  if (!p) return null;
  if (p.subjectImage && p.subjectImage.source === 'none') return null;
  const explicit = resolveSubjectImageUrl(data);
  // An explicit photo (not the GIS satellite marker) wins outright.
  if (explicit && !explicit.startsWith(GIS_MARKER)) return explicit;
  // A captured interactive-map view beats the default GIS framing.
  if (p.customMapView && Array.isArray(p.customMapView.bounds) && p.apn)
    return customViewUrl(p.apn, p.customMapView.bounds);
  return explicit || (p.apn ? gisUrl(p.apn) : null);
}

// Set/clear the captured interactive-map view on the parcel. The bounds are
// Web-Mercator [xmin, ymin, xmax, ymax] from the live map's getView().
export function setCustomMapView(data, bounds) {
  const p = data?.property;
  if (!p || !Array.isArray(bounds) || bounds.length !== 4) return;
  p.customMapView = { bounds: bounds.map(Number) };
}
export function clearCustomMapView(data) {
  const p = data?.property;
  if (!p) return;
  delete p.customMapView;
}

// --- comp image resolution ----------------------------------------------------
// Comps carry their own photos (comp.photos), keyed by the comp's own APN so a
// comp's satellite/uploaded photos are independent of the subject's.
export function resolveCompPhotoUrl(comp, photo) {
  const apn = String(comp?.parcel || '').trim();
  if (!apn || !photo) return null;
  // Pending photo (not yet finalized): base64 data URL in the appraisal data.
  if (photo.dataUrl) return photo.dataUrl;
  if (photo.source === 'gis') return gisUrl(apn);
  if (photo.source === 'upload' && photo.file)
    return `/api/parcel-photos/${encodeURIComponent(apn)}/${encodeURIComponent(photo.file)}`;
  if (photo.source === 'map') return staticMapUrl(comp.address, comp.city);
  return null;
}

// Resolves a comp's photo list (comp.photos) to displayable URLs.
export function resolveCompPhotoUrls(comp) {
  const photos = Array.isArray(comp?.photos) ? comp.photos : [];
  return photos.map((ph) => resolveCompPhotoUrl(comp, ph)).filter(Boolean);
}

// Migrate legacy data: strip base64 subjectPhotoUrl, seed the multi-photo list.
// Called on load so old saved appraisals work with the new model. The GIS
// satellite is always available (shown on the cover), so only explicit uploads
// are carried into subjectPhotos.
export function migrateSubjectImage(data) {
  const p = data?.property;
  if (!p) return;
  if (!Array.isArray(p.subjectPhotos)) p.subjectPhotos = [];
  // Carry over a legacy single uploaded photo into the list (deduped).
  if (p.subjectImage && p.subjectImage.source === 'upload' && p.subjectImage.file) {
    const f = p.subjectImage.file;
    if (!p.subjectPhotos.some((ph) => ph && ph.source === 'upload' && ph.file === f)) {
      p.subjectPhotos.push({ source: 'upload', file: f });
    }
  }
  delete p.subjectPhotoUrl;
  delete p.mapImageUrl;
}

// --- API ---------------------------------------------------------------------

async function req(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.status === 204 ? null : res.json();
}

const json = (body) => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  listAppraisals: () => req('/api/appraisals'),
  getAppraisal: (id) => req(`/api/appraisals/${id}`),
  createAppraisal: (data) => req('/api/appraisals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) }),
  updateAppraisal: (id, data) => req(`/api/appraisals/${id}`, json({ data })),
  deleteAppraisal: (id) => req(`/api/appraisals/${id}`, { method: 'DELETE' }),
  finalize: (appraisalId, data) => req('/api/finalize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appraisalId, data }) }),
  getPermanentComps: () => req('/api/permanent-comps'),
  getTransferComps: () => req('/api/transfer-comps'),
  searchTransferComps: (q) => req('/api/transfer-comps/search?q=' + encodeURIComponent(q)),
  rule2Status: () => req('/api/rule2/status'),
  rule2Run: () => req('/api/rule2/run', { method: 'POST' }),
  getBucketRows: (bucket) => req(`/api/rule2/bucket-rows/${bucket}`),
  getWorkQueue: (type) => req(`/api/workqueue/${type}`),
  getTenant: () => req('/api/tenant'),
  saveTenant: (data) => req('/api/tenant', json(data)),
  parcelSearch: (q) => req('/api/parcel-search?q=' + encodeURIComponent(q)),
  getParcelData: (apn) => req('/api/parcel-data/' + encodeURIComponent(apn)),
  // CoStar export -> raw rows. Parsed server-side (Rule2.ReadFile) so the
  // browser needs no spreadsheet library.
  parseCostarFile: (file) => {
    const fd = new FormData();
    fd.append('file', file);
    return req('/api/costar/parse', { method: 'POST', body: fd });
  },
};

// --- state -------------------------------------------------------------------

export const state = {
  id: null,        // null = unsaved (new)
  data: createEmptyParcel(''),
  tenant: { county: '', countyName: '', officeName: '', sealUrl: '' },
  dirty: false,
  // Multi-parcel portfolio: one appraisal spans multiple parcels. `data` is a
  // live reference to the active parcel (portfolio.parcels[activeParcelIndex])
  // so all existing form/report code keeps working unchanged.
  portfolio: { parcels: [], activeParcelIndex: 0 },
  viewMode: 'parcel', // 'parcel' | 'portfolio'
};
state.portfolio.parcels = [state.data];

export function markDirty() { state.dirty = true; }

export async function saveCurrent() {
  if (state.id === null) {
    const { id } = await api.createAppraisal(portfolioPayload());
    state.id = id;
  } else {
    try {
      await api.updateAppraisal(state.id, portfolioPayload());
    } catch (e) {
      // Stale id: the server row no longer exists (e.g. this WIP was deleted on
      // the server / another machine after we loaded it). The PUT 404s, so fall
      // back to creating a fresh appraisal so the save still succeeds.
      if (e && e.message && e.message.startsWith('404')) {
        const { id } = await api.createAppraisal(portfolioPayload());
        state.id = id;
        // Surface the fallback: the old WIP row was deleted elsewhere, so this
        // save silently created a NEW appraisal. Without the toast the user
        // could end up with two WIPs and no indication which one is live.
        toast('The saved WIP no longer exists on the server — a new one was created.', true);
      } else {
        throw e;
      }
    }
  }
  state.dirty = false;
  return state.id;
}

export async function loadAppraisal(id) {
  const { data } = await api.getAppraisal(id);
  state.id = id;
  applyPortfolio(normalizePortfolio(data));
  state.dirty = false;
}

export function newAppraisal() {
  state.id = null;
  const parcel = createEmptyParcel('');
  state.portfolio.parcels = [parcel];
  state.portfolio.activeParcelIndex = 0;
  state.viewMode = 'parcel';
  state.data = parcel;
  state.dirty = false;
}

// --- multi-parcel portfolio (one appraisal spans multiple parcels) -----------
// `state.data` is a live reference to the active parcel, so in-place form edits
// (form.js resolvePath) always land on the right parcel. The existing "open
// tabs" workspace (which appraisal) is orthogonal to this (which parcel within
// the active appraisal).

function clampIndex(i, len) {
  if (len <= 0) return 0;
  return Math.max(0, Math.min(i, len - 1));
}

// Re-point state.data at the active parcel (live reference, not a copy).
function syncActiveData() {
  state.data = state.portfolio.parcels[clampIndex(state.portfolio.activeParcelIndex, state.portfolio.parcels.length)];
}

export function isPortfolio() {
  return state.portfolio.parcels.length > 1;
}

export function activeParcelIndex() {
  return clampIndex(state.portfolio.activeParcelIndex, state.portfolio.parcels.length);
}

// The report mode: a multi-parcel appraisal always presents as a portfolio
// (portfolio cover + standard body sections). `state.viewMode` is serialized
// for back-compat (the C# Portfolio model round-trips it) but no longer drives
// any UI — the mode is derived from the parcel count alone.
export function reportMode() {
  return isPortfolio() ? 'portfolio' : 'parcel';
}

export function selectParcel(index) {
  state.portfolio.activeParcelIndex = clampIndex(index, state.portfolio.parcels.length);
  state.viewMode = 'parcel';
  syncActiveData();
  markDirty();
}

export function setViewMode(mode) {
  state.viewMode = mode;
  markDirty();
}

export function addParcel(apn) {
  state.portfolio.parcels.push(createEmptyParcel(apn ?? ''));
  state.portfolio.activeParcelIndex = state.portfolio.parcels.length - 1;
  state.viewMode = 'parcel';
  syncActiveData();
  markDirty();
}

export function removeParcel(index) {
  if (state.portfolio.parcels.length <= 1) return; // always keep at least one
  state.portfolio.parcels.splice(index, 1);
  let active = state.portfolio.activeParcelIndex;
  if (index === active) active = 0;
  else if (index < active) active = active - 1;
  state.portfolio.activeParcelIndex = clampIndex(active, state.portfolio.parcels.length);
  // A single-parcel appraisal is never a portfolio view; reset the (serialized)
  // viewMode so a stale 'portfolio' can't survive parcel removal.
  if (state.portfolio.parcels.length <= 1) state.viewMode = 'parcel';
  syncActiveData();
  markDirty();
}

// Serialize the whole portfolio for persistence (server / WIP / IndexedDB).
export function portfolioPayload() {
  return {
    parcels: state.portfolio.parcels,
    activeParcelIndex: state.portfolio.activeParcelIndex,
    viewMode: state.viewMode,
  };
}

// Normalize a stored doc into a portfolio. Accepts either a portfolio
// ({ parcels }) or a legacy single-parcel doc ({ property }).
export function normalizePortfolio(raw) {
  if (raw && Array.isArray(raw.parcels)) {
    const parcels = raw.parcels.map((p) => normalizeParcel(p));
    if (parcels.length === 0) parcels.push(createEmptyParcel(''));
    return {
      parcels,
      activeParcelIndex: clampIndex(raw.activeParcelIndex ?? 0, parcels.length),
      viewMode: raw.viewMode === 'portfolio' ? 'portfolio' : 'parcel',
    };
  }
  return { parcels: [normalizeParcel(raw)], activeParcelIndex: 0, viewMode: 'parcel' };
}

// Apply a normalized portfolio to state (used by load + tab switching).
export function applyPortfolio(pf) {
  state.portfolio.parcels = pf.parcels;
  state.portfolio.activeParcelIndex = pf.activeParcelIndex;
  state.viewMode = pf.viewMode;
  syncActiveData();
  migrateSubjectImage(state.data);
}

// --- multi-parcel workspace (open tabs) --------------------------------------
// A lightweight "open tabs" model mirroring the reference app's multi-parcel
// workspace. Each tab references a saved appraisal (by server id) or the
// current unsaved working appraisal. Switching/closing a dirty tab persists it
// first (assigning a server id), so at most one unsaved tab exists at a time.
let tabSeq = 0;
export const workspace = {
  tabs: [],        // [{ key, id, apn, address, dirty }]
  activeKey: null,
};

export function activeTab() {
  return workspace.tabs.find((t) => t.key === workspace.activeKey) || null;
}

// The case type a tab holds, read from its own data. Used to tell two tabs on
// the same parcel apart (a transfer and an appeal for one APN are two reports).
export function tabCaseType(t) {
  return t.data?.property?.caseType || t.caseType || 'transfer';
}

// Register a tab (or focus an existing one for the same saved id). Returns the tab.
//
// The new tab captures the current state as its own data at birth. A tab that
// holds no data of its own is a liability: switchToTab has nothing to restore,
// and whatever happens to be on screen at that moment becomes the tab's
// appraisal — which is how two tabs ended up showing the same parcel.
export function addTab({ id = null, apn = '', address = '', dirty = false } = {}) {
  if (id !== null) {
    const existing = workspace.tabs.find((t) => t.id === id);
    if (existing) {
      // Re-opening a saved appraisal that is already open: openById has just
      // loaded it into state, so bring the tab's copy back in line.
      existing.data = state.data;
      existing.portfolio = portfolioPayload();
      existing.apn = apn || existing.apn;
      existing.address = address || existing.address;
      workspace.activeKey = existing.key;
      return existing;
    }
  }
  const tab = {
    key: ++tabSeq, id, apn, address, dirty,
    caseType: state.data?.property?.caseType || 'transfer',
    data: state.data,
    portfolio: portfolioPayload(),
  };
  workspace.tabs.push(tab);
  workspace.activeKey = tab.key;
  return tab;
}

export function closeTab(key) {
  const idx = workspace.tabs.findIndex((t) => t.key === key);
  if (idx < 0) return;
  workspace.tabs.splice(idx, 1);
  if (workspace.activeKey === key) {
    const next = workspace.tabs[idx] || workspace.tabs[idx - 1] || workspace.tabs[0];
    workspace.activeKey = next ? next.key : null;
  }
}

// --- local workspace persistence (IndexedDB) ---------------------------------
// The open workspace (all tabs + their data) is persisted to IndexedDB — this
// browser only — on every change so an accidental refresh (F5) restores it.
// This is local crash/refresh recovery, NOT a server copy: no server row is
// created on edit. Only a manual "Save as WIP" or "Finalize" writes to the
// server. The debounced hook is still named scheduleAutosave (it IS an
// autosave — just a local one) so existing call sites keep working.
const IDB_NAME = 'rivco-appraisal';
const IDB_VERSION = 1;
const IDB_STORE = 'workspace';
const IDB_KEY = 'current';

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(key, value) {
  const db = await openIdb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function idbGet(key) {
  const db = await openIdb();
  const out = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const rq = tx.objectStore(IDB_STORE).get(key);
    rq.onsuccess = () => resolve(rq.result ?? null);
    rq.onerror = () => reject(rq.error);
  });
  db.close();
  return out;
}
async function idbDel(key) {
  const db = await openIdb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// Snapshot the active tab's current data into its tab record so it survives a
// tab switch without a server write. Keeps the tab's label + dirty flag in sync.
export function snapshotActiveTab() {
  const t = activeTab();
  if (!t) return;
  t.data = state.data;
  t.portfolio = portfolioPayload();
  t.dirty = state.dirty;
  t.caseType = state.data?.property?.caseType || t.caseType;
  t.apn = state.data?.property?.apn || t.apn;
  t.address = state.data?.property?.address || t.address;
}

// Serialize the open workspace (all tabs + their data) for local persistence.
function workspaceSnapshot() {
  const active = activeTab();
  return {
    tabs: workspace.tabs.map((t) => ({
      key: t.key, id: t.id, apn: t.apn, address: t.address, dirty: t.dirty,
      caseType: t.caseType || tabCaseType(t),
      data: (t.key === active?.key ? state.data : t.data) || null,
      portfolio: (t.key === active?.key ? portfolioPayload() : t.portfolio) || null,
    })),
    activeKey: workspace.activeKey,
    savedAt: new Date().toISOString(),
  };
}

let localSaveTimer = null;

// `force` bypasses the dirty check — workspace structure changes (opening /
// closing tabs) must be persisted even when the active appraisal is clean,
// otherwise a reload restores a stale tab list.
export function scheduleAutosave(force = false) {
  if (!state.dirty && !force) return;
  if (localSaveTimer) clearTimeout(localSaveTimer);
  localSaveTimer = setTimeout(runLocalSave, 800);
}

async function runLocalSave() {
  localSaveTimer = null;
  try { await idbPut(IDB_KEY, workspaceSnapshot()); } catch { /* IndexedDB unavailable */ }
}

// Restore the open workspace from IndexedDB (F5 recovery). Returns true if a
// workspace was restored, false if there was nothing to restore.
export async function restoreWorkspaceLocal() {
  try {
    const rec = await idbGet(IDB_KEY);
    if (!rec || !Array.isArray(rec.tabs) || rec.tabs.length === 0) return false;
    workspace.tabs = rec.tabs.map((t) => ({
      key: t.key, id: t.id ?? null, apn: t.apn || '', address: t.address || '',
      dirty: !!t.dirty,
      caseType: t.caseType || '',
      data: (t.data && t.data.property) ? t.data : null,
      portfolio: t.portfolio || null,
    }));
    // Collapse duplicate tabs left by the old tab-dedup bug (several tabs for
    // the same parcel AND case type). For each parcel+case-type pair keep the
    // tab that was active, else the first; drop the rest. Blank ("New") tabs are
    // left untouched. Keyed on the case type too: a transfer and an appeal for
    // one APN are two different reports and must both survive.
    {
      const byApn = new Map();
      for (const t of workspace.tabs) {
        const a = String(t.apn || '').trim();
        if (!a) continue;
        const k = `${a}|${t.caseType || tabCaseType(t)}`;
        if (!byApn.has(k)) byApn.set(k, []);
        byApn.get(k).push(t);
      }
      const drop = new Set();
      for (const tabs of byApn.values()) {
        if (tabs.length <= 1) continue;
        const keep = tabs.find((t) => t.key === rec.activeKey) || tabs[0];
        for (const t of tabs) if (t !== keep) drop.add(t.key);
      }
      if (drop.size) workspace.tabs = workspace.tabs.filter((t) => !drop.has(t.key));
    }
    const active = workspace.tabs.find((t) => t.key === rec.activeKey) || workspace.tabs[0];
    workspace.activeKey = active.key;
    state.id = active.id ?? null;
    // Prefer the stored portfolio; fall back to the legacy single-parcel data.
    applyPortfolio(normalizePortfolio(active.portfolio || active.data));
    state.dirty = !!active.dirty;
    return true;
  } catch { return false; }
}

// Drop the locally-persisted workspace (e.g. after a clean save/close).
export async function clearLocalWorkspace() {
  try { await idbDel(IDB_KEY); } catch { /* ignore */ }
}

// --- WIP export ---------------------------------------------------------------
// Lossless JSON download of the working appraisal (mirrors the reference
// app's .wip.json). The envelope carries provenance; `data` is the appraisal.
export function exportWip() {
  const payload = {
    app: 'rivco-appraisal',
    version: 2,
    exportedAt: new Date().toISOString(),
    data: portfolioPayload(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(state.data.property.apn || 'appraisal').replace(/[^\w-]/g, '_')}_wip_${todayISO()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Parse a "Save to PC" export back into an appraisal document. Throws a
// readable message for anything that is not one of ours, so the caller can show
// it verbatim. Accepts the { app, version, data } envelope as well as a bare
// appraisal or portfolio document (hand-edited or from an older export).
//
// Photos travel as references, not bytes: exportWip flushes pending uploads to
// the parcel page first, so an imported doc resolves them through
// /api/parcel-photos/{apn}/{file} exactly like a server-loaded WIP does.
export function parseWipExport(text) {
  let doc;
  try {
    doc = JSON.parse(String(text ?? ''));
  } catch {
    throw new Error('that file is not valid JSON');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('that file is not a WIP export');
  }
  const data = doc.app === 'rivco-appraisal'
    ? doc.data
    : (doc.data && typeof doc.data === 'object' ? doc.data : doc);
  if (!data || typeof data !== 'object' || (!data.property && !Array.isArray(data.parcels))) {
    throw new Error('that file carries no appraisal data');
  }
  return data;
}

// --- local (machine-only) comp store -----------------------------------------
// CSV-imported comps live in localStorage: they exist only on this machine,
// in this browser. Permanent comps (finalized appraisals) live server-side.
// ---------------------------------------------------------------------------

const LOCAL_COMPS_KEY = 'rivco.localComps';

export function getLocalComps() {
  try {
    const raw = localStorage.getItem(LOCAL_COMPS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function setLocalComps(list) {
  localStorage.setItem(LOCAL_COMPS_KEY, JSON.stringify(list));
}

export function clearLocalComps() {
  localStorage.removeItem(LOCAL_COMPS_KEY);
}

// Minimal CSV parse: quoted fields, escaped quotes (""), CRLF/LF, BOM.
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0].trim() !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Header aliases (lowercase) → CompRecord field.
const CSV_FIELD_MAP = {
  apn: ['apn', 'parcel', 'parcel#', 'parcel number', 'apn#'],
  address: ['address', 'street', 'street address', 'location'],
  city: ['city'],
  saleDate: ['saledate', 'sale date', 'transfer date', 'date', 'recorded date'],
  price: ['price', 'sale price', 'saleprice', 'cash eq sale price', 'cash equivalent sale price', 'amount'],
  age: ['age'],
  quality: ['quality'],
  condition: ['condition'],
  landArea: ['landarea', 'land area', 'acres', 'land (acres)'],
  buildingArea: ['buildingarea', 'building area', 'building sf', 'gross floor area', 'gfa', 'sf', 'area'],
  clearHeight: ['clearheight', 'clear height'],
  zoning: ['zoning'],
  propertyType: ['propertytype', 'property type', 'type'],
};
const CSV_NUM_FIELDS = ['price', 'age', 'landArea', 'buildingArea', 'clearHeight', ...ADJ_FIELDS];

function csvRowToComp(header, row) {
  const get = (names) => {
    for (const n of names) {
      const idx = header.indexOf(n);
      if (idx >= 0 && row[idx] !== undefined && String(row[idx]).trim() !== '') return String(row[idx]).trim();
    }
    return '';
  };
  const apn = get(CSV_FIELD_MAP.apn);
  if (!apn) return null;
  const rec = {
    apn,
    address: get(CSV_FIELD_MAP.address),
    city: get(CSV_FIELD_MAP.city),
    saleDate: get(CSV_FIELD_MAP.saleDate),
    quality: get(CSV_FIELD_MAP.quality),
    condition: get(CSV_FIELD_MAP.condition),
    zoning: get(CSV_FIELD_MAP.zoning),
    propertyType: get(CSV_FIELD_MAP.propertyType),
    sourceReport: '',
    subjectApn: '',
    photoUrl: '',
  };
  for (const f of CSV_NUM_FIELDS) {
    const n = parseFloat(get(CSV_FIELD_MAP[f] ?? [f.toLowerCase()]));
    rec[f] = Number.isFinite(n) ? n : 0;
  }
  return rec;
}

// --- CoStar import ------------------------------------------------------------
// CoStar exports arrive as a spreadsheet. /api/costar/parse hands back the raw
// rows (one object per row, keyed by the export's own header names); these pure
// functions turn them into comp records and compare them against the county
// parcel record. Pure and exported so test/costar.test.js can exercise them
// without a DOM.
//
// The header alias lists below are deliberately loose: CoStar renames columns
// between report types and versions, and an unrecognized column simply stays
// blank rather than failing the import.

const SF_PER_ACRE = 43560;

// Excel stores dates as days since 1899-12-30. Rule2.ReadXlsx returns cell
// values verbatim and does not apply number formats, so a date-formatted cell
// reaches us as a serial number rather than text.
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
const EXCEL_MAX_SERIAL = 1095788; // 9999-12-31

export function excelSerialToIso(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 1 || n > EXCEL_MAX_SERIAL) return '';
  return new Date(EXCEL_EPOCH_UTC + Math.round(n) * 86400000).toISOString().slice(0, 10);
}

// Any date shape a CoStar export uses -> ISO (YYYY-MM-DD), or '' if unparseable.
export function normalizeSaleDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^\d{4,6}(\.\d+)?$/.test(s)) {
    const iso = excelSerialToIso(s);
    if (iso) return iso;
  }
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let y = m[3];
    if (y.length === 2) y = (Number(y) > 50 ? '19' : '20') + y;
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return '';
}

// "$1,250,000" / "12,400 SF" / "4.35 ac" / "(1,200)" -> number. Accounting
// parentheses are treated as negative.
export function parseNum(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = String(v).trim();
  if (!s) return 0;
  const neg = /^\(.*\)$/.test(s);
  const n = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return 0;
  return neg ? -n : n;
}

// Header text -> a comparable token. "Building Size (SF)" and "building  size"
// both reduce to "building size".
function normHeader(h) {
  return String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Normalized CoStar header -> comp field. Keys are the fields we can compare
// against the county record; landArea is square feet and landAcres is acres,
// resolved to one value at parse time.
const COSTAR_FIELD_MAP = {
  apn: ['apn', 'apn number', 'apn no', 'parcel number', 'parcel number 1 min', 'parcel no', 'parcel id', 'parcel', 'assessor parcel number', 'assessor apn', 'pin', 'parcel number apn'],
  address: ['address', 'street address', 'property address', 'location address', 'site address', 'street', 'location'],
  city: ['city', 'town', 'property city'],
  saleDate: ['sale date', 'date of sale', 'sale date recorded', 'transfer date', 'recordation date', 'closed date', 'sold date', 'date sold'],
  price: ['sale price', 'price', 'sales price', 'purchase price', 'consideration', 'sale amount', 'sale price usd'],
  buildingArea: ['building size', 'building area', 'building sf', 'gross building area', 'gba', 'gross floor area', 'gfa', 'rsa', 'rentable square feet', 'building size sf', 'improvement size', 'total building area'],
  landArea: ['lot size', 'land size', 'land area', 'lot area', 'site size', 'lot sf', 'land sf', 'site sqft', 'lot sq ft', 'land square feet', 'lot size sf', 'land area sf'],
  landAcres: ['lot size acres', 'land size acres', 'lot acres', 'land acres', 'acres', 'lot size ac', 'land area acres', 'land area ac'],
  yearBuilt: ['year built', 'yr built', 'construction year', 'effective year built', 'year'],
  age: ['age', 'building age', 'effective age'],
  clearHeight: ['clear height', 'clear height ft', 'clearance', 'clear span'],
  quality: ['quality', 'construction quality', 'build quality'],
  condition: ['condition', 'property condition'],
  zoning: ['zoning', 'zone'],
  propertyType: ['property type', 'type', 'property subtype', 'subtype', 'property use', 'usage'],
};

// CoStar columns the comp model has no home for. They are recognized — so the
// import stays quiet about them — but discarded. Derived or listing-only fields:
// price per SF and cap rate are computed downstream, state is implied by the
// city, and the rest describe the listing rather than the sale.
const COSTAR_IGNORED_HEADERS = new Set([
  'property state', 'price per sf', 'actual cap rate', 'property name', 'number of units',
]);

// Build a normalized-header -> field index for one export, recording which
// columns were recognized so the UI can report an unmapped export honestly.
function costarHeaderIndex(rows) {
  const seen = new Set();
  for (const r of rows) for (const k of Object.keys(r || {})) seen.add(k);
  const byField = new Map();   // field -> header (first match wins)
  const matched = new Set();
  for (const header of seen) {
    const nh = normHeader(header);
    if (!nh) continue;
    if (COSTAR_IGNORED_HEADERS.has(nh)) { matched.add(header); continue; }
    for (const [field, aliases] of Object.entries(COSTAR_FIELD_MAP)) {
      if (byField.has(field)) continue;
      if (aliases.includes(nh)) { byField.set(field, header); matched.add(header); break; }
    }
  }
  return { byField, matched, all: [...seen] };
}

// One export row -> a comp-shaped record. Returns null when the row carries
// neither an APN nor an address (nothing to match a parcel against).
function costarRowToRecord(row, byField) {
  const get = (field) => {
    const h = byField.get(field);
    return h === undefined ? '' : String(row[h] ?? '').trim();
  };
  const apn = get('apn');
  const address = get('address');
  if (!apn && !address) return null;

  // Land: an explicit acres column wins; otherwise a square-feet column is
  // converted. The comp's landArea is always acres.
  let landAcres = parseNum(get('landAcres'));
  if (!landAcres) {
    const sf = parseNum(get('landArea'));
    if (sf > 0) landAcres = sf / SF_PER_ACRE;
  }

  return {
    apn,
    address,
    city: get('city'),
    saleDate: normalizeSaleDate(get('saleDate')),
    price: parseNum(get('price')),
    buildingArea: parseNum(get('buildingArea')),
    landArea: landAcres,
    yearBuilt: parseNum(get('yearBuilt')),
    age: parseNum(get('age')),
    clearHeight: parseNum(get('clearHeight')),
    quality: get('quality'),
    condition: get('condition'),
    zoning: get('zoning'),
    propertyType: get('propertyType'),
  };
}

// Raw export rows -> { records, matchedHeaders, unmatchedHeaders }.
export function parseCostarRows(rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  if (list.length === 0) return { records: [], matchedHeaders: [], unmatchedHeaders: [] };
  const { byField, matched, all } = costarHeaderIndex(list);
  const records = [];
  for (const row of list) {
    const rec = costarRowToRecord(row, byField);
    if (rec) records.push(rec);
  }
  return {
    records,
    matchedHeaders: [...matched],
    unmatchedHeaders: all.filter((h) => !matched.has(h)),
  };
}

// County parcel record -> the same field shape, so the two can be diffed
// like-for-like. Mirrors the mapping applyParcelFields() uses for the subject.
export function parcelToCompFields(p) {
  if (!p || typeof p !== 'object') return null;
  const buildings = Array.isArray(p.imprv) ? p.imprv : [];
  let totalSf = 0;
  for (const bld of buildings) {
    for (const det of bld.details || []) {
      if (det.label === 'Actual Area sqft') totalSf += parseNum(det.value);
    }
  }
  const det0 = (buildings[0] && buildings[0].details) || [];
  const get0 = (label) => {
    const x = det0.find((d) => d.label === label);
    return x ? String(x.value ?? '').trim() : '';
  };
  const district = String(p.District || '').trim();
  const acres = parseNum(p.acreage);
  const sqft = parseNum(p.SquareFeet);
  const lastSale = Array.isArray(p.sales) && p.sales.length ? p.sales[0] : null;
  return {
    apn: String(p.Account ?? '').trim(),
    address: String(p.address ?? '').trim(),
    city: district ? normalizeCity(district.split(' ').slice(1).join(' ')) : '',
    saleDate: lastSale ? normalizeSaleDate(lastSale.saledate) : '',
    price: lastSale ? parseNum(lastSale.SalePrice) : 0,
    buildingArea: totalSf,
    landArea: acres > 0 ? acres : (sqft > 0 ? sqft / SF_PER_ACRE : 0),
    yearBuilt: parseNum(get0('Year Built') || get0('Effective Year Built')),
    quality: get0('Quality'),
    condition: get0('Cond'),
    zoning: String(p.Zoning ?? '').trim(),
    propertyType: String(p.class_code ?? '').trim(),
  };
}

// Fields the review dialog offers a source choice for — i.e. the fields BOTH
// sources can supply. A third element marks a field the county can never
// supply: it is listed so the appraiser can see what CoStar said, but there is
// nothing to choose between, so no radio is drawn and the county value is never
// substituted.
const COMPARE_FIELDS = [
  ['apn', 'APN'],
  ['address', 'Address'],
  ['city', 'City'],
  ['saleDate', 'Sale Date'],
  ['price', 'Sale Price'],
  ['buildingArea', 'Building SF'],
  ['landArea', 'Land (Acres)'],
  ['yearBuilt', 'Year Built'],
  ['quality', 'Quality'],
  ['condition', 'Condition'],
  ['propertyType', 'Property Type'],
  // The county's building details are Building Type, Year Built, Cond, Quality,
  // Stories, Framing, Actual Area sqft and friends — no age and no clear
  // height. Clear height is the one industrial appraisers actually adjust on,
  // so it is worth showing even though CoStar is the only source.
  ['age', 'Age (yrs)', true],
  ['clearHeight', 'Clear Height (ft)', true],
];

// Tolerances: small differences are noise (rounding, unit conventions), not a
// real disagreement worth making the appraiser adjudicate.
const NUM_TOLERANCE = { price: 0.005, buildingArea: 0.02, landArea: 0.02, yearBuilt: 0 };

function fieldsAgree(field, a, b) {
  const tol = NUM_TOLERANCE[field];
  if (tol !== undefined) {
    const x = Number(a) || 0, y = Number(b) || 0;
    if (x === 0 && y === 0) return true;
    if (Math.max(Math.abs(x), Math.abs(y)) === 0) return false;
    return Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y)) <= tol;
  }
  const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (field === 'address') return norm(a).replace(/[^a-z0-9]/g, '') === norm(b).replace(/[^a-z0-9]/g, '');
  return norm(a) === norm(b);
}

// Compare a CoStar record against the county parcel record. Returns one entry
// per field with both values, whether they agree, and which source the dialog
// should default to (CoStar — the appraiser chose to import it).
export function diffCostarVsParcel(costar, parcel) {
  const county = parcelToCompFields(parcel);
  if (!county) return { county: null, fields: [] };
  const fields = COMPARE_FIELDS.map(([key, label, costarOnly]) => {
    const cVal = costar?.[key] ?? '';
    const pVal = county[key] ?? '';
    const blank = (v) => v === '' || v === 0 || v === null || v === undefined;
    return {
      field: key,
      label,
      costarOnly: !!costarOnly,
      costar: cVal,
      county: pVal,
      // A field only counts as a disagreement when BOTH sources have a value;
      // a blank is a gap to fill, not a conflict.
      conflict: !blank(cVal) && !blank(pVal) && !fieldsAgree(key, cVal, pVal),
      missing: blank(cVal) && !blank(pVal),
      agree: fieldsAgree(key, cVal, pVal),
    };
  });
  return { county, fields };
}

// Apply the appraiser's source choices on top of a CoStar record: `choices`
// maps field -> 'costar' | 'county'. Returns a new record; the inputs are not
// mutated.
export function resolveCostarSources(costar, county, choices) {
  const out = { ...costar };
  for (const [key, , costarOnly] of COMPARE_FIELDS) {
    // A CoStar-only field has no county counterpart to fall back to, so a
    // stray 'county' choice must not blank it.
    if (costarOnly) continue;
    if ((choices?.[key] ?? 'costar') === 'county' && county) out[key] = county[key];
  }
  return out;
}

// Identity of a single sale record. A parcel can appear more than once in the
// comp repository (two sales of the same building), so APN alone is not unique.
export function compKey(parcel, saleDate) {
  return `${String(parcel || '').trim()}|${String(saleDate || '').trim()}`;
}

// Parse CSV text and merge into the machine-local comp store.
// Dedup key: APN + saleDate (against existing local comps and within the file).
export function importLocalComps(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) return { added: 0, skipped: 0 };
  const header = rows[0].map((h) => String(h).trim().toLowerCase());
  const existing = getLocalComps();
  const seen = new Set(existing.map((r) => compKey(r.apn, r.saleDate)));
  let added = 0, skipped = 0;
  for (const row of rows.slice(1)) {
    const rec = csvRowToComp(header, row);
    if (!rec) { skipped++; continue; }
    const key = compKey(rec.apn, rec.saleDate);
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    existing.push(rec);
    added++;
  }
  setLocalComps(existing);
  return { added, skipped };
}

