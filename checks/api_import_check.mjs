import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';

const source = name => readFileSync(fileURLToPath(new URL('../src/' + name, import.meta.url)), 'utf8');
const engineSource = source('engine.js'), adapterSource = source('api-import.js'), workerSource = source('worker.js');
vm.runInThisContext(engineSource);
vm.runInThisContext(adapterSource);
const E = globalThis.ProcurementEngine, A = globalThis.ProcurementApiImport;
const clone = value => JSON.parse(JSON.stringify(value));

// Fictional identifiers keep the fixture free of unnecessary source parties.
// The four amount values and repeated request total below are transcribed from
// operation 5's XML example in the user-supplied official 1.3 reference.
const base = {
  dlvrReqNo: 'TEST-API-1', dlvrReqChgOrd: '00', prdctSno: '1',
  dlvrReqRcptDate: '2025-06-24', dtilPrdctClsfcNo: '8611159901',
  dminsttCd: 'TEST001', dminsttNm: '검증 기관',
  cntrctCorpBizno: '0000000001', corpNm: '검증 공급사',
  fnlDlvrReqYn: 'N', prdctAmt: '8785260', incdecAmt: '8785260',
  dlvrReqAmt: '33845520'
};
const make = patch => ({ ...base, ...patch });
function packageOf(items, patch = {}) {
  return {
    format: 'procurement-api-v1',
    metadata: {
      service: 'ShoppingMallPrdctInfoService', operation: 'getDlvrReqDtlInfoList',
      queryStart: '2025-06-24', queryEnd: '2025-06-24',
      dateBasis: '납품요구접수일자', queryDateField: 'dlvrReqRcptDate',
      collectionStartedAt: '2025-06-26T08:59:00+09:00',
      collectedAt: '2025-06-26T09:00:00+09:00', exportedAt: '2025-06-27T10:00:00+09:00',
      collectionComplete: true, recordCount: items.length,
      filters: { dtilPrdctClsfcNoNm: '' },
      segments: [{ from: '2025-06-24', to: '2025-06-24', totalCount: items.length, receivedCount: items.length, pages: 1 }],
      ...patch
    },
    items
  };
}
function analyze(payload) {
  const prepared = A.prepare(payload);
  return E.analyze(prepared.rawRows, prepared.metadata, { inPlace: true });
}

const sampleAmounts = ['8785260', '2665872', '929016', '21703968'];
const sample = packageOf(sampleAmounts.map((amount, i) => make({ prdctSno: String(i + 1), prdctAmt: amount, incdecAmt: amount })));
const preparedSample = A.prepare(sample), sampleAnalysis = analyze(sample);
assert.equal(sampleAnalysis.summary.deltaAmount, 34084116);
assert.notEqual(sampleAnalysis.summary.deltaAmount, Number(base.dlvrReqAmt));
assert.equal(sampleAnalysis.summary.finalAmount, 0);
assert.equal(sampleAnalysis.summary.missingFinalCount, 4);
assert.equal(preparedSample.rawRows[0]['API.dlvrReqAmt'], '33845520');
assert.equal(preparedSample.rawRows[0]['납품금액'], '8785260');
assert.equal(preparedSample.rawRows[0]['합계납품증감금액'], undefined);
assert.equal(preparedSample.metadata.dateBasis, '납품요구접수일자');
assert.equal(preparedSample.metadata.csvReconciliation, 'not-verified');
assert.equal(preparedSample.rawRows[0]._line, 1);

// The API labels four fields as optional although current analysis needs them.
// Missing values must never become fake zeroes, a final Y, or name-based IDs.
for (const field of ['dtilPrdctClsfcNo', 'cntrctCorpBizno', 'fnlDlvrReqYn', 'incdecAmt']) {
  for (const missing of [undefined, null, '']) {
    const invalid = packageOf([make({ [field]: missing })]);
    assert.throws(() => A.prepare(invalid), new RegExp(field));
  }
}
assert.throws(() => A.prepare(packageOf([make({ cntrctCorpBizno: 1 })])), /코드와 날짜는 문자열/);
assert.throws(() => A.prepare(packageOf([make({ prdctAmt: {} })])), /형식/);

