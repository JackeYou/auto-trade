'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const E=require('../trend-engine.js');
const opts={fast:2,slow:3,breakout:2,atrPeriod:2,atrMultiple:8,exitConfirm:1,
  capital:10000,riskPerTrade:1,maxExposure:1,fee:0,slip:0,minSamples:2};
function candles(prices) {
  return prices.map((close,i)=>{const open=i?prices[i-1]:close;return {
    time:1700000000+i*86400,open,close,high:Math.max(open,close)+.1,
    low:Math.min(open,close)-.1,volume:100+i%3};});
}
const series=candles([100,100,100,101,103,106,110,111,105,100,94,88,82,83,89,96,105,112,115,109,103,97,91,85,84,92,103,115,120,111,100,90,80,76,85,95,106,117]);

test('signals fill next open and four action types have real long/short PnL',()=>{
  const r=E.run(series,opts);
  assert.deepEqual(new Set(r.fills.map(f=>f.action)),new Set(['openLong','closeLong','openShort','closeShort']));
  for(const f of r.fills.filter(f=>f.action.startsWith('open'))) assert.equal(f.index,f.signalIndex+1);
  for(const t of r.trades) {
    assert.ok(Math.abs(t.netPnl-t.side*t.quantity*(t.exitPrice-t.entryPrice))<1e-7);
    assert.ok(Math.abs(t.netReturn-(t.grossReturn-t.costReturn))<1e-10);
  }
  assert.equal(r.stats.long.closed+r.stats.short.closed,r.stats.closed);
  assert.ok(r.stats.long.closed>0&&r.stats.short.closed>0);
});

test('costs are counted once and equity reconciles realized plus unrealized',()=>{
  const r=E.run(series,{...opts,fee:.001,slip:.002});
  assert.ok(r.stats.totalFees>0&&r.stats.totalSlippage>0);
  const realized=r.trades.reduce((s,t)=>s+t.netPnl,0);
  const openFill=r.current.position==='flat'?null:r.fills.findLast(f=>f.action.startsWith('open'));
  assert.ok(Math.abs(r.stats.netProfit-(realized+r.stats.unrealizedPnl-(openFill?.fee||0)))<1e-7);
  for(const t of r.trades) assert.ok(Math.abs(t.netReturn-(t.grossReturn-t.costReturn))<1e-10);
});

test('new high cannot retroactively tighten intrabar stop; gap fills at worse open',()=>{
  const bs=candles([100,100,100,101,104,109,112,115,118]);
  const scenarioOpts={...opts,atrPeriod:3,atrMultiple:2};
  const r=E.run(bs,scenarioOpts);
  const entry=r.fills.find(f=>f.action==='openLong');assert.ok(entry);
  const last=bs.length-1, oldStop=r.stopSeries.at(-1).value;
  const modified=bs.map(b=>({...b}));
  modified[last]={...modified[last],open:oldStop-5,close:oldStop-4,low:oldStop-6,high:oldStop-3};
  const gap=E.run(modified,scenarioOpts);
  const exit=gap.fills.findLast(f=>f.action==='closeLong');
  assert.equal(exit.price,oldStop-5);assert.match(exit.reason,/跳空/);
  const spike=bs.map(b=>({...b}));spike[last].high=1000;
  const withSpike=E.run(spike,scenarioOpts);
  assert.equal(withSpike.stopSeries.at(-1).value,oldStop);
  assert.ok(!withSpike.fills.some(f=>f.index===last&&f.action==='closeLong'));
  assert.equal(withSpike.current.pending,'closeLong');
});

test('probability is unknown without enough completed trades and ignores future closes',()=>{
  const short=E.run(series.slice(0,12),{...opts,minSamples:12});
  assert.equal(short.probability.long.p,null);
  const full=E.run(series,opts), prefix=E.run(series.slice(0,25),opts);
  for(let i=0;i<prefix.decisions.length;i++) {
    assert.deepEqual(full.decisions[i].probability,prefix.decisions[i].probability);
    assert.equal(full.decisions[i].pending,prefix.decisions[i].pending);
  }
  const p=full.probability.long;
  assert.equal(p.known,true);assert.ok(p.low<=p.p&&p.high>=p.p);
  assert.ok(Math.abs(p.expectancy-(p.p*p.avgWin-(1-p.p)*p.avgLoss))<1e-10);
  assert.ok(Math.abs(p.expectancy-(p.grossExpectation-p.avgCost))<1e-10);
  assert.ok(Math.abs(p.expectancy-(p.grossP*p.avgGrossWin-(1-p.grossP)*p.avgGrossLoss-p.avgCost))<1e-10);
});

test('probability gate uses causal shadow samples rather than permanent empty-history deadlock',()=>{
  const r=E.run(series,{...opts,requirePositiveExpectancy:true});
  assert.match(r.evidenceSource,/影子/);
  assert.ok(r.probability.long.n>0);
  const prefix=E.run(series.slice(0,25),{...opts,requirePositiveExpectancy:true});
  for(let i=0;i<prefix.decisions.length;i++) assert.deepEqual(r.decisions[i].probability,prefix.decisions[i].probability);
});

