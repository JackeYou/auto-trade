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

  async function request(url, signal) {
    const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(),12000);
    const abort = () => timeout.abort(signal?.reason);
    if(signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
    try {
      const response = await fetch(url,{signal:timeout.signal});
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
    await Promise.all(jobs);signal?.throwIfAborted();
    out.notes.push('基本面与衍生品快照只说明当前情况，不回填历史信号。','解锁日历、协议收入及新闻风险尚无可靠自动数据，请在事件风险中补充。');
    contextCache.set(a.id,out);
    return {...out,missing:[...out.missing],notes:[...out.notes]};
  }
  async function fundingHistory(a,bars,tf,signal) {
    if(a.kind!=='um')return {funding:[],fundingComplete:true};
    if(!bars?.length)return {funding:[],fundingComplete:false};
    let start=Math.floor(bars[0].time*1000);
    const end=Math.min(Date.now(),Math.floor((bars.at(-1).time+(periods[tf]||86400))*1000)-1), rows=[];
    for(let page=0;page<32&&start<=end;page++) {
      const data=await request(binanceUrl(a,'fundingRate',{startTime:start,endTime:end,limit:1000}),signal);
      if(!Array.isArray(data))throw Error('资金费历史响应无效');
      if(!data.length)break;
      for(const row of data)if(row.symbol===a.symbol&&Number.isFinite(Number(row.fundingRate)))rows.push({time:Number(row.fundingTime)/1000,rate:Number(row.fundingRate),...(Number(row.markPrice)>0?{markPrice:Number(row.markPrice)}:{})});
      const next=Number(data.at(-1).fundingTime)+1;
      if(next<=start)throw Error('资金费历史未向前推进');
      start=next;if(data.length<1000)break;
    }
    const funding=[...new Map(rows.map(r=>[r.time,r])).values()].sort((l,r)=>l.time-r.time);
    // The endpoint can omit early history; call this complete only with coverage at both edges.
    const first=bars[0].time,last=bars.at(-1).time+(periods[tf]||86400);
    const complete=funding.length>0 && funding[0].time<=first+86400 && funding.at(-1).time>=last-86400 && start<=end+1;
    return {funding,fundingComplete:complete,fundingFrom:funding[0]?.time,fundingTo:funding.at(-1)?.time};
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
      const rows=await request(binanceUrl(a,'fundingRate',{startTime:Math.floor(from*1000),endTime:Date.now(),limit:1000}),signal);
      if(!Array.isArray(rows)||rows.length>=1000)throw Error('近期资金费响应不完整');
      return rows.filter(r=>r.symbol===a.symbol).map(r=>({assetId:a.id,time:Number(r.fundingTime)/1000,rate:Number(r.fundingRate),...(Number(r.markPrice)>0?{markPrice:Number(r.markPrice)}:{})}));
    },
    live:async(a,tf,signal,{sinceFunding}={})=>{
      if(!eligible(a))throw Error('模拟盘支持 USDT 现货或 USDT / USDC U 本位永续。');
      const [book,rows,server]=await Promise.all([
        request(binanceUrl(a,'ticker/bookTicker'),signal),
        request(binanceUrl(a,'klines',{interval:tf,limit:3}),signal),
        request(venues[a.kind??'spot'].rest+'/time',signal)
      ]);
      const now=Number(server.serverTime)/1000,bid=Number(book.bidPrice),ask=Number(book.askPrice);
      if(!Number.isFinite(now)||!(bid>0)||!(ask>=bid))throw Error('实时报价无效');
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
              for(const r of list)funding.push({time:Number(r.fundingTime)/1000,rate:Number(r.fundingRate),...(Number(r.markPrice)>0?{markPrice:Number(r.markPrice)}:{})});
              if(list.length<1000){finished=true;break;}
              const next=Number(list.at(-1).fundingTime)+1;if(next<=start)break;start=next;
            }
            fundingComplete=finished;
            liveFundingCache.set(a.id,{from,at:now,rows:funding,complete:finished});
          }
        }catch(e){if(signal?.aborted)throw e;fundingComplete=false;}
      }
      signal?.throwIfAborted();
      return {quote:{bid,ask,mark:(bid+ask)/2,time:Number(book.time)>0?Number(book.time)/1000:now},bar,closed,funding,fundingComplete,asOf:now};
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
      else {result.funding=[];result.fundingComplete=false;result.missing.push('历史资金费读取失败，回测未完整计入资金费');}
      if(a.kind==='um'&&!result.fundingComplete)result.missing.push('历史资金费覆盖不完整，净收益和概率仅为已获得成本下的估计');
      return result;
    },
    chartActive:()=>Boolean(chart),clearChart,paintChartStatus,
    showOnChart:async(a,tf,report)=>{
      if(!report.bars?.length)throw Error('缺少回测行情');
      choose(a,tf);historyCancel?.abort();epoch++;stopStream();stopStream=()=>{};streamPeriod=null;
      if(listingView){listingView.cancel.abort();clearTimeout(listingView.detailTimer);listingView.stopDetail?.();listingView=null;}
      const fillMap=new Map(),stopMap=new Map(report.stopSeries.map(row=>[row.time,row]));
      report.fills.forEach(fill=>{if(!fillMap.has(fill.time))fillMap.set(fill.time,[]);fillMap.get(fill.time).push(fill);});
      chart={asset:a,tf,report,bars:report.bars,fillMap,stopMap,indexMap:new Map(report.bars.map((b,i)=>[b.time,i]))};
      state.bars=report.bars;state.count=Math.min(150,report.bars.length);state.offset=0;state.rightSpace=2;state.cursor=null;axisScales.clear();
      const host=$('trendChartStatus');host.replaceChildren();host.hidden=false;
      host.style.cssText='padding:10px 16px;background:#eff7ff;border-block:1px solid #d8e6f5;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:14px;color:#18334d';
      const c=report.current;
      host.append(elm('strong','', '趋势模拟 · '+direction[c.position]),elm('span','','保护线 '+num(c.stop)),elm('span','',c.reason||'等待信号'));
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
