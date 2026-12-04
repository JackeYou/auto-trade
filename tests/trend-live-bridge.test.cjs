'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Engine = require('../trend-engine.js');
const {ticker24h} = require('./trend-browser-smoke.test.cjs');

const source = fs.readFileSync(path.join(__dirname, '../trend-bridge.js'), 'utf8');
const closeMs = Date.UTC(2025, 0, 6); // Monday 00:00 UTC
const periods = {'1h':3600, '4h':14400, '1d':86400, '1w':604800};
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = (value, status=200, headers={}) => new Response(JSON.stringify(value), {status, headers});
const spot = base => ({id:base+'USDT', symbol:base+'USDT', market:'crypto', baseAsset:base, quote:'USDT'});
function future(base, symbol=base+'USDT', extra={}) {
  return {...spot(base), id:'UM:'+symbol, symbol, kind:'um', ...extra};
}
const futures = [future('BTC'), future('ETH'), future('IMPOSTOR','PEPEUSDT'),
  future('1000PEPE'), future('1000000TINY'), future('1000OTHER','1000OTHERUSDC',{quote:'USDC'}),
  future('1000ONLY','1000ONLYUSDT_250627',{expiry:Date.UTC(2025,5,27)})];

function harness(t, {intercept, preview=Engine.livePreview, ticker=ticker24h}={}) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:closeMs-10000});
  const calls=[], evaluations=[], directory={items:new Map(),updated:0};
  let directoryLoads=0;
  async function loadContracts(kind) {
    assert.equal(kind,'um');directoryLoads++;
    for(const a of futures) directory.items.set(a.id,a);
    directory.updated=Date.now();
  }
  function body(u) {
    const p=u.searchParams, symbol=p.get('symbol'), name=u.pathname.split('/').at(-1);
    const now=Date.now(), step=periods[p.get('interval')||'1h']*1000;
    if(name==='exchangeInfo')return {symbols:[
      ...['PEPE','TINY','OTHER','ONLY','BTC'].map(base=>({symbol:base+'USDT',baseAsset:base,quoteAsset:'USDT',status:'TRADING'})),
      {symbol:'HALTUSDT',baseAsset:'HALT',quoteAsset:'USDT',status:'BREAK'},
      {symbol:'ETHBTC',baseAsset:'ETH',quoteAsset:'BTC',status:'TRADING'}]};
    if(name==='klines'){
      const anchor=closeMs+Math.floor((now-closeMs)/step)*step;
      const count=Math.min(70,Number(p.get('limit')));
      return Array.from({length:count},(_,i)=>{
        const time=anchor-(count-1-i)*step,open=100+(time-closeMs)/step+100;
        return [time,open,open+2,open-1,open+1,100,time+step-1,0,0,75];
      });
    }
    if(name==='depth')return {bids:[['10','3']],asks:[['11','1']],T:now};
    if(name==='openInterest')return {symbol,openInterest:'110',time:now};
    if(name==='openInterestHist')return [{symbol,sumOpenInterest:'100',timestamp:Number(p.get('startTime'))}];
    if(name==='globalLongShortAccountRatio')return [{symbol,longShortRatio:'.6',timestamp:now}];
    if(name==='fundingRate')return [{symbol,fundingRate:'.0001',fundingTime:now-3600000}];
    if(name==='premiumIndex')return {symbol,lastFundingRate:'.001',time:now};
    if(u.pathname==='/fng/')return {data:[{value:'20',timestamp:String(Math.floor(now/1000)-60)}]};
    if(name==='24hr')return JSON.parse(p.get('symbols')).map(symbol=>ticker(symbol,now));
    throw Error('Unmapped offline URL '+u);
  }
  const window={addEventListener(){},TrendEngine:{...Engine,livePreview(...args){
    const result=preview(...args);evaluations.push({args,result});return result;
  }}};
  vm.runInNewContext(source, {window, Date, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    periods, directories:{um:directory}, loadContracts, watch:[spot('BTC')], catalog:[spot('BTC')],
    asset:([id,name],market)=>({id,name,market}), venues:{spot:{rest:'https://spot.test/api/v3'},um:{rest:'https://um.test/fapi/v1'}},
    binanceUrl:(a,name,params)=>'https://'+(a.kind?'um.test/fapi/v1':'spot.test/api/v3')+'/'+name+'?'+new URLSearchParams({symbol:a.symbol||a.id,...params}),
    binanceBars:rows=>rows.map(([ms,open,high,low,close,volume,,,,takerBuyVolume])=>({time:ms/1000,open,high,low,close,volume,takerBuyVolume})),
    fetch:(url,{signal})=>{
      const u=new URL(url),call={u,signal,at:Date.now()};calls.push(call);
      return intercept?.(call)??Promise.resolve(response(body(u)));
    }
  }, {filename:'trend-bridge.js'});
  return {api:window.TrendBridge, calls, evaluations, loads:()=>directoryLoads, tick:ms=>t.mock.timers.tick(ms)};
}

