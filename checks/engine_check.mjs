import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';

const enginePath = fileURLToPath(new URL('../src/engine.js', import.meta.url));
vm.runInThisContext(readFileSync(enginePath, 'utf8'), { filename: enginePath });
const E = globalThis.ProcurementEngine;
const original = process.argv[2] || '/workspace/scratch/ed31798f67d4/upload/UI-ADOXAA-038R.나라장터쇼핑몰 납품요구 물품 내역{1.전체기간}.csv';

// Verify the deployed arithmetic against the actual source, including brands,
// canceled rows, full-period candidate status and purchase-order counts.
const parsed = E.parseText(readFileSync(original).toString('utf16le'));
const analysis = E.analyze(E.normalize(parsed.rawRows), parsed.metadata);
const view = E.buildView(analysis, {});
assert.equal(parsed.metadata.queryStart, '2026-01-01');
assert.equal(parsed.metadata.queryEnd, '2026-11-23');
assert.equal(parsed.metadata.exportDate, '2026-11-24');
assert.equal(parsed.rawRows[0]._line, 42);
assert.equal(parsed.rawRows.length, 283);
assert.equal(analysis.summary.targetRows, 283);
assert.equal(analysis.summary.finalRows, 267);
assert.equal(analysis.summary.zeroFinalRows, 12);
assert.equal(analysis.summary.activeRows, 255);
assert.equal(analysis.summary.finalAmount, 4554063000);
assert.equal(analysis.summary.deltaAmount, 4342541000);
assert.equal(analysis.summary.ownAmount, 536680000);
assert.equal(analysis.summary.ownOrders, 11);
assert.equal(analysis.summary.ownInstitutions, 11);
assert.equal(analysis.summary.activeOrders, 242);
assert.equal(analysis.summary.activeInstitutions, 200);
assert.equal(analysis.summary.activeSuppliers, 31);
assert.equal(analysis.summary.candidateCount, 189);
assert.equal(analysis.summary.missingInitialCount, 17);
assert.equal(analysis.summary.missingFinalCount, 0);
assert.equal(view.summary.rank, 3);
assert.equal(view.summary.brandRank, null);
assert.equal(view.rankings[0].amount, 1638675000);
assert.equal(view.rankings.reduce((n, item) => n + item.amount, 0), view.summary.amount);
assert.ok(Math.abs(view.rankings.reduce((n, item) => n + item.share, 0) - 100) < 1e-9);
assert.equal(view.monthly.reduce((n, point) => n + point.amount, 0), 4342541000);
assert.equal(view.monthly.length, 11);
assert.equal(view.monthly[0].amount, 343259000);
assert.equal(view.monthly[10].amount, 266638000);
assert.equal(view.institutions.find((org) => org.id === 'ZD00055').ownStatus, 'both');
assert.equal(E.buildView(analysis, { groupBy: 'brand' }).rankings.find((item) => item.name === '엠스톤').amount, 794373000);
assert.ok(E.buildView(analysis, { groupBy: 'brand' }).rankings.every((item) => item.isOwn === false));
assert.equal(E.buildView(analysis, { groupBy: 'brand' }).rankings.find((item) => item.name === '옵티시스').carriesBrand, true);
assert.deepEqual(E.buildView(analysis, { search: '검색어가 분모를 바꾸지 않음' }).summary, view.summary);
assert.deepEqual(new Set(analysis.summary.units), new Set(['개', '대', '식', '조', 'EA']));

