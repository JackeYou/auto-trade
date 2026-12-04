'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Engine=require('../trend-engine.js');

const START=1700002800,BS=3600,ASSET='UM:BBBUSDC',PATTERN=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
const at=START+361*BS,older=at-32*BS,settlementAt=at-8*BS,publishAt=at+30;
const evidence=[{id:'coverage-pit',assetId:ASSET,availableAt:START-1,fundamental:'neutral',event:'normal',source:'offline PIT'}];
const bars=Array.from({length:363},(_,i)=>{const close=PATTERN[i%PATTERN.length],open=PATTERN[(i+PATTERN.length-1)%PATTERN.length];
  return {time:START+i*BS,open,close,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,volume:100,
    takerBuyVolume:close>=open?75:25};});
const klines=bars.map(b=>[b.time*1000,String(b.open),String(b.high),String(b.low),String(b.close),'100',
  (b.time+BS)*1000-1,'100000','100',String(b.takerBuyVolume),'0','0']);
const publicRows=[];
for(let time=START-86400+BS;time<=older;time+=8*BS)publicRows.push({symbol:'BBBUSDC',fundingTime:time*1000,fundingRate:'0',markPrice:'120'});
assert.equal(publicRows.at(-1).fundingTime/1000,older,'fixture must have a >24h gap at the target close');
const lateRow={symbol:'BBBUSDC',fundingTime:settlementAt*1000,availableAt:publishAt*1000,fundingRate:'0',markPrice:'120'};
const fundingRows=[...publicRows,lateRow];
const normalized=rows=>rows.map(r=>({time:r.fundingTime/1000,availableAt:r.availableAt===undefined?r.fundingTime/1000:r.availableAt/1000,
  rate:Number(r.fundingRate),markPrice:Number(r.markPrice)}));
const options={assetId:ASSET,period:'1h',barSeconds:BS,fast:2,slow:3,triggerType:'roc',breakout:2,atrPeriod:2,atrMultiple:4,
  exitConfirm:1,capital:10000,riskPerTrade:.005,maxExposure:1,fee:.001,slip:.0004,minSamples:12,minProbability:.6,
  minAgreement:.2,evidenceMode:'combined',costComplete:true,evidenceSnapshots:evidence};
const scanConfig={tf:'1h',count:400,options};
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const plain=x=>JSON.parse(JSON.stringify(x));

function scanner(rows){
  let clock=(at+5)*1000,server=(at+5)*1000;
  class FixtureDate extends Date{static now(){return clock;}}
  const sandbox={Date:FixtureDate,AbortController,URLSearchParams,TrendEngine:Engine,
    TrendEvidence:{getSnapshots:()=>evidence},console,
    setTimeout(fn,ms){if(ms>=12000)return -1;clock+=Math.max(0,ms);return setTimeout(fn,0);},
    clearTimeout(id){if(id!==-1)clearTimeout(id);},
    fetch:async raw=>{
      const url=new URL(raw),name=url.pathname.split('/').at(-1),q=url.searchParams;let data;
      if(name==='exchangeInfo')data={symbols:url.hostname.startsWith('fapi')?[{symbol:'BBBUSDC',baseAsset:'BBB',quoteAsset:'USDC',status:'TRADING',contractType:'PERPETUAL',onboardDate:START*1000}]:[]};
      else if(name==='time')data={serverTime:server};
      else if(name==='24hr')data=[{symbol:'BBBUSDC',quoteVolume:'1000000'}];
      else if(name==='klines')data=klines.filter(r=>r[0]>=Number(q.get('startTime')||0)&&r[0]<=Number(q.get('endTime'))).slice(-Number(q.get('limit')));
      else if(name==='fundingRate')data=rows.filter(r=>r.fundingTime>=Number(q.get('startTime'))&&r.fundingTime<=Number(q.get('endTime')));
      else if(name==='bookTicker')data={symbol:'BBBUSDC',bidPrice:'120.9',askPrice:'121.1',time:server};
      else throw Error('unexpected offline scanner resource '+name);
      return {ok:true,status:200,json:async()=>data,headers:{get:()=>null}};
    }};
  vm.runInNewContext(read('trend-scanner.js'),sandbox,{filename:'trend-scanner.js'});
  return {api:sandbox.TrendScanner,advance(seconds){clock=seconds*1000;server=clock;}};
}

