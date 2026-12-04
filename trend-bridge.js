(() => {
  'use strict';
  let chart = null;
  const contextCache = new Map();
  const liveFundingCache = new Map();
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

  async function request(url, signal) {
    const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(),12000);
    const abort = () => timeout.abort(signal?.reason);
    if(signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
    try {
      const response = await fetch(url,{signal:timeout.signal,cache:'no-store'});
      if(!response.ok) throw Error('HTTP '+response.status);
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
    out.notes.push('基本面与衍生品快照只说明当前情况，不回填历史信号。','解锁日历、协议收入及新闻风险尚无可靠自动数据，请在事件风险中补充。');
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
    for(let page=0;page<32&&start<=end;page++) {
      const data=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:end,limit:1000}),signal);
      if(!Array.isArray(data))throw Error('资金费历史响应无效');
      for(const row of data){
        const f=settlement(a,row);
        if(f.time>=from/1000&&f.time<=end/1000)rows.push(f);
      }
      if(data.length<1000){finished=true;break;}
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
  window.TrendBridge = {
    registerAsset:a=>{if(eligible(a))registeredAssets.set(a.id,a);},
    fundingSince:async(a,from,signal)=>{
      if(a.kind!=='um')return [];
      const end=Date.now(),rows=await request(binanceUrl(a,'fundingRate',{startTime:Math.floor(from*1000),endTime:end,limit:1000}),signal);
      if(!Array.isArray(rows)||rows.length>=1000)throw Error('近期资金费响应不完整');
      return rows.map(r=>settlement(a,r)).filter(f=>(f.availableAt??f.time)<=end/1000);
    },
    live:async(a,tf,signal,{sinceFunding}={})=>{
      if(!eligible(a))throw Error('模拟盘支持 USDT 现货或 USDT / USDC U 本位永续。');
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
            for(let page=0;page<32;page++){
              const list=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:Math.floor(now*1000),limit:1000}),signal);
              if(!Array.isArray(list))throw Error('资金费响应无效');
              for(const r of list)funding.push(settlement(a,r));
              if(list.length<1000){finished=true;break;}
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
      return {quote:{symbol,assetId:a.id,bid,ask,mark:(bid+ask)/2,time:Number(book.time)>0?Number(book.time)/1000:now},bar,closed,funding,fundingComplete,asOf:now};
    },
    assets:()=>[...new Map([...directories.um.items.values(),...watch,...catalog,...registeredAssets.values()].filter(eligible).map(a=>[a.id,a])).values()],
    selected:()=>eligible(active)?active:directories.um.items.get('UM:BTCUSDT'),
    period:()=>activePeriod,
    history:async(a,tf,count,asOf,signal)=>{
      if(!eligible(a))throw Error('趋势回测支持 USDT 现货与 U 本位 USDT / USDC 永续。');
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
