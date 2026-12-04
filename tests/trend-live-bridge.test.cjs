'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Engine = require('../trend-engine.js');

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

function harness(t, {intercept, preview=Engine.livePreview}={}) {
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
    if(name==='24hr')return JSON.parse(p.get('symbols')).map(symbol=>({symbol,quoteVolume:'100',priceChangePercent:'2',closeTime:now}));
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

test('weekly OI uses the Monday start and daily history, and global market data keeps its own observation time',async t=>{
  const h=harness(t),a=futures[0];
  h.tick(15000);
  const first=await h.api.liveFactors(a,'1w');
  const history=h.calls.find(({u})=>u.pathname.endsWith('/openInterestHist')).u.searchParams;
  assert.equal(history.get('period'),'1d');assert.equal(history.get('limit'),'8');assert.equal(Number(history.get('startTime')),closeMs);
  assert.equal(first.agreement.dimensions.find(d=>d.key==='macro').status,'missing','first observation has no BTC share delta');
  h.tick(60000);
  const second=await h.api.liveFactors(a,'1w');
  assert.equal(second.agreement.knownDimensions,6);assert.equal(second.liveMetrics.btcDominanceChange,0);
  assert.equal(second.liveMetrics.observedAt.fgi,first.liveMetrics.observedAt.fgi);
  assert.equal(second.liveMetrics.observedAt.breadth,second.asOf);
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
