// ---------------------------------------------------------------------------

// and zero client-side dependencies (jsPDF/html2canvas were removed).
// ---------------------------------------------------------------------------
// report.js — right staging: live report preview (print via window.print())
// ---------------------------------------------------------------------------
import {
  el, refreshTopBar, state, computeAppraisal, hasCostData, hasIncomeData,
  fmtCurrency, fmtCurrencyExact, fmtCurrencyRounded, roundTo1000, fmtNumber, fmtPct, fmtAcresNum, titleCase, normalizeCity, fmtDate, fmtDateMDY, todayISO,
  generateReconciliationNarrative,
  resolveSubjectPhotoUrls, resolveCoverPhotoUrl, resolveCompPhotoUrls, photoImg,
  computePortfolioAggregate, reportMode, effectiveAge,
} from './core.js';
import { compositeParcelMap, compositeSalesMap, formatApn, salesDistancesMiles, packetPinColor } from './mapimg.js';
import { ensureAttachmentRendered, getCachedPages } from './attachments.js';

// Letter page wrapper: navy masthead + body + footer (matches original ReportSheet).
function reportTitle(d) {
  const caseType = d.property.caseType || 'transfer';
  if (caseType === 'appeal') return 'Property Appeal Valuation Report';
  if (caseType === 'stipulation') return 'Proposed Stipulation Valuation Report';
  if (caseType === 'general') return 'Property Valuation Report';
  return 'Transfer Valuation Report';
}
function sheet(page, total, content, extraClass, hideTitle) {
  const p = state.data.property;
  const t = state.tenant;
  return el('div', { class: extraClass ? `sheet ${extraClass}` : 'sheet' },
    el('div', { class: 'sheet-masthead' },
      el('div', { class: 'brand' },
        el('img', { class: 'seal', src: t.sealUrl || '/img/seal.png', alt: '' }),
        el('div', {},
          hideTitle ? null : el('div', { class: 'report-title' }, reportTitle(state.data)),
          el('div', { class: 'brand-county' }, t.countyName || 'County of Riverside'),
          el('div', { class: 'brand-office' }, t.officeName || 'Office of the Assessor'),
        ),
      ),
      el('div', { class: 'dates' },
        el('div', { class: 'd-group' },
          el('div', { class: 'd-label' }, 'Report Date'),
          el('div', { class: 'd-value' }, fmtDate(p.reportDate || todayISO())),
        ),
        el('div', { class: 'd-group' },
          el('div', { class: 'd-label' }, 'Effective Date'),
          el('div', { class: 'd-value' }, fmtDate(p.effectiveDate)),
        ),
      ),
    ),
    el('div', { class: 'sheet-body' }, content),
    el('div', { class: 'sheet-footer' },
      el('div', { class: 'f-row' },
        el('span', {}, p.appraiserId ? `Prepared by Appraiser #${p.appraiserId}` : 'Prepared by Appraiser'),
        el('span', {}, `Page ${page} of ${total}`),
      ),
      el('div', { class: 'f-conf' }, p.client || ''),
    ),
  );
}

function heading(text) {
  return el('h2', { class: 'sheet-h' }, text);
}

function kv(pairs) {
  return el('div', { class: 'kv' },
    pairs.filter(([, v]) => v !== '' && v != null).map(([k, v]) =>
      el('div', { class: 'kv-row' }, el('span', { class: 'kv-k' }, k), el('span', { class: 'kv-v' }, v))),
  );
}

function table(headers, rows, footer) {
  return el('table', { class: 'report-table' },
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', {}, h)))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c ?? '—'))))),
    footer ? el('tfoot', {}, el('tr', {}, footer.map((c) => el('td', {}, c ?? '—')))) : null,
  );
}

const ADJ_KEYS = ['adjBuildingSize','adjLocation','adjCornerSite','adjAge','adjQuality','adjCondition','adjTenantsUse','adjOccupancy','adjLandBldgRatio','adjFreeway','adjMarketConditions','adjConditionOfSale'];
// Key + display label for each adjustment (mirrors form.js ADJ_FIELDS) — used by
// the full sales comparison grid below.
const ADJ_FIELDS = [
  ['adjBuildingSize', 'Building Size'],
  ['adjLocation', 'Location'],
  ['adjCornerSite', 'Corner Site / Access'],
  ['adjAge', 'Age'],
  ['adjQuality', 'Quality'],
  ['adjCondition', 'Condition'],
  ['adjTenantsUse', 'Tenants / Use'],
  ['adjOccupancy', 'Occupancy'],
  ['adjLandBldgRatio', 'Land to Bldg. Ratio'],
  ['adjFreeway', 'Freeway Exposure'],
  ['adjMarketConditions', 'Market Conditions'],
  ['adjConditionOfSale', 'Condition of Sale'],
];
// Building-related adjustments — dropped from the grid (and the net total) when
// the subject is vacant land, since there is no building to compare.
const BUILDING_ADJ = new Set(['adjBuildingSize', 'adjAge', 'adjQuality', 'adjCondition', 'adjLandBldgRatio']);

// --- sheets ------------------------------------------------------------------

// --- unified section boxes (shared by the cover and the body sheets) ---------
// A navy-header box over a label/value grid. The cover and the subject sheet
// both build from these so they read as one consistent design language.
function covField(label, value) {
  return el('div', { class: 'cov-field' },
    el('div', { class: 'cov-k' }, label),
    el('div', { class: 'cov-v' }, value || '—'),
  );
}
function covBox(title, body) {
  return el('div', { class: 'cov-box' },
    el('header', {}, title),
    el('div', { class: 'cov-body' }, body),
  );
}
function covGrid(fields, cls) {
  return el('div', { class: cls ? `cov-grid ${cls}` : 'cov-grid' }, ...fields);
}

// Vacant land has no building, so building-related fields (building area,
// year built, quality, condition) are omitted from the report.
function isVacantLand(type) {
  return /vacant/i.test(String(type || ''));
}

// --- cover sheets (case-specific, mirror the county PDF covers) --------------

function coverSheet(d, total) {
  const caseType = d.property.caseType || 'transfer';
  if (caseType === 'appeal') return appealCover(d);
  if (caseType === 'stipulation') return stipulationCover(d, total);
  if (caseType === 'general') return generalCover(d, total);
  return transferCover(d, total);
}

// Transfer cover: traditional layout — a centered address banner, a bordered
// Transfer & Valuation facts table, then a bottom row with the parcel photo
// and an appraiser signature block. Property identification lives on the
// Subject Property sheet, so it is not repeated here. The navy masthead
// (kept via sheet()) stays on top.
function transferCover(d, total) {
  const p = d.property;
  const imp = d.improvements.primary;
  const land = d.land;

  // Per-unit value: $/SF when there's building area, $/Acre for vacant land.
  // Only populated when the amount is present. `unit` is the label suffix
  // (e.g. "/ SF" or "$/SF"); the acre variant swaps the trailing unit word.
  const gfa = imp.grossFloorArea || 0;
  const acres = land.acres || 0;
  const perUnit = (baseLabel, amount, unit = '/ SF') => {
    const acreUnit = unit.replace(/SF$/, 'Acre');
    if (!(amount > 0)) return null;
    if (gfa > 0) {
      return { label: `${baseLabel} ${unit}`, value: `$${(amount / gfa).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` };
    }
    if (acres > 0) {
      return { label: `${baseLabel} ${acreUnit}`, value: `$${Math.round(amount / acres).toLocaleString('en-US')}` };
    }
    return null;
  };
  const salePerUnit = perUnit('Sale Price', p.salePrice);
  const postedPerUnit = perUnit('Enrolled Value', d.cover.totalPosted);

  // Centered address banner — the classic title block. Vacant land has no
  // street address, so the title falls back to the APN (then property type).
  const hasAddr = !!(p.address && String(p.address).trim());
  const titleLine = hasAddr
    ? [titleCase(p.address), p.zip].filter(Boolean).join(', ')
    : (p.apn ? `APN ${formatApn(p.apn)}` : titleCase(imp.type) || 'Subject Property');
  const metaLine = [
    hasAddr ? normalizeCity(p.city) : '',
    hasAddr && p.apn ? `APN ${formatApn(p.apn)}` : '',
    imp.type,
    p.effectiveDate ? fmtDate(p.effectiveDate) : '',
  ].filter(Boolean).join('   ·   ');
  const banner = el('div', { class: 'cov-addr' },
    el('div', { class: 'cov-addr-main' }, titleLine || '—'),
    metaLine ? el('div', { class: 'cov-addr-meta' }, metaLine) : null,
  );

  // Transfer & Valuation facts table — traditional label/value grid in the
  // unified navy-box style. Five columns: admin fields on the first row, the
  // money figures on the second (pairs kept together), Notes on its own
  // full-width row.
  const notesField = covField('Notes', p.appraiserNotes);
  notesField.classList.add('cov-field-full');
  // The document number must never break mid-number, so it gets nowrap (the
  // grid's auto-minimum track then sizes the column to fit it).
  const docField = covField('Document Number', p.transferDocumentNumber);
  docField.classList.add('cov-field-nowrap');
  const facts = covBox('Transfer & Valuation', el('div', { class: 'cov-facts' },
    covField('Date of Transfer', fmtDate(p.effectiveDate)),
    docField,
    covField('Ratio Code', p.ratioCode),
    covField('Section', p.section),
    covField('Date of Report', fmtDate(p.reportDate)),
    covField('Sale Price', fmtCurrency(p.salePrice)),
    covField(salePerUnit ? salePerUnit.label : 'Sale Price / SF', salePerUnit ? salePerUnit.value : ''),
    covField('Enrolled Value', fmtCurrency(d.cover.totalPosted)),
    covField(postedPerUnit ? postedPerUnit.label : 'Enrolled Value / SF', postedPerUnit ? postedPerUnit.value : ''),
    covField('Appraiser ID', p.appraiserId),
    p.appraiserNotes ? notesField : null,
  ));

  // Parcel satellite image — the GIS parcel map is the default when no
  // image has been explicitly selected (an explicit "none" removes it).
  const subjUrl = resolveCoverPhotoUrl(d);
  const photo = el('div', { class: `cov-photo${subjUrl ? '' : ' cov-photo-empty'}` },
    el('div', { class: 'cov-photo-cap' }, 'Parcel Satellite Image'),
    subjUrl
      ? photoImg(subjUrl, 'Parcel satellite image')
      : el('div', { class: 'cov-photo-ph' }, 'No image'),
  );

  return sheet(1, total,
    el('div', { class: 'cover-inner cov-inner cov-inner-tf' },
      el('div', { class: 'cov-title' }, reportTitle(d)),
      banner,
      facts,
      photo,
    ),
    'sheet-cover',
    true,
  );
}

// General cover: a plain valuation as of a date — property identification,
// purpose, valuation, appraiser info/notes, and subject photo. No transfer,
// appeal, or stipulation specifics. Uses the same unified section boxes as
// the transfer cover.
function generalCover(d, total) {
  const p = d.property;
  const field = covField;
  const box = covBox;
  const grid = covGrid;

  const propertyId = box('Property Identification', grid([
    field('APN', formatApn(p.apn)),
    field('Situs', titleCase(p.address)),
    field('City', normalizeCity(p.city)),
    field('Property Type', d.improvements.primary.type),
  ]));

  const purpose = box('Purpose', grid([
    field('Reason', p.purpose),
    field('Report Type', p.reportType),
    field('Client', p.client),
  ]));

  const finalValue = Number(d.cover?.totalPosted) || 0;
  const valuation = box('Valuation Details', grid([
    field('Effective Date', fmtDate(p.effectiveDate)),
    field('Final Value', finalValue > 0 ? fmtCurrency(finalValue) : '', true),
  ]));

  const appraiserInfo = box('Appraiser Info', grid([
    field('Prepared By', p.appraiser),
    field('Appraiser ID', p.appraiserId),
  ]));

  const appraiserNotes = box('Appraiser Notes',
    el('div', { class: 'cov-notes' }, p.appraiserNotes || '—'),
  );

  // The GIS parcel map is the default when no image has been selected.
  const subjUrl = resolveCoverPhotoUrl(d);
  const subjectPhoto = el('div', { class: `cov-photo${subjUrl ? '' : ' cov-photo-empty'}` },
    el('div', { class: 'cov-photo-cap' }, 'Parcel Satellite Image'),
    subjUrl
      ? photoImg(subjUrl, 'Parcel satellite image')
      : el('div', { class: 'cov-photo-ph' }, 'No image'),
  );

  return sheet(1, total,
    el('div', { class: 'cover-inner cov-inner' },
      propertyId,
      purpose,
      valuation,
      appraiserInfo,
      appraiserNotes,
      subjectPhoto,
    ),
  );
}

