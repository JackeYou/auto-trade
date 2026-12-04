'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../trend-engine.js');
const P=require('../paper-engine.js');
const S=require('../trend-session.js');

// All observations are offline synthetic closed 1h bars or explicitly timed PIT fixtures.
const ASSET='UM:BTCUSDT',START=1700002800,BS=3600;
const near=(actual,want,tolerance=1e-10)=>assert.ok(Math.abs(actual-want)<=tolerance,`${actual} != ${want}`);
const options=(patch={})=>({assetId:ASSET,period:'1h',barSeconds:BS,maType:'ema',fast:2,slow:3,triggerType:'roc',breakout:4,
  atrPeriod:2,atrMultiple:4,exitConfirm:1,startIndex:80,capital:10000,riskPerTrade:.005,maxExposure:1,
  fee:.001,slip:.0004,minSamples:12,minProbability:.6,minAgreement:.2,evidenceMode:'technical',costComplete:true,...patch});
function barsFor(closes,taker){return closes.map((close,i)=>{const open=closes[Math.max(0,i-1)],bar={time:START+i*BS,open,close,high:Math.max(open,close)+.25,low:Math.min(open,close)-.25,volume:100};
  if(taker!==undefined)bar.takerBuyVolume=typeof taker==='function'?taker(i,bar):taker;
  return bar;});}
function pit(metrics,patch={}){return {id:'pit-'+(patch.id||'baseline'),assetId:ASSET,availableAt:START-1,
  fundamental:'neutral',event:'normal',source:'OFFLINE SYNTHETIC PIT FIXTURE',metrics,...patch};}
function assessment(bars,patch={}){const report=E.prepare(bars,options(patch));return E.evaluate(E.contextFor(report),null,report.options);}
const scores=decision=>decision.agreement.dimensions.map(row=>row.score);
function assertArithmetic(a){
  assert.equal(a.totalDimensions,6);assert.equal(a.dimensions.length,6);
  assert.deepEqual(a.dimensions.map(d=>d.key),['trend','cvd','obi','leverage','fgi','macro']);
  const sum=a.dimensions.reduce((n,d)=>n+d.score,0);
  const known=a.dimensions.filter(d=>d.status!=='missing').length;
  assert.equal(a.knownDimensions,known);assert.equal(a.denominator,Math.max(known,3));
  assert.equal(a.sumScore,sum);near(a.raw,sum/a.denominator);near(a.adjusted,a.raw*a.volatility.factor);
  near(a.bull+a.bear+a.flat,1);assert.equal(a.bullCount+a.bearCount+a.flatCount,known);
  assert.ok(a.disclaimer.includes('不等于'));assert.ok(!a.disclaimer.includes('上涨概率 ='));
}

