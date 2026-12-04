'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const E=require('../trend-engine.js');
const P=require('../paper-engine.js');
const S=require('../trend-session.js');

// All prices, evidence, funding and quotes in this file are deterministic local fixtures.
// No sampleTrades are injected into the real run/prepare/scanner integration cases.
const START=1700002800,BS=3600,ASSET='UM:BTCUSDT';
const PATTERN=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
const plain=value=>JSON.parse(JSON.stringify(value));
const near=(a,b,tolerance=1e-10)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);
function syntheticBar(i,open,close){
  return {time:START+i*BS,open,close,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,volume:100,takerBuyVolume:close>=open?75:25};
}
function candles(prices){return prices.map((close,i)=>syntheticBar(i,prices[Math.max(0,i-1)],close));}
function periodic(length=800,phase=0){return Array.from({length},(_,i)=>syntheticBar(i,PATTERN[(i+phase+PATTERN.length-1)%PATTERN.length],PATTERN[(i+phase)%PATTERN.length]));}
const evidence=[{id:'formula-local-pit',assetId:ASSET,availableAt:START-1,fundamental:'neutral',event:'normal',source:'LOCAL SYNTHETIC FORMULA AUDIT'}];
function options(extra={}){return {assetId:ASSET,period:'1h',barSeconds:BS,fast:2,slow:3,breakout:2,atrPeriod:2,exitConfirm:1,atrMultiple:4,
  capital:10000,riskPerTrade:.005,maxExposure:1,fee:.001,slip:.0004,minSamples:12,costComplete:true,evidenceMode:'combined',evidenceSnapshots:evidence,...extra};}
const fields=['maType','fast','slow','triggerType','breakout','minAgreement'];
function checkFormula(d,bars,o){
  const f=d.formula,i=d.index;
  assert.deepEqual(fields.map(k=>f[k]),fields.map(k=>o[k]));
  assert.equal(f.close,bars[i].close);
  assert.equal(d.gates.long.trend,f.fastValue!==null&&f.slowValue!==null&&f.fastValue>f.slowValue);
  assert.equal(d.gates.short.trend,f.fastValue!==null&&f.slowValue!==null&&f.fastValue<f.slowValue);
  if(o.maType==='sma'){
    near(f.fastValue,bars.slice(i-o.fast+1,i+1).reduce((n,b)=>n+b.close,0)/o.fast);
    near(f.slowValue,bars.slice(i-o.slow+1,i+1).reduce((n,b)=>n+b.close,0)/o.slow);
  }
  if(o.triggerType==='roc'){
    near(f.roc,bars[i].close/bars[i-o.breakout].close-1);
    assert.equal(f.upper,null);assert.equal(f.lower,null);
    assert.equal(d.gates.long.breakout,f.roc>0);assert.equal(d.gates.short.breakout,f.roc<0);
  }else{
    assert.equal(f.upper,Math.max(...bars.slice(i-o.breakout,i).map(b=>b.high)));
    assert.equal(f.lower,Math.min(...bars.slice(i-o.breakout,i).map(b=>b.low)));
    assert.equal(d.gates.long.breakout,f.close>f.upper);assert.equal(d.gates.short.breakout,f.close<f.lower);
  }
  assert.deepEqual(d.decisionSnapshot.formula,f);
}

test('formula audit: old default configuration and nonzero golden ledger remain unchanged',()=>{
  const bars=periodic(),funding=[{time:START+366*BS,rate:.0002,markPrice:115}];
  const implicit=E.run(bars,options({funding})),explicit=E.run(bars,options({maType:'ema',triggerType:'channel',funding}));
  assert.deepEqual(E.formulaOptionsFor({}),{maType:'ema',fast:20,slow:50,triggerType:'channel',breakout:20,minAgreement:0});
  assert.deepEqual(implicit.decisions,explicit.decisions);assert.deepEqual(implicit.fills,explicit.fills);
  assert.equal(implicit.stats.closed,30);assert.equal(implicit.stats.fills,61);
  near(implicit.stats.netProfit,4559.189006181168,1e-8);
  assert.equal(implicit.current.position,'short');
});

