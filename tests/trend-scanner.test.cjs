'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const Engine=require('../trend-engine.js');
const source=fs.readFileSync(path.join(__dirname,'../trend-scanner.js'),'utf8');
const BASE=1700002800,BS=3600,NOW=BASE+200*BS+100;
const definition=(symbol,quoteAsset='USDT',extra={})=>({symbol,baseAsset:symbol.replace(/USDT|USDC|USD1|USD_PERP/g,''),quoteAsset,status:'TRADING',contractType:'PERPETUAL',onboardDate:BASE*1000,...extra});
function bars(up=true){
  const out=Array.from({length:200},(_,i)=>{const c=up?100+i:100+Math.sin(i);return [1000*(BASE+i*BS),c-.1,c+.2,c-.2,c,100,1000*(BASE+(i+1)*BS)-1,0,0,75];});
  // This unclosed candle must never supply a signal or enter historical samples.
  out.push([1000*(BASE+200*BS),10000,10001,9999,10000,100000,1000*(BASE+201*BS)-1,0,0,50000]);
  return out;
}
function fakeEngine(calls){return {...Engine,run(input,o){
  calls.push({input,o});const n=input.length;
  const probability={known:true,n:16,grossP:.6,p:.55,avgGrossWin:.1,avgGrossLoss:.05,avgCost:.002,low:.3,high:.75,method:'fixture'};
  return {probability:{long:{...probability},short:{...probability}},indicators:{fast:Array(n).fill(200),slow:Array(n).fill(150),high:Array(n).fill(input.at(-2).high),low:Array(n).fill(input.at(-2).low),atr:Array(n).fill(2),volumeRatio:Array(n).fill(1)},current:{signals:{long:true,short:false}},trades:[],stats:{}};
}};}
function harness({um,cm,intercept,realEngine=false,evidenceSnapshots=[]}={}){
  const calls=[],runs=[];let time=NOW*1000,serverTime=NOW;
  class FakeDate extends Date{static now(){return time;}}
  const fixtures={um:um??[definition('AAAUSDT'),definition('BBBUSDC','USDC'),definition('DDDUSD1','USD1'),definition('OLDUSDT','USDT',{contractType:'CURRENT_QUARTER'}),definition('HALTUSDT','USDT',{status:'BREAK'})],cm:cm??[definition('CCCUSD_PERP','USD',{status:undefined,contractStatus:'TRADING',contractSize:100})]};
  const context={Date:FakeDate,AbortController,URLSearchParams,Map,Set,console,TrendEngine:realEngine?Engine:fakeEngine(runs),
    TrendEvidence:{getSnapshots:()=>evidenceSnapshots},
    setTimeout(fn,ms){if(ms<12000){time+=Math.max(0,ms);return setTimeout(fn,0);}return -1;},clearTimeout(id){if(id!==-1)clearTimeout(id);},
    fetch:async(url,{signal}={})=>{
      if(signal?.aborted)throw Object.assign(Error('aborted'),{name:'AbortError'});
      const u=new URL(url),kind=u.host.startsWith('fapi')?'um':'cm',resource=u.pathname.split('/').at(-1);calls.push({kind,resource,params:u.searchParams});
      const override=await intercept?.({kind,resource,params:u.searchParams,calls});if(override)return override;
      let data;
      if(resource==='exchangeInfo')data={symbols:fixtures[kind]};
      else if(resource==='time')data={serverTime:serverTime*1000};
      else if(resource==='ticker/24hr'||resource==='24hr')data=fixtures[kind].map(r=>({symbol:r.symbol,quoteVolume:'1000000',volume:'1000'}));
      else if(resource==='klines'){
        const symbol=u.searchParams.get('symbol'),end=Number(u.searchParams.get('endTime')),start=Number(u.searchParams.get('startTime')||0),limit=Number(u.searchParams.get('limit'));
        data=bars(symbol!=='AAAUSDT').filter(r=>r[0]<=end&&r[0]>=start).slice(-limit);
      }else if(resource==='fundingRate'){
        const from=Number(u.searchParams.get('startTime'))/1000,to=Number(u.searchParams.get('endTime'))/1000,symbol=u.searchParams.get('symbol');data=[];
        for(let t=Math.ceil(from/(BS*8))*BS*8;t<=to;t+=BS*8)data.push({symbol,fundingTime:t*1000,fundingRate:'0.0001',markPrice:'200'});
      }else if(resource==='bookTicker')data={symbol:u.searchParams.get('symbol'),bidPrice:'298.9',askPrice:'299.1',time:NOW*1000};
      else throw Error('unhandled '+resource);
      return {ok:true,status:200,json:async()=>data,headers:{get:()=>null}};
    }};
  vm.runInNewContext(source,context,{filename:'trend-scanner.js'});
  return {api:context.TrendScanner,calls,runs,context,advanceTo:seconds=>{time=seconds*1000;serverTime=seconds;}};
}
const config={tf:'1h',count:150,options:{capital:10000,riskPerTrade:.005,fee:.0005,slip:.0002,atrMultiple:3,maxExposure:1,allowLong:true,allowShort:true,minSamples:12}};
test('discovers every trading perpetual across UM and CM, including future quote currencies',async()=>{
  const h=harness(),u=await h.api.discover();assert.equal(u.complete,true);assert.deepEqual(Array.from(u.assets,a=>a.id).sort(),['CM:CCCUSD_PERP','UM:AAAUSDT','UM:BBBUSDC','UM:DDDUSD1']);
  assert.equal(u.assets.find(a=>a.kind==='cm').quote,'USD');assert.equal(h.calls.length,2);
  await h.api.discover();assert.equal(h.calls.length,2,'successful discovery is cached');
});
test('scans entire universe, only researches closed breakouts, and never treats inverse returns as linear',async()=>{
  const h=harness({realEngine:true}),updates=[],s=await h.api.scan({...config,options:{...config.options,evidenceMode:'combined'}},{onProgress:v=>updates.push(v)});
  assert.equal(s.phase,'complete');assert.equal(s.complete,true);assert.equal(s.total,4);assert.equal(s.scanned,4);assert.equal(s.failed,0);
  const plain=s.rows.find(r=>r.asset.id==='UM:AAAUSDT'),linear=s.rows.find(r=>r.asset.id==='UM:BBBUSDC'),inverse=s.rows.find(r=>r.asset.kind==='cm'),other=s.rows.find(r=>r.asset.quote==='USD1');
  assert.equal(plain.status,'no_signal');assert.equal(plain.metrics.long.known,false);assert.equal(plain.metrics.long.expectancy,null);
  assert.equal(linear.status,'insufficient','a price breakout without same-time PIT evidence and matching mature samples cannot be a candidate');assert.equal(linear.executable,true);assert.equal(linear.metrics.long.canOpen,false);
  assert.equal(linear.signalTime,BASE+200*BS);assert.equal(linear.metrics.long.pNet,null);
  assert.equal(inverse.status,'research_only');assert.equal(inverse.executable,false);assert.equal(inverse.metrics.long.expectancy,null);assert.equal(h.api.getSession(inverse.asset.id),null);
  assert.equal(other.executable,false);assert.equal(other.status,'research_only');
  assert.ok(updates.some(v=>v.phase==='researching'),'the scanner visibly enters the full research phase');
  assert.equal(h.calls.filter(r=>r.resource==='fundingRate').length,1,'funding is fetched for the supported closed breakout research');
  const session=h.api.getSession(linear.asset.id);assert.equal(session.tf,'1h');assert.ok(session.report);assert.equal(session.options.minProbability,.6);assert.equal(session.options.evidenceMode,'combined');
  assert.ok(session.bars.every(b=>b.close<10000),'unfinished bar excluded from evidence');
});
test('failed symbols remain visible and cannot make full scan complete',async()=>{
  const h=harness({intercept:({resource,params})=>resource==='klines'&&params.get('symbol')==='AAAUSDT'?{ok:false,status:503}:null});
  const s=await h.api.scan(config);assert.equal(s.total,4);assert.equal(s.scanned,4);assert.equal(s.failed,1);assert.equal(s.complete,false);assert.equal(s.rows.find(r=>r.asset.symbol==='AAAUSDT').status,'error');
});
test('rate limits stop further work with retry time and no retry storm',async()=>{
  let limited=false;
  const h=harness({intercept:({resource})=>{if(resource==='klines'&&!limited){limited=true;return {ok:false,status:429,headers:{get:()=> '90'}};}}});
  const s=await h.api.scan(config);assert.equal(s.phase,'rate_limited');assert.equal(s.complete,false);assert.ok(s.retryAt>NOW);assert.ok(h.calls.filter(r=>r.resource==='klines').length<=3);
  const count=h.calls.length;await h.api.scan(config);assert.equal(h.calls.length,count,'subsequent scan honors shared backoff');
});
test('cancellation retains incomplete coverage and permits clean subsequent run',async()=>{
  const h=harness(),controller=new AbortController();
  const s=await h.api.scan(config,{signal:controller.signal,onProgress:v=>{if(v.phase==='screening'&&v.scanned>=1)controller.abort();}});
  assert.equal(s.cancelled,true);assert.equal(s.complete,false);assert.equal(s.phase,'cancelled');assert.ok(s.scanned<s.total);
  const next=await h.api.scan(config);assert.equal(next.phase,'complete');assert.equal(next.total,4);
});
test('missing venue discovery is disclosed, not silently called entire market',async()=>{
  const h=harness({intercept:({kind,resource})=>kind==='cm'&&resource==='exchangeInfo'?{ok:false,status:503}:null});
  const s=await h.api.scan(config);assert.equal(s.total,3);assert.equal(s.complete,false);assert.equal(s.universeFailures.length,1);assert.equal(s.universeFailures[0].market,'cm');
});
test('real engine leaves insufficient historical samples blocked',async()=>{
  const h=harness({um:[definition('BBBUSDC','USDC')],cm:[],realEngine:true});
  const s=await h.api.scan(config);assert.equal(s.rows[0].status,'insufficient');assert.equal(s.rows[0].metrics.long.known,false);assert.equal(s.rows[0].metrics.long.expectancy,null);assert.equal(s.candidates,0);
});
test('paginates historical bars and funding, then reuses closed-history caches within the same candle',async()=>{
  const start=BASE-1600*BS;
  const all=Array.from({length:1800},(_,i)=>{const c=100+i;return [(start+i*BS)*1000,c-.1,c+.2,c-.2,c,100,(start+(i+1)*BS)*1000-1,0,0,75];});
  const h=harness({um:[definition('BBBUSDC','USDC',{onboardDate:start*1000})],cm:[],realEngine:true,intercept:({resource,params})=>{
    if(resource==='klines'){
      const rows=all.filter(r=>r[0]<=Number(params.get('endTime'))).slice(-Number(params.get('limit')));
      return {ok:true,status:200,json:async()=>rows};
    }
    if(resource==='fundingRate'){
      const from=Number(params.get('startTime'))/1000,to=Number(params.get('endTime'))/1000,rows=[];
      for(let time=Math.ceil(from/BS)*BS;time<=to;time+=BS)rows.push({symbol:'BBBUSDC',fundingTime:time*1000,fundingRate:'0.0001',markPrice:'200'});
      return {ok:true,status:200,json:async()=>rows.slice(0,1000)};
    }
  }});
  const first=await h.api.scan({...config,count:1500});assert.equal(first.rows[0].status,'insufficient');assert.equal(first.rows[0].metrics.long.pNet,null);
  assert.equal(h.calls.filter(r=>r.resource==='klines'&&Number(r.params.get('limit'))>32).length,2);
  assert.equal(h.calls.filter(r=>r.resource==='fundingRate').length,2);
  assert.equal(h.api.getSession('UM:BBBUSDC').bars.length,1750);
  const historicalCalls=h.calls.filter(r=>r.resource==='klines'||r.resource==='fundingRate').length;
  await h.api.scan({...config,count:1500});
  assert.equal(h.calls.filter(r=>r.resource==='klines'||r.resource==='fundingRate').length,historicalCalls,'closed data is cached but current book is refreshed');
  assert.equal(h.calls.filter(r=>r.resource==='bookTicker').length,2);
});