test('six observed votes divide by six, two divide by three, and a lone vote cannot open',()=>{
  const fixtures=[
    {name:'bull',closes:Array.from({length:100},(_,i)=>100+i),taker:75,metrics:{obi:.31,oiChange:.1,fgi:25,stablecoinNetFlow:3,btcDominanceChange:-.1},funding:.0001,expected:[1,1,1,1,1,1]},
    {name:'bear',closes:Array.from({length:100},(_,i)=>300-i),taker:25,metrics:{obi:-.31,oiChange:-.1,fgi:75,stablecoinNetFlow:-3,btcDominanceChange:.51},funding:.0001,expected:[-1,-1,-1,-1,-1,-1]},
    {name:'flat',closes:Array(100).fill(100),taker:50,metrics:{obi:.3,oiChange:0,fgi:50,stablecoinNetFlow:0,btcDominanceChange:0},funding:0,expected:[0,0,0,0,0,0]}
  ];
  for(const f of fixtures){
    const candles=barsFor(f.closes,f.taker),decisionAt=candles.at(-1).time+BS;
    const d=assessment(candles,{evidenceSnapshots:[pit(f.metrics)],funding:[{time:decisionAt-1,rate:f.funding,markPrice:candles.at(-1).close}]});
    assert.deepEqual(scores(d),f.expected,f.name);assertArithmetic(d.agreement);
    assert.equal(d.agreement.state,f.name);assert.equal(d.agreement.knownDimensions,6);
    assert.equal(d.agreement.bull,f.name==='bull'?d.agreement.volatility.factor:0);
    assert.equal(d.agreement.bear,f.name==='bear'?d.agreement.volatility.factor:0);
    assert.equal(d.agreement.flat,f.name==='flat'?1:1-d.agreement.volatility.factor);
    assert.deepEqual(d.decisionSnapshot.agreement,d.agreement);
    assert.equal(d.formula.minAgreement,.2);assert.equal(d.decisionSnapshot.minAgreement,.2);
  }
  const rising=barsFor(Array.from({length:100},(_,i)=>100+i),75);
  const two=assessment(rising,{evidenceSnapshots:[],funding:[]}),one=assessment(barsFor(Array.from({length:100},(_,i)=>100+i)),{evidenceSnapshots:[],funding:[]});
  assert.deepEqual(scores(two),[1,1,0,0,0,0]);near(two.agreement.raw,2/3);near(two.agreement.bull,2/3);
  assertArithmetic(two.agreement);
  assert.equal(two.agreement.knownDimensions,2);
  assert.deepEqual(scores(one),[1,0,0,0,0,0]);assert.equal(one.agreement.state,'unknown');
  for(const field of ['raw','adjusted','bull','bear','flat'])assert.equal(one.agreement[field],null,field);
  assert.equal(one.agreement.knownDimensions,1);
  for(const missing of two.agreement.dimensions.slice(2)){assert.equal(missing.status,'missing');assert.equal(missing.score,0);}
  assert.equal(one.gates.long.agreement,false,'one isolated trend vote cannot satisfy the UI default 20% floor');
});

test('60 closed realized-volatility observations use exact P90, strict inequality and 0.7 contraction',()=>{
  const close=Array.from({length:120},(_,i)=>100*Math.exp(.001*Math.sin(.21*i)+.0007*Math.sin(.37*i)));
  close[119]*=1.5;
  const candles=barsFor(close,75),snapshot=pit({obi:.8,oiChange:0,fgi:25,stablecoinNetFlow:2,btcDominanceChange:-.2});
  const report=E.prepare(candles,options({startIndex:0,evidenceSnapshots:[snapshot],funding:[]}));
  const early=E.evaluate(E.contextFor(report,68),null,report.options).agreement;
  const boundary=E.evaluate(E.contextFor(report,69),null,report.options).agreement;
  assert.equal(early.volatility.known,false);assert.equal(early.volatility.p90,null);
  assert.equal(boundary.volatility.known,true);
  const a=E.evaluate(E.contextFor(report),null,report.options).agreement;
  const logRet=close.map((v,i)=>i?Math.log(v/close[i-1]):null);
  const rv=t=>{const window=logRet.slice(t-9,t+1),mean=window.reduce((n,v)=>n+v,0)/10;
    return Math.sqrt(window.reduce((n,v)=>n+(v-mean)**2,0)/10);};
  const values=Array.from({length:60},(_,j)=>rv(119-59+j)).sort((x,y)=>x-y);
  near(a.volatility.current,rv(119));near(a.volatility.p90,values[53]);
  assert.equal(a.volatility.high,true);assert.equal(a.volatility.factor,.7);assert.ok(a.raw>0);
  near(a.adjusted,a.raw*.7);near(a.bull,a.adjusted);near(a.flat,1-a.adjusted);assertArithmetic(a);
  const boundaryRv=rv(69),boundaryP90=Array.from({length:60},(_,j)=>rv(10+j)).sort((x,y)=>x-y)[53];
  near(boundary.volatility.current,boundaryRv);near(boundary.volatility.p90,boundaryP90);
});

