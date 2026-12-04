'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');

const preview='http://127.0.0.1:8765/';
function chromePath(){
  const choices=[process.env.CHROME_BIN,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].filter(Boolean);
  return choices.find(file=>fs.existsSync(file));
}
function wait(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
async function until(predicate,label,timeout=20000){
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{last=await predicate();if(last)return last;}catch(_){}await wait(40);}
  throw Error('Timed out waiting for '+label+(last?': '+JSON.stringify(last):''));
}
function cdp(wsUrl){
  const ws=new WebSocket(wsUrl),pending=new Map();let id=0;
  ws.addEventListener('message',event=>{const message=JSON.parse(event.data),waiter=pending.get(message.id);if(waiter){pending.delete(message.id);message.error?waiter.reject(Error(message.error.message)):waiter.resolve(message.result);}});
  const opened=new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  return {opened,send(method,params={}){const callId=++id;return new Promise((resolve,reject)=>{pending.set(callId,{resolve,reject});ws.send(JSON.stringify({id:callId,method,params}));});},close(){ws.close();}};
}
function offlineInjection({nowMs,boundary,bars,assetId}){
  const fundingFrom=bars[0][0]/1000-86400;
  return `(()=>{
    const NativeDate=Date;window.__FIXTURE_NOW__=${nowMs};
    class FixtureDate extends NativeDate{constructor(...args){super(...(args.length?args:[window.__FIXTURE_NOW__]));}static now(){return window.__FIXTURE_NOW__;}}
    window.Date=FixtureDate;window.__LOCAL_FIXTURE_NOTICE__='OFFLINE CHROME FORMULA TEST · deterministic synthetic candles and PIT JSON · no exchange/account connection';
    window.__offlineFixtureBars=${JSON.stringify(bars)};window.__offlineFixtureAsset=${JSON.stringify(assetId)};window.__offlineFixtureFundingFrom=${fundingFrom};window.__offlineFixtureBoundary=${boundary};window.__offlineRequestLog=[];
    const step=3600,periodic=8*3600,asset='BTCUSDT',data=window.__offlineFixtureBars;
    const now=()=>window.__FIXTURE_NOW__/1000;
    const latestClosed=()=>{let row=data[0];for(const bar of data){if(bar[0]/1000+step<=now())row=bar;else break;}return row;};
    const funding=()=>{const first=Math.floor(window.__offlineFixtureFundingFrom/periodic)*periodic,last=Math.ceil((now()+86400)/periodic)*periodic,rows=[];for(let t=first;t<=last;t+=periodic)rows.push({symbol:asset,fundingTime:t*1000,fundingRate:'0.0001',markPrice:String(Number(latestClosed()[4]))});return rows;};
    const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json','x-test-data-source':'LOCAL SYNTHETIC FIXTURE - NO EXTERNAL MARKET DATA'}});
    window.fetch=async(input)=>{const raw=typeof input==='string'?input:input?.url||String(input);let u;try{u=new URL(raw,location.href);}catch(_){return json({error:'invalid fixture URL'},400);}window.__offlineRequestLog.push(u.href);if(u.origin===location.origin)return json({error:'same-origin fetch is not a market fixture'},404);if(u.hostname==='api.coingecko.com')return json([{id:'bitcoin',market_cap:1000000000,circulating_supply:19000000,total_supply:20000000,max_supply:21000000,last_updated:new NativeDate(window.__FIXTURE_NOW__).toISOString()}]);if(!u.hostname.endsWith('binance.com'))return json({error:'offline fixture blocked '+u.hostname},503);
      const resource=u.pathname.split('/').pop(),price=Number(latestClosed()[4]);
      if(resource==='exchangeInfo')return json({symbols:[{symbol:asset,baseAsset:'BTC',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',contractSize:1,onboardDate:data[0][0],marginAsset:'USDT',filters:[]}]});
      if(resource==='time')return json({serverTime:window.__FIXTURE_NOW__});
      if(resource==='ticker/24hr'||resource==='24hr'){const row={symbol:asset,priceChangePercent:'1.25',quoteVolume:'10000000',volume:'100000',closeTime:window.__FIXTURE_NOW__};return json(u.searchParams.has('symbol')?row:[row]);}
      if(resource==='premiumIndex')return json({symbol:asset,lastFundingRate:'0.0001',markPrice:String(price),time:window.__FIXTURE_NOW__});
      if(resource==='openInterest')return json({symbol:asset,openInterest:'1000'});
      if(resource==='bookTicker')return json({symbol:asset,bidPrice:String(price*.99995),askPrice:String(price*1.00005),time:window.__FIXTURE_NOW__});
      if(resource==='fundingRate'){const from=Number(u.searchParams.get('startTime')||0),to=Number(u.searchParams.get('endTime')||window.__FIXTURE_NOW__);return json(funding().filter(row=>row.fundingTime>=from&&row.fundingTime<=to).slice(0,Number(u.searchParams.get('limit')||1000)));}
      if(resource==='klines'){const end=Number(u.searchParams.get('endTime')||Infinity),from=Number(u.searchParams.get('startTime')||0),limit=Number(u.searchParams.get('limit')||1000);return json(data.filter(row=>row[0]<=end&&row[0]>=from).slice(-limit));}
      return json({error:'unmapped fixture '+resource},404);
    };
    document.addEventListener('DOMContentLoaded',()=>{const badge=document.createElement('aside');badge.id='formulaOfflineNotice';badge.textContent=window.__LOCAL_FIXTURE_NOTICE__;badge.style.cssText='position:sticky;top:0;z-index:99999;background:#8b1e1e;color:white;padding:8px;text-align:center;font:700 12px sans-serif';document.body.prepend(badge);},{once:true});
  })();`;
}
function makeBars(boundary){
  const seconds=3600,length=951,phase=(6-((length-2)%29)+29)%29,start=boundary-(length-1)*seconds;
  const pattern=[100,102,105,108,111,114,117,120,123,126,129,125,121,117,113,109,105,101,97,93,89,85,81,84,87,90,93,96,98];
  return Array.from({length},(_,i)=>{const open=pattern[(i+phase+pattern.length-1)%pattern.length],close=pattern[(i+phase)%pattern.length],time=(start+i*seconds)*1000;return[time,String(open),String(Math.max(open,close)+.1),String(Math.min(open,close)-.1),String(close),'100',(time+seconds*1000-1),'100000','100',close>=open?'75':'25','0','0'];});
}
function hash12(buffer){return crypto.createHash('sha256').update(buffer).digest('hex').slice(0,12);}

 test('real Chrome verifies formula editing, same-engine values, frozen accounts and mobile layout on preview',async t=>{
  const binary=chromePath();if(!binary){t.skip('Chrome/Chromium not installed; set CHROME_BIN to run this test.');return;}
  const profileRoot=fs.mkdtempSync(path.join(os.tmpdir(),'market-desk-formula-chrome-'));
  const profile=path.join(profileRoot,'profile'),snapshotFile=path.join(profileRoot,'pit-snapshot.json');
  const screenshotRoot=fs.mkdtempSync(path.join(os.tmpdir(),'market-desk-formula-screenshots-'));
  const boundary=Math.floor(Date.now()/3600000)*3600,barSeconds=3600,bars=makeBars(boundary),assetId='UM:BTCUSDT',initialNow=(boundary+10)*1000;
  let proc,client,stderr='';
  try{
    const previewResponse=await fetch(preview);assert.equal(previewResponse.status,200,'the existing local preview must already be running; this test will not start a server');
    const index=await previewResponse.text();
    const indexed=['trend-system.css','trend-engine.js','trend-bridge.js','trend-system.js','paper-engine.js','trend-session.js','paper-trading.js','trend-scanner.js','trend-market.js'];
    for(const file of indexed){const want=hash12(fs.readFileSync(path.resolve(__dirname,'..',file)));assert.match(index,new RegExp(`${file.replace('.','\\.')}\\?v=${want}`),`preview index contains current SHA cache bust for ${file}`);const response=await fetch(new URL(`./${file}?v=${want}`,preview));assert.equal(response.status,200,`preview serves ${file}`);assert.equal(hash12(Buffer.from(await response.arrayBuffer())),want,`preview serves the indexed SHA-256 content for ${file}`);}
    const start=bars[0][0]/1000-1;
    fs.writeFileSync(snapshotFile,JSON.stringify({schema:1,snapshots:[{id:'formula-browser-pit',assetId,availableAt:start,fundamental:'neutral',event:'normal',source:'LOCAL SYNTHETIC CHROME FORMULA FIXTURE'}]}));
    proc=spawn(binary,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run','--no-default-browser-check','--remote-allow-origins=*','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']);
    proc.stderr.on('data',chunk=>{stderr+=chunk.toString();if(stderr.length>10000)stderr=stderr.slice(-10000);});
    const active=path.join(profile,'DevToolsActivePort');await until(()=>fs.existsSync(active),'Chrome DevTools endpoint',15000);
    const port=Number(fs.readFileSync(active,'utf8').split('\n')[0]);const targets=await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'});assert.equal(targets.status,200);const target=await targets.json();
    client=cdp(target.webSocketDebuggerUrl);await client.opened;await client.send('Page.enable');await client.send('Runtime.enable');await client.send('DOM.enable');
    await client.send('Page.addScriptToEvaluateOnNewDocument',{source:offlineInjection({nowMs:initialNow,boundary,bars,assetId})});await client.send('Page.navigate',{url:preview});
    const evaluate=async(expression,awaitPromise=false)=>{const out=await client.send('Runtime.evaluate',{expression,awaitPromise,returnByValue:true,userGesture:true});if(out.exceptionDetails)throw Error(out.exceptionDetails.text+': '+(out.exceptionDetails.exception?.description||''));return out.result?.value;};
    await until(()=>evaluate(`document.readyState==='complete'&&!!document.querySelector('#trendOpen')&&!!window.TrendEngine`),'updated application page on 127.0.0.1:8765');
    assert.match(await evaluate(`document.querySelector('#formulaOfflineNotice')?.textContent||''`),/OFFLINE CHROME FORMULA TEST/);
    await evaluate(`document.querySelector('#trendOpen').click()`);await until(()=>evaluate(`!!document.querySelector('#trendDialog')?.open`),'trend dialog');
    await evaluate(`(()=>{const set=(id,value)=>{const e=document.querySelector('#'+id);e.value=String(value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};set('trAsset','${assetId}');set('trPeriod','1h');set('trCount','700');set('trMinProbability','60');set('trEvidenceMode','combined');return true})()`);
    await until(()=>evaluate(`window.TrendSystem.getOptions().maType==='ema'&&document.querySelector('#trRun').disabled===false`),'default editor settings and available backtest');
    assert.equal(await evaluate(`document.querySelectorAll('.tr-tabs [role=tab]').length`),2,'formula panel does not add a third top-level tab');
    assert.equal(await evaluate(`document.querySelector('#trFormulaPanel').hidden`),false);
    assert.equal(await evaluate(`window.TrendSystem.getOptions().minAgreement`),.2);
    assert.equal(await evaluate(`document.querySelector('#trMinAgreement').value`),'20');
    assert.match(await evaluate(`document.querySelector('#trAgreementFormulaText').textContent`),/Raw = [^\n]*\/ 6.*信号一致度 ≠ 涨跌\/获利概率/);
    for(const id of ['trAgreementBull','trAgreementBear','trAgreementFlat','trAgreementRegime'])assert.match(await evaluate(`document.querySelector('#${id}').textContent`),/未知 \/ 待计算/);
    assert.equal(await evaluate(`document.querySelectorAll('#trAgreementDimensions .tr-agreement-dimension').length`),6);
    assert.equal(await evaluate(`document.querySelectorAll('#trFormulaPanel details').length`),0);
    assert.match(await evaluate(`document.querySelector('#trFormulaLongEquation').textContent`),/EMA20 > EMA50/);
    assert.match(await evaluate(`document.querySelector('#trFormulaShortEquation').textContent`),/EMA20 < EMA50/);
    assert.match(await evaluate(`document.querySelector('#trFormulaDecisionReason').textContent`),/待计算|尚未运行/);
    assert.equal(await evaluate(`document.querySelectorAll('#trFormulaPanel .tr-formula-pass').length`),0,'unrun formula cannot claim any green passes');
    const pitEmpty=await evaluate(`window.TrendEvidence.getImportedCount()===0`);assert.equal(pitEmpty,true);
    await evaluate(`document.querySelector('#trRun').click()`);
    await until(()=>evaluate(`!document.querySelector('#trReport').hidden&&document.querySelector('#trStatus').textContent.includes('回测完成')`),'no-evidence backtest',30000);
    const noEvidence=JSON.parse(await evaluate(`(()=>{const d=window.TrendSystem.getReport().current.decision;const row=[...document.querySelectorAll('#trFormulaLongChecks .tr-formula-check')].find(e=>e.querySelector('.tr-formula-check-name').textContent==='综合时点证据');const sample=[...document.querySelectorAll('#trFormulaLongChecks .tr-formula-check')].find(e=>e.querySelector('.tr-formula-check-name').textContent==='成熟同组样本');return JSON.stringify({formula:d.formula,evidence:d.gates.long.evidence,evidenceText:row.querySelector('.tr-formula-check-state').textContent,sampleText:sample.querySelector('.tr-formula-check-state').textContent,pNetText:[...document.querySelectorAll('#trFormulaLongChecks .tr-formula-check')].find(e=>e.querySelector('.tr-formula-check-name').textContent.includes('pNet')).querySelector('.tr-formula-check-state').textContent})})()`));
    assert.equal(noEvidence.evidence,false,'combined mode blocks missing PIT evidence');assert.equal(noEvidence.evidenceText,'未通过');assert.equal(noEvidence.sampleText,'未知 / 待计算');assert.equal(noEvidence.pNetText,'未知 / 待计算');assert.ok(Number.isFinite(noEvidence.formula.fastValue));
    const offlineAgreement=JSON.parse(await evaluate(`(()=>{const a=window.TrendSystem.getReport().current.decision.agreement;return JSON.stringify({a,bull:document.querySelector('#trAgreementBull').textContent,bear:document.querySelector('#trAgreementBear').textContent,flat:document.querySelector('#trAgreementFlat').textContent,dim:document.querySelectorAll('#trAgreementDimensions .tr-agreement-dimension').length})})()`));
    assert.equal(offlineAgreement.a.totalDimensions,6);assert.equal(offlineAgreement.dim,6);
    assert.ok(Math.abs(offlineAgreement.a.bull+offlineAgreement.a.bear+offlineAgreement.a.flat-1)<1e-12);
    assert.match(offlineAgreement.bull,/\d+\.\d%/);assert.match(offlineAgreement.flat,/\d+\.\d%/);
    const doc=await client.send('DOM.getDocument'),fileNode=await client.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#trPitFile'});assert.ok(fileNode.nodeId);
    await client.send('DOM.setFileInputFiles',{files:[snapshotFile],nodeId:fileNode.nodeId});await evaluate(`document.querySelector('#trPitFile').dispatchEvent(new Event('change',{bubbles:true}))`);
    await until(()=>evaluate(`window.TrendEvidence.getImportedCount()===1&&document.querySelector('#trPitStatus').textContent.includes('1 条')`),'import actual synthetic PIT JSON');
    const setFormula=async(settings)=>evaluate(`(()=>{const values=${JSON.stringify(settings)};for(const [key,value] of Object.entries(values)){const e=document.querySelector('#'+key);e.value=String(value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}return JSON.stringify(window.TrendSystem.getOptions())})()`);
    const changedOptions=JSON.parse(await setFormula({trMaType:'sma',trTriggerType:'roc',trFast:3,trSlow:7,trBreakout:5,trMinAgreement:25}));
    assert.deepEqual({maType:changedOptions.maType,triggerType:changedOptions.triggerType,fast:changedOptions.fast,slow:changedOptions.slow,breakout:changedOptions.breakout,minAgreement:changedOptions.minAgreement},{maType:'sma',triggerType:'roc',fast:3,slow:7,breakout:5,minAgreement:.25});
    assert.equal(await evaluate(`document.querySelector('#trReport').hidden`),true,'editing after a result immediately hides stale report');
    assert.match(await evaluate(`document.querySelector('#trFormulaDecisionReason').textContent`),/尚未运行|待计算/);
    await evaluate(`document.querySelector('#trRun').click()`);await until(()=>evaluate(`!document.querySelector('#trReport').hidden&&document.querySelector('#trStatus').textContent.includes('回测完成')`),'SMA/ROC backtest result',30000);
    const calc=JSON.parse(await evaluate(`(()=>{const r=window.TrendSystem.getReport(),d=r.current.decision,f=d.formula,bars=r.bars.slice(-8),longEq=document.querySelector('#trFormulaLongEquation').textContent,shortEq=document.querySelector('#trFormulaShortEquation').textContent,checks=[...document.querySelectorAll('#trFormulaLongChecks .tr-formula-check')].map(x=>[x.querySelector('.tr-formula-check-name').textContent,x.querySelector('.tr-formula-check-state').textContent]);return JSON.stringify({options:{maType:r.options.maType,triggerType:r.options.triggerType,fast:r.options.fast,slow:r.options.slow,breakout:r.options.breakout},formula:f,close:bars.at(-1).close,fastExpected:(bars.at(-1).close+bars.at(-2).close+bars.at(-3).close)/3,slowExpected:bars.slice(-7).reduce((s,b)=>s+b.close,0)/7,rocExpected:bars.at(-1).close/bars.at(-6).close-1,longEq,shortEq,checks,configHash:d.configHash,decisionAt:d.decisionAt})})()`));
    assert.deepEqual(calc.options,{maType:'sma',triggerType:'roc',fast:3,slow:7,breakout:5});assert.equal(calc.formula.maType,'sma');assert.equal(calc.formula.triggerType,'roc');assert.equal(calc.formula.minAgreement,.25);
    assert.ok(Math.abs(calc.formula.fastValue-calc.fastExpected)<1e-10,'SMA fast value equals hand calculation over the last 3 closed bars');assert.ok(Math.abs(calc.formula.slowValue-calc.slowExpected)<1e-10,'SMA slow value equals hand calculation over the last 7 closed bars');assert.ok(Math.abs(calc.formula.roc-calc.rocExpected)<1e-12,'ROC is the raw ratio (not percent-scaled in engine)');
    assert.match(calc.longEq,/SMA3 > SMA7/);assert.match(calc.longEq,/ROC\(5\) > 0%/);assert.match(calc.longEq,/看涨一致度 ≥ 25\.0%/);assert.match(calc.shortEq,/SMA3 < SMA7/);assert.match(calc.shortEq,/ROC\(5\) < 0%/);assert.match(calc.shortEq,/看跌一致度 ≥ 25\.0%/);
    assert.match(calc.longEq,new RegExp(calc.formula.roc>0?'ROC\\(5\\) > 0%（当前 \\+?'+(calc.formula.roc*100).toFixed(2)+'%）':'ROC\\(5\\) > 0%（当前 '));
    const evidenceRow=calc.checks.find(([name])=>name==='综合时点证据');assert.ok(evidenceRow&&['通过','未通过','未知 / 待计算'].includes(evidenceRow[1]));
    const gateRow=calc.checks.find(([name])=>name==='一致度设底门');assert.ok(gateRow&&['通过','未通过'].includes(gateRow[1]));
    const browserAgreement=JSON.parse(await evaluate(`(()=>{const d=window.TrendSystem.getReport().current.decision,a=d.agreement;return JSON.stringify({a,long:d.gates.long.agreement,short:d.gates.short.agreement,bull:document.querySelector('#trAgreementBull').textContent,bear:document.querySelector('#trAgreementBear').textContent,flat:document.querySelector('#trAgreementFlat').textContent,regime:document.querySelector('#trAgreementRegime').textContent,badges:document.querySelectorAll('#trAgreementDimensions .tr-agreement-dimension').length})})()`));
    assert.equal(browserAgreement.badges,6);assert.equal(browserAgreement.a.minAgreement,.25);
    assert.ok(Math.abs(browserAgreement.a.bull+browserAgreement.a.bear+browserAgreement.a.flat-1)<1e-12);
    assert.equal(gateRow[1],browserAgreement.long?'通过':'未通过');
    await evaluate(`(()=>{const d=document.querySelector('#trendDialog'),p=document.querySelector('#trFormulaPanel');d.scrollTop+=p.getBoundingClientRect().top-d.getBoundingClientRect().top-16})()`);
    const desktop=await client.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});const desktopPath=path.join(screenshotRoot,'formula-editor-desktop.png');fs.writeFileSync(desktopPath,Buffer.from(desktop.data,'base64'));
    await client.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await wait(250);await evaluate(`(()=>{const d=document.querySelector('#trendDialog'),p=document.querySelector('#trFormulaPanel');d.scrollTop+=p.getBoundingClientRect().top-d.getBoundingClientRect().top-12})()`);
    const mobile=JSON.parse(await evaluate(`(()=>{const d=document.querySelector('#trendDialog'),p=document.querySelector('#trFormulaPanel'),long=document.querySelector('#trFormulaLong').getBoundingClientRect(),short=document.querySelector('#trFormulaShort').getBoundingClientRect(),editor=document.querySelector('.tr-formula-editor'),panel=p.getBoundingClientRect(),heading=document.querySelector('#trFormulaTitle'),title=heading.getBoundingClientRect(),badge=document.querySelector('#trFormulaValidation').getBoundingClientRect(),description=document.querySelector('.tr-formula-heading p').getBoundingClientRect(),range=document.createRange();range.selectNodeContents(heading);return JSON.stringify({width:innerWidth,docWidth:document.documentElement.scrollWidth,dialogWidth:d.clientWidth,dialogScrollWidth:d.scrollWidth,panelWidth:p.clientWidth,panelScrollWidth:p.scrollWidth,editorScrollWidth:editor.scrollWidth,editorClientWidth:editor.clientWidth,agreementScrollWidth:document.querySelector('#trAgreementSummary').scrollWidth,agreementClientWidth:document.querySelector('#trAgreementSummary').clientWidth,cards:[...document.querySelectorAll('.tr-agreement-card')].map(x=>({width:x.getBoundingClientRect().width,scrollWidth:x.scrollWidth,clientWidth:x.clientWidth})),title:{width:title.width,top:title.top,bottom:title.bottom,left:title.left,right:title.right,lines:range.getClientRects().length},badge:{top:badge.top,bottom:badge.bottom,left:badge.left,right:badge.right},description:{top:description.top,bottom:description.bottom},long:{top:long.top,bottom:long.bottom,left:long.left,right:long.right},short:{top:short.top,bottom:short.bottom,left:short.left,right:short.right},panel:{left:panel.left,right:panel.right}})})()`));
    assert.equal(mobile.width,390);assert.ok(mobile.docWidth<=391,'no document-level horizontal overflow');assert.ok(mobile.dialogScrollWidth<=mobile.dialogWidth+1,'dialog has no horizontal overflow');assert.ok(mobile.panelScrollWidth<=mobile.panelWidth+1,'formula panel has no horizontal overflow');assert.ok(mobile.editorScrollWidth<=mobile.editorClientWidth+1,'editor controls fit their grid');assert.ok(mobile.agreementScrollWidth<=mobile.agreementClientWidth+1,'agreement summary has no horizontal overflow');assert.ok(mobile.cards.every(c=>c.width>80&&c.scrollWidth<=c.clientWidth+1),'all three states and regime remain readable at 390px');assert.ok(mobile.short.top>=mobile.long.bottom-1,'long and short cards stack without overlap');assert.ok(mobile.long.left>=mobile.panel.left-1&&mobile.long.right<=mobile.panel.right+1&&mobile.short.left>=mobile.panel.left-1&&mobile.short.right<=mobile.panel.right+1);assert.ok(mobile.title.width>=mobile.panelWidth*.65,'mobile title must retain readable width');assert.ok(mobile.title.lines<=2,'mobile title must not wrap vertically');assert.ok(mobile.badge.top>=mobile.description.bottom-1,'validation badge must sit below the title description instead of squeezing the title');assert.ok(mobile.badge.left>=mobile.panel.left-1&&mobile.badge.right<=mobile.panel.right+1,'validation badge stays inside the panel');
    const mobileImage=await client.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});const mobilePath=path.join(screenshotRoot,'formula-editor-mobile-390px.png');fs.writeFileSync(mobilePath,Buffer.from(mobileImage.data,'base64'));
    await client.send('Emulation.clearDeviceMetricsOverride');
    await evaluate(`document.querySelector('#trTabPaper').click()`);await until(()=>evaluate(`!document.querySelector('#trPaperPanel').hidden&&!!document.querySelector('#ppStart')`),'open paper panel');
    await evaluate(`document.querySelector('#ppScope').value='single';document.querySelector('#ppStart').click()`);await until(()=>evaluate(`!!window.PaperTrading?.getAccount()`),'start SMA/ROC frozen account',30000);
    const oldFrozen=JSON.parse(await evaluate(`JSON.stringify(window.PaperTrading.getAccount().config.options)`));assert.equal(oldFrozen.maType,'sma');assert.equal(oldFrozen.triggerType,'roc');assert.equal(oldFrozen.fast,3);assert.equal(oldFrozen.slow,7);assert.equal(oldFrozen.breakout,5);assert.equal(oldFrozen.minAgreement,.25);
    assert.match(await evaluate(`document.querySelector('#trFormulaPaperFrozen').textContent`),/一致度设底 25\.0%/);
    await evaluate(`document.querySelector('#trTabBacktest').click()`);
    await evaluate(`(()=>{const set=(id,value)=>{const e=document.querySelector('#'+id);e.value=String(value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};set('trFast',8);set('trSlow',4);return true})()`);
    assert.equal(await evaluate(`document.querySelector('#trRun').disabled`),true,'fast>=slow disables run');assert.equal(await evaluate(`document.querySelector('#trReport').hidden`),true);assert.deepEqual(JSON.parse(await evaluate(`JSON.stringify(window.PaperTrading.getAccount().config.options)`)),oldFrozen,'editing the shared draft never mutates the running account');
    await evaluate(`document.querySelector('#trFormulaReset').click()`);await until(()=>evaluate(`document.querySelector('#trMaType').value==='ema'&&document.querySelector('#trTriggerType').value==='channel'&&document.querySelector('#trFast').value==='20'&&document.querySelector('#trSlow').value==='50'&&document.querySelector('#trBreakout').value==='20'&&document.querySelector('#trMinAgreement').value==='20'`),'restore formula defaults');
    assert.deepEqual(JSON.parse(await evaluate(`JSON.stringify(window.TrendSystem.getOptions())`)),{minProbability:.6,evidenceMode:'combined',maType:'ema',triggerType:'channel',fast:20,slow:50,breakout:20,minAgreement:.2});assert.deepEqual(JSON.parse(await evaluate(`JSON.stringify(window.PaperTrading.getAccount().config.options)`)),oldFrozen,'default reset still leaves the active account frozen');
    await evaluate(`document.querySelector('#trTabPaper').click()`);await evaluate(`document.querySelector('#ppReset').click()`);await until(()=>evaluate(`window.PaperTrading.getAccount()===null`),'reset flat account');
    await setFormula({trMaType:'ema',trTriggerType:'channel',trFast:4,trSlow:9,trBreakout:6});
    await evaluate(`document.querySelector('#ppStart').click()`);await until(()=>evaluate(`window.PaperTrading.getAccount()?.config?.options?.breakout===6`),'start a new account from edited settings',30000);
    const newFrozen=JSON.parse(await evaluate(`JSON.stringify(window.PaperTrading.getAccount().config.options)`));assert.deepEqual({maType:newFrozen.maType,triggerType:newFrozen.triggerType,fast:newFrozen.fast,slow:newFrozen.slow,breakout:newFrozen.breakout,minAgreement:newFrozen.minAgreement},{maType:'ema',triggerType:'channel',fast:4,slow:9,breakout:6,minAgreement:.2});
    const requests=JSON.parse(await evaluate(`JSON.stringify(window.__offlineRequestLog.map(url=>new URL(url).hostname))`));assert.ok(requests.every(host=>['api.coingecko.com','fapi.binance.com','api.binance.com','dapi.binance.com','data-api.binance.vision'].includes(host)),'all fetch-based market calls are locally intercepted');
    t.diagnostic(`Existing preview ${preview} loaded 9 SHA-verified assets. SMA/ROC hand checks passed; active SMA/ROC account stayed frozen after edits, new account used EMA4/EMA9+channel6. 390px: document ${mobile.docWidth}px, dialog ${mobile.dialogWidth}px, formula ${mobile.panelWidth}px, title ${mobile.title.width}px/${mobile.title.lines} line(s), badge y=${mobile.badge.top}, no horizontal overflow/overlap. Screenshots: ${desktopPath}; ${mobilePath}`);
    t.diagnostic('Offline test fixture: '+windowMarker(await evaluate(`window.__LOCAL_FIXTURE_NOTICE__`)));
  }catch(error){if(stderr)error.message+='\nChrome stderr tail:\n'+stderr;throw error;}
  finally{
    client?.close();
    if(proc&&proc.exitCode===null){const exited=once(proc,'exit');proc.kill('SIGTERM');await Promise.race([exited,wait(5000)]);}
    const realTemp=fs.realpathSync(os.tmpdir()),realProfile=fs.realpathSync(profileRoot);
    if(realProfile.startsWith(realTemp+path.sep)&&path.basename(realProfile).startsWith('market-desk-formula-chrome-')){try{fs.rmSync(realProfile,{recursive:true,force:true});}catch(error){if(error.code!=='ENOTEMPTY')throw error;}}
  }
});
function windowMarker(value){return String(value||'fixture not marked').slice(0,180);}
