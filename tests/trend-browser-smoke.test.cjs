'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:wait} = require('node:timers/promises');

const project = path.resolve(__dirname,'..');
const boundary = Date.UTC(2025,0,6)/1000;

function ticker24h(symbol,closeTime){
  if(symbol==='BTCUSDT')return {symbol,closeTime,volume:'2',openPrice:'100',lastPrice:'75',quoteVolume:'175',priceChangePercent:'-25'};
  if(symbol==='ETHUSDT')return {symbol,closeTime,volume:'4',openPrice:'25',lastPrice:'87.5',quoteVolume:'225',priceChangePercent:'250'};
  return {symbol,closeTime,volume:'1',openPrice:'12.5',lastPrice:'12.5',quoteVolume:'12.5',priceChangePercent:'0'};
}

// Installed in a fresh Chrome origin before any application code. Every market response,
// timestamp and fill price comes from this fixture, including after a migration reload.
function installMarketFixture(boundary,ticker24h){
  const nativeDate=Date, now=()=>Number(sessionStorage.getItem('fixture-clock')||(boundary-10)*1000);
  window.Date=class extends nativeDate{
    constructor(...args){super(...(args.length?args:[now()]));}
    static now(){return now();}
  };
  window.__requests=[];
  if(!sessionStorage.getItem('fixture-seeded')){
    localStorage.setItem('candledesk-v1:trend-system',JSON.stringify({trPeriod:'1h',trEvidenceMode:'combined'}));
    const old={id:'retained-legacy-pit',assetId:'UM:ETHUSDT',availableAt:boundary-999*3600,
      fundamental:'bear',event:'pause',source:'Offline historical fixture'};
    localStorage.setItem('candledesk-v1:trend-evidence',JSON.stringify({schema:1,imported:[old],manual:[]}));
    sessionStorage.setItem('fixture-seeded','1');
  }
  const pattern=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
  function klines(symbol,tf){
    const step=({'1h':3600,'4h':14400,'1d':86400,'1w':604800})[tf]||3600;
    const anchor=Math.floor(boundary/step)*step;
    return Array.from({length:970},(_,i)=>{
      const offset=i-950,time=(anchor+offset*step)*1000;
      const closeIndex=(offset+7+pattern.length*100)%pattern.length;
      const premium=symbol==='ETHUSDT'?10:0;
      const open=pattern[(closeIndex+pattern.length-1)%pattern.length]+premium,close=pattern[closeIndex]+premium;
      return [time,open,Math.max(open,close)+.1,Math.min(open,close)-.1,close,100,time+step*1000-1,10000,100,close>=open?75:25,0,0];
    });
  }
  const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
  window.fetch=async(input,{signal}={})=>{
    signal?.throwIfAborted();
    const u=new URL(input.url||input,location.href),p=u.searchParams,symbol=p.get('symbol')||'BTCUSDT';
    window.__requests.push(u.href);
    if(u.hostname==='api.coingecko.com')return json([{id:p.get('ids'),market_cap:1e9,last_updated:new nativeDate(now()).toISOString()}]);
    if(u.hostname==='api.alternative.me')return json({data:[{value:'20',timestamp:String(Math.floor(now()/1000)-30)}]});
    if(!['api.binance.com','data-api.binance.vision','fapi.binance.com','dapi.binance.com'].includes(u.hostname))return json({},503);
    const price=klines(symbol,'1h').filter(row=>row[6]<now()).at(-1)[4],name=u.pathname.split('/').at(-1);
    if(name==='exchangeInfo'){
      const bases=['BTC','ETH','SOL',u.hostname==='fapi.binance.com'?'1000PEPE':'PEPE'];
      return json({symbols:bases.map(base=>({symbol:base+'USDT',baseAsset:base,quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}))});
    }
    if(name==='time')return json({serverTime:now()});
    if(name==='klines'){
      const from=Number(p.get('startTime')||0),to=Math.min(Number(p.get('endTime')||Infinity),now());
      return json(klines(symbol,p.get('interval')).filter(r=>r[0]>=from&&r[0]<=to).slice(-Number(p.get('limit')||1000)));
    }
    if(name==='fundingRate'){
      const interval=8*3600000,to=Math.min(Number(p.get('endTime')||now()),now());
      const from=Number(p.get('startTime')||to-3*interval),rows=[];
      for(let time=Math.ceil(from/interval)*interval;time<=to;time+=interval)rows.push({symbol,fundingTime:time,fundingRate:'.0001',markPrice:String(price)});
      return json(rows.slice(-Number(p.get('limit')||1000)));
    }
    if(name==='24hr'){
      const row=s=>ticker24h(s,now());
      return json(p.has('symbol')?row(symbol):JSON.parse(p.get('symbols')||'["BTCUSDT","ETHUSDT"]').map(row));
    }
    if(name==='bookTicker')return json({symbol,bidPrice:price*.99995,askPrice:price*1.00005,time:now()});
    if(name==='depth')return json({bids:[['10','3']],asks:[['11','1']],T:now()});
    if(name==='openInterest')return json({symbol,openInterest:'110',time:now()});
    if(name==='openInterestHist')return json([{symbol,sumOpenInterest:'100',timestamp:Number(p.get('startTime'))}]);
    if(name==='globalLongShortAccountRatio')return json([{symbol,longShortRatio:'.6',timestamp:now()}]);
    if(name==='premiumIndex')return json({symbol,lastFundingRate:'.0001',markPrice:String(price),time:now()});
    return json({},404);
  };
}

