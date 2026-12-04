'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {inBrowser} = require('./trend-browser-smoke.test.cjs');

test('Chrome filters spot/perpetual assets by code and Chinese name and commits a keyboard choice once',async t=>{
  await inBrowser(t,async({evaluate,waitFor,send})=>{
    await waitFor(()=>[...trAsset.options].some(o=>o.value==='UM:1000PEPEUSDT'),'complete derivatives directory');
    const search=text=>evaluate(text=>{
      const e=document.querySelector('#trendDialog [role=combobox]');e.focus();e.click();e.value=text;
      e.dispatchEvent(new Event('input',{bubbles:true}));
    },text);
    const matches=()=>evaluate(()=>[...document.querySelectorAll('#trendDialog [role=listbox] [role=option]')].map(e=>e.textContent));
    const key=async(key,virtualKey)=>{
      for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:virtualKey});
    };
    const active=()=>evaluate(()=>{const input=document.querySelector('#trendDialog [role=combobox]');
      return document.getElementById(input.getAttribute('aria-activedescendant'))?.textContent;});
    assert.equal(await evaluate(()=>trAsset.hidden),true);
    await evaluate(()=>{window.__selected=[];trAsset.addEventListener('change',()=>window.__selected.push(trAsset.value));});
    await search('pEpE');const pepe=await matches();
    assert.equal(pepe.length,2);assert.ok(pepe.some(s=>s.includes('1000PEPEUSDT')&&s.includes('永续')));
    assert.ok(pepe.some(s=>s.includes('PEPEUSDT')&&s.includes('现货')));
    await search('以太坊');assert.equal((await matches()).length,2);assert.ok((await matches()).every(s=>s.includes('ETHUSDT')));
    const filter=label=>evaluate(label=>[...document.querySelectorAll('#trendDialog [role=group] button')].find(b=>b.textContent===label).click(),label);
    await filter('现货');assert.equal((await matches()).length,1);assert.match((await matches())[0],/现货/);
    await filter('永续');assert.equal((await matches()).length,1);assert.match((await matches())[0],/永续/);
    await filter('全部');await search('以太坊 永续');assert.equal((await matches()).length,1);
    await search('不存在的测试币');assert.deepEqual(await matches(),[]);
    await key('Escape',27);assert.equal(await evaluate(()=>trendDialog.open),true);
    assert.equal(await evaluate(()=>document.querySelector('#trendDialog [role=combobox]').getAttribute('aria-expanded')),'false');
    await search('ETH');await key('ArrowDown',40);const first=await active();
    await key('ArrowDown',40);const second=await active();assert.ok(first&&second&&first!==second);
    await key('ArrowUp',38);assert.equal(await active(),first);
    await key('Enter',13);
    const selected=first.includes('永续')?'UM:ETHUSDT':'ETHUSDT';
    assert.deepEqual(await evaluate(()=>window.__selected),[selected]);assert.equal(await evaluate(()=>trAsset.value),selected);
    await waitFor(id=>document.querySelector('#trFormulaViz[data-state=ready][data-asset]')?.dataset.asset===id,'preview for the keyboard selection',selected);
    assert.equal(await evaluate(()=>window.TrendSystem.getReport()),null);
  });
});

