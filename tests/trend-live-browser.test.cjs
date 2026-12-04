'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {inBrowser}=require('./trend-browser-smoke.test.cjs');

// A real iframe keeps the preview's clock and transport independent from the page
// and Chrome. The transport can deliberately deliver a result after cancellation.
function mountControlledPreview(source){
  const frame=document.createElement('iframe');document.body.append(frame);
  const win=frame.contentWindow,doc=win.document,E=window.TrendEngine;
  doc.body.innerHTML='<dialog open><div id="view"></div></dialog>';
  const dialog=doc.querySelector('dialog'),container=doc.querySelector('#view'),timers=new Map(),calls=[];
  let ms=Date.UTC(2025,0,6),timerId=0,hidden=false;
  win.Date=class extends Date{static now(){return ms;}};
  Object.defineProperty(doc,'hidden',{get:()=>hidden});
  win.setTimeout=(fn,delay)=>{const id=++timerId;timers.set(id,{fn,due:ms+delay});return id;};
  win.clearTimeout=id=>timers.delete(id);
  win.setInterval=()=>{throw Error('Preview must schedule the next sample after settlement');};
  win.TrendEngine=E;
  win.TrendBridge={liveFactors(asset,tf,formula,signal){
    const previousAborted=calls.at(-1)?.signal.aborted??null;
    return new Promise((resolve,reject)=>calls.push({asset,tf,formula,signal,previousAborted,resolve,reject}));
  }};
  const script=doc.createElement('script');script.textContent=source;doc.body.append(script);
  win.TrendLive.mount(container);
  const flush=()=>new Promise(resolve=>window.setTimeout(resolve,0));
  async function advance(delta){
    const target=ms+delta;
    for(;;){
      const next=[...timers].sort((a,b)=>a[1].due-b[1].due)[0];
      if(!next||next[1].due>target)break;
      ms=next[1].due;timers.delete(next[0]);next[1].fn();await flush();
    }
    ms=target;await flush();
  }
  async function settle(index,{obi=.5,btcDominanceChange=-25}={}){
    const {asset,tf,formula,resolve}=calls[index],at=ms/1000;
    const step={'1h':3600,'4h':14400}[tf],start=Math.floor(at/step)*step;
    const bars=Array.from({length:70},(_,i)=>({time:start-(69-i)*step,open:100+i,close:101+i,high:102+i,low:99+i,volume:100,takerBuyVolume:75}));
    const config={assetId:asset.id,period:tf,barSeconds:step,...formula};
    const sample={assetId:asset.id,period:tf,asOf:at,obi,breadth:.1,btcDominanceChange,
      observedAt:{obi:at,breadth:at,btcDominanceChange:at}};
    const data=E.livePreview(bars,config,sample,at);
    // A distinctive engine-returned vote makes independent UI scoring observable.
    const dimensions=data.agreement.dimensions.map(d=>d.key==='obi'?{...d,score:-1,detail:'fixture engine vote'}:d);
    resolve({...data,agreement:{...data.agreement,dimensions}});
    await flush();
  }
  const methods={
    update:(id,tf='1h',formula={})=>win.TrendLive.update({asset:{id},tf,formula}),
    advance,settle,
    async reject(index,status,delay){calls[index].reject(Object.assign(Error('HTTP '+status),{retryAt:ms+delay}));await flush();},
    async hide(value){hidden=value;doc.dispatchEvent(new win.Event('visibilitychange'));await flush();},
    async open(value){if(value)dialog.show();else dialog.close();await flush();},
    destroy:()=>win.TrendLive.destroy()
  };
  window.__previewStep=async(method,...args)=>{
    await methods[method](...args);
    return {state:container.dataset.state,asset:container.dataset.asset,at:container.dataset.asOf,period:container.dataset.period,
      calls:calls.length,aborted:calls.map(c=>c.signal.aborted),previousAborted:calls.at(-1)?.previousAborted,
      timers:timers.size,notice:container.querySelector('[role=status]')?.textContent,
      cards:[...container.querySelectorAll('[data-factor]')].map(c=>({factor:c.dataset.factor,score:c.dataset.score,text:c.textContent,
        value:c.querySelector('.tr-live-value')?.textContent,delta:c.querySelector('.tr-live-delta')?.textContent??null}))};
  };
}

async function controlledSteps(evaluate){
  await evaluate(mountControlledPreview,fs.readFileSync(path.join(__dirname,'../trend-live.js'),'utf8'));
  return (method,...args)=>evaluate((name,input)=>window.__previewStep(name,...input),method,args);
}

