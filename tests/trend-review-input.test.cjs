'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const E=require('../trend-engine.js');

const ROOT=path.resolve(__dirname,'..'),ASSET='UM:BTCUSDT',START=1700002800,BS=3600;
const read=name=>fs.readFileSync(path.join(ROOT,name),'utf8');
const kline=(i,buy)=>{const open=100+i,close=open+1,time=(START+i*BS)*1000;
  return [time,String(open),String(close+.2),String(open-.2),String(close),'100',time+BS*1000-1,'100000','100',buy,'0','0'];};
const invalid=['   ',false,true,[],null];

test('full-market scanner also omits all five malformed taker-buy values from actual researched bars',async()=>{
  const source=read('trend-scanner.js'),asOf=START+200*BS+100,rawRows=Array.from({length:201},(_,i)=>kline(i,'75'));
  invalid.forEach((value,j)=>{rawRows[195+j][9]=value;});
  let fakeNow=asOf*1000;
  class FixtureDate extends Date{static now(){return fakeNow;}}
  const sandbox={Date:FixtureDate,AbortController,URLSearchParams,TrendEngine:E,console,
    setTimeout(fn,ms){if(ms>=12000)return -1;fakeNow+=Math.max(0,ms);return setTimeout(fn,0);},
    clearTimeout(id){if(id!==-1)clearTimeout(id);},
    fetch:async url=>{
      const u=new URL(url),name=u.pathname.split('/').at(-1),symbol=u.searchParams.get('symbol');let data;
      if(name==='exchangeInfo')data={symbols:u.hostname.startsWith('fapi')?[{symbol:'BTCUSDT',baseAsset:'BTC',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',onboardDate:START*1000}]:[]};
      else if(name==='time')data={serverTime:asOf*1000};
      else if(name==='24hr')data=[{symbol:'BTCUSDT',quoteVolume:'1000000'}];
      else if(name==='klines')data=rawRows.filter(r=>r[0]<=Number(u.searchParams.get('endTime'))&&r[0]>=Number(u.searchParams.get('startTime')||0)).slice(-Number(u.searchParams.get('limit')));
      else if(name==='fundingRate')data=[];
      else if(name==='bookTicker')data={symbol,bidPrice:'299',askPrice:'300'};
      else throw Error('Unexpected offline scanner resource '+name);
      return {ok:true,status:200,json:async()=>data,headers:{get:()=>null}};
    }};
  vm.runInNewContext(source,sandbox,{filename:'trend-scanner.js'});
  const config={tf:'1h',count:150,options:{capital:10000,riskPerTrade:.005,fee:.0005,slip:.0002,atrMultiple:3,
    maxExposure:1,allowLong:true,allowShort:true,minSamples:12,minAgreement:.2}};
  const result=await sandbox.TrendScanner.scan(config);
  assert.equal(result.failed,0);assert.equal(result.total,1);
  const session=sandbox.TrendScanner.getSession(ASSET,config);
  assert.ok(session,'an invalid optional column must not abort scanner research');
  for(let j=0;j<invalid.length;j++){
    const bar=session.bars.find(b=>b.time===START+(195+j)*BS);
    assert.ok(bar,`closed bar ${195+j} was retained`);
    assert.ok(!Object.hasOwn(bar,'takerBuyVolume'),`scanner must omit ${String(invalid[j])} rather than inventing zero`);
  }
  const d=E.evaluate(E.contextFor(session.report),null,session.options);
  assert.equal(d.agreement.dimensions[1].status,'missing');assert.equal(d.agreement.dimensions[1].score,0);
});

test('trend bridge rejects empty fundingRate in both live and historical contexts',async()=>{
  const source=read('trend-bridge.js'),now=START+100*BS+120,asset={id:ASSET,market:'crypto',kind:'um',quote:'USDT',symbol:'BTCUSDT',base:'BTC'};
  class FixtureDate extends Date{static now(){return now*1000;}}
  const rows=[kline(98,'75'),kline(99,'75'),kline(100,'75')];
  const sandbox={window:{addEventListener(){}},Date:FixtureDate,AbortController,URLSearchParams,console,setTimeout,clearTimeout,
    venues:{um:{rest:'https://fapi.binance.com/fapi/v1'}},periods:{'1h':BS},
    binanceUrl:(a,name,params)=>'https://fapi.binance.com/fapi/v1/'+name+(params?'?'+new URLSearchParams({symbol:a.symbol,...params}):''),
    binanceBars:records=>records.map(row=>({time:row[0]/1000,open:+row[1],high:+row[2],low:+row[3],close:+row[4],volume:+row[5]})),
    fetch:async raw=>{
      const url=new URL(raw),name=url.pathname.split('/').at(-1);let data;
      if(name==='time')data={serverTime:now*1000};
      else if(name==='bookTicker')data={symbol:'BTCUSDT',bidPrice:'199',askPrice:'200',time:now*1000};
      else if(name==='klines')data=rows;
      else if(name==='fundingRate')data=[{symbol:'BTCUSDT',fundingTime:(now-2000)*1000,fundingRate:'',markPrice:'200'}];
      else if(name==='markets')data=[{id:'bitcoin',market_cap:1000000,circulating_supply:19000000,total_supply:20000000,max_supply:21000000,last_updated:new Date(now*1000).toISOString()}];
      else if(name==='24hr')data={priceChangePercent:'1',quoteVolume:'1000000',closeTime:now*1000};
      else if(name==='premiumIndex')data={lastFundingRate:'0.0001',markPrice:'200',time:now*1000};
      else if(name==='openInterest')data={openInterest:'1000'};
      else throw Error('Unexpected offline bridge resource '+name);
      return {ok:true,status:200,json:async()=>data};
    }};
  vm.runInNewContext(source,sandbox,{filename:'trend-bridge.js'});
  const signal=new AbortController().signal,live=await sandbox.window.TrendBridge.live(asset,'1h',signal);
  assert.equal(live.fundingComplete,false,'blank live funding cannot become a fake zero-rate settlement');
  assert.equal(live.funding.length,0);
  const context=await sandbox.window.TrendBridge.context(asset,signal,{bars:[{time:START+98*BS},{time:START+99*BS}],tf:'1h'});
  assert.equal(context.fundingComplete,false,'blank historical funding must also invalidate cost coverage');
  assert.equal(context.funding.length,0);
  assert.ok(context.missing.some(msg=>msg.includes('资金费')));
});