// Appeal cover: the county's own appeal-case cover sheet. A bare white page —
// no masthead, no footer, no photo — with the county seal beside a centered
// letterhead, then the board, hearing date and case number, the applicant and
// agent, the three opinions of value with their unit rates, and the presenting
// appraiser's block. Built to sit next to the county's PDF packet rather than
// to match the transfer cover's design language.
function appealCover(d) {
  const p = d.property;
  const c = d.cover;
  const t = state.tenant;
  const county = (t.countyName || 'County of Riverside').toUpperCase();
  const office = (t.officeName || 'Assessor-County Clerk-Recorder').toUpperCase();

  // The unit rate beside each value: $/Sq Ft when there's building area,
  // $/Acre for vacant land.
  const gfa = Number(d.improvements.primary.grossFloorArea) || 0;
  const acres = Number(d.land.acres) || 0;
  const rate = (amount) => {
    if (!(amount > 0)) return '';
    if (gfa > 0) return `$${Math.round(amount / gfa).toLocaleString('en-US')}/sqft`;
    if (acres > 0) return `$${Math.round(amount / acres).toLocaleString('en-US')}/acre`;
    return '';
  };
  const valueRow = (label, amount) => el('tr', {},
    el('td', { class: 'apv-k' }, `${label}:`),
    el('td', { class: 'apv-v' }, amount > 0 ? fmtCurrency(amount) : '—'),
    el('td', { class: 'apv-r' }, rate(amount)),
  );

  const partyRow = (label, value) => el('tr', {},
    el('td', { class: 'apk' }, `${label}:`),
    el('td', { class: 'apv' }, value || ''),
  );

  return el('div', { class: 'sheet sheet-cover ap-cover' },
    el('div', { class: 'ap-letterhead' },
      el('img', { class: 'ap-seal', src: t.sealUrl || '/img/seal.png', alt: '' }),
      el('div', { class: 'ap-headtext' },
        el('div', { class: 'ap-head-line' }, county),
        el('div', { class: 'ap-head-line' }, office),
      ),
    ),
    el('div', { class: 'ap-body' },
      // The case identification reads as one block, as in the county packet.
      el('div', { class: 'ap-grp ap-g-case' },
        el('div', { class: 'ap-board' }, 'Assessment Appeal Board #1'),
        el('div', { class: 'ap-hearing' }, `Hearing Date: ${fmtDateMDY(c.hearingDate)}`),
        el('div', { class: 'ap-caselabel' }, 'Assessment Appeal Case Number(s):'),
        el('div', { class: 'ap-casenum' }, c.caseNumber || ''),
      ),
      el('table', { class: 'ap-parties' },
        el('tbody', {},
          partyRow('Applicant', c.applicant),
          partyRow('Agent', c.agent),
        ),
      ),
      el('table', { class: 'ap-values' },
        el('tbody', {},
          valueRow('Current Roll Value', c.currentRollValue),
          valueRow("Applicant's Opinion of Value", c.applicantOpinionValue),
          valueRow("Assessor's Opinion of Value", c.assessorOpinionValue),
        ),
      ),
      el('div', { class: 'ap-presented' },
        el('div', { class: 'ap-pres-by' }, `Presented By: ${c.presentedBy || p.appraiser || ''}`),
        el('div', {}, p.section || ''),
        el('div', {}, t.officeName || `${county} Assessor-Clerk-Recorder`),
        el('div', {}, 'Riverside County, California'),
      ),
    ),
  );
}

// --- appeal overview + narrative ---------------------------------------------
// The appeal packet leads with an OVERVIEW page (the four values, the subject
// facts, the location) and an APPRAISAL NARRATIVE page. Both are generated from
// the parcel data. The narrative's *Override strings replace a generated
// section wholesale when filled, so boilerplate can be reworded per case
// without losing the defaults for every other case.

// Concluded value: the appraiser's own figure. Blank falls back to the enrolled
// value (cover.totalPosted), the same convention the reconciliation page uses.
function concludedValue(d) {
  return Number(d.cover.concludedValue) || Number(d.cover.totalPosted) || 0;
}

function overviewSheet(d) {
  const p = d.property;
  const c = d.cover;
  const l = d.land;
  const b = d.improvements.primary;
  const gfa = Number(b.grossFloorArea) || 0;
  const vacant = isVacantLand(b.type);
  const psf = (v) => (gfa > 0 && v > 0 ? `$${Math.round(v / gfa)}` : '—');
  const valueRow = (label, value, cls) => el('tr', cls ? { class: cls } : {},
    el('td', { class: 'ov-vk' }, label),
    el('td', { class: 'ov-vv' }, value > 0 ? fmtCurrency(value) : '—'),
    el('td', { class: 'ov-vp' }, psf(value)),
  );
  const values = el('table', { class: 'report-table ov-values' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'ov-vk' }),
      el('th', { class: 'num' }, 'Value'),
      el('th', { class: 'num' }, '$/SF'),
    )),
    el('tbody', {},
      valueRow('Current Roll Value', c.currentRollValue),
      valueRow("Applicant's Opinion of Value", c.applicantOpinionValue),
      valueRow("Assessor's Opinion of Value", c.assessorOpinionValue),
      valueRow('Concluded Value', concludedValue(d), 'ov-concluded'),
    ),
  );

  // Subject facts: a two-pairs-per-row label/value grid. Fields with no data
  // are dropped rather than shown as an em dash, so a partially-filled case
  // reads as a shorter list instead of a wall of blanks. The legal description
  // is long enough to need the full width, so it is flagged `wide`.
  const facts = [
    ['APN', formatApn(p.apn)],
    ['Site Acres', l.acres > 0 ? fmtAcresNum(l.acres) : ''],
    ['Zoning', l.zoning],
    ['Site Sq Ft', l.siteAreaSqFt > 0 ? fmtNumber(l.siteAreaSqFt) : ''],
    ['Frontage', l.frontageFt > 0 ? `${fmtNumber(l.frontageFt)} Ft.` : ''],
    vacant ? null : ['Building SF', gfa > 0 ? fmtNumber(gfa) : ''],
    ['Depth', l.depthFt > 0 ? `${fmtNumber(l.depthFt)} Ft.` : ''],
    vacant ? null : ['Year Built', b.yearBuilt > 0 ? String(b.yearBuilt) : ''],
    ['Lot Count', l.lotCount > 0 ? String(l.lotCount) : ''],
    vacant ? null : ['Quality', b.quality],
    ['Utilities', (l.utilities || []).filter(Boolean).join(', ')],
    vacant ? null : ['Condition', b.condition],
    ['Topography', l.topography],
    vacant ? null : ['Construction', b.constructionType],
    ['Shape', l.shape],
    vacant ? null : ['Stories', b.stories > 0 ? String(b.stories) : ''],
    vacant ? null : ['NLA', b.nla > 0 ? fmtNumber(b.nla) : ''],
    ['Property Type', b.type],
    p.legalDescription ? ['Legal Description', p.legalDescription, true] : null,
  ].filter((f) => f && f[1]);
  const factCells = facts.flatMap(([k, v, wide]) => [
    el('div', { class: 'ov-fk' }, k),
    el('div', { class: `ov-fv${wide ? ' wide' : ''}` }, v),
  ]);
  const subjectFacts = el('div', { class: 'ov-facts' }, ...factCells);

  // The county packet's one-line subject summary: parcel, effective date, roll
  // value, building area, unit rate, and the situs — a single bordered row.
  const situs = [titleCase(p.address), normalizeCity(p.city), p.zip].filter(Boolean).join(', ');
  const summary = el('table', { class: 'report-table ov-summary' },
    el('thead', {}, el('tr', {},
      el('th', {}, 'Parcel'),
      el('th', {}, 'Eff. Date'),
      el('th', { class: 'num' }, 'Roll Value'),
      el('th', { class: 'num' }, 'Sq Ft'),
      el('th', { class: 'num' }, '$/Sq Ft'),
      el('th', {}, 'Subject Property Location'),
    )),
    el('tbody', {}, el('tr', {},
      el('td', {}, formatApn(p.apn) || '—'),
      el('td', {}, fmtDate(p.effectiveDate)),
      el('td', { class: 'num' }, c.currentRollValue > 0 ? fmtCurrency(c.currentRollValue) : '—'),
      el('td', { class: 'num' }, gfa > 0 ? fmtNumber(gfa) : '—'),
      el('td', { class: 'num' }, psf(c.currentRollValue)),
      el('td', {}, situs || '—'),
    )),
  );

  // The packet leads the page with a photo of the subject, then the summary
  // row, then the parcel map. An uploaded subject photo wins; the satellite
  // framing is the fallback so the block is never empty.
  const photos = resolveSubjectPhotoUrls(d);
  const photoUrl = photos[0] || resolveCoverPhotoUrl(d);
  const photo = el('div', { class: `ov-photo${photoUrl ? '' : ' ov-photo-empty'}` },
    photoUrl
      ? photoImg(photoUrl, 'Subject property')
      : el('div', { class: 'ov-photo-ph' }, 'No subject photo'),
  );

  return [
    el('h1', { class: 'ap-page-title' }, 'Subject Property'),
    photo,
    summary,
    values,
    heading('Subject Property'),
    subjectFacts,
    overviewMap(d),
  ];
}

// Subject-only map for the overview page — the same composite the comparable
// sales map uses, with the comparables left out.
function overviewMap(d) {
  const p = d.property;
  const img = el('div', { class: 'img-cell ov-map-cell' },
    el('div', { class: 'comp-map-loading' }, 'Loading subject map…'));
  if (String(p.apn || '').trim() || String(p.address || '').trim()) {
    compositeSalesMap([{ apn: p.apn, address: p.address, city: p.city, col: 0 }],
      { padding: 0.10, street: true, packet: true, basemap: 'google' })
      .then((dataUrl) => {
        if (!img.isConnected) return;
        img.replaceChildren(dataUrl
          ? photoImg(dataUrl, 'Subject location map')
          : el('div', { class: 'img-cap' }, 'Map unavailable — no parcel geometry or geocoded address'));
      })
      .catch(() => {
        if (!img.isConnected) return;
        img.replaceChildren(el('div', { class: 'img-cap' }, 'Map unavailable'));
      });
  } else {
    img.replaceChildren(el('div', { class: 'img-cap' }, 'No map — set the parcel number or address'));
  }
  return img;
}

// The opening words of the narrative, naming the kind of appeal. Unspecified
// appeals read as a plain "an appeal".
function appealTypePhrase(t) {
  if (t === 'proposition8') return 'a Proposition 8 appeal';
  if (t === 'baseYear') return 'a base-year appeal';
  if (t === 'supplemental') return 'a supplemental appeal';
  return 'an appeal';
}