test('formula audit: SMA is a genuine replacement and EMA preserves its SMA seed',()=>{
  assert.deepEqual(E.ema([100,120,110,115],3),[null,null,110,112.5]);
  assert.deepEqual(E.sma([100,120,110,115],3),[null,null,110,115]);
  const bars=candles([100,120,110,115]);
  const ema=E.technicalAt(bars,3,{maType:'ema',fast:2,slow:3,breakout:2});
  const sma=E.technicalAt(bars,3,{maType:'sma',fast:2,slow:3,breakout:2});
  near(ema.fastValue,113.33333333333333);near(ema.slowValue,112.5);
  near(sma.fastValue,112.5);near(sma.slowValue,115);
  assert.equal(ema.trend.long,true);assert.equal(sma.trend.short,true);
  const flat=E.technicalAt(candles([100,100,100,100]),3,{maType:'sma',fast:2,slow:3,breakout:2});
  assert.equal(flat.trend.long,false);assert.equal(flat.trend.short,false);
});

test('formula audit: strict channel equality, excluded current bar and ROC positive/negative/zero boundaries',()=>{
  const channel=candles([100,100,100]);channel[0].high=110;channel[1].high=110;channel[0].low=90;channel[1].low=90;
  for(const [close,long,short] of [[110,false,false],[110.000001,true,false],[90,false,false],[89.999999,false,true]]){
    const bars=channel.map(b=>({...b}));bars[2]={...bars[2],close,high:1000,low:1};
    const t=E.triggerAt(bars,2,{triggerType:'channel',breakout:2});
    assert.equal(t.upper,110);assert.equal(t.lower,90);assert.equal(t.long,long);assert.equal(t.short,short);
  }
  for(const [close,long,short] of [[104,true,false],[96,false,true],[100,false,false]]){
    const t=E.triggerAt(candles([100,100,close]),2,{triggerType:'roc',breakout:2});
    near(t.value,close/100-1);assert.equal(t.known,true);assert.equal(t.long,long);assert.equal(t.short,short);
  }
  assert.equal(E.triggerAt(candles([100,104]),1,{triggerType:'roc',breakout:2}).known,false);
  for(const base of [0,-1,NaN,Infinity]){
    const bars=candles([100,100,104]);bars[0].close=base;
    const t=E.triggerAt(bars,2,{triggerType:'roc',breakout:2});
    assert.equal(t.value,null);assert.equal(t.known,false);assert.equal(t.long,false);assert.equal(t.short,false);
  }
  const wicks=candles(Array.from({length:30},(_,i)=>100+i));for(const b of wicks)b.high=500;
  const roc=E.run(wicks,options({maType:'sma',triggerType:'roc',breakout:2}));
  const channelRun=E.run(wicks,options({maType:'sma',triggerType:'channel',breakout:2}));
  assert.equal(roc.current.decision.longSignal,true,'ROC readiness must not depend on missing channel arrays');
  assert.equal(channelRun.current.decision.longSignal,false,'the same prices do not break the preceding high wicks');
  assert.ok(roc.indicators.high.every(v=>v===null));
});

test('formula audit: bounded inputs reject invalid types and periods without coercion',()=>{
  for(const value of [undefined])assert.equal(E.formulaOptionsFor({maType:value}).maType,'ema');
  for(const patch of [{maType:'SMA'},{maType:null},{triggerType:'close-channel'},{triggerType:''},{fast:1},{slow:201},
    {fast:2.5},{fast:'2'},{fast:null},{fast:NaN},{slow:Infinity},{breakout:0},{breakout:-2},{breakout:201},{fast:3,slow:3},{fast:4,slow:3},
    {minAgreement:-.01},{minAgreement:1.01},{minAgreement:null},{minAgreement:'0.2'},{minAgreement:NaN},{minAgreement:Infinity}]){
    assert.throws(()=>E.formulaOptionsFor(patch),undefined,JSON.stringify(patch));
  }
  assert.equal(E.formulaOptionsFor({maType:'sma',triggerType:'roc',fast:199,slow:200,breakout:200}).slow,200);
});

