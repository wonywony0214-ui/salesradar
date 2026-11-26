(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const label = date => String(date || '').replace(/-/g, '.');
  const short = name => String(name || '').replace(/주식회사\s*/g, '').replace(/\(주\)/g, '').trim();
  const monthEnd = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  function monthRange(metadata, month) {
    const anchor = metadata.queryEnd || metadata.observedEnd;
    const to = anchor && anchor.slice(0, 7) === month ? anchor : monthEnd(month);
    return {from: month + '-01', to};
  }
  function monthList(metadata, from, to) {
    const first = [metadata.queryStart, metadata.observedStart, from].filter(Boolean).sort()[0];
    const last = [metadata.queryEnd, metadata.observedEnd, to].filter(Boolean).sort().pop();
    if (!first || !last) return [];
    const a = new Date(first.slice(0, 7) + '-01T00:00:00Z'), b = new Date(last.slice(0, 7) + '-01T00:00:00Z');
    const months = [];
    while (a <= b) { months.push(a.toISOString().slice(0, 7)); a.setUTCMonth(a.getUTCMonth() + 1); if (months.length > 2400) break; }
    return months.slice(-24);
  }
  function render(context) {
    const {analysis, view, ownId, ownName, supplierIds, periodPreset, from, to, region, companyMulti} = context;
    if (!analysis) return;
    const metadata = analysis.metadata;
    $('period-anchor').textContent = '자료 기준일 ' + label(metadata.queryEnd || metadata.observedEnd);
    document.querySelectorAll('[data-period]').forEach(button => {
      const active = button.dataset.period === periodPreset;
      button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
    });
    $('month-buttons').innerHTML = monthList(metadata, from, to).map(month => {
      const range = monthRange(metadata, month);
      const outside = !metadata.queryStart || !metadata.queryEnd || month < metadata.queryStart.slice(0, 7) || month > metadata.queryEnd.slice(0, 7);
      const active = periodPreset === 'month:' + month;
      return `<button class="slicer-button month-button ${active ? 'active' : ''} ${outside ? 'outside' : ''}" data-month="${month}" aria-pressed="${active}" title="${label(range.from)} ~ ${label(range.to)}${outside ? ' · 원본 조회범위 밖' : ''}">${month.slice(2, 4)}년 ${Number(month.slice(5))}월${outside ? '<small>조회범위 밖</small>' : ''}</button>`;
    }).join('');
    const options = view?.supplierOptions || [];
    const ids = [...new Set([ownId, ...supplierIds, ...options.slice(0, 5).map(s => s.id)])];
    const lookup = new Map(analysis.catalogs.suppliers.map(s => [s.id, s]));
    $('supplier-buttons').innerHTML = `<button class="slicer-button ${supplierIds.length ? '' : 'active'}" data-supplier="all" aria-pressed="${!supplierIds.length}">전체 업체</button>` + ids.map(id => {
      const supplier = lookup.get(id), name = supplier?.name || (id === ownId ? ownName : id), active = supplierIds.includes(id);
      return `<button class="slicer-button company-slicer ${active ? 'active' : ''}" data-supplier="${esc(id)}" aria-pressed="${active}" title="${esc(name)} · ${esc(id)}">${esc(short(name))}${id === ownId ? '<small>기준업체</small>' : ''}</button>`;
    }).join('');
    $('company-multi').checked = companyMulti;
    const companies = supplierIds.length ? supplierIds.map(id => lookup.get(id)?.name || (id === ownId ? ownName : id)).join(' + ') : '전체 업체';
    const period = from || to ? `${label(from) || '시작 제한 없음'} ~ ${label(to) || '종료 제한 없음'}` : '파일 전체 기간';
    $('active-filters').innerHTML = `<span><b>기간</b> ${esc(period)}</span><span><b>실적 업체</b> ${esc(companies)}</span><span><b>지역</b> ${esc(region === '전체' ? '전국' : region)}</span>`;
    const coverage = view?.summary.coverage;
    const outside = coverage && coverage.status !== 'full';
    $('period-coverage').classList.toggle('limited', !!outside);
    $('period-coverage').textContent = outside ? coverage.message + ' 조회범위 밖의 월을 0원 실적으로 해석하지 마세요.' : '선택한 기간의 파일 내 기록을 집계합니다. 최근 3개월은 자료 기준월을 포함하며, 직전 3개월은 기준월을 제외한 완료된 달입니다.';
    $('supplier-help').textContent = '버튼을 누르면 해당 업체의 실적만 표시합니다. 여러 업체를 비교하려면 복수 선택을 켜세요. 금액 비중과 시장 순위는 전체 공급업체 기준을 유지합니다.';
  }
  globalThis.ProcurementSlicers = {render, monthRange};
})();