// Coverage is only accepted when segments cover the requested days exactly and
// each segment's response count agrees with the dates of the received items.
assert.throws(() => A.prepare(packageOf([make({})], { collectionComplete: false })), /수집을 완료/);
assert.throws(() => A.prepare({ ...sample, format: 'procurement-api-sample-v1' }), error => /연결 시험용/.test(error.message) && /2\. 수집 시작 \/ 이어받기/.test(error.message));
for (const raw of [{ response: { header: { resultCode: '00' }, body: { items: [] } } }, { header: {}, body: {} }]) {
  assert.throws(() => A.prepare(raw), error => /API 원문 응답/.test(error.message) && /전체 페이지/.test(error.message));
}
for (const unknown of [null, [], {}, { format: 'DO-NOT-ECHO-SECRET' }]) {
  assert.throws(() => A.prepare(unknown), error => /수집 완료 파일 형식/.test(error.message) && /api\.json\.gz/.test(error.message) && !error.message.includes('DO-NOT-ECHO-SECRET'));
}
assert.throws(() => A.prepare(packageOf([make({})], { recordCount: 2 })), /실제 응답 행 수/);
assert.throws(() => A.prepare(packageOf([make({})], { dateBasis: '납품요구일자' })), /조회일/);
assert.throws(() => A.prepare(packageOf([make({})], { collectedAt: '2025-06-26 09:00:00' })), /ISO/);
assert.throws(() => A.prepare(packageOf([make({})], { collectionStartedAt: '2025-06-27T09:00:00+09:00' })), /시작 시각/);
assert.throws(() => A.prepare(packageOf([make({})], { exportedAt: '2025-06-25T09:00:00+09:00' })), /저장 시각/);
const twoSegments = packageOf([make({})], {
  queryStart: '2025-06-23', queryEnd: '2025-06-24',
  segments: [
    { from: '2025-06-23', to: '2025-06-23', totalCount: 0, receivedCount: 0, pages: 1 },
    { from: '2025-06-24', to: '2025-06-24', totalCount: 1, receivedCount: 1, pages: 1 }
  ]
});
assert.equal(A.prepare(twoSegments).metadata.segments[0].pages, 1);
const gap = clone(twoSegments); gap.metadata.queryStart = '2025-06-22';
assert.throws(() => A.prepare(gap), /누락|일치/);
const overlap = clone(twoSegments); overlap.metadata.segments[1].from = '2025-06-23';
assert.throws(() => A.prepare(overlap), /누락·중복/);
const incomplete = clone(twoSegments); incomplete.metadata.segments[1].totalCount = 2;
assert.throws(() => A.prepare(incomplete), /모든 결과/);
const mismatchedDates = clone(twoSegments); mismatchedDates.items[0].dlvrReqRcptDate = '2025-06-23';
assert.throws(() => A.prepare(mismatchedDates), /접수일별 실제 응답/);
assert.throws(() => A.prepare(packageOf([make({ dlvrReqRcptDate: '2025-06-25' })])), /기간 밖/);
const tooMany = packageOf(new Array(250001));
assert.throws(() => A.prepare(tooMany), /250,000행/);

// Unknown metadata is never copied into the saved HTML. Unknown row fields are
// rejected so a schema change cannot silently enter the analysis or carry keys.
const withUntrustedMetadata = packageOf([make({})], { ServiceKey: 'DO-NOT-PERSIST', requestUrl: 'https://example.invalid/?key=DO-NOT-PERSIST' });
assert.ok(!JSON.stringify(A.prepare(withUntrustedMetadata)).includes('DO-NOT-PERSIST'));
assert.throws(() => A.prepare(packageOf([make({ ServiceKey: 'DO-NOT-PERSIST' })])), error => /문서 1.3에 없는/.test(error.message) && !error.message.includes('DO-NOT-PERSIST'));

// Revision/cancellation rules are delegated to the unchanged engine. The
// receipt-date fields and item deltas retain zero and negative values exactly.
const revisions = packageOf([
  make({ prdctAmt: '100', incdecAmt: '100' }),
  make({ dlvrReqChgOrd: '01', fnlDlvrReqYn: 'Y', prdctAmt: '0', incdecAmt: '-100' })
]);
const canceled = analyze(revisions);
assert.equal(canceled.summary.finalAmount, 0);
assert.equal(canceled.summary.deltaAmount, 0);
assert.equal(canceled.summary.zeroFinalRows, 1);
const withDuplicate = packageOf([...revisions.items, clone(revisions.items[1])]);
assert.equal(analyze(withDuplicate).summary.duplicatesRemoved, 1);
assert.equal(analyze(withDuplicate).summary.deltaAmount, 0);
const conflict = packageOf([make({}), make({ prdctAmt: '8785261' })]);
assert.throws(() => analyze(conflict), /내용이 서로/);