test('loadAssets deduplicates both catalogues and spot derivatives use matching base, quote and perpetual type',async t=>{
  const h=harness(t),pending=h.api.loadAssets();
  assert.strictEqual(h.api.loadAssets(),pending);
  const assets=await pending,ids=assets.map(a=>a.id);
  assert.equal(new Set(ids).size,ids.length);assert.equal(h.loads(),1);
  assert.ok(ids.includes('PEPEUSDT')&&ids.includes('UM:1000PEPEUSDT')&&ids.includes('TINYUSDT'));
  assert.ok(!ids.includes('ETHBTC')&&!ids.includes('HALTUSDT'));
  for(const [base,contract] of [['PEPE','1000PEPEUSDT'],['TINY','1000000TINYUSDT'],['BTC','BTCUSDT'],['OTHER','1000OTHERUSDC']]){
    const a=assets.find(row=>row.id===base+'USDT');
    assert.equal(h.api.derivativeFor(a).symbol,contract);
    const data=await h.api.liveFactors(a,'1h',{},new AbortController().signal);
    assert.equal(data.liveMetrics.derivative,contract);
    assert.ok(Math.abs(data.liveMetrics.oiChange-.1)<1e-12);
    assert.equal(data.liveMetrics.lsRatio,.6);
    assert.ok(h.calls.some(({u})=>u.pathname.endsWith('/openInterest')&&u.searchParams.get('symbol')===contract));
  }
  const a=assets.find(row=>row.id==='ONLYUSDT');
  assert.equal(h.api.derivativeFor(a),null);
  const before=h.calls.length,data=await h.api.liveFactors(a,'1h');
  assert.equal(data.liveMetrics.derivative,null);
  assert.equal(data.agreement.dimensions.find(row=>row.key==='leverage').status,'missing');
  assert.equal(data.agreement.dimensions.find(row=>row.key==='fgi').status,'missing');
  assert.ok(!h.calls.slice(before).some(({u})=>u.pathname.endsWith('/openInterest')));
});

test('same key shares the identical pending Promise and forwards the exact engine preview',async t=>{
  const receipt={fromEngine:true},h=harness(t,{preview:()=>receipt}),a=futures[0];
  const one=new AbortController(),two=new AbortController();
  const first=h.api.liveFactors(a,'1h',{fast:3,slow:5},one.signal);
  const second=h.api.liveFactors(a,'1h',{fast:3,slow:5},two.signal);
  assert.strictEqual(second,first);
  one.abort();
  assert.strictEqual(await second,receipt);
  assert.equal(h.evaluations.length,1);
  const [bars,config,sample,at]=h.evaluations[0].args;
  assert.equal(config.fast,3);assert.equal(config.assetId,a.id);assert.equal(config.period,'1h');
  assert.equal(sample.asOf,at);assert.equal(bars.at(-1).takerBuyVolume,75);
  assert.equal(sample.obi,.5);assert.equal(sample.observedAt.obi,at);
  assert.equal(sample.observedAt.fgi,at-60);
  assert.equal(h.calls.filter(({u})=>u.pathname.endsWith('/klines')).length,1);
});

test('a stalled request is still in flight at 3999 ms and aborts at exactly 4000 ms',async t=>{
  let stalled;
  const h=harness(t,{intercept:call=>{
    if(!call.u.pathname.endsWith('/klines'))return;
    stalled=call.signal;
    return new Promise((_,reject)=>stalled.addEventListener('abort',()=>reject(stalled.reason),{once:true}));
  }});
  const pending=h.api.liveFactors(futures[0],'1h'),verification=assert.rejects(pending,{name:'AbortError'});
  await flush();assert.ok(stalled);h.tick(3999);await flush();assert.equal(stalled.aborted,false);
  h.tick(1);await verification;assert.equal(stalled.aborted,true);
  assert.equal(h.evaluations.length,0);
});

