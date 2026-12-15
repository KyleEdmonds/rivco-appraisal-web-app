// CoStar import: spreadsheet rows -> comp records, and the CoStar-vs-county
// comparison the review dialog is built on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCostarRows,
  parcelToCompFields,
  diffCostarVsParcel,
  resolveCostarSources,
  normalizeSaleDate,
  excelSerialToIso,
  parseNum,
} from '../wwwroot/js/core.js';

// A CoStar-style export: one object per row, keyed by the export's own headers.
const COSTAR_ROWS = [
  {
    'APN': '0292-141-21-0005',
    'Street Address': '123 Main St',
    'City': 'Perris',
    'Sale Date': '03/15/2024',
    'Sale Price': '$1,250,000',
    'Building Size (SF)': '12,400',
    'Lot Size (SF)': '43,560',
    'Year Built': '1998',
    'Property Type': 'Retail',
    'Quality': 'C',
    'Notes': 'anchor tenant',
  },
  {
    'APN': '0292-141-21-0006',
    'Street Address': '456 Fifth St',
    'City': 'Perris',
    'Sale Date': '45321',            // Excel serial: 2024-01-30
    'Sale Price': '890,000',
    'Building Size (SF)': '8,100',
    'Lot Size (Acres)': '1.02',      // acres column, not SF
    'Year Built': '2005',
    'Property Type': 'Retail',
  },
];

test('parseCostarRows maps CoStar headers onto comp fields', () => {
  const { records, matchedHeaders, unmatchedHeaders } = parseCostarRows(COSTAR_ROWS);
  assert.equal(records.length, 2);

  const r = records[0];
  assert.equal(r.apn, '0292-141-21-0005');
  assert.equal(r.address, '123 Main St');
  assert.equal(r.city, 'Perris');
  assert.equal(r.saleDate, '2024-03-15');
  assert.equal(r.price, 1250000);          // "$1,250,000" -> number
  assert.equal(r.buildingArea, 12400);     // "12,400" -> number
  assert.equal(r.yearBuilt, 1998);
  assert.equal(r.propertyType, 'Retail');

  // An unrecognized column is reported, not silently swallowed.
  assert.ok(matchedHeaders.includes('Street Address'));
  assert.ok(unmatchedHeaders.includes('Notes'));
});

test('lot size in SF is converted to acres; an acres column is used as-is', () => {
  const { records } = parseCostarRows(COSTAR_ROWS);
  assert.ok(Math.abs(records[0].landArea - 1) < 1e-9);      // 43,560 SF -> 1.00 ac
  assert.ok(Math.abs(records[1].landArea - 1.02) < 1e-9);   // already acres
});

test('Excel serial sale dates are converted to ISO', () => {
  const { records } = parseCostarRows(COSTAR_ROWS);
  assert.equal(records[1].saleDate, '2024-01-30');
});

test('rows with neither APN nor address are skipped', () => {
  const { records } = parseCostarRows([
    { 'APN': '', 'Street Address': '', 'City': 'Nowhere' },
    { 'APN': '123', 'Street Address': '', 'City': 'X' },
  ]);
  assert.equal(records.length, 1);
});

test('an empty export yields no records rather than throwing', () => {
  assert.deepEqual(parseCostarRows([]), { records: [], matchedHeaders: [], unmatchedHeaders: [] });
  assert.deepEqual(parseCostarRows(null).records, []);
});

test('normalizeSaleDate handles the shapes CoStar exports use', () => {
  assert.equal(normalizeSaleDate('03/15/2024'), '2024-03-15');
  assert.equal(normalizeSaleDate('3-5-24'), '2024-03-05');
  assert.equal(normalizeSaleDate('2024-03-15'), '2024-03-15');
  assert.equal(normalizeSaleDate('45321'), '2024-01-30');
  assert.equal(normalizeSaleDate(''), '');
  assert.equal(normalizeSaleDate('soon'), '');
});

test('excelSerialToIso rejects out-of-range values', () => {
  assert.equal(excelSerialToIso(45321), '2024-01-30');
  assert.equal(excelSerialToIso(0), '');
  assert.equal(excelSerialToIso('abc'), '');
});