function narrativeSheet(d, comp) {
  const p = d.property;
  const n = d.narrative;
  const l = d.land;
  const b = d.improvements.primary;
  const gfa = Number(b.grossFloorArea) || 0;
  const address = [titleCase(p.address), normalizeCity(p.city)].filter(Boolean).join(', ');
  const concluded = concludedValue(d);

  const section = (title, ...paras) => el('section', { class: 'ap-sec' },
    el('h2', {}, title),
    ...paras.filter(Boolean).map((t) => el('p', {}, t)),
  );

  const intro = n.introductionOverride || [
    p.taxYear
      ? `This is ${appealTypePhrase(p.appealType)} contesting the roll value for the ${p.taxYear} tax assessment year.`
      : `This is ${appealTypePhrase(p.appealType)} contesting the roll value for the current tax assessment year.`,
    `The effective date of this appraisal is ${fmtDate(p.effectiveDate)}.`,
    'As required by Section 1 of Article XIII of the California Constitution, Revenue and Taxation sections 110 and 110.1, and Property Tax Rule 2, the interest being appraised is fee simple, unencumbered.',
  ].join(' ');

  const subjectParas = [];
  if (!n.subjectOverride) {
    const size = gfa > 0
      ? `a ${fmtNumber(gfa)} sqft ${b.type || 'building'} building`
      : 'a parcel of land';
    const age = b.yearBuilt > 0 ? ` built in ${b.yearBuilt}` : '';
    const where = address ? ` located at ${address}` : '';
    const sale = Number(p.salePrice) || 0;
    const lastSold = p.saleDate && sale > 0
      ? `The subject property was last sold on ${fmtDateMDY(p.saleDate)} for ${fmtCurrency(sale)}`
        + (gfa > 0 ? `, or ${fmtCurrency(Math.round(sale / gfa))}/Sq. Ft.` : '')
        + '.'
      : '';
    subjectParas.push([
      `The subject property is ${size}${age}${where}.`,
      p.intersection ? `The nearest major intersection is ${p.intersection}.` : '',
      b.condition ? `The subject property is in ${b.condition.toLowerCase()} condition.` : '',
      lastSold,
      l.acres > 0 ? `The site comprises ${fmtAcresNum(l.acres)} acres.` : '',
    ].filter(Boolean).join(' '));
    if (n.occupant) {
      subjectParas.push(`As of the date of value, the property was occupied by ${n.occupant}${n.occupantBusiness ? `, a company which specializes in ${n.occupantBusiness}` : ''}.`);
    }
  }

  const incomeValue = Number(comp.income.valueByIncome) || 0;
  const salesValue = Number(comp.sales.valueBySales) || 0;
  const approachRow = (label, value) => el('div', { class: 'ap-approach' },
    el('span', { class: 'ap-approach-k' }, label),
    el('span', { class: 'ap-approach-v' }, value > 0 ? fmtCurrency(value) : '—'),
  );
  const valuation = n.valuationOverride ? null : el('section', { class: 'ap-sec' },
    el('h2', {}, 'Valuation'),
    el('p', {}, 'The Income Approach utilizes the direct capitalization method, which converts expected income into an indicator of market value. Please refer to rent comparables and other relevant market information contained within this packet.'),
    el('p', {}, 'The Sales Comparison Approach uses the sales of properties similar to the subject to arrive at an estimate of value. Adjustments to the sale price of the comparables were made where the characteristics of the comparables differed from those of the subject. Adequate market information was available to arrive at a reasonable estimate of value, and the value indicated by the Sales Comparison Approach is therefore considered to be reliable.'),
    el('p', { class: 'ap-approach-lead' }, 'The results indicated by the value approaches are summarized as follows:'),
    approachRow('Income Approach:', incomeValue),
    approachRow('Sales Comparison Approach:', salesValue),
  );

  const conclusion = n.conclusionOverride || [
    'The Assessor’s Office has given careful consideration to the approaches to the value that have been used in this appraisal and has determined a reasonable and reliable indication of fair market value for the subject property.',
    `Therefore, the Assessor’s Office recommends a reduction for the ${p.taxYear || 'current'} tax year.`,
  ].join(' ');

  return el('div', { class: 'ap-narrative' },
    el('h1', { class: 'ap-page-title' }, 'Appraisal Narrative'),
    section('Introduction', intro),
    n.subjectOverride ? section('Subject Property', n.subjectOverride) : section('Subject Property', ...subjectParas),
    valuation,
    section('Conclusion', conclusion),
    el('div', { class: 'ap-concluded' }, `Concluded Value = ${concluded > 0 ? fmtCurrency(concluded) : '—'}`),
    el('div', { class: 'ap-submitted' },
      el('div', {}, `Submitted by: ${d.cover.presentedBy || p.appraiser || ''}`),
      el('div', {}, state.tenant?.officeName || p.section || 'Commercial Valuation Division'),
    ),
  );
}

// Stipulation: "STIPULATION BEFORE THE ASSESSMENT APPEALS" formal form.
function stipulationCover(d, total) {
  const p = d.property;
  const c = d.cover;
  const t = state.tenant || {};
  const county = (t.countyName || 'County of Riverside').toUpperCase();
  const cats = Array.isArray(c.valueCategories) ? c.valueCategories : [];
  const rollTotal = cats.reduce((s, r) => s + (r.rollValue || 0), 0);
  const stipTotal = cats.reduce((s, r) => s + (r.stipulatedValue || 0), 0);
  const line = (label, value, label2, value2) => el('div', { class: 'st-line' },
    el('span', { class: 'st-lbl' }, label),
    el('span', { class: 'st-fill' }, value || ''),
    label2 ? el('span', { class: 'st-lbl' }, label2) : null,
    label2 ? el('span', { class: 'st-fill' }, value2 || '') : null,
  );
  return el('div', { class: 'sheet cover' },
    el('div', { class: 'cover-inner st-inner' },
      el('div', { class: 'st-head' },
        el('div', { class: 'st-title' },
          el('div', {}, 'STIPULATION BEFORE THE ASSESSMENT APPEALS'),
          el('div', {}, county),
          el('div', {}, '(SECTION 1607 REVENUE AND TAXATION CODE)'),
        ),
        el('div', { class: 'st-head-right' },
          el('div', { class: 'st-hearing' }, `HEARING DATE: ${fmtDate(c.hearingDate)}`),
          el('div', { class: 'st-appbox' },
            el('div', { class: 'st-appbox-label' }, 'Application Number'),
            el('div', { class: 'st-appbox-num' }, c.applicationNumber || ''),
          ),
        ),
      ),
      line('Name of Applicant:', c.applicantName),
      line('Address:', c.applicantAddress),
      el('div', { class: 'st-sub' }, "If applicant is represented by agent, state agent's name and address:"),
      line('Name:', c.agentName, 'Address:', c.agentAddress),
      el('div', { class: 'st-sub' }, 'Description of property for which stipulation is'),
      el('div', { class: 'st-desc' },
        el('span', {}, `TRA: ${c.tra || ''}`),
        el('span', {}, `Assessment No.: ${c.assessmentNo || ''}`),
        el('span', {}, `ARB No.: ${c.arbNo || ''}`),
        el('span', {}, `Year ARB Created: ${c.yearArbCreated || ''}`),
      ),
      el('div', { class: 'st-desc' },
        el('span', {}, `Location: ${c.location || ''}`),
        el('span', {}, `Supplemental No.: ${c.supplementalNo || ''}`),
        el('span', {}, `Acreage: ${c.acreage || ''}`),
        el('span', {}, `Use: ${c.use || ''}`),
      ),
      el('table', { class: 'st-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, `Fiscal Year Beginning July 1, ${p.taxYear || ''}`),
          el('th', {}, 'Value Type Code'),
          el('th', {}, "Assessor's Roll Value"),
          el('th', {}, 'Stipulated Value'),
          el('th', { class: 'clerk' },
            el('div', {}, 'Clerk of the Board Use Only'),
            el('div', {}, "BOARD'S VALUE DATE (Complete after Discuss.)"),
            el('div', {}, 'Full Taxable Value'),
          ),
        )),
        el('tbody', {},
          ...cats.map((r) => el('tr', {},
            el('td', {}, r.category),
            el('td', {}, r.code || ''),
            el('td', { class: 'num' }, r.rollValue ? fmtCurrency(r.rollValue) : '0'),
            el('td', { class: 'num' }, r.stipulatedValue ? fmtCurrency(r.stipulatedValue) : ''),
            el('td', { class: 'clerk' }, ''),
          )),
          el('tr', { class: 'total' },
            el('td', {}, 'TOTAL'),
            el('td', {}, ''),
            el('td', { class: 'num' }, fmtCurrency(rollTotal)),
            el('td', { class: 'num' }, fmtCurrency(stipTotal)),
            el('td', { class: 'clerk' }, ''),
          ),
          el('tr', {},
            el('td', {}, 'Exemption'),
            el('td', {}, ''),
            el('td', { class: 'num' }, ''),
            el('td', { class: 'num' }, ''),
            el('td', { class: 'clerk' }, ''),
          ),
        ),
      ),
      ...stipFooter(d, total, t),
    ),
  );
}

// Stipulation cover bottom: facts/attest boxes, Section 1607 legal text,
// signature blocks, facsimile/extension footer, page number.
function stipFooter(d, total, t) {
  const p = d.property;
  const c = d.cover;
  const sigRow = (label) => el('div', { class: 'st-sig-row' },
    el('div', { class: 'st-sig' },
      el('div', { class: 'st-sig-line' }, ''),
      el('div', { class: 'st-sig-lbl' }, label),
    ),
    el('div', { class: 'st-sig-date' }, 'Date'),
  );
  return [
    el('div', { class: 'st-facts' },
      el('div', { class: 'st-facts-left' },
        el('div', { class: 'st-facts-title' }, 'FACTS JUSTIFYING REDUCED ASSESSMENT:'),
        el('div', { class: 'st-facts-text' }, c.factsJustifying || ''),
      ),
      el('div', { class: 'st-facts-right' },
        el('div', {}, 'Attest:'),
        el('div', {}, 'Clerk of the Board'),
        el('div', { class: 'st-attest-line' }, 'By ____________________  Deputy ____________________'),
      ),
    ),
    el('div', { class: 'st-legal' },
      'PURSUANT TO THE PROVISIONS OF SECTION 1607 OF THE REVENUE AND TAXATION CODE, THE ASSESSOR, THE COUNTY COUNSEL AND THE OWNER OR HIS AGENT, STIPULATE THAT THE FULL VALUE OR THE VALUE OF THE NEW CONSTRUCTION IS AS SET FORTH HEREIN.'),
    el('div', { class: 'st-legal' },
      "Pursuant to Section 1604(c) of the California Revenue and Taxation Code, if the County Assessment Appeals Board fails to hear evidence and fails to make a final determination on the application for reduction in assessment of property within two (2) years of the timely filing of the application, the taxpayer's opinion of market value as reflected on the application for reduction in assessment shall be the value upon which taxes are to be levied for the tax year covered by the application, unless the taxpayer and the County Assessment Appeals Board mutually agree in writing or on the record to an extension of time for the hearing."),
    el('div', { class: 'st-sigs' },
      el('div', { class: 'st-sig-col' },
        sigRow('Chief Appraiser'),
        sigRow('Owner/Applicant/Authorized Agent'),
      ),
      el('div', { class: 'st-sig-col' },
        sigRow('Deputy Assessor'),
        sigRow('County Counsel (By Deputy County Counsel)'),
        el('div', { class: 'st-sig-row' },
          el('div', { class: 'st-sig' }, el('div', { class: 'st-sig-lbl' }, 'Telephone Number')),
          el('div', { class: 'st-sig' }, el('div', { class: 'st-sig-lbl' }, 'FAX number')),
        ),
      ),
    ),
    el('div', { class: 'st-footer' },
      `The Assessment Appeals Board will consider the signature of the owner/applicant/authorized agent appearing on a facsimile transmitted copy of this stipulation to be an original signature. This stipulation will be effective as to the owner/applicant/authorized agent only if signed and returned to the ${t.countyName || 'Riverside County'} Assessor within 21 days from ${fmtDate(p.reportDate)}.`),
    el('div', { class: 'st-footer' },
      `The ${t.countyName || 'County of Riverside'} Assessment Appeals Board and Taxpayer/Applicant for above-referenced Assessment Appeal Application(s) ("Application(s)"), hereby mutually agree to an indefinite extension of time for the hearing on the Applications. The Parties agree that the hearing on the Applications may take place on a date after the two (2) year statute of limitations as provided in Section 1604(c).`),
    el('div', { class: 'st-pagenum' }, `Page 1 of ${total}`),
  ];
}