for(const status of [429,418]){
  test('HTTP '+status+' honors Retry-After, exponential backoff and the last accepted sample',async t=>{
    let retryHeader;
    const h=harness(t,{intercept:({u})=>{
      if(retryHeader&&u.pathname.endsWith('/depth'))return response({},status,{'Retry-After':retryHeader});
    }});
    const a=futures[0],good=await h.api.liveFactors(a,'1h');
    h.tick(5000);
    retryHeader=status===429?'12':new Date(Date.now()+12000).toUTCString();
    const due=Date.now()+12000;
    await assert.rejects(h.api.liveFactors(a,'1h'),err=>err.retryAt===due);
    const requests=h.calls.length;
    h.tick(11999);
    await assert.rejects(h.api.liveFactors(a,'1h'),err=>err.retryAt===due);
    assert.equal(h.calls.length,requests);assert.equal(h.evaluations.length,1);
    assert.equal(h.api.metricsForClose(a.id,'1h',closeMs/1000).asOf,good.asOf);
    h.tick(1);retryHeader='1';
    await assert.rejects(h.api.liveFactors(a,'1h'),err=>err.retryAt===Date.now()+10000);
    h.tick(10000);retryHeader=null;
    const recovered=await h.api.liveFactors(a,'1h');
    assert.equal(recovered.asOf,Date.now()/1000);assert.equal(h.evaluations.length,2);
  });
}

test('metricsForClose retains the pre-close sample after a new live bar, independently by symbol and period',async t=>{
  const h=harness(t),a=futures[0],other=futures[1],cutoff=closeMs/1000;
  const before=(await h.api.liveFactors(a,'1h')).liveMetrics;
  assert.equal(h.api.metricsForClose(a.id,'1h',before.asOf-1),null);
  assert.equal(h.api.metricsForClose(other.id,'1h',cutoff),null);
  assert.equal(h.api.metricsForClose(a.id,'4h',cutoff),null);
  h.tick(15000);
  await h.api.liveFactors(other,'1h');await h.api.liveFactors(a,'4h');
  const after=(await h.api.liveFactors(a,'1h')).liveMetrics;
  assert.ok(before.asOf<cutoff&&after.asOf>cutoff);
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.metricsForClose(a.id,'1h',cutoff))),before);
  assert.equal(h.api.metricsForClose(other.id,'1h',cutoff),null);
  assert.equal(h.api.metricsForClose(a.id,'4h',cutoff),null);
  assert.equal(h.api.metricsForClose(a.id,'1h',after.asOf+periods['1h']+1),null);
});

const basketCalls=h=>h.calls.filter(({u})=>u.pathname.endsWith('/ticker/24hr'));

// Each VM starts with an empty market cache, even when the preview selects another contract.
for(const asset of [futures[0],futures[1]]){
  test(asset.symbol+' gets six numeric votes from one ten-symbol basket on its first tick',async t=>{
    const h=harness(t);
    const {liveMetrics,agreement}=await h.api.liveFactors(asset,'1h');
    const calls=basketCalls(h);
    assert.equal(calls.length,1);
    const {u}=calls[0];
    assert.equal(u.origin+u.pathname,'https://spot.test/api/v3/ticker/24hr');
    const symbols=['BTC','ETH','BNB','SOL','XRP','ADA','DOGE','AVAX','LINK','LTC'].map(base=>base+'USDT');
    assert.deepEqual(JSON.parse(u.searchParams.get('symbols')).sort(),symbols.sort());

    // The eight flat tickers together contribute 100 at either price.
    // At open, BTC is 200 of 400. At last, it is 150 of 600. Its quote volume is 175 of 500.
    assert.equal(liveMetrics.btcTurnoverShare,25);
    assert.equal(liveMetrics.btcDominanceChange,-25);
    assert.equal(liveMetrics.breadth,.1); // (225 up - 175 down) / 500
    assert.equal(agreement.knownDimensions,6);
    const expected={trend:1,cvd:1000,obi:.5,leverage:.1,fgi:.6,macro:-25};
    for(const [key,value] of Object.entries(expected)){
      const d=agreement.dimensions.find(d=>d.key===key);
      assert.equal(d?.status,'known',key);
      assert.equal(d.score,1,key);
      assert.ok(Number.isFinite(d.value)&&Math.abs(d.value-value)<1e-12,key+' expected '+value+', got '+d.value);
    }
  });
}