function bridge(rows){
  let clock=(at+5)*1000;
  class FixtureDate extends Date{static now(){return clock;}}
  const sandbox={Date:FixtureDate,AbortController,URLSearchParams,console,setTimeout,clearTimeout,
    window:{addEventListener(){}},venues:{um:{rest:'https://fapi.binance.com/fapi/v1'}},periods:{'1h':BS},
    binanceUrl:(asset,name,params)=>'https://fapi.binance.com/fapi/v1/'+name+(params?'?'+new URLSearchParams({symbol:asset.symbol,...params}):''),
    fetch:async raw=>{
      const url=new URL(raw),name=url.pathname.split('/').at(-1),q=url.searchParams;let data;
      if(name==='fundingRate')data=rows.filter(r=>r.fundingTime>=Number(q.get('startTime'))&&r.fundingTime<=Number(q.get('endTime')));
      else if(name==='24hr')data={priceChangePercent:'1',quoteVolume:'1000000',closeTime:clock};
      else if(name==='premiumIndex')data={lastFundingRate:'0',markPrice:'120',time:clock};
      else if(name==='openInterest')data={openInterest:'1000'};
      else throw Error('unexpected offline bridge resource '+name);
      return {ok:true,status:200,json:async()=>data};
    }};
  vm.runInNewContext(read('trend-bridge.js'),sandbox,{filename:'trend-bridge.js'});
  const asset={id:ASSET,market:'crypto',kind:'um',quote:'USDC',symbol:'BBBUSDC',base:'BBB'};
  return {context:close=>sandbox.window.TrendBridge.context(asset,new AbortController().signal,{bars:[{time:START},{time:close-BS}],tf:'1h'}),
    advance(seconds){clock=seconds*1000;}};
}

function assertBlocked(report,label){
  const d=report.current.decision,check=Engine.evaluate(Engine.contextFor(report),null,report.options);
  assert.equal(d.costComplete,false,label+' decision costComplete');
  assert.equal(d.gates.short.cost,false,label+' short cost gate');
  assert.equal(d.probability.pNet,null,label+' pNet');
  assert.equal(d.canOpen,false,label+' canOpen');
  assert.equal(check.costComplete,false,label+' standalone evaluate costComplete');
  assert.equal(check.probability.pNet,null,label+' standalone evaluate pNet');
  assert.equal(check.canOpen,false,label+' standalone evaluate canOpen');
  return d;
}

test('unpublished zero-rate funding cannot fill a >24h coverage hole or open a scanner candidate',async()=>{
  assert.equal(new Date(at*1000).toISOString().endsWith('T00:00:00.000Z'),true);
  assert.equal(at-older,32*BS);
  assert.equal(at-settlementAt,8*BS);
  const emptyScan=scanner(publicRows),withLateScan=scanner(fundingRows),
    emptyBridge=bridge(publicRows),historyBridge=bridge(fundingRows);
  const old=await emptyScan.api.scan(scanConfig),initial=await withLateScan.api.scan(scanConfig);
  const oldSession=emptyScan.api.getSession(ASSET,scanConfig),session=withLateScan.api.getSession(ASSET,scanConfig);
  assert.equal(old.failed,0);assert.equal(initial.failed,0);assert.ok(oldSession&&session);
  const initialRow=initial.rows[0],oldRow=old.rows[0];
  for(const [name,result,row,s] of [['absent',old,oldRow,oldSession],['future zero',initial,initialRow,session]]){
    assert.equal(s.context.fundingComplete,false,name+' scanner cost coverage');
    assert.equal(s.report.costComplete,false,name+' report cost coverage');
    assert.equal(result.candidates,0,name+' candidate count');
    assert.equal(row.status,'blocked',name+' status');
    assert.equal(row.metrics.short.pNet,null,name+' pNet');
    assert.equal(row.metrics.short.canOpen,false,name+' canOpen');
    assert.equal(row.decisionSnapshot.costComplete,false,name+' decision cost coverage');
  }
  assert.equal(session.context.funding.find(r=>r.time===settlementAt)?.availableAt,publishAt,
    'scanner must retain publication metadata without treating the row as observable');
  assert.deepEqual(plain(initialRow.metrics.agreement),plain(oldRow.metrics.agreement),
    'unpublished zero-rate settlement cannot change six-dimensional agreement');
  const baselineContext=await emptyBridge.context(at),before=await historyBridge.context(at);
  assert.equal(baselineContext.fundingComplete,false,'the >24h gap without a print is incomplete');
  assert.equal(before.fundingComplete,false,'historical bridge must not count the future zero-rate publication');
  assert.equal(before.funding.find(f=>f.time===settlementAt)?.availableAt,publishAt);
  const prefix=bars.slice(0,361),
    noRecord=Engine.run(prefix,{...options,costComplete:baselineContext.fundingComplete,funding:baselineContext.funding}),
    hidden=Engine.run(prefix,{...options,costComplete:before.fundingComplete,funding:before.funding}),
    staleClaim=Engine.run(prefix,{...options,costComplete:true,funding:normalized(fundingRows)});
  const oldDecision=assertBlocked(noRecord,'engine without future print'),
    hiddenDecision=assertBlocked(hidden,'engine with future zero');
  assertBlocked(staleClaim,'engine rejects stale upstream complete=true when future zero is not disclosed');
  assert.equal(staleClaim.options.costComplete,true,'input claim remains immutable; decision gate must still fail');
  assert.deepEqual(hiddenDecision.agreement,oldDecision.agreement);
  assert.deepEqual(plain(hiddenDecision.agreement),plain(initialRow.metrics.agreement));
  assert.deepEqual(hidden.equity,noRecord.equity,'undisclosed zero cannot rewrite a prior ledger prefix');
  withLateScan.advance(at+65);historyBridge.advance(at+65);
  const sameClose=await withLateScan.api.scan(scanConfig),sameBridge=await historyBridge.context(at);
  assert.equal(sameClose.rows[0].status,'blocked','a later wall clock cannot publish into the old closed decision');
  assert.equal(withLateScan.api.getSession(ASSET,scanConfig).context.fundingComplete,false);
  assert.equal(sameBridge.fundingComplete,false,'bridge cannot retroactively mark old t complete after wall time advances');
  withLateScan.advance(at+BS+5);historyBridge.advance(at+BS+5);
  const next=await withLateScan.api.scan(scanConfig),nextSession=withLateScan.api.getSession(ASSET,scanConfig);
  assert.equal(next.failed,0);assert.ok(nextSession);
  assert.equal(next.rows[0].signalTime,at+BS,'the next completed candle observes the publication');
  assert.equal(nextSession.context.fundingComplete,true,'only a new post-publication close fills the coverage hole');
  assert.equal(nextSession.report.costComplete,true);
  assert.equal(next.candidates,1);assert.equal(next.rows[0].status,'candidate');
  assert.equal(next.rows[0].metrics.short.canOpen,true);
  assert.ok(next.rows[0].metrics.short.pNet>.6);
  const later=await historyBridge.context(at+BS);
  assert.equal(later.fundingComplete,true,'bridge coverage only becomes complete at the later close');
  const released=Engine.run(bars.slice(0,362),{...options,funding:normalized(fundingRows)});
  assert.equal(released.current.decision.costComplete,true);
  assert.equal(released.current.decision.canOpen,true);
  assert.ok(released.current.decision.probability.pNet>.6);
});