async function until(predicate,label,timeout=10000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    try{const result=await predicate();if(result)return result;}
    catch(error){if(!/execution context was destroyed|cannot find context with specified id/i.test(error.message))throw error;}
    await wait(30);
  }
  throw Error('Timed out waiting for '+label);
}

async function stopChrome(proc){
  if(proc?.pid&&proc.exitCode===null&&proc.signalCode===null){
    const exit=once(proc,'exit');proc.kill('SIGTERM');await exit;
  }
}

async function launchChrome(binary,profileRoot){
  const failures=[];
  for(let attempt=1;attempt<=2;attempt++){
    const profile=path.join(profileRoot,'attempt-'+attempt);
    const proc=spawn(binary,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking',
      '--disable-sync','--disable-extensions','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
      '--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','about:blank'],
    {stdio:['ignore','ignore','pipe']});
    let stderr='',spawnError;
    proc.on('error',error=>{spawnError=error;});
    proc.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1500);});
    const active=path.join(profile,'DevToolsActivePort');
    try{
      const port=await until(()=>{
        if(spawnError)throw spawnError;
        if(proc.exitCode!==null||proc.signalCode!==null)throw Error('Chrome exited before DevTools: '+(proc.exitCode??proc.signalCode));
        if(!fs.existsSync(active))return null;
        const n=Number(fs.readFileSync(active,'utf8').split('\n')[0]);return n>0?n:null;
      },'Chrome DevTools',20000);
      return {proc,port};
    }catch(error){
      failures.push(error.message+'\n'+stderr);
      await stopChrome(proc);
    }
  }
  throw Error('Chrome failed to start in two fresh profiles\n'+failures.join('\n'));
}

