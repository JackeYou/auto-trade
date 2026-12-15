'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const P=require('../auto-portfolio');
const E=require('../trend-engine');
const source=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const boundary=Date.UTC(2025,6,1)/1000;
function feed(respond){
  let ms=(boundary+2)*1000;
  const calls=[],context={Date:class extends Date{static now(){return ms;}},URLSearchParams,AbortController,
    AutoPortfolio:P,TrendEngine:E,setTimeout(fn,delay){if(delay>=12000)return -1;ms+=Math.max(0,delay);return setTimeout(fn,0);},
    clearTimeout(id){if(id!==-1)clearTimeout(id);},fetch:async(url,init)=>{
      calls.push({url:new URL(url),init});const reply=respond(calls.at(-1).url,ms);
      return {ok:!reply.status,status:reply.status??200,headers:{get:()=>reply.header??null},json:async()=>reply.body};
    }};
  vm.runInNewContext(source('trend-scanner.js'),context);vm.runInNewContext(source('auto-market.js'),context);
  return {scanner:context.TrendScanner,market:context.AutoMarket,calls,now:()=>ms,advance:n=>{ms+=n;}};
}
test('429 seconds and 418 HTTP-date suspend shared public requests across markets and survive a stored backoff',async()=>{
  for(const status of [418,429]){
    const h=feed((url,ms)=>({status,header:status===429?'83':new Date(ms+83000).toUTCString()}));
    const at=h.now();await assert.rejects(h.scanner.marketRequest('um','time'),/限流/);
    assert.equal(h.scanner.retryAt(),at/1000+83);
    await assert.rejects(h.scanner.marketRequest('cm','exchangeInfo'),/限流/);assert.equal(h.calls.length,1);
    const next=feed(()=>({body:{}}));next.scanner.deferUntil(h.scanner.retryAt());
    await assert.rejects(next.scanner.marketRequest('spot','aggTrades'),/限流/);assert.equal(next.calls.length,0);
  }
});
test('bulk current books, funding timestamps and public FX cover linear settlement with a fixed number of requests',async()=>{
  const assets=[{id:'UM:AUSDT',symbol:'AUSDT',quote:'USDT'},{id:'UM:BBTC',symbol:'BBTC',quote:'BTC'}];
  const h=feed((u,ms)=>{
    if(u.pathname.endsWith('fundingInfo'))return {body:[]};
    if(u.pathname.endsWith('aggTrades'))return {body:[{T:ms,p:'40000'}]};
    if(u.pathname.endsWith('bookTicker'))return {body:assets.map(a=>({symbol:a.symbol,time:ms,bidPrice:'10',askPrice:'10.01'}))};
    return {body:assets.map(a=>({symbol:a.symbol,time:ms,markPrice:'10',nextFundingTime:(boundary+3600)*1000}))};
  });
  const tapes=await h.market.entryTapes(assets);
  assert.equal(tapes.get(assets[1].id).fx,40000);assert.equal(tapes.get(assets[0].id).fx,1);
  assert.equal(h.calls.length,4);assert.ok(h.calls.every(r=>r.init.credentials==='omit' && !r.url.searchParams.has('signature')));
});
test('protection data is contiguous and a funding timestamp after the exit remains outside the charged interval',async()=>{
  const h=feed(u=>u.pathname.endsWith('klines')?{body:[]}:{body:[{symbol:'TUSDT',fundingTime:(boundary+1)*1000+4,fundingRate:'0.001',markPrice:'100'}]});
  const lot={asset:{id:'UM:TUSDT',symbol:'TUSDT'},account:{position:{side:1,stop:98}},priceThrough:boundary-120,fundingThrough:boundary-1};
  await assert.rejects(h.market.priceBatch(lot,boundary),/未覆盖完整/);
  const result=await h.market.fundingBatch(lot,boundary+1);assert.equal(result.rows.length,0);assert.equal(result.following.time,boundary+1.004);
  assert.throws(()=>h.scanner.closedBars([[boundary*1000,1,2,1,'',10,(boundary+60)*1000-1]],boundary+60,60),/必填/);
});
test('recovery uses the verified prefix before a missing minute and never skips the hole',async()=>{
  const row=t=>[t*1000,100,101,99,100,5,(t+60)*1000-1];
  const h=feed(()=>({body:[row(boundary-180),row(boundary-60)]}));
  const lot={asset:{id:'UM:TUSDT',symbol:'TUSDT'},account:{position:{side:1,stop:98}},priceThrough:boundary-180};
  const b=await h.market.priceBatch(lot,boundary);assert.equal(b.incomplete,true);assert.equal(b.bars.length,1);assert.equal(b.bars[0].time,boundary-180);
});
test('the full scanner paginates anonymous funding in 200-row pages, rechecks the overlap and counts transport failures',async()=>{
  const symbol='TUSDT',start=boundary-1500*3600;
  function setup(deny){
    return feed((u,ms)=>{
      const name=u.pathname.split('/').at(-1),p=u.searchParams;
      if(name==='exchangeInfo')return {body:{symbols:u.hostname.startsWith('dapi')?[]:[{symbol,baseAsset:'T',quoteAsset:'USDT',
        marginAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',onboardDate:start*1000}]}};
      if(name==='time')return {body:{serverTime:ms}};
      if(name==='24hr')return {body:[{symbol,quoteVolume:'100000'}]};
      if(name==='bookTicker')return {body:{symbol,bidPrice:'1599',askPrice:'1600',time:ms}};
      if(name==='fundingRate'){
        if(deny||Number(p.get('limit'))>200)return {status:403};
        const from=Number(p.get('startTime'))/1000,to=Number(p.get('endTime'))/1000,rows=[];
        for(let i=Math.ceil(from/14400)*14400;i<=to&&rows.length<Number(p.get('limit'));i+=14400)rows.push({symbol,fundingTime:i*1000,fundingRate:'.0001',markPrice:'1000'});
        return {body:rows};
      }
      const end=Math.floor(Number(p.get('endTime'))/3600000)*3600,limit=Number(p.get('limit')),from=Number(p.get('startTime'))/1000,rows=[];
      for(let i=Math.max(start,end-(limit-1)*3600,from);i<=end;i+=3600){
        const px=100+(i-start)/3600;
        rows.push([i*1000,px-.1,px+.2,px-.2,px,100,(i+3600)*1000-1,0,1,80]);
      }
      return {body:rows};
    });
  }
  const config={tf:'1h',count:850,options:P.strategy(),allLinear:true},h=setup(false);
  const calls=()=>h.calls.filter(x=>x.url.pathname.endsWith('fundingRate'));
  const round=await h.scanner.scan(config);assert.equal(round.complete,true);
  assert.equal(calls().length,2);assert.ok(calls().every(x=>x.url.searchParams.get('limit')==='200'));
  h.advance(3600000);const next=await h.scanner.scan(config);assert.equal(next.complete,true);assert.equal(calls().length,3);
  assert.ok(Number(calls().at(-1).url.searchParams.get('startTime'))>=boundary*1000-86400000);
  const failed=await setup(true).scanner.scan(config);assert.equal(failed.failed,1);assert.equal(failed.complete,false);
});
test('bulk ticker, book and funding screen the real directory; the lowest-volume breakout is refined without a top-N limit',async()=>{
  const names=Array.from({length:32},(_,i)=>'C'+String(i).padStart(2,'0')+'USDT');
  const defs=names.map(symbol=>({symbol,status:'TRADING',contractType:'PERPETUAL',marginAsset:'USDT',quoteAsset:'USDT',baseAsset:symbol.slice(0,-4)}));
  function setup(missing=false,broken=false){return feed((u,ms)=>{
    const path=u.pathname.split('/').at(-1),params=u.searchParams;
    if(path==='exchangeInfo')return {body:{symbols:u.hostname.startsWith('dapi')?[]:defs}};
    if(path==='time')return {body:{serverTime:ms}};
    if(path==='24hr')return {body:names.map((symbol,i)=>({symbol,quoteVolume:32-i,closeTime:ms}))};
    if(path==='bookTicker')return {body:names.map((symbol,i)=>({symbol,bidPrice:100,askPrice:i===0?104:100.01,time:ms}))};
    if(path==='premiumIndex')return broken?{status:503}:{body:names.filter((n,i)=>!missing||i!==3).map((symbol,i)=>({symbol,markPrice:100,
      lastFundingRate:i===1?.025:.0001,nextFundingTime:ms+60000,time:ms}))};
    if(path==='fundingRate')return {body:[]};
    const n=Number(params.get('limit')),end=Math.floor(Number(params.get('endTime'))/3600000)*3600;
    const rows=Array.from({length:n},(_,i)=>{const t=end-(n-i-1)*3600;
      const px=params.get('symbol')===names.at(-1)?500+(t-boundary)/3600:100;
      return [t*1000,px,px+.1,px-.1,px,200,(t+3600)*1000-1,0,2,120];});
    return {body:rows};
  });}
  const config={tf:'1h',count:100,options:P.strategy(),allLinear:true,batchScreen:{maxSpread:.005}};
  const h=setup(),s=await h.scanner.scan(config),c=s.coverage;
  assert.equal(s.complete,true);assert.equal(c.discovered,32);assert.equal(c.batchChecked,32);assert.equal(c.batchPassed,30);
  assert.equal(c.fullStarted,1);assert.equal(c.fullDone,1);assert.equal(c.reasons['未触发收盘条件'],29);
  assert.equal(c.reasons['买卖点差超限'],1);assert.equal(c.reasons['资金费时点或费率超限'],1);
  assert.ok(s.rows.find(r=>r.asset.symbol===names.at(-1)).fullDone);
  assert.equal(h.calls.filter(c=>c.url.pathname.endsWith('premiumIndex')).length,1);
  assert.equal(h.calls.filter(c=>c.url.pathname.endsWith('bookTicker')).length,1);
  assert.ok(!h.calls.some(c=>c.url.pathname.endsWith('klines')&&[names[0],names[1]].includes(c.url.searchParams.get('symbol'))));
  const partial=await setup(true).scanner.scan(config);
  assert.equal(partial.complete,false);assert.equal(partial.failed,1);assert.equal(partial.coverage.batchChecked,31);assert.equal(P.complete(partial),false);
  const error=await setup(false,true).scanner.scan(config);
  assert.equal(error.complete,false);assert.equal(error.coverage.fullDone,0);assert.equal(error.coverage.notRefined,32);assert.equal(error.failed,32);
  assert.equal(error.batchFailures[0].endpoint,'premiumIndex');
});
test('UTC opening marks require the exact prior closed minute and emergency quotes use public price data independently of entry funding or FX',async()=>{
  const asset={id:'UM:TUSDC',symbol:'TUSDC'},day=P.utcDay(boundary),lot={asset};
  const h=feed((url,ms)=>{
    if(url.pathname.endsWith('bookTicker'))return {body:{symbol:asset.symbol,bidPrice:99,askPrice:100,time:ms}};
    if(url.pathname.endsWith('premiumIndex'))return {body:{symbol:asset.symbol,markPrice:99.5,time:ms}};
    return {body:[[(day-60)*1000,100,102,99,101,5,day*1000-1]]};
  });
  const d=await h.market.midnightMark(lot,day);assert.equal(d.price,101);assert.equal(d.day,day);
  const q=(await h.market.exitQuotes([asset])).get(asset.id).quote;assert.equal(q.symbol,asset.symbol);assert.equal(q.mark,99.5);
  assert.equal(h.calls.length,3);
  const missing=feed(()=>({body:[]}));await assert.rejects(missing.market.midnightMark(lot,day),/日初/);
});
