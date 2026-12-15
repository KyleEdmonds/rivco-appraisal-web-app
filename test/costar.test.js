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