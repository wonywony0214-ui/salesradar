(function () {
 'use strict';
 const $=id=>document.getElementById(id);
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const integer=n=>Number(n||0).toLocaleString('ko-KR');
 const money=n=>integer(n)+'원';
 const pct=n=>Number(n)>0&&Number(n)<.01?'<0.01%':Number(n||0).toFixed(2)+'%';
 const iso=s=>/^\d{8}$/.test(String(s))?String(s).slice(0,4)+'-'+String(s).slice(4,6)+'-'+String(s).slice(6,8):String(s||'');
 const dateLabel=s=>iso(s).replace(/-/g,'.');
 const shortName=s=>String(s||'').replace(/주식회사\s*/g,'').replace(/\(주\)/g,'').trim();
 const statusText=s=>({candidate:'기준업체 이력 미확인',own:'기준업체 거래',both:'기준·타사 공통'}[s]||'확인 필요');
 const config=JSON.parse($('embedded-data').textContent);
 const state={analysis:null,view:null,ownStats:null,tab:'catalog',commodity:'',ownId:'1248167679',ownName:'옵티시스 주식회사',groupBy:'supplier',supplierIds:[],periodPreset:'all',companyMulti:false,companyMode:'own',trendMode:'final',pages:{catalog:1,ranking:1,lead:1,company:1},dataset:null,detail:null,busy:false,valid:true,refreshId:0};
 const titles={catalog:['어떤 품목을 분석할까요?','품목을 클릭하면 해당 시장의 업체 순위와 영업 후보기관을 확인할 수 있습니다.'],overview:['공급 현황에서 영업 기회를 찾습니다.','선택 품목의 조달 납품요구금액과 기준업체의 공급 현황을 비교합니다.'],rankings:['업체별 공급 규모를 비교합니다.','업체를 누르면 거래기관과 품목별 근거 내역을 확인할 수 있습니다.'],leads:['선택 품목의 영업 후보기관','기준업체의 해당 품목 거래 이력과 다른 품목의 거래관계를 함께 확인하세요.'],method:['숫자의 출처와 계산 기준','자료의 조회 범위, 변경 내역 처리 방식과 분석의 한계를 확인하세요.']};
 const workerURL=URL.createObjectURL(new Blob([$('engine-source').textContent,'\n',$('api-import-source').textContent,'\n',$('worker-source').textContent],{type:'text/javascript'}));
 const worker=new Worker(workerURL);URL.revokeObjectURL(workerURL);
 let requestId=0;const jobs=new Map();
 worker.onmessage=event=>{const m=event.data;if(m.progress){$('loading-detail').textContent=m.progress;return;}const job=jobs.get(m.id);if(!job)return;jobs.delete(m.id);m.error?job.reject(new Error(m.error)):job.resolve(m.result);};
 worker.onerror=event=>{const error=new Error(event.message||'분석 작업을 실행하지 못했습니다. 페이지를 새로 열어 주세요.');for(const job of jobs.values())job.reject(error);jobs.clear();busy(false);notify(error.message,true);};
 function rpc(action,input={}){return new Promise((resolve,reject)=>{const id=++requestId;jobs.set(id,{resolve,reject});worker.postMessage({id,action,...input});});}
 function busy(value,title='분석 범위를 계산하고 있습니다'){state.busy=value;document.body.classList.toggle('is-loading',value);$('loading').hidden=!value;$('loading-title').textContent=title;if(value)$('loading-detail').textContent='선택한 자료와 조건을 반영하고 있습니다.';$('dataset-select').disabled=value;}
 function setViewValid(value){state.valid=value;['export-results','export-leads','export-monthly','detail-export'].forEach(id=>$(id).disabled=!value);}
 function notify(text,error=false){$('message').textContent=text;$('message').className=error?'message':'message success';$('message').hidden=false;}
 function toast(text){$('toast').textContent=text;$('toast').hidden=false;setTimeout(()=>$('toast').hidden=true,3500);}
 function amountParts(n){const value=Number(n||0),abs=Math.abs(value);if(abs>=1e12)return[(value/1e12).toLocaleString('ko-KR',{maximumFractionDigits:2,minimumFractionDigits:2}),'조 원'];if(abs>=1e8)return[(value/1e8).toLocaleString('ko-KR',{maximumFractionDigits:2,minimumFractionDigits:2}),'억 원'];if(abs>=1e4)return[(value/1e4).toLocaleString('ko-KR',{maximumFractionDigits:1}),'만 원'];return[integer(value),'원'];}
 function compact(n){return amountParts(n).join('');}
 function isApi(){return state.analysis?.metadata.sourceKind==='procurement-api';}
 function sourceDateLabel(){return isApi()?'납품요구접수일자':'납품요구일자';}
 function sourceAmountLabel(){return isApi()?'API 품목금액':'납품금액';}
 function sourceFlowLabel(){return isApi()?'API 품목별 증감금액':'품목별 납품증감금액';}
 function currentCommodity(){return state.analysis?.catalogs.commodities.find(c=>c.id===state.commodity);}
 function commodityName(){const c=currentCommodity();return c?(c.names?.length>1?c.names.join(' / '):c.name):'불러온 전체 품목';}
 function filters(){return{commodity:state.commodity,ownId:state.ownId,groupBy:state.groupBy,supplierIds:state.supplierIds,from:$('date-from').value,to:$('date-to').value,region:$('region-select').value};}
 function clearSearches(){['ranking-search','lead-search'].forEach(id=>$(id).value='');state.pages.ranking=1;state.pages.lead=1;state.detail=null;if($('detail-dialog').open)$('detail-dialog').close();}
 function fillDatasetOptions(){$('dataset-select').innerHTML=config.datasets.map(d=>`<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');}
 async function loadDataset(entry){
   if(!entry)return;busy(true,'선택한 자료를 불러오고 있습니다');$('message').hidden=true;
   try{const result=await rpc('loadPack',config.embeddedPacked?{base64:config.embeddedPacked,ownId:state.ownId}:{url:new URL(entry.path,location.href).href,ownId:state.ownId});state.dataset=entry;finishLoad(result);$('dataset-select').value=entry.id;await setTab('catalog',false);}
   catch(error){notify(error.message,true);if(state.dataset)$('dataset-select').value=state.dataset.id;}
   finally{busy(false);}
 }
 function finishLoad(result){
   state.analysis=result;state.ownStats=result.ownStats;state.view=null;state.commodity='';state.groupBy='supplier';state.supplierIds=[];state.periodPreset='all';state.companyMulti=false;state.trendMode='final';state.pages={catalog:1,ranking:1,lead:1,company:1};setViewValid(true);state.detail=null;
   state.ownName=result.catalogs.suppliers.find(x=>x.id===state.ownId)?.name||state.ownName;
   const firstDate=[result.metadata.queryStart,result.metadata.observedStart].filter(Boolean).sort()[0]||'',lastDate=[result.metadata.queryEnd,result.metadata.observedEnd].filter(Boolean).sort().pop()||'';
   $('date-from').value='';$('date-to').value='';$('date-from').min='';$('date-to').min='';$('date-from').max=lastDate;$('date-to').max=lastDate;
   $('region-select').innerHTML='<option value="전체">전국</option>';
   $('catalog-search').value='';$('catalog-own').checked=false;clearSearches();$('lead-status').value='candidate';$('ranking-search').value='';
   $('source-range').textContent=(dateLabel(result.metadata.queryStart)||'미기재')+' ~ '+(dateLabel(result.metadata.queryEnd)||'미기재');
   $('export-date').textContent=isApi()?'API 수집 '+new Date(result.metadata.collectedAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'출력일 '+(dateLabel(result.metadata.exportDate)||'미기재');
   $('footer-source').textContent='출처: '+result.metadata.filename;
   updateScope();
 }
 function updateScope(){
   if(!state.analysis)return;
   const s=state.analysis.summary,m=state.analysis.metadata;
   $('selected-commodity').textContent=commodityName();$('sidebar-commodity').textContent=commodityName();$('sidebar-code').textContent=state.commodity||integer(s.observedCommodities||state.analysis.catalogs.commodities.length)+'개 관측 품목';$('breadcrumb-scope').textContent=state.commodity?commodityName():'전체 품목';$('selected-company').textContent=state.ownName;
   const first=`${integer(s.rawRows)}행 · ${integer(s.observedCommodities||state.analysis.catalogs.commodities.length)}개 품목 · ${integer(s.observedSuppliers||state.analysis.catalogs.suppliers.length)}개 공급업체가 등장하는 자료입니다.`;
   const dates=(s.outsideQueryRows||m.outsideQueryRows)?` 조회조건 밖의 납품요구일자 ${integer(s.outsideQueryRows||m.outsideQueryRows)}행도 보존했습니다. 날짜를 비우면 파일 전체를 집계합니다.`:' 날짜를 비우면 파일 전체를 집계합니다.';
   $('coverage-note').textContent=first+dates+' 모든 등록업체의 명부나 기업 전체 매출을 뜻하지 않습니다.';
   const sourceNote=$('api-source-note');sourceNote.hidden=!isApi();
   if(isApi())sourceNote.textContent='API 수집 자료 · 날짜 기준: 납품요구접수일자 · 금액 기준: 품목금액(prdctAmt), 품목별 증감(incdecAmt). 세부품명 검색: '+(m.filters?.dtilPrdctClsfcNoNm||'제한 없음')+'. 기존 CSV와는 별도 자료이며, 금액·날짜의 동일성은 실제 기록 대조가 필요합니다.';
   document.querySelector('label[for="date-from"]').textContent=(isApi()?'접수일':'기록일')+' 시작 · 비우면 전체';
   document.querySelector('label[for="date-to"]').textContent=(isApi()?'접수일':'기록일')+' 종료 · 비우면 전체';
 }
 async function refresh(){
   if(!state.analysis)return;
   const f=filters();if(f.from&&f.to&&f.from>f.to){setViewValid(false);notify('시작일은 종료일보다 빠르거나 같아야 합니다. 결과를 갱신하지 않았으므로 날짜를 확인해 주세요.',true);return;}
   setViewValid(false);$('message').hidden=true;
   const id=++state.refreshId;busy(true);
   try{const view=await rpc('view',{filters:f});if(id!==state.refreshId)return;state.view=view;setViewValid(true);state.ownStats=view.ownStats;state.view.candidates=view.institutions.filter(r=>r.ownStatus==='candidate');
     const selected=$('region-select').value;$('region-select').innerHTML='<option value="전체">전국</option>'+view.regions.filter(r=>r!=='전체').map(r=>`<option value="${esc(r)}">${esc(r)}</option>`).join('');$('region-select').value=[...$('region-select').options].some(o=>o.value===selected)?selected:'전체';
     updateScope();renderActive();
   }catch(error){if(id===state.refreshId){setViewValid(false);notify('분석을 갱신하지 못했습니다. '+error.message,true);}}finally{if(id===state.refreshId)busy(false);}
 }
 async function setTab(tab,calculate=true){
   if(!titles[tab])return;state.tab=tab;
   document.querySelectorAll('.content-panel').forEach(el=>el.hidden=el.id!=='view-'+tab);document.querySelectorAll('[data-nav]').forEach(el=>el.classList.toggle('active',el.dataset.nav===tab));
   $('page-title').textContent=titles[tab][0];$('page-description').textContent=titles[tab][1];$('analysis-filters').hidden=tab==='catalog'||tab==='method';$('slicer-panel').hidden=tab==='catalog'||tab==='method';
   history.replaceState(null,'','#'+tab);window.scrollTo({top:0,behavior:'instant'});
   if(!state.analysis)return;
   if(tab==='catalog'||tab==='method')renderActive();else if(calculate)await refresh();else if(state.view)renderActive();
 }
 function renderSlicers(){if(!state.analysis)return;globalThis.ProcurementSlicers.render({analysis:state.analysis,view:state.view,ownId:state.ownId,ownName:state.ownName,supplierIds:state.supplierIds,periodPreset:state.periodPreset,companyMulti:state.companyMulti,from:$('date-from').value,to:$('date-to').value,region:$('region-select').value});}
 function renderActive(){
   renderMetrics();
   if(state.tab==='catalog')renderCatalog();
   if(state.tab==='overview'){
     renderRankChart();renderTrend();const selected=state.supplierIds.length>0;
     $('lead-preview-title').textContent=selected?'선택 업체의 거래 수요기관':'먼저 확인할 영업 후보기관';
     $('lead-preview-description').textContent=selected?'기간·품목·업체 필터가 반영된 최종금액순':'선택 품목에서 기준업체 공급 이력 미확인 · 선택 조건의 금액순';
     $('lead-preview').innerHTML=institutionTable((selected?state.view.institutions:state.view.candidates).slice(0,5),true);
   }
   if(state.tab==='rankings')renderRankTable();if(state.tab==='leads')renderLeads();if(state.tab==='method')renderMethod();
   if(state.tab!=='catalog'&&state.tab!=='method')renderSlicers();
   document.querySelectorAll('[data-group]').forEach(b=>b.classList.toggle('active',b.dataset.group===state.groupBy));
 }
 async function applyPeriod(kind){const range=globalThis.ProcurementEngine.periodRange(state.analysis.metadata,kind);state.periodPreset=kind;$('date-from').value=range.from;$('date-to').value=range.to;clearSearches();await refresh();}
 async function applyMonth(month){const range=globalThis.ProcurementSlicers.monthRange(state.analysis.metadata,month);state.periodPreset='month:'+month;$('date-from').value=range.from;$('date-to').value=range.to;clearSearches();await refresh();}
 async function applySupplier(id){
   if(id==='all')state.supplierIds=[];
   else if(state.companyMulti)state.supplierIds=state.supplierIds.includes(id)?state.supplierIds.filter(x=>x!==id):[...state.supplierIds,id];
   else state.supplierIds=state.supplierIds.length===1&&state.supplierIds[0]===id?[]:[id];
   clearSearches();$('lead-status').value=state.supplierIds.length?'all':'candidate';
   if($('company-dialog').open)$('company-dialog').close();await refresh();
 }
 function showCompanyPicker(mode){if(state.busy||!state.analysis)return;state.companyMode=mode;const filtering=mode==='filter';$('company-title').textContent=filtering?'실적을 표시할 업체 선택':'분석 기준업체 선택';$('company-eyebrow').textContent=filtering?'표와 그래프에 적용할 회사':'영업 레이더의 비교 기준';$('company-picker-note').textContent=filtering?'선택하면 이 업체의 실적만 표와 그래프에 표시합니다. 복수 선택을 켠 경우 기존 선택에 추가합니다.':'파일에 등장한 공급업체 중에서 선택합니다. 기준업체를 바꾸면 비교 금액과 영업 후보기관이 다시 계산됩니다.';$('company-search').value='';state.pages.company=1;renderCompanyPicker();$('company-dialog').showModal();$('company-search').focus();}

 function metric(label,value,unit,note,accent='',exact=''){return`<article class="metric ${accent}"${exact?` title="${esc(exact)}"`:''}><div class="metric-label">${esc(label)}</div><div class="metric-value">${value}<small>${unit}</small></div><div class="metric-sub">${note}</div></article>`;}
 function renderMetrics(){
   if(!state.analysis)return;
   const all=state.analysis.summary,own=state.ownStats;
   if(state.tab==='catalog'||state.tab==='method'){
     const amount=amountParts(all.finalAmount);
     $('metrics').innerHTML=metric('자료 전체 최종 유효금액',amount[0],amount[1],integer(all.activeOrders)+'개 납품요구','',money(all.finalAmount))+
       metric('조회된 세부품명',integer(all.observedCommodities||state.analysis.catalogs.commodities.length),'개','양수 최종금액 '+integer(all.activeCommodities)+'개')+
       metric('조회된 공급업체',integer(all.observedSuppliers||state.analysis.catalogs.suppliers.length),'개','양수 최종금액 '+integer(all.activeSuppliers)+'개')+
       metric('기준업체 거래 품목',integer(own.commodityCount),'개',esc(shortName(state.ownName))+' · '+compact(own.amount),'accent',money(own.amount));
     return;
   }
   if(!state.view)return;
   const s=state.view.summary,amount=amountParts(s.amount),ownAmount=amountParts(s.ownAmount),cross=state.view.candidates.filter(x=>x.crossSell).length,filtered=state.supplierIds.length>0;
   $('metrics').innerHTML=metric('선택 범위 최종 유효금액',amount[0],amount[1],integer(s.orders)+'개 납품요구','',money(s.amount))+
      (filtered?metric('선택 업체의 금액 비중',pct(s.marketAmount?s.amount/s.marketAmount*100:0),'','같은 품목·기간·지역의 전체 업체 대비','accent'):metric(shortName(state.ownName)+' 금액',ownAmount[0],ownAmount[1],'선택 범위 금액 비중 <strong>'+pct(s.ownShare)+'</strong>','accent',money(s.ownAmount)))+
      metric('공급업체 / 수요기관',integer(s.suppliers)+' <small>/</small> '+integer(s.institutions),'개','양수 최종금액 기준')+
      metric('영업 후보기관',integer(state.view.candidates.length),'개','다른 품목 거래 있음 '+integer(cross)+'개','accent');
 }
 function catalogItems(){const q=$('catalog-search').value.trim().toLowerCase();let list=state.analysis.catalogs.commodities.filter(c=>!q||[c.id,c.name,...(c.names||[])].join(' ').toLowerCase().includes(q));if($('catalog-own').checked)list=list.filter(c=>(state.ownStats.amounts[c.id]||0)>0);const sort=$('catalog-sort').value;return[...list].sort((a,b)=>sort==='name'?a.name.localeCompare(b.name,'ko'):sort==='suppliers'?b.suppliers-a.suppliers||b.amount-a.amount:b.amount-a.amount);}
 function pagination(kind,list,size=25){const count=Math.max(1,Math.ceil(list.length/size));state.pages[kind]=Math.max(1,Math.min(state.pages[kind],count));$(kind+'-page').textContent=state.pages[kind]+' / '+integer(count);$(kind+'-prev').disabled=state.pages[kind]===1;$(kind+'-next').disabled=state.pages[kind]===count;return list.slice((state.pages[kind]-1)*size,state.pages[kind]*size);}
 function renderCatalog(){const list=catalogItems();$('catalog-count').textContent=integer(list.length)+'개 품목';const rows=pagination('catalog',list);
   $('catalog-table').innerHTML=rows.length?`<table><thead><tr><th>세부품명 / 코드</th><th class="num">최종 유효금액</th><th class="num">공급업체</th><th class="num">수요기관</th><th class="num">기준업체 금액</th></tr></thead><tbody>${rows.map(c=>`<tr class="${c.id===state.commodity?'highlight':''}"><td><button class="name-button" data-commodity="${esc(c.id)}">${esc(c.name)}</button><span class="cell-sub">${esc(c.id)}${c.names?.length>1?' · 원문 명칭: '+esc(c.names.join(' / ')):''}</span></td><td class="num" title="${money(c.amount)}"><strong>${compact(c.amount)}</strong></td><td class="num">${integer(c.suppliers)}개</td><td class="num">${integer(c.institutions)}개</td><td class="num catalog-own-amount" title="${money(state.ownStats.amounts[c.id]||0)}">${compact(state.ownStats.amounts[c.id]||0)}</td></tr>`).join('')}</tbody></table>`:'<div class="empty">검색 조건에 맞는 품목이 없습니다. 품목명 또는 코드를 바꿔 보세요.</div>';
 }
 async function selectCommodity(id){if(state.commodity!==id){state.commodity=id;clearSearches();state.groupBy='supplier';}updateScope();await setTab('overview');}
 function renderRankChart(){const ranks=state.view.rankings,top=ranks.slice(0,8),max=Math.max(1,...top.map(r=>r.amount)),criterion=state.groupBy==='supplier'?'공급업체':'품목명 표기';$('rank-chart-note').textContent=criterion+'별 최종 유효금액 · '+(state.supplierIds.length?'선택 업체만 표시':'상위 8개');
   const rank=state.view.summary.marketOwnRank??state.view.summary.ownRank??state.view.summary.rank;
   $('rank-callout').innerHTML=state.supplierIds.length?`선택한 ${integer(state.supplierIds.length)}개 업체의 실적입니다. 순위와 비중은 같은 품목·기간·지역의 전체 공급업체 기준입니다.`:state.groupBy==='brand'?'품목명 표기는 참고 정보입니다. 기준업체가 취급한 표기를 그 업체 소유의 브랜드로 보지 않습니다.':rank?`${esc(shortName(state.ownName))}의 공급업체 순위는 <strong>${integer(rank)}위</strong>입니다.`:`선택 조건에서 ${esc(shortName(state.ownName))}의 양수 최종금액이 확인되지 않습니다.`;
   $('rank-chart').innerHTML=top.length?top.map(r=>`<button class="bar-row ${r.isOwn?'own':''}" data-detail-type="rank" data-detail-id="${esc(r.id)}" title="${esc(r.name)}: ${money(r.amount)}"><span class="bar-label">${esc(shortName(r.name))}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.max(.8,r.amount/max*100)}%"></span></span><span class="bar-amount">${compact(r.amount)}</span></button>`).join(''):'<div class="empty">선택 조건에 해당하는 데이터가 없습니다.</div>';
 }
 function renderTrend(){
   const monthly=state.view.monthly,final=state.trendMode==='final',key=final?'finalAmount':'amount',ownKey=final?'ownFinalAmount':'ownAmount',countKey=final?'finalRecordCount':'recordCount',filtered=state.supplierIds.length>0;
   const amountLabel=final?'최종 유효금액':'품목별 순증감금액';
   $('flow-amount').textContent=compact(final?state.view.summary.amount:state.view.summary.flowAmount);$('trend-own-name').textContent=shortName(state.ownName);
   $('trend-total-label').textContent='선택 범위 '+(final?'최종금액':'순증감');$('trend-selection-name').textContent=filtered?'선택 업체 합계':'전체 공급업체';$('trend-own-legend').hidden=filtered;
   document.querySelectorAll('[data-trend]').forEach(button=>{const active=button.dataset.trend===state.trendMode;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
   const coverageLabel=m=>({full:'조회범위 내',partial:'일부 기간',outside:'조회범위 밖',unknown:'범위 미확인'}[m.coverage]||'범위 미확인');
   $('monthly-table').innerHTML=monthly.length?`<table><thead><tr><th>월</th><th class="num">최종금액</th><th class="num">순증감</th><th>자료 범위</th></tr></thead><tbody>${monthly.map(m=>`<tr><td>${m.month}</td><td class="num">${m.finalRecordCount?money(m.finalAmount):'기록 없음'}</td><td class="num">${m.recordCount?money(m.amount):'기록 없음'}</td><td>${coverageLabel(m)}</td></tr>`).join('')}</tbody></table>`:'<div class="empty">표시할 기록이 없습니다.</div>';
   if(!monthly.length||!monthly.some(m=>m[countKey]>0)){$('trend-unit').textContent=amountLabel;$('trend-chart').innerHTML='<div class="empty">선택한 조건에 해당하는 기록이 없습니다.</div>';return;}
   const values=monthly.flatMap(m=>filtered?[m[key]||0]:[m[key]||0,m[ownKey]||0]),maxAbs=Math.max(1,...values.map(Math.abs)),unit=maxAbs>=1e9?1e8:1e6;
   $('trend-unit').textContent=amountLabel+' · 단위: '+(unit===1e8?'억 원':'백만 원');
   const scaled=values.map(v=>v/unit),min=Math.min(0,...scaled),max=Math.max(1,...scaled),rough=(max-min)/4,exp=10**Math.floor(Math.log10(rough)),step=[1,2,5,10].find(v=>v*exp>=rough)*exp,low=Math.floor(min/step)*step,high=Math.ceil(max/step)*step;
   const width=600,height=300,pad={l:72,r:28,t:24,b:62},x=i=>pad.l+(monthly.length===1?(width-pad.l-pad.r)/2:i/(monthly.length-1)*(width-pad.l-pad.r)),y=v=>height-pad.b-(v-low)/(high-low||1)*(height-pad.t-pad.b);
   let grid='';for(let v=low;v<=high+step/10;v+=step)grid+=`<line x1="${pad.l}" x2="${width-pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e5ebf2"/><text x="${pad.l-10}" y="${y(v)+4}" text-anchor="end" fill="#71839b">${v.toLocaleString('ko-KR',{maximumFractionDigits:1})}</text>`;
   const path=field=>{let d='',connected=false;monthly.forEach((m,i)=>{if(!m[countKey]){connected=false;return;}d+=(connected?' L':' M')+x(i)+','+y((m[field]||0)/unit);connected=true;});return d;};
   const circles=monthly.map((m,i)=>!m[countKey]?'':`<circle cx="${x(i)}" cy="${y((m[key]||0)/unit)}" r="4.5" fill="#fff" stroke="#4b77cb" stroke-width="2"><title>${m.month} ${filtered?'선택 업체':'전체 업체'} ${money(m[key])} · ${coverageLabel(m)}</title></circle>${filtered?'':`<circle cx="${x(i)}" cy="${y((m[ownKey]||0)/unit)}" r="3" fill="#009a95"><title>${m.month} 기준업체 ${money(m[ownKey])}</title></circle>`}`).join('');
   const interval=Math.max(1,Math.ceil(monthly.length/12)),labels=monthly.map((m,i)=>i%interval!==0&&i!==monthly.length-1?'':`<text x="${x(i)}" y="${height-33}" text-anchor="middle" fill="#526a89">${monthly.length>12?m.month.slice(2):Number(m.month.slice(5))+'월'}</text>${m.coverage==='outside'?`<text x="${x(i)}" y="${height-12}" text-anchor="middle" fill="#9b6a25">범위 밖</text>`:!m[countKey]?`<text x="${x(i)}" y="${height-12}" text-anchor="middle" fill="#8293a8">기록 없음</text>`:''}`).join('');
   $('trend-chart').innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${amountLabel}. ${monthly.map(m=>m.month+' '+(m[countKey]?money(m[key]):'기록 없음')+' '+coverageLabel(m)).join(', ')}">${grid}<path d="${path(key)}" fill="none" stroke="#4b77cb" stroke-width="2.5"/>${filtered?'':`<path d="${path(ownKey)}" fill="none" stroke="#009a95" stroke-width="2.5"/>`}${circles}${labels}</svg>`;
 }

 function rankItems(){const q=$('ranking-search').value.trim().toLowerCase();return state.view.rankings.filter(r=>!q||[r.name,r.id].join(' ').toLowerCase().includes(q));}
 function renderRankTable(){const list=rankItems();$('ranking-count').textContent=integer(list.length)+'개 '+(state.groupBy==='supplier'?'공급업체':'품목명 표기');const rows=pagination('ranking',list);
   $('ranking-table').innerHTML=rows.length?`<table><thead><tr><th>순위</th><th>${state.groupBy==='supplier'?'공급업체':'품목명 표기'}</th><th class="num">최종 유효금액</th><th class="num">금액 비중</th><th class="num">납품요구</th><th class="num">수요기관</th><th class="num">${state.groupBy==='supplier'?'품목 수':'공급업체 수'}</th></tr></thead><tbody>${rows.map(r=>`<tr class="${r.isOwn?'highlight':''}"><td class="rank-num">${integer(r.rank)}</td><td><button class="name-button" data-detail-type="rank" data-detail-id="${esc(r.id)}">${esc(r.name)}</button>${r.isOwn?' <span class="tag teal">기준업체</span>':''}${state.groupBy==='brand'&&r.carriesBrand?' <span class="tag gray">기준업체 취급 표기</span>':''}${state.groupBy==='supplier'?'<span class="cell-sub">'+esc(r.id)+'</span>':''}</td><td class="num"><strong>${money(r.amount)}</strong></td><td class="num">${pct(r.share)}</td><td class="num">${integer(r.orders)}건</td><td class="num">${integer(r.institutions)}개</td><td class="num">${integer(state.groupBy==='supplier'?r.productCount:r.supplierNames.length)}개</td></tr>`).join('')}</tbody></table>`:'<div class="empty">검색 조건에 해당하는 결과가 없습니다.</div>';
 }
 function institutionTable(items,preview=false){if(!items.length)return'<div class="empty">선택 조건에 해당하는 기관이 없습니다.</div>';return`<table><thead><tr><th>수요기관</th><th>공급업체</th><th class="num">최종 유효금액</th><th class="num">요구 건수</th>${preview?'':'<th>최근 기록일</th><th>거래 이력</th>'}</tr></thead><tbody>${items.map(r=>`<tr><td><button class="name-button" data-detail-type="institution" data-detail-id="${esc(r.id)}">${esc(r.name)}</button><span class="cell-sub">${esc(r.region)}${r.crossSell?' · <span class="tag cross">다른 품목 거래 있음</span>':''}</span></td><td>${esc(r.supplierNames.map(shortName).slice(0,2).join(', '))}${r.supplierNames.length>2?' 외 '+(r.supplierNames.length-2)+'개사':''}</td><td class="num" title="${money(r.amount)}"><strong>${compact(r.amount)}</strong></td><td class="num">${integer(r.orders)}건</td>${preview?'':`<td style="white-space:nowrap">${dateLabel(r.lastDate)}</td><td><span class="tag ${r.ownStatus==='candidate'?'':r.ownStatus==='both'?'amber':'teal'}">${statusText(r.ownStatus)}</span></td>`}</tr>`).join('')}</tbody></table>`;}
 function leadItems(){const q=$('lead-search').value.trim().toLowerCase(),status=$('lead-status').value,sort=$('lead-sort').value;let rows=state.view.institutions.filter(r=>status==='all'||(status==='own'?r.ownStatus!=='candidate':status==='cross'?r.crossSell:r.ownStatus===status));if(q)rows=rows.filter(r=>[r.name,r.region,...r.supplierNames,...r.brandNames].join(' ').toLowerCase().includes(q));return[...rows].sort((a,b)=>sort==='orders'?b.orders-a.orders||b.amount-a.amount:sort==='recent'?b.lastDate.localeCompare(a.lastDate)||b.amount-a.amount:b.amount-a.amount);}
 function renderLeads(){const list=leadItems();$('lead-count').textContent=integer(list.length)+'개 기관';$('lead-table').innerHTML=institutionTable(pagination('lead',list,20));}
 function companyItems(){const q=$('company-search').value.trim().toLowerCase();return state.analysis.catalogs.suppliers.filter(c=>!q||[c.name,c.id].join(' ').toLowerCase().includes(q)).sort((a,b)=>b.amount-a.amount);}
 function renderCompanyPicker(){const list=companyItems(),rows=pagination('company',list,15);$('company-table').innerHTML=rows.length?`<table><thead><tr><th>공급업체</th><th class="num">자료 내 최종금액</th><th class="num">관측 품목</th></tr></thead><tbody>${rows.map(c=>`<tr class="${(state.companyMode==='filter'?state.supplierIds.includes(c.id):c.id===state.ownId)?'highlight':''}"><td><button class="company-pick" data-pick-company="${esc(c.id)}">${esc(c.name)}<span class="company-id">${esc(c.id)}</span></button></td><td class="num" title="${money(c.amount)}">${compact(c.amount)}</td><td class="num">${integer(c.commodityCount)}개</td></tr>`).join('')}</tbody></table>`:'<div class="empty">해당 업체가 이 파일에 등장하지 않습니다.</div>';}
 async function selectCompany(id){const company=state.analysis.catalogs.suppliers.find(c=>c.id===id);if(!company)return;state.ownId=id;state.ownName=company.name;clearSearches();if($('company-dialog').open)$('company-dialog').close();updateScope();if(state.tab==='catalog'||state.tab==='method'){busy(true);try{state.ownStats=await rpc('ownStats',{ownId:id});renderActive();}finally{busy(false);}}else await refresh();}
 function renderMethod(){const a=state.analysis,s=a.summary,m=a.metadata,api=isApi(),dateName=sourceDateLabel(),amountName=sourceAmountLabel(),flowName=sourceFlowLabel();
   $('method-content').innerHTML=`<section class="method-section method-grid"><dl><dt>원본 파일</dt><dd>${esc(m.filename)}</dd><dt>${api?'API 기능':'보고서'}</dt><dd>${api?'getDlvrReqDtlInfoList':'UI-ADOXAA-038R'}</dd><dt>원본 조회조건</dt><dd>${dateLabel(m.queryStart)||'미기재'} ~ ${dateLabel(m.queryEnd)||'미기재'}</dd><dt>실제 기록일</dt><dd>${dateLabel(m.observedStart)} ~ ${dateLabel(m.observedEnd)}</dd><dt>날짜 기준</dt><dd>${dateName}${api?' (dlvrReqRcptDate)':''}</dd>${api?`<dt>수집 시각</dt><dd>${esc(m.collectionStartedAt||m.collectedAt)} ~ ${esc(m.collectedAt)}</dd><dt>세부품명 검색</dt><dd>${esc(m.filters?.dtilPrdctClsfcNoNm||'제한 없음')}</dd>`:''}</dl><dl><dt>원본 / 최종행</dt><dd>${integer(s.rawRows)} / ${integer(s.finalRows)}행</dd><dt>최종금액 0원</dt><dd>${integer(s.zeroFinalRows)}행</dd><dt>관측 품목 / 업체</dt><dd>${integer(s.observedCommodities)} / ${integer(s.observedSuppliers)}개</dd><dt>관측 수요기관</dt><dd>${integer(s.observedInstitutions)}개</dd><dt>조회조건 밖 날짜</dt><dd>${integer(s.outsideQueryRows||0)}행</dd></dl></section>
   <section class="method-section"><h3>‘매출·금액 분석’에서 사용하는 금액</h3><div class="formula">최종 유효금액 = 최종납품요구여부 Y인 품목행의 ${amountName}${api?' (prdctAmt)':''} 합계</div><p>선택한 자료 전체의 최종 유효금액은 <strong>${money(s.finalAmount)}</strong>입니다. 공급업체·기관 수와 영업 후보에는 양수 최종행만 사용합니다. ‘최종’은 변경 내역의 최종 상태이며 납품 완료를 뜻하지 않습니다. 이 값은 기업의 회계상 매출이나 모든 조달 경로의 매출이 아닙니다.</p><div class="formula">기간 순증감 = 모든 변경차수의 ${flowName}${api?' (incdecAmt)':''} 합계</div><p>이 파일 전체의 순증감은 <strong>${money(s.deltaAmount)}</strong>입니다. ${api?'요청 전체 금액인 dlvrReqAmt는 품목별로 반복될 수 있어 합산하지 않습니다. API 품목금액과 CSV 납품금액이 동일하다는 검증은 아직 하지 않았으며 임의로 보정하지 않습니다.':'원본의 ‘합계납품증감금액’은 요청 단위 값이 반복될 수 있어 품목 실적에 사용하지 않습니다.'} 조회기간 이전 요청의 변경이 포함될 수 있으므로 최종 유효금액과 순증감은 다릅니다.</p></section>
   <section class="method-section"><h3>전체 품목과 날짜 필터</h3><p>‘불러온 전체 품목’은 이 파일에 실제 등장한 세부품명번호의 범위입니다. 이 기간에 기록이 없는 등록업체와 품목의 전체 명부는 포함 여부를 알 수 없습니다. 서로 다른 기간의 두 자료는 합치지 않고 별도로 선택합니다.</p><p>변경 이력은 파일 전체에서 먼저 정리하고, 그 뒤 품목·기간·지역을 선택합니다. 날짜가 비어 있으면 모든 행을 집계합니다. 순위·기관 목록과 월별 최종금액에는 최종행의 ${dateName}, 월별 순증감에는 각 변경차수의 ${dateName}를 사용합니다. 수량은 단위가 달라 전체 품목 합계를 만들지 않습니다.</p>${s.outsideQueryRows?`<p class="issue">조회조건 밖의 납품요구일자가 ${integer(s.outsideQueryRows)}행 있습니다. 해당 최종금액 ${money(s.outsideQueryFinalAmount)}도 기본 집계에 포함합니다. 조회조건과 날짜 열의 범위가 다른 이유는 이 파일만으로 확정할 수 없습니다.</p>`:''}</section>
   <section class="method-section"><h3>기준업체와 영업 후보기관</h3><ul><li>공급업체는 사업자등록번호, 기관은 수요기관코드, 품목은 세부품명번호로 구분합니다.</li><li>영업 후보는 선택한 품목에서 기준업체의 양수 최종행이 확인되지 않는 기관입니다. 이력 확인에는 전체 파일 기간을 사용하므로 화면 기간을 좁혀도 이전 거래기관이 신규 후보로 바뀌지 않습니다.</li><li>선택 품목의 공급 이력은 없지만 다른 품목에서 기준업체 거래가 확인되면 ‘다른 품목 거래 있음’을 표시합니다. 구매 의사나 신규 수요가 확정됐다는 뜻은 아닙니다.</li><li>금액 비중은 동일한 품목·기간·지역의 전체 공급업체 금액을 분모로 계산합니다. 실적 업체 버튼과 표의 이름 검색은 이 분모를 바꾸지 않습니다. 선택한 업체 하나가 자동으로 점유율 100% 또는 시장 1위가 되지 않도록 전체 업체 순위를 유지합니다.</li><li>‘품목명 표기’는 품목명을 쉼표로 나눈 두 번째 항목입니다. 제조사·브랜드를 별도 검증한 값이 아니며, 기준업체가 취급했다고 그 업체의 소유 브랜드로 표시하지 않습니다.</li></ul></section>
   <section class="method-section"><h3>기간·업체 버튼 사용법</h3><p>최근 3개월은 자료 조회 종료일이 속한 달을 포함한 3개월, 직전 3개월은 그 달을 제외한 완료된 3개월입니다. 예를 들어 기준일이 2026.11.24라면 최근 3개월은 09.01~11.24, 직전 3개월은 08.01~10.31입니다. 화면의 실제 선택 날짜를 함께 확인하세요. 자료 조회범위 밖을 선택해도 부족한 데이터를 추정해서 채우지 않습니다.</p><p>실적 업체 버튼은 표시할 공급업체를 선택합니다. 기준업체는 영업 후보 판정의 기준이므로 별도로 유지합니다. 월별 최종금액은 최종행의 기록월로 집계하며, 순증감은 각 변경차수의 기록월로 집계합니다. 이 화면의 버튼은 웹에서 작동하며 Excel 파일 내부의 기본 슬라이서는 아닙니다.</p></section>
   <section class="method-section"><h3>아직 판단할 수 없는 것</h3><p>시장에 실제로 새로 진입한 업체, 매년 반복되는 구매 시기, 재구매·교체 예정일은 추가 자료가 필요합니다. 납품기한은 재구매 예정일로 사용하지 않습니다. 직접 경쟁 제품인지 판단하려면 품목명과 규격을 함께 확인해야 합니다.</p></section>
   <section class="method-section"><h3>갱신과 파일 보관</h3><p>같은 보고서 형식의 새 CSV 또는 수집기로 만든 완료 API 파일을 불러오면 해당 자료의 품목과 업체를 다시 계산합니다. API 수집기는 PC에서 별도로 실행하며 이 웹 화면이 API에 직접 접속하거나 자동 갱신하지 않습니다. 파일은 브라우저에서 처리되며 업로드한 결과는 현재 페이지에 적용됩니다. ‘HTML 내려받기’는 현재 선택한 자료 전체를 포함한 독립 실행 파일을 만듭니다. 파일을 불러온 것만으로 배포된 기본 자료가 바뀌지는 않습니다. API 파일은 수집 완료·기간·행 수와 필수값을 검증하며, 누락값을 0이나 최종 Y로 보충하지 않습니다. 한 파일의 분석 상한은 25만 행이며 PC 환경에 따라 처리 시간과 메모리 사용량이 달라집니다.</p><p style="margin-top:10px"><a href="https://www.data.go.kr/data/15053481/fileData.do" target="_blank" rel="noopener noreferrer">공공데이터포털 보고서 설명</a> · <a href="https://www.data.go.kr/data/15129471/openapi.do" target="_blank" rel="noopener noreferrer">공식 API 서비스 설명</a></p></section>
   <section class="method-section"><h3>입력 점검</h3>${a.issues.length?a.issues.map(i=>`<p class="issue">${esc(i.message)}</p>`).join(''):'<p>동일 원본키 중복, 최종 기록 충돌, 필수 금액을 점검했습니다.</p>'}<p>원본에 적힌 기관명·업체명·품목명은 임의로 고치지 않습니다. 같은 코드의 서로 다른 명칭은 품목 목록에서 병기합니다.</p></section>`;
 }
 async function openDetail(type,id){if(!state.valid||!state.view)return;busy(true,'근거 내역을 불러오고 있습니다');try{state.detail=await rpc('detail',{type,key:id});renderDetail();$('detail-dialog').showModal();}catch(error){notify(error.message,true);}finally{busy(false);}}
 function renderDetail(){const d=state.detail,item=d.item;const institution=d.type==='institution';$('detail-title').textContent=item.name;$('detail-kind').textContent=institution?'수요기관 상세':state.groupBy==='supplier'?'공급업체 상세':'품목명 표기 상세';
   const rowTable=rows=>`<table class="detail-table"><thead><tr><th>기록일 / 요구번호</th><th>기관 / 공급업체</th><th>세부품명 / 품목명</th><th class="num">수량</th><th class="num">최종금액</th><th>납품기한</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${dateLabel(r['납품요구일자'])}<span class="cell-sub">${esc(r['납품요구번호'])}<br>차수 ${esc(r['납품요구변경차수'])} / 품목 ${esc(r['물품순번'])}</span></td><td>${esc(r['수요기관'])}<span class="cell-sub">${esc(r['업체명'])}</span></td><td class="detail-model">${esc(r['품목명'])}<span class="cell-sub">${esc(r['세부품명번호'])} · ${isApi()?'API 응답':'원본'} ${integer(r._line)}${isApi()?'번':'행'}</span></td><td class="num">${Number(r['납품수량']).toLocaleString('ko-KR',{maximumFractionDigits:12})} ${esc(r['단위'])}</td><td class="num">${money(r['납품금액'])}</td><td>${dateLabel(r['납품기한'])}</td></tr>`).join('')}</tbody></table>`;
   $('detail-body').innerHTML=`<div class="dialog-stats"><div class="dialog-stat"><span>최종 유효금액</span><strong title="${money(item.amount)}">${compact(item.amount)}</strong></div><div class="dialog-stat"><span>납품요구 건수</span><strong>${integer(item.orders)}건</strong></div><div class="dialog-stat"><span>${institution?'공급업체':'수요기관'}</span><strong>${integer(institution?item.supplierNames.length:item.institutions)}개</strong></div></div><div class="detail-title-actions"><p class="dialog-note">${institution?'기관코드 '+esc(item.id)+' · '+statusText(item.ownStatus)+(item.crossSell?' · 다른 품목 거래 있음':''):esc(commodityName())+' · 선택한 기간·지역의 최종 기록'}<br>납품기한은 해당 물품의 납품 기한이며 재구매 예정일이 아닙니다.</p>${!institution&&state.groupBy==='supplier'?`<button class="button secondary small" data-own-id="${esc(item.id)}">이 업체를 기준으로 분석</button>`:''}</div><div class="table-wrap">${rowTable(d.rows)}</div><div class="pagination"><span>총 ${integer(d.totalRows)}개 품목행</span><button class="button secondary small" data-detail-page="${d.page-1}" ${d.page===1?'disabled':''}>이전 내역</button><span>${d.page} / ${integer(d.pages)}</span><button class="button secondary small" data-detail-page="${d.page+1}" ${d.page===d.pages?'disabled':''}>다음 내역</button></div><details class="detail-history"><summary>변경 이력 확인 · ${integer(d.historyCount)}행</summary><p>표시 대상 요청·품목의 전체 변경 이력 중 최근 ${d.historyRows.length}행입니다. 전체 기록은 CSV로 확인할 수 있습니다.</p><button class="button secondary small" id="export-history">전체 변경 이력 CSV</button><div class="table-wrap"><table class="detail-table"><thead><tr><th>요구번호 / 품목</th><th>변경차수</th><th>${sourceDateLabel()}</th><th>최종 여부</th><th class="num">${sourceAmountLabel()}</th><th class="num">품목별 증감금액</th><th>${isApi()?'API 응답 순번':'원본 행'}</th></tr></thead><tbody>${d.historyRows.map(r=>`<tr><td>${esc(r['납품요구번호'])} / ${esc(r['물품순번'])}</td><td>${esc(r['납품요구변경차수'])}</td><td>${dateLabel(r['납품요구일자'])}</td><td>${esc(r['최종납품요구여부'])}</td><td class="num">${money(r['납품금액'])}</td><td class="num">${money(r['납품증감금액'])}</td><td>${integer(r._line)}</td></tr>`).join('')}</tbody></table></div></details>`;
 }
 function conditions(catalog=false){const m=state.analysis.metadata;return{'선택품목코드':catalog?'품목목록':state.commodity||'전체(파일내)','선택품목명':catalog?'불러온 전체 품목':commodityName(),'기준업체사업자번호':state.ownId,'기준업체명':state.ownName,'기록일시작':catalog?'파일전체':$('date-from').value||'파일전체','기록일종료':catalog?'파일전체':$('date-to').value||'파일전체','수요기관지역필터':catalog?'전체':$('region-select').value,'실적업체사업자번호':catalog||!state.supplierIds.length?'전체':state.supplierIds.join(' / '),'실적업체명':catalog||!state.supplierIds.length?'전체':state.supplierIds.map(id=>state.analysis.catalogs.suppliers.find(c=>c.id===id)?.name||id).join(' / '),'기간버튼':catalog?'전체':state.periodPreset,'비중분모':'같은 품목·기간·지역의 전체 공급업체 최종금액','원본조회시작':m.queryStart,'원본조회종료':m.queryEnd,'금액기준':'최종행 '+sourceAmountLabel(),'날짜기준':'최종행 '+sourceDateLabel(),'원본파일':m.filename,'자료유형':isApi()?'API 수집':'CSV 보고서','API세부품명검색':isApi()?m.filters?.dtilPrdctClsfcNoNm||'제한 없음':'해당 없음'};}
 function safeCSV(value){let text=String(value??'');if(/^[\s]*[=+@]/.test(text)||/^[\s]*-[^\d]/.test(text))text="'"+text;return'"'+text.replace(/"/g,'""')+'"';}
 function download(blob,filename){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
 function downloadCSV(headers,rows,filename,meta){const fields=Object.entries(meta||{});const text='\ufeff'+[[...headers,...fields.map(f=>f[0])],...rows.map(row=>[...row,...fields.map(f=>f[1])])].map(row=>row.map(safeCSV).join(',')).join('\r\n');download(new Blob([text],{type:'text/csv;charset=utf-8'}),filename);toast('조회 조건과 함께 CSV 파일을 내려받습니다.');}
 function exportCatalog(){downloadCSV(['세부품명번호','세부품명','원문명칭목록','최종유효금액(원)','품목별순증감금액(원)','공급업체수','수요기관수','납품요구건수','관측행수','기준업체금액(원)'],catalogItems().map(c=>[c.id,c.name,(c.names||[]).join(' / '),c.amount,c.flowAmount,c.suppliers,c.institutions,c.orders,c.rowCount,state.ownStats.amounts[c.id]||0]),'procurement_commodities.csv',conditions(true));}
 function exportRanks(){downloadCSV(['순위','집계구분','사업자번호또는표기','명칭','최종유효금액(원)','금액비중(%)','납품요구건수','수요기관수','품목수','공급업체수'],rankItems().map(r=>[r.rank,state.groupBy==='supplier'?'공급업체':'품목명참고표기',r.id,r.name,r.amount,Number(r.share.toFixed(6)),r.orders,r.institutions,r.productCount,r.supplierNames.length]),'procurement_rankings.csv',conditions());}
 function exportLeads(){if(!state.valid||!state.view)return;downloadCSV(['기관코드','기관명','지역','최종유효금액(원)','납품요구건수','최근기록일','공급업체','기준업체이력(선택품목전체파일)','다른품목거래여부'],leadItems().map(r=>[r.id,r.name,r.region,r.amount,r.orders,r.lastDate,r.supplierNames.join(' / '),statusText(r.ownStatus),r.crossSell?'있음':'해당없음']),'procurement_institutions.csv',conditions());}
 async function exportDetail(history=false){if(!state.valid||!state.detail)return;busy(true,'상세 CSV를 준비하고 있습니다');try{const meta=conditions();if(history){meta['대상최종행선택시작일']=meta['기록일시작'];meta['대상최종행선택종료일']=meta['기록일종료'];delete meta['기록일시작'];delete meta['기록일종료'];meta['내역범위']='선택한 최종행에 연결된 요청·품목의 전체 변경 이력';meta['금액기준']='각 변경차수의 '+sourceAmountLabel()+' 및 '+sourceFlowLabel();meta['날짜기준']='각 변경차수의 '+sourceDateLabel();}const result=await rpc('detailCSV',{history,conditions:meta});download(new Blob([result.text],{type:'text/csv;charset=utf-8'}),result.filename);toast('전체 상세 내역을 내려받습니다.');}catch(error){notify(error.message,true);}finally{busy(false);}}
 async function exportHTML(){busy(true,'현재 자료를 포함한 HTML을 준비하고 있습니다');try{const result=await rpc('package');const clone=document.documentElement.cloneNode(true),id=state.dataset?.id||'saved';const savedConfig={defaultId:id,datasets:[{id,label:'저장 자료 · '+(state.dataset?.label||result.metadata.filename),...result.metadata}],embeddedPacked:result.base64,initialOwnId:state.ownId,initialOwnName:state.ownName};clone.querySelector('#embedded-data').textContent=JSON.stringify(savedConfig).replace(/</g,'\\u003c');clone.querySelectorAll('dialog').forEach(d=>d.removeAttribute('open'));clone.querySelector('#loading').setAttribute('hidden','');clone.querySelector('body').classList.remove('is-loading');clone.querySelector('#toast').setAttribute('hidden','');clone.querySelector('#message').setAttribute('hidden','');download(new Blob(['<!doctype html>\n'+clone.outerHTML],{type:'text/html;charset=utf-8'}),'procurement_radar.html');toast('현재 선택한 자료 전체가 포함된 HTML을 내려받습니다.');}catch(error){notify(error.message,true);}finally{busy(false);}}
 const uploadedFiles=new Map();
 async function importFile(file,kind='csv'){
   if(!file||state.busy)return;
   if(kind==='api')$('api-import-feedback').hidden=true;
   busy(true,kind==='api'?'API 수집 완료 자료를 확인하고 있습니다':'CSV의 전체 품목을 읽고 있습니다');
   try{
     const result=await rpc(kind==='api'?'loadApiFile':'loadCSV',{file,ownId:state.ownId});
     const id='uploaded-'+Date.now();
     const entry={id,label:(kind==='api'?'API 수집 · ':'불러온 자료 · ')+file.name,local:true,kind};
     uploadedFiles.set(id,file);config.datasets.push(entry);state.dataset=entry;fillDatasetOptions();$('dataset-select').value=id;finishLoad(result);await setTab('catalog',false);
     notify(integer(result.summary.rawRows)+'행, '+integer(result.catalogs.commodities.length)+'개 품목을 불러왔습니다.'+(kind==='api'?' 금액은 API 품목금액, 날짜는 납품요구접수일자 기준입니다.':''));
   }catch(error){
     notify('파일을 불러오지 못했습니다. '+error.message,true);
     if(kind==='api'){
       $('api-import-filename').textContent=file.name||'이름 없는 파일';
       $('api-import-reason').textContent=error.message;
       $('api-import-feedback').hidden=false;
       if(!$('api-dialog').open)$('api-dialog').showModal();
       $('api-dialog').querySelector('.api-dialog-body').scrollTop=0;
     }
   }
   finally{busy(false);$('file-input').value='';$('api-file-input').value='';}
 }
 document.addEventListener('click',async event=>{const close=event.target.closest('[data-close]');if(close){$(close.dataset.close).close();return;}if(state.busy||!state.analysis)return;try{const nav=event.target.closest('[data-nav]');if(nav){event.preventDefault();await setTab(nav.dataset.nav);return;}const commodity=event.target.closest('[data-commodity]');if(commodity){await selectCommodity(commodity.dataset.commodity);return;}const period=event.target.closest('[data-period]');if(period){await applyPeriod(period.dataset.period);return;}const month=event.target.closest('[data-month]');if(month){await applyMonth(month.dataset.month);return;}const supplier=event.target.closest('[data-supplier]');if(supplier){await applySupplier(supplier.dataset.supplier);return;}const picked=event.target.closest('[data-pick-company]');if(picked){if(state.companyMode==='filter')await applySupplier(picked.dataset.pickCompany);else await selectCompany(picked.dataset.pickCompany);return;}const trend=event.target.closest('[data-trend]');if(trend){state.trendMode=trend.dataset.trend;renderTrend();return;}const own=event.target.closest('[data-own-id]');if(own){await selectCompany(own.dataset.ownId);return;}const group=event.target.closest('[data-group]');if(group){state.groupBy=group.dataset.group;state.pages.ranking=1;await refresh();return;}const detail=event.target.closest('[data-detail-type]');if(detail){await openDetail(detail.dataset.detailType,detail.dataset.detailId);return;}const page=event.target.closest('[data-detail-page]');if(page){state.detail=await rpc('detailPage',{page:Number(page.dataset.detailPage)});renderDetail();$('detail-body').scrollTop=0;return;}if(event.target.closest('#export-history'))await exportDetail(true);}catch(error){notify(error.message,true);busy(false);}});
 $('choose-commodity').addEventListener('click',async()=>{if(state.busy||!state.analysis)return;await setTab('catalog');$('catalog-search').focus();});
 $('choose-company').addEventListener('click',()=>showCompanyPicker('own'));$('find-supplier').addEventListener('click',()=>showCompanyPicker('filter'));
 $('company-multi').addEventListener('change',()=>{state.companyMulti=$('company-multi').checked;if(!state.companyMulti&&state.supplierIds.length>1){state.supplierIds=state.supplierIds.slice(0,1);clearSearches();refresh();}});
 $('clear-slicers').addEventListener('click',async()=>{state.supplierIds=[];state.companyMulti=false;$('region-select').value='전체';$('lead-status').value='candidate';await applyPeriod('all');});
 $('open-institutions').addEventListener('click',()=>{$('lead-status').value=state.supplierIds.length?'all':'candidate';setTab('leads');});
 $('export-monthly').addEventListener('click',()=>{if(!state.valid||!state.view||state.busy)return;const meta=conditions();meta['금액기준']='최종행 '+sourceAmountLabel()+' / 모든 차수의 '+sourceFlowLabel();meta['날짜기준']='최종금액은 최종행 '+sourceDateLabel()+' / 순증감은 각 행 '+sourceDateLabel();downloadCSV(['월','최종유효금액(원)','순증감금액(원)','최종행수','증감기록행수','원본조회범위포함여부'],state.view.monthly.map(m=>[m.month,m.finalRecordCount?m.finalAmount:'',m.recordCount?m.amount:'',m.finalRecordCount,m.recordCount,m.coverage]),'procurement_monthly.csv',meta);});
 $('analyze-all').addEventListener('click',()=>selectCommodity(''));
 ['date-from','date-to','region-select'].forEach(id=>$(id).addEventListener('change',()=>{state.pages.ranking=1;state.pages.lead=1;if(id!=='region-select')state.periodPreset='custom';refresh();}));
 $('reset-filters').addEventListener('click',()=>{$('date-from').value='';$('date-to').value='';$('region-select').value='전체';state.periodPreset='all';state.pages.ranking=1;state.pages.lead=1;refresh();});
 ['catalog-search','catalog-sort','catalog-own'].forEach(id=>$(id).addEventListener(id==='catalog-search'?'input':'change',()=>{if(!state.analysis)return;state.pages.catalog=1;renderCatalog();}));
 $('ranking-search').addEventListener('input',()=>{if(!state.view)return;state.pages.ranking=1;renderRankTable();});
 ['lead-search','lead-status','lead-sort'].forEach(id=>$(id).addEventListener(id==='lead-search'?'input':'change',()=>{if(!state.view)return;state.pages.lead=1;renderLeads();}));
 $('company-search').addEventListener('input',()=>{state.pages.company=1;renderCompanyPicker();});
 const renderPages={catalog:renderCatalog,ranking:renderRankTable,lead:renderLeads,company:renderCompanyPicker};
 Object.keys(renderPages).forEach(kind=>['prev','next'].forEach(dir=>$(kind+'-'+dir).addEventListener('click',()=>{state.pages[kind]+=dir==='next'?1:-1;renderPages[kind]();})));
 $('dataset-select').addEventListener('change',async()=>{const entry=config.datasets.find(d=>d.id===$('dataset-select').value);if(entry?.local){busy(true,'불러온 자료를 다시 분석하고 있습니다');try{const result=await rpc(entry.kind==='api'?'loadApiFile':'loadCSV',{file:uploadedFiles.get(entry.id),ownId:state.ownId});state.dataset=entry;finishLoad(result);await setTab('catalog',false);}catch(error){notify(error.message,true);}finally{busy(false);}}else await loadDataset(entry);});
 $('load-file').addEventListener('click',()=>{if(!state.busy)$('file-input').click();});$('file-input').addEventListener('change',()=>importFile($('file-input').files[0],'csv'));
 $('open-api').addEventListener('click',()=>{if(!state.busy)$('api-dialog').showModal();});
 $('load-api-file').addEventListener('click',()=>{if(!state.busy){$('api-dialog').close();$('api-file-input').click();}});
 $('api-file-input').addEventListener('change',()=>importFile($('api-file-input').files[0],'api'));
 $('export-results').addEventListener('click',()=>{if(!state.valid||!state.analysis)return;if(state.tab==='catalog'||state.tab==='method')exportCatalog();else if(state.tab==='leads')exportLeads();else exportRanks();});
 $('export-leads').addEventListener('click',exportLeads);$('detail-export').addEventListener('click',()=>exportDetail(false));$('download-html').addEventListener('click',exportHTML);
 document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();}));
 if(config.initialOwnId){state.ownId=config.initialOwnId;state.ownName=config.initialOwnName||config.initialOwnId;}
 fillDatasetOptions();$('dataset-select').value=config.defaultId;loadDataset(config.datasets.find(d=>d.id===config.defaultId)||config.datasets[0]);
})();