test('two positive and two negative votes are a no-consensus conflict and always forbid entry',()=>{
  const candles=barsFor(Array.from({length:100},(_,i)=>100+i),75),at=candles.at(-1).time+BS;
  const metrics={obi:-.5,oiChange:0,fgi:80,stablecoinNetFlow:0,btcDominanceChange:0};
  const d=assessment(candles,{minAgreement:0,evidenceSnapshots:[pit(metrics)],funding:[{time:at-1,rate:0,markPrice:candles.at(-1).close}]});
  assert.deepEqual(scores(d),[1,1,-1,0,-1,0]);assertArithmetic(d.agreement);
  assert.equal(d.agreement.bullCount,2);assert.equal(d.agreement.bearCount,2);
  assert.equal(d.agreement.raw,0);assert.equal(d.agreement.state,'conflict');assert.equal(d.agreement.direction,0);
  assert.equal(d.agreement.conflict,true);assert.deepEqual([d.agreement.bull,d.agreement.bear,d.agreement.flat],[0,0,1]);
  assert.equal(d.longSignal,true);assert.equal(d.gates.long.agreement,false);assert.equal(d.gates.short.agreement,false);
  assert.equal(d.canOpen,false);assert.match(d.entryReason,/冲突|无共识/);
});

const PATTERN=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
function periodic(length=800){return Array.from({length},(_,i)=>{
  const close=PATTERN[i%PATTERN.length],open=PATTERN[(i+PATTERN.length-1)%PATTERN.length];
  return {time:START+i*BS,open,close,high:Math.max(open,close)+.1,low:Math.min(open,close)-.1,volume:100,
    takerBuyVolume:close>=open?75:25};});}

test('real replay, closed-session paper entry and frozen account enforce the same agreement floor',()=>{
  const candles=periodic(),o=options({startIndex:0,breakout:2,evidenceMode:'combined',minAgreement:.2,
    evidenceSnapshots:[pit({})],funding:[]}),low=E.run(candles,o);
  const entry=low.decisions.find(d=>d.canOpen);
  assert.ok(entry,'real shadow history and pNet/expectancy gates must eventually produce an executable signal');
  assert.ok(low.fills.length>0);
  for(const fill of low.fills.filter(row=>row.action.startsWith('open'))){
    const snapshot=fill.entryDecision,a=snapshot.agreement,dir=fill.side===1?'bull':'bear';
    assert.ok(a[dir]+1e-12>=.2);assert.equal(snapshot.minAgreement,.2);
    assert.ok(snapshot.pNet>snapshot.minProbability);assert.ok(snapshot.expectancy>0);
    assert.equal(fill.index,fill.signalIndex+1);
  }
  const prefix=E.prepare(candles.slice(0,entry.index+1),o),session={tf:'1h',report:prefix,options:prefix.options};
  const initial=P.create({...o,requireStrategySnapshot:true},entry.time-2*BS);
  const shared=S.decide(session,initial,{closed:candles[entry.index]}).decision;
  assert.ok(shared);assert.equal(shared.canOpen,true);
  assert.deepEqual(shared.agreement,entry.agreement);
  assert.deepEqual(shared,E.evaluate({...E.contextFor(prefix),equity:initial.equity},initial.position,prefix.options));
  const price=candles[entry.index+1].open,quote={symbol:'BTCUSDT',assetId:ASSET,bid:price,ask:price,time:shared.time};
  const opened=P.step(initial,{now:shared.time,quote,decision:shared,fundingComplete:true});
  assert.equal(opened.orders.length,1);assert.deepEqual(opened.orders[0].entryDecision.agreement,shared.agreement);
  assert.equal(P.restore(JSON.stringify(opened)).config.minAgreement,.2);
  const highOpt={...o,minAgreement:1},high=E.run(candles,highOpt);
  assert.equal(high.fills.length,0,'100% floor must reject all imperfect isolated signals');
  const blocked=E.prepare(candles.slice(0,entry.index+1),highOpt),denied=E.evaluate(E.contextFor(blocked),null,blocked.options);
  assert.equal(denied.gates[entry.side===1?'long':'short'].agreement,false);
  const highAccount=P.create({...highOpt,requireStrategySnapshot:true},entry.time-2*BS);
  const noFill=P.step(highAccount,{now:shared.time,quote,decision:denied,fundingComplete:true});
  assert.equal(noFill.orders.length,0);
  const stale=P.step(highAccount,{now:shared.time,quote,decision:shared,fundingComplete:true});
  assert.equal(stale.orders.length,0);assert.match(stale.reason,/固定策略配置不符/);
});