test('parseNum strips currency, thousands separators and units', () => {
  assert.equal(parseNum('$1,250,000'), 1250000);
  assert.equal(parseNum('12,400 SF'), 12400);
  assert.equal(parseNum('(1,200)'), -1200);
  assert.equal(parseNum(''), 0);
  assert.equal(parseNum(null), 0);
});

// The exact column set CoStar's export picker offers. Every column except the
// five with no home in the comp model must be recognized.
const COSTAR_REAL_HEADERS = {
  'Parcel Number 1 (Min)': '233100005',
  'Property Address': '8880 Magnolia Ave',
  'Property City': 'Riverside',
  'Property State': 'CA',
  'Property Type': 'Office',
  'Building SF': '31,400',
  'Sale Price': '$4,150,000',
  'Price Per SF': '$132.17',
  'Sale Date': '03/15/2024',
  'Actual Cap Rate': '6.75%',
  'Property Name': 'Magnolia Commerce Park',
  'Year Built': '1988',
  'Land Area AC': '2.36',
  'Land Area SF': '102,802',
  'Zoning': 'C-2',
  'Age': '37',
  'Number of Units': '1',
  'Clear Height': '28',
};

test('parseCostarRows reads a real CoStar export column-for-column', () => {
  const { records } = parseCostarRows([COSTAR_REAL_HEADERS]);
  assert.equal(records.length, 1);
  const r = records[0];
  assert.equal(r.apn, '233100005');                 // "Parcel Number 1 (Min)"
  assert.equal(r.address, '8880 Magnolia Ave');
  assert.equal(r.city, 'Riverside');                // "Property City"
  assert.equal(r.price, 4150000);
  assert.equal(r.buildingArea, 31400);
  assert.equal(r.saleDate, '2024-03-15');
  assert.equal(r.yearBuilt, 1988);
  assert.equal(r.propertyType, 'Office');
  assert.equal(r.zoning, 'C-2');
  assert.equal(r.age, 37);
  assert.equal(r.clearHeight, 28);
  assert.ok(Math.abs(r.landArea - 2.36) < 1e-9);    // acres column wins over SF
});

test('a real export reports no unrecognized columns', () => {
  const { unmatchedHeaders } = parseCostarRows([COSTAR_REAL_HEADERS]);
  assert.deepEqual(unmatchedHeaders, []);
});

test('the acres column wins when both land units are present', () => {
  const { records } = parseCostarRows([COSTAR_REAL_HEADERS]);
  assert.ok(Math.abs(records[0].landArea - 2.36) < 1e-9);
  // Drop the acres column and the SF column takes over.
  const { records: sfOnly } = parseCostarRows([{ ...COSTAR_REAL_HEADERS, 'Land Area AC': '' }]);
  assert.ok(Math.abs(sfOnly[0].landArea - 102802 / 43560) < 1e-9);
});

test('an unrecognized column is still reported', () => {
  const { unmatchedHeaders } = parseCostarRows([{ ...COSTAR_REAL_HEADERS, 'Broker Comments': 'hot' }]);
  assert.deepEqual(unmatchedHeaders, ['Broker Comments']);
});

// A county parcel record shaped like the entries in input/master_parcel_list.json:
// no City key — the city is the District with its map-book prefix stripped.
const PARCEL = {
  Account: '0292-141-21-0005',
  address: '123 MAIN ST',
  District: '004-118 PERRIS',
  acreage: '1.000',
  SquareFeet: '43560',
  class_code: 'Commercial',
  imprv: [
    {
      active: true,
      details: [
        { label: 'Year Built', value: '1998' },
        { label: 'Quality', value: 'C' },
        { label: 'Cond', value: 'Average' },
        { label: 'Actual Area sqft', value: '12,400' },
      ],
    },
  ],
  sales: [{ SalePrice: '1,250,000', saledate: '03-15-2024' }],
};

test('parcelToCompFields reads the county record into the comp shape', () => {
  const f = parcelToCompFields(PARCEL);
  assert.equal(f.apn, '0292-141-21-0005');
  assert.equal(f.address, '123 MAIN ST');
  assert.equal(f.city, 'Perris');                 // District minus the year suffix
  assert.equal(f.saleDate, '2024-03-15');         // county MM-DD-YYYY -> ISO
  assert.equal(f.price, 1250000);
  assert.equal(f.buildingArea, 12400);
  assert.equal(f.landArea, 1);
  assert.equal(f.yearBuilt, 1998);
  assert.equal(f.quality, 'C');
});