function assertBreadthWithoutShare({liveMetrics,agreement,asOf},expectedBreadth){
  assert.equal(liveMetrics.breadth,expectedBreadth);
  assert.equal(liveMetrics.observedAt.breadth,asOf);
  for(const key of ['btcTurnoverShare','btcDominanceChange']){
    assert.equal(liveMetrics[key],undefined,key);
    assert.equal(liveMetrics.observedAt[key],undefined,key);
  }
  const macro=agreement.dimensions.find(d=>d.key==='macro');
  assert.deepEqual([macro.status,macro.score,macro.value],['missing',0,null]);
  assert.equal(agreement.knownDimensions,5);
  assert.equal(agreement.denominator,5);
}

for(const [problem,symbol,fields] of [
  ['missing base volume','BTCUSDT',{volume:undefined}],
  ['nonnumeric base volume','ETHUSDT',{volume:'invalid'}],
  ['negative base volume','SOLUSDT',{volume:'-1'}],
  ['missing opening price','ADAUSDT',{openPrice:undefined}],
  ['blank opening price','ETHUSDT',{openPrice:' '}],
  ['zero opening price','BTCUSDT',{openPrice:'0'}],
  ['negative opening price','LTCUSDT',{openPrice:'-1'}],
  ['missing last price','LINKUSDT',{lastPrice:null}],
  ['nonnumeric last price','BNBUSDT',{lastPrice:'invalid'}],
  ['zero last price','AVAXUSDT',{lastPrice:'0'}],
  ['negative last price','XRPUSDT',{lastPrice:'-1'}],
  ['an overflowing marked total','ETHUSDT',{lastPrice:'1e308'}]
]){
  test(problem+' preserves valid breadth and leaves the macro vote missing',async t=>{
    const h=harness(t,{ticker:(s,at)=>{
      const row=ticker24h(s,at);
      return s===symbol?{...row,...fields}:row;
    }});
    assertBreadthWithoutShare(await h.api.liveFactors(futures[0],'1h'),.1);
  });
}

test('zero BTC volume is a known zero share until the whole basket has zero base volume',async t=>{
  let allZero=false;
  const h=harness(t,{ticker:(symbol,at)=>{
    const row=ticker24h(symbol,at);
    if(symbol==='BTCUSDT')return {...row,volume:'0',quoteVolume:'0'};
    return allZero?{...row,volume:'0'}:row;
  }});
  const first=await h.api.liveFactors(futures[0],'1h');
  const macro=first.agreement.dimensions.find(d=>d.key==='macro');
  assert.deepEqual([first.liveMetrics.btcTurnoverShare,first.liveMetrics.btcDominanceChange],[0,0]);
  assert.deepEqual([macro.status,macro.score,macro.value],['known',1,0]);

  allZero=true;
  h.tick(60000);
  const next=await h.api.liveFactors(futures[0],'1h');
  assertBreadthWithoutShare(next,9/13); // 225 up / (225 up + 100 flat)
});