// Full sales comparison grid — subject vs. each comp across characteristics and
// adjustments. This is the single home for the grid (the form pane no longer
// renders it). Read-only here: no comp links / delete buttons.
function salesSheet(d, comp) {
  const p = d.property;
  const imp = d.improvements.primary;
  const land = d.land;
  const s = d.sales;
  const comps = s.comparables;

  // Portfolio: the subject is the combined property — use the summary totals
  // (summed building/site area) and the APN range for the subject column.
  const isPf = reportMode() === 'portfolio';
  const agg = isPf ? computePortfolioAggregate(state.portfolio.parcels) : null;
  const pfApns = isPf
    ? state.portfolio.parcels.map((x) => x.property?.apn).filter(Boolean)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  const apnLabel = isPf
    ? (pfApns.length > 1 ? `${formatApn(pfApns[0])} – ${formatApn(pfApns[pfApns.length - 1])}` : (formatApn(pfApns[0]) || formatApn(p.apn)))
    : formatApn(p.apn);

  const subjectSF = isPf ? agg.totalSqft : (imp.grossFloorArea || 0);
  const subjectSiteSqFt = isPf ? agg.totalSiteSqFt : (land.siteAreaSqFt || 0);
  const subjectAcres = subjectSiteSqFt / 43560;
  const subjectRatio = subjectSF > 0 ? subjectSiteSqFt / subjectSF : 0;
  // Vacant land: the subject has no building, so the grid drops building
  // characteristics and prices on land area ($/land SF and $/land acre).
  const isVacant = /vacant/i.test(imp.type || '');
  const compValues = comps.map((c) => {
    const unadjSF = c.buildingArea > 0 ? c.price / c.buildingArea : 0;
    // Net adjustment: for vacant land, exclude building-related adjustments so
    // the total matches the rows actually shown in the grid.
    const net = ADJ_FIELDS
      .filter(([f]) => !isVacant || !BUILDING_ADJ.has(f))
      .reduce((sum, [f]) => sum + (Number(c[f]) || 0), 0);
    const adjSF = unadjSF * (1 + net / 100);
    const ratio = c.buildingArea > 0 ? (c.landArea || 0) * 43560 / c.buildingArea : 0;
    // Land-based metrics (used when the subject is vacant land).
    const landSF = (c.landArea || 0) * 43560;
    const unadjLandSF = landSF > 0 ? c.price / landSF : 0;
    const unadjLandAcre = (c.landArea || 0) > 0 ? c.price / c.landArea : 0;
    const adjLandSF = unadjLandSF * (1 + net / 100);
    const adjLandAcre = unadjLandAcre * (1 + net / 100);
    return { unadjSF, net, adjSF, ratio, unadjLandSF, unadjLandAcre, adjLandSF, adjLandAcre };
  });
  const pct = (v) => (v !== 0 ? `${v > 0 ? '' : '-'}${Math.abs(v)}%` : '');
  const compAge = imp.yearBuilt ? String(new Date().getFullYear() - imp.yearBuilt) : '—';

  let rowNum = 0;
  const row = (label, subject, cells, opts = {}) => {
    if (opts.section) {
      return el('tr', { class: 'section-row' }, el('td', { colspan: 2 + comps.length }, label));
    }
    const cls = [rowNum++ % 2 === 1 ? 'stripe' : '', opts.bold ? 'bold-row' : ''].filter(Boolean).join(' ');
    return el('tr', { class: cls },
      el('td', { class: 'row-label' }, label),
      el('td', { class: 'subject' }, subject ?? '—'),
      cells.map((c) => el('td', {}, c ?? '—')),
    );
  };

  // Build the body rows. Vacant land drops the building characteristics
  // (Year Built, Age, Quality, Condition, Building Area, Land to Bldg. Ratio)
  // and prices on land area instead of building area.
  const subjPhotos = resolveSubjectPhotoUrls(d);
  const thumbRow = (url) => el('tr', { class: 'thumb-row' },
    el('td', { class: 'row-label' }, ''),
    el('td', { class: 'subject' }, url ? photoImg(url, 'Subject') : el('div', { class: 'grid-thumb-ph' }, 'No image')),
    ...comps.map((c, i) => {
      const photos = resolveCompPhotoUrls(c);
      return el('td', {}, photos[0] ? photoImg(photos[0], `Comp ${i + 1}`) : el('div', { class: 'grid-thumb-ph' }, 'No image'));
    }),
  );
  const bodyRows = [
    thumbRow(subjPhotos[0]),
    row('Parcel #', apnLabel, comps.map((c) => formatApn(c.parcel) || '—')),
    row('Property Type', imp.type, comps.map((c) => c.propertyType || '—')),
    row('Location', p.address ? titleCase(p.address) : undefined, comps.map((c) => (c.address ? titleCase(c.address) : undefined))),
    row('City', normalizeCity(p.city), comps.map((c) => normalizeCity(c.city) || '—')),
  ];
  if (!isVacant) {
    // Year built: prefer the comp's stored value (transfer comps carry it);
    // otherwise derive it from the comp's age.
    bodyRows.push(
      row('Year Built', (imp.yearBuilt || 0) > 0 ? String(imp.yearBuilt) : '—', comps.map((c) => {
        const yb = (c.yearBuilt || 0) > 0 ? c.yearBuilt : (c.age > 0 ? new Date().getFullYear() - c.age : 0);
        return yb > 0 ? String(yb) : '—';
      })),
      row('Age', compAge, comps.map((c) => (c.age > 0 ? String(c.age) : '—'))),
      row('Quality', imp.quality, comps.map((c) => c.quality || '—')),
      row('Condition', imp.condition, comps.map((c) => c.condition || '—')),
    );
  }
  bodyRows.push(
    row('Land Area (Acres)', subjectAcres > 0 ? subjectAcres.toFixed(2) : '—', comps.map((c) => (c.landArea > 0 ? c.landArea.toFixed(2) : '—'))),
  );
  if (!isVacant) {
    bodyRows.push(
      row('Building Area (SF)', subjectSF > 0 ? fmtNumber(subjectSF) : '—', comps.map((c) => (c.buildingArea > 0 ? fmtNumber(c.buildingArea) : '—'))),
      row('Land to Bldg. Ratio', subjectRatio > 0 ? subjectRatio.toFixed(2) : '—', compValues.map((v) => (v.ratio > 0 ? v.ratio.toFixed(2) : '—'))),
    );
  }
  // Transfers: the subject's own transfer date (effective date, matching
  // the cover's "Date of Transfer") and cash-equivalent sale price.
  bodyRows.push(
    // mm/dd/yyyy rather than the prose fmtDate used elsewhere in the report:
    // the grid is a column of dates read down a page, and the numeric form is
    // both narrower (so the column fits) and sortable at a glance.
    row('Transfer Date', (p.caseType || 'transfer') === 'transfer' && p.effectiveDate ? fmtDateMDY(p.effectiveDate) : '', comps.map((c) => (c.saleDate ? fmtDateMDY(c.saleDate) : '—'))),
    row('Cash Eq. Sale Price', '', comps.map((c) => (c.price > 0 ? fmtCurrency(c.price) : '—'))),
    row('UNADJUSTED VALUE INDICATORS', null, [], { section: true }),
  );
  if (isVacant) {
    bodyRows.push(
      row('Unadjusted $/Land SF', '', compValues.map((v) => (v.unadjLandSF > 0 ? v.unadjLandSF.toFixed(2) : '—'))),
      row('Unadjusted $/Land Acre', '', compValues.map((v) => (v.unadjLandAcre > 0 ? v.unadjLandAcre.toFixed(2) : '—'))),
    );
  } else {
    bodyRows.push(
      row('Unadjusted Price / SF', '', compValues.map((v) => (v.unadjSF > 0 ? v.unadjSF.toFixed(2) : '—'))),
    );
  }
  bodyRows.push(
    row('Market Conditions', '', comps.map((c) => pct(c.adjMarketConditions))),
    row('Condition of Sale', '', comps.map((c) => pct(c.adjConditionOfSale))),
  );
  if (isVacant) {
    bodyRows.push(
      row('Adjusted $/Land SF', '', compValues.map((v) => (v.adjLandSF > 0 ? v.adjLandSF.toFixed(2) : '—'))),
      row('Adjusted $/Land Acre', '', compValues.map((v) => (v.adjLandAcre > 0 ? v.adjLandAcre.toFixed(2) : '—'))),
    );
  } else {
    bodyRows.push(
      row('Adjusted Price / SF', '', compValues.map((v) => (v.adjSF > 0 ? v.adjSF.toFixed(2) : '—'))),
    );
  }
  // Building-related adjustments are dropped for vacant land (no building to
  // compare). Market Conditions / Condition of Sale are shown above, so the
  // grid lists the first ten adjustment fields.
  const adjRows = ADJ_FIELDS.slice(0, 10)
    .filter(([f]) => !isVacant || !BUILDING_ADJ.has(f))
    .map(([f, label]) => row(label, '', comps.map((c) => pct(c[f]))));
  // Appraiser overrides (mirrors computeSales in core.js), in precedence order:
  //   1. finalValue — a positive TOTAL $ (left-pane Sales tab field) used directly.
  //   2. subjectFinalValue — a positive $/SF (form grid's editable FINAL Subject
  //      cell) replacing the computed correlated $/SF as the value basis.
  //   3. otherwise the computed correlated $/SF × area.
  // Computed here (before the FINAL rows) so the Subject cell and the
  // correlated-value line stay in lockstep with the displayed total.
  const manualTotal = Number(s.finalValue) || 0;
  const manualSF = Number(s.subjectFinalValue) || 0;
  // The indicated value is a rate × area product, so it carries cents, but an
  // indicated value is stated in round thousands. The bar shows the exact
  // product over the rounded figure the report carries forward; when the two
  // agree the exact line is dropped rather than repeated.
  let exactTotal, totalSales, corrLabel, subjectFinalBasis;
  if (isVacant) {
    const validLand = compValues.filter((v) => v.adjLandSF > 0);
    const computedLandSF = validLand.length > 0
      ? validLand.reduce((sum, v) => sum + v.adjLandSF, 0) / validLand.length
      : 0;
    const corrLandSF = manualSF > 0 ? manualSF : computedLandSF;
    // A positive total-$ override is used directly; otherwise $/land SF × site area.
    exactTotal = manualTotal > 0 ? manualTotal : corrLandSF * subjectSiteSqFt;
    totalSales = roundTo1000(exactTotal);
    // Back out the implied $/land SF so the correlated-value line and the
    // FINAL-row Subject cell stay consistent with the displayed total.
    const basisSF = subjectSiteSqFt > 0 ? exactTotal / subjectSiteSqFt : corrLandSF;
    corrLabel = `SUBJECT CORRELATED VALUE: $${basisSF.toFixed(2)}/land SF × ${fmtNumber(subjectSiteSqFt)} SF`;
    subjectFinalBasis = basisSF > 0 ? basisSF.toFixed(2) : '';
  } else {
    exactTotal = isPf ? agg.totalExactSalesValue : comp.sales.exactValueBySales;
    totalSales = isPf ? agg.totalSalesValue : comp.sales.valueBySales;
    const corrSF = subjectSF > 0 ? exactTotal / subjectSF : comp.sales.correlatedSF;
    corrLabel = `SUBJECT CORRELATED VALUE: $${corrSF.toFixed(2)}/SF × ${fmtNumber(subjectSF)} SF`;
    subjectFinalBasis = corrSF > 0 ? corrSF.toFixed(2) : '';
  }
  const showExact = Math.abs(exactTotal - totalSales) >= 0.5;
  bodyRows.push(
    row('COMPARABILITY ADJUSTMENTS (%)', null, [], { section: true }),
    ...adjRows,
    row('NET ADJUSTMENTS', '', compValues.map((v) => (v.net !== 0 ? pct(v.net) : '0%')), { bold: true }),
    row('FINAL', null, [], { section: true }),
  );
  if (isVacant) {
    bodyRows.push(
      row('Adj. $/Land SF', subjectFinalBasis, compValues.map((v) => (v.adjLandSF > 0 ? v.adjLandSF.toFixed(2) : '—')), { bold: true }),
      row('Adj. $/Land Acre', '', compValues.map((v) => (v.adjLandAcre > 0 ? v.adjLandAcre.toFixed(2) : '—')), { bold: true }),
    );
  } else {
    bodyRows.push(
      row('Adj. Price / SF', undefined, compValues.map((v) => (v.adjSF > 0 ? v.adjSF.toFixed(2) : '—')), { bold: true }),
    );
  }

  const table = el('table', { class: 'sales-grid' },
    el('thead', {}, el('tr', {},
      el('th', {}, 'Description'),
      el('th', {}, 'Subject'),
      comps.map((c, i) => el('th', {}, `Comp ${i + 1}`)),
    )),
    el('tbody', {}, ...bodyRows),
  );

  // Short conclusion paragraph (mirrors the reconciliation / income narrative
  // style): describes the adjustments applied to the comparables and the
  // indicated value. Built from data already in scope; degrades gracefully for
  // vacant land, a missing comparable set, or absent rate/area figures.
  let salesNarrative = '';
  if (comps.length > 0) {
    const nComps = comps.length;
    const nets = compValues.map((v) => v.net);
    const minNet = Math.min(...nets);
    const maxNet = Math.max(...nets);
    const signedPct = (v) => `${v > 0 ? '+' : ''}${v}%`;
    // "ranged from X to Y" when the comps disagree, "were X" when they don't
    // (e.g. a single comparable) so the sentence stays grammatical either way.
    const netPhrase = minNet === maxNet
      ? `were ${signedPct(minNet)}`
      : `ranged from ${signedPct(minNet)} to ${signedPct(maxNet)}`;
    const rateKey = isVacant ? 'adjLandSF' : 'adjSF';
    const adjRates = compValues.map((v) => v[rateKey]).filter((x) => x > 0);
    const perSqFt = isVacant ? 'per land square foot' : 'per square foot';
    const area = isVacant ? subjectSiteSqFt : subjectSF;
    const areaLabel = isVacant ? 'land square feet' : 'square feet';
    const cats = isVacant
      ? 'site characteristics, location, and market conditions'
      : 'physical characteristics, location, and market conditions';
    const sentences = [
      `The sales comparison approach was developed from ${nComps} comparable ${isVacant ? 'land ' : ''}sale${nComps === 1 ? '' : 's'}, with adjustments applied for differences in ${cats}.`,
    ];
    if (adjRates.length > 0) {
      const minAdj = Math.min(...adjRates);
      const maxAdj = Math.max(...adjRates);
      const rateRange = minAdj === maxAdj
        ? `$${minAdj.toFixed(2)}`
        : `$${minAdj.toFixed(2)} to $${maxAdj.toFixed(2)}`;
      sentences.push(`Net adjustments ${netPhrase}, and the adjusted comparables indicate ${rateRange} ${perSqFt}.`);
    } else {
      sentences.push(`Net adjustments ${netPhrase}.`);
    }
    if (subjectFinalBasis && area > 0) {
      sentences.push(`The subject's adjusted rate of $${subjectFinalBasis} ${perSqFt}, applied to ${fmtNumber(area)} ${areaLabel}, yields an indicated value of ${fmtCurrency(totalSales)}.`);
    } else {
      sentences.push(`The indicated value by the sales comparison approach is ${fmtCurrency(totalSales)}.`);
    }
    salesNarrative = sentences.join(' ');
  }

  return el('div', { class: 'sales-sheet' },
    heading('Sales Comparison Approach'),
    el('div', { class: 'sales-grid-wrap' }, table),
    el('div', { class: 'sales-correlated' },
      el('span', { class: 'sc-left' }, corrLabel),
      el('span', { class: 'sc-right' },
        showExact ? el('span', { class: 'sc-exact' }, fmtCurrencyExact(exactTotal)) : null,
        el('span', { class: 'sc-rounded' }, fmtCurrency(totalSales)),
      ),
    ),
    salesNarrative ? el('p', { class: 'sales-narrative' }, salesNarrative) : null,
    d.sales.remarks ? el('p', { class: 'notes' }, d.sales.remarks) : null,
  );
}

