'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../trend-engine.js');

const START=1700002800,BS=3600,ASSET='UM:BTCUSDT';
const PATTERN=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
const bars=Array.from({length:800},(_,i)=>{const close=PATTERN[i%PATTERN.length],open=PATTERN[(i+PATTERN.length-1)%PATTERN.length];
  return {time:START+i*BS,open,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,close,volume:100,
    takerBuyVolume:close>=open?75:25};});
const options={assetId:ASSET,period:'1h',barSeconds:BS,fast:2,slow:3,triggerType:'roc',breakout:2,atrPeriod:2,
  atrMultiple:4,exitConfirm:1,capital:10000,riskPerTrade:.005,maxExposure:1,fee:.001,slip:.0004,minSamples:12,
  minProbability:.6,minAgreement:.2,evidenceMode:'combined',costComplete:true,
  evidenceSnapshots:[{id:'pit-causal-funding',assetId:ASSET,availableAt:START-1,fundamental:'neutral',event:'normal',source:'offline fixture'}]};
// Public zero-rate settlements provide complete 8-hour historical coverage on both
// sides of each comparison. The extra delayed record is intentionally off-cycle.
const baselineFunding=[];
for(let time=START-86400+BS/2;time<=START+bars.length*BS;time+=8*BS){
  baselineFunding.push({time,rate:0,markPrice:100});
}
const fundedOptions={...options,funding:baselineFunding};
const sameGroup=(trade,decision)=>trade.side===decision.side&&
  ['volumeBucket','trendBucket','volatilityBucket'].every(k=>trade.features[k]===decision.features[k])&&
  ['fundamental','event','sentiment'].every(k=>trade.evidenceBuckets[k]===decision.evidenceBuckets[k]);

test('unpublished settlement in a completed shadow sample cannot leak 12/12 win probability into prior decisions',()=>{
  const full=E.run(bars,fundedOptions),target=full.decisions.find(d=>d.canOpen&&d.probability.n===12&&d.probability.wins===12);
  assert.ok(target,'fixture must contain an executable 12/12 shadow-sample signal');
  const mature=full.sampleTrades.filter(t=>t.exitTime<target.decisionAt&&sameGroup(t,target));
  assert.equal(mature.length,12,'do not fabricate or inject samples into the real shadow replay');
  const trade=mature.at(-1),published=target.decisionAt+BS,
    unpublished={time:trade.entryTime+BS,availableAt:published,
      rate:trade.side*(trade.netReturn+.01),markPrice:trade.entryPrice};
  assert.ok(trade.entryTime<unpublished.time&&unpublished.time<=trade.exitTime);
  assert.ok(unpublished.availableAt>target.decisionAt);
  const prefix=bars.slice(0,target.index+1),clean=E.run(prefix,fundedOptions),
    withHidden=E.run(prefix,{...fundedOptions,funding:[...baselineFunding,unpublished]});
  const cleanDecision=clean.current.decision,hiddenDecision=withHidden.current.decision;
  assert.equal(cleanDecision.decisionAt,target.decisionAt);
  assert.equal(cleanDecision.probability.n,12);assert.equal(cleanDecision.probability.pNet,1);
  assert.equal(cleanDecision.canOpen,true);
  assert.deepEqual(withHidden.sampleTrades,clean.sampleTrades,'unpublished cost must not corrupt any mature shadow trade');
  assert.deepEqual(withHidden.decisions,clean.decisions,'historical decisions must remain bit-for-bit causal');
  assert.deepEqual(withHidden.equity,clean.equity,'the whole pre-publication equity prefix must remain identical');
  assert.equal(hiddenDecision.probability.pNet,1);
  assert.equal(hiddenDecision.probability.expectancy,cleanDecision.probability.expectancy);
  assert.equal(hiddenDecision.canOpen,cleanDecision.canOpen);
  assert.equal(withHidden.stats.totalFunding,clean.stats.totalFunding);
  const publishedRun=E.run(bars.slice(0,target.index+2),{...fundedOptions,funding:[...baselineFunding,unpublished]});
  const next=publishedRun.current.decision;
  assert.equal(next.decisionAt,published);
  assert.equal(next.probability.n,12);
  assert.equal(next.probability.wins,11,'one previously winning sample becomes a loss only after publication');
  assert.equal(next.probability.pNet,11/12);
  assert.notEqual(next.probability.expectancy,cleanDecision.probability.expectancy);
  assert.deepEqual(publishedRun.equity.slice(0,clean.equity.length),clean.equity,
    'publication must not retroactively alter earlier equity checkpoints');
});

test('closed real position accrues delayed funding only on publication, preserving earlier equity and trade ledger',()=>{
  const full=E.run(bars,fundedOptions),trade=full.trades[0];
  assert.ok(trade&&trade.exitIndex>trade.entryIndex+1,'need a genuine funded closed position');
  const publicAt=bars[trade.exitIndex+1].time+BS;
  const disclosure={time:trade.entryTime+BS,availableAt:publicAt,rate:trade.side*.002,markPrice:trade.entryPrice};
  assert.ok(disclosure.time<=trade.exitTime&&disclosure.availableAt>trade.exitTime);
  const prefix=bars.slice(0,trade.exitIndex+1),clean=E.run(prefix,fundedOptions),
    withHidden=E.run(prefix,{...fundedOptions,funding:[...baselineFunding,disclosure]});
  assert.deepEqual(withHidden.equity,clean.equity);
  assert.equal(withHidden.stats.totalFunding,0);
  assert.deepEqual(withHidden.trades,clean.trades,'closed trade cannot be repriced before exchange publication');
  const nextPrefix=bars.slice(0,trade.exitIndex+2),
    nextClean=E.run(nextPrefix,fundedOptions),
    after=E.run(nextPrefix,{...fundedOptions,funding:[...baselineFunding,disclosure]});
  assert.deepEqual(after.equity.slice(0,clean.equity.length),clean.equity);
  assert.ok(after.stats.totalFunding>0,'real account must book the held exposure when rate is published');
  const amended=after.trades.find(t=>t.entryTime===trade.entryTime);
  assert.ok(amended?.funding>0,'funding must belong to the original closed position');
  assert.ok(after.equity.at(-1).value<nextClean.equity.at(-1).value,
    'once published, the same-length real ledger must show the extra cost');
});
