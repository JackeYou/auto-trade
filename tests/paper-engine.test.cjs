'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const E=require('../paper-engine.js');
const t=1700000000;
const cfg={capital:10000,fee:.001,slip:.002,riskPerTrade:.01,atrMultiple:3,assetId:'UM:BTCUSDT',period:'1h'};
const quote=(time,bid=100,ask=101,assetId='UM:BTCUSDT')=>({time,bid,ask,mark:(bid+ask)/2,assetId,symbol:assetId.replace(/^UM:/,'').replace(/^[^:]+:/,'')});
const decision=(time,side=1,more={})=>({time,assetId:more.assetId??'UM:BTCUSDT',period:'1h',side,exit:false,canOpen:true,atr:2,reason:'signal',...more});
function opened(side=1,config={}) {
  return E.step(E.create({...cfg,...config},t),{now:t+10,quote:quote(t+10),decision:decision(t+10,side),fundingComplete:true});
}
test('long and short fill correct book side with fees/slippage and reconcile equity',()=>{
 for(const side of [1,-1]){
  const initial=E.create(cfg,t),s=E.step(initial,{now:t+10,quote:quote(t+10),decision:decision(t+10,side),fundingComplete:true});
  assert.equal(initial.orders.length,0);assert.equal(s.orders.length,1);
  const p=s.position;assert.equal(p.entryPrice,side===1?101*1.002:100*.998);
  const closed=E.step(s,{now:t+20,quote:quote(t+20,104,105),manualClose:true,fundingComplete:true});
  const f=closed.orders[1];assert.equal(f.price,side===1?104*.998:105*1.002);
  const expected=side*p.quantity*(f.price-p.entryPrice)-s.orders[0].fee-f.fee;
  assert.ok(Math.abs(closed.balance-cfg.capital-expected)<1e-8);assert.equal(closed.unrealized,0);
  assert.ok(Math.abs(closed.realized-expected)<1e-8);assert.equal(closed.position,null);
 }
});
test('planned stop loss includes trading costs and caps exposure',()=>{
 const s=opened();assert.ok(s.position.plannedRisk<=cfg.capital*cfg.riskPerTrade+1e-9);
 assert.ok(s.position.quantity*s.position.entryPrice+s.position.entryFee<=cfg.capital);
 const p=s.position,exit=E.step(s,{now:t+20,quote:quote(t+20,p.stop,p.stop+.1)});
 assert.ok(Math.abs(-exit.realized-p.plannedRisk)<1e-7);
});
test('no historical or future entry, duplicate decision cannot create duplicate orders',()=>{
 let s=E.create(cfg,t);
 s=E.step(s,{now:t+1,quote:quote(t+1),decision:decision(t-1),fundingComplete:true});assert.equal(s.orders.length,0);
 s=E.step(s,{now:t+2,quote:quote(t+2),decision:decision(t+10),fundingComplete:true});assert.equal(s.orders.length,0);
 s=E.step(s,{now:t+10,quote:quote(t+10),decision:decision(t+10),fundingComplete:true});assert.equal(s.orders.length,1);
 s=E.step(s,{now:t+11,quote:quote(t+11),decision:decision(t+10),fundingComplete:true});assert.equal(s.orders.length,1);
 const old=E.step(E.create(cfg,t),{now:t+1000,quote:quote(t+1000),decision:decision(t+10),fundingComplete:true});assert.equal(old.orders.length,0);assert.match(old.reason,/超过/);
});
test('gap stop uses current executable price, never an invented historical stop fill',()=>{
 const s=opened();const p=s.position;
 const closed=E.step(s,{now:t+100,quote:quote(t+100,p.stop-10,p.stop-9),fundingComplete:true});
 assert.equal(closed.orders[1].price,(p.stop-10)*(1-cfg.slip));assert.match(closed.orders[1].reason,/恢复/);
 assert.equal(closed.position,null);
});
test('stale quote blocks even manual exit; valid quote resumes protection',()=>{
 const s=opened();const stale=E.step(s,{now:t+100,quote:quote(t+10,80,81),manualClose:true});
 assert.equal(stale.status,'stale');assert.equal(stale.orders.length,1);assert.ok(stale.position);
 const resumed=E.step(stale,{now:t+101,quote:quote(t+101,80,81)});assert.equal(resumed.orders.length,2);
});
test('funding paid once and delayed settlement assigned to actual past exposure',()=>{
 const s=opened();const event={time:t+15,rate:.001,markPrice:102};
 const first=E.step(s,{now:t+20,quote:quote(t+20),funding:[event],fundingComplete:true});
 const again=E.step(first,{now:t+21,quote:quote(t+21),funding:[event],fundingComplete:true});
 assert.equal(first.balance,again.balance);assert.equal(first.fundingApplied.length,1);
 const amount=s.position.quantity*102*.001;assert.ok(Math.abs(first.funding-amount)<1e-8);
 const closed=E.step(s,{now:t+20,quote:quote(t+20),manualClose:true});
 const delayed=E.step(closed,{now:t+25,quote:quote(t+25),funding:[event],fundingComplete:true});
 assert.ok(Math.abs(delayed.balance-(closed.balance-amount))<1e-8);
 assert.ok(Math.abs(delayed.orders[1].pnl-(closed.orders[1].pnl-amount))<1e-8);
});
test('missing funding and pause prevent entries but never protective exits',()=>{
 let s=E.step(E.create(cfg,t),{now:t+10,quote:quote(t+10),decision:decision(t+10),fundingComplete:false});assert.equal(s.orders.length,0);
 s=opened();s=E.step(s,{now:t+11,quote:quote(t+11,80,81),allowEntries:false,fundingComplete:false});assert.equal(s.position,null);
 const paused=E.step(E.create(cfg,t),{now:t+10,quote:quote(t+10),decision:decision(t+10),fundingComplete:true,allowEntries:false});assert.equal(paused.orders.length,0);
});
test('reversal requires explicit exit and separate permitted entry, then closes before opening',()=>{
 const s=opened();
 const noExit=E.step(s,{now:t+20,quote:quote(t+20),decision:decision(t+20,-1),fundingComplete:true});assert.equal(noExit.orders.length,1);
 const reverse=E.step(s,{now:t+20,quote:quote(t+20),decision:decision(t+20,-1,{exit:true}),fundingComplete:true});
 assert.deepEqual(reverse.orders.map(o=>o.action),['openLong','closeLong','openShort']);
 const denied=E.step(s,{now:t+20,quote:quote(t+20),decision:decision(t+20,-1,{exit:true,canOpen:false}),fundingComplete:true});assert.equal(denied.position,null);assert.equal(denied.orders.length,2);
});
test('new protective stop is monotonic, close after observed breach uses current quote',()=>{
 const s=opened();const p=s.position;
 const same=E.step(s,{now:t+20,quote:quote(t+20),decision:decision(t+20,0,{canOpen:false,stop:p.stop-1})});assert.equal(same.position.stop,p.stop);
 const higher=E.step(s,{now:t+20,quote:quote(t+20),decision:decision(t+20,0,{canOpen:false,stop:101})});assert.equal(higher.position,null);assert.equal(higher.orders[1].price,100*.998);
});
test('ticks update only observed executable extreme; stop changes only on new close decision',()=>{
 for(const side of [1,-1]){
  const s=opened(side),oldStop=s.position.stop;
  const q=side===1?quote(t+20,110,111):quote(t+20,90,91);
  const tick=E.step(s,{now:t+20,quote:q,fundingComplete:true});
  assert.equal(tick.position.stop,oldStop);
  assert.equal(tick.position.extreme,side===1?q.bid:q.ask);
  const after=E.step(tick,{now:t+21,quote:{...q,time:t+21},decision:decision(t+21,0,{canOpen:false,stop:side===1?106:95})});
  assert.equal(after.position.stop,side===1?106:95);
 }
});
test('protective exit rejects pre-exit decisions arriving on later ticks in either direction',()=>{
 for(const side of [1,-1]){
  const s=opened(side),q=side===1?quote(t+100,80,81):quote(t+100,120,121);
  const stopped=E.step(s,{now:t+100,quote:q,decision:decision(t+10,side),fundingComplete:true});
  assert.equal(stopped.position,null);assert.equal(stopped.lastDecisionTime,t+100);
  const stale=E.step(stopped,{now:t+110,quote:quote(t+110),decision:decision(t+90,side),fundingComplete:true});
  assert.equal(stale.orders.length,2);assert.equal(stale.position,null);
  const next=E.step(stale,{now:t+111,quote:quote(t+111),decision:decision(t+111,side),fundingComplete:true});
  assert.equal(next.orders.length,3);assert.equal(next.position.side,side);
 }
});
test('manual close and new-stop exit also prevent cross-tick reopening from prior signals',()=>{
 const s=opened();
 for(const exit of [
  {now:t+100,quote:quote(t+100),manualClose:true},
  {now:t+100,quote:quote(t+100),decision:decision(t+80,0,{canOpen:false,stop:101})}
 ]){
  const closed=E.step(s,exit);assert.equal(closed.position,null);assert.equal(closed.lastDecisionTime,t+100);
  const stale=E.step(closed,{now:t+110,quote:quote(t+110),decision:decision(t+90),fundingComplete:true});
  assert.equal(stale.orders.length,2);assert.equal(stale.position,null);
 }
});
test('wide bid/ask spread cannot open a position whose stop is already crossed',()=>{
 for(const side of [1,-1]){
  const initial=E.create({...cfg,fee:0,slip:0},t);
  const rejected=E.step(initial,{now:t+10,quote:quote(t+10,90,100),decision:decision(t+10,side,{atr:1}),fundingComplete:true});
  assert.equal(rejected.orders.length,0);assert.equal(rejected.position,null);assert.equal(rejected.balance,cfg.capital);
  assert.match(rejected.reason,/价差/);
 }
});
test('serialization is deterministic and malformed state/config/inputs are rejected',()=>{
 const s=opened();assert.deepEqual(E.restore(JSON.stringify(s)),s);
 assert.throws(()=>E.restore('{'));assert.throws(()=>E.restore({...s,schema:2}));
 assert.throws(()=>E.create({...cfg,fee:NaN},t));assert.throws(()=>E.create({...cfg,maxExposure:2},t));
 assert.throws(()=>E.step(s,{now:t}));assert.throws(()=>E.step(s,{now:t+20,quote:quote(t+20),funding:[{time:t+12,rate:NaN}]}));
 assert.throws(()=>E.restore({...s,position:{...s.position,quantity:-1}}));
 assert.throws(()=>E.restore({...s,orders:[...s.orders,...s.orders]}));
});

