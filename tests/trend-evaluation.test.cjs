'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const TrendEngine=require('../trend-engine.js');
const PaperEngine=require('../paper-engine.js');

const assetId='UM:BTCUSDT', period='1d', barSeconds=86400, barTime=1700000000;
const snapshot={id:'evidence-1',assetId,availableAt:barTime+3600,fundamental:'bear',event:'normal',source:'fixture'};
function context({snapshots=[snapshot],sampleTrades=[]}={}) {
  const bars=[{time:barTime,open:90,high:92,low:88,close:90,volume:100}];
  const indicators={fast:[95],slow:[100],atr:[5],high:[95],low:[95],volumeRatio:[1.5]};
  return {assetId,period,bars,indicators,index:0,decisionAt:barTime+barSeconds,
    evidenceSnapshots:snapshots,sampleTrades,costComplete:true};
}
function config(overrides={}) {
  return {assetId,period,barSeconds,evidenceMode:'combined',minProbability:.3,minSamples:3,
    costComplete:true,allowLong:true,allowShort:true,atrMultiple:2,capital:10000,
    riskPerTrade:.005,maxExposure:1,fee:.0005,slip:.0002,...overrides};
}
function matchedSamples(ctx,side=-1,gross=[.02,.001,-.01],cost=.002,evidence=snapshot) {
  const d=TrendEngine.evaluate({...ctx,sampleTrades:[]},null,config());
  return gross.map((grossReturn,i)=>({assetId,period,side,exitTime:ctx.decisionAt-(i+1)*barSeconds,
    features:d.features,evidenceBuckets:{fundamental:evidence.fundamental,event:evidence.event,sentiment:null},
    grossReturn,costReturn:cost,netReturn:grossReturn-cost}));
}

test('shared evaluator applies strict pNet threshold and positive E gate',()=>{
  const ctx=context();
  const samples=matchedSamples(ctx);
  const d=TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config({minProbability:1/3}));
  assert.equal(d.probability.grossP,2/3);
  assert.equal(d.probability.pNet,1/3);
  assert.ok(Math.abs(d.probability.expectancy-.001666666666666667)<1e-12);
  assert.equal(d.canOpen,false,'equality with threshold must be rejected');
  assert.equal(d.gates.short.probability,false);
  assert.equal(TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config({minProbability:.34})).canOpen,false);
  assert.equal(TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config({minProbability:0})).canOpen,true);
  assert.equal(TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config({minProbability:1})).canOpen,false);
  assert.equal(TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config({minProbability:.3})).canOpen,true);
  const negativeE=matchedSamples(ctx,-1,[.01,.01,-.05],.002);
  const noEdge=TrendEngine.evaluate({...ctx,sampleTrades:negativeE},null,config({minProbability:.3}));
  assert.ok(noEdge.probability.pNet>.3);
  assert.ok(noEdge.probability.expectancy<0);
  assert.equal(noEdge.gates.short.expectancy,false);
  assert.equal(noEdge.canOpen,false);
});

test('combined probability requires same asset and published non-expired evidence',()=>{
  const ctx=context();
  const samples=matchedSamples(ctx);
  const wrongAsset={...snapshot,assetId:'UM:ETHUSDT'};
  const future={...snapshot,id:'future',availableAt:ctx.decisionAt+1};
  const missing=TrendEngine.evaluate({...ctx,evidenceSnapshots:[],sampleTrades:samples},null,config());
  const other=TrendEngine.evaluate({...ctx,evidenceSnapshots:[wrongAsset],sampleTrades:samples},null,config());
  const notYet=TrendEngine.evaluate({...ctx,evidenceSnapshots:[future],sampleTrades:samples},null,config());
  assert.equal(missing.probability.pNet,null);
  assert.equal(other.probability.pNet,null);
  assert.equal(notYet.probability.pNet,null);
  const baseline=TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config());
  const withFuture=TrendEngine.evaluate({...ctx,evidenceSnapshots:[snapshot,future],sampleTrades:samples},null,config());
  assert.equal(withFuture.decisionId,baseline.decisionId);
  assert.equal(withFuture.probability.pNet,baseline.probability.pNet,'future evidence must not alter a past decision');
  const unknownLatest=TrendEngine.evaluate({...ctx,evidenceSnapshots:[snapshot,{...snapshot,id:'unknown-new',availableAt:ctx.decisionAt-10,fundamental:'unknown'}],sampleTrades:samples},null,config());
  assert.equal(unknownLatest.probability.pNet,null,'unknown latest evidence must not fall back to old values');
  const expired=TrendEngine.evaluate({...ctx,evidenceSnapshots:[snapshot,{...snapshot,id:'expired',availableAt:ctx.decisionAt-100,expiresAt:ctx.decisionAt-1,fundamental:'unknown'}],sampleTrades:samples},null,config());
  assert.equal(expired.probability.pNet,null,'do not fall back to older valid evidence');
  assert.throws(()=>TrendEngine.parseEvidenceSnapshots('{invalid'),/有效 JSON/);
  assert.throws(()=>TrendEngine.parseEvidenceSnapshots({schema:2,snapshots:[]}),/schema: 1/);
});