test('cutoff drops unclosed bars and invalid options/data fail clearly',()=>{
  const r=E.run(series,{...opts,asOf:series[25].time,barSeconds:86400});
  assert.equal(r.to,series[24].time);
  for(const o of [{fee:NaN},{slip:-1},{maxExposure:2},{fast:3.2},{capital:0},{riskPerTrade:Infinity}]) assert.throws(()=>E.run(series,{...opts,...o}));
  assert.throws(()=>E.run([...series,series.at(-1)],opts));
});

test('funding changes account balance once and reconciles trade costs',()=>{
  const base=E.run(series,opts), entry=base.fills.find(f=>f.action==='openLong');
  const time=series[entry.index+1].time;
  const r=E.run(series,{...opts,funding:[{time,rate:.001,markPrice:series[entry.index+1].open}]});
  assert.ok(r.stats.totalFunding>0);
  assert.ok(Math.abs(r.trades[0].netPnl-(base.trades[0].netPnl-r.trades[0].funding))<1e-7);
  for(const t of r.trades) assert.ok(Math.abs(t.netReturn-(t.grossReturn-t.costReturn))<1e-10);
});

test('flat-price outcomes keep gross/net expectation identities and Beta prior explicit',()=>{
  const features={volumeBucket:'normal',trendBucket:'moderate',volatilityBucket:'normal'};
  const sample=[[.1,.01],[0,.01],[0,0],[-.1,-.2]].map(([grossReturn,costReturn],exitIndex)=>({
    side:1,exitIndex,features,grossReturn,costReturn,netReturn:grossReturn-costReturn}));
  const p=E.probability(sample,1,features,2);
  assert.equal(p.n,4);assert.equal(p.wins,2);assert.equal(p.p,.5);
  assert.ok(Math.abs(p.expectancy-(p.grossP*p.avgGrossWin-(1-p.grossP)*p.avgGrossLoss-p.avgCost))<1e-12);
  assert.ok(Math.abs(p.expectancy-(p.p*p.avgWin-(1-p.p)*p.avgLoss))<1e-12);
  assert.deepEqual(p.prior,{alpha:1,beta:1});assert.equal(p.posteriorMean,.5);
  assert.ok(Math.abs(p.posteriorVariance-1/28)<1e-12);
  assert.equal(E.probability(sample,1,features,2,2).n,2);
});

test('volatility matching is causal, uses fixed 2% boundary and discloses fallback',()=>{
  const normal={volumeBucket:'normal',trendBucket:'moderate',volatilityBucket:'normal'};
  const high={...normal,volatilityBucket:'high'};
  const sample=[normal,normal,high,high].map((features,exitIndex)=>({side:1,exitIndex,features,
    grossReturn:.02,costReturn:.01,netReturn:.01}));
  assert.equal(E.probability(sample,1,high,2).n,2);
  assert.match(E.probability(sample,1,high,2).method,/波动分组相同/);
  assert.equal(E.probability(sample,1,high,3).n,4);
  assert.match(E.probability(sample,1,high,3).method,/匹配样本不足/);
  const r=E.run(series,opts);
  assert.equal(r.current.features.volatilityBucket,r.current.features.volatility>=.02?'high':'normal');
});

test('funding at scheduled exit open charges existing exposure once before closing',()=>{
  const base=E.run(series,opts), first=base.trades[0];
  assert.ok(first.exitReason.includes('连续')||first.exitReason.includes('收盘'));
  const time=first.exitTime, price=series[first.exitIndex].open;
  const r=E.run(series,{...opts,funding:[{time,rate:.001,markPrice:price}]});
  assert.ok(Math.abs(r.trades[0].funding-first.quantity*price*.001)<1e-9);
  assert.ok(Math.abs(r.stats.totalFunding-r.trades[0].funding)<1e-9);
  for(const t of r.trades.slice(1)) assert.equal(t.funding,0);
});

test('reversal requires both an exit and independent opposite entry, then closes before opening',()=>{
  const full=E.run(series,opts);
  const reversal=full.decisions.find(d=>d.pending==='reverseShort'||d.pending==='reverseLong');
  assert.ok(reversal);
  const prefix=E.run(series.slice(0,reversal.index+1),opts);
  assert.equal(prefix.current.questions.reverse.allowed,true);
  assert.equal(prefix.current.questions.entry.allowed,true);
  assert.equal(prefix.current.questions.exit.allowed,true);
  const pair=full.fills.filter(f=>f.index===reversal.index+1);
  assert.ok(pair[0].action.startsWith('close'));
  assert.ok(pair[1].action.startsWith('open'));
  assert.notEqual(pair[0].side,pair[1].side);
  const gated=E.run(series.slice(0,reversal.index+1),{...opts,requirePositiveExpectancy:true,minSamples:12});
  assert.equal(gated.current.questions.reverse.allowed,false);
});
