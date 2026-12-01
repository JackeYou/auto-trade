(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.TrendScanner=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const PERIODS={'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  const ENDPOINTS={um:'https://fapi.binance.com/fapi/v1',cm:'https://dapi.binance.com/dapi/v1'};
  const engines=()=>root.TrendEngine||(typeof require==='function'?require('./trend-engine.js'):null);
  const clock=()=>Date.now()/1000;
  const sessions=new Map(),barCache=new Map(),historyCache=new Map(),fundingCache=new Map();
  let universeCache=null,snapshot=null,active=null,nextRequestAt=0,nextFundingAt=0,blockedUntil=0;
  const finite=x=>Number.isFinite(x);
  function abortError(){const e=Error('扫描已取消');e.name='AbortError';return e;}
  function assertActive(signal){if(signal?.aborted)throw abortError();}
  function pause(ms,signal){
    assertActive(signal);if(ms<=0)return Promise.resolve();
    return new Promise((resolve,reject)=>{
      const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);resolve();};
      const cancel=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);reject(abortError());};
      const timer=setTimeout(finish,ms);signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  function limitError(until){const e=Error('Binance 请求限流，已停止本轮扫描；请等待后重试。');e.name='RateLimitError';e.retryAt=until;return e;}
  async function request(kind,path,params,signal){
    assertActive(signal);
    if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
    const funding=path==='fundingRate',at=Math.max(Date.now(),nextRequestAt,funding?nextFundingAt:0);
    nextRequestAt=at+100;if(funding)nextFundingAt=at+700;
    await pause(at-Date.now(),signal);
    if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
    const controller=new AbortController(),cancel=()=>controller.abort(),timer=setTimeout(cancel,12000);
    signal?.addEventListener('abort',cancel,{once:true});
    try{
      const response=await root.fetch(ENDPOINTS[kind]+'/'+path+(params?'?'+new URLSearchParams(params):''),{signal:controller.signal});
      if(response.status===429||response.status===418){
        const retry=Number(response.headers?.get?.('Retry-After'));
        blockedUntil=Date.now()+Math.max(response.status===418?300000:60000,finite(retry)&&retry>0?retry*1000:0);
        throw limitError(blockedUntil/1000);
      }
      if(!response.ok)throw Error('Binance '+kind.toUpperCase()+' '+path+' HTTP '+response.status);
      const result=await response.json();assertActive(signal);return result;
    }catch(error){if(signal?.aborted)throw abortError();throw error;}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
  }
  function assetOf(row,kind){
    return {id:kind.toUpperCase()+':'+row.symbol,market:'crypto',kind,symbol:row.symbol,base:row.baseAsset,
      quote:row.quoteAsset,name:row.baseAsset,mark:(row.baseAsset||row.symbol)[0],color:'#47667c',bg:'#eaf0f5',
      expiry:0,onboard:Number(row.onboardDate)||0,contractSize:Number(row.contractSize)||null,
      settlementAsset:row.marginAsset,contractType:'PERPETUAL'};
  }
  async function discover(signal){
    assertActive(signal);
    if(universeCache&&clock()-universeCache.asOf<300)return {...universeCache,assets:[...universeCache.assets],failures:[]};
    const results=await Promise.allSettled(Object.keys(ENDPOINTS).map(async kind=>{
      const data=await request(kind,'exchangeInfo',null,signal);
      if(!Array.isArray(data.symbols))throw Error('合约目录返回格式无效');
      return data.symbols.filter(r=>(r.contractStatus??r.status)==='TRADING'&&r.contractType==='PERPETUAL').map(r=>assetOf(r,kind));
    }));
    assertActive(signal);
    const assets=[],failures=[];
    results.forEach((result,i)=>{
      if(result.status==='fulfilled')assets.push(...result.value);
      else failures.push({market:Object.keys(ENDPOINTS)[i],reason:result.reason.message,rateLimited:result.reason.name==='RateLimitError'});
    });
    const result={assets:[...new Map(assets.map(a=>[a.id,a])).values()],asOf:clock(),failures,complete:failures.length===0};
    if(result.complete)universeCache=result;
    return result;
  }
  function barsOf(rows,asOf){
    if(!Array.isArray(rows))throw Error('K 线返回格式无效');
    const parsed=[];
    for(const row of rows){
      if(!Array.isArray(row)||row.length<7)throw Error('K 线缺少收盘时间');
      const b={time:Number(row[0])/1000,open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[5]),closeTime:Number(row[6])/1000};
      if(b.closeTime>=asOf)continue;
      if(!Object.values(b).every(finite)||b.time<=0||b.high<b.low||b.low<=0||b.open<b.low||b.open>b.high||b.close<b.low||b.close>b.high||b.volume<0)throw Error('K 线价格或时间无效');
      parsed.push(b);
    }
    return [...new Map(parsed.map(b=>[b.time,b])).values()].sort((a,b)=>a.time-b.time);
  }
  function validateSequence(bars,tf){
    const seconds=PERIODS[tf];
    for(let i=1;i<bars.length;i++)if(bars[i].time-bars[i-1].time!==seconds)throw Error('已收盘行情存在缺失 K 线');
    return bars;
  }
  async function recent(asset,tf,asOf,signal){
    const offset=tf==='1w'?345600:0,bucket=Math.floor((asOf-offset)/PERIODS[tf]);
    const key=asset.id+'|'+tf+'|'+bucket,old=barCache.get(key);
    if(old)return old;
    const rows=await request(asset.kind,'klines',{symbol:asset.symbol,interval:tf,limit:32,endTime:Math.floor(asOf*1000)-1},signal);
    const bars=validateSequence(barsOf(rows,asOf),tf);
    if(bars.length<21)throw Error('上市时间短，已收盘 K 线不足 21 根');
    if(asOf-(bars.at(-1).time+PERIODS[tf])>PERIODS[tf])throw Error('最新已收盘行情滞后');
    barCache.set(key,bars);if(barCache.size>2000)barCache.delete(barCache.keys().next().value);
    return bars;
  }
  async function history(asset,tf,count,asOf,signal){
    const seconds=PERIODS[tf],offset=tf==='1w'?345600:0;
    const key=asset.id+'|'+tf+'|'+count+'|'+Math.floor((asOf-offset)/seconds);
    if(historyCache.has(key))return historyCache.get(key);
    const prefix=asset.id+'|'+tf+'|'+count+'|';
    const previous=[...historyCache.entries()].filter(([k,v])=>k.startsWith(prefix)&&v.length).map(([,v])=>v).sort((a,b)=>b.at(-1).time-a.at(-1).time)[0];
    if(previous&&asOf>previous.at(-1).time&&asOf-previous.at(-1).time<Math.min(900*seconds,200*86400)){
      const update=await request(asset.kind,'klines',{symbol:asset.symbol,interval:tf,startTime:previous.at(-1).time*1000,endTime:Math.floor(asOf*1000)-1,limit:1000},signal);
      const bars=validateSequence([...new Map([...previous,...barsOf(update,asOf)].map(b=>[b.time,b])).values()].sort((a,b)=>a.time-b.time).slice(-count),tf);
      if(asOf-(bars.at(-1).time+seconds)>=seconds)throw Error('增量历史未覆盖最新收盘');
      historyCache.set(key,bars);if(historyCache.size>40)historyCache.delete(historyCache.keys().next().value);return bars;
    }
    const rows=[];let end=Math.floor(asOf*1000)-1;
    for(let page=0;page<64&&rows.length<count;page++){
      const limit=Math.min(1000,count-rows.length),params={symbol:asset.symbol,interval:tf,limit,endTime:end};
      // COIN-M bounds start/end to 200 days, including on weekly requests.
      if(asset.kind==='cm')params.startTime=Math.max(asset.onboard||0,end-200*86400000+1);
      const result=await request(asset.kind,'klines',params,signal);
      if(!Array.isArray(result))throw Error('历史 K 线返回格式无效');
      if(!result.length)break;
      const batch=barsOf(result,asOf);rows.unshift(...batch);
      const next=Number(result[0][0])-1;
      if(!finite(next)||next>=end)throw Error('历史 K 线分页没有向前推进');
      end=next;
      if(asset.onboard&&end<asset.onboard)break;
      if(asset.kind!=='cm'&&result.length<limit)break;
      if(asset.kind==='cm'&&result.length<limit&&Number(result[0][0])>params.startTime+seconds*1000)break;
    }
    const bars=validateSequence([...new Map(rows.map(b=>[b.time,b])).values()].sort((a,b)=>a.time-b.time).slice(-count),tf);
    historyCache.set(key,bars);if(historyCache.size>40)historyCache.delete(historyCache.keys().next().value);
    return bars;
  }
  async function fundingHistory(asset,bars,tf,asOf,signal){
    const from=bars[0].time,to=Math.min(asOf,bars.at(-1).time+PERIODS[tf]);
    const key=asset.id+'|'+from+'|'+to,cached=fundingCache.get(key);
    if(cached&&(cached.fundingComplete||clock()-cached.cachedAt<30))return cached;
    let cursor=Math.floor(from*1000),finished=false;const rows=[];
    for(let page=0;page<64;page++){
      const data=await request(asset.kind,'fundingRate',{symbol:asset.symbol,startTime:cursor,endTime:Math.floor(to*1000)-1,limit:1000},signal);
      if(!Array.isArray(data))throw Error('资金费历史格式无效');
      for(const r of data){
        const time=Number(r.fundingTime)/1000,rate=Number(r.fundingRate),markPrice=Number(r.markPrice);
        if(r.symbol!==asset.symbol||!finite(time)||!finite(rate))throw Error('资金费历史数据无效');
        if(time>=from&&time<to)rows.push({time,rate,...(markPrice>0?{markPrice}:{})});
      }
      if(data.length<1000){finished=true;break;}
      const next=Number(data.at(-1).fundingTime)+1;if(!finite(next)||next<=cursor)throw Error('资金费分页没有向前推进');
      cursor=next;if(cursor>=to*1000){finished=true;break;}
    }
    const funding=[...new Map(rows.map(r=>[r.time,r])).values()].sort((a,b)=>a.time-b.time);
    const result={funding,cachedAt:clock(),fundingComplete:finished&&funding.length>0&&funding[0].time<=from+86400&&funding.at(-1).time>=to-86400&&funding.every((f,i)=>i===0||f.time-funding[i-1].time<=86400)};
    fundingCache.set(key,result);if(fundingCache.size>80)fundingCache.delete(fundingCache.keys().next().value);
    return result;
  }
  function unknownMetric(trend=false,breakout=false,enabled=true){return {known:false,n:0,p:null,netP:null,G:null,L:null,c:null,expectancy:null,low:null,high:null,trend,breakout,enabled,passed:0,total:4,canOpen:false};}
  function score(prob,trend,breakout,enabled,spread,complete){
    const known=!!prob.known,c=known&&finite(spread)?prob.avgCost+spread:null;
    const expectancy=known&&c!==null?prob.grossP*prob.avgGrossWin-(1-prob.grossP)*prob.avgGrossLoss-c:null;
    const gates=[trend&&enabled,breakout,known&&expectancy>0,complete&&finite(spread)];
    return {p:known?prob.grossP:null,netP:known?prob.p:null,G:known?prob.avgGrossWin:null,L:known?prob.avgGrossLoss:null,c,expectancy,
      n:prob.n,known,low:prob.low,high:prob.high,trend,breakout,enabled,passed:gates.filter(Boolean).length,total:4,canOpen:false,method:prob.method};
  }
  function compareRows(a,b){
    const rank={candidate:0,blocked:1,insufficient:2,research_only:3,waiting:4,no_signal:5,error:6};
    const x=a.side===1?a.metrics?.long:a.metrics?.short,y=b.side===1?b.metrics?.long:b.metrics?.short;
    return (rank[a.status]??9)-(rank[b.status]??9)||(y?.expectancy??-Infinity)-(x?.expectancy??-Infinity)||(b.volume24h||0)-(a.volume24h||0)||a.asset.id.localeCompare(b.asset.id);
  }
  async function scan(config,{signal,onProgress}={}){
    if(!PERIODS[config?.tf]||!Number.isInteger(config.count)||config.count<100||config.count>5000)throw Error('扫描周期或历史范围无效');
    if(active)throw Error('已有全市场扫描进行中，请先停止后再启动。');
    const controller=new AbortController();active=controller;
    const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    const ownSignal=controller.signal;
    snapshot={asOf:clock(),tf:config.tf,total:0,scanned:0,failed:0,candidates:0,phase:'discovering',complete:false,cancelled:false,rows:[],universeFailures:[]};
    const publish=()=>{snapshot.candidates=snapshot.rows.filter(r=>r.status==='candidate').length;onProgress?.({...snapshot,rows:[...snapshot.rows].sort(compareRows)});};
    const failRow=(row,error)=>{row.status='error';row.reason=error.message;row.researchReady=false;snapshot.failed++;};
    async function workers(items,job){
      let cursor=0;
      const results=await Promise.allSettled(Array.from({length:Math.min(3,items.length)},async()=>{
        while(cursor<items.length&&!ownSignal.aborted&&Date.now()>=blockedUntil){
          const item=items[cursor++];await job(item);await pause(0,ownSignal);
        }
      }));
      const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
    }
    try{
      publish();const universe=await discover(ownSignal);snapshot.universeFailures=universe.failures;snapshot.total=universe.assets.length;
      if(universe.failures.some(f=>f.rateLimited))throw limitError(blockedUntil/1000);
      if(!universe.assets.length)throw Error(universe.failures.map(f=>f.reason).join('；')||'Binance 未返回交易中的永续合约');
      const marketData={};
      await Promise.all(Object.keys(ENDPOINTS).filter(k=>universe.assets.some(a=>a.kind===k)).map(async kind=>{
        const data=await Promise.allSettled([request(kind,'time',null,ownSignal),request(kind,'ticker/24hr',null,ownSignal)]);
        if(data.some(r=>r.status==='rejected'&&r.reason.name==='RateLimitError'))throw data.find(r=>r.status==='rejected'&&r.reason.name==='RateLimitError').reason;
        if(data[0].status!=='fulfilled'||!finite(Number(data[0].value.serverTime)))throw Error(kind.toUpperCase()+' 无法确认交易所服务器时间');
        marketData[kind]={asOf:Number(data[0].value.serverTime)/1000,tickers:new Map(data[1].status==='fulfilled'&&Array.isArray(data[1].value)?data[1].value.map(r=>[r.symbol,r]):[])};
      }));
      snapshot.asOf=Math.min(...Object.values(marketData).map(v=>v.asOf));snapshot.phase='screening';
      snapshot.rows=universe.assets.map(asset=>{
        const ticker=marketData[asset.kind].tickers.get(asset.symbol),volume=asset.kind==='um'?Number(ticker?.quoteVolume):Number(ticker?.volume)*asset.contractSize;
        return {asset,status:'waiting',reason:'等待完整收盘突破筛选',side:0,metrics:null,volume24h:finite(volume)?volume:null,spread:null,signalTime:null,executable:asset.kind==='um'&&['USDT','USDC'].includes(asset.quote),researchReady:false};
      }).sort((a,b)=>(b.volume24h||0)-(a.volume24h||0));
      publish();
      await workers(snapshot.rows,async row=>{
        let processed=false;
        try{
          const bars=await recent(row.asset,config.tf,snapshot.asOf,ownSignal),b=bars.at(-1),past=bars.slice(-21,-1);
          const up=b.close>Math.max(...past.map(v=>v.high)),down=b.close<Math.min(...past.map(v=>v.low));
          row.side=up&&config.options.allowLong!==false?1:down&&config.options.allowShort!==false?-1:0;
          row.signalTime=b.time+PERIODS[config.tf];row.metrics={long:unknownMetric(false,up,config.options.allowLong!==false),short:unknownMetric(false,down,config.options.allowShort!==false),lastClosedTime:row.signalTime,price:b.close};
          processed=true;row.status=row.side?'waiting':'no_signal';row.reason=row.side?'收盘突破成立，等待完整历史研究':'最近完整收盘未突破此前 20 根区间，当前没有入场信号';
        }catch(error){if(error.name==='AbortError')throw error;processed=true;failRow(row,error);}
        finally{if(processed)snapshot.scanned++;publish();}
      });
      assertActive(ownSignal);
      if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
      snapshot.phase='researching';publish();
      await workers(snapshot.rows.filter(r=>r.status==='waiting'&&r.side),async row=>{
        try{
          const bars=await history(row.asset,config.tf,row.executable?config.count+250:250,snapshot.asOf,ownSignal);
          if(bars.length<60)throw Error('完整历史不足 60 根，无法初始化趋势');
          const last=bars.at(-1),bs=PERIODS[config.tf];
          if(last.time+bs!==row.signalTime)throw Error('预筛与历史研究收盘时间不一致，请重扫');
          if(!row.executable){
            const emaFast=engines().ema(bars.map(b=>b.close),20).at(-1),emaSlow=engines().ema(bars.map(b=>b.close),50).at(-1);
            row.metrics.emaFast=emaFast;row.metrics.emaSlow=emaSlow;row.metrics.long.trend=emaFast>emaSlow;row.metrics.short.trend=emaFast<emaSlow;
            const aligned=row.side===1?emaFast>emaSlow:emaFast<emaSlow;
            row.status=aligned?'research_only':'no_signal';row.reason=!aligned?'收盘突破但均线趋势方向不一致':row.asset.kind==='cm'?'币本位永续价格信号研究；反向合约未按币本位核算，不输出线性净期望或自动开仓':'该结算币种暂不支持模拟账本，仅展示价格信号';row.researchReady=false;
          }else{
            let funding;
            try{funding=await fundingHistory(row.asset,bars,config.tf,snapshot.asOf,ownSignal);}catch(error){if(['AbortError','RateLimitError'].includes(error.name))throw error;funding={funding:[],fundingComplete:false,error:error.message};}
            const book=await request(row.asset.kind,'ticker/bookTicker',{symbol:row.asset.symbol},ownSignal);
            const bid=Number(book.bidPrice),ask=Number(book.askPrice);
            if(book.symbol!==row.asset.symbol||!(bid>0)||!(ask>=bid))throw Error('买卖报价无效');
            row.spread=(ask-bid)/((ask+bid)/2);
            const options={...config.options,allowLong:config.options.allowLong!==false,allowShort:config.options.allowShort!==false,barSeconds:bs,asOf:snapshot.asOf,startIndex:Math.max(0,bars.length-config.count),funding:funding.funding,requirePositiveExpectancy:false};
            // The ungated baseline supplies completed causal samples. Execution rechecks
            // sample expectancy in TrendSession.decide, rather than fabricating a probability.
            const report=engines().run(bars,options);report.bars=bars;
            const ind=report.indicators,i=bars.length-1;
            const long=score(report.probability.long,ind.fast[i]>ind.slow[i],last.close>ind.high[i],options.allowLong,row.spread,funding.fundingComplete);
            const short=score(report.probability.short,ind.fast[i]<ind.slow[i],last.close<ind.low[i],options.allowShort,row.spread,funding.fundingComplete);
            row.metrics={long,short,lastClosedTime:row.signalTime,price:(ask+bid)/2,emaFast:ind.fast[i],emaSlow:ind.slow[i],atr:ind.atr[i],volumeRatio:ind.volumeRatio[i]};
            const chosen=row.side===1?long:short;
            row.status=!chosen.trend?'no_signal':!chosen.known?'insufficient':!funding.fundingComplete||!(chosen.expectancy>0)?'blocked':'candidate';
            row.reason=!chosen.trend?'收盘突破但均线趋势方向不一致':!chosen.known?'已结束历史样本不足，不输出开单概率':!funding.fundingComplete?'历史资金费不完整，不能据此开仓':!(chosen.expectancy>0)?'计入历史成本和当前价差后净期望不为正':'技术条件、历史样本及成本门槛通过；仍需逐标的基本面与事件评估';
            const context={asOf:snapshot.asOf,source:'Binance',...funding,missing:['市值、供给与事件未自动评估'],notes:['全市场研究仅使用收盘量价及历史资金费，基本面与事件需逐标的评估']};
            const session={asset:row.asset,tf:config.tf,bars,report,reference:report,options:{...options,requirePositiveExpectancy:true},context,count:config.count,asOf:snapshot.asOf};
            sessions.set(row.asset.id,session);if(sessions.size>40)sessions.delete(sessions.keys().next().value);
            row.researchReady=true;
          }
        }catch(error){if(error.name==='AbortError')throw error;failRow(row,error);}
        publish();
      });
      assertActive(ownSignal);
      if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
      snapshot.phase='complete';snapshot.complete=snapshot.scanned===snapshot.total&&snapshot.failed===0&&snapshot.universeFailures.length===0;
    }catch(error){
      snapshot.cancelled=error.name==='AbortError';snapshot.phase=snapshot.cancelled?'cancelled':error.name==='RateLimitError'?'rate_limited':'error';snapshot.error=error.message;
      if(error.retryAt)snapshot.retryAt=error.retryAt;
      // Retain unprocessed rows as waiting; never label an interrupted scan complete.
    }finally{
      signal?.removeEventListener('abort',cancel);active=null;snapshot.finishedAt=clock();snapshot.rows.sort(compareRows);publish();
    }
    return snapshot;
  }
  return Object.freeze({discover,scan,getSnapshot:()=>snapshot,getSession:id=>sessions.get(id)||null,stop:()=>active?.abort()});
});