test('a protective exit is retained when reverse entry evidence fails',()=>{
  const ctx=context();
  const state={side:1,stop:60,extreme:100,entryPrice:100,entryTime:barTime-barSeconds};
  const samples=matchedSamples(ctx);
  const blocked=TrendEngine.evaluate({...ctx,sampleTrades:samples},state,config({minProbability:.34}));
  assert.equal(blocked.exit,true);
  assert.equal(blocked.canOpen,false);
  assert.equal(blocked.pending,'closeLong');
  const allowed=TrendEngine.evaluate({...ctx,sampleTrades:samples},state,config({minProbability:.3}));
  assert.equal(allowed.exit,true);
  assert.equal(allowed.canOpen,true);
  assert.equal(allowed.pending,'reverseShort');
  const noSamples=TrendEngine.evaluate(ctx,state,config());
  assert.equal(noSamples.exit,true);
  assert.equal(noSamples.canOpen,false);
  assert.equal(noSamples.pending,'closeLong');
});

test('PaperEngine executes the shared snapshot once and reconciles account value',()=>{
  const ctx=context(), samples=matchedSamples(ctx);
  const decision=TrendEngine.evaluate({...ctx,sampleTrades:samples},null,config());
  assert.equal(decision.canOpen,true);
  let account=PaperEngine.create({...config(),requireStrategySnapshot:true,requiresFunding:true},decision.time-6000);
  account=PaperEngine.resume(account,decision.time-1000);
  const quote={symbol:'BTCUSDT',assetId,bid:90,ask:90.1,time:decision.time};
  const stale=PaperEngine.step(account,{now:decision.time+10,quote:{...quote,time:decision.time-1},decision,fundingComplete:true});
  assert.equal(stale.orders.length,0,'quote before close cannot fill');
  account=PaperEngine.step(account,{now:decision.time+10,quote,decision,fundingComplete:true});
  assert.equal(account.orders.length,1);
  assert.equal(account.orders[0].entryDecision.decisionId,decision.decisionId);
  assert.equal(account.orders[0].entryDecision.pNet,decision.decisionSnapshot.pNet);
  assert.ok(Math.abs(account.equity-(account.balance+account.unrealized))<1e-9);
});

test('backtest and paper adapter replay the same closed-bar decision',()=>{
  const bars=Array.from({length:12},(_,i)=>({time:barTime+i*barSeconds,open:100,high:101,low:99,close:100,volume:100}));
  const options=config({fast:2,slow:3,breakout:2,atrPeriod:2,assetId,evidenceMode:'combined',evidenceSnapshots:[],startIndex:3});
  const report=TrendEngine.run(bars,options),index=3;
  const context=TrendEngine.contextFor(report,index),shared=TrendEngine.evaluate(context,null,report.options);
  const backtest=report.decisions.find(d=>d.index===index);
  assert.ok(backtest);
  assert.equal(backtest.decisionId,shared.decisionId);
  assert.equal(backtest.canOpen,shared.canOpen);
  assert.equal(backtest.reason,shared.reason);
  let account=PaperEngine.create({...options,requireStrategySnapshot:true,requiresFunding:true},shared.time-6000);
  account=PaperEngine.resume(account,shared.time-1000);
  account=PaperEngine.step(account,{now:shared.time+10,quote:{symbol:'BTCUSDT',assetId,bid:100,ask:100.1,time:shared.time},decision:shared,fundingComplete:true});
  assert.equal(account.decision.time,backtest.time);
  assert.equal(account.decision.reason,backtest.reason);
  assert.equal(account.orders.length,0,'the same blocked no-evidence decision cannot open in paper');
});

test('backtest report exposes an auditable zero-fill ledger without fabricated trades',()=>{
  const bars=Array.from({length:12},(_,i)=>({time:barTime+i*barSeconds,open:100,high:101,low:99,close:100,volume:100}));
  const report=TrendEngine.run(bars,config({fast:2,slow:3,breakout:2,atrPeriod:2,assetId:'UM:BTCUSDT',evidenceMode:'combined',evidenceSnapshots:[],startIndex:3}));
  assert.equal(report.fills.length,0);
  assert.equal(report.stats.fills,0);
  assert.equal(report.stats.closed,0);
  assert.equal(report.trades.length,0);
  assert.equal(report.stats.netProfit,0);
  assert.equal(report.current.decision.canOpen,false);
  assert.equal(report.current.decision.probability.pNet,null);
  assert.ok(report.current.decision.reason);
});