// --- schedule-row helpers + approach pages ------------------------------------
// Schedule rows: "Less:" lines are indented and red, zero deductions are
// omitted, and each approach's final value is a navy bar. The cost approach
// gets its own page (rendered only when cost data exists); income shares its
// page with the reconciliation. Each section carries a data-anchor so the
// left-pane tabs can scroll the preview to that section of the page.
function schedLine(label, value, opts = {}) {
  return el('div', { class: `sched-row${opts.indent ? ' indent' : ''}` },
    el('span', { class: 's-label' }, label),
    el('span', { class: `s-value${opts.neg ? ' neg' : ''}` }, value),
  );
}
function schedValueBar(label, value) {
  return el('div', { class: 'sched-row strong' },
    el('span', { class: 's-label' }, label),
    el('span', { class: 's-value' }, value),
  );
}

// Income approach — shares its page with the reconciliation (the report's
// final value section). The operating statement reuses the same .sched
// schedule-row pattern as the cost approach, so the value pages read as one
// family: inputs → gross income → indented red deductions → subtotals →
// capitalization rate → navy value bar. The narrative is three data-driven
// paragraphs (intro / analysis / conclusion) in the same .narrative style as
// the reconciliation. The math itself is unchanged — computeIncome already
// reproduces the packet's numbers (PGI = GFA × $/SF/mo × 12; V&C = % of PGI;
// expenses = % of EGI; value = NOI ÷ cap rate). The navy bar shows the exact
// value plus the rounded figure (nearest $1,000).
function incomeSection(d, comp) {
  const i = comp.income;
  const inc = d.income;
  const gfa = d.improvements.primary.grossFloorArea;
  const grossLease = inc.rentType === 'MG' || inc.rentType === 'FSG';
  const basis = inc.rentType === 'MG' ? 'Modified Gross'
    : inc.rentType === 'FSG' ? 'Full-Service Gross' : 'Triple Net (NNN)';
  const rate = `$${Number(inc.pgiPerSf || 0).toFixed(2)}`;
  // The value bar shows the exact computed value plus the rounded figure
  // (nearest $1,000, matching the left-pane green bar). computeIncome rounds at
  // the source, so the exact figure comes from the key that still holds it —
  // fmtCurrency on valueByIncome would just repeat the rounded one with a
  // decimal point.
  const exact = fmtCurrencyExact(i.exactValueByIncome ?? i.valueByIncome);
  const rounded = fmtCurrency(i.valueByIncome);
  // "as of the … effective date" phrase — omitted entirely when no effective
  // date is set (fmtDate would otherwise render an em dash mid-sentence).
  const effPhrase = d.property.effectiveDate
    ? `, as of the ${fmtDate(d.property.effectiveDate)} effective date` : '';
  // One tight paragraph built from the actual inputs, mirroring the
  // sales-approach narrative: every clause degrades gracefully when the
  // underlying rate/percentage is absent.
  const sentences = [
    `Market rent for the subject property was developed from comparable rental properties${effPhrase} and adjusted for differences in location, age, condition, and lease terms.`,
  ];
  if (inc.pgiPerSf > 0) {
    sentences.push(`The indicated market rent is ${rate} per square foot per month on a ${basis} basis.`);
  }
  const deductions = [];
  if (inc.vcPct > 0) deductions.push(`vacancy and collection losses of ${fmtPct(inc.vcPct)} of potential gross income`);
  if (inc.operatingExpensePct > 0) deductions.push(`operating expenses of ${fmtPct(inc.operatingExpensePct)} of effective gross income`);
  if (grossLease && inc.taxRate > 0) deductions.push(`landlord-paid property taxes of ${fmtPct(inc.taxRate)} of effective gross income`);
  if (deductions.length > 0) {
    const last = deductions.pop();
    sentences.push(`Deductions were applied for ${deductions.join(', ')}${deductions.length > 0 ? ' and ' : ''}${last}.`);
  }
  if (inc.capRate > 0) {
    sentences.push(`An overall capitalization rate of ${fmtPct(inc.capRate)} was derived from comparable sales and market evidence.`);
  }
  sentences.push(`The reconstructed operating statement below summarizes the analysis; capitalizing the net operating income indicates a value of ${rounded}.`);
  // Three-block layout: intro sentence, analysis sentences, closing sentence —
  // each its own paragraph so the breaks survive the print flow.
  const middle = sentences.slice(1, -1);
  return el('div', {},
    heading('Income Capitalization Approach'),
    // Income notes lead the section when present; nothing renders when empty.
    inc.incomeNotes ? el('p', { class: 'notes' }, inc.incomeNotes) : null,
    el('p', { class: 'narrative' }, sentences[0]),
    ...(middle.length > 0 ? [el('p', { class: 'narrative' }, middle.join(' '))] : []),
    el('p', { class: 'narrative' }, sentences[sentences.length - 1]),
    el('div', { class: 'sched' },
      schedLine('Gross Floor Area', `${fmtNumber(gfa)} SF`),
      schedLine('Market Rent ($/SF/Mo)', rate),
      schedLine('Lease Basis', basis),
      schedLine('Potential Gross Income', fmtCurrency(i.totalPgi)),
      i.vcLoss > 0 ? schedLine(`Less: Vacancy & Collection Losses (${fmtPct(inc.vcPct)})`, `(${fmtCurrency(i.vcLoss)})`, { indent: true, neg: true }) : null,
      schedLine('Effective Gross Income', fmtCurrency(i.effectiveGrossIncome)),
      i.operatingExpenses > 0 ? schedLine(`Less: Operating Expenses (${fmtPct(inc.operatingExpensePct)})`, `(${fmtCurrency(i.operatingExpenses)})`, { indent: true, neg: true }) : null,
      grossLease && i.propertyTaxes > 0 ? schedLine(`Less: Property Taxes (${fmtPct(inc.taxRate)})`, `(${fmtCurrency(i.propertyTaxes)})`, { indent: true, neg: true }) : null,
      schedLine('Net Operating Income', fmtCurrency(i.netOperatingIncome)),
      schedLine('Overall Capitalization Rate', fmtPct(inc.capRate)),
      schedValueBar('Value by Income Approach', `${exact} (rounded: ${rounded})`),
    ),
  );
}

function costSection(d, comp) {
  const c = comp.cost;
  const imp = d.improvements.primary;
  return el('div', {},
    heading('Cost Approach'),
    el('div', { class: 'sched' },
      schedLine('Building', imp.name),
      schedLine('Gross Floor Area', `${fmtNumber(imp.grossFloorArea)} SF`),
      schedLine('Unit Cost ($/SF)', fmtNumber(imp.unitCost)),
      schedLine('Cost of New Improvements', fmtCurrency(c.costNewImprovements)),
      c.physicalDepreciation > 0 ? schedLine(`Less: Physical Depreciation (${fmtPct(d.cost.physicalDepreciationPct)})`, `(${fmtCurrency(c.physicalDepreciation)})`, { indent: true, neg: true }) : null,
      c.functionalDepreciation > 0 ? schedLine('Less: Functional Depreciation', `(${fmtCurrency(c.functionalDepreciation)})`, { indent: true, neg: true }) : null,
      c.economicDepreciation > 0 ? schedLine('Less: Economic Depreciation', `(${fmtCurrency(c.economicDepreciation)})`, { indent: true, neg: true }) : null,
      c.totalDepreciation > 0 ? schedLine('Total Depreciation', `(${fmtCurrency(c.totalDepreciation)})`, { neg: true }) : null,
      schedLine('Depreciated Cost of Improvements', fmtCurrency(c.depreciatedCost)),
      schedLine('Plus: Land Value', fmtCurrency(d.land.landValue)),
      // The schedule above is additive, so the bar names the figure the lines
      // actually add to as well as the rounded indicated value — otherwise the
      // bottom line looks like an arithmetic error. Whole dollars on both sides:
      // every line above is rendered that way, so cents here would be invented.
      schedValueBar('Value by Cost Approach',
        `${fmtCurrency(c.exactValueByCost ?? c.valueByCost)} (rounded: ${fmtCurrency(c.valueByCost)})`),
    ),
    d.cost.costNotes ? el('p', { class: 'notes' }, d.cost.costNotes) : null,
  );
}

