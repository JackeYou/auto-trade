'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../trend-engine.js');

const start=1700002800,barSeconds=3600,assetId='UM:BTCUSDT';
const pattern=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
function syntheticBars(length=800) {
  return Array.from({length},(_,i)=>{
    const open=pattern[(i+pattern.length-1)%pattern.length],close=pattern[i%pattern.length];
    return {time:start+i*barSeconds,open,close,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,volume:100,takerBuyVolume:close>=open?75:25};
  });
}
const evidence=E.parseEvidenceSnapshots({schema:1,snapshots:[{
  id:'local-neutral',assetId,availableAt:start-1,fundamental:'neutral',event:'normal',source:'synthetic-fixture'
}]});
const options={assetId,period:'1h',fast:2,slow:3,breakout:2,atrPeriod:2,exitConfirm:1,atrMultiple:4,
  fee:.001,slip:.0004,minSamples:12,costComplete:true,evidenceMode:'combined',evidenceSnapshots:evidence};
const funding=[{time:start+366*barSeconds,rate:.0002,markPrice:115}];
const close=(a,b,tolerance=1e-8)=>assert.ok(Math.abs(a-b)<=tolerance,`${a} != ${b}`);

test('synthetic PIT history: real run creates auditable trades at default 60%, none at 100%',t=>{
  const bars=syntheticBars();
  // No sampleTrades are supplied: run() must build causal completed shadow samples itself.
  const defaultRun=E.run(bars,{...options,funding});
  const sixty=E.run(bars,{...options,minProbability:.6,funding});
  const oneHundred=E.run(bars,{...options,minProbability:1,funding});
  assert.equal(defaultRun.options.minProbability,.6);
  assert.equal(defaultRun.stats.closed,sixty.stats.closed);
  close(defaultRun.stats.netProfit,sixty.stats.netProfit,1e-9);
  assert.equal(sixty.options.minProbability,.6);
  assert.equal(sixty.stats.closed,30);
  assert.equal(sixty.stats.fills,61);
  assert.equal(sixty.fills.length,61);
  assert.equal(sixty.trades.length,30);
  assert.equal(sixty.current.position,'short');
  assert.equal(sixty.stats.closed,sixty.trades.length);
  assert.equal(sixty.stats.fills,sixty.fills.length);
  assert.deepEqual(new Set(sixty.trades.map(trade=>trade.side)),new Set([-1,1]),'synthetic run samples both long and short trades');
  assert.equal(oneHundred.stats.closed,0);
  assert.equal(oneHundred.stats.fills,0);
  assert.equal(oneHundred.current.position,'flat');
  close(sixty.stats.netReturn,.4559189006181168,1e-12);
  close(sixty.stats.netProfit,4559.189006181168,1e-8);
  assert.ok(sixty.stats.realizedPnl>0);
  assert.ok(sixty.stats.unrealizedPnl>0,'the final open short is marked to market, not fictitiously closed');
  close(sixty.stats.netProfit,sixty.stats.realizedPnl+sixty.stats.unrealizedPnl-sixty.stats.openPositionCosts,1e-7);
  close(sixty.stats.totalFunding,sixty.trades.reduce((sum,row)=>sum+row.funding,0),1e-10);
  assert.notEqual(sixty.stats.totalFunding,0,'the synthetic settlement is applied once to the held position');

  const opens=sixty.fills.filter(fill=>fill.action.startsWith('open'));
  assert.equal(opens.length,31);
  for(const fill of opens){
    assert.equal(fill.index,fill.signalIndex+1,'backtest entry executes at the next bar open');
    assert.equal(fill.entryDecision.time,fill.signalTime);
    assert.equal(fill.entryDecision.assetId,assetId);
    assert.ok(fill.entryDecision.evidenceIds.includes('local-neutral'));
    assert.ok(fill.entryDecision.pNet>fill.entryDecision.minProbability);
    assert.ok(fill.entryDecision.expectancy>0);
    assert.ok(fill.entryDecision.n>=12);
  }
  for(const trade of sixty.trades){
    close(trade.costs,trade.fees+trade.slippage+trade.funding,1e-8);
    close(trade.netReturn,trade.grossReturn-trade.costReturn,1e-12);
    close(trade.costReturn,trade.costs/trade.entryNotional,1e-12);
    close(trade.netPnl,trade.netReturn*trade.entryNotional,1e-7);
  }
  t.diagnostic('Synthetic fixture: 800 x 1h OHLC bars; neutral/normal PIT snapshot; fee 0.10%, slippage 0.04%, one 0.02% funding settlement; no injected sampleTrades. Default/60%: 30 closed roundtrips, 61 fills, net profit 4559.189006 USDT (45.59189%); 100%: 0 roundtrips, 0 fills, 0 USDT.');
});

test('synthetic PIT history: prefix replay is unchanged when later bars are appended',()=>{
  const bars=syntheticBars(),full=E.run(bars,{...options,funding});
  const prefix=E.run(bars.slice(0,500),{...options,funding});
  assert.equal(prefix.decisions.length,498);
  assert.deepEqual(prefix.decisions,full.decisions.slice(0,prefix.decisions.length));
});

test('synthetic discontinuity: protective stop gaps out at the adverse next open',()=>{
  const bars=syntheticBars();
  bars[362]={...bars[362],open:200,high:201,low:197,close:198};
  const result=E.run(bars,{...options,funding:[]});
  const [entry,exit]=result.fills.slice(0,2);
  assert.equal(entry.action,'openShort');
  assert.equal(entry.index,entry.signalIndex+1);
  assert.equal(exit.action,'closeShort');
  assert.equal(exit.index,entry.index+1);
  assert.match(exit.reason,/跳空越过保护线/);
  close(exit.price,200*(1+options.slip),1e-10);
  const firstTrade=result.trades.find(trade=>trade.entryTime===entry.time);
  assert.ok(firstTrade);
  close(firstTrade.netPnl,firstTrade.grossPnl-firstTrade.costs,1e-8);
});