test('weekly OI uses the Monday start and daily history while the global basket refreshes at exactly 60 seconds',async t=>{
  let repriced=false;
  const h=harness(t,{ticker:(symbol,at)=>{
    const row=ticker24h(symbol,symbol==='LTCUSDT'?at-2000:at);
    if(repriced&&symbol==='BTCUSDT')return {...row,lastPrice:'225',quoteVolume:'275',priceChangePercent:'125'};
    return row;
  }});
  const a=futures[0];
  h.tick(15000);
  const first=await h.api.liveFactors(a,'1w');
  const history=h.calls.find(({u})=>u.pathname.endsWith('/openInterestHist')).u.searchParams;
  assert.equal(history.get('period'),'1d');assert.equal(history.get('limit'),'8');assert.equal(Number(history.get('startTime')),closeMs);
  assert.equal(first.agreement.knownDimensions,6);
  assert.equal(basketCalls(h).length,1);
  const fields=['breadth','btcTurnoverShare','btcDominanceChange'];
  assert.deepEqual(fields.map(key=>first.liveMetrics[key]),[.1,25,-25]);
  for(const key of fields)assert.equal(first.liveMetrics.observedAt[key],first.asOf-2,key);

  repriced=true;
  h.tick(59999);
  const reused=await h.api.liveFactors(futures[1],'4h');
  assert.equal(basketCalls(h).length,1);
  for(const key of fields){
    assert.equal(reused.liveMetrics[key],first.liveMetrics[key],key);
    assert.equal(reused.liveMetrics.observedAt[key],first.liveMetrics.observedAt[key],key);
  }

  h.tick(1);
  const refreshed=await h.api.liveFactors(a,'1w');
  assert.deepEqual(basketCalls(h).map(c=>c.at),[first.asOf*1000,first.asOf*1000+60000]);
  // BTC now accounts for 450 of 900, equal to its opening share of 200 of 400.
  assert.deepEqual(fields.map(key=>refreshed.liveMetrics[key]),[5/6,50,0]);
  const macro=refreshed.agreement.dimensions.find(d=>d.key==='macro');
  assert.deepEqual([macro.status,macro.score,macro.value],['known',1,0]);
  assert.equal(refreshed.agreement.knownDimensions,6);
  for(const key of fields)assert.equal(refreshed.liveMetrics.observedAt[key],refreshed.asOf-2,key);
  assert.equal(refreshed.liveMetrics.observedAt.fgi,first.liveMetrics.observedAt.fgi);
  assert.equal(h.calls.filter(({u})=>u.pathname==='/fng/').length,1);
});

test('an observation arriving on the far side of a close cannot enter that historical snapshot',async t=>{
  const h=harness(t,{preview:(_bars,_config,sample,at)=>({sample,at}),intercept:({u,at})=>{
    if(u.pathname.endsWith('/depth'))return response({bids:[['10','3']],asks:[['11','1']],T:at+1500});
  }});
  h.tick(9500); // Browser is 500 ms before close. Exchange depth is 1 s after close.
  const a=futures[0],cutoff=closeMs/1000;
  const preview=await h.api.liveFactors(a,'1h');
  assert.equal(preview.at,cutoff+1);
  assert.equal(h.api.metricsForClose(a.id,'1h',cutoff),null);
  const publicSample=h.api.metricsForClose(a.id,'1h',cutoff+1);
  assert.equal(publicSample.asOf,cutoff+1);assert.equal(publicSample.observedAt.obi,cutoff+1);
});

test('the account ratio uses 5m data shared for 30s while OI uses each selected interval start',async t=>{
  const h=harness(t),a=futures[0];
  h.tick(3*3600000+15000); // Monday 03:00:05 UTC
  const first=await h.api.liveFactors(a,'1h');
  const weekly=await h.api.liveFactors(a,'1w');
  const ratioCalls=()=>h.calls.filter(c=>c.u.pathname.endsWith('/globalLongShortAccountRatio'));
  assert.equal(ratioCalls().length,1);assert.equal(ratioCalls()[0].u.searchParams.get('period'),'5m');
  assert.equal(weekly.liveMetrics.observedAt.lsRatio,first.liveMetrics.observedAt.lsRatio);
  h.tick(29999);
  const fourHours=await h.api.liveFactors(a,'4h');
  assert.equal(ratioCalls().length,1);assert.equal(fourHours.liveMetrics.observedAt.lsRatio,first.liveMetrics.observedAt.lsRatio);
  const baselines=h.calls.filter(c=>c.u.pathname.endsWith('/openInterestHist')).map(({u})=>[u.searchParams.get('period'),+u.searchParams.get('startTime')]);
  assert.deepEqual(baselines,[['1h',closeMs+3*3600000],['1d',closeMs],['4h',closeMs]]);
  h.tick(1);
  const refreshed=await h.api.liveFactors(a,'1h');
  assert.equal(ratioCalls().length,2);assert.equal(ratioCalls()[1].u.searchParams.get('period'),'5m');
  assert.equal(refreshed.liveMetrics.observedAt.lsRatio,first.liveMetrics.observedAt.lsRatio+30);
});