test('unclosed preview shows hypothetical agreement without mutating a prior closed decision',()=>{
  const candles=periodic(110),o=options({breakout:2,startIndex:0,evidenceMode:'technical',funding:[]});
  const prepared=E.prepare(candles.slice(0,109),o),ctx=E.contextFor(prepared);
  const prior=E.evaluate(ctx,null,prepared.options),hypothesis=E.preview(ctx,candles[109],prepared.options);
  const extended=E.prepare(candles,o),closed=E.evaluate(E.contextFor(extended),null,extended.options);
  assert.deepEqual(hypothesis.agreement,closed.agreement);
  assert.equal(hypothesis.minAgreement,.2);
  const next=candles[109],spike={...next,close:next.close+50,high:next.close+51,takerBuyVolume:100};
  const altered=E.preview(ctx,spike,prepared.options);
  assert.notDeepEqual(altered.agreement,hypothesis.agreement);
  assert.deepEqual(E.evaluate(ctx,null,prepared.options).agreement,prior.agreement);
});

test('settlement printed exactly at close or published later cannot rewrite that close agreement or entry',()=>{
  const candles=periodic(),o=options({startIndex:0,breakout:2,minAgreement:.2,evidenceMode:'combined',
    evidenceSnapshots:[pit({oiChange:.1})],funding:[]});
  const report=E.run(candles,o),open=report.decisions.find(d=>d.canOpen&&d.side===1);
  assert.ok(open,'fixture must include a real mature-sample long candidate');
  const at=open.decisionAt,ctx=E.contextFor(report,open.index),earlier={time:at-1,rate:.0001,markPrice:100},
    onClose={time:at,rate:.001,markPrice:100},unpublished={time:at-2,availableAt:at+1,rate:-.001,markPrice:100};
  const publicFunding=[];
  for(let time=candles[0].time-86400+BS/2;time<=at;time+=8*BS){
    publicFunding.push({time,rate:0,markPrice:100});
  }
  const visible=E.evaluate({...ctx,funding:[...publicFunding,earlier]},null,report.options);
  const withBoundary=E.evaluate({...ctx,funding:[...publicFunding,earlier,onClose]},null,report.options);
  const withUnpublished=E.evaluate({...ctx,funding:[...publicFunding,earlier,unpublished,onClose]},null,report.options);
  assert.equal(visible.canOpen,true);assert.equal(visible.agreement.dimensions[3].score,1);
  for(const later of [withBoundary,withUnpublished]){
    assert.deepEqual(later.agreement,visible.agreement,'only prior published settlements may vote');
    assert.deepEqual(later.decisionSnapshot.agreement,visible.decisionSnapshot.agreement);
    assert.equal(later.canOpen,visible.canOpen,'late settlement cannot change the same candle entry decision');
    assert.equal(later.gates.long.agreement,true);
  }
  const noPrior=E.evaluate({...ctx,funding:[]},null,report.options);
  const onlyBoundary=E.evaluate({...ctx,funding:[onClose]},null,report.options);
  assert.deepEqual(onlyBoundary.agreement,noPrior.agreement);
  assert.equal(onlyBoundary.agreement.dimensions[3].status,'missing');
  assert.equal(onlyBoundary.canOpen,noPrior.canOpen);
});