test('asset rotation is flat-only, retains shared ledger and invalidates the old quote',()=>{
 const active=opened();
 assert.throws(()=>E.switchAsset(active,'UM:ETHUSDT',t+20),/持仓/);
 const closed=E.step(active,{now:t+20,quote:quote(t+20,104,105),manualClose:true});
 const rotated=E.switchAsset(closed,'UM:ETHUSDC',t+21);
 assert.equal(closed.config.assetId,'UM:BTCUSDT');assert.equal(rotated.config.assetId,'UM:ETHUSDC');
 for(const key of ['startedAt','balance','realized','fees','funding','sequence'])assert.equal(rotated[key],closed[key]);
 assert.equal(rotated.equity,closed.balance);assert.equal(rotated.lastPrice,null);assert.equal(rotated.lastQuoteTime,null);
 assert.equal(rotated.quality.quoteFresh,false);assert.equal(rotated.quality.fundingComplete,false);
 assert.equal(rotated.orders.length,2);assert.equal(rotated.trades.length,1);
 assert.ok(rotated.orders.every(o=>o.assetId==='UM:BTCUSDT'));assert.equal(rotated.trades[0].assetId,'UM:BTCUSDT');
 assert.throws(()=>E.switchAsset(closed,'CM:BTCUSD_PERP',t+21),/币本位/);
 assert.throws(()=>E.switchAsset(closed,'UM:ETHUSDT',t+19),/倒退/);
});

