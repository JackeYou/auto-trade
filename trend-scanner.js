(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.TrendScanner=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const PERIODS={'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  const ENDPOINTS={um:'https://fapi.binance.com/fapi/v1',cm:'https://dapi.binance.com/dapi/v1'};
  const HISTORY_LIMIT=256,SESSION_LIMIT=128,PROGRESS_INTERVAL=150;
  const FUNDING_PAGE=200;
  const engines=()=>root.TrendEngine||(typeof require==='function'?require('./trend-engine.js'):null);
  const clock=()=>Date.now()/1000;
  const sessions=new Map(),barCache=new Map(),historyCache=new Map(),fundingCache=new Map(),rollingFunding=new Map();
  let universeCache=null,snapshot=null,active=null,lastSessionConfig=null,nextRequestAt=0,nextFundingAt=0,blockedUntil=0;
  const finite=x=>Number.isFinite(x);
  const wireNumber=x=>(typeof x==='number'||(typeof x==='string'&&x.trim()!==''))&&finite(Number(x));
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
    const funding=path==='fundingRate'||path==='fundingInfo',at=Math.max(Date.now(),nextRequestAt,funding?nextFundingAt:0);
    nextRequestAt=at+100;if(funding)nextFundingAt=at+700;
    await pause(at-Date.now(),signal);
    if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
    const controller=new AbortController(),cancel=()=>controller.abort(),timer=setTimeout(cancel,12000);
    signal?.addEventListener('abort',cancel,{once:true});
    try{
      const base=kind==='spot'?'https://api.binance.com/api/v3':ENDPOINTS[kind];
      const response=await root.fetch(base+'/'+path+(params?'?'+new URLSearchParams(params):''),{signal:controller.signal,cache:'no-store',credentials:'omit'});
      if(response.status===429||response.status===418){
        const value=response.headers?.get?.('Retry-After'),seconds=Number(value);
        const retry=value&&finite(seconds)&&seconds>=0?Date.now()+seconds*1000:Date.parse(value);
        blockedUntil=Math.max(blockedUntil,finite(retry)?retry:Date.now()+(response.status===418?300000:60000));
        throw limitError(blockedUntil/1000);
      }
      if(!response.ok)throw Error('Binance '+kind.toUpperCase()+' '+path+' HTTP '+response.status);
      const result=await response.json();assertActive(signal);return result;
    }catch(error){
      if(signal?.aborted)throw abortError();
      if(controller.signal.aborted)throw Error('Binance '+kind.toUpperCase()+' '+path+' 传输超时');
      if(error.name==='TypeError')throw Error('Binance '+kind.toUpperCase()+' '+path+' 网络请求失败');
      throw error;
    }
    finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
  }
  function assetOf(row,kind){
    return {id:kind.toUpperCase()+':'+row.symbol,market:'crypto',kind,symbol:row.symbol,base:row.baseAsset,
      quote:row.quoteAsset,name:row.baseAsset,mark:(row.baseAsset||row.symbol)[0],color:'#47667c',bg:'#eaf0f5',
      expiry:0,onboard:Number(row.onboardDate)||0,contractSize:Number(row.contractSize)||null,
      settlementAsset:row.marginAsset,contractType:'PERPETUAL'};
  }
  async function discover(signal,{fresh=false}={}){
    assertActive(signal);
    if(!fresh&&universeCache&&clock()-universeCache.asOf<300)return {...universeCache,assets:[...universeCache.assets],failures:[]};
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
  function barsOf(rows,asOf,barSeconds){
    if(!Array.isArray(rows))throw Error('K 线返回格式无效');
    const parsed=[];
    for(const row of rows){
      if(!Array.isArray(row)||row.length<7)throw Error('K 线缺少收盘时间');
      if(!row.slice(0,7).every(wireNumber)||Number(row[6])!==Number(row[0])+barSeconds*1000-1)throw Error('K 线时间或必填行情字段异常');
      const b={time:Number(row[0])/1000,open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[5]),closeTime:Number(row[6])/1000};
      const rawBuy=row[9];
      if(typeof rawBuy==='number'||(typeof rawBuy==='string'&&rawBuy.trim()!=='')){
        const buy=Number(rawBuy);
        if(finite(buy)&&buy>=0&&buy<=b.volume)b.takerBuyVolume=buy;
      }
      if(b.closeTime>=asOf||b.time+barSeconds>asOf)continue;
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
  async function recent(asset,tf,asOf,signal,lookback){
    const offset=tf==='1w'?345600:0,bucket=Math.floor((asOf-offset)/PERIODS[tf]),limit=Math.max(32,lookback+2);
    const key=asset.id+'|'+tf+'|'+bucket+'|'+limit,old=barCache.get(key);
    if(old)return old;
    const rows=await request(asset.kind,'klines',{symbol:asset.symbol,interval:tf,limit,endTime:Math.floor(asOf*1000)-1},signal);
    const bars=validateSequence(barsOf(rows,asOf,PERIODS[tf]),tf);
    if(bars.length<lookback+1)throw Error('已收盘 K 线不足 '+(lookback+1)+' 根');
    if(asOf-(bars.at(-1).time+PERIODS[tf])>PERIODS[tf])throw Error('最新已收盘行情滞后');
    barCache.set(key,bars);if(barCache.size>2000)barCache.delete(barCache.keys().next().value);
    return bars;
  }
  function cacheHistory(key,bars){
    // Keep only the newest bucket for a symbol/period/count, not many copies of
    // almost identical history. Exact-key hits still use the exchange cutoff.
    const prefix=key.slice(0,key.lastIndexOf('|')+1);
    for(const oldKey of historyCache.keys())if(oldKey!==key&&oldKey.startsWith(prefix))historyCache.delete(oldKey);
    historyCache.delete(key);historyCache.set(key,bars);
    if(historyCache.size>HISTORY_LIMIT)historyCache.delete(historyCache.keys().next().value);
  }
  async function history(asset,tf,count,asOf,signal){
    const seconds=PERIODS[tf],offset=tf==='1w'?345600:0;
    const key=asset.id+'|'+tf+'|'+count+'|'+Math.floor((asOf-offset)/seconds);
    if(historyCache.has(key)){
      const cached=historyCache.get(key);historyCache.delete(key);historyCache.set(key,cached);return cached;
    }
    const prefix=asset.id+'|'+tf+'|'+count+'|';
    const previous=[...historyCache.entries()].filter(([k,v])=>k.startsWith(prefix)&&v.length).map(([,v])=>v).sort((a,b)=>b.at(-1).time-a.at(-1).time)[0];
    if(previous&&asOf>previous.at(-1).time&&asOf-previous.at(-1).time<Math.min(900*seconds,200*86400)){
      const update=await request(asset.kind,'klines',{symbol:asset.symbol,interval:tf,startTime:previous.at(-1).time*1000,endTime:Math.floor(asOf*1000)-1,limit:1000},signal);
      const bars=validateSequence([...new Map([...previous,...barsOf(update,asOf,seconds)].map(b=>[b.time,b])).values()].sort((a,b)=>a.time-b.time).slice(-count),tf);
      if(asOf-(bars.at(-1).time+seconds)>=seconds)throw Error('增量历史未覆盖最新收盘');
      cacheHistory(key,bars);return bars;
    }
    const rows=[];let end=(Math.floor((asOf-offset)/seconds)*seconds+offset)*1000-1;
    for(let page=0;page<64&&rows.length<count;page++){
      const limit=Math.min(1000,count-rows.length),params={symbol:asset.symbol,interval:tf,limit,endTime:end};
      // COIN-M bounds start/end to 200 days, including on weekly requests.
      if(asset.kind==='cm')params.startTime=Math.max(asset.onboard||0,end-Math.min(200*86400000,limit*seconds*1000)+1);
      const result=await request(asset.kind,'klines',params,signal);
      if(!Array.isArray(result))throw Error('历史 K 线返回格式无效');
      if(!result.length)break;
      const batch=barsOf(result,asOf,seconds);rows.unshift(...batch);
      const next=Number(result[0][0])-1;
      if(!finite(next)||next>=end)throw Error('历史 K 线分页没有向前推进');
      end=next;
      if(asset.onboard&&end<asset.onboard)break;
      if(asset.kind!=='cm'&&result.length<limit)break;
      if(asset.kind==='cm'&&result.length<limit&&Number(result[0][0])>params.startTime+seconds*1000)break;
    }
    const bars=validateSequence([...new Map(rows.map(b=>[b.time,b])).values()].sort((a,b)=>a.time-b.time).slice(-count),tf);
    cacheHistory(key,bars);
    return bars;
  }
  async function fundingHistory(asset,bars,tf,asOf,signal,rolling=false){
    const first=bars[0].time,from=Math.max(0,first-86400),to=Math.min(asOf,bars.at(-1).time+PERIODS[tf]);
    const key=asset.id+'|'+from+'|'+to,cached=fundingCache.get(key);
    if(cached&&((cached.immutable&&cached.value.fundingComplete)||clock()-cached.value.cachedAt<30))return cached.value;
    const previous=rolling?rollingFunding.get(asset.id):null;
    const overlap=previous&&previous.from<=from&&previous.to<=to&&to-previous.to<86400?Math.max(from,previous.to-86400):from;
    let cursor=Math.floor(overlap*1000),finished=false;
    const rows=overlap>from?previous.funding.filter(f=>f.time>=from&&f.time<overlap):[];
    for(let page=0;page<64;page++){
      const data=await request(asset.kind,'fundingRate',{symbol:asset.symbol,startTime:cursor,endTime:Math.floor(to*1000),limit:FUNDING_PAGE},signal);
      if(!Array.isArray(data))throw Error('资金费历史格式无效');
      for(const r of data){
        if(!r||r.symbol!==asset.symbol||!wireNumber(r.fundingTime)||Number(r.fundingTime)<=0||!wireNumber(r.fundingRate))throw Error('资金费历史数据无效');
        const time=Number(r.fundingTime)/1000,rate=Number(r.fundingRate),row={time,rate};
        if(r.markPrice!==undefined&&r.markPrice!==null&&r.markPrice!==''){
          if(!wireNumber(r.markPrice)||Number(r.markPrice)<=0)throw Error('资金费历史标记价无效');
          row.markPrice=Number(r.markPrice);
        }
        if(r.availableAt!==undefined&&r.availableAt!==null){
          if(!wireNumber(r.availableAt)||Number(r.availableAt)<Number(r.fundingTime))throw Error('资金费历史发布时间无效');
          row.availableAt=Number(r.availableAt)/1000;
        }
        if(time>=from&&time<=to)rows.push(row);
      }
      if(data.length<FUNDING_PAGE){finished=true;break;}
      const next=Number(data.at(-1).fundingTime)+1;if(!finite(next)||next<=cursor)throw Error('资金费分页没有向前推进');
      cursor=next;if(cursor>Math.floor(to*1000)){finished=true;break;}
    }
    const funding=[...new Map(rows.map(r=>[r.time,r])).values()].sort((a,b)=>a.time-b.time);
    const result={funding,cachedAt:clock(),fundingFetched:finished,fundingComplete:false};
    // Future publications remain available for later decisions, but cannot fill
    // a historical cost-coverage gap before either the close or observed clock.
    const cutoff=Math.min(to,result.cachedAt),visible=funding.filter(f=>(f.availableAt??f.time)<=cutoff);
    result.fundingComplete=finished&&visible.length>0&&visible[0].time<=first+86400&&visible.at(-1).time>=to-86400&&visible.every((f,i)=>i===0||f.time-visible[i-1].time<=86400);
    // Settlement intervals vary, and even a pre-close record can be published
    // late. Every recent close uses the short TTL, regardless of endpoint rows.
    // Coverage is separate from cache finality; keep ledger cost status intact.
    const pendingSettlement=result.cachedAt-to<300;
    fundingCache.set(key,{value:result,immutable:!pendingSettlement});if(fundingCache.size>80)fundingCache.delete(fundingCache.keys().next().value);
    if(rolling&&result.fundingComplete){
      rollingFunding.delete(asset.id);rollingFunding.set(asset.id,{from,to,funding});
      if(rollingFunding.size>750)rollingFunding.delete(rollingFunding.keys().next().value);
    }
    return result;
  }
  function unknownMetric(trend=false,breakout=false,enabled=true){return {known:false,n:0,p:null,pNet:null,netP:null,grossP:null,G:null,L:null,c:null,expectancy:null,low:null,high:null,trend,breakout,enabled,canOpen:false};}
  function compareRows(a,b){
    const rank={candidate:0,blocked:1,insufficient:2,research_only:3,waiting:4,no_signal:5,error:6};
    const x=a.side===1?a.metrics?.long:a.metrics?.short,y=b.side===1?b.metrics?.long:b.metrics?.short;
    return (rank[a.status]??9)-(rank[b.status]??9)||(y?.expectancy??-Infinity)-(x?.expectancy??-Infinity)||(b.volume24h||0)-(a.volume24h||0)||a.asset.id.localeCompare(b.asset.id);
  }
  function bulkGate(row, market, maxSpread) {
    const {asset}=row, symbol=asset.symbol;
    const ticker=market.tickers.get(symbol), book=market.books.get(symbol), premium=market.premiums.get(symbol);
    if (!ticker || !book || !premium) throw Error('批量 ticker、盘口或资金费目录缺少该合约');
    const volume=asset.kind==='um'?ticker.quoteVolume:ticker.volume;
    if (![volume,ticker.closeTime,book.bidPrice,book.askPrice,book.time,premium.lastFundingRate,premium.markPrice,premium.time,premium.nextFundingTime].every(wireNumber)) throw Error('批量初筛字段缺失或无效');
    const mid=(+book.askPrice + +book.bidPrice)/2, spread=(book.askPrice-book.bidPrice)/mid;
    row.screen={tickerAt:+ticker.closeTime/1000,bookAt:+book.time/1000,fundingAt:+premium.time/1000,
      spread:Number.isFinite(spread)?spread:null,fundingRate:+premium.lastFundingRate,turnover:row.volume24h};
    if ([row.screen.tickerAt,row.screen.bookAt,row.screen.fundingAt].some(t=>t<=0 || market.asOf-t>120 || t-market.asOf>8)) return '批量行情过期';
    if (!(+volume>0 && +book.bidPrice>0 && +book.askPrice>=+book.bidPrice && +premium.markPrice>0)) return '无有效成交量或双边报价';
    if (spread>maxSpread) return '买卖点差超限';
    if (+premium.nextFundingTime/1000<=market.asOf || Math.abs(+premium.lastFundingRate)>0.01) return '资金费时点或费率超限';
    if (Math.abs(+premium.markPrice/mid-1)>0.02) return '标记价偏离盘口';
    return '';
  }
  function coverage(rows,total=rows.length) {
    const reasons={},count=k=>rows.filter(r=>r[k]).length;
    for(const row of rows) if(!row.fullDone){
      const why=row.omitted || (row.status==='error'?'数据读取失败':row.status==='waiting'?'等待处理':'未触发收盘条件');
      reasons[why]=(reasons[why]||0)+1;
    }
    if(total>rows.length)reasons['批量目录尚未核对']=total-rows.length;
    return {discovered:total,batchChecked:count('batchChecked'),batchPassed:count('batchPassed'),triggerChecked:count('triggerChecked'),
      fullStarted:count('fullStarted'),fullDone:count('fullDone'),priceOnlyDone:count('priceOnlyDone'),inverseDone:rows.filter(r=>r.priceOnlyDone&&r.asset.kind==='cm').length,
      reasons,notRefined:total-count('fullDone')};
  }
  async function scan(config,{signal,onProgress}={}){
    if(!PERIODS[config?.tf]||!Number.isInteger(config.count)||config.count<100||config.count>5000)throw Error('扫描周期或历史范围无效');
    if(active)throw Error('已有全市场扫描进行中，请先停止后再启动。');
    const api=engines(),settings=api.optionsFor({...config.options,assetId:null,period:config.tf,barSeconds:PERIODS[config.tf]});
    const formula=api.formulaOptionsFor(settings),lookback=formula.breakout,warmup=api.warmupBars(settings);
    const triggerLabel=type=>type==='roc'?'ROC('+lookback+') 方向':'收盘通道('+lookback+') 突破';
    const evidenceSnapshots=root.TrendEvidence?.getSnapshots()??[];
    const controller=new AbortController();active=controller;
    lastSessionConfig={tf:config.tf,count:config.count,options:settings};
    const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    const ownSignal=controller.signal;
    snapshot={asOf:clock(),tf:config.tf,total:0,scanned:0,failed:0,candidates:0,phase:'discovering',complete:false,cancelled:false,rows:[],universeFailures:[],batchFailures:[]};
    let publishedAt=-Infinity,publishedScanned=-1,progressRows=snapshot.rows;
    const publish=(force=false)=>{
      const at=Date.now(),firstResult=snapshot.scanned===1&&publishedScanned<1;
      if(!force&&!firstResult&&at-publishedAt<PROGRESS_INTERVAL)return;
      publishedAt=at;publishedScanned=snapshot.scanned;
      // Progress already shares mutable row objects. Reuse one ordered view per
      // scan instead of cloning the entire universe after every symbol. The UI
      // sorts its own visible view; phase/final/new-candidate updates stay immediate.
      if(onProgress){progressRows.sort(compareRows);onProgress({...snapshot,rows:progressRows});}
    };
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
      publish(true);const universe=await discover(ownSignal);snapshot.universeFailures=universe.failures;snapshot.total=universe.assets.length;
      if(universe.failures.some(f=>f.rateLimited))throw limitError(blockedUntil/1000);
      if(!universe.assets.length)throw Error(universe.failures.map(f=>f.reason).join('；')||'Binance 未返回交易中的永续合约');
      const marketData={};
      if(config.batchScreen){
        snapshot.rows=universe.assets.map(asset=>({asset,status:'waiting',signalTime:null,side:0,reason:'等待批量行情初筛'}));
        progressRows=[...snapshot.rows];publish(true);
      }
      const batchReads=await Promise.allSettled(Object.keys(ENDPOINTS).filter(k=>universe.assets.some(a=>a.kind===k)).map(async kind=>{
        const paths=config.batchScreen?['time','ticker/24hr','ticker/bookTicker','premiumIndex']:['time','ticker/24hr'];
        const data=await Promise.allSettled(paths.map(path=>request(kind,path,null,ownSignal)));
        if(config.batchScreen)data.forEach((r,i)=>{
          if(r.status==='rejected' || (i===0?!wireNumber(r.value?.serverTime):!Array.isArray(r.value))){
            snapshot.batchFailures.push({market:kind,endpoint:paths[i],reason:r.status==='rejected'?r.reason.message:'批量响应格式无效'});
          }
        });
        if(data.some(r=>r.status==='rejected'&&r.reason.name==='RateLimitError'))throw data.find(r=>r.status==='rejected'&&r.reason.name==='RateLimitError').reason;
        if(data[0].status!=='fulfilled'||!wireNumber(data[0].value?.serverTime)||Number(data[0].value.serverTime)<=0)throw Error(kind.toUpperCase()+' 无法确认交易所服务器时间');
        marketData[kind]={asOf:Number(data[0].value.serverTime)/1000,tickers:new Map(data[1].status==='fulfilled'&&Array.isArray(data[1].value)?data[1].value.map(r=>[r.symbol,r]):[])};
        if(config.batchScreen){
          for(const [i,key] of [[1,'tickers'],[2,'books'],[3,'premiums']]){
            if(data[i].status==='rejected')throw data[i].reason;
            if(!Array.isArray(data[i].value))throw Error(kind.toUpperCase()+' 批量 '+paths[i]+' 格式无效');
            marketData[kind][key]=new Map(data[i].value.map(r=>[r.symbol,r]));
          }
        }
      }));
      const failedRead=batchReads.find(r=>r.status==='rejected');
      if(failedRead)throw failedRead.reason;
      snapshot.asOf=Math.min(...Object.values(marketData).map(v=>v.asOf));snapshot.phase='screening';
      snapshot.rows=universe.assets.map(asset=>{
        const ticker=marketData[asset.kind].tickers.get(asset.symbol),volume=asset.kind==='um'?Number(ticker?.quoteVolume):Number(ticker?.volume)*asset.contractSize;
        return {asset,status:'waiting',reason:'等待 '+triggerLabel(formula.triggerType)+' 筛选',side:0,metrics:null,volume24h:finite(volume)?volume:null,spread:null,signalTime:null,executable:asset.kind==='um'&&(config.allLinear?asset.quote&&asset.settlementAsset===asset.quote:['USDT','USDC'].includes(asset.quote)),researchReady:false};
      }).sort((a,b)=>(b.volume24h||0)-(a.volume24h||0));
      progressRows=[...snapshot.rows];publish(true);
      if(config.batchScreen){
        for(const row of snapshot.rows){
          try{
            const why=bulkGate(row,marketData[row.asset.kind],config.batchScreen.maxSpread);
            row.batchChecked=true;
            if(!why){row.batchPassed=true;continue;}
            row.status='prefiltered';row.omitted=why;row.reason=why;
          }catch(error){failRow(row,error);row.omitted=error.message;}
          snapshot.scanned++;
        }
        publish(true);
      }
      await workers(snapshot.rows.filter(r=>r.status==='waiting'),async row=>{
        let processed=false;
        try{
          const bars=await recent(row.asset,config.tf,snapshot.asOf,ownSignal,lookback),b=bars.at(-1);
          // Trigger-only prefilter is a superset: MA and eligibility are checked with full history below.
          const trigger=api.triggerAt(bars,bars.length-1,settings),label=triggerLabel(trigger.type);
          row.side=trigger.long&&settings.allowLong?1:trigger.short&&settings.allowShort?-1:0;
          row.signalTime=b.time+PERIODS[config.tf];
          row.metrics={long:unknownMetric(false,trigger.long,settings.allowLong),short:unknownMetric(false,trigger.short,settings.allowShort),
            lastClosedTime:row.signalTime,price:b.close,agreement:null,minAgreement:formula.minAgreement,formula:{...formula,fastValue:null,slowValue:null,close:b.close,
              upper:trigger.upper,lower:trigger.lower,roc:trigger.value}};
          processed=true;row.triggerChecked=true;row.status=row.side?'waiting':trigger.known?'no_signal':'insufficient';
          if(!row.side)row.omitted=trigger.known?'未触发收盘条件':'用于触发的收盘样本不足';
          row.reason=row.side?label+'成立，等待完整历史研究':trigger.known?label+'未通过启用方向，当前没有入场信号':label+'所需的完整收盘数据不足';
        }catch(error){
          if(error.name==='AbortError')throw error;processed=true;
          if(config.allLinear&&row.asset.onboard>0&&snapshot.asOf-row.asset.onboard/1000<(lookback+1)*PERIODS[config.tf]&&error.message.startsWith('已收盘 K 线不足')){
            row.status='insufficient';row.omitted=row.reason='新挂牌合约尚未累积足够收盘 K 线';
          }else failRow(row,error);
        }
        finally{if(processed)snapshot.scanned++;publish();}
      });
      assertActive(ownSignal);
      if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
      snapshot.phase='researching';publish(true);
      await workers(snapshot.rows.filter(r=>r.status==='waiting'&&r.side),async row=>{
        try{
          if(row.executable)row.fullStarted=true;
          const bars=await history(row.asset,config.tf,row.executable?config.count+warmup:warmup,snapshot.asOf,ownSignal);
          if(bars.length<60){
            if(config.allLinear&&row.asset.onboard>0&&snapshot.asOf-row.asset.onboard/1000<60*PERIODS[config.tf]){
              row.status='insufficient';row.omitted=row.reason='新挂牌合约不足 60 根历史 K 线';return;
            }
            throw Error('完整历史不足 60 根，无法初始化趋势');
          }
          const last=bars.at(-1),bs=PERIODS[config.tf];
          if(last.time+bs!==row.signalTime)throw Error('预筛与历史研究收盘时间不一致，请重扫');
          if(!row.executable){
            const {fastValue,slowValue,trend,trigger}=api.technicalAt(bars,bars.length-1,settings);
            row.metrics.formula={...formula,fastValue,slowValue,close:last.close,upper:trigger.upper,lower:trigger.lower,roc:trigger.value};
            row.metrics.long.trend=trend.long;row.metrics.short.trend=trend.short;
            row.metrics.long.breakout=trigger.long;row.metrics.short.breakout=trigger.short;
            row.side=settings.allowLong&&trend.long&&trigger.long?1:settings.allowShort&&trend.short&&trigger.short?-1:0;
            row.status=row.side?'research_only':!trend.known||!trigger.known?'insufficient':'no_signal';
            row.reason=!trend.known||!trigger.known?'完整收盘历史不足，未形成所选均线或触发指标':!row.side?
              '所选收盘触发与 '+formula.maType.toUpperCase()+' 均线趋势未同时通过':row.asset.kind==='cm'?
              '币本位永续价格信号研究；反向合约不输出线性净期望或自动开仓':'该结算币种暂不支持模拟账本，仅展示价格信号';
            row.researchReady=false;
          }else{
            let funding;
            try{funding=await fundingHistory(row.asset,bars,config.tf,snapshot.asOf,ownSignal,config.allLinear);}catch(error){if(config.allLinear||['AbortError','RateLimitError'].includes(error.name))throw error;funding={funding:[],fundingFetched:false,fundingComplete:false,error:error.message};}
            const book=config.batchScreen?marketData[row.asset.kind].books.get(row.asset.symbol):await request(row.asset.kind,'ticker/bookTicker',{symbol:row.asset.symbol},ownSignal);
            const bid=Number(book.bidPrice),ask=Number(book.askPrice);
            if(book.symbol!==row.asset.symbol||!finite(bid)||!finite(ask)||!(bid>0)||!(ask>=bid))throw Error('买卖报价无效');
            row.spread=(ask-bid)/(bid/2+ask/2);
            const options={...settings,assetId:row.asset.id,asOf:snapshot.asOf,
              startIndex:Math.max(0,bars.length-config.count),funding:funding.funding,fundingFetched:funding.fundingFetched===true,
              costComplete:funding.fundingFetched===true?undefined:false,evidenceSnapshots};
            const report=api.prepare(bars,options),ctx=api.contextFor(report),d=api.evaluate(ctx,null,report.options),{indicators:ind,index:i}=ctx;
            const long=api.describeDirection(d,'long'),short=api.describeDirection(d,'short');
            row.side=d.side;
            row.metrics={long,short,lastClosedTime:d.time,price:bid/2+ask/2,formula:d.formula,
              agreement:d.agreement,minAgreement:d.minAgreement,atr:d.atr,volumeRatio:ind.volumeRatio[i],minProbability:d.minProbability,evidenceMode:d.evidenceMode};
            const chosen=d.side===1?long:short;
            row.status=!d.side?'no_signal':d.canOpen?'candidate':!d.costComplete||!chosen.gates.event||!chosen.gates.agreement?'blocked':!chosen.known?'insufficient':'blocked';
            row.reason=d.reason;row.decisionSnapshot=d.decisionSnapshot;
            if(config.allLinear&&row.status==='candidate'&&(!funding.fundingComplete||funding.funding.some(f=>!(f.markPrice>0)))){
              row.status='blocked';row.reason='历史资金费覆盖或结算标记价不完整';
            }
            const context={asOf:snapshot.asOf,source:'Binance',...funding,missing:[],notes:['开仓资格与模拟盘共用收盘决策；观察到的价差不重估历史净胜率。']};
            const session={asset:row.asset,tf:config.tf,bars:report.bars,report,options:report.options,context,count:config.count,asOf:snapshot.asOf,evidenceSnapshots};
            const key=sessionKey(row.asset.id,{...config,options:report.options});
            if(!config.allLinear){sessions.delete(key);sessions.set(key,session);if(sessions.size>SESSION_LIMIT)sessions.delete(sessions.keys().next().value);}
            row.researchReady=true;
          }
          if(row.executable)row.fullDone=true;
          else{row.priceOnlyDone=true;row.omitted=row.asset.kind==='cm'?'反向仅作价格研究':'结算币种仅作价格研究';}
        }catch(error){if(error.name==='AbortError')throw error;failRow(row,error);}
        if(row.status==='candidate')snapshot.candidates++;
        publish(row.status==='candidate');
      });
      assertActive(ownSignal);
      if(Date.now()<blockedUntil)throw limitError(blockedUntil/1000);
      snapshot.phase='complete';snapshot.complete=snapshot.scanned===snapshot.total&&snapshot.failed===0&&snapshot.universeFailures.length===0;
    }catch(error){
      snapshot.cancelled=error.name==='AbortError';snapshot.phase=snapshot.cancelled?'cancelled':error.name==='RateLimitError'?'rate_limited':'error';snapshot.error=error.message;
      if(error.retryAt)snapshot.retryAt=error.retryAt;
      if(snapshot.batchFailures.length && !snapshot.cancelled){
        for(const row of snapshot.rows){
          const f=snapshot.batchFailures.find(f=>f.market===row.asset.kind);
          if(f){row.omitted='批量行情接口失败';failRow(row,Error(f.endpoint+' · '+f.reason));}
          else row.omitted='其他市场批量数据不完整，本轮未继续';
        }
      }
      // Retain unprocessed rows as waiting; never label an interrupted scan complete.
    }finally{
      signal?.removeEventListener('abort',cancel);active=null;snapshot.finishedAt=clock();snapshot.rows.sort(compareRows);snapshot.coverage=coverage(snapshot.rows,snapshot.total);publish(true);
    }
    return snapshot;
  }
  function sessionKey(id,config){
    const key=engines().strategyKey({...config.options,assetId:id,period:config.tf,barSeconds:PERIODS[config.tf]});
    return JSON.stringify([config.count,key]);
  }
  function getSession(id,config=lastSessionConfig){
    return config?(sessions.get(sessionKey(id,config))??null):null;
  }
  return Object.freeze({discover,scan,getSnapshot:()=>snapshot,getSession,stop:()=>active?.abort(),
    marketRequest:request,closedBars:barsOf,coverage,bulkGate,retryAt:()=>blockedUntil/1000,
    deferUntil:seconds=>{if(finite(seconds))blockedUntil=Math.max(blockedUntil,seconds*1000);}});
});
