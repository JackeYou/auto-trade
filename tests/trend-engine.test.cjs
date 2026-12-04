'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../trend-engine.js');
const base={fast:2,slow:3,breakout:2,atrPeriod:2,atrMultiple:2,exitConfirm:1,capital:10000,
  riskPerTrade:.01,maxExposure:1,fee:.001,slip:.001,minSamples:3,assetId:'UM:BTCUSDT',period:'1d',
  evidenceMode:'combined',minProbability:.6,costComplete:true};
const start=1700000000,seconds=86400;
function bars(prices) {return prices.map((close,i)=>{const open=i?prices[i-1]:close;return {time:start+i*seconds,open,close,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,volume:100+i%3,takerBuyVolume:close>=open?75:25};});}

test('combined mode blocks entries when PIT evidence is missing and preserves a zero ledger',()=>{
  const report=E.run(bars([100,101,102,103,102,101,100,99,98,99,100,101]),{...base,evidenceSnapshots:[],startIndex:3});
  assert.equal(report.fills.length,0);
  assert.equal(report.stats.fills,0);
  assert.equal(report.stats.closed,0);
  assert.equal(report.stats.netProfit,0);
  assert.equal(report.current.decision.canOpen,false);
  assert.equal(report.current.decision.probability.pNet,null);
  assert.match(report.current.decision.entryReason,/缺少|不足|等待/);
});

test('run decision and standalone evaluator stay prefix-causal',()=>{
  const input=bars([100,102,104,103,101,99,98,100,103,105,102,99,97,100,104,107]);
  const prefix=E.prepare(input.slice(0,11),{...base,evidenceSnapshots:[],startIndex:3});
  const extended=E.prepare(input,{...base,evidenceSnapshots:[],startIndex:3});
  const index=8,oldContext=E.contextFor(prefix,index),futureContext=E.contextFor(extended,index);
  const oldDecision=E.evaluate(oldContext,null,prefix.options);
  const futureDecision=E.evaluate(futureContext,null,extended.options);
  assert.equal(futureDecision.decisionId,oldDecision.decisionId);
  assert.equal(futureDecision.canOpen,oldDecision.canOpen);
  assert.equal(futureDecision.probability.pNet,oldDecision.probability.pNet);
  assert.equal(futureDecision.reason,oldDecision.reason);
});

test('snapshot parser validates the frozen schema and rejects conflicting records',()=>{
  const valid={schema:1,snapshots:[{id:'pit-1',assetId:'UM:BTCUSDT',availableAt:start,fundamental:'bull',event:'normal',source:'local-research'}]};
  assert.equal(E.parseEvidenceSnapshots(JSON.stringify(valid))[0].id,'pit-1');
  assert.throws(()=>E.parseEvidenceSnapshots('{bad'),/有效 JSON/);
  assert.throws(()=>E.parseEvidenceSnapshots({schema:2,snapshots:[]}),/schema: 1/);
  assert.throws(()=>E.parseEvidenceSnapshots({schema:1,snapshots:[valid.snapshots[0],{...valid.snapshots[0],id:'duplicate'}]}),/冲突|重复/);
});

test('engine cutoff, options and malformed bars fail explicitly',()=>{
  const input=bars([100,101,102,103,102,101,100,99,98,99,100,101]);
  const report=E.run(input,{...base,evidenceSnapshots:[],startIndex:3,asOf:input[8].time+seconds});
  assert.equal(report.to,input[8].time);
  for(const invalid of [{minProbability:-.1},{minProbability:1.1},{minProbability:NaN},{evidenceMode:'auto'},{fee:NaN},{slip:-1},{maxExposure:2},{capital:0}]) {
    assert.throws(()=>E.run(input,{...base,...invalid,evidenceSnapshots:[],startIndex:3}));
  }
  assert.throws(()=>E.run([...input,input.at(-1)],{...base,evidenceSnapshots:[],startIndex:3}));
});

test('legacy diagnostic probability does not fall back outside its matching group',()=>{
  const normal={volumeBucket:'normal',trendBucket:'moderate',volatilityBucket:'normal'};
  const high={...normal,volatilityBucket:'high'};
  const sample=[normal,normal,high,high].map((features,i)=>({side:1,exitIndex:i,features,grossReturn:.02,costReturn:.01,netReturn:.01}));
  assert.equal(E.probability(sample,1,high,2).n,2);
  const insufficient=E.probability(sample,1,high,3);
  assert.equal(insufficient.n,2);
  assert.equal(insufficient.known,false);
  assert.match(insufficient.method,/不回退/);
});