for(const maType of ['ema','sma'])for(const triggerType of ['channel','roc']){
  test(`formula audit: ${maType}/${triggerType} real nonzero replay is causal and formulas equal their operands`,()=>{
    const bars=periodic(),o=options({maType,triggerType}),full=E.run(bars,o),prefix=E.run(bars.slice(0,500),o);
    assert.ok(full.trades.length>0);assert.deepEqual(new Set(full.trades.map(t=>t.side)),new Set([1,-1]));
    assert.deepEqual(prefix.decisions,full.decisions.slice(0,prefix.decisions.length));
    for(const d of full.decisions.filter(d=>d.index>=20))checkFormula(d,bars,full.options);
    for(const tr of full.trades){
      assert.ok(tr.entryDecision.pNet>tr.entryDecision.minProbability);assert.ok(tr.entryDecision.expectancy>0);
      near(tr.netReturn,tr.grossReturn-tr.costReturn);assert.equal(tr.entryDecision.formula.maType,maType);
      assert.equal(tr.entryDecision.formula.triggerType,triggerType);
    }
    for(const f of full.fills.filter(f=>f.action.startsWith('open')))assert.equal(f.index,f.signalIndex+1);
    near(full.stats.netProfit,full.stats.realizedPnl+full.stats.unrealizedPnl-full.stats.openPositionCosts,1e-7);
  });
  test(`formula audit: ${maType}/${triggerType} preview equals the next closed candle, but never changes execution`,()=>{
    const bars=periodic(),o=options({maType,triggerType}),prefix=E.prepare(bars.slice(0,500),o),ctx=E.contextFor(prefix),bar=bars[500];
    const preview=E.preview(ctx,bar,prefix.options),extended=E.prepare(bars.slice(0,501),o),d=E.evaluate(E.contextFor(extended),null,extended.options);
    for(const k of ['fastValue','slowValue','upper','lower','roc'])assert.equal(preview[k],d.formula[k],k);
    assert.equal(preview.atr,d.atr);
    const paper={equity:10000,position:null},session={tf:'1h',report:prefix,options:prefix.options};
    const ordinary=S.decide(session,paper,{closed:bars[499],bar});
    const spike=S.decide(session,paper,{closed:bars[499],bar:{...bar,close:900,high:1000,volume:900000}});
    assert.deepEqual(ordinary.decision,spike.decision);assert.notDeepEqual(ordinary.metrics.preview,spike.metrics.preview);
    assert.equal(E.preview(ctx,{...bar,time:bar.time+BS},prefix.options),null);
  });
}

test('formula audit: changed options cannot reuse a prepared context, sample index or decision snapshot',()=>{
  const bars=periodic(),o=options({maType:'sma',triggerType:'roc',fast:5,slow:10,breakout:5}),report=E.prepare(bars,o),ctx=E.contextFor(report);
  for(const patch of [{maType:'ema'},{triggerType:'channel'},{fast:6},{slow:11},{breakout:6},{minAgreement:.2}]){
    const changed={...report.options,...patch};
    assert.notEqual(E.strategyKey(changed),E.strategyKey(report.options));assert.notEqual(E.configHashFor(changed),E.configHashFor(report.options));
    assert.throws(()=>E.evaluate(ctx,null,changed),/重新计算/);
    assert.throws(()=>E.preview(ctx,{...bars.at(-1),time:bars.at(-1).time+BS},changed),/重新计算/);
    const fresh=E.prepare(bars,changed);assert.notEqual(fresh.sampleTrades,report.sampleTrades);
    assert.deepEqual(fields.map(k=>E.evaluate(E.contextFor(fresh),null,fresh.options).formula[k]),fields.map(k=>fresh.options[k]));
  }
});

test('formula audit: the selected SMA fast line controls exits even when entry evidence is absent',()=>{
  const bars=candles([...Array(25).fill(100),130,100,105]);
  const state={side:1,entryPrice:100,entryTime:START,stop:50,extreme:100};
  const common=options({fast:2,slow:3,atrMultiple:100,evidenceSnapshots:[],minProbability:1});
  const ema=E.prepare(bars,{...common,maType:'ema'}),sma=E.prepare(bars,{...common,maType:'sma'});
  const a=E.evaluate(E.contextFor(ema),state,ema.options),b=E.evaluate(E.contextFor(sma),state,sma.options);
  assert.equal(a.exit,true);assert.match(a.exitReason,/EMA2/);assert.equal(b.exit,false);
  assert.equal(a.canOpen,false);assert.equal(b.canOpen,false);assert.equal(a.probability.pNet,null);
  assert.ok(a.formula.fastValue>105);assert.ok(b.formula.fastValue<105);
});