test('04:00 UTC variable-cycle late settlement refreshes after 65 seconds and preserves unpublished availableAt',async()=>{
  const close=BASE+197*BS,older=close-4*BS,lateRelease=close+120;
  assert.match(new Date(close*1000).toISOString(),/T04:00:00\.000Z$/);
  const asset=definition('BBBUSDC','USDC'),evidenceSnapshots=[{id:'cycle-pit',assetId:'UM:BBBUSDC',
    availableAt:BASE-1,fundamental:'neutral',event:'normal',source:'offline PIT',metrics:{oiChange:.1}}];
  let published=false;
  const intercept=({resource,params})=>{
    if(resource!=='fundingRate')return null;
    const from=Number(params.get('startTime')),end=Number(params.get('endTime'));
    const data=[];
    for(let at=Math.ceil(from/(4*BS*1000))*4*BS*1000;at<=end;at+=4*BS*1000){
      if(at===close*1000&&!published)continue;
      const rate=at===older*1000?'-.001':at===(older-4*BS)*1000?'.0001':'.001';
      data.push({symbol:'BBBUSDC',fundingTime:at,fundingRate:rate,markPrice:'200',
        ...(at===older*1000?{availableAt:lateRelease*1000}:{})});
    }
    return {ok:true,status:200,json:async()=>data,headers:{get:()=>null}};
  };
  const localConfig={tf:'1h',count:150,options:{capital:10000,riskPerTrade:.005,fee:.0005,slip:.0002,
    fast:2,slow:3,breakout:2,atrPeriod:2,atrMultiple:3,maxExposure:1,allowLong:true,allowShort:true,
    minSamples:1,minAgreement:.2,evidenceMode:'combined'}};
  const fixture=()=>harness({um:[asset],cm:[],intercept,realEngine:true,evidenceSnapshots});
  const warm=fixture();warm.advanceTo(close+5);
  const before=await warm.api.scan(localConfig);
  assert.equal(before.failed,0);assert.equal(before.rows[0].signalTime,close);
  const first=warm.api.getSession('UM:BBBUSDC',localConfig);
  assert.ok(first?.context.fundingComplete,'4-hour settlement history must cover the research interval');
  assert.equal(first.context.funding.find(f=>f.time===older)?.availableAt,lateRelease);
  assert.ok(!first.context.funding.some(f=>f.time===close));
  const fundingCalls=warm.calls.filter(c=>c.resource==='fundingRate').length;
  published=true;warm.advanceTo(close+65);
  const refreshed=await warm.api.scan(localConfig),warmSession=warm.api.getSession('UM:BBBUSDC',localConfig);
  assert.equal(refreshed.failed,0);
  assert.ok(warm.calls.filter(c=>c.resource==='fundingRate').length>fundingCalls,
    't+65s is beyond the 30s TTL and must refetch even though 04:00 is not an 8-hour boundary');
  assert.ok(warmSession.context.funding.some(f=>f.time===close),'the late 04:00 print was fetched');
  assert.equal(warmSession.context.funding.find(f=>f.time===older)?.availableAt,lateRelease);
  const cold=fixture();cold.advanceTo(close+65);
  const coldResult=await cold.api.scan(localConfig),coldSession=cold.api.getSession('UM:BBBUSDC',localConfig);
  assert.equal(coldResult.failed,0);assert.ok(coldSession);
  const plain=x=>JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(warmSession.context.funding),plain(coldSession.context.funding),
    'warm and cold scans must agree on every settlement and publication timestamp');
  assert.deepEqual(plain(refreshed.rows[0].metrics.agreement),plain(coldResult.rows[0].metrics.agreement));
  assert.deepEqual(plain(refreshed.rows[0].metrics.long.gates),plain(coldResult.rows[0].metrics.long.gates));
  assert.deepEqual(plain(refreshed.rows[0].metrics.short.gates),plain(coldResult.rows[0].metrics.short.gates));
  assert.equal(refreshed.rows[0].metrics.short.canOpen,coldResult.rows[0].metrics.short.canOpen);
  assert.equal(refreshed.rows[0].metrics.long.canOpen,coldResult.rows[0].metrics.long.canOpen);
  const leverage=refreshed.rows[0].metrics.agreement.dimensions.find(d=>d.key==='leverage');
  assert.equal(leverage.status,'known');
  assert.equal(leverage.score,1,'only the published rate at close−8h votes +1; the unpublished and boundary rates vote 0 and −1');
  assert.match(leverage.detail,/0\.01%/,'the rate displayed is the unique latest published prior settlement');
});

test('new close refreshes cached history with an incremental request',async()=>{
  const h=harness({um:[definition('BBBUSDC','USDC')],cm:[]});
  await h.api.scan(config);
  const before=h.calls.length;h.advanceTo(NOW+BS);
  const result=await h.api.scan(config);
  assert.equal(result.rows[0].signalTime,BASE+201*BS);
  const history=h.calls.slice(before).filter(r=>r.resource==='klines'&&Number(r.params.get('limit'))>32);
  assert.equal(history.length,1);assert.equal(Number(history[0].params.get('startTime')),(BASE+199*BS)*1000);
  assert.equal(h.api.getSession('UM:BBBUSDC').bars.length,201);
});
