(function () {
  'use strict';
  const E = globalThis.ProcurementEngine;
  let analysis = null, view = null, sourcePack = null, detail = null;
  const numericText = value => String(value ?? '').replace(/,/g, '');
  const keyOf = r => r['납품요구번호'] + '|' + Number(r['물품순번']);
  const progress = (id, text) => postMessage({id, progress:text});
  const withoutRows = item => { const {rows, ...rest} = item; return rest; };
  function ownStats(ownId) {
    const amounts = Object.create(null), institutions = new Set(), orders = new Set();
    let amount = 0;
    for (const row of analysis.activeRows) if (row['업체사업자등록번호'] === ownId) {
      const code = row['세부품명번호']; amounts[code] = (amounts[code] || 0) + row['납품금액'];
      amount += row['납품금액']; institutions.add(row['수요기관코드']); orders.add(row['납품요구번호']);
    }
    return {amounts,amount,institutions:institutions.size,orders:orders.size,commodityCount:Object.keys(amounts).length};
  }
  function loadResult(ownId) {
    return {metadata:analysis.metadata,summary:analysis.summary,catalogs:analysis.catalogs,issues:analysis.issues,ownStats:ownStats(ownId)};
  }
  async function unpack(bytes, id) {
    progress(id,'압축된 자료를 읽고 있습니다.');
    let blob = new Blob([bytes]);
    let decoded;
    if (bytes[0] === 31 && bytes[1] === 139) {
      if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저에서는 압축 자료를 읽을 수 없습니다. 최신 브라우저에서 열어 주세요.');
      decoded = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
    } else decoded = await blob.text();
    const packed = JSON.parse(decoded); decoded = null; blob = null;
    if (packed.format !== 'procurement-columnar-v1') throw new Error('지원하지 않는 데이터 형식입니다.');
    const cols=packed.columns, dictionaries=packed.dictionaries, rows=new Array(packed.rows.length);
    progress(id,Number(rows.length).toLocaleString('ko-KR')+'개 기록의 품목과 업체를 확인하고 있습니다.');
    for (let i=0;i<rows.length;i++) {
      const values=packed.rows[i];
      rows[i]=Object.fromEntries(cols.map((col,j)=>[col,dictionaries[j][values[j]]]));
      rows[i]._record=i+1; rows[i]._line=packed.lineNumbers?.[i] || i+2;
    }
    progress(id,'변경 이력과 최종 기록을 정리하고 있습니다.');
    const next = E.analyze(rows,packed.metadata,{inPlace:true});
    analysis=next; view=null; detail=null; sourcePack=bytes;
  }
  function base64Bytes(text) {
    const decoded=atob(text), bytes=new Uint8Array(decoded.length);
    for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);
    return bytes;
  }
  function bytesBase64(bytes) {
    let result='';
    for(let i=0;i<bytes.length;i+=32766)result+=btoa(String.fromCharCode(...bytes.subarray(i,i+32766)));
    return result;
  }
  function decodeFile(buffer) {
    const bytes=new Uint8Array(buffer);
    if(bytes[0]===255&&bytes[1]===254)return new TextDecoder('utf-16le').decode(buffer);
    if(bytes[0]===254&&bytes[1]===255)return new TextDecoder('utf-16be').decode(buffer);
    const utf=new TextDecoder('utf-8').decode(buffer);
    return utf.includes('\ufffd')?new TextDecoder('euc-kr').decode(buffer):utf;
  }
  async function apiFileText(file,id) {
    const limit=200*1024*1024;
    if(!file||typeof file.stream!=='function'||typeof file.slice!=='function')throw new Error('API 수집 파일을 선택해 주세요.');
    if(file.size>limit)throw new Error('API 파일은 압축 전후 각각 200 MiB 이하여야 합니다. 조회 기간을 나눠 수집해 주세요.');
    const prefix=new Uint8Array(await file.slice(0,2).arrayBuffer());
    let stream=file.stream();
    if(prefix[0]===31&&prefix[1]===139) {
      if(typeof DecompressionStream==='undefined')throw new Error('이 브라우저에서는 압축 API 자료를 읽을 수 없습니다. 최신 브라우저에서 열어 주세요.');
      stream=stream.pipeThrough(new DecompressionStream('gzip'));
    }
    progress(id,'API 수집 파일의 형식과 크기를 확인하고 있습니다.');
    const reader=stream.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}),chunks=[];
    let bytes=0,done=false;
    try {
      while(true) {
        const part=await reader.read();
        if(part.done){done=true;break;}
        bytes+=part.value.byteLength;
        if(bytes>limit)throw new Error('압축을 푼 API 자료가 200 MiB를 넘었습니다. 조회 기간을 나눠 수집해 주세요.');
        chunks.push(decoder.decode(part.value,{stream:true}));
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } finally {
      if(!done)try{await reader.cancel();}catch(_){}
      reader.releaseLock();
    }
  }
  function safeCSV(value) {
    let text=String(value??'');
    if(/^[\s]*[=+@]/.test(text)||/^[\s]*-[^\d]/.test(text))text="'"+text;
    return '"'+text.replace(/"/g,'""')+'"';
  }
  function rowsCSV(rows,history,conditions) {
    const columns=['납품요구번호','납품요구변경차수','물품순번','세부품명번호','세부품명','수요기관코드','수요기관','납품요구일자','업체사업자등록번호','업체명','물품식별번호','품목명','납품수량','단위','납품금액','납품증감금액','납품기한','최종납품요구여부'];
    const extra=Object.entries(conditions||{}), headers=[...columns,...extra.map(x=>x[0]),'원본행번호'];
    let text='\ufeff'+headers.map(safeCSV).join(',')+'\r\n';
    text+=rows.map(row=>[...columns.map(c=>row[c]),...extra.map(x=>x[1]),row._line].map(safeCSV).join(',')).join('\r\n');
    return {text,filename:history?'procurement_change_history.csv':'procurement_detail.csv'};
  }
  function detailPage(page=1) {
    const size=25,pages=Math.max(1,Math.ceil(detail.rows.length/size));
    const actual=Math.max(1,Math.min(page,pages));
    return {type:detail.type,item:withoutRows(detail.item),page:actual,pages,totalRows:detail.rows.length,rows:detail.rows.slice((actual-1)*size,actual*size),historyCount:detail.history.length,historyRows:detail.history.slice(0,25)};
  }
  async function packCurrent(id) {
    if(sourcePack)return sourcePack;
    progress(id,'현재 자료를 HTML 파일에 포함할 수 있도록 압축하고 있습니다.');
    const columns=Object.keys(analysis.rows[0]).filter(k=>!k.startsWith('_'));
    const dictionaries=columns.map(()=>[]), lookups=columns.map(()=>new Map()), rows=[];
    for(const row of analysis.rows) {
      const values=columns.map((col,i)=>{
        const value=String(row[col]??''); let index=lookups[i].get(value);
        if(index===undefined){index=dictionaries[i].length;dictionaries[i].push(value);lookups[i].set(value,index);}
        return index;
      });
      rows.push(values);
    }
    const payload={format:'procurement-columnar-v1',columns,dictionaries,rows,lineNumbers:analysis.rows.map(r=>r._line),metadata:analysis.metadata};
    const raw=new Blob([JSON.stringify(payload)]);
    sourcePack=typeof CompressionStream==='undefined'?new Uint8Array(await raw.arrayBuffer()):new Uint8Array(await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    return sourcePack;
  }
  onmessage=async event=>{
    const {id,action,...input}=event.data;
    try {
      let result;
      if(action==='loadPack') {
        let bytes;
        if(input.base64)bytes=base64Bytes(input.base64);
        else {progress(id,'선택한 자료를 내려받고 있습니다.');const response=await fetch(input.url);if(!response.ok)throw new Error('자료를 불러오지 못했습니다. HTTP '+response.status);bytes=new Uint8Array(await response.arrayBuffer());}
        await unpack(bytes,id);result=loadResult(input.ownId);
      } else if(action==='loadCSV') {
        progress(id,'CSV를 읽고 있습니다. 대용량 파일은 시간이 걸릴 수 있습니다.');
        const parsed=E.parseText(decodeFile(await input.file.arrayBuffer()));
        if(parsed.rawRows.some(row=>String(row['자료유형']||'').trim()==='API 수집'))throw new Error('API에서 내보낸 분석 결과 CSV입니다. 수집 완료 .api.json.gz 또는 저장한 HTML을 사용해 주세요.');
        parsed.metadata.filename=input.file.name;
        progress(id,'전체 품목의 변경 내역과 최종 기록을 정리하고 있습니다.');
        const next=E.analyze(parsed.rawRows,parsed.metadata,{inPlace:true});
        analysis=next;view=null;detail=null;sourcePack=null;result=loadResult(input.ownId);
      } else if(action==='loadApiFile') {
        if(!globalThis.ProcurementApiImport)throw new Error('API 파일 읽기 기능을 불러오지 못했습니다. 화면을 새로 열어 주세요.');
        let text=await apiFileText(input.file,id),payload;
        try{payload=JSON.parse(text.replace(/^\ufeff/,''));}
        catch(_){throw new Error('API 수집 파일의 JSON 형식이 올바르지 않습니다.');}
        text=null;
        progress(id,'수집 완료 여부·조회 구간·필수 응답 항목을 검증하고 있습니다.');
        const prepared=globalThis.ProcurementApiImport.prepare(payload);
        payload=null;
        prepared.metadata.filename=input.file.name||'procurement-api.json.gz';
        progress(id,'API 접수일과 품목별 금액으로 변경 이력을 정리하고 있습니다.');
        const next=E.analyze(prepared.rawRows,prepared.metadata,{inPlace:true});
        analysis=next;view=null;detail=null;sourcePack=null;result=loadResult(input.ownId);
      } else if(action==='view') {
        if(!analysis)throw new Error('먼저 자료를 불러와 주세요.');
        view=E.buildView(analysis,input.filters);
        result={rankings:view.rankings.map(withoutRows),institutions:view.institutions.map(withoutRows),monthly:view.monthly,summary:view.summary,regions:view.regions,supplierOptions:view.supplierOptions,ownStats:ownStats(input.filters.ownId)};
      } else if(action==='ownStats')result=ownStats(input.ownId);
      else if(action==='detail') {
        if(!view)throw new Error('먼저 분석 범위를 선택해 주세요.');
        const item=(input.type==='institution'?view.institutions:view.rankings).find(r=>r.id===input.key);
        if(!item)throw new Error('선택한 조건에서 상세 내역을 찾지 못했습니다.');
        const rows=[...item.rows].sort((a,b)=>String(b['납품요구일자']).localeCompare(String(a['납품요구일자']))||String(a['납품요구번호']).localeCompare(String(b['납품요구번호']))||Number(a['물품순번'])-Number(b['물품순번']));
        const keys=new Set(rows.map(keyOf));
        const history=analysis.rows.filter(row=>keys.has(keyOf(row))).sort((a,b)=>String(b['납품요구일자']).localeCompare(String(a['납품요구일자']))||String(a['납품요구번호']).localeCompare(String(b['납품요구번호']))||Number(a['납품요구변경차수'])-Number(b['납품요구변경차수']));
        detail={type:input.type,item,rows,history};result=detailPage(1);
      } else if(action==='detailPage')result=detailPage(input.page);
      else if(action==='detailCSV'){if(!detail)throw new Error('내려받을 상세 내역이 없습니다.');result=rowsCSV(input.history?detail.history:detail.rows,input.history,input.conditions);}
      else if(action==='package'){const bytes=await packCurrent(id);result={base64:bytesBase64(bytes),metadata:analysis.metadata};}
      else throw new Error('알 수 없는 작업입니다.');
      postMessage({id,result});
    } catch(error){postMessage({id,error:error.message||String(error)});}
  };
})();
