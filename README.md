# Appraisal Workbench

A self-hosted web application for preparing and managing commercial real estate appraisals for Riverside County. A county assessor's office runs it on its own server: load county parcel data, work the transfer/appeal queues, build multi-parcel appraisals across the three valuation approaches, and export print-ready reports.

**Status:** work in progress — a current build shared for review, not a production release.

This document is the single source of truth for the application: setup, architecture, the data contracts that must stay in sync, the API surface, and the change protocol. (It consolidates the former `README.md` and `APP_BLUEPRINT.md`.)

---

## Quick start

**Requires:** the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0). Node.js is optional (only for the client-side tooling).

1. Clone the repository.
2. Run `start.bat` (Windows) or `dotnet run --project AppraisalWeb.csproj`.
3. Open http://127.0.0.1:5000.

First run creates `data/appraisal.db` (SQLite). All appraisal data is local — the database and the county source files are not in the repo.

Client-side tooling (optional):

```
npm install
npm test        # node --test over test/ (calculations, formatters, data contract)
npm run lint    # ESLint
```

The server binds to loopback only (`127.0.0.1:5000`) and has no authentication — the trust boundary is the machine.

---

## Architecture

| Layer | Technology | Location |
|---|---|---|
| Web host | ASP.NET Core minimal API, Kestrel, loopback-only | `Program.cs` |
| Persistence | SQLite (`Microsoft.Data.Sqlite`), JSON-document rows | `data/appraisal.db` |
| Domain models | Typed C# POCOs with explicit `[JsonPropertyName]` | `Models/*.cs` |
| Frontend | Vanilla ES-module JS (no framework, no build step) | `wwwroot/js/{core,form,report,main,mapimg,attachments}.js` |
| Styling | Single hand-maintained, token-driven stylesheet | `wwwroot/css/app.css` |
| Parcel map | Leaflet (vendored): interactive PIN-page parcel map + client-side canvas composites | `wwwroot/js/mapimg.js` |
| Report export | Browser print (`window.print()`) — no PDF library | `wwwroot/js/report.js` |
| County source data | JSON parcel index (APN → record + geometry) | `input/master_parcel_list.json` |
| Data pipeline | Python / Node scripts (county CSVs + GIS geometry) | `storage/` |

The C# backend is the core of the app: HTTP routing, county-data parsing/validation, the Rule 2 transfer-screening batch, and all server-side persistence. The JavaScript/CSS layer is the presentation (the assessor's UI and client-side report rendering).

### Process model

- One process serves both the API and the static frontend (`UseStaticFiles` + `MapFallbackToFile("index.html")`).
- Static assets are served with `Cache-Control: no-store`. This is a local tool and heuristic caching has previously masked fixes — **do not add caching headers.**
- The app binds to loopback only. There is no authentication; the trust boundary is the machine.

### Data flow (write path)

```
form input → state.data (JS) → scheduleAutosave() → IndexedDB (local crash recovery ONLY)
           → "Save as WIP" / "Finalize" → POST/PUT /api/appraisals[/finalize]
           → AppraisalData.Normalize() → SQLite `data` blob + denormalized summary columns
```

**Critical invariant:** editing a form never writes to the server. The server row is created only by an explicit save. IndexedDB is refresh/crash recovery, not a copy.

**Both server-write buttons prompt first.** **Save as WIP** (`onSaveWip`) and **Finalize** (`onFinalize`) each open the in-page `confirmDialog` (`main.js`) and return without writing if it is cancelled or Escape is pressed. Native `confirm()` is unusable here — this browser auto-cancels it, which previously made the button look like it did nothing. **Save as WIP** looks the existing WIP up *before* asking (`findExistingWip`), because there is exactly one WIP per APN + effective date: when one already exists the dialog says so and offers a danger-styled **Replace** rather than a plain **Save**, so the appraiser knows a second save overwrites the server copy instead of adding a row. `state.id` is only adopted after confirmation.

### Resuming from a "Save to PC" file

**⬇ Save to PC** (`exportWip`, `core.js`) downloads the whole appraisal as `{ app: "rivco-appraisal", version, exportedAt, data }`, where `data` is the `portfolioPayload()` — every parcel, the active index and the view mode. **⬆ Load WIP** is the way back in: `parseWipExport` (`core.js`) reverses the envelope and `onWipFile` (`main.js`) applies it through the same `applyPortfolio(normalizePortfolio(...))` path the server load uses, then `commitNewAppraisal` opens it in the report builder. The button appears both in the staging toolbar and on the landing page beside **View all →**, sharing one lazily-created hidden file input on `<body>` so it survives view re-renders.

Two consequences worth knowing. The imported appraisal is a **copy** — `state.id` is cleared, because `portfolioPayload()` carries no server row — so the next **Save as WIP** adopts or creates the WIP for that APN rather than overwriting an unrelated row. And photos travel as **references, not bytes**: the export flushes pending uploads to the parcel page first, so an imported document resolves them through `/api/parcel-photos/{apn}/{file}` exactly like a server-loaded WIP and they render in the preview. A ref that is still pending (a `map` photo, or an upload that failed) keeps its `dataUrl` and round-trips as base64.

---

## Repository layout