function reconciliationSection(d, comp) {
  const includeCost = hasCostData(d);
  const includeIncome = hasIncomeData(d);
  // The final reconciled value is the enrolled value (cover.totalPosted) —
  // weighted reconciliation was removed.
  const finalValue = Number(d.cover?.totalPosted) || 0;
  const narrative = generateReconciliationNarrative({
    costValue: comp.cost.valueByCost, includeCost,
    incomeValue: comp.income.valueByIncome, includeIncome,
    salesValue: comp.sales.valueBySales,
    finalValue,
  });
  return el('div', {},
    heading('Reconciliation of Value'),
    table(
      ['Approach', 'Indicated Value'],
      [
        ...(includeCost ? [['Cost', fmtCurrency(comp.cost.valueByCost)]] : []),
        ...(includeIncome ? [['Income', fmtCurrency(comp.income.valueByIncome)]] : []),
        ['Sales Comparison', fmtCurrency(comp.sales.valueBySales)],
      ],
    ),
    el('div', { class: 'final-value' },
      el('div', { class: 'final-value-label' }, 'Final Reconciled Market Value'),
      el('div', { class: 'final-value-num' }, fmtCurrency(finalValue)),
    ),
    narrative ? el('p', { class: 'narrative' }, narrative) : null,
  );
}

// One page: the cost approach. Rendered only when the cost approach is
// actually used (the Cost tab is hidden otherwise); reconciliation moved to
// the income page. Carries the 'cost' data-anchor for the left-pane Cost tab.
function costApproachSheet(d, comp) {
  return el('div', { 'data-anchor': 'cost' }, costSection(d, comp));
}

// One page: income approach + reconciliation of value. The income section
// renders only when income data exists; reconciliation always does (it is the
// report's final value page). The sections stack in a flex column with a small
// gap so each section's value bar is separated from the next section's heading
// (each section is its own wrapper div, so the .sheet-h:not(:first-child)
// margin never applies). Carries 'income' / 'reconciliation' data-anchors so
// the left-pane tabs scroll to the right section of the page.
function incomeReconciliationSheet(d, comp) {
  return el('div', { class: 'approach-stack' },
    hasIncomeData(d) ? el('div', { 'data-anchor': 'income' }, incomeSection(d, comp)) : null,
    el('div', { 'data-anchor': 'reconciliation' }, reconciliationSection(d, comp)),
  );
}

// --- render ------------------------------------------------------------------

// Subject property sheet — restyled to the unified section boxes used on the
// cover (navy header bar over a label/value grid). Property identification and
// description are merged into one box; the subject photos box grows to fill the
// leftover vertical space so the sheet always fits one page.
function subjectPropertySheet(d) {
  const p = d.property;
  const l = d.land;
  const b = d.improvements.primary;
  const gfa = b.grossFloorArea || 0;
  const address = [titleCase(p.address), p.zip].filter(Boolean).join(', ');

  // Subject Property — identification + description in one box.
  // 6x2 identification grid: short values (quality, zoning, year built,
  // effective age, acres) land in the narrow trailing columns. Building-
  // related fields are omitted for vacant land.
  const vacant = isVacantLand(b.type);
  const siteArea = covField('Site Area', l.siteAreaSqFt > 0 ? `${fmtNumber(l.siteAreaSqFt)} SF` : '');
  const acres = covField('Acres', l.acres > 0 ? fmtAcresNum(l.acres) : '');
  const subjectFields = vacant
    ? [
        covField('APN', formatApn(p.apn)),
        covField('Address', address),
        covField('Property Type', b.type),
        siteArea,
        covField('Zoning', l.zoning),
        acres,
        covField('City', normalizeCity(p.city)),
      ]
    : [
        covField('APN', formatApn(p.apn)),
        covField('Address', address),
        covField('Property Type', b.type),
        covField('Building Area', gfa > 0 ? `${fmtNumber(gfa)} SF` : ''),
        covField('Quality', b.quality),
        covField('Year Built', b.yearBuilt),
        acres,
        covField('City', normalizeCity(p.city)),
        covField('Condition', b.condition),
        siteArea,
        covField('Zoning', l.zoning),
        b.yearBuilt ? covField('Effective Age', p.effectiveDate ? String(effectiveAge(d)) : '') : null,
      ].filter(Boolean);
  const subject = covBox('Subject Property', el('div', { class: 'cov-grid cov-grid-id' }, subjectFields));

  // Subject Photos — the subject's uploaded photos only (never the GIS
  // satellite, which belongs to the cover); grows to fill the page.
  const photos = resolveSubjectPhotoUrls(d);
  const photosBox = covBox('Subject Photos',
    photos.length > 0
      ? el('div', { class: `cov-photos${photos.length === 1 ? ' single' : ''}` },
          ...photos.map((url, i) => el('div', { class: 'cov-photo-cell' }, photoImg(url, `Subject photo ${i + 1}`))))
      : el('div', { class: 'cov-photos-empty' }, 'No photos'),
  );

  return [
    el('div', { class: 'cov-stack' },
      subject,
      photosBox,
    ),
  ];
}

// One page per comp, in the same unified navy-box style as the cover
// and subject sheet. The photos box grows to fill the leftover vertical space.
function compDetailSheets(d) {
  const comps = d.sales.comparables || [];
  if (comps.length === 0) return [];
  return comps.map((c, i) => {
    const unadjSF = c.buildingArea > 0 ? c.price / c.buildingArea : 0;
    const net = ADJ_KEYS.reduce((s, f) => s + (Number(c[f]) || 0), 0);
    const adjSF = unadjSF * (1 + net / 100);
    // Comp identification + adjustment result in one 6x2 box. Row 1 leads with
    // the sale date and gives the city its own field; condition is dropped to
    // keep the grid compact. Year built and age share a single field: year built
    // prefers the comp's stored year, else derives it from its age (current year
    // − age) — the same convention the sales comparison grid (salesSheet) and
    // form.js compYearBuilt/repoYearBuilt use — with age shown alongside when
    // present. The full adjustment grid — including the land-to-building ratio —
    // lives on the sales comparison sheet.
    const yr = (Number(c.yearBuilt) || 0) > 0
      ? Number(c.yearBuilt)
      : (Number(c.age) > 0 ? new Date().getFullYear() - Number(c.age) : 0);
    const age = Number(c.age) || 0;
    const yrAge = [
      yr > 0 ? String(yr) : '',
      age > 0 ? `${age} yrs` : '',
    ].filter(Boolean).join(' / ');
    const idBox = covBox(`Comparable #${i + 1}`, covGrid([
      covField('Sale Date', fmtDate(c.saleDate)),
      covField('Parcel', formatApn(c.parcel)),
      covField('Address', titleCase(c.address)),
      covField('City', normalizeCity(c.city)),
      covField('Sale Price', c.price > 0 ? fmtCurrency(c.price) : ''),
      covField('Unadjusted $/SF', unadjSF > 0 ? fmtCurrency(unadjSF) : ''),
      covField('Building Area', c.buildingArea > 0 ? `${fmtNumber(c.buildingArea)} SF` : ''),
      covField('Land Area', c.landArea > 0 ? fmtAcresNum(c.landArea) : ''),
      covField('Year Built/Age', yrAge),
      covField('Quality', c.quality),
      covField('Net Adjustment', `${net > 0 ? '+' : ''}${net}%`),
      covField('Adjusted $/SF', adjSF > 0 ? fmtCurrency(adjSF) : ''),
    ], 'cov-grid-id comp-id'));

    const photos = resolveCompPhotoUrls(c);
    const photosBox = covBox('Photos',
      photos.length > 0
        ? el('div', { class: `cov-photos${photos.length === 1 ? ' single' : ''}` },
            ...photos.map((url, j) => el('div', { class: 'cov-photo-cell' }, photoImg(url, `Comp ${i + 1} photo ${j + 1}`))))
        : el('div', { class: 'cov-photos-empty' }, 'No photos'),
    );

    return [
      el('div', { class: 'cov-stack' },
        idBox,
        photosBox,
      ),
    ];
  });
}

// Map of Comparable Sales: a static composite image in legacy assessor-packet
// style: road-map base, numbered dome badges in ROYGBIV order, north arrow, and
// scale bar.
// Parcels with a county APN use their geometry; address-only comps are
// geocoded through /api/geocode and drawn as dots. Auto-regenerates on every
// report render (cached by item list). If nothing resolves, the Locations
// table below still lists every parcel.
// The Map sheet is a masthead + body + footer inside a 1056px page, and the map
// composite takes a fixed 421px of the body at its 1200x675 aspect. What is left
// for the Locations table is 427px — measured by sweeping --loc-thumb and
// finding the last value with no page-2 spill (_verify/locthumb-sweep.mjs), not
// added up from the box model, which is 6px optimistic about borders.
//
// The table is one row per parcel, so the thumbnail height is solved for rather
// than fixed: each row takes an equal share of what is left after the header row
// and the cell's padding + borders. The ceiling stops a two-comp report from
// rendering a thumbnail taller than the map above it.
//
// There is deliberately no floor below the budget. An earlier version clamped to
// 24px so a long list would stay readable, but that clamp outranked the budget
// and pushed a 16-row sheet 107px onto page 2 — the one thing this sheet must
// never do. Shrinking the photo to a sliver is the correct failure mode; a
// second page is not.
//
// Below a 16px thumbnail the row stops being photo-driven and is held up by its
// own text at a measured 25px, so the budget stops buying anything: 15 rows is
// the ceiling (388 / 25), and 16 cannot fit at this font size no matter how
// small the photo gets. That is 14 comps, well past any real report.
const LOC_TABLE_BUDGET = 427;
const LOC_HEADER_PX = 39;
const LOC_ROW_CHROME = 7;
const LOC_THUMB_MAX = 88;
function locThumbPx(n) {
  const per = Math.floor((LOC_TABLE_BUDGET - LOC_HEADER_PX) / Math.max(1, n));
  return Math.max(0, Math.min(LOC_THUMB_MAX, per - LOC_ROW_CHROME));
}

function mapSheet(d) {
  const p = d.property;
  const comps = d.sales.comparables || [];
  const items = [
    { apn: p.apn, address: p.address, city: p.city, col: 0 },
    ...comps.map((c, i) => ({ apn: c.parcel, address: c.address, city: c.city, col: i + 1 })),
  ].filter((it) => String(it.apn || '').trim() || String(it.address || '').trim());
  const img = el('div', { class: 'img-cell comp-map-cell' },
    el('div', { class: 'comp-map-loading' }, 'Loading comparable sales map…'));
  if (items.length > 0) {
    compositeSalesMap(items, { padding: 0.10, street: true, packet: true, basemap: 'google' })
      .then((dataUrl) => {
        if (!img.isConnected) return;
        img.replaceChildren(dataUrl
          ? photoImg(dataUrl, 'Map of comparable sales')
          : el('div', { class: 'img-cap' }, 'Map unavailable — no parcel geometry or geocoded address'));
      })
      .catch(() => {
        if (!img.isConnected) return;
        img.replaceChildren(el('div', { class: 'img-cap' }, 'Map unavailable'));
      });
  } else {
    img.replaceChildren(el('div', { class: 'img-cap' }, 'No map — set parcel numbers or addresses'));
  }
  // Locations: one row per parcel (Subject first, then Comparable 1..N) with
  // the photo in a narrow leading column. The previous layout was transposed —
  // a column per parcel — which read as a row of cards but spent the sheet's
  // width on five thumbnails and wrapped every address over two lines. Rows
  // give the address the full remaining width on one line and let the photo
  // column stay narrow.
  //
  // The cost is that the table now grows with the comp count instead of staying
  // one fixed card height, so the thumbnail height is solved for rather than
  // fixed: LOC_BUDGET is the sheet's measured room below the map image, and the
  // thumbnails take whatever each row can afford out of it.
  const subjPhotos = resolveSubjectPhotoUrls(d);
  const locAddr = (addr, city) => [titleCase(addr), normalizeCity(city)].filter(Boolean).join(', ') || '—';
  const thumbCell = (url, alt) => el('td', { class: 'loc-cell-thumb' },
    url
      ? photoImg(url, alt)
      : el('div', { class: 'loc-thumb-ph' }, 'No image'),
  );
  const locCols = [
    { label: 'Subject', apn: p.apn, addr: locAddr(p.address, p.city), photo: subjPhotos[0], alt: 'Subject' },
    ...comps.map((c, i) => ({
      label: `Comparable ${i + 1}`,
      apn: c.parcel,
      addr: locAddr(c.address, c.city),
      photo: resolveCompPhotoUrls(c)[0],
      alt: `Comp ${i + 1}`,
    })),
  ];
  const locTable = el('table', { class: 'report-table loc-grid', style: `--loc-thumb: ${locThumbPx(locCols.length)}px` },
    el('thead', {}, el('tr', {},
      el('th', { class: 'loc-rowk' }, 'Parcel'),
      el('th', { class: 'loc-col-photo' }, 'Photo'),
      el('th', { class: 'loc-col-apn' }, 'Parcel #'),
      el('th', {}, 'Address'),
      el('th', { class: 'loc-col-dist' }, 'Distance from Subject'),
    )),
    el('tbody', {}, ...locCols.map((c, i) => el('tr', {},
      // The swatch is the map's key, relocated: the pin on the map carries this
      // exact color, so the reader matches row to pin without a legend box
      // covering part of the map.
      el('th', { class: 'loc-rowk', scope: 'row' },
        el('span', { class: 'loc-dot', style: `background:${packetPinColor(i)}` }),
        c.label),
      thumbCell(c.photo, c.alt),
      el('td', { class: 'loc-apn' }, c.apn || '—'),
      el('td', { class: 'loc-addr' }, c.addr),
      // The subject's distance from itself is always 0.0 and only adds noise.
      el('td', { class: 'loc-dist' }, i === 0 ? '' : '—'),
    ))),
  );
  // Fill the distance column once the subject + comp anchors resolve (same
  // geometry/geocode path the map pins use). Guarded by isConnected so a
  // re-render that replaced this table never gets a stale write.
  salesDistancesMiles(items)
    .then((miles) => {
      if (!locTable.isConnected || !Array.isArray(miles)) return;
      const cells = locTable.querySelectorAll('tbody td.loc-dist');
      miles.forEach((mi, i) => {
        if (i === 0) return;
        const cell = cells[i];
        if (cell) cell.textContent = Number.isFinite(mi) ? `${mi.toFixed(1)} mi` : '—';
      });
    })
    .catch(() => { /* leave the em dashes */ });
  return [
    heading('Map of Comparable Sales'),
    img,
    locTable,
  ];
}