// Supplier slicers restrict every displayed record while keeping the market
// denominator, ranks and reference-company comparison independent.
const optId = '1248167679', nuriId = '1348675166';
const onlyOpt = E.buildView(analysis, { supplierIds: [optId] });
assert.equal(onlyOpt.summary.amount, 536680000);
assert.equal(onlyOpt.summary.flowAmount, 536680000);
assert.equal(onlyOpt.summary.marketAmount, 4554063000);
assert.equal(onlyOpt.summary.marketSuppliers, 31);
assert.equal(onlyOpt.rankings.length, 1);
assert.equal(onlyOpt.rankings[0].rank, 3);
assert.equal(onlyOpt.rankings[0].share, 536680000 / 4554063000 * 100);
assert.equal(onlyOpt.supplierOptions.length, 31);
assert.deepEqual(Object.keys(onlyOpt.supplierOptions[0]).sort(), ['amount', 'id', 'name', 'rank']);
assert.ok(onlyOpt.activeRows.every((r) => r['업체사업자등록번호'] === optId));
assert.ok(onlyOpt.flowRows.every((r) => r['업체사업자등록번호'] === optId));
assert.ok(onlyOpt.institutions.every((g) => g.rows.every((r) => r['업체사업자등록번호'] === optId)));
assert.equal(onlyOpt.monthly.reduce((n, m) => n + m.finalAmount, 0), onlyOpt.summary.amount);
assert.equal(onlyOpt.monthly.reduce((n, m) => n + m.finalRecordCount, 0), 12);
const onlyNuri = E.buildView(analysis, { supplierIds: [nuriId] });
assert.equal(onlyNuri.summary.ownAmount, 0);
assert.equal(onlyNuri.summary.ownShare, 0);
assert.equal(onlyNuri.summary.marketOwnAmount, 536680000);
assert.equal(onlyNuri.summary.marketOwnRank, 3);
const twoSuppliers = E.buildView(analysis, { supplierIds: [nuriId, optId, optId] });
assert.equal(twoSuppliers.summary.amount, 2175355000);
assert.deepEqual(twoSuppliers.rankings.map((r) => r.rank), [1, 3]);
assert.deepEqual(twoSuppliers.summary.selectedSupplierIds, [nuriId, optId]);
const optBrand = E.buildView(analysis, { supplierIds: [optId], groupBy: 'brand' });
assert.equal(optBrand.rankings[0].rank, 4);
assert.equal(optBrand.rankings[0].isOwn, false);
assert.equal(optBrand.rankings[0].carriesBrand, true);

// Presets anchor to the file, never the machine clock. Requested empty months
// stay visible and query metadata does not prove whole-market completeness.
assert.deepEqual(E.periodRange({ queryEnd: '2026-11-24', observedEnd: '2026-11-22' }, 'recent3'), { from: '2026-09-01', to: '2026-11-24' });
assert.deepEqual(E.periodRange({ queryEnd: '2026-11-24' }, 'previous3'), { from: '2026-08-01', to: '2026-10-31' });
assert.deepEqual(E.periodRange({ queryEnd: '2026-11-24' }, 'year'), { from: '2026-01-01', to: '2026-11-24' });
assert.deepEqual(E.periodRange({}, 'all'), { from: '', to: '' });
assert.deepEqual(E.periodRange({ observedEnd: '2026-01-10' }, 'recent3'), { from: '2025-11-01', to: '2026-01-10' });
assert.throws(() => E.periodRange({}, 'recent3'), /종료일/);
const legacyRecentOpt = E.buildView(analysis, { ...E.periodRange(analysis.metadata, 'recent3'), supplierIds: [optId] });
assert.equal(legacyRecentOpt.summary.amount, 89370000);
assert.deepEqual(legacyRecentOpt.monthly.map((m) => m.month), ['2026-09', '2026-10', '2026-11']);
assert.deepEqual(legacyRecentOpt.monthly.map((m) => m.coverage), ['full', 'full', 'partial']);
assert.equal(legacyRecentOpt.monthly[2].recordCount, 0);

const base = {
  납품요구번호: 'TEST-1', 납품요구변경차수: '00', 물품순번: '1',
  수요기관코드: 'ORG-A', 수요기관: '시험 기관 A', 납품요구일자: '20260110',
  업체사업자등록번호: 'OTHER-1', 업체명: '시험 공급사', 세부품명번호: '4321159501',
  품목명: '멀티스크린컴퓨터, 시험브랜드, MODEL-1', 최종납품요구여부: 'Y',
  수요기관소재시군구: '경기도 성남시', 납품금액: 100, 납품증감금액: 100, 단위: '대'
};
const make = (patch = {}) => ({ ...base, ...patch });
const meta = { queryStart: '2026-01-01', queryEnd: '2026-02-28' };

// Snapshot dates must not move the original amount into a later month's flow.
const revised = E.analyze([
  make({ 최종납품요구여부: 'N' }),
  make({ 납품요구변경차수: '01', 납품요구일자: '20260210', 납품금액: 150, 납품증감금액: 50 })
], meta);
assert.equal(revised.summary.finalAmount, 150);
assert.equal(revised.summary.deltaAmount, 150);
assert.equal(E.buildView(revised, { from: '2026-01-01', to: '2026-01-31' }).summary.amount, 0);
assert.equal(E.buildView(revised, { from: '2026-01-01', to: '2026-01-31' }).summary.flowAmount, 100);
assert.equal(E.buildView(revised, { from: '2026-02-01', to: '2026-02-28' }).summary.flowAmount, 50);
const canceled = E.analyze([
  make({ 최종납품요구여부: 'N' }),
  make({ 납품요구변경차수: '01', 납품요구일자: '20260210', 납품금액: 0, 납품증감금액: -100 })
], meta);
assert.equal(canceled.summary.deltaAmount, 0);
assert.equal(canceled.summary.activeInstitutions, 0);
assert.equal(E.buildView(canceled, {}).monthly.reduce((n, m) => n + m.finalRecordCount, 0), 1);
assert.equal(E.buildView(canceled, {}).monthly.reduce((n, m) => n + m.finalAmount, 0), 0);

