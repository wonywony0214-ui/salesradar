(function (root) {
  'use strict';
  // Resolve revisions across the entire file before selecting a commodity.
  // Supply orders are not accounting revenue or completed deliveries.
  const DEFAULT_OWN_ID = '1248167679';
  const NUMERIC_FIELDS = ['계약단가', '납품단가', '납품수량', '납품금액', '납품증감수량', '납품증감금액', '합계납품증감수량', '합계납품증감금액'];
  const REQUIRED = ['납품요구번호', '납품요구변경차수', '물품순번', '수요기관코드', '수요기관', '납품요구일자', '업체사업자등록번호', '업체명', '세부품명번호', '최종납품요구여부', '납품금액', '납품증감금액'];
  const DATE_CACHE = new Map();
  const INDEXES = new WeakMap();
  const text = (v) => v == null ? '' : String(v).trim();
  const byName = (a, b) => a.localeCompare(b, 'ko');
  const sortedSet = (s) => Array.from(s).sort(byName);
  const token = (v) => text(v).replace(/^0+(?=\d)/, '');
  const lineKey = (r) => JSON.stringify([r['납품요구번호'], token(r['물품순번'])]);
  const recordKey = (r) => JSON.stringify([r['납품요구번호'], token(r['납품요구변경차수']), token(r['물품순번'])]);
  const addIndex = (map, key, row) => { if (!map.has(key)) map.set(key, []); map.get(key).push(row); };

  function isoDate(value) {
    const original = text(value);
    if (DATE_CACHE.has(original)) return DATE_CACHE.get(original);
    const compact = original.replace(/-/g, '');
    let result = '';
    if (/^\d{8}$/.test(compact)) {
      const y = Number(compact.slice(0, 4)), m = Number(compact.slice(4, 6)), d = Number(compact.slice(6, 8));
      if (y >= 1900 && y <= 2199 && m >= 1 && m <= 12 && d >= 1) {
        const date = new Date(Date.UTC(y, m - 1, d));
        if (date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d) result = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
      }
    }
    DATE_CACHE.set(original, result);
    return result;
  }
  function fail(message, row) { throw new Error(message + (row && row._line ? ` (원본 ${row._line}행)` : '')); }

  // Emit records immediately instead of retaining another 200k-row matrix.
  function readDelimited(source, delimiter, startLine, receive) {
    let fields = [], quoted = false, afterQuote = false, fieldValue = '';
    let fieldStart = 0, partStart = 0, parts = null;
    let physicalLine = startLine, recordLine = startLine;
    // Most exports contain no escaped quotes. Slice those fields directly;
    // character-by-character concatenation creates large retained rope trees.
    const endField = (end) => {
      fields.push(afterQuote ? fieldValue : source.slice(fieldStart, end));
      fieldStart = end + 1; partStart = fieldStart;
      parts = null; fieldValue = ''; afterQuote = false;
    };
    const endRecord = (end) => { endField(end); if (fields.some((v) => v.trim() !== '')) receive(fields, recordLine); fields = []; };
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (quoted) {
        if (char === '"') {
          if (source[i + 1] === '"') {
            if (!parts) parts = [];
            parts.push(source.slice(partStart, i), '"'); i += 1; partStart = i + 1;
          } else {
            if (parts) { parts.push(source.slice(partStart, i)); fieldValue = parts.join(''); }
            else fieldValue = source.slice(partStart, i);
            quoted = false; afterQuote = true;
          }
        } else if (char === '\r' || char === '\n') {
          if (char === '\r') {
            if (!parts) parts = [];
            parts.push(source.slice(partStart, i), '\n');
            if (source[i + 1] === '\n') i += 1;
            partStart = i + 1;
          }
          physicalLine += 1;
        }
      } else if (char === delimiter) endField(i);
      else if (char === '\r' || char === '\n') {
        endRecord(i);
        if (char === '\r' && source[i + 1] === '\n') i += 1;
        fieldStart = i + 1; partStart = fieldStart;
        physicalLine += 1; recordLine = physicalLine;
      } else if (char === '"' && i === fieldStart && !afterQuote) { quoted = true; partStart = i + 1; }
      else if (afterQuote) { if (!/\s/.test(char)) throw new Error(`인용부호 다음의 구분자를 확인해 주세요. (원본 ${physicalLine}행)`); }
    }
    if (quoted) throw new Error(`닫히지 않은 인용부호가 있습니다. (원본 ${recordLine}행)`);
    if (fieldStart < source.length || fields.length || afterQuote) endRecord(source.length);
  }

  function parseText(input) {
    if (typeof input !== 'string') throw new Error('파일을 텍스트로 읽은 뒤 분석해 주세요.');
    const source = input.replace(/^\uFEFF/, '');
    const match = /^(?:[ \t]*)"?납품요구번호"?[ \t]*([,\t])/m.exec(source);
    if (!match) throw new Error('납품요구번호로 시작하는 열 제목을 찾지 못했습니다. 납품요구 물품 내역 파일인지 확인해 주세요.');
    const preamble = source.slice(0, match.index), startLine = (preamble.match(/\n/g) || []).length + 1;
    const rawRows = [];
    let headers = null;
    readDelimited(source.slice(match.index).replace(/^[ \t]+(?="?납품요구번호)/, ''), match[1], startLine, (fields, line) => {
      if (!headers) {
        headers = fields.map((f) => f.trim().replace(/^\uFEFF/, ''));
        if (headers.some((h) => !h) || new Set(headers).size !== headers.length) throw new Error('비어 있거나 중복된 열 제목이 있습니다.');
        const missing = REQUIRED.filter((h) => !headers.includes(h));
        if (missing.length) throw new Error(`필수 열이 없습니다: ${missing.join(', ')}`);
        return;
      }
      if (fields.length !== headers.length) throw new Error(`열 수가 일치하지 않습니다. ${headers.length}열이 필요합니다. (원본 ${line}행)`);
      const row = Object.create(null);
      for (let c = 0; c < headers.length; c += 1) row[headers[c]] = fields[c];
      row._record = rawRows.length + 1; row._line = line; rawRows.push(row);
    });
    const metaDate = (pattern) => { const found = pattern.exec(preamble); return found ? isoDate(found[1]) : ''; };
    const filename = preamble.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^UI-[\w-]+\./.test(line)).pop() || '';
    return { rawRows, metadata: {
      queryStart: metaDate(/기준일자\s*\(From\)[^\r\n]*[\r\n]+\s*([\d-]{8,10})/i),
      queryEnd: metaDate(/기준일자\s*\(To\)[^\r\n]*[\r\n]+\s*([\d-]{8,10})/i),
      exportDate: metaDate(/출력일자\s*:\s*([\d-]{8,10})/), filename
    } };
  }

  function normalize(rawRows, options) {
    if (!Array.isArray(rawRows)) throw new Error('분석할 행 목록이 필요합니다.');
    const inPlace = Boolean(options && options.inPlace), result = inPlace ? rawRows : new Array(rawRows.length);
    for (let i = 0; i < rawRows.length; i += 1) {
      const raw = rawRows[i], row = inPlace ? raw : Object.assign(Object.create(null), raw);
      for (const key of Object.keys(row)) if (!key.startsWith('_') && typeof row[key] === 'string') row[key] = row[key].trim();
      row._record = Number.isInteger(raw._record) && raw._record > 0 ? raw._record : i + 1;
      row._line = Number.isInteger(raw._line) && raw._line > 0 ? raw._line : i + 2;
      for (const field of NUMERIC_FIELDS) {
        if (!(field in row)) continue;
        if (typeof row[field] === 'number') {
          if (!Number.isFinite(row[field]) || Math.abs(row[field]) > Number.MAX_SAFE_INTEGER) fail(`${field}의 숫자 범위를 확인해 주세요.`, row);
          continue;
        }
        const value = text(row[field]).replace(/,/g, '');
        if (!value) { row[field] = null; continue; }
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) fail(`${field}에 숫자가 아닌 값이 있습니다.`, row);
        const n = Number(value);
        if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) fail(`${field}의 숫자 범위를 확인해 주세요.`, row);
        row[field] = n;
      }
      const product = text(row['품목명']), first = product.indexOf(','), next = product.indexOf(',', first + 1);
      row._brand = first < 0 ? '미확인' : (product.slice(first + 1, next < 0 ? undefined : next).trim() || '미확인');
      row._date = isoDate(row['납품요구일자']);
      row._region = text(row['수요기관소재시군구']).split(/\s+/)[0] || '미확인';
      row._revision = Number(row['납품요구변경차수']); result[i] = row;
    }
    return result;
  }
  function signature(row) { return JSON.stringify(Object.keys(row).filter((k) => !k.startsWith('_')).sort().map((k) => [k, row[k]])); }
  function noteName(group, name) { group.names.set(name, (group.names.get(name) || 0) + 1); }
  function primaryName(group) {
    let chosen = '', count = -1;
    for (const [name, n] of group.names) if (n > count || (n === count && byName(name, chosen) < 0)) { chosen = name; count = n; }
    return chosen;
  }
  function isOutside(row, m) { return Boolean((m.queryStart && row._date < m.queryStart) || (m.queryEnd && row._date > m.queryEnd)); }

  function createIndexes(analysis) {
    const flowByCommodity = new Map(), finalByCommodity = new Map(), activeByCommodity = new Map(), activeBySupplier = new Map(), regions = new Set();
    for (const row of analysis.rows) { addIndex(flowByCommodity, row['세부품명번호'], row); regions.add(row._region); }
    for (const row of analysis.finalRows) addIndex(finalByCommodity, row['세부품명번호'], row);
    for (const row of analysis.activeRows) { addIndex(activeByCommodity, row['세부품명번호'], row); addIndex(activeBySupplier, row['업체사업자등록번호'], row); }
    const indexes = { flowByCommodity, finalByCommodity, activeByCommodity, activeBySupplier, regions: sortedSet(regions), commodityById: new Map(analysis.catalogs.commodities.map((x) => [x.id, x])), supplierById: new Map(analysis.catalogs.suppliers.map((x) => [x.id, x])) };
    INDEXES.set(analysis, indexes); return indexes;
  }

  function analyze(inputRows, inputMetadata, options) {
    const normalized = normalize(inputRows, options), ownId = text(options && options.ownId) || DEFAULT_OWN_ID;
    const metadata = Object.assign({}, inputMetadata || {});
    for (const f of ['queryStart', 'queryEnd', 'exportDate']) metadata[f] = isoDate(metadata[f]);
    if (metadata.queryStart && metadata.queryEnd && metadata.queryStart > metadata.queryEnd) throw new Error('조회 시작일이 종료일보다 늦습니다.');
    const issues = [], rows = [], finalRows = [], activeRows = [];
    const seen = new Map(), lines = new Map(), commodityGroups = new Map(), supplierGroups = new Map();
    const observedOrders = new Set(), observedInstitutions = new Set(), observedProducts = new Set(), observedClasses = new Set();
    const activeOrders = new Set(), activeInstitutions = new Set(), activeSuppliers = new Set(), activeCommodities = new Set(), activeProducts = new Set();
    const ownOrders = new Set(), ownInstitutions = new Set(), otherInstitutions = new Set(), brands = new Set(), units = new Set();
    let rawAmount = 0, deltaAmount = 0, finalAmount = 0, ownAmount = 0;
    let duplicates = 0, nonfinalRows = 0, zeroFinalRows = 0, missingInitialCount = 0, missingFinalCount = 0;
    let outsideQueryRows = 0, outsideQueryFinalRows = 0, outsideQueryFinalAmount = 0, outsideQueryDeltaAmount = 0;
    let observedStart = '', observedEnd = '';
    const missingFinalRecords = [];
    for (const row of normalized) {
      for (const f of REQUIRED) if (!(f in row) || row[f] == null || text(row[f]) === '') fail(`필수 값이 비어 있습니다: ${f}`, row);
      if (!/^\d+$/.test(text(row['납품요구변경차수'])) || !/^\d+$/.test(text(row['물품순번']))) fail('납품요구변경차수와 물품순번은 숫자로 확인되어야 합니다.', row);
      if (!row._date) fail('납품요구일자가 올바른 날짜가 아닙니다.', row);
      if (!['Y', 'N'].includes(row['최종납품요구여부'])) fail('최종납품요구여부는 Y 또는 N이어야 합니다.', row);
      rawAmount += row['납품금액'];
      const key = recordKey(row), previous = seen.get(key);
      if (previous) {
        if (signature(previous) !== signature(row)) fail(`동일 납품요구번호·변경차수·물품순번의 내용이 서로 다릅니다: ${row['납품요구번호']}`, row);
        duplicates += 1; continue;
      }
      seen.set(key, row); rows.push(row); deltaAmount += row['납품증감금액'];
      if (row['최종납품요구여부'] === 'N') nonfinalRows += 1;
      if (!observedStart || row._date < observedStart) observedStart = row._date;
      if (!observedEnd || row._date > observedEnd) observedEnd = row._date;
      if (isOutside(row, metadata)) { outsideQueryRows += 1; outsideQueryDeltaAmount += row['납품증감금액']; }
      observedOrders.add(row['납품요구번호']); observedInstitutions.add(row['수요기관코드']);
      if (row['물품식별번호']) observedProducts.add(row['물품식별번호']);
      if (row['물품분류번호']) observedClasses.add(row['물품분류번호']);
      const cid = text(row['세부품명번호']), sid = text(row['업체사업자등록번호']);
      if (!commodityGroups.has(cid)) commodityGroups.set(cid, { id: cid, names: new Map(), amount: 0, flowAmount: 0, rowCount: 0, orders: new Set(), institutions: new Set(), suppliers: new Set() });
      const commodity = commodityGroups.get(cid);
      commodity.rowCount += 1; commodity.flowAmount += row['납품증감금액']; noteName(commodity, text(row['세부품명']) || text(row['품명']) || cid);
      if (!supplierGroups.has(sid)) supplierGroups.set(sid, { id: sid, names: new Map(), amount: 0, commodities: new Set(), activeCommodities: new Set() });
      const supplier = supplierGroups.get(sid); noteName(supplier, row['업체명']); supplier.commodities.add(cid);
      const itemKey = lineKey(row);
      if (!lines.has(itemKey)) lines.set(itemKey, { first: row, initial: false, final: null, maxRevision: -1 });
      const h = lines.get(itemKey); h.initial = h.initial || row._revision === 0;
      if (row._revision > h.maxRevision) h.maxRevision = row._revision;
      if (row['최종납품요구여부'] === 'Y') {
        if (h.final) fail(`한 납품요구 품목에 최종 Y가 여러 개 있습니다: ${row['납품요구번호']}`, row);
        h.final = row;
      }
    }
    if (!rows.length) throw new Error('분석할 납품요구 물품 내역이 없습니다.');
    for (const h of lines.values()) {
      if (!h.initial) missingInitialCount += 1;
      if (!h.final) { missingFinalCount += 1; missingFinalRecords.push(h.first._record); continue; }
      const row = h.final;
      if (row._revision < h.maxRevision) fail(`최종 Y 뒤에 더 높은 변경차수가 있습니다: ${row['납품요구번호']}`, row);
      if (row['납품금액'] < 0) fail('최종 납품금액이 음수입니다. 납품금액과 증감금액 열을 확인해 주세요.', row);
      finalRows.push(row); finalAmount += row['납품금액'];
      if (isOutside(row, metadata)) { outsideQueryFinalRows += 1; outsideQueryFinalAmount += row['납품금액']; }
      if (row['납품금액'] === 0) { zeroFinalRows += 1; continue; }
      activeRows.push(row);
      const cid = row['세부품명번호'], sid = row['업체사업자등록번호'];
      activeOrders.add(row['납품요구번호']); activeInstitutions.add(row['수요기관코드']); activeSuppliers.add(sid); activeCommodities.add(cid);
      if (row['물품식별번호']) activeProducts.add(row['물품식별번호']);
      brands.add(row._brand); units.add(text(row['단위']) || '미확인');
      const c = commodityGroups.get(cid); c.amount += row['납품금액']; c.orders.add(row['납품요구번호']); c.institutions.add(row['수요기관코드']); c.suppliers.add(sid);
      const s = supplierGroups.get(sid); s.amount += row['납품금액']; s.activeCommodities.add(cid);
      if (sid === ownId) { ownAmount += row['납품금액']; ownOrders.add(row['납품요구번호']); ownInstitutions.add(row['수요기관코드']); }
      else otherInstitutions.add(row['수요기관코드']);
    }
    let candidateCount = 0;
    for (const id of otherInstitutions) if (!ownInstitutions.has(id)) candidateCount += 1;
    const commodities = Array.from(commodityGroups.values(), (g) => ({ id: g.id, name: primaryName(g), names: sortedSet(g.names.keys()), amount: g.amount, flowAmount: g.flowAmount, orders: g.orders.size, institutions: g.institutions.size, suppliers: g.suppliers.size, rowCount: g.rowCount })).sort((a, b) => b.amount - a.amount || byName(a.name, b.name));
    const suppliers = Array.from(supplierGroups.values(), (g) => ({ id: g.id, name: primaryName(g), names: sortedSet(g.names.keys()), amount: g.amount, commodityCount: g.commodities.size, activeCommodityCount: g.activeCommodities.size })).sort((a, b) => b.amount - a.amount || byName(a.name, b.name));
    const aliases = commodities.filter((c) => c.names.length > 1);
    if (duplicates) issues.push({ code: 'duplicate_removed', severity: 'info', message: `내용이 완전히 같은 중복 ${duplicates}행을 한 번만 집계했습니다.`, count: duplicates, records: [] });
    if (missingFinalCount) issues.push({ code: 'missing_final', severity: 'warning', message: `최종 Y가 없는 ${missingFinalCount}개 요청·품목은 최종금액과 기관 후보에서 제외했습니다. 이들의 기간 증감은 포함됩니다.`, count: missingFinalCount, records: missingFinalRecords });
    if (missingInitialCount) issues.push({ code: 'missing_initial', severity: 'info', message: `${missingInitialCount}개 요청·품목은 최초차수 00이 없어 최초 구매월을 이 파일만으로 확인할 수 없습니다.`, count: missingInitialCount, records: [] });
    if (outsideQueryRows) issues.push({ code: 'outside_query_dates', severity: 'warning', message: `조회조건 기간 밖의 납품요구일자가 ${outsideQueryRows}행 있습니다. 날짜 공란은 이 행을 포함한 파일 전체를 보여줍니다.`, count: outsideQueryRows, records: [] });
    if (aliases.length) issues.push({ code: 'commodity_names', severity: 'info', message: `${aliases.length}개 세부품명번호에 여러 명칭이 있습니다. 코드별로 묶고 원자료 명칭을 모두 보존했습니다.`, count: aliases.length, records: [] });
    metadata.observedStart = observedStart; metadata.observedEnd = observedEnd;
    const analysis = { rows, finalRows, activeRows, metadata, issues, ownId, catalogs: { commodities, suppliers }, summary: {
      rawRows: inputRows.length, analyzedRows: rows.length, targetRows: rows.length, finalRows: finalRows.length, nonfinalRows, zeroFinalRows, activeRows: activeRows.length,
      rawAmount, finalAmount, deltaAmount, observedOrders: observedOrders.size, observedInstitutions: observedInstitutions.size, observedSuppliers: suppliers.length,
      observedCommodities: commodities.length, observedProducts: observedProducts.size, observedClasses: observedClasses.size,
      activeOrders: activeOrders.size, activeInstitutions: activeInstitutions.size, activeSuppliers: activeSuppliers.size, activeCommodities: activeCommodities.size, activeProducts: activeProducts.size,
      ownAmount, ownOrders: ownOrders.size, ownInstitutions: ownInstitutions.size, candidateCount, brandCount: brands.size,
      missingInitialCount, missingFinalCount, duplicatesRemoved: duplicates, units: sortedSet(units),
      outsideQueryRows, outsideQueryFinalRows, outsideQueryFinalAmount, outsideQueryDeltaAmount, observedStart, observedEnd
    } };
    createIndexes(analysis); return analysis;
  }

  function newGroup(id) { return { id, latest: null, amount: 0, ownAmount: 0, rows: [], orders: new Set(), institutions: new Set(), suppliers: new Set(), supplierNames: new Set(), brandNames: new Set(), products: new Set() }; }
  function accumulate(g, r, ownId) {
    g.amount += r['납품금액']; if (r['업체사업자등록번호'] === ownId) g.ownAmount += r['납품금액'];
    g.rows.push(r); g.orders.add(r['납품요구번호']); g.institutions.add(r['수요기관코드']); g.suppliers.add(r['업체사업자등록번호']);
    g.supplierNames.add(r['업체명']); g.brandNames.add(r._brand); g.products.add(r['세부품명번호']);
    if (!g.latest || r._date > g.latest._date || (r._date === g.latest._date && r._record > g.latest._record)) g.latest = r;
  }
  function finishRankings(groups, kind, denominator, ownId) {
    const rankings = Array.from(groups.values(), (g) => ({
      id: g.id, name: kind === 'brand' ? g.id : g.latest['업체명'], amount: g.amount, share: denominator ? g.amount / denominator * 100 : 0,
      orders: g.orders.size, institutions: g.institutions.size, rows: g.rows, supplierNames: sortedSet(g.supplierNames), brandNames: sortedSet(g.brandNames), productCount: g.products.size,
      isOwn: kind === 'supplier' && g.id === ownId, carriesBrand: kind === 'brand' && g.suppliers.has(ownId)
    })).sort((a, b) => b.amount - a.amount || byName(a.name, b.name));
    let previousAmount = null, previousRank = 0;
    for (let i = 0; i < rankings.length; i += 1) { const g = rankings[i]; g.rank = g.amount === previousAmount ? previousRank : i + 1; previousAmount = g.amount; previousRank = g.rank; }
    return rankings;
  }
  function earliest(a, b) { return !a ? b : !b ? a : a < b ? a : b; }
  function latest(a, b) { return !a ? b : !b ? a : a > b ? a : b; }

  function periodRange(metadata, kind) {
    if (kind === 'all') return { from: '', to: '' };
    if (!['recent3', 'previous3', 'year'].includes(kind)) throw new Error('알 수 없는 기간 선택입니다.');
    const m = metadata || {}, anchor = isoDate(m.queryEnd) || isoDate(m.observedEnd);
    if (!anchor) throw new Error('자료의 조회 종료일 또는 관측 종료일이 없어 기간을 계산할 수 없습니다.');
    const year = Number(anchor.slice(0, 4)), month = Number(anchor.slice(5, 7)) - 1;
    const dateText = (date) => date.toISOString().slice(0, 10);
    if (kind === 'year') return { from: `${year}-01-01`, to: anchor };
    if (kind === 'previous3') return { from: dateText(new Date(Date.UTC(year, month - 3, 1))), to: dateText(new Date(Date.UTC(year, month, 0))) };
    return { from: dateText(new Date(Date.UTC(year, month - 2, 1))), to: anchor };
  }

  function monthPoint(month) {
    return { month, amount: 0, ownAmount: 0, recordCount: 0, ownRecordCount: 0,
      finalAmount: 0, ownFinalAmount: 0, finalRecordCount: 0, ownFinalRecordCount: 0 };
  }
  function coverageStatus(start, end, queryStart, queryEnd) {
    if (!start || !end || !queryStart || !queryEnd) return 'unknown';
    if (start > end || end < queryStart || start > queryEnd) return 'outside';
    return start >= queryStart && end <= queryEnd ? 'full' : 'partial';
  }
  function addCoverage(monthly, metadata, requestedStart, requestedEnd) {
    const queryStart = isoDate(metadata.queryStart), queryEnd = isoDate(metadata.queryEnd);
    const result = { status: coverageStatus(requestedStart, requestedEnd, queryStart, queryEnd), queryStart, queryEnd,
      requestedStart, requestedEnd, fullMonths: [], partialMonths: [], outsideMonths: [], unknownMonths: [] };
    for (const point of monthly) {
      const y = Number(point.month.slice(0, 4)), m = Number(point.month.slice(5, 7));
      const monthStart = `${point.month}-01`, monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      point.coverage = coverageStatus(monthStart, monthEnd, queryStart, queryEnd);
      point.coverageFrom = point.coverage === 'full' || point.coverage === 'partial' ? latest(monthStart, queryStart) : '';
      point.coverageTo = point.coverage === 'full' || point.coverage === 'partial' ? earliest(monthEnd, queryEnd) : '';
      result[`${point.coverage}Months`].push(point.month);
    }
    result.message = {
      full: '선택 날짜구간이 원본 조회조건 안에 있습니다. 조회조건 포함 여부이며 전체 시장 자료의 완전성을 뜻하지 않습니다.',
      partial: '선택 날짜구간의 일부만 원본 조회조건에 포함됩니다. 조회조건 밖의 과거 변경행이 보일 수 있습니다.',
      outside: '선택 날짜구간이 원본 조회조건 밖입니다. 파일에 포함된 일부 과거 변경행만 보일 수 있습니다.',
      unknown: '원본 조회기간 메타데이터가 없어 선택 날짜구간의 포함 여부를 확인할 수 없습니다.'
    }[result.status];
    return result;
  }

  function addMarketGroup(groups, id, name, row) {
    if (!groups.has(id)) groups.set(id, { id, name, amount: 0, lastDate: '', lastRecord: 0 });
    const g = groups.get(id); g.amount += row['납품금액'];
    if (row._date > g.lastDate || (row._date === g.lastDate && row._record > g.lastRecord)) { g.name = name; g.lastDate = row._date; g.lastRecord = row._record; }
  }
  function marketRanks(groups) {
    const values = Array.from(groups.values()).sort((a, b) => b.amount - a.amount || byName(a.name, b.name));
    let previousAmount = null, previousRank = 0;
    for (let i = 0; i < values.length; i += 1) { const g = values[i]; g.rank = g.amount === previousAmount ? previousRank : i + 1; previousAmount = g.amount; previousRank = g.rank; }
    return values;
  }
  function preserveMarketRanks(rankings, marketMap, marketAmount) {
    for (const g of rankings) {
      const market = marketMap.get(g.id);
      g.rank = market ? market.rank : null;
      g.marketAmount = market ? market.amount : 0;
      g.marketShare = marketAmount ? g.marketAmount / marketAmount * 100 : 0;
    }
    return rankings;
  }

  function buildView(analysis, inputFilters) {
    const f = Object.assign({ commodity: '', ownId: analysis.ownId || DEFAULT_OWN_ID, supplierIds: [], region: '전체', from: '', to: '', groupBy: 'supplier', search: '' }, inputFilters || {});
    const commodityId = f.commodity === '전체' ? '' : text(f.commodity), ownId = text(f.ownId);
    if (!Array.isArray(f.supplierIds)) throw new Error('공급업체 선택은 사업자등록번호 목록으로 전달해 주세요.');
    const selectedSupplierIds = Array.from(new Set(f.supplierIds.map(text).filter(Boolean))), selectedSuppliers = new Set(selectedSupplierIds);
    const supplierFilterActive = selectedSupplierIds.length > 0;
    const from = f.from ? isoDate(f.from) : '', to = f.to ? isoDate(f.to) : '';
    if ((f.from && !from) || (f.to && !to)) throw new Error('조회 기간의 날짜를 확인해 주세요.');
    if (from && to && from > to) throw new Error('시작일은 종료일보다 늦을 수 없습니다.');
    const ix = INDEXES.get(analysis) || createIndexes(analysis);
    const activeScope = commodityId ? ix.activeByCommodity.get(commodityId) || [] : analysis.activeRows;
    const finalScope = commodityId ? ix.finalByCommodity.get(commodityId) || [] : analysis.finalRows;
    const flowScope = commodityId ? ix.flowByCommodity.get(commodityId) || [] : analysis.rows;
    const ownHistory = ix.activeBySupplier.get(ownId) || [];
    const ownScopeInstitutions = new Set(), ownAllInstitutions = new Set(), otherScopeInstitutions = new Set();
    for (const r of ownHistory) { ownAllInstitutions.add(r['수요기관코드']); if (!commodityId || r['세부품명번호'] === commodityId) ownScopeInstitutions.add(r['수요기관코드']); }
    for (const r of activeScope) if (r['업체사업자등록번호'] !== ownId) otherScopeInstitutions.add(r['수요기관코드']);
    const within = (r) => (!from || r._date >= from) && (!to || r._date <= to) && (!f.region || f.region === '전체' || r._region === f.region);
    const needsFilter = Boolean(from || to || (f.region && f.region !== '전체'));
    // No automatic query-date filter; search is presentation-only.
    // Supplier selection narrows displayed records but never the comparison
    // market or the historical own-customer classification above.
    const marketRows = needsFilter ? activeScope.filter(within) : activeScope, marketFlowRows = needsFilter ? flowScope.filter(within) : flowScope;
    const selected = (r) => !supplierFilterActive || selectedSuppliers.has(r['업체사업자등록번호']);
    const activeRows = supplierFilterActive ? marketRows.filter(selected) : marketRows, flowRows = supplierFilterActive ? marketFlowRows.filter(selected) : marketFlowRows;
    const displayedFinalRows = needsFilter || supplierFilterActive ? finalScope.filter((r) => within(r) && selected(r)) : finalScope;
    const supplierGroups = new Map(), brandGroups = new Map(), institutionGroups = new Map(), orders = new Set(), products = new Set();
    const useBrands = f.groupBy === 'brand';
    const marketSupplierGroups = new Map(), marketBrandGroups = new Map();
    let marketAmount = 0, marketOwnAmount = 0, marketFlowAmount = 0;
    for (const r of marketRows) {
      marketAmount += r['납품금액']; if (r['업체사업자등록번호'] === ownId) marketOwnAmount += r['납품금액'];
      addMarketGroup(marketSupplierGroups, r['업체사업자등록번호'], r['업체명'], r);
      if (useBrands) addMarketGroup(marketBrandGroups, r._brand, r._brand, r);
    }
    for (const r of marketFlowRows) marketFlowAmount += r['납품증감금액'];
    const marketSupplierRankings = marketRanks(marketSupplierGroups), marketBrandRankings = useBrands ? marketRanks(marketBrandGroups) : [];
    const marketSupplierMap = new Map(marketSupplierRankings.map((g) => [g.id, g])), marketBrandMap = new Map(marketBrandRankings.map((g) => [g.id, g]));
    let amount = 0, ownAmount = 0;
    for (const r of activeRows) {
      amount += r['납품금액']; if (r['업체사업자등록번호'] === ownId) ownAmount += r['납품금액'];
      orders.add(r['납품요구번호']); products.add(r['세부품명번호']);
      const sid = r['업체사업자등록번호'], iid = r['수요기관코드'];
      if (!supplierGroups.has(sid)) supplierGroups.set(sid, newGroup(sid)); accumulate(supplierGroups.get(sid), r, ownId);
      if (useBrands) { if (!brandGroups.has(r._brand)) brandGroups.set(r._brand, newGroup(r._brand)); accumulate(brandGroups.get(r._brand), r, ownId); }
      if (!institutionGroups.has(iid)) institutionGroups.set(iid, newGroup(iid)); accumulate(institutionGroups.get(iid), r, ownId);
    }
    const supplierRankings = preserveMarketRanks(finishRankings(supplierGroups, 'supplier', marketAmount, ownId), marketSupplierMap, marketAmount);
    const institutions = Array.from(institutionGroups.values(), (g) => ({
      id: g.id, name: g.latest['수요기관'], region: g.latest._region, amount: g.amount, ownAmount: g.ownAmount, orders: g.orders.size,
      lastDate: g.latest._date, supplierNames: sortedSet(g.supplierNames), brandNames: sortedSet(g.brandNames), productCount: g.products.size,
      ownStatus: ownScopeInstitutions.has(g.id) ? (otherScopeInstitutions.has(g.id) ? 'both' : 'own') : 'candidate',
      crossSell: Boolean(commodityId && !ownScopeInstitutions.has(g.id) && ownAllInstitutions.has(g.id)), rows: g.rows
    })).sort((a, b) => b.amount - a.amount || byName(a.name, b.name));
    const candidates = institutions.filter((g) => g.ownStatus === 'candidate'), monthGroups = new Map();
    let flowAmount = 0;
    for (const r of flowRows) {
      const month = r._date.slice(0, 7);
      if (!monthGroups.has(month)) monthGroups.set(month, monthPoint(month));
      const point = monthGroups.get(month); point.amount += r['납품증감금액']; point.recordCount += 1; flowAmount += r['납품증감금액'];
      if (r['업체사업자등록번호'] === ownId) { point.ownAmount += r['납품증감금액']; point.ownRecordCount += 1; }
    }
    for (const r of displayedFinalRows) {
      const month = r._date.slice(0, 7);
      if (!monthGroups.has(month)) monthGroups.set(month, monthPoint(month));
      const point = monthGroups.get(month); point.finalAmount += r['납품금액']; point.finalRecordCount += 1;
      if (r['업체사업자등록번호'] === ownId) { point.ownFinalAmount += r['납품금액']; point.ownFinalRecordCount += 1; }
    }
    const coverageStart = earliest(analysis.metadata.queryStart, analysis.metadata.observedStart), coverageEnd = latest(analysis.metadata.queryEnd, analysis.metadata.observedEnd);
    // Explicit dates define the requested chart range even when the file does
    // not cover it. recordCount and coverage keep missing records distinct.
    const start = from || coverageStart, end = to || coverageEnd;
    if (start && end && start <= end) {
      let year = Number(start.slice(0, 4)), month = Number(start.slice(5, 7)), guard = 0;
      const endMonth = end.slice(0, 7);
      while (`${year}-${String(month).padStart(2, '0')}` <= endMonth && guard < 3600) {
        const key = `${year}-${String(month).padStart(2, '0')}`;
        if (!monthGroups.has(key)) monthGroups.set(key, monthPoint(key));
        month += 1; if (month > 12) { month = 1; year += 1; } guard += 1;
      }
    }
    const monthly = Array.from(monthGroups.values()).sort((a, b) => a.month.localeCompare(b.month));
    const coverage = addCoverage(monthly, analysis.metadata, start, end);
    const ownRanking = marketSupplierMap.get(ownId), ownCatalog = ix.supplierById.get(ownId), commodityCatalog = ix.commodityById.get(commodityId);
    return { activeRows, flowRows, rankings: useBrands ? preserveMarketRanks(finishRankings(brandGroups, 'brand', marketAmount, ownId), marketBrandMap, marketAmount) : supplierRankings, institutions, candidates,
      monthly, supplierOptions: marketSupplierRankings.map(({ id, name, amount: supplierAmount, rank }) => ({ id, name, amount: supplierAmount, rank })),
      summary: { amount, orders: orders.size, institutions: institutions.length, suppliers: supplierRankings.length,
        ownId, ownName: ownCatalog ? ownCatalog.name : ownId ? `기준업체 ${ownId}` : '기준업체 미선택',
        commodityId, commodityName: commodityId ? (commodityCatalog ? commodityCatalog.name : commodityId) : '전체 품목', commodityCount: products.size,
        ownAmount, ownShare: marketAmount ? ownAmount / marketAmount * 100 : 0, candidates: candidates.length, crossSellCandidates: candidates.filter((g) => g.crossSell).length,
        ownRank: ownRanking ? ownRanking.rank : null, rank: ownRanking ? ownRanking.rank : null, brandRank: null, flowAmount,
        marketAmount, marketFlowAmount, marketSuppliers: marketSupplierRankings.length,
        marketOwnAmount, marketOwnShare: marketAmount ? marketOwnAmount / marketAmount * 100 : 0, marketOwnRank: ownRanking ? ownRanking.rank : null,
        supplierFilterActive, selectedSupplierIds, selectedSupplierNames: selectedSupplierIds.map((id) => ix.supplierById.has(id) ? ix.supplierById.get(id).name : id), coverage }, regions: ix.regions };
  }
  root.ProcurementEngine = Object.freeze({ parseText, normalize, analyze, buildView, periodRange });
})(globalThis);