| Path | Purpose |
|---|---|
| `AppraisalWeb.csproj` | .NET 10 web project (excludes `storage/`, `output/` from the build) |
| `Program.cs` | Backend entry point: minimal API routes + SQLite document store + parcel index |
| `Rule2.cs` | Rule 2 (Full Cash Value) transfer-screening batch + its API routes (`RivCo.Rule2`) |
| `Costar.cs` | CoStar comp-export upload endpoint (`/api/costar/parse`) — parses server-side with `Rule2.ReadFile`, so the browser needs no spreadsheet library |
| `Models/` | Typed C# data structures (`RivCo.Models`) — Property, Appraisal, Comp, Tenant |
| `start.bat` | Launcher (`dotnet run` + open browser) |
| `wwwroot/index.html` | SPA shell (boot-error boundary + module entry) |
| `wwwroot/css/app.css` | Single custom stylesheet — design system via CSS custom properties |
| `wwwroot/js/core.js` | Calculations, data model (`createEmptyParcel`), API client, state, multi-parcel workspace |
| `wwwroot/js/main.js` | Top bar, list view, multi-parcel tabs, split-pane workspace, PIN page, work queues |
| `wwwroot/js/form.js` | 8-tab appraisal form + comp repository + attachments tab |
| `wwwroot/js/report.js` | Print-ready report sheets + browser-print export |
| `wwwroot/js/attachments.js` | Supporting PDF attachments: pdf.js page rasterization (cached), server flush on save, reorder / rename / view |
| `wwwroot/js/mapimg.js` | Interactive Leaflet parcel map (PIN page) + canvas packet composites (parcel + comparable sales) + great-circle distance-from-subject math |
| `wwwroot/lib/leaflet/` | Vendored Leaflet |
| `wwwroot/lib/pdfjs/` | Vendored pdf.js (ESM) — rasterizes attachment PDF pages into report sheets |
| `wwwroot/img/` | County seal assets |
| `test/` | `core.test.js`, `contract.test.js`, `mapimg.test.js`, `costar.test.js` (`node --test`), `render-check.mjs` |
| `data/appraisal.db` | SQLite database (created at first run; not in repo) |
| `input/` | County source files (parcel index, transfer lists, work-queue files) |
| `output/` | Derived transfer files for the Rule 2 batch |
| `storage/` | Data-prep pipeline (scripts + caches) — excluded from the build |

---

## Data model & round-trip contract

All JSON crossing the C# ↔ JS boundary is governed by `AppraisalJson.Options` (`Models/AppraisalJson.cs`): camelCase naming, case-insensitive read, compact output, nulls omitted.

### Losslessness rules (normative)

1. **Every C# property carries an explicit `[JsonPropertyName]` matching the JS field name exactly.** The camelCase policy is a fallback, never the source of truth.
2. **The C# models must mirror the JS `createEmptyParcel` defaults field-for-field.** `System.Text.Json` silently drops any JSON member with no matching C# property (`UnmappedMemberHandling.Skip` is the default), so a field that exists in the browser but not in the C# model is **silently lost on every save**. When you add a field to `createEmptyParcel`, add it to the matching `Models/*.cs` class in the same change. (This is exactly how `property.taxYear` / `property.stipulationDate` were being dropped before they were added to `PropertyInfo`.)
3. A document serialized by C# and re-parsed by JS (and vice versa) must be deep-equal after `normalizeParcel` / `AppraisalData.Normalize`.
4. Dates are **ISO-8601 calendar strings** (`yyyy-MM-dd`), never epoch numbers or `DateTime` objects.
5. The finalize content-hash hashes the **raw request node**, not the normalized model — rows archived before model refactors keep deduplicating. Do not "fix" this by hashing the normalized form.
6. Nullable strings are omitted from JSON when null (`DefaultIgnoreCondition = WhenWritingNull`): `PhotoRef.File`, `Attachment.DataUrl` (set only while `source: "pending"`), and `Attachment.File` (set only once `source: "server"`).

### Root document — `AppraisalData`

One appraisal = one row in `appraisals` = one JSON document with exactly these nine top-level sections:

| JSON key | C# type | Notes |
|---|---|---|
| `property` | `PropertyInfo` | Subject ID + case metadata (APN, address, dates, appraiser, case type, `taxYear`, `stipulationDate`, photos) |
| `land` | `LandInfo` | Site characteristics + land value |
| `improvements` | `ImprovementsInfo` | `primary` + `outbuildings[]` |
| `cost` | `CostApproach` | Depreciation schedule |
| `income` | `IncomeApproach` | Rent / losses / cap rate |
| `sales` | `SalesApproach` | Method + `comparables[]` + appraiser overrides: `subjectFinalValue` ($/SF, grid FINAL row) and `finalValue` (total $, left-pane Sales-tab field; takes precedence when > 0) |
| `reconciliation` | `Reconciliation` | Weights + final value |
| `cover` | `CoverInfo` | Case-type-specific cover fields (transfer / appeal / stipulation) + `valueCategories` |
| `attachments` | `List<Attachment>` | Supporting PDF exhibits (cap-rate / lease-rate comps); each page appended to the end of the report |