test('parcelToCompFields tolerates a parcel with no buildings or sales', () => {
  const f = parcelToCompFields({ Account: '1', address: 'X' });
  assert.equal(f.buildingArea, 0);
  assert.equal(f.price, 0);
  assert.equal(f.saleDate, '');
  assert.equal(parcelToCompFields(null), null);
});

test('diffCostarVsParcel reports agreement when the sources match', () => {
  const { records } = parseCostarRows([COSTAR_ROWS[0]]);
  const { fields, county } = diffCostarVsParcel(records[0], PARCEL);
  assert.ok(county);
  const byField = Object.fromEntries(fields.map((f) => [f.field, f]));
  assert.equal(byField.buildingArea.conflict, false);
  assert.equal(byField.yearBuilt.conflict, false);
  // Address differs only in case/punctuation — that is agreement, not a conflict.
  assert.equal(byField.address.conflict, false);
});

test('diffCostarVsParcel flags a real disagreement', () => {
  const costar = { ...parseCostarRows([COSTAR_ROWS[0]]).records[0], buildingArea: 11000 };
  const { fields } = diffCostarVsParcel(costar, PARCEL);
  const byField = Object.fromEntries(fields.map((f) => [f.field, f]));
  assert.equal(byField.buildingArea.conflict, true);
  assert.equal(byField.buildingArea.costar, 11000);
  assert.equal(byField.buildingArea.county, 12400);
});

test('a blank CoStar field is a gap, not a conflict', () => {
  const costar = { ...parseCostarRows([COSTAR_ROWS[0]]).records[0], quality: '' };
  const { fields } = diffCostarVsParcel(costar, PARCEL);
  const byField = Object.fromEntries(fields.map((f) => [f.field, f]));
  assert.equal(byField.quality.conflict, false);
  assert.equal(byField.quality.missing, true);
});

// Clear height is the characteristic an industrial appraiser adjusts on, and the
// county's building details carry no age or clear height at all — so those rows
// are shown for confirmation but offer no source choice.
test('age and clear height are listed as CoStar-only', () => {
  const { records } = parseCostarRows([COSTAR_REAL_HEADERS]);
  const { fields } = diffCostarVsParcel(records[0], PARCEL);
  const byField = Object.fromEntries(fields.map((f) => [f.field, f]));

  assert.equal(byField.clearHeight.costarOnly, true);
  assert.equal(byField.clearHeight.costar, 28);
  assert.equal(byField.clearHeight.county, '');
  assert.equal(byField.clearHeight.conflict, false);

  assert.equal(byField.age.costarOnly, true);
  assert.equal(byField.age.costar, 37);

  // A field both sources can supply still offers the choice.
  assert.equal(byField.buildingArea.costarOnly, false);
});

test('a CoStar-only field is never blanked by a county choice', () => {
  const { records } = parseCostarRows([COSTAR_REAL_HEADERS]);
  const { county } = diffCostarVsParcel(records[0], PARCEL);
  const all = Object.fromEntries(diffCostarVsParcel(records[0], county, {}).fields.map((f) => [f.field, 'county']));
  const out = resolveCostarSources(records[0], county, all);
  assert.equal(out.clearHeight, 28);
  assert.equal(out.age, 37);
});

test('resolveCostarSources defaults to CoStar and honors a county choice', () => {
  const costar = { ...parseCostarRows([COSTAR_ROWS[0]]).records[0], buildingArea: 11000 };
  const { county } = diffCostarVsParcel(costar, PARCEL);

  assert.equal(resolveCostarSources(costar, county, {}).buildingArea, 11000);
  assert.equal(resolveCostarSources(costar, county, { buildingArea: 'county' }).buildingArea, 12400);
  // Wholesale flip.
  const all = Object.fromEntries(diffCostarVsParcel(costar, county, {}).fields.map((f) => [f.field, 'county']));
  assert.equal(resolveCostarSources(costar, county, all).buildingArea, 12400);
  // Inputs are not mutated.
  assert.equal(costar.buildingArea, 11000);
});