test('Chrome displays the engine votes and recomputes SMA, ROC and ATR on asset, timeframe and parameter edits',async t=>{
  await inBrowser(t,async({click,evaluate,waitFor,set,send})=>{
    const ready='#trFormulaViz[data-state=ready][data-asset]';
    await waitFor(sel=>!!document.querySelector(sel), 'preview on open',ready);
    await evaluate(()=>{
      const E=window.TrendEngine;
      window.TrendEngine={...E,livePreview(bars,options,sample,at){
        const data=E.livePreview(bars,options,sample,at);
        window.__renderedInput={bars,data};return data;
      }};
    });
    await set({trAsset:'UM:ETHUSDT',trPeriod:'4h',trMaType:'sma',trTriggerType:'roc',trFast:3,trSlow:7,trBreakout:5,trMinAgreement:25,trATR:4});
    await waitFor(sel=>document.querySelector(sel)?.dataset.asset==='UM:ETHUSDT'&&
      trFormulaViz.dataset.period==='4h'&&window.__renderedInput?.data.formula.minAgreement===.25&&
      trFormulaViz.textContent.includes('ROC(5)'),'rerender after all edits',ready);
    const displayed=await evaluate(()=>{
      const {bars,data}=window.__renderedInput;
      return {closes:bars.slice(-8).map(b=>b.close),formula:data.formula,agreement:data.agreement,text:trFormulaViz.innerText,
        votes:[...trFormulaViz.querySelectorAll('[data-factor]')].map(c=>({key:c.dataset.factor,score:+c.dataset.score,status:c.dataset.status})),
        terms:[...trFormulaViz.querySelectorAll('.tr-live-term')].map(term=>term.innerText),
        meter:trFormulaViz.querySelector('meter')?.value,hasReport:!!window.TrendSystem.getReport()};
    });
    assert.equal(displayed.hasReport,false);
    const f=displayed.formula,a=displayed.agreement,closes=displayed.closes;
    const avg=n=>closes.slice(-n).reduce((sum,c)=>sum+c,0)/n,near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,x+' != '+y);
    near(f.fastValue,avg(3));near(f.slowValue,avg(7));near(f.roc,closes.at(-1)/closes.at(-6)-1);
    near(f.stopDistance,4*f.atr);near(displayed.meter,Math.max(-.1,Math.min(.1,f.roc)));
    const fmt=n=>new Intl.NumberFormat('zh-CN',{maximumSignificantDigits:6}).format(n);
    assert.match(displayed.text,/实时动态预览.*收盘确认/s);
    for(const fragment of ['SMA3 '+fmt(avg(3)),'SMA7 '+fmt(avg(7)),fmt(f.roc*100)+'%','25%',fmt(f.stopDistance)])
      assert.ok(displayed.terms.some(text=>text.includes(fragment)),fragment);
    assert.equal(displayed.votes.length,6);assert.deepEqual(displayed.votes,a.dimensions.map(({key,status,score})=>({key,status,score})));
    near(a.bull+a.bear+a.flat,1);assert.match(displayed.text,new RegExp('÷ '+a.denominator+'\\b'));
    await set({trAsset:'UM:BTCUSDT',trPeriod:'1h',trTriggerType:'channel'});
    await waitFor(sel=>document.querySelector(sel)?.dataset.asset==='UM:BTCUSDT'&&trFormulaViz.dataset.period==='1h'&&
      !!trFormulaViz.querySelector('progress'),'new symbol, interval and channel',ready);
    assert.equal(await evaluate(()=>window.TrendSystem.getReport()),null);

    const screenshots=fs.mkdtempSync(path.join(os.tmpdir(),'trend-formula-screenshots-'));
    const capture=async file=>{
      await evaluate(()=>trFormulaViz.scrollIntoView({block:'center'}));
      const png=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,fromSurface:true});
      fs.writeFileSync(path.join(screenshots,file),Buffer.from(png.data,'base64'));
    };
    await capture('desktop.png');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    const mobile=await evaluate(()=>{
      const box=el=>({width:el.clientWidth,scroll:el.scrollWidth,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right});
      return {viewport:innerWidth,document:box(document.documentElement),dialog:box(trendDialog),preview:box(trFormulaViz),
        settings:box(trAsset.closest('.tr-shared-settings')),cards:[...trFormulaViz.querySelectorAll('[data-factor]')].map(box)};
    });
    assert.equal(mobile.viewport,390);
    for(const row of [mobile.document,mobile.dialog,mobile.preview,mobile.settings,...mobile.cards])assert.ok(row.scroll<=row.width+1,'390px overflow '+JSON.stringify(row));
    assert.ok(mobile.cards.every(c=>c.width>=80&&c.left>=mobile.preview.left-1&&c.right<=mobile.preview.right+1));
    await capture('mobile-390px.png');await send('Emulation.clearDeviceMetricsOverride');
    t.diagnostic('Offline Chrome screenshots: '+screenshots);
    await click('trRun');await waitFor(()=>!!window.TrendSystem.getReport(),'channel backtest');
    assert.equal(await evaluate(()=>window.TrendSystem.getReport().current.decision.formula.triggerType),'channel');
  });
});

test('the displayed checkout serves the indexed SHA-256 version of every trend asset',async t=>{
  await inBrowser(t,async({origin,evaluate})=>{
    const indexed=await evaluate(()=>[...document.querySelectorAll('script[src],link[rel=stylesheet]')].map(e=>e.src||e.href));
    const files=['trend-engine.js','trend-bridge.js','trend-live.js','trend-asset-picker.js','trend-system.js','trend-system.css',
      'paper-engine.js','trend-session.js','paper-trading.js','paper-trading.css'];
    const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
    const stale=[];
    for(const file of files){
      const url=indexed.find(raw=>new URL(raw).pathname==='/'+file);
      assert.ok(url,'missing '+file);assert.equal(new URL(url).origin,origin);
      const expect=hash(fs.readFileSync(path.join(__dirname,'..',file))),r=await fetch(url);assert.equal(r.status,200);
      assert.equal(hash(Buffer.from(await r.arrayBuffer())),expect,file);
      if(new URL(url).searchParams.get('v')!==expect)stale.push(file);
    }
    assert.deepEqual(stale,[],'update these cache versions in index.html');
    for(const removed of ['trend-scanner.js','trend-market.js','trend-market.css'])
      assert.ok(!indexed.some(raw=>new URL(raw).pathname==='/'+removed),removed);
  });
});
