'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const P=require('../auto-portfolio.js');
const R=require('../auto-replay.js');
const {Desk,KEY}=require('../auto-runtime.js');
const E=require('../trend-engine.js');
const T=R.START;
const sample=R.next(R.create()).rows;
const scan=(rows=sample,extra={})=>({phase:'complete',complete:true,asOf:T,total:rows.length,scanned:rows.length,failed:0,rows,...extra});
const context={now:T+1,allowEntries:true,entryAfter:T-3};
function tapes(rows=sample) {
  return new Map(rows.filter(r=>r.status==='candidate').map(r=>{
    const px=r.metrics.formula.close;
    return [r.asset.id,{fx:1,fxTime:T+1,fundingTime:T+1,nextFunding:T+3600,fundingInterval:28800,
      quote:{symbol:r.asset.symbol,bid:px*.99995,ask:px*1.00005,time:T+1,mark:px}}];
  }));
}
function opened(prefs={}) {
  const b=P.create();Object.assign(b.prefs,prefs);P.applyRound(b,scan(),tapes(),context);return b;
}
const almost=(a,b)=>assert.ok(Math.abs(a-b)<1e-7, a+' != '+b);
const pause=()=>new Promise(resolve=>setImmediate(resolve));

test('same closed strategy proof, score and deterministic ties produce an identical book in either input order',()=>{
  const b=opened(),rev=P.create();P.applyRound(rev,scan([...sample].reverse()),tapes(),context);
  assert.deepEqual(b,rev);assert.equal(b.lots.length,3);
  assert.equal(b.round.cm,1);assert.equal(b.round.um,5);
  assert.ok(b.lots.every(l=>l.account.position.entryDecision.strategyVersion===E.strategyVersion));
  assert.equal(new Set(b.lots.map(l=>l.asset.base)).size,3);
  const btc=b.round.rows.filter(r=>r.asset.base==='BTC'&&r.status==='candidate');
  assert.deepEqual(btc.map(r=>r.result),['入选','拦截']);assert.match(btc[1].resultReason,/同一币种/);
  const initial=JSON.stringify(b);P.applyRound(b,scan(),tapes(),context);assert.equal(JSON.stringify(b),initial);
  assert.deepEqual(P.restore(initial),b);
});
test('complete universe, closed time, coverage, freshness and pause all gate admission',()=>{
  for(const invalid of [scan(sample,{phase:'screening'}),scan(sample,{complete:false}),scan(sample,{failed:1}),
    scan(sample,{scanned:1}),scan(sample,{universeFailures:[{market:'cm'}]}),scan([...sample.slice(1),sample[1]]),
    scan(sample.map((r,i)=>i===0?{...r,signalTime:T-3600}:r))]){
    const b=P.create();P.applyRound(b,invalid,tapes(),context);assert.equal(b.lots.length,0);assert.equal(b.lastRound,0);
    assert.ok(b.round.rows.some(r=>r.resultReason?.includes('未完整')));
  }
  for(const changed of [{now:T+P.SIGNAL_WINDOW+1},{entryAfter:T},{allowEntries:false},{barrier:'资金费待核'}]){
    const b=P.create();P.applyRound(b,scan(),tapes(),{...context,...changed});assert.equal(b.lots.length,0);
  }
});
test('out-of-date funding or FX, anomalous mark, stale or crossed book and missing contexts cannot fill',()=>{
  for(const mutate of [v=>v.fundingTime-=30,v=>v.fxTime-=30,v=>v.quote.mark*=5,v=>v.quote.ask*=.9,
    v=>v.quote.time-=25,v=>v.quote.ask*=1.1,v=>v.fx=0,v=>v.nextFunding=T-1]){
    const data=tapes();data.forEach(mutate);const b=P.create();P.applyRound(b,scan(),data,context);assert.equal(b.lots.length,0);
  }
  const b=P.create();P.applyRound(b,scan(),new Map(),context);assert.equal(b.lots.length,0);
});
test('position count, total risk, same-direction and gross notional respect the marked equity after entry costs',()=>{
  for(const prefs of [{slots:1},{oneSide:5,perAsset:95},{totalRisk:.6},{slots:10,perAsset:100,oneSide:100}]){
    const b=opened(prefs),m=P.summary(b);
    assert.ok(m.count>0&&m.count<=b.prefs.slots);
    assert.ok(m.risk<=m.equity*b.prefs.totalRisk/100+1e-8);
    assert.ok(Math.max(m.long,m.short)<=m.equity*b.prefs.oneSide/100+1e-8);
    assert.ok(m.long+m.short<=m.equity+1e-8);
  }
  assert.throws(()=>P.settings({...P.defaults,totalRisk:.1}),/不能超过/);
});
test('non-USDT linear native units use entry FX; an inverse contract cannot open even with a candidate label',()=>{
  const old=sample.find(r=>r.status==='candidate'),asset={...old.asset,id:'UM:ETHBTC',symbol:'ETHBTC',base:'ETH',quote:'BTC',kind:'um'};
  const config={...P.strategy(),assetId:asset.id};
  const row={...old,asset,decisionSnapshot:{...old.decisionSnapshot,assetId:asset.id,configHash:E.configHashFor(config)}};
  const b=P.create(),data=tapes([row]);data.get(asset.id).fx=42000;
  P.applyRound(b,scan([row]),data,context);assert.equal(b.lots.length,1);assert.equal(b.lots[0].fx,42000);
  almost(P.summary(b).fees,b.lots[0].account.fees*42000);
  const inverse={...row,asset:{...asset,id:'CM:ETHUSD_PERP',kind:'cm'}};
  const c=P.create();P.applyRound(c,scan([inverse]),data,context);assert.equal(c.lots.length,0);
  assert.match(c.round.rows[0].resultReason,/反向/);
});
test('paused replay uses real strategy, settles signed funding, models the gap, reconciles all costs and exports without duplication',()=>{
  const s=R.create();for(let i=0;i<4;i++)R.next(s);
  assert.equal(s.book.lots.length,3);assert.ok(s.book.round.rows.filter(r=>r.eligible).every(r=>r.resultReason.includes('暂停')));
  const [t]=P.trades(s.book), lot=s.book.lots.find(l=>l.id===t.lotId);
  assert.match(t.exitReason,/跳空/);assert.ok(t.settled);assert.equal(t.side,1);assert.ok(t.exitPrice<lot.account.orders[0].price);
  almost(t.netPnl,t.grossPnl-t.fees-t.funding-t.slippage-t.spreadCost);
  assert.ok(t.funding>0 && s.book.lots.some(l=>l.account.funding<0));
  assert.equal(lot.settlements.length,1);almost(lot.settlements[0].amount,t.funding);
  const raw=JSON.stringify(s.book);P.settle(lot,[],lot.fundingThrough);R.next(s);assert.equal(JSON.stringify(s.book),raw);
  assert.match(P.csv(s.book),/固定数据体验回放/);assert.match(P.csv(s.book),/净盈亏USDT/);
  assert.ok(s.book.curve.length>70 && s.book.maxDrawdown>0);
  assert.throws(()=>P.restore(raw,'live'));assert.deepEqual(P.restore(raw,'replay'),s.book);
});
test('partial entry minute never exits on a pre-entry low; a later confirmed gap applies no idealized stop fill',()=>{
  const b=opened(),l=b.lots.find(x=>x.account.position.side===1),p=l.account.position,px=p.entryPrice;
  const first={time:T,open:px,high:px*1.01,low:p.stop*.98,close:px};
  assert.throws(()=>P.protect(b,l,first,null),/逐笔/);
  P.protect(b,l,first,[{time:T+.1,price:p.stop*.99},{time:T+2,price:px}]);assert.ok(l.account.position);
  const gap=p.stop*.98;P.protect(b,l,{time:T+60,open:gap,high:gap*1.01,low:gap*.98,close:gap},null);
  const t=l.account.trades[0];almost(t.exitPrice,gap*(1-l.account.config.slip));assert.equal(t.exitTime,T+60);
});
test('missing minute and unpublished funding keep their cursor; delayed funding corrects a closed trade exactly once',()=>{
  const b=opened(),l=b.lots.find(x=>x.account.position.side===1),p=l.account.position;
  assert.throws(()=>P.protect(b,l,{time:T+120,open:1,high:1,low:1,close:1},[]),/断档/);
  l.nextFunding=T+30;const first={time:T,open:p.entryPrice,high:p.entryPrice,low:p.stop*.99,close:p.stop*.99};
  P.protect(b,l,first,[{time:T+40,price:p.stop*.99}]);
  const target=P.fundingTarget(l),start=l.fundingThrough;assert.equal(target,T+40);
  assert.throws(()=>P.settle(l,[],target),/结算/);assert.equal(l.fundingThrough,start);
  const before=l.account.trades[0].netPnl,rows=[{time:T+30.001,rate:.001,markPrice:p.entryPrice}];
  P.settle(l,rows,target);const after=l.account.trades[0].netPnl;assert.ok(after<before);
  P.settle(l,rows,target);assert.equal(l.account.trades[0].netPnl,after);assert.equal(P.outstanding(l),false);
});
test('published settlement just after the timestamp of a gap exit verifies its zero funding cost',()=>{
  const b=opened(),l=b.lots[0];l.nextFunding=T+60;P.settle(l,[],T+60,{time:T+60.004});
  assert.equal(l.account.funding,0);assert.equal(l.fundingThrough,T+60);
});
test('closed minute tightens the trailing stop only for later bars and locks in a favorable move',()=>{
  const b=opened(),l=b.lots.find(x=>x.account.position.side===1),p=l.account.position,px=p.entryPrice;
  P.protect(b,l,{time:T,open:px,high:2*px,low:px,close:px},null);
  almost(l.account.position.stop,l.initialStop);
  P.protect(b,l,{time:T+60,open:px,high:px*1.2,low:px,close:px*1.18},null);
  assert.ok(l.account.position.stop>px);const protection=l.account.position.stop;
  P.protect(b,l,{time:T+120,open:protection*1.02,high:protection*1.03,low:protection*.99,close:protection*1.01},null);
  const trade=l.account.trades[0];assert.ok(trade.netPnl>0);almost(trade.stopAtExit,protection);assert.match(trade.exitReason,/分钟内/);
});
function harness(initial=P.create()) {
  const rows=new Map([[KEY,JSON.stringify(initial)],['candledesk-v1:paper', '旧账本']]);
  let fail=false,at=T+5,on=true,finishScan;
  const storage={getItem:k=>rows.get(k)??null,setItem(k,v){if(fail)throw Error('磁盘已满');rows.set(k,v);}};
  const locks={request:(name,opts,fn)=>Promise.resolve().then(fn)};
  const scanner={retryAt:()=>0,deferUntil(){},discover:async()=>({complete:true,assets:sample.map(r=>r.asset)}),
    scan:()=>new Promise(resolve=>{finishScan=resolve;})};
  const market={exchangeTime:async()=>at,priceBatch:async(l,cutoff)=>{
    const from=P.minuteAt(l.priceThrough),p=l.account.position;
    return {bars:Array.from({length:(cutoff-from)/60},(_,i)=>{const v=i===1?p.stop*(1-p.side*.01):p.entryPrice;
      return {time:from+i*60,open:v,high:v,low:v,close:v};}),partial:[]};},
    fundingBatch:async(l,through)=>({through,rows:l.nextFunding<=through?[{time:l.nextFunding,rate:.001,markPrice:l.account.orders[0].price}]:[]})};
  const d=new Desk({P,market,scanner,storage,locks,clock:()=>at,online:()=>on});
  return {d,rows,market,scanner,fail:()=>{fail=true;},time:t=>{at=t;},online:v=>{on=v;},finish:v=>finishScan?.(v)};
}
test('runtime defaults stopped, starts asynchronously, and a pause during a scan still wins at commit',async()=>{
  const h=harness();await pause();const {d}=h;assert.equal(d.mode,'stopped');assert.equal(d.scanning,undefined);
  d.start();await pause();assert.equal(d.scanning,true);d.pause();h.finish(scan());await pause();
  assert.equal(d.book.lots.length,0);assert.ok(d.book.round.rows.some(r=>r.resultReason?.includes('暂停')));d.close();
});
test('one live round arriving after its close fills from fresh books and a later refresh cannot replay the same decision',async()=>{
  const h=harness();h.time(T-2);await pause();const {d}=h;
  d.start();await pause();h.finish(scan([],{complete:false,asOf:T-2}));await pause();
  h.market.entryTapes=async()=>tapes();
  h.time(T+1);d.tick();await pause();h.finish(scan());await pause();
  assert.equal(d.book.lots.length,3);assert.equal(d.book.lastRound,T);
  const saved=P.copy(d.book);d.close();const two=harness(saved);await pause();
  two.d.start();await pause();assert.equal(two.d.book.lots.length,3);two.d.close();
});
test('offline recovery protects existing lots before scanning, records a gap and missing funding, and does not reopen it after refresh',async()=>{
  const b=opened({slots:1}),l=b.lots[0];l.nextFunding=T+45;
  const h=harness(b);await pause();h.d.start();await pause();h.d.pause();h.finish(scan());await pause();
  h.online(false);h.d.wake();h.time(T+185);h.d.tick();assert.ok(h.d.book.lots[0].account.position);
  h.market.fundingBatch=async()=>{throw Error('结算数据缺失');};
  h.online(true);h.d.wake();await pause();let stored=h.d.book.lots[0];
  assert.equal(stored.account.position,null);assert.match(stored.fundingIssue,/结算数据缺失/);assert.ok(h.d.recovering);
  h.market.fundingBatch=async(l,through)=>({through,rows:[{time:T+45,rate:.001,markPrice:l.account.orders[0].price}]});
  h.time(T+210);h.d.tick();await pause();stored=h.d.book.lots[0];
  assert.equal(stored.settlements.length,1);assert.equal(stored.fundingIssue,'');assert.equal(stored.account.orders.length,2);
  const saved=h.rows.get(KEY);h.d.close();
  const h2=harness(P.restore(saved));await pause();assert.equal(h2.d.mode,'stopped');assert.equal(h2.rows.get(KEY),saved);
  assert.equal(h2.rows.get('candledesk-v1:paper'),'旧账本');h2.d.close();
});
test('missing listing is journaled and freezes exposure without inventing a liquidation price',async()=>{
  const h=harness(opened({slots:1}));h.scanner.discover=async()=>({complete:true,assets:[]});await pause();
  assert.ok(h.d.book.lots[0].account.position);assert.match(h.d.book.lots[0].listingIssue,/交易目录/);
  assert.equal(h.d.book.events.filter(e=>e.kind==='合约状态').length,1);h.d.close();
});
test('a failed or conflicting storage write never advances the in-memory or on-disk trading ledger',async()=>{
  for(const conflict of [false,true]){
    const h=harness();await pause();const saved=h.rows.get(KEY),revision=h.d.book.revision;
    if(conflict)h.rows.set(KEY,'another writer');else h.fail();h.d.start();
    assert.match(h.d.fatal,/停写/);assert.equal(h.d.book.revision,revision);
    assert.equal(h.rows.get(KEY),conflict?'another writer':saved);assert.equal(h.d.mode,'stopped');
    assert.equal(h.d.commit(b=>{b.lots.push({});}),false);h.d.close();
  }
});