test('terminal bar accounts for its settled funding once and appended history preserves prefix equity',()=>{
  const candles=periodic(),o=options({startIndex:0,breakout:2,minAgreement:0,evidenceMode:'combined',
    evidenceSnapshots:[pit({})],funding:[]});
  const noFunding=E.run(candles,o),at=candles.at(-1).time+BS,rate=.0002,markPrice=110;
  assert.equal(noFunding.current.position,'short','must hold an exposure across the terminal close');
  const funding=[{time:at,rate,markPrice}],withLast=E.run(candles,{...o,funding}),
    extended=E.run(periodic(candles.length+1),{...o,funding});
  const charged=-withLast.current.quantity*markPrice*rate;
  assert.ok(charged<0,'short position receives positive-rate funding');
  near(withLast.stats.totalFunding,charged);near(withLast.stats.netProfit,noFunding.stats.netProfit-charged);
  near(withLast.stats.endingEquity,withLast.equity.at(-1).value);
  near(withLast.stats.openPositionCosts-withLast.stats.totalFunding,noFunding.stats.openPositionCosts);
  assert.deepEqual(withLast.equity,extended.equity.slice(0,withLast.equity.length),
    'appending the next candle cannot retrospectively change a closed-bar equity checkpoint');
  near(extended.stats.totalFunding,charged);
});

test('protective exits remain live even when new entry is blocked by the floor',()=>{
  const prices=[...Array(25).fill(100),130,100,105],candles=barsFor(prices);
  const report=E.prepare(candles,options({startIndex:0,minAgreement:1,atrMultiple:100,evidenceSnapshots:[]}));
  const state={side:1,entryPrice:100,entryTime:START,stop:50,extreme:100};
  const d=E.evaluate(E.contextFor(report),state,report.options);
  assert.equal(d.exit,true);assert.equal(d.canOpen,false);assert.equal(d.pending,'closeLong');
  assert.ok(d.exitReason);assert.equal(d.questions.exit.allowed,true);
});

test('future candles, unpublished PIT and future funding never change earlier closed decisions',()=>{
  const candles=periodic(150),cutoff=105,decisionAt=candles[cutoff-1].time+BS;
  const prior=pit({obi:.4,oiChange:.2,fgi:20,stablecoinNetFlow:1,btcDominanceChange:-.1});
  const later=pit({obi:-.9,oiChange:-.2,fgi:90,stablecoinNetFlow:-1,btcDominanceChange:1},
    {id:'not-yet-public',availableAt:decisionAt+1});
  const common=options({breakout:2,startIndex:80,evidenceSnapshots:[prior,later],
    funding:[{time:decisionAt+1,rate:.5,markPrice:100}]});
  const prefix=E.run(candles.slice(0,cutoff),common);
  const changed=[...candles.slice(0,cutoff),...candles.slice(cutoff).map((b,i)=>({...b,
    close:i?b.close:b.close+10,high:i?b.high:b.high+11,takerBuyVolume:i?b.takerBuyVolume:1}))];
  const full=E.run(changed,common);
  assert.deepEqual(prefix.decisions,full.decisions.slice(0,prefix.decisions.length));
  const d=prefix.current.decision;
  assert.deepEqual(d.agreement,full.decisions.find(row=>row.index===d.index).agreement);
  const withoutFuture=assessment(candles.slice(0,cutoff),{...common,evidenceSnapshots:[prior],funding:[]});
  assert.deepEqual(d.agreement,withoutFuture.agreement);
  const expires=pit(prior.metrics,{id:'just-expired',availableAt:decisionAt-10,expiresAt:decisionAt});
  const expired=assessment(candles.slice(0,cutoff),{...common,evidenceSnapshots:[prior,expires],funding:[]});
  for(const item of expired.agreement.dimensions.filter(row=>['obi','fgi','macro'].includes(row.key))){
    assert.equal(item.status,'missing','expired latest PIT data cannot fall back to an older valid snapshot');
  }
});