test('formula audit: nondefault Session and PaperEngine execute the same genuine shared decision and reject old policy',()=>{
  const bars=periodic(),o=options({maType:'sma',triggerType:'roc'}),run=E.run(bars,o),entry=run.decisions.find(d=>d.canOpen);
  assert.ok(entry);const prefix=E.prepare(bars.slice(0,entry.index+1),o),ctx=E.contextFor(prefix);
  const initial=P.create({...o,requireStrategySnapshot:true},entry.time-2*BS),session={tf:'1h',report:prefix,options:prefix.options};
  const analysis=S.decide(session,initial,{closed:bars[entry.index]});
  const expected=E.evaluate({...ctx,equity:initial.equity},initial.position,prefix.options);
  assert.deepEqual(analysis.decision,expected);assert.equal(expected.canOpen,true);
  const price=bars[entry.index+1].open,quote={symbol:'BTCUSDT',assetId:ASSET,bid:price,ask:price,time:expected.time};
  const opened=P.step(initial,{now:expected.time,quote,decision:expected,fundingComplete:true});
  assert.equal(opened.orders.length,1);assert.deepEqual(opened.orders[0].entryDecision.formula,expected.formula);
  assert.deepEqual(fields.map(k=>opened.config[k]),fields.map(k=>prefix.options[k]));
  assert.deepEqual(P.restore(JSON.stringify(opened)),opened);
  const again=P.step(opened,{now:expected.time,quote,decision:expected,fundingComplete:true});assert.equal(again.orders.length,1);
  const changed=E.prepare(bars.slice(0,entry.index+1),{...o,maType:'ema'});
  const wrong=E.evaluate({...E.contextFor(changed),equity:initial.equity},null,changed.options);
  const rejected=P.step(initial,{now:expected.time,quote,decision:wrong,fundingComplete:true});
  assert.equal(rejected.orders.length,0);assert.match(rejected.reason,/固定策略配置不符/);
  assert.equal(rejected.lastDecisionTime,initial.lastDecisionTime,'a mismatched policy must not consume the correct signal');
  const frozen=P.restore(JSON.stringify(opened));o.maType='ema';o.fast=4;
  assert.equal(frozen.config.maType,'sma');assert.equal(frozen.config.fast,2);
  let account=opened,closed=false;
  for(let i=entry.index+1;i<bars.length-1&&!closed;i++){
    const at=bars[i].time+BS,mark=bars[i+1].open,q={symbol:'BTCUSDT',assetId:ASSET,bid:mark,ask:mark,time:at};
    account=P.step(account,{now:at,quote:q,fundingComplete:true,allowEntries:false});
    if(account.position){
      const view={...run,bars:bars.slice(0,i+1)},state={tf:'1h',report:view,options:run.options};
      const decision=S.decide(state,account,{closed:bars[i]}).decision;
      assert.deepEqual(decision,E.evaluate({...E.contextFor(run,i),equity:account.equity},account.position,run.options));
      account=P.step(account,{now:at,quote:q,decision,fundingComplete:true,allowEntries:false});
    }
    closed=!account.position;
  }
  assert.equal(closed,true,'nondefault shared policy must complete a real paper round trip');assert.equal(account.trades.length,1);
  const trade=account.trades[0];near(trade.netReturn,trade.grossReturn-trade.costReturn);
  near(account.equity,account.config.capital+account.realized,1e-7);assert.equal(trade.entryDecision.formula.maType,'sma');
});

test('formula audit: old missing formula fields retain custom periods and protective exits after migration',()=>{
  let account=P.create(options({maType:'ema',triggerType:'channel',fast:5,slow:10,breakout:8}),START);
  account=P.step(account,{now:START+10,quote:{symbol:'BTCUSDT',time:START+10,bid:100,ask:100.1},fundingComplete:true,
    decision:{time:START+10,side:1,exit:false,canOpen:true,atr:2,reason:'local adapter fixture'}});
  assert.ok(account.position);delete account.config.maType;delete account.config.triggerType;
  const migrated=P.restore(JSON.stringify(account));assert.equal(migrated.needsResume,true);
  assert.equal(migrated.config.maType,'ema');assert.equal(migrated.config.triggerType,'channel');
  assert.deepEqual([migrated.config.fast,migrated.config.slow,migrated.config.breakout],[5,10,8]);
  assert.equal(migrated.balance,account.balance);assert.equal(migrated.position.quantity,account.position.quantity);
  const bid=migrated.position.stop-1,closed=P.step(migrated,{now:START+20,quote:{symbol:'BTCUSDT',time:START+20,bid,ask:bid+.1},allowEntries:false,fundingComplete:false});
  assert.equal(closed.position,null);assert.equal(closed.orders.length,2);assert.equal(closed.needsResume,true);
});