`AppraisalData.CreateEmpty(apn)` (C#) and `createEmptyParcel(apn)` (JS, `core.js`) are the single source of truth for defaults and must stay in lockstep. When a default changes, change both in the same commit and re-run the round-trip check (§Verification).

### Comparable sale (`ComparableSale`)

Per-comp fields: parcel (APN), address, city, sale date, price, age, year built, quality, condition, land/building area, clear height, zoning, property type, 12 adjustment values (`adjBuildingSize` … `adjConditionOfSale`), `selected`, `isArmsLength`, `photos: PhotoRef[]`. The sales grid prefers a comp's stored year built and otherwise derives it from age (current year − age), mirroring `report.js salesSheet`. Derived (never serialized): `TotalAdjustments` = sum of the 12 `adj*` fields; `IndicatedValue` = `price + TotalAdjustments`.

### Comp repository record (`CompRecord`)

A permanent sale comp — the snapshot of a finalized appraisal's subject (or a Rule 2 transfer row). Three sources, never cross-written:

| Store | Written by | Mutability |
|---|---|---|
| `permanent_comps` | `/api/finalize` (finalized appraisals) | immutable |
| `transfer_comps` | Rule 2 batch only | read-only (no delete endpoint) |
| local CSV comps | browser localStorage | machine-local |

The **CoStar import** (Sales tab → "CoStar Comp") writes into the same machine-local store: an uploaded CoStar spreadsheet export is parsed server-side (`/api/costar/parse` → `Rule2.ReadFile`, so `.xlsx` and `.csv` both work and no spreadsheet library ships to the browser), mapped onto comp fields in `core.js parseCostarRows`, then matched against the county parcel index by APN (falling back to an address search). The review dialog shows both sources side by side per field and lets the appraiser pick a winner — per field, or wholesale with "Use all CoStar" / "Use all County". A disagreement between two populated values is a conflict; a blank CoStar value is a gap, not a conflict. Confirmed comps are added to the sales grid **and** mirrored into the local store (deduped on APN + sale date).

Two review rows are marked **CoStar only** — `Age` and `Clear Height`. The county's building details carry neither (its 18 labels are Building Type, Year Built, Cond, Quality, Stories, Framing, Actual Area sqft and friends), so there is nothing to choose between: the row is drawn for confirmation with no source radio, and `resolveCostarSources` skips it so a wholesale "Use all County" cannot blank it. Clear height matters most on industrial comps, where it is the characteristic an appraiser actually adjusts on.

The repository table (`form.js COLS`) is `table-layout: fixed` with every column's width set to its **measured** floor — the widest of its header and its cell content plus padding, taken with a `Range` over the live cells rather than estimated. Three constraints are easy to get wrong and cost a rebuild to rediscover: the subject row is `font-weight: 600`, and bold `MM/DD/YYYY` is wider than any candidate row's date, so the Date column's floor is set by the subject row; cell padding is `3px 4px`, so a column's floor is its content plus **8px**, not 10; and the left pane is `zoom: 1.2` (`app.css`), which shrinks the width available to the table, so under a fixed layout the one column with no width — Address — is starved to **0px** unless the table's `min-width` reserves room for it.

The table recovers the pane's full width with `zoom: 0.8333` (= 1 / 1.2) on `.repo-results`, which cancels the parent's zoom for that box alone: `clientWidth` goes 579 → 695px at an identical *rendered* size. That headroom is what keeps the table off a horizontal scrollbar down to a 1366px laptop window. Two further trims paid for the Address column: **City is folded into Address** (it was the widest column and its information is already in the street address), and the sort glyph is hidden except on the hovered and sorted columns — nine `↕` markers were both width and noise. Only Address ellipsizes now, which is inherent for free-text street addresses and is covered by its `title` tooltip.

Selection is keyed on `compKey(parcel, saleDate)` (`core.js`), not on APN alone: the repository can hold two sales of the same parcel, and keying on APN pinned both and made Remove delete both. The same key is what the local-comp store dedupes on, so the codebase has one convention. The pinned block's actions cell is deliberately tight — a bare comp number between the ▲▼ reorder buttons and a `×` for Remove — because that cell is the whole reason the table needed to fit.

The pinned `<tbody>` (subject row + selected comps) is in normal flow above the unselected comps, not `position: sticky` — sticky laid the pinned band *over* the candidates instead of above them.

The **editable** sales grid on the Sales tab (`buildSalesGrid`) mirrors `report.js salesSheet`'s cell text through one helper, `gridInputValue`, so the grid and the PDF read the same string: price via `fmtCurrency`, building area via `fmtNumber`, APN dashed via `formatApn`, address and city via `titleCase` / `normalizeCity`. Capitalizing on the way in means an edit stores the capitalized form, which is safe because the report title-cases on render regardless of the stored case. The APN is the one field that reverses the transform — the cell shows `119-301-030` but stores the bare digits, so the value stays comparable with the parcel index and the other comp stores.

Text cells are `<textarea>` with `field-sizing: content` (Chromium 123+), not `<input>`. An input cannot wrap, so a street address or a property type longer than the column simply clipped; the textarea sizes itself to its text, wraps, and grows the row, matching the read-only cells' own `white-space: normal` behaviour. The date input keeps the grid's 14px like every other field; its calendar indicator is hidden, because it reserves a fixed slot at every size it is drawn, and `editCell` re-opens the picker on click via `showPicker()` so the calendar is still one click away.

Both grids show dates as `mm/dd/yyyy` (`fmtDateMDY`), not the prose `fmtDate` used elsewhere in the report. A column of dates read down a page wants a form that is narrower and sortable at a glance; the prose form also wrapped in the comp columns.

The editable grid needed measurement to make its APN fit. `.form-root` carries `zoom: 1.2`, which leaves the grid a **604px** layout box; the bold subject APN needs ~101px per data column and the widest row label (`Unadjusted Price / SF`) ~152, so five columns plus the label is ~656px and the APN wrapped in every column. No amount of padding or font-size tuning closes a 52px gap, so `.sales-grid-wrap.sg-edit` neutralizes the pane's zoom with `zoom: 0.8333` (= 1/1.2), the same trick `.repo-results` uses. That hands the table the full 724px at an identical rendered width, and the Description column drops from 172px to 160px to leave ~113px per data column. The cost is recorded in the CSS: the grid's text renders at the nominal 14px instead of an effective 16.8px.

The PDF sheet's Description column is 136px rather than the shared 172px. Narrowing it is free — `--sf` stays 0.866 and the table height stays 732px all the way down to 132px, because nothing in that grid wraps at any of those widths — and it hands ~7px to every data column. It does **not** buy thumbnail size, which is a common assumption worth pinning down: thumbnail dimensions are multiplied by `--sf`, the factor `fitSalesGrid()` binary-searches for *vertical* fit, so they are insensitive to column width. Measured, a 76px thumbnail costs `--sf` 0.866 → 0.842 and body text 11.3px → 10.9px; 88px costs 0.823 and 10.7px. Every pixel of thumbnail comes out of the printed body text, so the constants stay put.

The Final Sales Approach Value is a **linked pair**, not two independent fields. The appraiser has whichever one they worked out — a total $ or a rate — so both are offered side by side and `linkSalesValue(which, value, area)` (`core.js`) derives the other from `salesBasisArea(data)`: building area for improved property, site area for vacant land. Clearing either field clears both, which is how the value is handed back to the computed correlated rate. All three entry points write the same pair — the total field, the rate field, and the sales grid's FINAL-row Subject cell — so they cannot drift. The derived total is painted with two decimals (`968,094.90`) because a rate × area product carries cents; a total typed directly is left as typed.

All three approaches state their indicated value in **round thousands**, and each calculator returns two figures: the rounded one every downstream consumer carries, and an `exact*` sibling that keeps the unrounded product. `computeSales` → `valueBySales` / `exactValueBySales` (rate × area), `computeCost` → `valueByCost` / `exactValueByCost`, `computeIncome` → `valueByIncome` / `exactValueByIncome` (NOI ÷ cap rate). Rounding happens **at the source**, so the reconciliation table, the appeal's approach summary, and the portfolio rollup pick it up without any display site being patched. Note this is *nearest*-rounding via `roundTo1000`, not the `floorTo1000` ROUNDDOWN the assessor packet uses for the income approach's conclusion — the two conventions are deliberately different and the comments at `core.js` say which is which.

The sales grid's **adjustments** follow a third convention and are untouched by any of the above: whole percents, rounded *toward zero* (`roundTowardZero`, `Math.trunc`) so a 0.5%/yr odd-year gap loses its half identically in both directions. Toward zero rather than down matters because the 5% materiality gate runs *after* the rounding — `Math.floor` turned a raw −4.5% into a −5% that crossed the gate and got suggested, while the symmetric +4.5% was suppressed. Truncating keeps the gate looking at the honest magnitude, so a gap is suggested or suppressed the same way whichever direction the comp falls.

The exact figure survives because each approach sheet shows it over the rounded one, so nothing is quietly lost. The sales sheet drops the exact line when the two agree; the cost and income bars always show both, because **their schedules are additive** — a bottom line that does not equal the sum of the lines above it reads as an arithmetic error. The cost bar renders both sides in whole dollars (`$150,500 (rounded: $151,000)`) since every line it summarizes is rendered that way and cents would be invented; the income bar uses `fmtCurrencyExact` because a cap rate like 5.5% genuinely produces them. Measured fit: the income value bar is 226px of text in a 242px cell and unclipped, and the cost sheet has 672px of slack below its last row at a 989px sheet height, so neither bar threatens the one-letter-page rule.

Measured cost of the second line: the bar grows 28px → 40px and the grid wrap shrinks 740px → 728px, while `--sf` holds at 0.850 and body text stays 11.05px — the grid had the slack to absorb it, and the sheet still spills nothing past its clip.

The sales sheet's **prose is exempt from `--sf`**. That factor exists to fit the *grid* to the page, and the prose below it was inheriting it on top of bases already trimmed for density — at a typical `--sf` of 0.82 the conclusion rendered at 9.4px and the remarks at 8.2px, both smaller than the 10.6px table text they sit under. Only the five `font-size` declarations are unscaled; the padding and margins stay on `--sf` so the boxes self-tighten as the grid claims space (unscaling those too costs the grid 12% instead of 3.7%). The sizes are a **ceiling, not a starting point**: with a remarks block present the conclusion holds 4 lines at 11.5px and breaks to 5 at 12px, and that extra line pushes the grid's printed height past its `overflow: hidden` wrap — the wrap clips rather than spills, so a fifth line silently costs the last comparable's bottom edge in the PDF. 11.5px/11px measures a −1.5px clip with all 33 rows intact; 12px and up clip ~10-15px. The grid pays 10.65 → 10.4px, and only when remarks are present.

The header map in `core.js COSTAR_FIELD_MAP` is keyed to CoStar's export column picker: `Parcel Number 1 (Min)`, `Property Address`, `Property City`, `Property Type`, `Building SF`, `Sale Price`, `Sale Date`, `Year Built`, `Land Area AC`, `Land Area SF`, `Zoning`, `Age`, `Clear Height`. An acres column beats a square-feet one for land. Five columns CoStar offers have no home in the comp model — `Property State`, `Price Per SF`, `Actual Cap Rate`, `Property Name`, `Number of Units` — and are listed in `COSTAR_IGNORED_HEADERS` so they are recognized but discarded rather than reported as unrecognized on every import.

### Photo references (`PhotoRef`)

`{ source: "gis" | "upload" | "map" | "none", file?: string, dataUrl?: string }`. Photos are references, never base64 blobs. Resolution (JS `resolvePhotoUrl`): `gis` → `gis:{apn}` marker, composited in the browser by `mapimg.js` (parcel geometry + Esri imagery); `upload` → `/api/parcel-photos/{apn}/{file}`; `none`/absent → no image. Uploaded photos live under `storage/parcel_photos/{apn}/`, and `POST /api/parcel-photos/{apn}` SHA-256 hashes each file against the APN's existing photos before writing: a repeat upload is not stored twice but reported back as the file it already matches (`{ saved, skipped: [{ original, existing }] }`), which is what keeps the parcel page from showing the same photo several times. Re-finalizing is covered by the same rule — a pending photo whose upload duplicates an existing one resolves to that file rather than failing the finalize.

Each comp's photos panel offers **📋 Clipboard**, **📤 Upload**, **🗂 Parcel Photos**, **📍 Add Parcel Map**, **🌐 Add Google Map**. The third (`parcelPhotosBtn` / `openParcelPhotoPicker`, `form.js`) lists what is already saved to the comp's APN via `GET /api/parcel-photos/{apn}` and adds a **reference** to the chosen file — `{ source: "upload", file }` with no `dataUrl`. That matters: `flushPendingPhotos` (`main.js`) only uploads refs that carry a `dataUrl`, so a reused photo is never re-uploaded or duplicated on finalize. Files already in the comp are greyed out and disabled, so the same photo cannot be added twice.

`flushPendingPhotos` (`main.js`) runs on **all three** save paths — Finalize, **Save as WIP** (`onSaveWip`), and **⬇ Save to PC** (`onExportWip`) — not just finalize. A WIP row with base64 data URLs embedded would bloat the DB and the photos would never reach the parcel page, so the WIP path aborts on upload failure exactly as finalize does (the photos stay pending and can be retried). The export path differs in one respect: a failed upload is reported but does **not** block the download, because the JSON is lossless either way — it carries the base64 while the photos are still pending.

A `map` photo is a Google Static Map captured from the parcel's address + city. It is **not** uploaded — the image is re-derivable, so `staticMapUrl(addr, city)` (`core.js`) builds the `/api/staticmap` proxy URL from the address and that same builder is the fallback whenever the ref has no embedded `dataUrl` (refs saved before data URLs were persisted). `googleMapBtn` uses the same builder, so the fetch and the render can't drift.

### Printed image size

The report is produced by `window.print()` and the browser's own print-to-PDF, so image weight is decided entirely by how each `<img>` reaches the page. Two things follow, both measured rather than assumed:

- **Chromium dedupes identical image XObjects across the whole document.** A photo shown on three pages is stored once, so shrinking a thumbnail that is already shared frees nothing — an earlier attempt to downscale the sales-grid thumbnails *grew* the file (4.60 → 4.65 MB) because the shared full-size object stayed resident for the one page that still needed it.
- **Encoding matters more than resolution.** A PNG `<img>` is embedded as FlateDecode raw RGB (~3 bytes/pixel), but a JPEG data URL passes straight through as DCTDecode. `mapimg.js` therefore emits its composites as JPEG (`COMPOSITE_MIME` / `COMPOSITE_QUALITY`, 0.9) instead of PNG. Measured on a full report: **4.60 MB → 2.81 MB**, with the packet map's pins, glyph halos and labels verified unchanged by eye. Because the canvas is painted with an opaque fill first, a tile that fails to fetch shows as white rather than black.

The remaining weight is user-pasted photos, which enter as PNG data URLs through `readPendingPhoto` (`form.js`) and are stored as-is.

### Supporting attachments (`Attachment`)

Per-parcel supporting PDFs (CoStar cap-rate / lease-rate comp lists, broker packets). `attachments: Attachment[]`; each entry is `{ id, name, source, dataUrl?, file?, createdAt }`:

| Field | Type | Notes |
|---|---|---|
| `id` | string | Stable client-side id (`att-{ts}-{seq}`) — the reorder / delete key |
| `name` | string | Display name (`.pdf` stripped), shown in the tab and the report caption |
| `source` | `"pending"` \| `"server"` | Lifecycle state |
| `dataUrl` | string? | Base64 data URL of the **whole** PDF — only while `source: "pending"` (omitted otherwise) |
| `file` | string? | Uploaded file name under `storage/attachments/{apn}/` — only once `source: "server"` (omitted otherwise) |
| `createdAt` | string | ISO-8601 `yyyy-MM-dd` |

The whole PDF is stored as a single `dataUrl` (not per-page); pages are rasterized on demand by pdf.js (`wwwroot/js/attachments.js`, vendored at `wwwroot/lib/pdfjs/`) and cached per attachment id. The lifecycle mirrors `PhotoRef`: while `pending` the PDF lives client-side only (`state.data` + IndexedDB); an explicit **Save-as-WIP** or **Finalize** runs `flushPendingAttachments` (`main.js`), which uploads each pending PDF via `POST /api/attachments/{apn}` and flips the ref to `{ source: "server", file }` (deleting `dataUrl`). Any upload failure aborts the save so nothing is lost. `report.js` appends one full 8.5×11″ sheet per page at the **end** of the report, in list order. The APN keys the server folder exactly like the photo endpoints (it must be all digits; folder `storage/attachments/{apn}/`).

### Tenant config (`TenantConfig`)

County branding: `county`, `countyName`, `officeName`, `sealUrl` — single row `id = 'config'` in the `tenant` table.

### Normalization semantics

`AppraisalData.Normalize(doc)` (C#) and `normalizeParcel(parcel)` (JS) are equivalent and run on **every read** (GET `/api/appraisals/{id}`, workspace restore, WIP import):

1. Missing top-level section → replaced by the `CreateEmpty` default for that section.
2. `improvements` and `sales` merge field-by-field (their sub-objects/arrays are individually defaulted).
3. `cover.valueCategories` merges row-by-row by index; extra provided rows beyond the 6 defaults are appended.
4. Normalization is idempotent: `Normalize(Normalize(x)) == Normalize(x)`.

---

## API surface

All routes are registered in `Program.cs` except the Rule 2 / transfer-comp / work-queue routes, which are registered by `Rule2.Map()` (`Rule2.cs`).

| Route | Purpose |
|---|---|
| `GET /api/appraisals` | List appraisals (denormalized summary columns) |
| `GET /api/appraisals/{id}` | Fetch one (normalized) |
| `POST /api/appraisals` | Create a WIP appraisal |
| `PUT /api/appraisals/{id}` | Update a WIP appraisal |
| `DELETE /api/appraisals/{id}` | Delete a WIP appraisal |
| `POST /api/finalize` | Finalize → immutable snapshot + permanent comp (SHA-256 dedup on the raw node) |
| `GET /api/permanent-comps` | Permanent comp repository |
| `GET /api/transfer-comps` | Rule 2 transfer comps (read-only store) |
| `GET /api/transfer-comps/search?q=` | Search transfer comps (backs the top-bar APN search) |
| `POST /api/costar/parse` | Upload a CoStar comp export (`.xlsx` / `.csv`) — multipart; returns `{ name, rows }` with cell values verbatim. The header → comp-field mapping lives in `core.js parseCostarRows` so it can be tuned without a rebuild |
| `GET /api/tenant` · `PUT /api/tenant` | County branding config |
| `GET /api/parcel-data/{apn}` | Parcel record + geometry from the county index |
| `GET /api/parcel-search?q=` | APN/address search (appraisals + parcel index) |
| `GET /api/parcel-photos/{apn}` · `POST` | List / upload photos per APN |
| `GET /api/parcel-photos/{apn}/{name}` · `DELETE` | Fetch / delete one photo |
| `GET /api/attachments/{apn}` | List supporting PDFs per APN (`storage/attachments/{apn}/`, `.tmp` excluded, ordered by mtime) |
| `POST /api/attachments/{apn}` | Upload supporting PDF(s) — multipart, PDF-only (extension forced `.pdf`); returns `{ saved: [names] }` |
| `GET /api/attachments/{apn}/{name}` · `DELETE` | Fetch / delete one attachment (path-traversal guarded) |
| `GET /api/staticmap` | Google Static Maps proxy — the API key stays server-side (`GOOGLE_MAPS_API_KEY` env var, falling back to `GoogleMaps:ApiKey` in `appsettings.json`); query params are whitelisted (`center`, `zoom`, `size`, `scale`, `maptype`, `markers`, `format`) |
| `GET /api/rule2/status` | Rule 2 input files in `output/` + last run + comp count |
| `POST /api/rule2/run` | Run the Rule 2 screen against the latest `output/` transfer file |
| `GET /api/rule2/summary` | Latest run summary + bucket counts |
| `GET /api/rule2/buckets/{bucket}` | Bucket rows (with completion status) |
| `GET /api/rule2/bucket-rows/{bucket}` | Bucket rows (CSV export) |
| `GET /api/workqueue/{type}` | Work-queue rows: `transfers` → `transfers_to_be_worked*`, `appeals` → `appeals_to_be_done*` (latest `.xlsx`/`.csv` by mtime; empty result if no file) |

SQLite tables: `appraisals`, `permanent_comps`, `transfer_comps`, `rule2_runs`, `tenant`.

---

## Rule 2 batch (`Rule2.cs`)

California Property Tax Rule 2 ("Full Cash Value") screening of commercial transfers.

- **Input:** the enriched commercial transfer CSV in `output/` (latest `.csv`/`.xlsx` by mtime), produced by the dev pipeline (`extractCommercial.cjs` + `fetchParcelSizes.cjs`). Commercial classes only (`Commercial` / `CommercialDE`).
- **Location tiers** (APN book-page-parcel; the book encodes location): 0 = same book, 1 = adjacent, 2 = 2–5 books away, 3 = distant/unparseable. Tier weights: 4 / 2 / 1 / 0.25.
- **Buckets:**
  - improved, ≥1 Tier 0/1 peer within 5% → `auto_enrolled`
  - improved, Tier 2 peer within 5% or closest Tier 0/1 peer within 15% → `borderline`
  - improved, otherwise → `below_market` / `above_market` (vs similarity-weighted peer average)
  - land, ≥2 Tier 0/1 peers within 2% → `auto_enrolled`; otherwise → `land_review`
  - no-value transfers (Consid = 0) → `no_value` (classified by `LocalRatioCd`)
- **Persistence:** the full raw commercial extract is written to `transfer_comps` (SHA-256 dedup guards intra-run dupes; the store always mirrors the latest input); each run is recorded in `rule2_runs`.
- **UI:** per-bucket "to complete" work queues; a row opens a pre-filled appraisal. `auto_enrolled` rows (and docs already completed in-app) show as completed.

---

## Work queues

`GET /api/workqueue/{type}` reads a "to be worked" file from `input/` and returns its rows as JSON:

- `transfers` → latest `transfers_to_be_worked*.xlsx/.csv`
- `appeals` → latest `appeals_to_be_done*.xlsx/.csv`

Columns whose name contains "Date" are normalized to ISO (Excel serials and `M/d/yy`); the `RivCoViewJSON` column (raw county API blob) is excluded — parcel detail is served by `/api/parcel-data/{apn}` instead. The frontend renders a filterable, sortable table (column menu, dropdown filters); clicking a row opens a new appraisal pre-filled from that row. No file → empty state; no code change needed to add one.

---

## UI architecture

- **Top bar** (`#topbar`): county seal, office name, date fields, APN search, case-type selector, headline value + actions.
- **Landing / list view**: appraisal table (APN, address, city, report date, final value) + work-queue cards (Transfer / Appeal).
- **Split-pane workspace**: multi-parcel tabs (left) · 8-tab appraisal form (center) · live report preview (right, drag-resizable). Each tab is a saved appraisal (or the current unsaved one); switching/closing a dirty tab saves it first, so no data is lost.
- **8-tab form**: Cover → Subject → Sales Comparison (grid + repository + final value + remarks) → Comps (per-comp detail forms) → Income → Reconciliation → Cost → Attachments. The Cost tab is hidden until "Include Cost Approach" is checked; the Attachments tab (upload / reorder / rename / remove supporting PDFs) is always visible. Selected comps are pinned in the repository table **in comp-number order** with a live "Comp N" badge and ▲/▼ controls that swap a comp with its neighbor (the `comparables` array order *is* the comp number, so reordering renumbers the grid columns, sub-tabs, map pins, and Locations rows together). The **sales grid** shows a thumbnail row after the Parcel # row, displaying each parcel's **first image from its respective report page** (subject = subject sheet, comps = detail sheets). The repository toolbar also carries **"CoStar Comp"**: upload a CoStar export, review each comp against the county parcel record field by field, and pick which source wins. Clicking the **Comps** tab always lands on **Comp 1** and scrolls the preview to that comp's detail sheet — `activeCompIdx` is left pointing at whatever was touched last (adding a comp jumps it to the end), and the report has no `comps` anchor, so the tab handler resets the index and scrolls to `comp-0` explicitly rather than passing the tab id to `scrollToSection`.
- **PIN page**: per-parcel characteristics, interactive Leaflet satellite map with the parcel outline, transfer/tax history, past in-app valuations.
- **Report preview**: print-ready 8.5×11" sheets (cover → subject → sales → cost → income + reconciliation), zoom + fit, `window.print()` export (no jsPDF).
- **Comp map** (report): a canvas packet composite of the subject + comps — Google Static Maps road base through the keyed `/api/staticmap` proxy, with ArcGIS street tiles as the offline fallback — carrying numbered dome pins, a north arrow, and a scale bar. (An earlier live Leaflet version of this map was removed: nothing called `initCompMap`, so the sheet had been rendering the canvas composite all along.) There is **no parcel outline**: a county-wide packet frames at a low zoom where a parcel is a few pixels across, so the badge sitting on it covers the outline completely — measured on a real render, the only pixels in the composite matching a pin color were the five badge cores. The **Locations** section below the map is a navy-header table with **one row per parcel** (Subject first, then Comparable 1..N, same order as the sales grid): a light row label, the parcel's **first image from its respective report page** (subject = subject sheet, comps = detail sheets) in a narrow leading column, then Parcel # / Address / **Distance from Subject** — each comp's great-circle distance from the subject in miles, computed from the same resolved anchors the map pins use (ring centroid, else geocoded point) and filled asynchronously (session-cached, em dash until resolved). Rows rather than the previous transposed column-per-parcel cards, because the card layout spent the sheet's width on five thumbnails and wrapped every address over two lines; a row gives the address the full remaining width on one line. The trade is that the table now grows with the comp count instead of holding one fixed card height, so **`locThumbPx()` solves the thumbnail height per render** rather than fixing it: the Map sheet is a masthead + body + footer inside a 1056px page and the map composite takes a fixed 421px, leaving a measured **427px** for the table (`_verify/locthumb-sweep.mjs`, calibrated by sweeping `--loc-thumb` to the last spill-free value rather than summing the box model, which is 6px optimistic about borders), and each row takes an equal share of what is left after the 39px header. The solver has **no floor below the budget** — an earlier 24px readability clamp outranked the budget and pushed a 16-row sheet 107px onto page 2; shrinking the photo is the correct failure mode, a second page is not. Verified spill-free through 15 rows (14 comps); below a 16px thumbnail a row is held up by its own text at a measured 25px, which is the hard ceiling. Comp locations resolve through the `/api/geocode` proxy (Google) with a **keyless ArcGIS World Geocoder fallback** (`findAddressCandidates`, CA bounding-box + match-score gated), so out-of-county / address-only comps still plot even when the Google key is referer-restricted. The **Map sheet** in the report uses the canvas packet composite instead, and solves the same stacking problem its own way: `spreadBadgePts` pushes numbered badges apart in the composite's own pixel space (minimum gap = 2.2× the badge radius) so adjacent parcels — whose poles of inaccessibility land a few pixels apart at a packet zoom — never bury one badge under the next. Every entry gets its own **ROYGBIV color keyed to its own number** (`PACKET_PIN_COLORS` in `mapimg.js`: subject = 0 = red, comp 1 = orange, comp 2 = yellow, … cycling past 6), and the badge is drawn as a **dome**: a radial gradient from a lit upper-left highlight through the pin color to a darkened lower-right limb, a dark rim, a specular dot, and a soft elliptical cast shadow offset down-right. All shadows are drawn in a first pass and all domes in a second, so one pin's cast shadow cannot darken the neighbor sitting just below it; the white glyph carries a dark halo because white-on-yellow disappears at packet size. **There is no color legend.** Each pin already carries its own number and its own hue, and the Locations table repeats that hue as a shaded `.loc-dot` swatch in each row's label — the map's key, relocated into the table instead of sitting over part of the map. Deleting the legend also deleted the whole corner-collision apparatus that existed only to place it (`badgeRects`, the four-corner `clears()` search, `northBox`/`scaleBox`), so `drawPacketChrome` is now just the north arrow and the scale bar.
- **Deep links**: `?view=list`, `?pin={apn}`, `?tab={cover|subject|sales|income|reconciliation|cost|attachments}`.

---

## Design system & print engine (`wwwroot/css/app.css`)

Single stylesheet, all theming through `:root` custom properties.

- **Palette**: slate/charcoal enterprise base (`--navy #1e293b`, `--bg #f1f5f9`), white surfaces, gold institutional accent (`--gold #b8860b`), hairline borders.
- **Premium SaaS accents**: full emerald scale (`--em-50…800`) and indigo scale (`--ind-50…700`). Emerald drives all financial metrics (top-bar total, final-value field, report-sheet `.final-value` callout, sales-grid hover/subject rows); indigo is the secondary accent (hover borders, segmented-control hovers).
- **Tokens**: radius scale (UI only — report sheets stay sharp-cornered for print), elevation, spacing, type scale, motion (`--dur 0.18s`), dual focus rings.
- **Form grid & air**: uniform CSS Grid field clusters (`.field-grid`), 34px inputs, crisp 10px/600 uppercase labels; financial aggregates bold (700–800).
- **Financial hierarchy (normative)**: the final appraised value is the single most prominent number on screen — top bar 16px/700, Reconcile tab 18px/700 emerald, report sheet 28px/800 centered in a soft emerald feature card.
- **Print/PDF engine** (`@media print`): all interactive UI stripped; inputs collapse to static text underlined by a thin rule; strict `page-break-inside: avoid` on sections/grids/signatures; `thead` repeats; exact 8.5×11" sheets, one per page, `print-color-adjust: exact`. The sales comparison sheet is print-compressed (11px grid, 44px thumbnails, compact value bar / narrative / remarks) so a worst-case ~34-row grid plus notes fits one page — the on-screen preview keeps its roomier spacing. Verified: headless `--print-to-pdf` produces one clean sheet per page. Print overrides the on-screen `'Segoe UI Variable Text'` with the static `'Segoe UI'`: Skia's PDF backend cannot subset a variable font and degrades to Type3 glyph outlines, which viewers will not select or copy and which render heavier than the real face. A static face embeds as a Type0 subset.

---

## Edge cases & invariants

- **IndexedDB** is best-effort crash recovery only: a failed put (quota, private mode) never blocks the user; the server row (WIP/Final) is the only durable copy. `indexedDB.open` never resolves in headless browsers — the landing view renders blank in headless screenshots (test-harness artifact, not a defect); use deep links for visual verification.
- **Locked output DLL:** the running dev server holds `AppraisalWeb.exe`; `dotnet build` reports MSB3026 copy failures (not compile errors). Stop the server before a clean build, or treat MSB3026 as benign.
- **Parcel-index re-read:** `input/master_parcel_list.json` is re-read on mtime change (a fresh weekly build is picked up without restarting); a bad read retains the previous in-memory copy.
- **Dedup on finalize:** `contentHash` is the fingerprint of the **`CompRecord`**, not of the source document — `CompFingerprint` canonicalizes the comp minus `saleDate` (archive timestamp) and `sourceAppraisalId` (filled from the column on read). Hashing the appraisal document instead would let every added photo or attachment insert a second archive row for the same comp. Existing rows are matched by deserializing each stored comp and comparing fingerprints, so pre-existing rows dedup without a hash-format migration.
- **Print:** `fitSheets()` writes an inline `width` on `.sheet`; the print rule must keep `!important`. A sheet that overflows 11in is clipped, never pushed to a second page — sheet boundaries in `report.js` are the control point. The on-screen preview scales sheets with CSS `zoom` (not `transform: scale`) so text re-rasterizes crisply at the effective size; the `@media print` block resets `zoom: 1 !important` so printing stays 1:1.

---

## Verification & change protocol

Run the gates in order before shipping a change:

1. **Build gate:** `dotnet build AppraisalWeb.csproj` → 0 errors (MSB3026 file-lock warnings from the running server are benign).
2. **Unit tests:** `npm test` → `node --test` over `test/core.test.js` + `test/contract.test.js` (calculations, comp ranking, formatters, data contract).
3. **Round-trip gate (data contract):** for any model change, POST a minimal `{ "property": { "apn": "TEST" } }` document, GET it back, and assert the response deep-equals `createEmptyParcel()` with the APN overridden. Then finalize a test row and assert the `CompRecord` snapshot fields. Delete the test rows afterward.
4. **Visual gate (CSS changes):** capture the form tabs + report preview via headless Edge deep links (`?tab=…`, `?view=list`) and verify no layout regressions and that print preview shows sheets only.
5. **Change protocol:** update this file in the same commit as any contract change (§Data model), token change (§Design system), or print-parameter change; run the gates in order.

---

## Data pipeline (`storage/`)

Offline scripts that turn county exports into the files the app reads. Excluded from the web build.

| Script | Role |
|---|---|
| `build_master_json.py` | Weekly pipeline: `base` phase streams the five SpatialEst CSVs in `input/spatialest/` → `input/master_parcel_list_no_geo.json`; `geo` phase fetches parcel geometry (resumable, cached in `storage/build/geometry.json`) and assembles `input/master_parcel_list.json` (PIN → record + GeoJSON). The app re-reads the final JSON on mtime change. |
| `build_input_files.py` | Builds the three canonical input CSVs (master list, prior-year transfers, transfers to be worked). |
| `convert_input.py` | Converts a county export (`input/2025_2026_completed_transfers.xlsx`) → `output/completed_transfers_2025_2026.csv` (the Rule 2 run input). |
| `extractCommercial.cjs` + `fetchParcelSizes.cjs` | Dev pipeline that produces the enriched `output/commercial_transfers.csv` (Rule 2 batch input). |
| `fetchParcelData.cjs`, `addSubjectFields.cjs`, `filter_pi_ct.cjs` | One-off enrichment / filtering helpers. |

---

## Roadmap

- Validation layer over the appraisal/comp model (a JS pass mirroring the reference app's Zod schemas)
- Theme system (dark mode via `:root` variable overrides + theme picker)
- Image compression for uploaded photos (resize; the SHA-256 dedup half is done)