test('each asset has an independent decision cursor, without reopening before the latest exit',()=>{
 let s=E.step(E.create(cfg,t),{now:t+10,quote:quote(t+10),decision:decision(t+10,0,{canOpen:false}),fundingComplete:true});
 assert.equal(s.lastDecisionTime,t+10);
 s=E.switchAsset(s,'UM:ETHUSDT',t+11);
 assert.equal(s.lastDecisionTime,t);
 s=E.step(s,{now:t+12,quote:quote(t+12,200,201,'UM:ETHUSDT'),decision:decision(t+10,1,{assetId:'UM:ETHUSDT'}),fundingComplete:true});
 assert.equal(s.position.assetId,'UM:ETHUSDT');assert.equal(s.orders.length,1);
 s=E.step(s,{now:t+20,quote:quote(t+20,204,205,'UM:ETHUSDT'),manualClose:true});
 assert.equal(s.lastExitTime,t+20);
 s=E.switchAsset(s,'UM:BTCUSDT',t+21,{allowCurrentSignal:true});
 assert.equal(s.lastDecisionTime,t+20);
 s=E.step(s,{now:t+22,quote:quote(t+22),decision:decision(t+19),fundingComplete:true});
 assert.equal(s.orders.length,2);assert.equal(s.position,null);
 s=E.step(s,{now:t+23,quote:quote(t+23),decision:decision(t+23),fundingComplete:true});
 assert.equal(s.orders.length,3);assert.equal(s.position.assetId,'UM:BTCUSDT');
 assert.equal(s.decisionTimes['UM:ETHUSDT'],t+20);
 assert.equal(s.decisionTimes['UM:BTCUSDT'],t+23);
});