test('spread settings cover execution and old account preferences gain the new defaults on restore',()=>{
  const data=tapes();for(const v of data.values()){const mid=v.quote.mark;v.quote.bid=mid*.999;v.quote.ask=mid*1.001;}
  const b=P.create();b.prefs.maxSpread=.10;P.applyRound(b,scan(),data,context);
  assert.equal(b.lots.length,0);assert.ok(b.round.rows.some(r=>r.resultReason?.includes('点差')));
  const old=opened();delete old.prefs.maxSpread;delete old.prefs.dayLoss;
  const restored=P.restore(JSON.stringify(old));assert.equal(restored.prefs.maxSpread,.5);assert.equal(restored.prefs.dayLoss,3);
  assert.deepEqual(restored.lots,old.lots);
});
test('a verified gap trips the UTC daily net loss latch, preserves other positions, and survives reload until the next UTC day',()=>{
  const b=opened({slots:2,dayLoss:.1}),lot=b.lots.find(l=>l.account.position.side===1),p=lot.account.position;
  P.protect(b,lot,{time:T,open:p.entryPrice,high:p.entryPrice,low:p.entryPrice,close:p.entryPrice},[]);
  const gap=p.stop*.97;
  P.protect(b,lot,{time:T+60,open:gap,high:gap,low:gap,close:gap},[]);
  const other=b.lots.find(l=>l!==lot),price=other.account.position.entryPrice;
  P.protect(b,other,{time:T,open:price,high:price,low:price,close:price},[]);P.settle(other,[],P.fundingTarget(other));
  P.settle(lot,[],P.fundingTarget(lot));P.mark(b,T+61);
  assert.ok(P.dailyStatus(b,T+61).tripped);assert.equal(P.summary(b).count,1);
  assert.equal(b.events.filter(e=>e.kind==='日亏损熔断').length,1);
  const restored=P.restore(JSON.stringify(b)),rows=sample.map(r=>({...r,signalTime:T+3600}));
  P.applyRound(restored,scan(rows,{asOf:T+3600}),tapes(rows),{...context,now:T+3601});
  assert.ok(restored.round.rows.some(r=>r.resultReason?.includes('熔断')));
  assert.equal(restored.lots.length,2);assert.equal(restored.events.filter(e=>e.kind==='日亏损熔断').length,1);
  const next=P.utcDay(T)+86400,remaining=restored.lots.find(l=>l.account.position);
  assert.equal(P.dailyStatus(restored,next).ready,false);
  remaining.dayMark={day:next,price:remaining.account.lastPrice};remaining.priceThrough=next;remaining.fundingThrough=next-.001;
  const newDay=P.checkDay(restored,next+1);assert.ok(newDay.ready);assert.equal(newDay.tripped,false);
  almost(newDay.openingEquity,P.summary(restored).equity);
});
test('a recovered intraday loss at a verified minute latches even when equity recovered before the browser woke',()=>{
  const b=opened({slots:1,dayLoss:.1}),l=b.lots[0],p=l.account.position;
  const entry=p.entryPrice, adverse=entry*(1-p.side*.014);
  assert.ok(p.side===1?adverse>p.stop:adverse<p.stop);
  function bar(start,previous,close){
    P.protect(b,l,{time:start,open:previous,close,low:Math.min(previous,close),high:Math.max(previous,close)},[]);
  }
  bar(T,entry,entry);bar(T+60,entry,adverse);bar(T+120,adverse,entry);P.settle(l,[],P.fundingTarget(l));
  assert.ok(P.summary(b).equity>9990);
  P.mark(b,T+180);
  assert.ok(b.dayRisk.trippedAt<T+120);assert.equal(b.dayRisk.observedAt,T+180);
  assert.ok(b.dayRisk.netAtTrip < -10);assert.ok(l.account.position);
});
test('emergency confirms only actual two-sided fills, persists pending exits and remains idempotent on retry',()=>{
  const scene=R.create();R.next(scene);R.next(scene);const b=scene.book;
  R.emergency(scene);assert.equal(b.emergency.completedAt,null);assert.equal(P.summary(b).count,1);
  const waiting=b.lots.find(l=>l.account.position);assert.match(waiting.emergency.reason,/缺少/);
  const time=scene.now+1,mid=waiting.account.lastPrice,valid={assetId:waiting.asset.id,symbol:waiting.asset.symbol,time,bid:mid,ask:mid,mark:mid};
  for(const change of [{time:time-40},{time:time-2},{time:time+1},{mark:0},{bid:mid*1.1},{assetId:'UM:OTHER'}]){
    const copy=P.restore(JSON.stringify(b),'replay'),lot=copy.lots.find(l=>l.id===waiting.id);
    P.emergencyExit(copy,lot,{quote:{...valid,...change}},time);
    assert.ok(lot.account.position);assert.equal(lot.account.orders.length,1);assert.equal(copy.emergency.completedAt,null);
  }
  const wide=P.restore(JSON.stringify(b),'replay'),live=wide.lots.find(l=>l.id===waiting.id);
  P.emergencyExit(wide,live,{quote:{...valid,bid:mid*.99,ask:mid*1.01}},time);
  assert.equal(live.account.position,null);assert.ok(live.account.orders.at(-1).spreadCost>0);
  scene.book=P.restore(JSON.stringify(b),'replay');R.emergency(scene);
  assert.equal(P.summary(scene.book).count,0);assert.ok(scene.book.emergency.completedAt);
  const count=P.trades(scene.book).length;P.finishEmergency(scene.book,scene.now+10);assert.equal(P.trades(scene.book).length,count);
});
test('an in-flight scan cannot open after emergency, missing quotes keep the live account pending and refresh can finish it',async()=>{
  const h=harness(opened({slots:1})),{d}=h;await pause();d.start();await pause();
  h.market.exitQuotes=async()=>new Map();d.emergencyStop();await pause();h.finish(scan());await pause();
  assert.ok(d.pendingEmergency());assert.equal(d.mode,'stopped');assert.equal(d.book.lots[0].account.orders.length,1);
  d.start();assert.equal(d.mode,'stopped');const persisted=P.copy(d.book);d.close();
  const second=harness(persisted);second.time(T+18);
  second.market.exitQuotes=async assets=>new Map(assets.map(a=>{
    const mid=persisted.lots[0].account.lastPrice;
    return [a.id,{quote:{assetId:a.id,symbol:a.symbol,time:T+18,bid:mid,ask:mid,mark:mid}}];
  }));
  await pause();assert.equal(second.d.mode,'stopped');assert.equal(second.d.pendingEmergency(),false);
  assert.equal(second.d.book.lots[0].account.orders.length,2);
  assert.equal(second.d.book.lots[0].account.trades[0].exitTime,T+18);second.d.close();
});
test('JSON links every simulated fill to its own intent, six causal factor states and the actual gross and net accounting',()=>{
  const scene=R.create();for(let i=0;i<4;i++)R.next(scene);
  const out=P.structured(scene.book),decisions=new Map(out.decisions.map(d=>[d.id,d]));
  assert.equal(new Set(out.fills.map(f=>f.id)).size,out.fills.length);
  assert.equal(out.orderIntents.filter(i=>i.status==='filled').length,out.fills.length);
  for(const f of out.fills){
    const d=decisions.get(f.decisionId);assert.equal(d.assetId,f.assetId);
    const entry=decisions.get(f.entryDecisionId);
    assert.deepEqual(entry.factors.map(v=>v.key),['trend','cvd','obi','leverage','fgi','macro']);
    assert.equal(entry.decisionSnapshot.time,entry.closedAt);assert.ok(entry.factors.some(v=>v.available===false));
    if(d!==entry){assert.equal(d.parentDecisionId,entry.id);assert.equal(d.decisionSnapshot.kind,'protective_stop');}
    assert.ok(out.orderIntents.find(i=>i.id===f.intentId).fillIds.includes(f.id));
  }
  const veto=out.orderIntents.find(i=>i.reason.includes('同一币种'));assert.equal(veto.status,'blocked');assert.deepEqual(veto.fillIds,[]);
  assert.equal(decisions.get(veto.decisionId).blockReason,veto.reason);
  const t=out.roundTrips[0];almost(t.netPnl,t.fillPricePnl-t.fees-t.funding);
  almost(t.netPnl,t.grossPnl-t.fees-t.funding-t.slippage-t.spreadCost);
  assert.equal(t.fillIds.length,2);assert.equal(decisions.get(t.exitDecisionId).parentDecisionId,t.entryDecisionId);
  assert.equal(scene.book.previousRound.coverage.fullDone,4);assert.equal(scene.book.previousRound.coverage.priceOnlyDone,1);
  const excluded=out.decisions.find(d=>d.stage==='prefiltered');assert.equal(excluded.blockReason,'买卖点差超限');
  assert.ok(excluded.factors.every(f=>f.available===null && f.status==='unassessed'));
});