const metricValues={obi:.45,oiChange:.09,lsRatio:.6,fgi:20,breadth:.75,btcDominanceChange:-.2,settledRate:.0001,premiumRate:.001};
function observed(asOf,values=metricValues){
  const observedAt=Object.fromEntries(Object.keys(values).map(key=>[key,key==='settledRate'?asOf-1:asOf]));
  return {assetId:ASSET,period:'1h',asOf,...values,observedAt};
}
function liveCase(){
  const bars=barsFor(Array.from({length:100},(_,i)=>100+i),75),report=E.prepare(bars,options({minAgreement:0}));
  const context=E.contextFor(report),at=context.decisionAt,sample=observed(at-1);
  return {bars,report,at,sample,decide:liveMetrics=>E.evaluate({...context,liveMetrics},null,report.options),
    preview:liveMetrics=>E.livePreview(bars,report.options,liveMetrics,at-1)};
}

test('trend-pit-4 shares six live votes between preview and a closed paper decision and archives the observations',()=>{
  const {bars,report,at,sample,decide,preview}=liveCase();
  assert.equal(E.strategyVersion,'trend-pit-4');
  assert.equal(E.defaults.evidenceMode,'technical');
  assert.equal(P.create({assetId:ASSET,period:'1h'},at).config.evidenceMode,'technical');
  const closed=decide(sample),live=preview(sample);
  assert.deepEqual(scores(closed),[1,1,1,1,1,1]);assertArithmetic(live.agreement);
  assert.deepEqual(live.agreement,closed.agreement);
  assert.equal(closed.strategyVersion,'trend-pit-4');assert.equal(closed.decisionSnapshot.strategyVersion,'trend-pit-4');
  assert.deepEqual(closed.decisionSnapshot.liveMetrics,sample);assert.deepEqual(closed.evidenceIds,[]);
  const paper=S.decide({report,options:report.options},{equity:10000},{closed:bars.at(-1),liveMetrics:sample});
  assert.deepEqual(paper.decision.decisionSnapshot,closed.decisionSnapshot);
  sample.obi=-.8;sample.observedAt.obi=1;
  assert.equal(closed.decisionSnapshot.liveMetrics.obi,.45);
  assert.equal(closed.decisionSnapshot.liveMetrics.observedAt.obi,at-1);
});

test('known neutral observations count once and conflict requires ceil(known/3) votes from each side',()=>{
  const {at,decide}=liveCase();
  const cases=[
    // Trend and CVD always contribute +1 each on this fixture.
    [{},2,2/3,false],
    [{obi:-.5},3,1/3,false],
    [{obi:-.5,fgi:80,lsRatio:2},4,0,true],
    [{obi:-.5,fgi:50,lsRatio:1},4,1/4,false],
    [{obi:-.5,fgi:80,lsRatio:2,oiChange:.1,settledRate:.0001},5,1/5,true]
  ];
  for(const [values,known,raw,conflict] of cases){
    const d=decide(observed(at-1,values)),a=d.agreement;
    assertArithmetic(a);assert.equal(a.knownDimensions,known);near(a.raw,raw);assert.equal(a.conflict,conflict);
    if(conflict){assert.equal(a.state,'conflict');assert.equal(d.gates.long.agreement,false);assert.equal(d.gates.short.agreement,false);}
  }
  const {bars,report}=liveCase();
  const cold=E.evaluate(E.contextFor(report,0),null,report.options);
  assert.equal(cold.agreement.knownDimensions,0);assert.equal(cold.agreement.state,'unknown');
  for(const key of ['raw','bull','bear','flat'])assert.equal(cold.agreement[key],null);
  assert.equal(cold.gates.long.agreement,false);assert.equal(cold.gates.short.agreement,false);
  assert.equal(E.livePreview(bars.slice(0,1),report.options,null,bars[0].time+1).agreement.state,'unknown');
});