test('Chrome renders six numeric factors on the first basket and shows adjacent rises, falls and ties',async t=>{
  await inBrowser(t,async({evaluate,waitFor})=>{
    const first=await waitFor(()=>{
      const view=document.querySelector('#trFormulaViz[data-state=ready]');
      if(!view)return null;
      const cards=[...view.querySelectorAll('[data-factor]')].map(c=>({key:c.dataset.factor,status:c.dataset.status,
        value:c.querySelector('.tr-live-value')?.textContent,delta:c.querySelector('.tr-live-delta')?.textContent??null}));
      const baskets=window.__requests.map(raw=>new URL(raw)).filter(u=>u.pathname.endsWith('/ticker/24hr')&&
        JSON.parse(u.searchParams.get('symbols')||'[]').length===10);
      return {cards,baskets:baskets.length,macroDetail:view.querySelector('[data-factor="macro"] .tr-live-detail')?.textContent};
    },'first ready market preview');
    assert.equal(first.baskets,1);
    assert.equal(first.cards.length,6);
    // Of the last 20 fixture bars, 13 close up and 7 down. Each contributes +50 or -50 to CVD.
    assert.deepEqual(Object.fromEntries(first.cards.map(c=>[c.key,c.value])),{
      trend:'65%',cvd:'300',obi:'50%',leverage:'10%',fgi:'0.6',macro:'-25 个百分点'
    });
    for(const card of first.cards){
      assert.equal(card.status,'known',card.key);
      assert.equal(card.delta,null,card.key);
    }
    assert.match(first.macroDetail,/成交额涨跌广度 10%/);
    assert.match(first.macroDetail,/BTC 现价折算占比 25%/);

    const step=await controlledSteps(evaluate);
    await step('update','UM:BTCUSDT');
    const samples=[
      [.5,-25,'50%',null,null],
      [.75,-15,'75%','↑ 25 个百分点','↑ 10 个百分点'],
      [.625,-20,'62.5%','↓ 12.5 个百分点','↓ 5 个百分点'],
      [.625,-20,'62.5%','→ 持平','→ 持平']
    ];
    for(const [i,[obi,btcDominanceChange,obiText,obiDelta,macroDelta]] of samples.entries()){
      if(i)await step('advance',5000);
      const snapshot=await step('settle',i,{obi,btcDominanceChange});
      const depth=snapshot.cards.find(c=>c.factor==='obi'),macro=snapshot.cards.find(c=>c.factor==='macro');
      assert.deepEqual([depth.value,depth.delta],[obiText,obiDelta]);
      assert.deepEqual([macro.value,macro.delta],[btcDominanceChange+' 个百分点',macroDelta]);
    }
  });
});

test('Chrome polls serially, retains votes on rate limits, aborts before switching and pauses on hide, close and teardown',async t=>{
  await inBrowser(t,async({evaluate})=>{
    const step=await controlledSteps(evaluate);
    const btc='UM:BTCUSDT',eth='UM:ETHUSDT';
    assert.equal((await step('update',btc)).calls,1);
    assert.equal((await step('update',btc)).calls,1,'identical configuration keeps the subscription');
    let s=await step('advance',20000);
    assert.equal(s.calls,1);assert.equal(s.timers,0,'no pulse scheduled while the request is unresolved');
    const first=await step('settle',0);
    assert.equal(first.state,'ready');assert.equal(first.timers,1);assert.equal(first.cards.length,6);
    const obi=first.cards.find(c=>c.factor==='obi');
    assert.equal(obi.score,'-1');assert.match(obi.text,/fixture engine vote/);assert.match(obi.text,/−1/);
    assert.equal((await step('advance',4999)).calls,1);assert.equal((await step('advance',1)).calls,2);
    for(const [index,status,delay] of [[1,429,15000],[2,418,21000]]){
      s=await step('reject',index,status,delay);assert.equal(s.state,'delayed');assert.match(s.notice,/数据延迟/);
      assert.equal(s.at,first.at);assert.deepEqual(s.cards,first.cards);
      assert.equal((await step('advance',delay-1)).calls,index+1);assert.equal((await step('advance',1)).calls,index+2);
    }
    const recovered=await step('settle',3,{obi:.6});
    assert.equal(recovered.state,'ready');assert.ok(+recovered.at>+first.at);
    assert.equal(recovered.cards.find(c=>c.factor==='obi').delta,'↑ 10 个百分点');
    await step('advance',5000);
    const switched=await step('update',eth);
    assert.equal(switched.calls,6);assert.equal(switched.previousAborted,true);assert.equal(switched.state,'loading');
    const ethReady=await step('settle',5);
    const late=await step('settle',4);assert.equal(late.asset,eth);assert.equal(late.at,ethReady.at);assert.deepEqual(late.cards,ethReady.cards);
    await step('advance',5000);const changed=await step('update',eth,'4h',{fast:3,slow:5});
    assert.equal(changed.calls,8);assert.equal(changed.previousAborted,true);assert.equal(changed.period,'4h');
    assert.equal((await step('settle',6)).state,'loading','late old period cannot render before the new result');
    const edited=await step('update',eth,'4h',{fast:4,slow:7});
    assert.equal(edited.calls,9);assert.equal(edited.previousAborted,true);
    assert.equal((await step('settle',7)).state,'loading','same asset and period still require the current formula key');
    const hidden=await step('hide',true);assert.equal(hidden.aborted.at(-1),true);assert.equal(hidden.timers,0);
    assert.equal((await step('settle',8)).state,'loading');assert.equal((await step('advance',60000)).calls,9);
    assert.equal((await step('hide',false)).calls,10);
    const closed=await step('open',false);assert.equal(closed.aborted.at(-1),true);
    assert.equal((await step('settle',9)).state,'loading');assert.equal((await step('advance',60000)).calls,10);
    assert.equal((await step('open',true)).calls,11);
    await step('settle',10);
    const stopped=await step('destroy');assert.equal(stopped.timers,0);assert.equal(stopped.aborted.at(-1),true);
    assert.equal((await step('advance',60000)).calls,11);
  });
});