async function inBrowser(t,run){
  const binary=[process.env.CHROME_BIN,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(p=>p&&fs.existsSync(p));
  assert.ok(binary,'Install Chrome/Chromium or set CHROME_BIN for the offline browser suite');
  const server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
    if(!/^[\w.-]+\.(html|css|js)$/.test(name)){res.writeHead(404).end();return;}
    fs.readFile(path.join(project,name),(error,data)=>{
      if(error){res.writeHead(404).end();return;}
      const type={'.html':'text/html','.css':'text/css','.js':'text/javascript'}[path.extname(name)];
      res.writeHead(200,{'content-type':type+'; charset=utf-8','cache-control':'no-store'}).end(data);
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,profile=fs.mkdtempSync(path.join(os.tmpdir(),'trend-offline-chrome-'));
  let proc,socket,ordinal=0;
  try{
    const launched=await launchChrome(binary,profile),port=launched.port;
    proc=launched.proc;
    const target=await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
    socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,'open');
    const pending=new Map();
    socket.addEventListener('message',event=>{
      const message=JSON.parse(event.data),pair=pending.get(message.id);
      if(pair){pending.delete(message.id);message.error?pair.reject(Error(message.error.message)):pair.resolve(message.result);}
    });
    function send(method,params={}){
      const id=++ordinal;
      return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
    }
    async function evaluate(fn,...args){
      const expression='('+fn.toString()+')(...'+JSON.stringify(args)+')';
      const reply=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
      if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description||reply.exceptionDetails.text);
      return reply.result?.value;
    }
    const waitFor=(fn,label,...args)=>until(()=>evaluate(fn,...args),label);
    const set=values=>evaluate(inputs=>{for(const [id,value] of Object.entries(inputs)){
      const el=document.getElementById(id);el.value=String(value);
      for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
    }},values);
    const click=id=>evaluate(id=>document.getElementById(id).click(),id);
    await send('Page.enable');await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument',{source:`(${installMarketFixture})(${boundary}, ${ticker24h})`});
    await send('Page.navigate',{url:origin+'/'});
    await waitFor(()=>document.readyState==='complete'&&!!window.PaperTrading,'trend modules');
    await click('trendOpen');
    await waitFor(()=>document.querySelector('#trendDialog')?.open,'trend dialog');
    await run({click,evaluate,waitFor,set,send,origin});
  }finally{
    socket?.close();
    await stopChrome(proc);
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:3,retryDelay:80});
  }
}