// Exercise the actual Worker boundary, including gzip, transactional failure,
// CSV provenance guard, and metadata/raw-value preservation in saved HTML data.
const messages = [];
const context = vm.createContext({
  Blob, TextDecoder, DecompressionStream, CompressionStream, Response,
  atob, btoa, onmessage: null, postMessage: message => messages.push(message),
  fetch: () => { throw new Error('Network is forbidden in this check.'); }
});
vm.runInContext(engineSource + '\n' + adapterSource + '\n' + workerSource, context);
let id = 0;
async function send(action, input = {}) {
  id += 1;
  await context.onmessage({ data: { id, action, ...input } });
  const final = messages.filter(message => message.id === id && ('result' in message || 'error' in message)).at(-1);
  assert.ok(final, 'Worker must return success or an error.');
  return final;
}
function file(content, filename) {
  const blob = new Blob([content]);
  Object.defineProperty(blob, 'name', { value: filename });
  return blob;
}
const finalPackage = packageOf([make({
  fnlDlvrReqYn: 'Y', prdctAmt: '000250.00', incdecAmt: '250.00',
  prdctQty: '1774.800', prdctUnit: '회',
  IntlCntrctDlvrReqDate: '20250624', corpEntrprsDivNmNm: '중소기업'
})]);
const loaded = await send('loadApiFile', { file: file(gzipSync(Buffer.from(JSON.stringify(finalPackage))), 'fixture.api.json.gz'), ownId: '0000000001' });
assert.equal(loaded.error, undefined);
assert.equal(loaded.result.summary.finalAmount, 250);
assert.equal(loaded.result.metadata.sourceKind, 'procurement-api');
assert.equal(loaded.result.metadata.collectedAt, finalPackage.metadata.collectedAt);
assert.equal(loaded.result.metadata.exportedAt, finalPackage.metadata.exportedAt);
assert.equal(loaded.result.metadata.exportDate, '2025-06-27');

const failed = await send('loadApiFile', { file: file(JSON.stringify(packageOf([make({})], { collectionComplete: false })), 'partial.api.json') });
assert.match(failed.error, /수집을 완료/);
const sampleRejected = await send('loadApiFile', { file: file(JSON.stringify({ ...finalPackage, format: 'procurement-api-sample-v1' }), 'connection_sample_test.json') });
assert.match(sampleRejected.error, /연결 시험용/);
assert.equal((await send('view', { filters: {} })).result.summary.amount, 250);
const rawRejected = await send('loadApiFile', { file: file(JSON.stringify({ response: { header: {}, body: { items: [base] } } }), 'raw_response.json') });
assert.match(rawRejected.error, /API 원문 응답/);
assert.equal((await send('view', { filters: {} })).result.summary.amount, 250);
const arithmeticFailure = await send('loadApiFile', { file: file(JSON.stringify(packageOf([make({ fnlDlvrReqYn: 'Y', prdctAmt: '-1' })])), 'invalid.api.json') });
assert.match(arithmeticFailure.error, /최종 납품금액이 음수/);
assert.equal((await send('view', { filters: { ownId: '0000000001' } })).result.summary.amount, 250);

const encoded = await send('package');
assert.equal(encoded.error, undefined);
const pack = JSON.parse(gunzipSync(Buffer.from(encoded.result.base64, 'base64')));
const firstRow = Object.fromEntries(pack.columns.map((column, j) => [column, pack.dictionaries[j][pack.rows[0][j]]]));
assert.equal(firstRow['API.prdctAmt'], '000250.00');
assert.equal(firstRow['납품금액'], '250');
assert.equal(firstRow['API.prdctQty'], '1774.800');
assert.equal(firstRow['API.cntrctCorpBizno'], '0000000001');
assert.equal(pack.metadata.sourceKind, 'procurement-api');
assert.equal(pack.metadata.collectionComplete, true);
assert.equal(pack.metadata.sourceDateLabel, '납품요구접수일자');
assert.equal(pack.metadata.rowReferenceLabel, 'API 수집 파일의 응답 순번');
const reopened = await send('loadPack', { base64: encoded.result.base64, ownId: '0000000001' });
assert.equal(reopened.result.summary.finalAmount, 250);
assert.equal(reopened.result.metadata.collectedAt, finalPackage.metadata.collectedAt);
assert.equal(reopened.result.metadata.mergePolicy, 'independent-only');

const csvRow = A.prepare(finalPackage).rawRows[0];
const columns = Object.keys(csvRow).filter(key => !key.startsWith('_') && !key.startsWith('API.'));
const quote = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';
const exportedCsv = [...columns, '자료유형'].map(quote).join(',') + '\n' + [...columns.map(column => csvRow[column]), 'API 수집'].map(quote).join(',');
const csvBlocked = await send('loadCSV', { file: file(exportedCsv, 'api_analysis_result.csv') });
assert.match(csvBlocked.error, /API에서 내보낸 분석 결과 CSV/);
assert.equal((await send('view', { filters: {} })).result.summary.amount, 250);

// The byte guard runs before JSON parsing, including when a decompressed stream
// exceeds its declared input size; no huge allocation is needed to test it.
let canceledReader = false;
const oversizedStreamFile = {
  size: 2, name: 'oversized.api.json', slice: () => new Blob(['{}']),
  stream: () => ({ getReader: () => ({
    read: async () => ({ done: false, value: { byteLength: 200 * 1024 * 1024 + 1 } }),
    cancel: async () => { canceledReader = true; }, releaseLock: () => {}
  }) })
};
const oversized = await send('loadApiFile', { file: oversizedStreamFile });
assert.match(oversized.error, /200 MiB/);
assert.equal(canceledReader, true);
assert.equal((await send('view', { filters: {} })).result.summary.amount, 250);

console.log('API import checks passed: documented item amounts, required fields, complete coverage, revision rules, gzip/size guard, transactional loading, and saved-package provenance.');