// Never guess a final row; reject conflicting and contradictory versions.
const incomplete = E.analyze([make({ 최종납품요구여부: 'N' })], meta);
assert.equal(incomplete.summary.finalAmount, 0);
assert.equal(incomplete.summary.deltaAmount, 100);
assert.equal(incomplete.issues.find((issue) => issue.code === 'missing_final').count, 1);
const duplicate = E.analyze([make(), make()], meta);
assert.equal(duplicate.summary.finalAmount, 100);
assert.equal(duplicate.summary.duplicatesRemoved, 1);
assert.throws(() => E.analyze([make(), make({ 납품금액: 101 })], meta), /내용이 서로 다릅니다/);
assert.throws(() => E.analyze([make(), make({ 납품요구변경차수: '01' })], meta), /최종 Y가 여러 개/);
assert.throws(() => E.analyze([make(), make({ 납품요구변경차수: '01', 최종납품요구여부: 'N' })], meta), /더 높은 변경차수/);

// Narrowing dates must not turn an existing own customer into a prospect.
const customerHistory = E.analyze([
  make({ 업체사업자등록번호: '1248167679', 업체명: '옵티시스 주식회사', 품목명: '멀티스크린컴퓨터, 옵티시스, TEST' }),
  make({ 납품요구번호: 'TEST-2', 납품요구일자: '20260210', 납품금액: 50, 납품증감금액: 50 }),
  make({ 납품요구번호: 'TEST-3', 수요기관코드: 'ORG-B', 수요기관: '시험 기관 B', 납품요구일자: '20260211', 납품금액: 50, 납품증감금액: 50, 업체사업자등록번호: 'OTHER-2', 업체명: '동률 공급사' })
], meta);
const feb = E.buildView(customerHistory, { from: '2026-02-01', to: '2026-02-28' });
assert.equal(feb.summary.ownAmount, 0);
assert.equal(feb.candidates.length, 1);
assert.equal(feb.candidates[0].id, 'ORG-B');
assert.equal(feb.institutions.find((org) => org.id === 'ORG-A').ownStatus, 'both');
assert.deepEqual(feb.rankings.map((item) => item.rank), [1, 1]);
assert.equal(E.buildView(customerHistory, { region: '서울특별시' }).summary.amount, 0);
const otherOnlyHistory = E.buildView(customerHistory, { supplierIds: ['OTHER-1'], from: '2026-02-01', to: '2026-02-28' });
assert.equal(otherOnlyHistory.institutions[0].ownStatus, 'both');
assert.equal(otherOnlyHistory.candidates.length, 0);
const expandedMonths = E.buildView(customerHistory, { from: '2025-11-01', to: '2026-01-31' });
assert.deepEqual(expandedMonths.monthly.map((m) => m.month), ['2025-11', '2025-12', '2026-01']);
assert.deepEqual(expandedMonths.monthly.map((m) => m.coverage), ['outside', 'outside', 'full']);
assert.equal(expandedMonths.monthly[0].recordCount, 0);

// CSV and TSV imports preserve quoted delimiters, quotes, multiline names,
// physical line references and numeric grouping without schema guessing.
const columns = Object.keys(base);
const quote = (value) => `"${String(value).replaceAll('"', '""')}"`;
for (const delimiter of [',', '\t']) {
  const multiline = make({ 수요기관: '시험, "기관"\n둘째 줄', 납품금액: '1,000', 납품증감금액: '1,000' });
  const fixture = '\uFEFF' + columns.map(quote).join(delimiter) + '\r\n' + columns.map((column) => quote(multiline[column])).join(delimiter) + '\r\n';
  const imported = E.parseText(fixture);
  assert.equal(imported.rawRows[0]['수요기관'], '시험, "기관"\n둘째 줄');
  assert.equal(imported.rawRows[0]._line, 2);
  assert.equal(E.analyze(imported.rawRows, meta).summary.finalAmount, 1000);
}