function scannerHarness(){
  const length=800,phase=(6-((length-1)%PATTERN.length)+PATTERN.length)%PATTERN.length,bars=periodic(length,phase);
  for(let i=length-3;i<length;i++)bars[i].high=500;
  const rows=bars.map(b=>[b.time*1000,b.open,b.high,b.low,b.close,b.volume,(b.time+BS)*1000-1,0,0,b.takerBuyVolume]);
  const asOf=START+length*BS+100,calls=[];let clock=asOf*1000;
  class Clock extends Date{static now(){return clock;}}
  const def=(symbol,quoteAsset,kind)=>({symbol,baseAsset:'BTC',quoteAsset,status:'TRADING',contractStatus:'TRADING',contractType:'PERPETUAL',onboardDate:START*1000,...(kind==='cm'?{contractSize:100}:{})});
  const context={Date:Clock,AbortController,URLSearchParams,Map,Set,console,TrendEngine:E,TrendEvidence:{getSnapshots:()=>evidence},
    setTimeout(fn,ms){if(ms>=12000)return -1;clock+=Math.max(0,ms);return setTimeout(fn,0);},clearTimeout(id){if(id!==-1)clearTimeout(id);},
    fetch:async url=>{const u=new URL(url),kind=u.hostname.startsWith('fapi')?'um':'cm',resource=u.pathname.split('/').at(-1),p=u.searchParams;calls.push({kind,resource,params:p});let data;
      if(resource==='exchangeInfo')data={symbols:[def(kind==='um'?'BTCUSDT':'BTCUSD_PERP',kind==='um'?'USDT':'USD',kind)]};
      else if(resource==='time')data={serverTime:asOf*1000};
      else if(resource==='24hr')data=[{symbol:kind==='um'?'BTCUSDT':'BTCUSD_PERP',quoteVolume:'1000000',volume:'1000'}];
      else if(resource==='klines')data=rows.filter(r=>r[0]>=Number(p.get('startTime')||0)&&r[0]<=Number(p.get('endTime'))).slice(-Number(p.get('limit')));
      else if(resource==='fundingRate'){data=[];for(let time=Math.ceil(Number(p.get('startTime'))/1000/(8*BS))*8*BS;time<=Number(p.get('endTime'))/1000;time+=8*BS)data.push({symbol:p.get('symbol'),fundingTime:time*1000,fundingRate:'0',markPrice:'117'});}
      else if(resource==='bookTicker')data={symbol:p.get('symbol'),bidPrice:bars.at(-1).close,askPrice:bars.at(-1).close+.01};
      else throw Error('Unexpected offline fixture request '+resource);
      return {ok:true,status:200,headers:{get:()=>null},json:async()=>data};
    }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../trend-scanner.js'),'utf8'),context,{filename:'trend-scanner.js'});
  return {api:context.TrendScanner,bars,calls};
}

test('formula audit: real UM/CM ROC prefilter accepts long wicks, shares formulas and separates cached strategies',async()=>{
  const h=scannerHarness(),config={tf:'1h',count:600,options:options({maType:'sma',triggerType:'roc'})};
  const result=await h.api.scan(config);assert.equal(result.complete,true);assert.equal(result.failed,0);
  const linear=result.rows.find(r=>r.asset.kind==='um'),inverse=result.rows.find(r=>r.asset.kind==='cm');
  assert.equal(linear.researchReady,true);assert.equal(inverse.status,'research_only');
  assert.ok(linear.metrics.formula.roc>0);assert.ok(inverse.metrics.formula.roc>0);
  const session=h.api.getSession(ASSET,config);assert.ok(session);assert.equal(session.options.maType,'sma');
  const ctx=E.contextFor(session.report),d=E.evaluate(ctx,null,session.options);
  assert.deepEqual(plain(linear.metrics.formula),plain(d.formula));assert.equal(linear.side,d.side);
  const paperView=S.decide(session,{equity:10000,position:null},{closed:session.bars.at(-1)});
  assert.deepEqual(plain(paperView.decision.formula),plain(d.formula));
  const cm=E.technicalAt(h.bars.slice(-250),249,config.options);near(inverse.metrics.formula.fastValue,cm.fastValue);near(inverse.metrics.formula.roc,cm.trigger.value);
  const changed={...config,options:{...config.options,maType:'ema'}};assert.equal(h.api.getSession(ASSET,changed),null);
  const channel={...config,options:{...config.options,triggerType:'channel'}};
  const second=await h.api.scan(channel);assert.equal(second.rows.find(r=>r.asset.kind==='um').status,'no_signal');
  assert.equal(h.api.getSession(ASSET),null,'default session lookup follows the most recent strategy, not an older ROC result');
  assert.equal(h.api.getSession(ASSET,config),session,'explicit lookup may retain the matching frozen strategy');
  const bookCalls=h.calls.filter(c=>c.resource==='bookTicker').length;
  await h.api.scan(changed);const other=h.api.getSession(ASSET,changed);assert.ok(other);assert.notEqual(other,session);assert.equal(other.options.maType,'ema');
  assert.equal(h.calls.filter(c=>c.resource==='bookTicker').length,bookCalls+1);
});
