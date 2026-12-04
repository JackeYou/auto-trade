'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');

const project=path.resolve(__dirname,'..');
function chromePath(){
  const choices=[process.env.CHROME_BIN,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].filter(Boolean);
  return choices.find(file=>fs.existsSync(file));
}
function wait(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
async function until(predicate,label,timeout=20000){
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){
    try{last=await predicate();if(last)return last;}catch(_){}
    await wait(50);
  }
  throw Error('Timed out waiting for '+label+(last?': '+JSON.stringify(last):''));
}
function response(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','x-test-data-source':'LOCAL SYNTHETIC FIXTURE - NO EXTERNAL MARKET DATA'}});}
function cdp(wsUrl){
  const ws=new WebSocket(wsUrl),pending=new Map();let id=0;
  ws.addEventListener('message',event=>{
    const message=JSON.parse(event.data),waiter=pending.get(message.id);
    if(waiter){pending.delete(message.id);message.error?waiter.reject(Error(message.error.message)):waiter.resolve(message.result);}
  });
  const opened=new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  return {opened,send(method,params={}){const callId=++id;return new Promise((resolve,reject)=>{pending.set(callId,{resolve,reject});ws.send(JSON.stringify({id:callId,method,params}));});},close(){ws.close();}};
}
function injection({nowMs,boundary,bars,assetId}){
  const snapshotStart=bars[0][0]/1000-1;
  return `(()=>{
    const NativeDate=Date;window.__FIXTURE_NOW__=${nowMs};
    class FixtureDate extends NativeDate{constructor(...args){super(...(args.length?args:[window.__FIXTURE_NOW__]));}static now(){return window.__FIXTURE_NOW__;}}
    window.Date=FixtureDate;
    window.__LOCAL_FIXTURE_NOTICE__='OFFLINE CHROME TEST · deterministic synthetic candles and PIT snapshot · no exchange/account connection';
    window.__offlineFixtureBars=${JSON.stringify(bars)};
    window.__offlineFixtureAsset=${JSON.stringify(assetId)};
    window.__offlineFixtureFundingFrom=${snapshotStart-86400};
    window.__offlineFixtureBoundary=${boundary};
    window.__offlineRequestLog=[];
    const step=3600,periodic=8*3600,asset='BTCUSDT',barData=window.__offlineFixtureBars;
    const currentSeconds=()=>window.__FIXTURE_NOW__/1000;
    const latestClosed=()=>{const now=currentSeconds();let row=barData[0];for(const b of barData){if(b[0]/1000+step<=now)row=b;else break;}return row;};
    const fundingRows=()=>{const first=Math.floor((window.__offlineFixtureFundingFrom)/periodic)*periodic;const last=Math.ceil((currentSeconds()+86400)/periodic)*periodic;const rows=[];for(let t=first;t<=last;t+=periodic)rows.push({symbol:asset,fundingTime:t*1000,fundingRate:'0.0001',markPrice:String(Number(latestClosed()[4]))});return rows;};
    const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','x-test-data-source':'LOCAL SYNTHETIC FIXTURE - NO EXTERNAL MARKET DATA'}});
    window.fetch=async(input,init={})=>{
      const raw=typeof input==='string'?input:input?.url||String(input);let u;try{u=new URL(raw,location.href);}catch(_){return json({error:'invalid test URL'},400);}
      window.__offlineRequestLog.push(u.href);
      if(u.origin===location.origin)return json({error:'same-origin fetch not part of fixture'},404);
      if(u.hostname==='api.coingecko.com')return json([{id:'bitcoin',market_cap:1000000000,circulating_supply:19000000,total_supply:20000000,max_supply:21000000,last_updated:new NativeDate(window.__FIXTURE_NOW__).toISOString()}]);
      if(!u.hostname.endsWith('binance.com'))return json({error:'offline fixture blocked '+u.hostname},503);
      const resource=u.pathname.split('/').pop(),now=currentSeconds(),last=latestClosed(),price=Number(last[4]);
      if(resource==='exchangeInfo')return json({symbols:[{symbol:asset,baseAsset:'BTC',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',contractSize:1,onboardDate:barData[0][0],marginAsset:'USDT',filters:[]}]});
      if(resource==='time')return json({serverTime:window.__FIXTURE_NOW__});
      if(resource==='ticker/24hr'||resource==='24hr'){const row={symbol:asset,priceChangePercent:'1.25',quoteVolume:'10000000',volume:'100000',closeTime:window.__FIXTURE_NOW__};return json(u.searchParams.has('symbol')?row:[row]);}
      if(resource==='premiumIndex')return json({symbol:asset,lastFundingRate:'0.0001',markPrice:String(price),time:window.__FIXTURE_NOW__});
      if(resource==='openInterest')return json({symbol:asset,openInterest:'1000'});
      if(resource==='bookTicker')return json({symbol:asset,bidPrice:String(price*.99995),askPrice:String(price*1.00005),time:window.__FIXTURE_NOW__});
      if(resource==='fundingRate'){const from=Number(u.searchParams.get('startTime')||0),to=Number(u.searchParams.get('endTime')||window.__FIXTURE_NOW__);return json(fundingRows().filter(row=>row.fundingTime>=from&&row.fundingTime<=to).slice(0,Number(u.searchParams.get('limit')||1000)));}
      if(resource==='klines'){
        const end=Number(u.searchParams.get('endTime')||Infinity),from=Number(u.searchParams.get('startTime')||0),limit=Number(u.searchParams.get('limit')||1000);
        return json(barData.filter(row=>row[0]<=end&&row[0]>=from).slice(-limit));
      }
      return json({error:'unmapped offline fixture endpoint '+resource},404);
    };
    document.addEventListener('DOMContentLoaded',()=>{const n=document.createElement('aside');n.id='offlineFixtureNotice';n.textContent=window.__LOCAL_FIXTURE_NOTICE__;n.style.cssText='position:sticky;top:0;z-index:99999;background:#8b1e1e;color:white;padding:8px;text-align:center;font:700 13px sans-serif';document.body.prepend(n);},{once:true});
  })();`;
}

test('Chrome offline two-panel UI imports PIT, runs backtest, and records simulated fills',async t=>{
  const binary=chromePath();if(!binary){t.skip('Chrome/Chromium not installed; set CHROME_BIN to run this offline UI check.');return;}
  const barSeconds=3600,boundary=Math.floor(Date.now()/1000/barSeconds)*barSeconds;
  const length=951,phase=(6-((length-2)%29)+29)%29,start=boundary-(length-1)*barSeconds,pattern=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
  const bars=Array.from({length},(_,i)=>{const open=pattern[(i+phase+pattern.length-1)%pattern.length],close=pattern[(i+phase)%pattern.length],time=(start+i*barSeconds)*1000;return[time,String(open),String(Math.max(open,close)+.1),String(Math.min(open,close)-.1),String(close),'100',(time+barSeconds*1000-1), '100000','100',close>=open?'75':'25','0','0'];});
  const initialNow=(boundary-10)*1000,assetId='UM:BTCUSDT';
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'market-desk-chrome-offline-'));
  const profile=path.join(profileRoot,'profile'),snapshotFile=path.join(profileRoot,'local-pit-fixture.json');
  fs.writeFileSync(snapshotFile,JSON.stringify({schema:1,snapshots:[{id:'chrome-offline-pit',assetId,availableAt:start-1,fundamental:'neutral',event:'normal',source:'LOCAL SYNTHETIC CHROME FIXTURE'}]}));
  const server=http.createServer((req,res)=>{
    let file;try{file=path.resolve(project,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));}catch(_){res.writeHead(400);res.end('bad URL');return;}
    if(!file.startsWith(project+path.sep)){res.writeHead(403);res.end('forbidden');return;}
    fs.readFile(file,(error,data)=>{if(error){res.writeHead(404);res.end('not found');return;}const ext=path.extname(file),type={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json','.svg':'image/svg+xml'}[ext]||'application/octet-stream';res.writeHead(200,{'content-type':type,'cache-control':'no-store'});res.end(data);});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address(),profileArg=`--user-data-dir=${profile}`;
  const proc=spawn(binary,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run','--no-default-browser-check','--remote-allow-origins=*','--remote-debugging-port=0',profileArg,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']);
  let stderr='';proc.stderr.on('data',chunk=>{stderr+=chunk.toString();if(stderr.length>12000)stderr=stderr.slice(-12000);});
  let client;
  try{
    const active=path.join(profile,'DevToolsActivePort');
    await until(()=>fs.existsSync(active),'Chrome DevTools endpoint',15000);
    const port=Number(fs.readFileSync(active,'utf8').split('\n')[0]);
    const targetResponse=await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'});
    assert.equal(targetResponse.status,200,'Chrome must expose local DevTools');
    const target=await targetResponse.json();client=cdp(target.webSocketDebuggerUrl);await client.opened;
    await client.send('Page.enable');await client.send('Runtime.enable');await client.send('DOM.enable');
    await client.send('Page.addScriptToEvaluateOnNewDocument',{source:injection({nowMs:initialNow,boundary,bars,assetId})});
    await client.send('Page.navigate',{url:`http://127.0.0.1:${address.port}/index.html`});
    const evaluate=async(expression,awaitPromise=false)=>{
      const out=await client.send('Runtime.evaluate',{expression,awaitPromise,returnByValue:true,userGesture:true});
      if(out.exceptionDetails)throw Error(out.exceptionDetails.text+': '+(out.exceptionDetails.exception?.description||''));
      return out.result?.value;
    };
    await until(()=>evaluate(`document.readyState==='complete'&&!!document.querySelector('#trTabBacktest')`),'application page load');
    assert.match(await evaluate(`document.querySelector('#offlineFixtureNotice')?.textContent||''`),/OFFLINE CHROME TEST/);
    await evaluate(`document.querySelector('#trendOpen').click()`);
    await until(()=>evaluate(`!!document.querySelector('#trendDialog')?.open`),'trend settings dialog');
    await evaluate(`(()=>{const set=(id,value)=>{const e=document.querySelector('#'+id);e.value=String(value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};set('trAsset','${assetId}');set('trPeriod','1h');set('trCount','700');set('trMinProbability','60');set('trEvidenceMode','combined');return document.querySelector('#trAsset').value})()`);
    assert.equal(await evaluate(`document.querySelector('#trMinProbability').value`),'60');
    assert.equal(await evaluate(`document.querySelector('#trMinAgreement').value`),'20');
    assert.equal(await evaluate(`window.TrendSystem.getOptions().minAgreement`),.2);
    assert.match(await evaluate(`document.querySelector('#trAgreementFormulaText').textContent`),/一致度公式：Raw.*\/ 6/);
    assert.equal(await evaluate(`document.querySelectorAll('#trAgreementDimensions .tr-agreement-dimension').length`),6);
    const doc=await client.send('DOM.getDocument');
    const fileNode=await client.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#trPitFile'});
    assert.ok(fileNode.nodeId,'PIT file input exists');
    await client.send('DOM.setFileInputFiles',{files:[snapshotFile],nodeId:fileNode.nodeId});
    await evaluate(`document.querySelector('#trPitFile').dispatchEvent(new Event('change',{bubbles:true}))`);
    try{await until(()=>evaluate(`window.TrendEvidence?.getImportedCount()===1&&document.querySelector('#trPitStatus').textContent.includes('1 条')`),'actual PIT JSON import');}catch(error){const debug=await evaluate(`JSON.stringify({status:document.querySelector('#trPitStatus').textContent,count:window.TrendEvidence?.getImportedCount(),file:document.querySelector('#trPitFile').files?.[0]?.name,raw:localStorage.getItem('candledesk-v1:trend-evidence'),requests:window.__offlineRequestLog.slice(-8)})`);throw Error(error.message+'; browser state='+debug);}
    await evaluate(`document.querySelector('#trRun').click()`);
    try{await until(()=>evaluate(`!document.querySelector('#trReport').hidden&&document.querySelector('#trStatus').textContent.includes('回测完成')`),'backtest result',30000);}catch(error){const debug=await evaluate(`JSON.stringify({status:document.querySelector('#trStatus').textContent,reportHidden:document.querySelector('#trReport').hidden,asset:document.querySelector('#trAsset').value,inputs:window.TrendSystem?.getOptions?.(),requests:window.__offlineRequestLog.slice(-15),errors:document.querySelectorAll('.tr-error').length})`);throw Error(error.message+'; browser state='+debug);}
    const backtest=await evaluate(`JSON.stringify({status:document.querySelector('#trStatus').textContent,params:document.querySelector('#trReportParams').textContent,metrics:document.querySelector('#trMetrics').innerText,fillRows:document.querySelectorAll('#trTrades tr').length,pit:window.TrendEvidence.getImportedCount()})`);
    const bt=JSON.parse(backtest);assert.match(bt.params,/一致度设底 ≥ 20\.0%（非概率）/);assert.match(bt.params,/pNet 硬阈值 > 60\.0%/);assert.match(bt.params,/综合证据/);assert.match(bt.metrics,/完整往返交易/);assert.match(bt.metrics,/成交次数/);assert.ok(bt.fillRows>0,'backtest visibly reports fills');assert.equal(bt.pit,1);
    await evaluate(`document.querySelector('#trTabPaper').click()`);
    await until(()=>evaluate(`!document.querySelector('#trPaperPanel').hidden&&document.querySelector('#trTabPaper').getAttribute('aria-selected')==='true'`),'switch to paper panel');
    await evaluate(`document.querySelector('#ppScope').value='single';document.querySelector('#ppStart').click()`);
    await until(()=>evaluate(`!!window.PaperTrading?.getAccount()`),'start local simulated account',30000);
    assert.equal(await evaluate(`window.PaperTrading.getAccount().config.asset.id`),assetId);
    assert.equal(await evaluate(`window.PaperTrading.getAccount().config.options.minAgreement`),.2);
    assert.match(await evaluate(`document.querySelector('#trFormulaPaperFrozen').textContent`),/一致度设底 20\.0%/);
    for(let attempt=0;attempt<12;attempt++){
      const now=boundary+10+attempt*5;
      await evaluate(`window.__FIXTURE_NOW__=${now*1000};window.PaperTrading.refresh()`,true);
      await wait(80);
      if(await evaluate(`(window.PaperTrading.getAccount()?.account?.orders?.length||0)>0`))break;
    }
    try{await until(()=>evaluate(`(window.PaperTrading.getAccount()?.account?.orders?.length||0)>0`),'first shared-decision paper fill',5000);}catch(error){const debug=await evaluate(`JSON.stringify({session:window.TrendSession.get()&&{asset:window.TrendSession.get().asset?.id,tf:window.TrendSession.get().tf,count:window.TrendSession.get().bars?.length,last:window.TrendSession.get().bars?.at(-1)?.time},account:window.PaperTrading.getAccount()?.account?.orders?.length,msg:document.querySelector('#ppMessage').textContent,requests:window.__offlineRequestLog.slice(-15),now:window.__FIXTURE_NOW__/1000,boundary:${boundary}})`);throw Error(error.message+'; browser state='+debug);}
    const simFill=await evaluate(`(()=>{const a=window.PaperTrading.getAccount().account,o=a.orders[0];return JSON.stringify({orders:a.orders.length,position:a.position?.side,ui:document.querySelector('#ppOrderCount').textContent,source:window.__LOCAL_FIXTURE_NOTICE__,decision:o.entryDecision,fixtureRequests:window.__offlineRequestLog.map(u=>new URL(u).hostname)})})()`);
    const sim=JSON.parse(simFill);assert.ok(sim.orders>0);assert.match(sim.source,/synthetic candles and PIT snapshot/);assert.ok(sim.decision.pNet>.6);assert.equal(sim.decision.minProbability,.6);assert.equal(sim.decision.minAgreement,.2);assert.ok(sim.decision.agreement[sim.decision.side===1?'bull':'bear']+1e-12>=.2);assert.ok(sim.decision.evidenceIds.includes('chrome-offline-pit'));assert.ok(sim.fixtureRequests.every(host=>['api.coingecko.com','fapi.binance.com','api.binance.com','dapi.binance.com','data-api.binance.vision'].includes(host)),'all fetch-based provider requests were intercepted by the local fixture.');
    await evaluate(`document.querySelector('#ppClose').click()`);
    await until(()=>evaluate(`window.PaperTrading.getAccount().account.orders.length>=2&&window.PaperTrading.getAccount().account.position===null`),'simulated close and persisted ledger');
    const finalLedger=JSON.parse(await evaluate(`JSON.stringify({orders:window.PaperTrading.getAccount().account.orders.length,trades:window.PaperTrading.getAccount().account.trades.length,orderRows:document.querySelectorAll('#ppOrders tr').length,tradeRows:document.querySelectorAll('#ppTrades tr').length})`));
    assert.equal(finalLedger.orders,2);assert.equal(finalLedger.trades,1);assert.ok(finalLedger.orderRows>=2);assert.ok(finalLedger.tradeRows>=1);
    await evaluate(`document.querySelector('#trTabBacktest').click()`);
    assert.equal(await evaluate(`document.querySelector('#trTabBacktest').getAttribute('aria-selected')`),'true');
    t.diagnostic(`Offline fixture verified: backtest ${bt.status}; paper ${finalLedger.orders} fills / ${finalLedger.trades} completed roundtrip.`);
  }catch(error){
    if(stderr)error.message+='\nChrome stderr tail:\n'+stderr;
    throw error;
  }finally{
    client?.close();
    if(proc.exitCode===null){const exited=once(proc,'exit');proc.kill('SIGTERM');await Promise.race([exited,wait(5000)]);}
    await new Promise(resolve=>server.close(resolve));
    // The profile path was freshly created by mkdtemp under the system temp directory.
    const verified=fs.realpathSync(profileRoot),temp=fs.realpathSync(os.tmpdir());
    if(verified.startsWith(temp+path.sep)&&path.basename(verified).startsWith('market-desk-chrome-offline-')){
      try{fs.rmSync(verified,{recursive:true,force:true});}catch(error){if(error.code!=='ENOTEMPTY')throw error;}
    }
  }
});