test('funding keys include symbol and delayed funding belongs only to that symbol',()=>{
 const active=opened();
 let s=E.step(active,{now:t+30,quote:quote(t+30,104,105),manualClose:true});
 const originalBTC=s.trades[0].netPnl;
 s=E.switchAsset(s,'UM:ETHUSDT',t+31);
 s=E.step(s,{now:t+40,quote:quote(t+40,200,201,'UM:ETHUSDT'),decision:decision(t+40,1,{assetId:'UM:ETHUSDT'}),fundingComplete:true});
 const ethFundingCursor=s.lastFundingTime,ethQty=s.position.quantity;
 // The same settlement time for an unrelated symbol must not suppress BTC.
 s=E.step(s,{now:t+41,quote:quote(t+41,200,201,'UM:ETHUSDT'),funding:[{assetId:'UM:ETHUSDT',time:t+20,rate:.002,markPrice:200}],fundingComplete:true});
 const before=s.balance;
 const btcEvent={assetId:'UM:BTCUSDT',time:t+20,rate:.001,markPrice:102};
 s=E.step(s,{now:t+42,quote:quote(t+42,200,201,'UM:ETHUSDT'),funding:[btcEvent],fundingComplete:true});
 const btcAmount=active.position.quantity*102*.001;
 assert.ok(Math.abs(s.balance-(before-btcAmount))<1e-8);
 assert.ok(Math.abs(s.trades[0].netPnl-(originalBTC-btcAmount))<1e-8);
 assert.equal(s.position.funding,0);assert.equal(s.lastFundingTime,ethFundingCursor);
 assert.ok(s.fundingApplied.includes('UM:BTCUSDT:'+(t+20)));
 assert.ok(s.fundingApplied.includes('UM:ETHUSDT:'+(t+20)));
 const ethEvent={assetId:'UM:ETHUSDT',time:t+41,rate:.002,markPrice:201};
 s=E.step(s,{now:t+43,quote:quote(t+43,200,201,'UM:ETHUSDT'),funding:[btcEvent,ethEvent],fundingComplete:true});
 assert.ok(Math.abs(s.position.funding-ethQty*201*.002)<1e-8);
 const balanced=s.balance;
 s=E.step(s,{now:t+44,quote:quote(t+44,200,201,'UM:ETHUSDT'),funding:[btcEvent,ethEvent],fundingComplete:true});
 assert.equal(s.balance,balanced);assert.equal(s.lastFundingTime,t+41);
});

test('missing mark for an old symbol is deferred instead of using the current symbol price',()=>{
 const active=opened();
 let s=E.step(active,{now:t+30,quote:quote(t+30,104,105),manualClose:true});
 s=E.switchAsset(s,'UM:ETHUSDT',t+31);
 const before=s.balance;
 const event={assetId:'UM:BTCUSDT',time:t+20,rate:.001};
 s=E.step(s,{now:t+32,quote:quote(t+32,2000,2001,'UM:ETHUSDT'),funding:[event],fundingComplete:true});
 assert.equal(s.balance,before);assert.ok(!s.fundingApplied.includes('UM:BTCUSDT:'+(t+20)));
 s=E.step(s,{now:t+33,quote:quote(t+33,2000,2001,'UM:ETHUSDT'),funding:[{...event,markPrice:102}],fundingComplete:true});
 assert.ok(Math.abs(s.balance-(before-active.position.quantity*102*.001))<1e-8);
});

test('version 1 single-symbol accounts migrate record attribution and funding cursors once',()=>{
 let legacy=E.step(opened(),{now:t+30,quote:quote(t+30),manualClose:true});
 delete legacy.lastFundingByAsset;delete legacy.decisionTimes;delete legacy.lastExitTime;
 legacy.fundingApplied=[t+15];legacy.lastFundingTime=t+15;
 for(const row of [...legacy.orders,...legacy.trades])delete row.assetId;
 const restored=E.restore(legacy);
 assert.deepEqual(restored.fundingApplied,['UM:BTCUSDT:'+(t+15)]);
 assert.equal(restored.lastFundingByAsset['UM:BTCUSDT'],t+15);
 assert.equal(restored.lastExitTime,t+30);
 assert.ok(restored.orders.every(o=>o.assetId==='UM:BTCUSDT'));
 assert.ok(restored.trades.every(o=>o.assetId==='UM:BTCUSDT'));
 const switched=E.switchAsset(restored,'UM:SOLUSDT',t+31);
 assert.ok(switched.orders.every(o=>o.assetId==='UM:BTCUSDT'));
 assert.deepEqual(E.restore(switched),switched);
});