// Chrome and the isolated bridge tests use the same ticker rows.
module.exports={inBrowser,boundary,ticker24h};
if(require.main===module)test('offline Chrome migrates legacy preferences, backtests, opens and protects a restored paper position',async t=>{
  await inBrowser(t,async({click,evaluate,waitFor,set,send})=>{
    const asset='UM:ETHUSDT';
    const legacyRaw=await evaluate(()=>localStorage.getItem('candledesk-v1:trend-evidence'));
    assert.match(legacyRaw,/retained-legacy-pit/);
    assert.equal(await evaluate(()=>window.TrendSystem.getOptions().evidenceMode),'technical');
    assert.equal(await evaluate(()=>window.TrendSession.config().options.evidenceMode),'technical');
    await set({trAsset:asset,trPeriod:'1h',trCount:700,trMinProbability:60,trMaType:'ema',trFast:2,trSlow:3,trBreakout:2,trATR:4});
    assert.equal(await evaluate(()=>window.TrendSystem.getOptions().minAgreement),.2);
    await waitFor(id=>document.querySelector('#trFormulaViz[data-state=ready][data-asset]')?.dataset.asset===id,'initial preview',asset);
    assert.equal(await evaluate(()=>window.TrendSystem.getReport()),null);
    await click('trRun');
    await waitFor(()=>!!window.TrendSystem.getReport()&&!document.querySelector('#trReport').hidden,'closed backtest');
    const back=await evaluate(()=>{
      const report=window.TrendSystem.getReport();
      return {fills:report.fills.length,rows:document.querySelectorAll('#trTrades tr').length,params:trReportParams.textContent,
        metrics:trMetrics.textContent,options:report.options.evidenceMode,snapshots:report.options.evidenceSnapshots,
        forecast:report.current.decision.decisionSnapshot.liveMetrics,entries:report.fills.filter(f=>f.action.startsWith('open')).map(f=>f.entryDecision)};
    });
    assert.equal(back.options,'technical');assert.deepEqual(back.snapshots,[]);assert.equal(back.forecast,null);
    assert.match(back.params,/60\.0%/);assert.match(back.params,/20\.0%/);
    assert.match(back.metrics,/完整往返交易/);assert.match(back.metrics,/成交次数/);
    assert.ok(back.entries.length&&back.fills>=back.rows&&back.rows>0);
    for(const d of back.entries){assert.equal(d.strategyVersion,'trend-pit-4');assert.deepEqual(d.evidenceIds,[]);assert.ok(d.pNet>.6&&d.expectancy>0&&d.costComplete);}
    await click('trTabPaper');await click('ppStart');
    await waitFor(()=>window.PaperTrading.getAccount()?.mode==='running','new frozen paper account');
    for(let i=0;i<12;i++){
      await evaluate(async ms=>{sessionStorage.setItem('fixture-clock',ms);await window.PaperTrading.refresh();},(boundary+10+i*5)*1000);
      if(await evaluate(()=>window.PaperTrading.getAccount().account.orders.length))break;
      await wait(80);
    }
    const saved=await evaluate(()=>window.PaperTrading.getAccount());
    assert.ok(saved.account.position,'a fresh post-start close must open using the shared engine: '+saved.decisionReason);
    assert.equal(saved.account.orders.length,1);
    const entry=saved.account.orders[0].entryDecision;
    assert.ok(entry.pNet>.6&&entry.expectancy>0);assert.equal(entry.minProbability,.6);assert.equal(entry.minAgreement,.2);
    assert.ok(entry.agreement[entry.side===1?'bull':'bear']+1e-12>=.2);assert.deepEqual(entry.evidenceIds,[]);
    assert.deepEqual(await evaluate(()=>window.TrendSession.get().evidenceSnapshots),[]);
    assert.equal(saved.config.asset.id,asset);assert.equal(saved.scope,'single');assert.equal(saved.activeAsset,true);
    const previous=await evaluate(()=>{
      const old=window.PaperTrading.getAccount();old.strategyVersion='trend-pit-3';old.scope='market';old.activeAsset=false;
      old.config.options.evidenceMode=old.account.config.evidenceMode='combined';old.decisionReason='legacy decision';
      localStorage.setItem('candledesk-v1:paper-trading',JSON.stringify(old));
      return {id:old.id,position:old.account.position,orders:old.account.orders,balance:old.account.balance};
    });
    await send('Page.reload',{ignoreCache:true});
    await waitFor(id=>{const a=window.PaperTrading?.getAccount();
      return document.readyState==='complete'&&a?.id===id&&a.strategyVersion==='trend-pit-4'&&a.mode==='paused'&&a.account.needsResume;
    },'persisted account migration',previous.id);
    await click('trendOpen');await click('trTabPaper');
    const migrated=await evaluate(()=>window.PaperTrading.getAccount());
    assert.notEqual(await evaluate(()=>trAsset.value),asset,'the restored account must retain ETH even when the current form selects another asset');
    assert.equal(migrated.config.asset.id,asset);assert.equal(migrated.account.config.assetId,asset);
    assert.equal(migrated.config.options.evidenceMode,'technical');assert.equal(migrated.account.config.evidenceMode,'technical');
    assert.equal(migrated.scope,'single');assert.equal(migrated.activeAsset,true);assert.equal(migrated.account.needsResume,true);
    assert.equal(migrated.mode,'paused');assert.match(migrated.decisionReason,/迁移|技术/);
    assert.deepEqual(migrated.account.position,previous.position);assert.deepEqual(migrated.account.orders,previous.orders);
    assert.equal(migrated.account.balance,previous.balance);
    const stored=await evaluate(()=>JSON.parse(localStorage.getItem('candledesk-v1:paper-trading')));
    assert.equal(stored.strategyVersion,'trend-pit-4');assert.equal(stored.scope,'single');assert.equal(stored.activeAsset,true);
    assert.equal(stored.config.asset.id,asset);assert.equal(stored.account.config.evidenceMode,'technical');
    assert.equal(await evaluate(()=>localStorage.getItem('candledesk-v1:trend-evidence')),legacyRaw);
    await click('ppClose');
    await waitFor(()=>window.PaperTrading.getAccount().account.position===null,'manual close after migration');
    const ledger=await evaluate(()=>{
      const a=window.PaperTrading.getAccount().account;
      return {orders:a.orders.length,trades:a.trades.length,orderRows:ppOrders.rows.length,tradeRows:ppTrades.rows.length,equity:a.equity,balance:a.balance};
    });
    assert.equal(ledger.orders,2);assert.equal(ledger.trades,1);assert.equal(ledger.orderRows,2);assert.equal(ledger.tradeRows,1);assert.equal(ledger.equity,ledger.balance);
    await click('trTabBacktest');assert.equal(await evaluate(()=>trTabBacktest.getAttribute('aria-selected')),'true');
    t.diagnostic('Synthetic market: '+back.fills+' backtest fills, 2 paper fills, 1 completed roundtrip across account migration.');
  });
});