// Ownership belongs to a selected supplier and commodity, not to a brand name.
// Other-product customers are cross-sell candidates in the selected commodity.
const refId = 'REFERENCE-99';
const scoped = E.analyze([
  make({ 납품요구번호: 'S1', 업체사업자등록번호: refId, 업체명: '기준회사' }),
  make({ 납품요구번호: 'S2', 수요기관코드: 'ORG-B', 세부품명번호: '4323290201', 세부품명: '통신소프트웨어', 업체사업자등록번호: refId, 업체명: '기준회사' }),
  make({ 납품요구번호: 'S3', 납품요구일자: '20260205' }),
  make({ 납품요구번호: 'S4', 수요기관코드: 'ORG-B', 납품요구일자: '20260206' }),
  make({ 납품요구번호: 'S5', 수요기관코드: 'ORG-C', 납품요구일자: '20260207' })
], meta);
const scopedView = E.buildView(scoped, { ownId: refId, commodity: '4321159501', from: '2026-02-01' });
assert.equal(scopedView.summary.ownName, '기준회사');
assert.equal(scopedView.summary.candidates, 2);
assert.equal(scopedView.institutions.find((g) => g.id === 'ORG-A').ownStatus, 'both');
assert.equal(scopedView.institutions.find((g) => g.id === 'ORG-B').crossSell, true);
assert.equal(scopedView.institutions.find((g) => g.id === 'ORG-C').crossSell, false);
assert.equal(E.buildView(scoped, { ownId: refId }).institutions.find((g) => g.id === 'ORG-B').ownStatus, 'both');
assert.equal(E.buildView(scoped, { ownId: 'OTHER-1', commodity: '4321159501' }).summary.ownAmount, 300);
assert.equal(E.buildView(scoped, { ownId: refId, groupBy: 'brand' }).rankings[0].isOwn, false);
assert.equal(E.buildView(scoped, { ownId: refId, groupBy: 'brand' }).rankings[0].carriesBrand, true);

// A revision can change its commodity code: resolve final state before scope.
const recoded = E.analyze([
  make({ 최종납품요구여부: 'N' }),
  make({ 납품요구변경차수: '01', 납품요구일자: '20260210', 세부품명번호: '4323290201', 납품금액: 150, 납품증감금액: 50 })
], meta);
assert.equal(recoded.summary.missingFinalCount, 0);
assert.equal(E.buildView(recoded, { commodity: '4321159501' }).summary.amount, 0);
assert.equal(E.buildView(recoded, { commodity: '4321159501' }).summary.flowAmount, 100);
assert.equal(E.buildView(recoded, { commodity: '4323290201' }).summary.amount, 150);
assert.equal(recoded.catalogs.suppliers[0].commodityCount, 2);
assert.equal(recoded.catalogs.suppliers[0].activeCommodityCount, 1);