// --- portfolio (multi-parcel) report views -----------------------------------
// Rendered when reportMode() === 'portfolio'. Each mirrors the reference app's
// PortfolioViews.tsx, built from the shared el/heading/kv/table primitives.

function portfolioBanner(agg) {
  return el('div', { class: 'pf-banner' },
    el('span', { class: 'pf-banner-title' }, 'Combined Portfolio Summary'),
    el('span', { class: 'pf-banner-count' }, `${agg.parcelCount} parcel(s)`),
  );
}

function valueCallout(label, value, sub) {
  return el('div', { class: 'pf-callout' },
    el('div', { class: 'pf-callout-label' }, label),
    el('div', { class: 'pf-callout-value' }, value),
    sub ? el('div', { class: 'pf-callout-sub' }, sub) : null,
  );
}

// Extract a location description for a parcel: street address, stored
// intersection (from reverse-geocode), legal description intersection, or
// coordinates as a last resort.
function parcelIntersection(p) {
  const addr = p.property?.address;
  if (addr && addr !== '- No Situs -') return addr;
  // Stored intersection from reverse-geocode (fetched by fetchParcelCoordinates).
  if (p.property?.intersection) return `Near ${p.property.intersection}`;
  const ld = p.property?.legalDescription || '';
  const m = ld.match(/AT\s+INTERSECTION\s+OF\s+(.{2,80}?)(?:\s+AND\s+(.{2,80}?))?/i);
  if (m) return (m[1] + (m[2] ? ' and ' + m[2] : '')).trim();
  // No address, no geocoded street, no legal intersection → "No Situs".
  // (Coordinates are intentionally NOT shown in the report.)
  return ld || 'No Situs';
}

// Subject page for a multi-parcel portfolio: a combined summary of each
// parcel's characteristics (one row per APN, listed first → last) plus a final
// combined row (APN range + summed numeric characteristics).
function portfolioSubjectSheet(agg) {
  const parcels = state.portfolio.parcels;
  // List APNs first → last (numeric-aware ascending).
  const sorted = [...parcels].sort((a, b) =>
    String(a.property?.apn || '').localeCompare(String(b.property?.apn || ''), undefined, { numeric: true }));
  const gfaOf = (p) => (p.improvements?.primary?.grossFloorArea ?? 0) +
    (p.improvements?.outbuildings ?? []).reduce((s, o) => s + (o?.grossFloorArea ?? 0), 0);
  const apns = sorted.map((p) => p.property?.apn).filter(Boolean);
  const apnRange = apns.length > 1 ? `${formatApn(apns[0])} – ${formatApn(apns[apns.length - 1])}` : (formatApn(apns[0]) || '—');
  const rows = sorted.map((p, i) => {
    const pr = p.property || {};
    const b = p.improvements?.primary || {};
    const l = p.land || {};
    return [
      i + 1,
      formatApn(pr.apn) || '—',
      [titleCase(pr.address), pr.zip].filter(Boolean).join(', ') || '—',
      normalizeCity(pr.city) || '—',
      b.type || '—',
      gfaOf(p) > 0 ? fmtNumber(gfaOf(p)) : '—',
      l.siteAreaSqFt > 0 ? fmtNumber(l.siteAreaSqFt) : '—',
      l.acres > 0 ? fmtAcresNum(l.acres) : '—',
      b.quality || '—',
      b.yearBuilt || '—',
      (b.yearBuilt && pr.effectiveDate) ? String(effectiveAge(p)) : '—',
      b.condition || '—',
      l.zoning || '—',
    ];
  });
  // Final combined row: APN range + summed numeric characteristics.
  const totalGfa = sorted.reduce((s, p) => s + gfaOf(p), 0);
  const totalSite = sorted.reduce((s, p) => s + (p.land?.siteAreaSqFt ?? 0), 0);
  const totalAcres = totalSite / 43560;
  rows.push([
    el('strong', {}, 'Total'),
    el('strong', {}, apnRange),
    '', '', '',
    el('strong', {}, totalGfa > 0 ? fmtNumber(totalGfa) : '—'),
    el('strong', {}, totalSite > 0 ? fmtNumber(totalSite) : '—'),
    el('strong', {}, totalAcres > 0 ? fmtAcresNum(totalAcres) : '—'),
    '', '', '', '', '',
  ]);
  return el('div', {},
    portfolioBanner(agg),
    heading('Subject Property — Combined Characteristics'),
    table(
      ['#', 'APN', 'Address', 'City', 'Property Type', 'Building (SF)', 'Site (SF)', 'Acres', 'Quality', 'Year Built', 'Eff. Age', 'Condition', 'Zoning'],
      rows,
    ),
  );
}

function portfolioCoverView(agg) {
  const parcels = state.portfolio.parcels;
  const anyCostIncluded = parcels.some((p) => !!p.cost?.includeInReport);
  const cards = [
    ['Sales', fmtCurrencyRounded(agg.totalSalesValue)],
    ['Income', fmtCurrencyRounded(agg.totalIncomeValue)],
  ];
  if (anyCostIncluded) cards.push(['Cost', fmtCurrencyRounded(agg.totalCostValue)]);
  // Combined parcel map (all parcels in one satellite image).
  const apns = parcels.map((p) => p.property?.apn).filter(Boolean);
  const mapBlock = apns.length > 1
    ? el('div', { class: 'pf-cover-block pf-map-block' },
        heading('Portfolio Map'),
        el('div', { class: 'pf-map', 'data-apns': apns.join(',') },
          el('div', { class: 'pin-map-canvas pin-map-loading' }, 'Loading combined parcel map…'),
        ),
      )
    : null;
  // Transfer details from the primary parcel (first in portfolio).
  const primary = parcels[0];
  const p = primary?.property || {};
  const transferDetails = el('div', { class: 'pf-cover-block' },
    heading('Transfer Details'),
    kv([
      ['Date of Transfer', fmtDate(p.effectiveDate)],
      ['Document Number', p.transferDocumentNumber],
      ['Ratio Code', p.ratioCode],
    ]),
  );
  return el('div', { class: 'pf-cover' },
    el('div', { class: 'pf-cover-head' },
      el('div', { class: 'pf-cover-kicker' }, 'Multi-Parcel Portfolio'),
      el('div', { class: 'pf-cover-title' }, 'Portfolio Appraisal'),
      el('div', { class: 'pf-cover-rule' }),
    ),
    transferDetails,
    el('div', { class: 'pf-cover-block' },
      heading('Portfolio Composition'),
      kv(parcels.map((p, i) => [
        `Parcel ${i + 1} · APN ${formatApn(p.property?.apn) || '—'}`,
        el('span', { 'data-parcel-idx': i },
          [p.property?.address && p.property.address !== '- No Situs -' ? p.property.address : parcelIntersection(p),
           p.improvements?.primary?.type || p.land?.zoning || ''].filter(Boolean).join(' · ')),
      ])),
    ),
    mapBlock,
    el('div', { class: 'pf-cover-block' },
      heading('Summary of Value'),
      el('div', { class: `pf-cards ${anyCostIncluded ? 'cols-3' : 'cols-2'}` },
        ...cards.map(([label, value]) => el('div', { class: 'pf-card' },
          el('div', { class: 'pf-card-label' }, label),
          el('div', { class: 'pf-card-value' }, value),
        )),
      ),
      el('div', { class: 'pf-callout-wrap' },
        valueCallout('Total Portfolio Value', fmtCurrencyRounded(agg.totalFinalValue), `${agg.parcelCount} parcels · ${fmtAcresNum(agg.totalAcres)} ac`),
      ),
    ),
  );
}

// --- attachments (supporting PDF exhibits) ----------------------------------
// Each attachment PDF is rasterized client-side (pdf.js) to one PNG per page;
// every page becomes a full 8.5x11" sheet appended at the END of the report
// (after income + reconciliation), in list order. Rendering is async and
// cached per attachment id (attachments.js), so the every-keystroke re-render
// reuses it. While an attachment is still rendering, a placeholder sheet is
// shown and a one-shot re-render is scheduled when the pages land.
const attRenderScheduled = new Set();

function attPageContent(att, pg, i) {
  const label = att.title || att.name || 'Attachment';
  return el('div', { class: 'att-page-wrap' },
    heading(label),
    el('div', { class: 'att-page-box' },
      el('img', { class: 'att-page-img', src: pg.dataUrl, alt: `${label} — page ${i + 1}` }),
    ),
  );
}

function attPlaceholderContent(att) {
  return el('div', { class: 'att-placeholder' },
    el('div', { class: 'att-placeholder-name' }, att.title || att.name || 'Attachment'),
    el('div', { class: 'att-placeholder-note' }, 'Rendering pages…'),
  );
}

// Build the attachment exhibit sheets for the current parcel. Returns one sheet
// object per rendered page; an attachment whose pages are not yet rendered gets
// a single placeholder sheet (and is scheduled for a re-render by
// scheduleAttachmentRenders).
function buildAttachmentSheets(d) {
  const atts = Array.isArray(d && d.attachments) ? d.attachments : [];
  const sheets = [];
  for (const att of atts) {
    const pages = getCachedPages(att);
    if (pages) {
      pages.forEach((pg, i) => sheets.push({
        section: 'attachments',
        cls: 'sheet-attachment sheet-fixed',
        anchor: `att-${att.id}-${i}`,
        content: attPageContent(att, pg, i),
      }));
    } else {
      sheets.push({
        section: 'attachments',
        cls: 'sheet-attachment sheet-fixed',
        anchor: `att-${att.id}`,
        content: attPlaceholderContent(att),
      });
    }
  }
  return sheets;
}

// Kick off pdf.js rendering for any attachment whose pages aren't cached yet.
// On success, re-render the report once so the real page sheets replace the
// placeholder. The attRenderScheduled guard dedupes across the every-keystroke
// re-render and prevents loops (once resolved, buildAttachmentSheets uses the
// cache and never reschedules).
function scheduleAttachmentRenders(d) {
  const apn = String((d && d.property && d.property.apn) || '').trim();
  const atts = Array.isArray(d && d.attachments) ? d.attachments : [];
  for (const att of atts) {
    if (getCachedPages(att)) continue;
    const key = String(att.id);
    if (attRenderScheduled.has(key)) continue;
    attRenderScheduled.add(key);
    ensureAttachmentRendered(att, apn)
      .then(() => { attRenderScheduled.delete(key); renderReport(); })
      .catch((err) => { attRenderScheduled.delete(key); console.error('attachment render failed:', err); });
  }
}