test('bridge-derived historical replay preserves every prior decision, fill, trade and equity when late zero becomes public',async()=>{
  const source=bridge(fundingRows),shortBars=bars.slice(0,361),longBars=bars.slice(0,362);
  const before=await source.context(at);
  assert.equal(before.fundingFetched,true,'successful fetch is independent of terminal coverage');
  assert.equal(before.fundingComplete,false,'last visible rate is 32 hours old at t');
  source.advance(at+BS+5);
  const after=await source.context(at+BS);
  assert.equal(after.fundingFetched,true);assert.equal(after.fundingComplete,true);
  assert.deepEqual(plain(after.funding),plain(before.funding),
    'this fixture changes only publication time, never the downloaded ledger');
  const configFrom=ctx=>({...options,minSamples:10,fundingFetched:ctx.fundingFetched===true,
    costComplete:ctx.fundingFetched===true?undefined:false,funding:ctx.funding});
  const short=Engine.run(shortBars,configFrom(before)),long=Engine.run(longBars,configFrom(after));
  assert.equal(short.options.fundingFetched,true);
  assert.equal(long.options.fundingFetched,true);
  assert.equal(short.decisions.at(-1).decisionAt,at);
  assert.equal(long.decisions.at(-1).decisionAt,at+BS);
  const preGap=short.decisions.find(d=>d.decisionAt===at-58*BS);
  assert.ok(preGap,'t−58h must be inside the actual replay ledger');
  assert.equal(preGap.costComplete,true,'historical public rates cover t−58h');
  assert.equal(preGap.probability.pNet,1);
  assert.equal(preGap.canOpen,true,'fixture must open actual positions long before terminal gap');
  assert.equal(short.stats.closed,4,'early signal must produce four genuine completed roundtrips');
  assert.equal(short.fills.length,8,'each roundtrip has one actual open and close fill');
  assert.equal(short.current.decision.costComplete,false);
  assert.equal(short.current.decision.canOpen,false);
  assert.deepEqual(long.decisions.slice(0,short.decisions.length),short.decisions,
    'not even one historical pNet/cost gate or entry may be rewritten when a later bar is appended');
  assert.deepEqual(long.equity.slice(0,short.equity.length),short.equity,
    'all historical equity checkpoints must be exactly equal, not just the terminal value');
  assert.deepEqual(long.stopSeries.slice(0,short.stopSeries.length),short.stopSeries);
  assert.deepEqual(long.fills.filter(f=>f.time<=at),short.fills,'old historical fills must be identical');
  const oldTrades=long.trades.filter(t=>t.exitTime<=at);
  assert.equal(oldTrades.length,short.trades.length,'later publication cannot invent historical roundtrips');
  const financialKeys=['entryTime','exitTime','entryIndex','exitIndex','entryPrice','exitPrice','quantity',
    'grossPnl','netPnl','costs','baseCosts','fees','funding','slippage','grossReturn','costReturn','netReturn'];
  for(let i=0;i<short.trades.length;i++){
    assert.deepEqual(financialKeys.map(k=>oldTrades[i][k]),financialKeys.map(k=>short.trades[i][k]),
      'all historical trade amounts, prices, timing and realized net PnL must match');
  }
  // Zero-rate disclosure after t may add an audit fundingItem to its original trade
  // without changing any pre-disclosure decision, fill, equity, or monetary amount.
  assert.equal(long.equity[short.equity.length-1].value,short.stats.endingEquity);
  assert.equal(short.stats.netProfit,short.stats.endingEquity-options.capital);
  assert.equal(long.current.decision.costComplete,true,'only t+1h can use the published zero-rate row');
  const earlier=scanner(fundingRows);earlier.advance(at-58*BS+5);
  const config={...scanConfig,options:{...scanConfig.options,minSamples:10}};
  const earlyScan=await earlier.api.scan(config);
  assert.equal(earlyScan.failed,0);assert.equal(earlyScan.rows[0].status,'candidate');
  assert.equal(earlyScan.rows[0].decisionSnapshot.canOpen,true);
  assert.equal(earlier.api.getSession(ASSET,config).context.fundingFetched,true);
  const recent=scanner(fundingRows),atGap=await recent.api.scan(config);
  assert.equal(atGap.failed,0);assert.equal(atGap.rows[0].status,'blocked');
  assert.equal(atGap.rows[0].metrics.short.pNet,null);
  assert.equal(recent.api.getSession(ASSET,config).context.fundingFetched,true);
  recent.advance(at+BS+5);
  const afterRelease=await recent.api.scan(config);
  assert.equal(afterRelease.failed,0);assert.equal(afterRelease.rows[0].status,'candidate');
  assert.equal(recent.api.getSession(ASSET,config).context.fundingComplete,true);
  assert.equal(recent.api.getSession(ASSET,config).context.fundingFetched,true);
});