test('asOf and identity bind every observation to its asset, interval and first available instant',()=>{
  const {sample,at,decide,preview}=liveCase();
  const reference=decide(null);
  const cases=[['future sample',{...sample,asOf:at+1}],['wrong asset',{...sample,assetId:'UM:ETHUSDT'}],['wrong period',{...sample,period:'4h'}]];
  for(const key of ['asOf','assetId','period']){
    const partial={...sample};delete partial[key];
    cases.push(['omitted '+key,partial]);
  }
  for(const [label,invalid] of cases){
    assert.deepEqual(decide(invalid).decisionSnapshot,reference.decisionSnapshot,label);
    assert.equal(preview(invalid).liveMetrics,null,label);
  }
});

test('cached fields retain their exchange timestamps at the 15-second OBI and one-period OI/ratio boundaries',()=>{
  const {at,decide}=liveCase();
  const fields=[['obi','obi',15],['oiChange','leverage',BS],['lsRatio','fgi',BS],['fgi','fgi',2*86400],
    ['breadth','macro',120],['btcDominanceChange','macro',120],['settledRate','leverage',86400]];
  for(const [key,factor,ttl] of fields){
    const sample=observed(at);
    for(const [stamp,status] of [[at-ttl,'known'],[at-ttl-1,'missing'],[at+1,'missing']]){
      sample.observedAt[key]=stamp;
      const d=decide(sample),m=d.decisionSnapshot.liveMetrics;
      assert.equal(d.agreement.dimensions.find(row=>row.key===factor).status,status,key+' at '+stamp);
      assert.equal(Object.hasOwn(m,key),status==='known');
      assert.equal(m.observedAt[key],status==='known'?stamp:undefined);
      assert.equal(m.observedAt[key==='obi'?'fgi':'obi'],at,'other fields keep their original timestamps');
    }
  }
});

test('a field without its own observedAt cannot inherit a fresh sample timestamp',()=>{
  const {at,decide}=liveCase(),sample=observed(at);
  delete sample.observedAt.obi;
  const d=decide(sample);
  assert.equal(d.agreement.dimensions.find(row=>row.key==='obi').status,'missing');
  assert.equal(d.decisionSnapshot.liveMetrics.obi,undefined);
  assert.equal(d.agreement.knownDimensions,5);
});

test('indicative premium can vote in a preview only; later prices and a later sample cannot rewrite a closed decision',()=>{
  const {at,bars,report,decide,preview}=liveCase(),sample=observed(at-1,{oiChange:.2,premiumRate:.001});
  const leverage=d=>d.agreement.dimensions.find(row=>row.key==='leverage');
  assert.equal(leverage(preview(sample)).score,-1);assert.match(leverage(preview(sample)).detail,/预估/);
  assert.equal(leverage(decide(sample)).status,'missing');
  const settled=observed(at-1,{oiChange:.2,settledRate:.0001,premiumRate:.001});
  assert.equal(leverage(preview(settled)).score,1);assert.equal(leverage(decide(settled)).score,1);
  settled.observedAt.settledRate=at;settled.asOf=at;
  assert.equal(leverage(decide(settled)).status,'missing','a settlement printed on this close is unavailable to it');
  const session={report,options:report.options},paper={equity:10000},closed=bars.at(-1);
  const baseline=S.decide(session,paper,{closed}).decision;
  const next={...closed,time:at,close:closed.close+40,high:closed.high+41,takerBuyVolume:100};
  const future=S.decide(session,paper,{closed,bar:next,quote:{bid:1,ask:1000,time:at+5},liveMetrics:observed(at+5)});
  assert.deepEqual(future.decision,baseline);
  assert.equal(future.metrics.preview.close,next.close);
});