export function renderReport() {
  const root = document.getElementById('report-root');
  if (!root) return;
  // Preserve the preview's scroll position across the full re-render below:
  // every field edit rebuilds #report-root, and without this the viewport jumps.
  const prevScrollTop = root.scrollTop;
  const d = state.data;
  const comp = computeAppraisal(d);
  // Portfolio mode: portfolio cover + standard body sheets (same as single parcel).
  if (reportMode() === 'portfolio') {
    const agg = computePortfolioAggregate(state.portfolio.parcels);
    const pfCover = portfolioCoverView(agg);
    const bodySheets = [
      { section: 'subject', content: portfolioSubjectSheet(agg) },
      { section: 'sales', content: salesSheet(d, comp), cls: 'sheet-sales' },
      ...compDetailSheets(d, comp).map((c, ci) => ({ section: 'sales', content: c, cls: 'sheet-fixed', anchor: `comp-${ci}` })),
      { section: 'subject', content: mapSheet(d, comp) },
      // Cost page (only when the cost approach is actually used).
      ...(hasCostData(d) ? [{ section: 'cost', content: costApproachSheet(d, comp) }] : []),
      // Income + reconciliation page — reconciliation always renders (it is
      // the report's final value page); the income section only when income
      // data exists.
      { section: 'income reconciliation', content: incomeReconciliationSheet(d, comp) },
      // Supporting PDF attachments (cap-rate / lease-rate comps) — one full
      // sheet per page, appended at the end in list order.
      ...buildAttachmentSheets(d),
    ];
    const total = bodySheets.length + 1;
    root.replaceChildren(
      el('div', { class: 'sheet-scale', 'data-section': 'cover' }, sheet(1, total, pfCover)),
      ...bodySheets.map((b, i) => el('div', { class: 'sheet-scale', 'data-section': b.section, 'data-anchor': b.anchor }, sheet(i + 2, total, b.content, b.cls))),
    );
    const meta = document.querySelector('.staging-toolbar .st-meta');
    if (meta) meta.textContent = `${total} sheets · 8.5×11`;
    fitSheets();
    scheduleAttachmentRenders(d);
    refreshTopBar();
    root.scrollTop = prevScrollTop;
    // Load the combined parcel map image (composited in the browser).
    root.querySelectorAll('.pf-map[data-apns]').forEach((box) => {
      const apns = box.dataset.apns;
      box.innerHTML = `<div class="pin-map-canvas pin-map-loading">Loading combined parcel map…</div>`;
      compositeParcelMap(apns)
        .then((dataUrl) => {
          if (!dataUrl) { box.innerHTML = `<div class="pin-map-canvas pin-map-loading">Combined map unavailable.</div>`; return; }
          box.innerHTML = `<div class="pin-map-canvas"><img class="pin-map-img" src="${dataUrl}" alt="Combined parcel map"></div><div class="pin-map-cap"><span>Portfolio Map · ${apns.split(',').length} parcels · satellite</span><span class="pin-map-cap-right"><span class="pin-map-attr">Imagery © Esri/World Imagery</span></span></div>`;
        })
        .catch(() => { box.innerHTML = `<div class="pin-map-canvas pin-map-loading">Combined map unavailable.</div>`; });
    });
    return;
  }
  // Each sheet is tagged with the form-tab section it belongs to, so the left
  // pane can scroll the preview to the matching page when a tab is selected.
  const appeal = (d.property.caseType || '') === 'appeal';
  const bodySheets = [
    // Appeal packets lead with the overview (values + subject facts + location)
    // and the narrative before the standard approach pages.
    ...(appeal
      ? [
          { section: 'overview', content: overviewSheet(d), cls: 'sheet-fixed' },
          { section: 'narrative', content: narrativeSheet(d, comp), cls: 'sheet-narrative' },
        ]
      : []),
    // The subject sheet is always exactly one page (small subject box + photos),
    // so it gets a fixed height: the photos box (flex: 1) then fills the leftover
    // vertical space and the photo grid (1fr rows) distributes within it, instead
    // of the images rendering at full intrinsic size and pushing to extra pages.
    { section: 'subject', content: subjectPropertySheet(d, comp), cls: 'sheet-fixed' },
    // The sales comparison sheet is pinned to one page too (sheet-sales): the
    // grid fills the leftover space and fitSalesGrid() scales it down when a
    // large comparable set would otherwise overflow.
    { section: 'sales', content: salesSheet(d, comp), cls: 'sheet-sales' },
    // Comp detail sheets get the same fixed-height pin as the subject sheet so
    // their photo box (flex:1) crops to one page instead of spilling.
    ...compDetailSheets(d, comp).map((c, ci) => ({ section: 'sales', content: c, cls: 'sheet-fixed', anchor: `comp-${ci}` })),
    { section: 'subject', content: mapSheet(d, comp) },
    // Cost page (only when the cost approach is actually used).
    ...(hasCostData(d) ? [{ section: 'cost', content: costApproachSheet(d, comp) }] : []),
    // Income + reconciliation page — reconciliation always renders (it is
    // the report's final value page); the income section only when income
    // data exists.
    { section: 'income reconciliation', content: incomeReconciliationSheet(d, comp) },
    // Supporting PDF attachments (cap-rate / lease-rate comps) — one full
    // sheet per page, appended at the end in list order.
    ...buildAttachmentSheets(d),
  ];
  const total = bodySheets.length + 1;
  const cover = coverSheet(d, total);
  root.replaceChildren(
    el('div', { class: 'sheet-scale', 'data-section': 'cover' }, cover),
    ...bodySheets.map((b, i) => el('div', { class: 'sheet-scale', 'data-section': b.section, 'data-anchor': b.anchor }, sheet(i + 2, total, b.content, b.cls))),
  );
  const meta = document.querySelector('.staging-toolbar .st-meta');
  if (meta) meta.textContent = `${total} sheets · 8.5×11`;
  fitSheets();
  scheduleAttachmentRenders(d);
  refreshTopBar();
  root.scrollTop = prevScrollTop;
}

// --- zoom (mirrors the original RightStaging auto-fit / manual zoom) ---
const SHEET_W = 816;
const SHEET_H = 1056;
let manualZoom = null;

export function getZoom() {
  if (manualZoom != null) return manualZoom;
  const pane = document.querySelector('.pane-right');
  if (!pane) return 1;
  return Math.min(1.4, Math.max(0.2, (pane.clientWidth - 32) / SHEET_W));
}
export function zoomBy(delta) {
  manualZoom = Math.min(1.4, Math.max(0.3, Math.round((getZoom() + delta) * 100) / 100));
  fitSheets();
}
export function zoomFit() {
  manualZoom = null;
  fitSheets();
}

// Scale each sheet to fit the pane width: wrapper is exactly the scaled size,
// inner sheet is zoomed to match. CSS zoom (not transform: scale) is used so
// the browser re-lays-out and re-rasterizes text at the effective size —
// glyphs stay crisp in the preview instead of being resampled from a
// full-size bitmap. Uses the sheet's actual rendered height (not a fixed
// 1056) so tall sheets (big sales grids, portfolio cover) aren't clipped.
export function fitSheets() {
  const s = getZoom();
  document.querySelectorAll('#report-root .sheet-scale').forEach((w) => {
    const sh = w.firstElementChild;
    if (!sh) return;
    // Reset zoom before measuring so scrollHeight is the natural height.
    sh.style.zoom = '';
    const naturalH = sh.scrollHeight || SHEET_H;
    w.style.width = `${SHEET_W * s}px`;
    w.style.height = `${naturalH * s}px`;
    sh.style.width = `${SHEET_W}px`;
    sh.style.zoom = `${s}`;
  });
  fitSalesGrid();
  const pct = document.querySelector('.staging-toolbar .zoom-pct');
  if (pct) pct.textContent = `${Math.round(s * 100)}%`;
}

// The sales comparison sheet is pinned to one letter page, so its grid has to
// fit whatever the body has left after the heading, the correlated-value bar,
// the conclusion paragraph and the remarks. Binary-search the fit factor --sf
// (the CSS multiplies every grid metric by it) for the largest value that does
// fit. Measured at the sheet's natural 816px width, which is exactly 8.5in at
// 96dpi, so the same factor holds when the sheet prints. The 0.97 target keeps
// a hair of slack for the print pass, which lays out in the static Segoe UI
// face rather than the variable one the preview uses.
//
// The search has a hard minimum rather than an arbitrary floor: the sheet clips
// (overflow: hidden) rather than spill, so stopping the shrink early would
// silently drop the last rows of the grid. An appraisal report cannot lose
// comparables to fit a page — if a set is that large it needs capping in the
// form, not clipping here.
const SF_MIN = 0.6;
function fitSalesGrid() {
  const sheet = document.querySelector('#report-root .sheet-sales');
  if (!sheet) return;
  const wrap = sheet.querySelector('.sales-grid-wrap');
  const table = wrap && wrap.querySelector('.sales-grid');
  if (!wrap || !table) return;
  // The wrap is the only flex item allowed to shrink (min-height: 0), so its
  // laid-out height IS the space the grid has. Compare that against the grid's
  // natural height — measured with the stretch-to-fill rule lifted, since
  // height:100% would mask the very overflow being looked for.
  table.style.height = 'auto';
  const fits = () => table.offsetHeight <= wrap.clientHeight * 0.97;
  const set = (v) => sheet.style.setProperty('--sf', v.toFixed(3));
  if (!fits()) {
    // Shrinking the grid also shrinks the chrome above it, which hands the wrap
    // back more room, so the fit is not a simple ratio — search it. The loop runs
    // a fixed number of times rather than stopping when lo fits: halving the gap
    // from 1 down to SF_MIN takes 8 steps to resolve, and bailing out early would
    // strand the grid at whatever the first midpoint that happened to fit was.
    set(1);
    let lo = SF_MIN, hi = 1;
    for (let i = 0; i < 8; i += 1) {
      const mid = (lo + hi) / 2;
      set(mid);
      if (fits()) lo = mid; else hi = mid;
    }
    set(lo);
  }
  // Stretch the grid over whatever the body has left over: a table distributes
  // extra height across its rows, so the page reads as full instead of trailing
  // white space above the footer.
  table.style.height = table.offsetHeight <= wrap.clientHeight ? '100%' : 'auto';
}

// Scroll the preview pane to the given form-tab section (cover / subject /
// sales / income / cost / reconciliation). Used so selecting a tab in the
// left pane jumps the preview to the matching page. Income and reconciliation
// share one page, so prefer an in-page data-anchor (scrolls to that section
// of the page); fall back to the sheet-level data-section tag (word match —
// the shared sheet is tagged "income reconciliation"). The Cost tab is hidden
// unless the cost approach is enabled, so its target only needs to resolve
// when cost data exists.
export function scrollToSection(sectionId) {
  const root = document.getElementById('report-root');
  if (!root) return;
  const target = root.querySelector(`[data-anchor="${sectionId}"]`)
    || root.querySelector(`.sheet-scale[data-section~="${sectionId}"]`);
  if (!target) return;
  const top = target.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
  root.scrollTo({ top, behavior: 'smooth' });
}

// --- PDF ---------------------------------------------------------------------
// PDF export is handled by the browser: the top-bar "Print" button calls
// window.print(), and the @media print rules in app.css lay the sheets out at
// exact 8.5×11 with one sheet per page. This gives vector text, small files,
// and zero client-side dependencies (jsPDF/html2canvas were removed).
//
// Image size is NOT worth optimizing here. Chromium dedupes identical image
// XObjects across the whole document, so a photo shown in both the sales grid
// and a comp detail sheet is stored once however many pages reference it, and
// each distinct image is already close to the resolution its largest box needs.
// Measured: downscaling the sales-grid thumbnails shrank embedded image data by
// 2 MB but grew the file (4.60 -> 4.65 MB), because the shared 1525x900 object
// stayed resident for the one page that still needed it.