test('first 20 hours with no visible funding cannot open UM positions or create any shadow samples',async()=>{
  const firstTime=START+20*BS,finalClose=START+72*BS,rows=[];
  for(let time=firstTime;time<=finalClose;time+=8*BS){
    rows.push({symbol:'BBBUSDC',fundingTime:time*1000,fundingRate:'0',markPrice:'120'});
  }
  const source=bridge(rows);source.advance(finalClose+5);
  const ctx=await source.context(finalClose);
  assert.equal(ctx.fundingFetched,true,'fetch returned complete historical pages');
  assert.equal(ctx.fundingComplete,true,'the first settlement at +20h satisfies the terminal 24h edge');
  assert.equal(ctx.funding[0].time,firstTime);
  const report=Engine.run(bars.slice(0,72),{...options,minSamples:1,fundingFetched:ctx.fundingFetched,
    costComplete:ctx.fundingFetched?undefined:false,funding:ctx.funding});
  assert.equal(report.current.decision.costComplete,true,'tail is covered and must not hide early gaps');
  const early=report.decisions.filter(d=>d.decisionAt<firstTime);
  assert.ok(early.length>0);assert.ok(early.some(d=>d.longSignal||d.shortSignal),
    'there must be real technical signals that the empty-cost gate actually blocks');
  for(const d of early){
    assert.equal(ctx.funding.filter(f=>f.time<=d.decisionAt&&(f.availableAt??f.time)<=d.decisionAt).length,0);
    assert.equal(d.costComplete,false,'no prior visible fee => no cost completeness at '+d.decisionAt);
    assert.equal(d.canOpen,false,'no UM entry before first publicly visible settlement');
    assert.equal(d.gates.long.cost,false);assert.equal(d.gates.short.cost,false);
    assert.equal(d.probability.pNet,null);
  }
  assert.equal(report.sampleTrades.filter(t=>t.entryTime<firstTime).length,0,
    'shadow replay cannot create a sample from an exposure entered before public fee history begins');
  assert.equal(report.fills.filter(f=>f.time<firstTime).length,0);
});
