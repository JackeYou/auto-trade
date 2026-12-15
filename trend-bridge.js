(() => {
  'use strict';
  let chart = null;
  const contextCache = new Map();
  const liveFundingCache = new Map();
  const FUNDING_PAGE = 200;
  const registeredAssets = new Map();
  const coinIds = {BTC:'bitcoin',ETH:'ethereum',SOL:'solana',BNB:'binancecoin',XRP:'ripple',ADA:'cardano',DOGE:'dogecoin',AVAX:'avalanche-2',LINK:'chainlink',DOT:'polkadot',LTC:'litecoin',SUI:'sui',TRX:'tron',TON:'the-open-network'};
  const direction = {long:'持多',short:'持空',flat:'空仓'};
  const actions = {openLong:['开多','#00865e'],closeLong:['平多','#dc7200'],openShort:['开空','#e42d57'],closeShort:['平空','#7550de']};
  const eligible = a => a.market === 'crypto' && ((!a.kind && a.id.endsWith('USDT')) || (a.kind === 'um' && !a.expiry && ['USDT','USDC'].includes(a.quote)));
  const baseOf = a => a.base || (a.symbol || a.id).replace(/USDT$/,'');
  const EVIDENCE_KEY='candledesk-v1:trend-evidence',EVIDENCE_LOCK='auto-trade-trend-evidence-v1';
  let evidenceRaw,evidenceCache;
  const parseSnapshots=rows=>window.TrendEngine.parseEvidenceSnapshots({schema:1,snapshots:rows});
  function evidenceStore(){
    const raw=localStorage.getItem(EVIDENCE_KEY);
    if(raw===evidenceRaw&&evidenceCache)return evidenceCache;
    let data;
    try{data=raw===null?{schema:1,imported:[],manual:[]}:JSON.parse(raw);}catch(_){throw Error('本地时点证据无法读取。');}
    if(data?.schema!==1||!Array.isArray(data.imported)||!Array.isArray(data.manual))throw Error('本地时点证据格式不正确。');
    const imported=parseSnapshots(data.imported),manual=parseSnapshots(data.manual),all=parseSnapshots([...imported,...manual]);
    evidenceCache={imported,manual,all};evidenceRaw=raw;return evidenceCache;
  }
  function publishEvidence(rows){window.dispatchEvent(new CustomEvent('trend-evidence-change',{detail:rows}));}
  function saveEvidence(imported,manual){
    const all=parseSnapshots([...imported,...manual]),raw=JSON.stringify({schema:1,imported,manual});
    if(raw===evidenceRaw)return evidenceCache.all;
    localStorage.setItem(EVIDENCE_KEY,raw);
    if(localStorage.getItem(EVIDENCE_KEY)!==raw)throw Error('未能确认时点证据已保存。');
    evidenceRaw=raw;evidenceCache={imported,manual,all};publishEvidence(all);return all;
  }
  async function withEvidenceStore(callback){
    const run=()=>callback(evidenceStore());
    return typeof navigator!=='undefined'&&navigator.locks?.request?navigator.locks.request(EVIDENCE_LOCK,run):run();
  }
  window.TrendEvidence=Object.freeze({
    getSnapshots:()=>evidenceStore().all,
    getImportedCount:()=>evidenceStore().imported.length,
    getManual:assetId=>evidenceStore().manual.findLast(row=>row.assetId===assetId)??null,
    importSnapshots:async raw=>{
      const snapshots=window.TrendEngine.parseEvidenceSnapshots(raw);
      if(snapshots.some(row=>row.source.toLowerCase()==='manual'))throw Error('manual 来源留给本页面的实时人工评估，请为历史导入填写实际来源。');
      return withEvidenceStore(current=>saveEvidence(parseSnapshots([...current.imported,...snapshots]),current.manual));
    },
    clearImported:()=>withEvidenceStore(current=>saveEvidence(parseSnapshots([]),current.manual)),
    saveManual:({assetId,fundamental,event,sentiment})=>withEvidenceStore(current=>{
      // Round upward so a save just after a candle boundary cannot appear at that earlier close.
      const at=Math.ceil(Date.now()/1000);
      const [row]=parseSnapshots([{id:'manual:'+assetId+':'+at,assetId,availableAt:at,expiresAt:at+86400,
        fundamental,event,...(sentiment===undefined?{}:{sentiment}),source:'manual'}]);
      saveEvidence(current.imported,parseSnapshots([...current.manual,row]));return row;
    })
  });
  window.addEventListener('storage',event=>{
    if(event.key!==EVIDENCE_KEY&&event.key!==null)return;
    try{publishEvidence(evidenceStore().all);}catch(_){publishEvidence(null);}
  });

  async function request(url, signal, timeoutMs=12000) {
    const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(),timeoutMs);
    const abort = () => timeout.abort(signal?.reason);
    if(signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
    try {
      const response = await fetch(url,{signal:timeout.signal,cache:'no-store'});
      if(!response.ok){
        const error=Error('HTTP '+response.status),retry=response.headers?.get?.('Retry-After');
        error.status=response.status;
        if(retry)error.retryAt=/^\d+(\.\d+)?$/.test(retry)?Date.now()+Number(retry)*1000:Date.parse(retry);
        throw error;
      }
      return await response.json();
    } finally { clearTimeout(timer);signal?.removeEventListener('abort',abort); }
  }
  async function currentContext(a, signal) {
    const cached = contextCache.get(a.id);
    if(cached && Date.now()/1000-cached.asOf<120) return {...cached,missing:[...cached.missing],notes:[...cached.notes]};
    const out = {asOf:Date.now()/1000,source:'Binance / CoinGecko',missing:[],notes:[],marketCap:null,circulatingSupply:null,totalSupply:null,maxSupply:null,fundingRate:null,openInterest:null};
    const jobs = [];
    const coin = coinIds[baseOf(a)];
    if(coin) jobs.push(request('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids='+encodeURIComponent(coin),signal).then(rows=>{
      const row=Array.isArray(rows)?rows.find(r=>r.id===coin):null;
      if(!row)throw Error('empty');
      Object.assign(out,{marketCap:row.market_cap,circulatingSupply:row.circulating_supply,totalSupply:row.total_supply,maxSupply:row.max_supply,fundamentalAsOf:Date.parse(row.last_updated)/1000});
    }).catch(()=>out.missing.push('市值与代币供给接口暂不可用')));
    else out.missing.push('暂未配置此币种的市值与供给来源');
    jobs.push(request(binanceUrl(a,'ticker/24hr'),signal).then(row=>{
      out.priceChange24h=Number(row.priceChangePercent);out.volume24h=Number(row.quoteVolume);out.marketAsOf=Number(row.closeTime)/1000;
    }).catch(()=>out.missing.push('24 小时量价数据不可用')));
    if(a.kind==='um') {
      jobs.push(request(binanceUrl(a,'premiumIndex'),signal).then(row=>{out.fundingRate=Number(row.lastFundingRate);out.markPrice=Number(row.markPrice);out.derivativesAsOf=Number(row.time)/1000;}).catch(()=>out.missing.push('当前资金费率不可用')));
      jobs.push(request(binanceUrl(a,'openInterest'),signal).then(row=>{out.openInterest=Number(row.openInterest);}).catch(()=>out.missing.push('当前未平仓量不可用')));
    }
    await Promise.all(jobs);signal?.throwIfAborted();out.asOf=Date.now()/1000;
    out.notes.push('市值、供给及衍生品数据反映当前市场情况。历史决策使用收盘时已经发布的数据。');
    contextCache.set(a.id,out);
    return {...out,missing:[...out.missing],notes:[...out.notes]};
  }
  // Binance sends numbers or numeric strings. JavaScript's Number(null),
  // Number(false) and Number(' ') are all zero, not valid observations.
  const wireNumber=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x));
  function settlement(a,row){
    if(!row||row.symbol!==(a.symbol??a.id)||!wireNumber(row.fundingTime)||Number(row.fundingTime)<=0||!wireNumber(row.fundingRate)){
      throw Error('资金费标的、结算时间或费率无效。');
    }
    const observed=row.availableAt,mark=row.markPrice,timeMs=Number(row.fundingTime);
    if(observed!=null&&(!wireNumber(observed)||Number(observed)<timeMs))throw Error('资金费公布时间无效或早于结算。');
    if(mark!=null&&mark!==''&&(!wireNumber(mark)||Number(mark)<=0))throw Error('资金费标记价必须是正数。');
    return {assetId:a.id,time:timeMs/1000,rate:Number(row.fundingRate),
      ...(observed!=null?{availableAt:Number(observed)/1000}:{}),...(mark!=null&&mark!==''?{markPrice:Number(mark)}:{})};
  }
  async function fundingHistory(a,bars,tf,signal) {
    if(a.kind!=='um')return {funding:[],fundingFetched:true,fundingComplete:true};
    if(!bars?.length)return {funding:[],fundingFetched:false,fundingComplete:false};
    const first=bars[0].time,last=bars.at(-1).time+(periods[tf]||86400),rows=[];
    // Include the prior day for signal evidence and the final close for ledger settlement.
    // A settlement exactly at that close is not an input to that close's leverage vote.
    const from=Math.max(0,Math.floor((first-86400)*1000)),end=Math.min(Date.now(),Math.floor(last*1000));
    let start=from,finished=false;
    for(let page=0;page<160&&start<=end;page++) {
      const data=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:end,limit:FUNDING_PAGE}),signal);
      if(!Array.isArray(data))throw Error('资金费历史响应无效');
      for(const row of data){
        const f=settlement(a,row);
        if(f.time>=from/1000&&f.time<=end/1000)rows.push(f);
      }
      if(data.length<FUNDING_PAGE){finished=true;break;}
      const next=Number(data.at(-1).fundingTime)+1;
      if(!Number.isFinite(next)||next<=start)throw Error('资金费历史未向前推进');
      start=next;if(start>end)finished=true;
    }
    const funding=[...new Map(rows.map(r=>[r.time,r])).values()].sort((l,r)=>l.time-r.time);
    // Preserve unpublished settlements for later replay, but never use them
    // to certify either edge or an internal gap of the current cost history.
    const cutoff=Math.min(end/1000,last),visible=funding.filter(f=>(f.availableAt??f.time)<=cutoff);
    const complete=finished&&visible.length>0&&visible[0].time<=first+86400&&visible.at(-1).time>=last-86400&&
      visible.every((f,i)=>i===0||f.time-visible[i-1].time<=86400);
    return {funding,fundingFetched:finished,fundingComplete:complete,fundingFrom:visible[0]?.time,fundingTo:visible.at(-1)?.time};
  }
  function clearChart(resume=true) {
    if(!chart)return;
    chart=null;$('trendChartStatus').hidden=true;
    if(resume)choose(active,activePeriod);
  }
  function paintChartStatus() {
    if(!chart)return;
    $('feed').textContent='趋势回测 · 历史模拟';$('feed').className='feed stale';
    $('barDate').textContent='回测末根 '+dt(chart.bars.at(-1).time,true);
    $('dataOrigin').textContent='数据源 · '+sourceOf(chart.asset)+' · 已收盘行情 · 回测图暂停实时更新';
    $('empty').hidden=true;
  }

  let spotDirectory=[],spotUpdated=0,loadingAssets=null;
  const allAssets=()=>[...new Map([...registeredAssets.values(),...[...spotDirectory,...directories.um.items.values(),...watch,...catalog].filter(eligible)].map(a=>[a.id,a])).values()];
  async function loadSpots(){
    if(spotDirectory.length&&Date.now()-spotUpdated<600000)return;
    const query='/exchangeInfo?permissions=SPOT&symbolStatus=TRADING&showPermissionSets=false';
    let data;
    try{data=await request('https://api.binance.com/api/v3'+query,undefined,7500);}
    catch(error){
      if(error.status===429||error.status===418)throw error;
      data=await request(venues.spot.rest+query,undefined,7500);
    }
    if(!Array.isArray(data.symbols))throw Error('现货目录暂不可用');
    const assets=data.symbols.filter(r=>r.status==='TRADING'&&r.quoteAsset==='USDT'&&r.isSpotTradingAllowed!==false&&r.baseAsset)
      .map(r=>({...asset([r.symbol,r.baseAsset,r.baseAsset[0],'#47667c','#eaf0f5'],'crypto'),base:r.baseAsset,quote:r.quoteAsset}));
    if(!assets.length)throw Error('现货目录没有可用交易对');
    spotDirectory=assets;
    spotUpdated=Date.now();
  }
  function loadAssets(){
    if(!loadingAssets)loadingAssets=Promise.allSettled([loadContracts('um'),loadSpots()]).then(([um,spot])=>{
      const assets=allAssets(),unavailable=[];
      if(um.status==='rejected'||directories.um.failed||!directories.um.updated)unavailable.push('um');
      if(spot.status==='rejected')unavailable.push('spot');
      if(unavailable.length){
        const labels=unavailable.map(source=>source==='um'?'永续':'现货');
        throw Object.assign(Error(labels.join('、')+'目录暂不可用，可重试'),{assets,unavailable});
      }
      return assets;
    }).finally(()=>{loadingAssets=null;});
    return loadingAssets;
  }
  function derivativeFor(a){
    if(a.kind==='um')return a;
    const base=a.baseAsset??baseOf(a),quote=a.quoteAsset??a.quote??'USDT';
    const key=c=>c.baseAsset??c.base,settlesIn=c=>c.quoteAsset??c.quote;
    const candidates=[...directories.um.items.values()].filter(c=>!c.expiry&&(!c.contractType||c.contractType==='PERPETUAL')&&
      ['USDT','USDC'].includes(settlesIn(c)));
    const find=rows=>rows.find(c=>key(c)===base)??rows.find(c=>['1000'+base,'1000000'+base].includes(key(c)));
    return find(candidates.filter(c=>settlesIn(c)===quote))??find(candidates)??null;
  }

  const flights=new Map(),cache=new Map(),barCache=new Map(),samples=new Map();
  const basket=['BTC','ETH','BNB','SOL','XRP','ADA','DOGE','AVAX','LINK','LTC'].map(base=>base+'USDT');
  let backoffUntil=0,backoffCount=0;
  const clock=()=>Date.now()/1000;
  const numeric=value=>wireNumber(value)?Number(value):null;
  const secondsOf=value=>wireNumber(value)&&Number(value)>0?Number(value)/1000:null;
  function retain(map,key,value,limit=96){
    map.delete(key);map.set(key,value);
    if(map.size>limit)map.delete(map.keys().next().value);
  }
  function shared(key,signal,load){
    signal?.throwIfAborted();
    let flight=flights.get(key);
    if(!flight){
      const controller=new AbortController(),listeners=new Map();
      flight={controller,listeners};
      flights.set(key,flight);
      flight.promise=Promise.resolve().then(()=>{
        controller.signal.throwIfAborted();return load(controller.signal);
      }).finally(()=>{
        for(const [consumer,abort] of listeners)consumer?.removeEventListener('abort',abort);
        if(flights.get(key)===flight)flights.delete(key);
      });
    }
    if(!flight.listeners.has(signal)){
      const abort=()=>{
        flight.listeners.delete(signal);
        if(!flight.listeners.size){
          if(flights.get(key)===flight)flights.delete(key);
          flight.controller.abort();
        }
      };
      flight.listeners.set(signal,abort);
      signal?.addEventListener('abort',abort,{once:true});
    }
    return flight.promise;
  }
  function cached(key,ttl,signal,load){
    const entry=cache.get(key);
    if(entry&&Date.now()-entry.at<ttl)return Promise.resolve(entry.value);
    return shared('data:'+key,signal,async owned=>{
      const value=await load(owned);
      owned.throwIfAborted();
      if(value!=null)retain(cache,key,{value,at:Date.now()});
      return value;
    });
  }
  function delayed(){
    return Object.assign(Error('数据延迟，行情接口限流'),{retryAt:backoffUntil,status:429});
  }
  async function liveRequest(url,signal){
    if(Date.now()<backoffUntil)throw delayed();
    try{return await request(url,signal,4000);}
    catch(error){
      if(error.status===429||error.status===418){
        if(Date.now()>=backoffUntil)backoffCount++;
        const delay=Math.min(300000,5000*2**Math.min(6,backoffCount-1));
        backoffUntil=Math.max(backoffUntil,Date.now()+delay,Number.isFinite(error.retryAt)?error.retryAt:0);
        throw delayed();
      }
      throw error;
    }
  }
  function startOfPeriod(at,tf){
    const step=periods[tf],offset=tf==='1w'?3*86400:0;
    return Math.floor((at+offset)/step)*step-offset;
  }
  function depthReading(book){
    const sum=rows=>{
      if(!Array.isArray(rows)||!rows.length)return NaN;
      return rows.slice(0,20).reduce((total,row)=>{
        const qty=numeric(row?.[1]);return qty!==null&&qty>=0?total+qty:NaN;
      },0);
    };
    const bids=sum(book.bids),asks=sum(book.asks),total=bids+asks;
    return Number.isFinite(total)&&total>0?{obi:(bids-asks)/total,at:secondsOf(book.T??book.E)??clock()}:null;
  }
  async function marketReading(signal){
    const params=new URLSearchParams({symbols:JSON.stringify(basket)});
    const rows=await liveRequest(venues.spot.rest+'/ticker/24hr?'+params,signal);
    signal.throwIfAborted();
    if(!Array.isArray(rows))return null;
    const bySymbol=new Map(rows.map(r=>[r.symbol,r]));
    const tickers=basket.map(symbol=>bySymbol.get(symbol));
    let quoteTotal=0,signedQuote=0,asOf=Infinity;
    for(const row of tickers){
      const quote=numeric(row?.quoteVolume),move=numeric(row?.priceChangePercent);
      if(quote===null||quote<0||move===null)return null;
      quoteTotal+=quote;
      signedQuote+=Math.sign(move)*quote;
      asOf=Math.min(asOf,secondsOf(row.closeTime)??clock());
    }
    if(!Number.isFinite(quoteTotal)||quoteTotal<=0)return null;
    const reading={breadth:signedQuote/quoteTotal,at:asOf};

    // Reprice the same 24h base volumes at both ends of the ticker window.
    let totalNow=0,totalOpen=0,btcNow=0,btcOpen=0;
    for(const row of tickers){
      const volume=numeric(row.volume),open=numeric(row.openPrice),last=numeric(row.lastPrice);
      if(volume===null||volume<0||!(open>0)||!(last>0))return reading;
      const valueNow=volume*last,valueOpen=volume*open;
      totalNow+=valueNow;
      totalOpen+=valueOpen;
      if(row.symbol==='BTCUSDT'){
        btcNow=valueNow;
        btcOpen=valueOpen;
      }
    }
    if(![totalNow,totalOpen].every(value=>Number.isFinite(value)&&value>0))return reading;
    const shareNow=100*(btcNow/totalNow),shareOpen=100*(btcOpen/totalOpen);
    return {...reading,btcTurnoverShare:shareNow,btcDominanceChange:shareNow-shareOpen};
  }
  async function fearReading(signal){
    const payload=await liveRequest('https://api.alternative.me/fng/?limit=2',signal),row=payload.data?.[0];
    const fgi=numeric(row?.value),at=numeric(row?.timestamp);
    return fgi!==null&&fgi>=0&&fgi<=100&&at>0?{fgi,at}:null;
  }
  async function derivatives(a,tf,signal){
    if(a.kind==='cm')return {derivative:a.symbol,observedAt:{}};
    let d=derivativeFor(a);
    if(!d&&!directories.um.updated){
      // Directory loading belongs to the shared picker too. An abandoned sample
      // must still settle within its own budget while that catalogue finishes.
      await new Promise((resolve,reject)=>{
        const abort=()=>reject(signal.reason);
        signal.throwIfAborted();signal.addEventListener('abort',abort,{once:true});
        Promise.resolve(loadContracts('um')).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
      });
      signal.throwIfAborted();d=derivativeFor(a);
    }
    if(!d)return {derivative:directories.um.failed?undefined:null,observedAt:{}};
    const symbol=d.symbol,at=clock(),start=startOfPeriod(at,tf),period=tf==='1w'?'1d':tf;
    const futuresData=(path,params)=>new URL('/futures/data/'+path,venues.um.rest).href+'?'+new URLSearchParams({symbol,...params});
    const read=(key,ttl,url,parse)=>cached(symbol+':'+key,ttl,signal,async s=>parse(await liveRequest(url,s)));
    const latest=rows=>Array.isArray(rows)?rows.filter(r=>r.symbol===symbol&&secondsOf(r.timestamp)>0&&secondsOf(r.timestamp)<=clock()).sort((a,b)=>b.timestamp-a.timestamp)[0]:null;
    const results=await Promise.allSettled([
      read('oi',4500,binanceUrl(d,'openInterest'),row=>row?.symbol===symbol?{value:numeric(row.openInterest),at:secondsOf(row.time)}:null),
      read('base:'+tf+':'+start,300000,futuresData('openInterestHist',{period,limit:tf==='1w'?8:2,startTime:start*1000}),rows=>{
        const row=Array.isArray(rows)&&rows.find(r=>r.symbol===symbol&&secondsOf(r.timestamp)===start);
        return row?numeric(row.sumOpenInterest):null;
      }),
      read('ls',30000,futuresData('globalLongShortAccountRatio',{period:'5m',limit:2}),rows=>{
        const row=latest(rows);return row?{value:numeric(row.longShortRatio),at:secondsOf(row.timestamp)}:null;
      }),
      read('funding',60000,binanceUrl(d,'fundingRate',{limit:3}),rows=>{
        if(!Array.isArray(rows))return null;
        return rows.map(r=>settlement(d,r)).filter(f=>f.time<clock()&&(f.availableAt??f.time)<=clock()).sort((a,b)=>b.time-a.time)[0];
      }),
      read('premium',5000,binanceUrl(d,'premiumIndex'),row=>row?.symbol===symbol?{value:numeric(row.lastFundingRate),at:secondsOf(row.time)}:null)
    ]);
    const [oi,base,ratio,funding,premium]=results.map(row=>row.status==='fulfilled'?row.value:null);
    const m={derivative:symbol,observedAt:{}};
    if(oi?.value>=0&&Number.isFinite(oi?.value)&&oi.at>=start&&base>0){m.oiChange=oi.value/base-1;m.observedAt.oiChange=oi.at;}
    if(ratio?.value>0&&ratio.at){m.lsRatio=ratio.value;m.observedAt.lsRatio=ratio.at;}
    if(funding){m.settledRate=funding.rate;m.observedAt.settledRate=funding.time;}
    if(premium?.value!=null&&premium.at){m.premiumRate=premium.value;m.observedAt.premiumRate=premium.at;}
    return m;
  }
  function collectMetrics(a,tf,signal){
    const key=a.id+'|'+tf;
    return cached('metrics:'+key,1000,signal,async owned=>{
      if(Date.now()<backoffUntil)throw delayed();
      const budget=new AbortController(),abort=()=>budget.abort(),timer=setTimeout(abort,4000);
      owned.addEventListener('abort',abort,{once:true});
      try{
        const s=budget.signal;
        const rows=await Promise.allSettled([derivatives(a,tf,s),
          cached('depth:'+a.id,1000,s,async k=>depthReading(await liveRequest(binanceUrl(a,'depth',{limit:20}),k))),
          cached('fgi',300000,s,fearReading),cached('breadth',60000,s,marketReading)]);
        owned.throwIfAborted();
        if(Date.now()<backoffUntil)throw delayed();
        const [deriv,depth,fear,market]=rows.map(r=>r.status==='fulfilled'?r.value:null);
        const m={...deriv,assetId:a.id,period:tf,asOf:clock(),observedAt:{...deriv?.observedAt}};
        for(const [name,data] of [['obi',depth],['fgi',fear],['breadth',market],['btcTurnoverShare',market],['btcDominanceChange',market]]){
          if(Number.isFinite(data?.[name])){m[name]=data[name];m.observedAt[name]=data.at;}
        }
        // A matching-engine clock can lead the browser slightly. Move the
        // availability time forward, never backdate a field to a candle close.
        const received=m.asOf;
        for(const stamp of Object.values(m.observedAt)){
          if(stamp>m.asOf&&stamp<=received+2)m.asOf=stamp;
        }
        // Retain the final pre-close observation independently of later ticks.
        const prior=samples.get(key),start=startOfPeriod(m.asOf,tf);
        const closed=prior?.latest.asOf<=start?prior.latest:prior?.closed;
        retain(samples,key,{latest:m,closed});
        return m;
      }finally{clearTimeout(timer);owned.removeEventListener('abort',abort);}
    });
  }
  function metricsForClose(assetId,tf,at){
    const stored=samples.get(assetId+'|'+tf);
    return [stored?.latest,stored?.closed].find(m=>m&&m.asOf<=at&&at-m.asOf<=periods[tf])??null;
  }
  function sampleForPaper(a,tf,signal){
    const dialog=typeof document==='undefined'?null:document.getElementById('trendDialog');
    if(!dialog?.open||document.hidden||signal?.aborted)return;
    const owned=new AbortController(),abort=()=>owned.abort();
    const visibility=()=>{if(document.hidden)abort();};
    // The account may have a different frozen asset than the preview.
    // They share in-flight observations, and each releases its own subscription.
    document.addEventListener('visibilitychange',visibility,{signal:owned.signal});
    dialog.addEventListener('close',abort,{signal:owned.signal});
    signal?.addEventListener('abort',abort,{once:true,signal:owned.signal});
    collectMetrics(a,tf,owned.signal).catch(()=>{}).finally(abort);
  }
  function liveBars(a,tf,signal){
    const key=a.id+'|'+tf;
    return cached('bars:'+key,1000,signal,async s=>{
      const at=clock(),prior=barCache.get(key),step=periods[tf];
      const reuse=prior?.length&&at-prior.at(-1).time<2*step;
      const raw=await liveRequest(binanceUrl(a,'klines',{interval:tf,limit:reuse?3:260}),s);
      if(!Array.isArray(raw)||!raw.length)throw Error('未取得实时 K 线');
      const tail=binanceBars(raw,Infinity).filter(b=>b.time<=clock());
      const bars=(reuse?[...prior.filter(b=>b.time<tail[0]?.time),...tail]:tail).slice(-260);
      if(!bars.length||bars.some((b,i)=>i>0&&b.time!==bars[i-1].time+step))throw Error('等待连续的实时 K 线');
      s.throwIfAborted();retain(barCache,key,bars,16);return bars;
    });
  }
  function liveFactors(a,tf,formulaConfig={},signal){
    const api=window.TrendEngine,config=api.optionsFor({...formulaConfig,assetId:a.id,period:tf,barSeconds:periods[tf]});
    const key=a.id+'|'+tf+'|'+api.configHashFor(config);
    return shared('preview:'+key,signal,async owned=>{
      if(Date.now()<backoffUntil)throw delayed();
      const [bars,sample]=await Promise.all([liveBars(a,tf,owned),collectMetrics(a,tf,owned)]);
      owned.throwIfAborted();
      const result=api.livePreview(bars,config,sample,Math.max(clock(),sample.asOf));
      backoffCount=0;return result;
    });
  }
  window.TrendBridge = {
    loadAssets,liveFactors,derivativeFor,metricsForClose,
    researchAsset:(id,base,quote)=>{
      const m=/^(UM|CM):([\p{L}\p{N}_]{2,64})$/u.exec(id||'');
      if(!m || !/^[\p{L}\p{N}]{1,40}$/u.test(base||'') || !/^[A-Z0-9]{1,15}$/.test(quote||'') ||
        m[2]!==base+quote+(m[1]==='CM'?'_PERP':''))return null;
      const a=allAssets().find(x=>x.id===id) || {id,market:'crypto',kind:m[1].toLowerCase(),symbol:m[2],base,quote,name:base,
        mark:base[0],color:'#47667c',bg:'#eaf0f5',expiry:0,contractType:'PERPETUAL'};
      registeredAssets.set(id,a);return a;
    },
    registerAsset:a=>{if(eligible(a))registeredAssets.set(a.id,a);},
    fundingSince:async(a,from,signal)=>{
      if(a.kind!=='um')return [];
      const end=Date.now(),rows=[];let start=Math.floor(from*1000);
      for(let page=0;page<5;page++){
        const batch=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:end,limit:FUNDING_PAGE}),signal);
        if(!Array.isArray(batch))throw Error('近期资金费响应不完整');
        rows.push(...batch.map(r=>settlement(a,r)));
        if(batch.length<FUNDING_PAGE)return rows.filter(f=>(f.availableAt??f.time)<=end/1000);
        const next=Number(batch.at(-1).fundingTime)+1;if(next<=start)break;start=next;
      }
      throw Error('近期资金费响应不完整');
    },
    live:async(a,tf,signal,{sinceFunding}={})=>{
      if(!eligible(a))throw Error('模拟盘支持 USDT 现货或 USDT / USDC U 本位永续。');
      // Optional factor sources must never delay a protective quote.
      if(sinceFunding!==undefined)sampleForPaper(a,tf,signal);
      // Spot bookTicker may omit an exchange timestamp. Sample server time
      // before requesting the book, so its lower bound cannot postdate a quote.
      const server=await request(venues[a.kind??'spot'].rest+'/time',signal);
      const now=Number(server.serverTime)/1000;
      const [book,rows]=await Promise.all([
        request(binanceUrl(a,'ticker/bookTicker'),signal),
        request(binanceUrl(a,'klines',{interval:tf,limit:3}),signal)
      ]);
      const bid=Number(book.bidPrice),ask=Number(book.askPrice),symbol=a.symbol??a.id;
      if(!Number.isFinite(now)||!Number.isFinite(bid)||!Number.isFinite(ask)||!(bid>0)||!(ask>=bid)||book.symbol!==symbol)throw Error('实时报价无效或与合约不符');
      const bars=binanceBars(rows,Infinity),bar=bars.find(b=>b.time+periods[tf]>now)||null;
      const closed=bars.filter(b=>b.time+periods[tf]<=now).at(-1);
      let funding=[],fundingComplete=!a.kind;
      if(a.kind){
        // Re-fetch an overlap so delayed public settlements are not lost;
        // the paper ledger deduplicates by actual funding timestamp.
        const from=(Number.isFinite(sinceFunding)?sinceFunding:now)-86400;
        const cached=liveFundingCache.get(a.id);
        try{
          if(cached&&cached.from<=from&&now-cached.at<30){funding=cached.rows.filter(f=>f.time>from);fundingComplete=cached.complete;}
          else{
            let start=Math.floor(from*1000)+1,finished=false;
            for(let page=0;page<160;page++){
              const list=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:Math.floor(now*1000),limit:FUNDING_PAGE}),signal);
              if(!Array.isArray(list))throw Error('资金费响应无效');
              for(const r of list)funding.push(settlement(a,r));
              if(list.length<FUNDING_PAGE){finished=true;break;}
              const next=Number(list.at(-1).fundingTime)+1;if(next<=start)break;start=next;
            }
            fundingComplete=finished;
            liveFundingCache.set(a.id,{from,at:now,rows:funding,complete:finished});
          }
        }catch(e){if(signal?.aborted)throw e;fundingComplete=false;}
      }
      signal?.throwIfAborted();
      // Filter at return time so that a cached settlement can become visible on a later tick.
      funding=funding.filter(f=>(f.availableAt??f.time)<=now);
      return {quote:{symbol,assetId:a.id,bid,ask,mark:(bid+ask)/2,time:Number(book.time)>0?Number(book.time)/1000:now},bar,closed,funding,fundingComplete,asOf:now,
        liveMetrics:closed?metricsForClose(a.id,tf,closed.time+periods[tf]):null};
    },
    assets:allAssets,
    selected:()=>eligible(active)?active:directories.um.items.get('UM:BTCUSDT'),
    period:()=>activePeriod,
    history:async(a,tf,count,asOf,signal)=>{
      if(!eligible(a)&&!registeredAssets.has(a.id))throw Error('请选择受支持的趋势研究标的。');
      if(a.kind==='cm'){
        const seconds=periods[tf],offset=tf==='1w'?345600:0,bars=[];let end=Math.floor((asOf-offset)/seconds)*seconds+offset;
        while(bars.length<count){
          const limit=Math.min(count-bars.length,1000,Math.floor(200*86400/seconds));
          const raw=await request(binanceUrl(a,'klines',{interval:tf,startTime:(end-limit*seconds)*1000,endTime:end*1000-1,limit}),signal);
          const page=binanceBars(raw,Infinity).filter(b=>b.time+seconds<=end);
          if(!page.length)break;
          bars.unshift(...page);end=page[0].time;
          if(page.length<limit)break;
        }
        if(bars.length<60 || bars.some((b,i)=>i && b.time-bars[i-1].time!==seconds))throw Error('反向合约历史收盘行情不足或断档');
        return bars;
      }
      const bars=await window.TrendHistory(a,tf,count,asOf,signal);
      if(bars.length<60)throw Error('至少需要 60 根完整行情才能初始化趋势指标。');
      for(let i=1;i<bars.length;i++)if(bars[i].time-bars[i-1].time>periods[tf]*1.5)throw Error('行情中存在缺失 K 线，请换周期或重新获取。');
      return bars;
    },
    context:async(a,signal,{bars,tf}={})=>{
      const [snapshot,funding]=await Promise.allSettled([currentContext(a,signal),fundingHistory(a,bars,tf,signal)]);
      signal?.throwIfAborted();
      const result=snapshot.status==='fulfilled'?snapshot.value:{asOf:Date.now()/1000,source:'Binance / CoinGecko',missing:['当前上下文数据不可用'],notes:[]};
      if(funding.status==='fulfilled')Object.assign(result,funding.value);
      else {result.funding=[];result.fundingFetched=false;result.fundingComplete=false;result.missing.push('历史资金费读取失败，回测未完整计入资金费');}
      if(a.kind==='um'&&!result.fundingComplete)result.missing.push('末根收盘时资金费覆盖不完整：该时点不输出净获利概率，也不新增仓位。');
      return result;
    },
    chartActive:()=>Boolean(chart),clearChart,paintChartStatus,
    showOnChart:async(a,tf,report)=>{
      if(!report.bars?.length)throw Error('缺少回测行情');
      choose(a,tf);historyCancel?.abort();epoch++;stopStream();stopStream=()=>{};streamPeriod=null;
      if(listingView){listingView.cancel.abort();clearTimeout(listingView.detailTimer);listingView.stopDetail?.();listingView=null;}
      const fillMap=new Map(),stopMap=new Map(report.stopSeries.map(row=>[row.time,row]));
      report.fills.forEach(fill=>{const key=fill.barTime??fill.time;if(!fillMap.has(key))fillMap.set(key,[]);fillMap.get(key).push(fill);});
      chart={asset:a,tf,report,bars:report.bars,fillMap,stopMap,indexMap:new Map(report.bars.map((b,i)=>[b.time,i]))};
      state.bars=report.bars;state.count=Math.min(150,report.bars.length);state.offset=0;state.rightSpace=2;state.cursor=null;axisScales.clear();
      const host=$('trendChartStatus');host.replaceChildren();host.hidden=false;
      host.style.cssText='padding:10px 16px;background:#eff7ff;border-block:1px solid #d8e6f5;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:14px;color:#18334d';
      const c=report.current;
      host.append(elm('strong','', '趋势模拟 · '+direction[c.position]),elm('span','','保护线 '+num(c.stop)),elm('span','',c.reason||'等待信号'));
      const f=c.decision?.formula??report.options,ma=(f.maType??'ema').toUpperCase();
      for(const [label,color] of [[ma+f.fast+' 快线','#f08200'],[ma+f.slow+' 慢线','#7b4aee']]){
        const legend=elm('span','',label);legend.style.color=color;host.append(legend);
      }
      host.append(elm('span','',f.triggerType==='roc'?'ROC('+f.breakout+') 方向':'前 '+f.breakout+' 根高低价通道'));
      for(const [, [label,color]] of Object.entries(actions)){const labelNode=elm('span','',label);labelNode.style.color=color;host.append(labelNode);}
      const back=elm('button','','返回实时行情');back.onclick=()=>clearChart();host.append(back);
      const details=elm('button','','回到趋势报告');details.onclick=()=>$('trendOpen').click();host.append(details);
      paintListingControls();refreshScreen();$('chartcard').scrollIntoView({behavior:'smooth',block:'start'});
    }
  };
  window.trendChartBounds = bars => chart?bars.flatMap(b=>{const at=chart.indexMap.get(b.time);return [chart.stopMap.get(b.time)?.value,chart.report.indicators.fast[at],chart.report.indicators.slow[at]];}).filter(Number.isFinite):[];
  window.drawTrendOverlay = ({ctx,bars,x,y,mainH,x0,x1,spacing}) => {
    if(!chart)return;
    ctx.save();
    for(const [key,color] of [['fast','#f08200'],['slow','#7b4aee']]) {
      ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=1.6;let started=false;
      bars.forEach((b,i)=>{const v=chart.report.indicators[key][chart.indexMap.get(b.time)];if(!Number.isFinite(v)){started=false;return}if(started)ctx.lineTo(x(i),y(v));else ctx.moveTo(x(i),y(v));started=true;});ctx.stroke();
    }
    ctx.beginPath();ctx.strokeStyle='#dc7200';ctx.lineWidth=2;ctx.setLineDash([5,3]);let previous=null;
    bars.forEach((b,i)=>{const row=chart.stopMap.get(b.time);if(!row||!Number.isFinite(row.value)||!row.side){previous=null;return}if(previous&&previous.side===row.side){ctx.lineTo(x(i),y(previous.value));ctx.lineTo(x(i),y(row.value));}else ctx.moveTo(x(i),y(row.value));previous=row;});ctx.stroke();ctx.setLineDash([]);
    ctx.font='bold 12px -apple-system, sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    bars.forEach((b,i)=>{const fills=chart.fillMap.get(b.time)||[];fills.forEach((f,j)=>{
      const [label,color]=actions[f.action]||['成交','#475569'],buy=f.action==='openLong'||f.action==='closeShort';
      const px=x(i),py=y(f.price),labelY=Math.max(14,Math.min(mainH-14,py+(buy?1:-1)*(25+j*22)));
      ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=1.3;ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(px,labelY);ctx.stroke();
      ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(px-4,py+(buy?7:-7));ctx.lineTo(px+4,py+(buy?7:-7));ctx.closePath();ctx.fill();
      if(spacing>=4){const lx=Math.max(x0+17,Math.min(x1-17,px));ctx.fillStyle='white';ctx.fillRect(lx-16,labelY-8,32,16);ctx.fillStyle=color;ctx.fillText(label,lx,labelY);}
    });});ctx.restore();
  };
})();