// Use the real compressed package exactly as the browser loads it, avoiding
// an additional raw JSON copy. Timings are Node measurements, not browser SLAs.
const heapMB = () => Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
const timings = { heapBeforeMB: heapMB() };
let clock = performance.now();
let packed = JSON.parse(gunzipSync(readFileSync(new URL('../src/data/all_items_20261124.pack.gz', import.meta.url))).toString('utf8'));
timings.unpackMs = Math.round(performance.now() - clock);
clock = performance.now();
const fullRows = packed.rows.map((values, i) => Object.assign(
  Object.fromEntries(packed.columns.map((column, j) => [column, packed.dictionaries[j][values[j]]])),
  { _record: i + 1, _line: packed.lineNumbers[i] }
));
const fullMetadata = packed.metadata;
timings.decodeRowsMs = Math.round(performance.now() - clock);
timings.heapDecodedMB = heapMB();
packed = null;
if (global.gc) global.gc();
clock = performance.now();
const full = E.analyze(fullRows, fullMetadata, { inPlace: true });
timings.analyzeMs = Math.round(performance.now() - clock);
timings.heapAnalyzedMB = heapMB();
assert.equal(full.rows[0], fullRows[0]);
assert.equal(full.summary.rawRows, 195771);
assert.equal(full.summary.finalRows, 190397);
assert.equal(full.summary.activeRows, 180844);
assert.equal(full.summary.finalAmount, 2278825048517);
assert.equal(full.summary.deltaAmount, 1440649279016);
assert.equal(full.summary.observedCommodities, 1165);
assert.equal(full.summary.observedSuppliers, 8145);
assert.equal(full.summary.observedInstitutions, 12418);
assert.equal(full.summary.activeCommodities, 1160);
assert.equal(full.summary.activeSuppliers, 8060);
assert.equal(full.summary.activeInstitutions, 12336);
assert.equal(full.summary.activeOrders, 93576);
assert.equal(full.summary.missingInitialCount, 26044);
assert.equal(full.summary.missingFinalCount, 0);
assert.equal(full.summary.outsideQueryRows, 32);
assert.equal(full.summary.outsideQueryFinalAmount, 2404459413);
assert.equal(full.summary.outsideQueryDeltaAmount, -193105364);
assert.equal(full.summary.units.length, 84);
assert.equal(full.catalogs.suppliers.length, 8145);
assert.equal(full.catalogs.suppliers.filter((s) => s.amount === 0).length, 85);
assert.equal(full.catalogs.commodities.find((c) => c.id === '4217210101').names.length, 2);
clock = performance.now();
const allView = E.buildView(full, {});
timings.allViewMs = Math.round(performance.now() - clock);
timings.heapFullViewMB = heapMB();
assert.equal(allView.summary.amount, 2278825048517);
assert.equal(allView.summary.flowAmount, 1440649279016);
assert.equal(allView.summary.ownAmount, 13540000);
assert.equal(allView.monthly.reduce((sum, month) => sum + month.recordCount, 0), 195771);
assert.equal(allView.monthly.find((m) => m.month === '2026-07').recordCount, 0);
clock = performance.now();
const commodityView = E.buildView(full, { commodity: '4321159501', ownId: refId });
timings.smallCommodityViewMs = Math.round(performance.now() - clock);
assert.equal(commodityView.summary.commodityName, '멀티스크린컴퓨터');
assert.equal(commodityView.summary.amount, 276670000);
assert.equal(commodityView.summary.flowAmount, 266638000);
assert.equal(commodityView.summary.orders, 27);
assert.equal(commodityView.summary.institutions, 26);
assert.equal(commodityView.summary.suppliers, 17);
assert.equal(commodityView.summary.ownAmount, 0);
assert.equal(commodityView.summary.candidates, commodityView.summary.institutions);
clock = performance.now();
const concreteView = E.buildView(full, { commodity: '3011150501' });
timings.largeCommodityViewMs = Math.round(performance.now() - clock);
assert.equal(concreteView.summary.amount, 456549009991);
const november = E.buildView(full, { from: '2026-11-01', to: '2026-11-24' });
assert.equal(november.summary.amount, 2276420589104);
assert.equal(november.summary.flowAmount, 1440842384380);
const fullRecentOpt = E.buildView(full, { ...E.periodRange(full.metadata, 'recent3'), supplierIds: [optId] });
assert.equal(fullRecentOpt.summary.amount, 13540000);
assert.equal(fullRecentOpt.summary.flowAmount, 13540000);
assert.equal(fullRecentOpt.activeRows.length, 7);
assert.equal(fullRecentOpt.institutions.length, 3);
assert.deepEqual(fullRecentOpt.monthly.map((m) => m.month), ['2026-09', '2026-10', '2026-11']);
assert.deepEqual(fullRecentOpt.monthly.map((m) => m.coverage), ['outside', 'outside', 'partial']);
assert.equal(fullRecentOpt.summary.coverage.status, 'partial');
assert.equal(fullRecentOpt.monthly[0].recordCount, 0);
assert.equal(fullRecentOpt.monthly[1].recordCount, 0);
assert.equal(fullRecentOpt.monthly[2].finalRecordCount, 7);
assert.equal(fullRecentOpt.monthly.reduce((n, m) => n + m.finalAmount, 0), fullRecentOpt.summary.amount);
assert.ok(fullRecentOpt.rankings[0].share < 1);
assert.equal(fullRecentOpt.rankings[0].rank, fullRecentOpt.summary.marketOwnRank);
const fullPreviousOpt = E.buildView(full, { ...E.periodRange(full.metadata, 'previous3'), supplierIds: [optId] });
assert.equal(fullPreviousOpt.summary.amount, 0);
assert.deepEqual(fullPreviousOpt.monthly.map((m) => m.month), ['2026-08', '2026-09', '2026-10']);
assert.ok(fullPreviousOpt.monthly.every((m) => m.recordCount === 0 && m.coverage === 'outside'));
const zeroSupplierId = full.catalogs.suppliers.find((s) => s.amount === 0).id;
const zeroSupplier = E.buildView(full, { supplierIds: [zeroSupplierId] });
assert.equal(zeroSupplier.summary.amount, 0);
assert.ok(zeroSupplier.monthly.some((m) => m.finalRecordCount > 0));
if (global.gc) global.gc();
timings.heapRetainedViewsMB = heapMB();
console.log(JSON.stringify({ ok: true, legacy: { rows: 283, finalAmount: view.summary.amount, candidates: view.summary.candidates }, full: full.summary,
  smallCommodity: commodityView.summary, timings, checks: '실제 두 자료 대조, 임의 기준업체·품목·교차판매, 품목코드 변경, 최종행·중복·취소, 날짜공란/기간밖행, 인용부호 파서' }, null, 2));
