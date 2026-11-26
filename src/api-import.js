(function (root) {
  'use strict';

  // These are the 39 item fields documented for getDlvrReqDtlInfoList in
  // ShoppingMallPrdctInfoService 1.3. Never preserve an arbitrary request URL,
  // service key, or other unrecognized property from an imported package.
  const FIELD_MAP = Object.freeze({
    dlvrReqNo: '납품요구번호',
    dlvrReqChgOrd: '납품요구변경차수',
    dlvrReqRcptDate: '납품요구일자',
    prdctSno: '물품순번',
    prdctClsfcNo: '물품분류번호',
    prdctClsfcNoNm: '품명',
    dtilPrdctClsfcNo: '세부품명번호',
    dtilPrdctClsfcNoNm: '세부품명',
    prdctIdntNo: '물품식별번호',
    prdctIdntNoNm: '품목명',
    prdctUprc: '납품단가',
    prdctUnit: '단위',
    prdctQty: '납품수량',
    prdctAmt: '납품금액',
    dlvrTmlmtDate: '납품기한',
    cntrctCnclsStleNm: '계약구분',
    exclcProdctYn: '우수제품여부',
    optnDivCdNm: '옵션구분',
    dminsttCd: '수요기관코드',
    dminsttNm: '수요기관',
    dmndInsttDivNm: '소관구분',
    dminsttRgnNm: '수요기관소재시군구',
    corpNm: '업체명',
    fnlDlvrReqYn: '최종납품요구여부',
    incdecQty: '납품증감수량',
    incdecAmt: '납품증감금액',
    cntrctCorpBizno: '업체사업자등록번호',
    dlvrReqNm: '납품요구명',
    cntrctNo: '계약번호',
    cntrctChgOrd: '변경차수',
    masYn: 'MAS여부',
    cnstwkMtrlDrctPurchsObjYn: '직접구매대상여부',
    smetprCmptProdctYn: '중소기업자간경쟁제품여부',
    IntlCntrctDlvrReqDate: '최초계약납품요구일자',
    // Request-level totals repeat on item rows and are deliberately unmapped.
    dlvrReqQty: null,
    dlvrReqAmt: null,
    corpEntrprsDivNmNm: '기업구분',
    brnofceNm: '지청',
    dminsttBizno: '수요기관사업자번호'
  });
  const FIELDS = Object.keys(FIELD_MAP);
  const FIELD_SET = new Set(FIELDS);
  const REQUIRED = ['dlvrReqNo', 'dlvrReqChgOrd', 'prdctSno', 'dminsttCd', 'dminsttNm', 'dlvrReqRcptDate', 'cntrctCorpBizno', 'corpNm', 'dtilPrdctClsfcNo', 'fnlDlvrReqYn', 'prdctAmt', 'incdecAmt'];
  const NUMERIC = new Set(['prdctUprc', 'prdctQty', 'prdctAmt', 'incdecQty', 'incdecAmt', 'dlvrReqQty', 'dlvrReqAmt']);
  const MAX_RECORDS = 250000;
  const DAY = 86400000;
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const objectLike = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const empty = (value) => value == null || (typeof value === 'string' && value.trim() === '');

  function stop(message) { throw new Error('API 자료: ' + message); }
  function date(value, label) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) stop(label + '는 YYYY-MM-DD 형식이어야 합니다.');
    const instant = Date.parse(value + 'T00:00:00Z');
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value || value < '1900-01-01' || value > '2199-12-31') stop(label + '가 올바른 날짜가 아닙니다.');
    return instant;
  }
  function integer(value, label, minimum = 0) {
    if (!Number.isSafeInteger(value) || value < minimum) stop(label + '가 올바른 정수가 아닙니다.');
    return value;
  }
  function timestamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) stop('collectedAt에는 시간대가 있는 ISO 수집 시각이 필요합니다.');
    date(value.slice(0, 10), '수집일');
    const instant = Date.parse(value);
    if (!Number.isFinite(instant)) stop('수집 시각이 올바르지 않습니다.');
    return instant;
  }

  function prepare(payload) {
    if (objectLike(payload) && payload.format === 'procurement-api-sample-v1') stop('연결 시험용 파일입니다. 이 파일은 분석용 수집 완료 파일이 아닙니다. 수집기에 인증키를 다시 입력하고 「2. 수집 시작 / 이어받기」를 실행한 뒤, 생성된 .api.json.gz 완료 파일을 선택하세요.');
    if (objectLike(payload) && payload.format !== 'procurement-api-v1' && ((objectLike(payload.response) && (own(payload.response, 'header') || own(payload.response, 'body'))) || (own(payload, 'header') && own(payload, 'body')))) stop('API 원문 응답 형식의 파일입니다. 이 파일만으로는 조회 기간과 전체 페이지 수집 여부를 확인할 수 없습니다. 수집기의 「2. 수집 시작 / 이어받기」로 해당 기간을 끝까지 수집한 .api.json.gz 완료 파일을 선택하세요.');
    if (!objectLike(payload) || payload.format !== 'procurement-api-v1') stop('수집 완료 파일 형식이 아닙니다. 수집 프로그램의 「2. 수집 시작 / 이어받기」가 끝난 뒤 생성된 .api.json.gz 파일을 선택하세요. 파일 이름이나 확장자를 바꾸는 것만으로는 변환되지 않습니다.');
    const source = payload.metadata;
    if (!objectLike(source) || source.service !== 'ShoppingMallPrdctInfoService' || source.operation !== 'getDlvrReqDtlInfoList') stop('나라장터쇼핑몰 납품요구상세 수집 파일인지 확인해 주세요.');
    if (source.collectionComplete !== true) stop('수집을 완료한 파일만 불러올 수 있습니다. 중단되거나 일부 페이지만 받은 자료는 집계하지 않습니다.');
    if (source.dateBasis !== '납품요구접수일자' || source.queryDateField !== 'dlvrReqRcptDate') stop('조회일의 기준이 공식 접수일 필드와 일치하지 않습니다.');
    const start = date(source.queryStart, '조회 시작일'), end = date(source.queryEnd, '조회 종료일');
    if (start > end) stop('조회 시작일이 종료일보다 늦습니다.');
    const collectedInstant = timestamp(source.collectedAt);
    const additionalTimes = {};
    let exportedInstant = collectedInstant;
    for (const field of ['collectionStartedAt', 'exportedAt']) {
      if (source[field] == null) continue;
      const instant = timestamp(source[field]);
      if (field === 'collectionStartedAt' && instant > collectedInstant) stop('수집 시작 시각이 수집 완료 시각보다 늦습니다.');
      if (field === 'exportedAt' && instant < collectedInstant) stop('파일 저장 시각이 실제 수집 완료 시각보다 빠릅니다.');
      if (field === 'exportedAt') exportedInstant = instant;
      additionalTimes[field] = source[field];
    }
    const recordCount = integer(source.recordCount, 'recordCount');
    if (!Array.isArray(payload.items) || payload.items.length !== recordCount) stop('recordCount와 실제 응답 행 수가 일치하지 않습니다.');
    if (recordCount > MAX_RECORDS) stop('한 번에 불러올 수 있는 250,000행을 넘었습니다. 조회 기간을 나눠 수집해 주세요.');
    if (!objectLike(source.filters) || typeof source.filters.dtilPrdctClsfcNoNm !== 'string' || Object.keys(source.filters).some(key => key !== 'dtilPrdctClsfcNoNm')) stop('조회 필터 정보가 지원하는 형식과 다릅니다.');
    const commodityNameFilter = source.filters.dtilPrdctClsfcNoNm.trim();
    if (commodityNameFilter.length > 100) stop('세부품명 검색 조건이 문서의 길이 제한을 넘었습니다.');
    if (!Array.isArray(source.segments) || !source.segments.length) stop('조회 구간과 페이지 수집 내역이 없습니다.');

    let expectedStart = start, declaredCount = 0;
    const segments = source.segments.map(segment => {
      if (!objectLike(segment)) stop('조회 구간 정보가 올바르지 않습니다.');
      const from = date(segment.from, '구간 시작일'), to = date(segment.to, '구간 종료일');
      if (from !== expectedStart || to < from || to > end) stop('조회 구간에 누락·중복이 있거나 전체 조회 기간과 일치하지 않습니다.');
      if (to - from >= 31 * DAY) stop('한 조회 구간이 최대 1개월 범위를 넘었습니다.');
      const totalCount = integer(segment.totalCount, '구간 totalCount');
      const receivedCount = integer(segment.receivedCount, '구간 receivedCount');
      const pages = integer(segment.pages, '완료 페이지 수', 1);
      if (receivedCount !== totalCount) stop('모든 결과를 받지 못한 조회 구간이 있습니다.');
      declaredCount += receivedCount;
      if (!Number.isSafeInteger(declaredCount) || declaredCount > MAX_RECORDS) stop('조회 구간의 합계 행 수가 허용 범위를 넘었습니다.');
      expectedStart = to + DAY;
      return { from: segment.from, to: segment.to, totalCount, receivedCount, pages };
    });
    if (expectedStart !== end + DAY || declaredCount !== recordCount) stop('조회 구간의 종료일 또는 합계 행 수가 전체 수집 정보와 일치하지 않습니다.');

    const receivedBySegment = new Array(segments.length).fill(0), observedFields = new Set();
    const rawRows = new Array(recordCount);
    for (let i = 0; i < payload.items.length; i += 1) {
      const item = payload.items[i], number = i + 1;
      if (!objectLike(item)) stop(number + '번째 응답이 물품 객체가 아닙니다.');
      if (Object.keys(item).some(key => !FIELD_SET.has(key))) stop(number + '번째 응답에 문서 1.3에 없는 항목이 있습니다. 원본 응답 형식을 확인해 주세요.');
      for (const field of REQUIRED) if (!own(item, field) || empty(item[field])) stop(number + '번째 응답에 분석 필수 항목이 없습니다: ' + field + '. 빈값을 0 또는 Y로 추정하지 않습니다.');
      const row = Object.create(null);
      for (const field of FIELDS) {
        if (!own(item, field)) continue;
        const value = item[field];
        if (value !== null && typeof value !== 'string' && !(NUMERIC.has(field) && typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)) stop(number + '번째 응답의 항목 형식이 올바르지 않습니다: ' + field + '. 코드와 날짜는 문자열이어야 합니다.');
        observedFields.add(field);
        row['API.' + field] = value;
        if (FIELD_MAP[field]) row[FIELD_MAP[field]] = value;
      }
      // The query itself is defined by receipt date. A row outside that scope
      // is a source discrepancy, not evidence that the missing days were read.
      date(item.dlvrReqRcptDate, number + '번째 접수일');
      let lo = 0, hi = segments.length - 1, found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, segment = segments[mid];
        if (item.dlvrReqRcptDate < segment.from) hi = mid - 1;
        else if (item.dlvrReqRcptDate > segment.to) lo = mid + 1;
        else { found = mid; break; }
      }
      if (found < 0) stop(number + '번째 접수일이 수집 조회 기간 밖에 있습니다.');
      receivedBySegment[found] += 1;
      row._record = number;
      // This is an imported item position, not an original government CSV line.
      row._line = number;
      rawRows[i] = row;
    }
    if (segments.some((segment, i) => receivedBySegment[i] !== segment.receivedCount)) stop('접수일별 실제 응답 행 수가 조회 구간의 수집 내역과 일치하지 않습니다.');

    // Build metadata from known fields only. In particular, never copy a
    // collector's arbitrary configuration, request URL, headers or credentials.
    const metadata = {
      sourceKind: 'procurement-api',
      sourceDateLabel: '납품요구접수일자',
      sourceAmountLabel: 'API 품목금액',
      sourceTimeZone: 'Asia/Seoul',
      importFormat: 'procurement-api-v1',
      specificationVersion: '1.3',
      service: source.service,
      operation: source.operation,
      queryStart: source.queryStart,
      queryEnd: source.queryEnd,
      dateBasis: source.dateBasis,
      queryDateField: source.queryDateField,
      collectedAt: source.collectedAt,
      ...additionalTimes,
      exportDate: new Date(exportedInstant + 9 * 3600000).toISOString().slice(0, 10),
      collectionComplete: true,
      recordCount,
      rawRows: recordCount,
      filters: { dtilPrdctClsfcNoNm: commodityNameFilter },
      segments,
      originalHeaders: FIELDS.filter(field => observedFields.has(field)),
      fieldMap: Object.fromEntries(Object.entries(FIELD_MAP).filter(([, target]) => target)),
      rowReferenceLabel: 'API 수집 파일의 응답 순번',
      mergePolicy: 'independent-only',
      csvReconciliation: 'not-verified',
      sourceNotice: 'API 접수일과 품목별 금액으로 분석한 별도 자료입니다. 기존 CSV와 금액·날짜 기준을 대조하기 전에는 합치지 않습니다.',
      coverageNotice: '완료 여부는 파일에 기록된 조회 구간·페이지 수·건수를 검증한 결과입니다. 전체 등록업체나 전체 시장의 포함을 증명하지 않습니다.'
    };
    return { rawRows, metadata };
  }

  root.ProcurementApiImport = Object.freeze({ prepare });
})(globalThis);
