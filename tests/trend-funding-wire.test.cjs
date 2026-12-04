'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Engine=require('../trend-engine.js');

const START=1700002800,BS=3600,ASSET='UM:BBBUSDC',close=START+200*BS,now=close+65,
  rawTime=Math.floor(close/(8*BS))*8*BS*1000,asset={id:ASSET,market:'crypto',kind:'um',quote:'USDC',symbol:'BBBUSDC',base:'BBB'};
const root=path.resolve(__dirname,'..');
const scannerSource=fs.readFileSync(path.join(root,'trend-scanner.js'),'utf8');
const bridgeSource=fs.readFileSync(path.join(root,'trend-bridge.js'),'utf8');
const rowAt=i=>{const time=(START+i*BS)*1000,p=100+i;
  return [time,String(p),String(p+1.2),String(p-.2),String(p+1),'100',time+BS*1000-1,'100000','100','75','0','0'];};
const klines=Array.from({length:201},(_,i)=>rowAt(i));
const baseRow=()=>({symbol:asset.symbol,fundingTime:rawTime,fundingRate:'0.0001',markPrice:'200',availableAt:rawTime+1000});
const wire=x=>JSON.parse(JSON.stringify(x));

async function scannerWith(change={}){
  let clock=now*1000;
  class FixtureDate extends Date{static now(){return clock;}}
  const sandbox={Date:FixtureDate,AbortController,URLSearchParams,TrendEngine:Engine,console,
    setTimeout(fn,ms){if(ms>=12000)return -1;clock+=Math.max(0,ms);return setTimeout(fn,0);},
    clearTimeout(id){if(id!==-1)clearTimeout(id);},
    fetch:async raw=>{
      const url=new URL(raw),name=url.pathname.split('/').at(-1),q=url.searchParams;let data;
      if(name==='exchangeInfo')data={symbols:url.hostname.startsWith('fapi')?[{
        symbol:asset.symbol,baseAsset:asset.base,quoteAsset:asset.quote,status:'TRADING',contractType:'PERPETUAL',onboardDate:START*1000}]:[]};
      else if(name==='time')data={serverTime:now*1000};
      else if(name==='24hr')data=[{symbol:asset.symbol,quoteVolume:'1000000'}];
      else if(name==='klines')data=klines.filter(r=>r[0]>=Number(q.get('startTime')||0)&&r[0]<=Number(q.get('endTime'))).slice(-Number(q.get('limit')));
      else if(name==='fundingRate'){
        data=[];const start=Number(q.get('startTime')),end=Number(q.get('endTime'));
        for(let time=Math.ceil(start/(8*BS*1000))*8*BS*1000;time<=end;time+=8*BS*1000){
          data.push(time===rawTime?{...baseRow(),...change}:{symbol:asset.symbol,fundingTime:time,fundingRate:'0.0001',markPrice:'200'});
        }
      }else if(name==='bookTicker')data={symbol:asset.symbol,bidPrice:'299',askPrice:'300',time:now*1000};
      else throw Error('unexpected offline scanner request '+name);
      return {ok:true,status:200,json:async()=>data,headers:{get:()=>null}};
    }};
  vm.runInNewContext(scannerSource,sandbox,{filename:'trend-scanner.js'});
  const config={tf:'1h',count:150,options:{capital:10000,riskPerTrade:.005,fee:.0005,slip:.0002,atrMultiple:3,
    maxExposure:1,allowLong:true,allowShort:true,minSamples:1,minAgreement:.2}};
  const scanned=await sandbox.TrendScanner.scan(config),session=sandbox.TrendScanner.getSession(ASSET,config);
  assert.equal(scanned.failed,0,'invalid optional funding must block cost coverage, not crash the market scan');
  assert.ok(session,'the breakout must reach funding research');
  return {scanned,session};
}

async function bridgeWith(change={}){
  class FixtureDate extends Date{static now(){return now*1000;}}
  const row={...baseRow(),...change};
  const sandbox={Date:FixtureDate,AbortController,URLSearchParams,console,setTimeout,clearTimeout,
    window:{addEventListener(){}},venues:{um:{rest:'https://fapi.binance.com/fapi/v1'}},periods:{'1h':BS},
    binanceUrl:(a,name,params)=>'https://fapi.binance.com/fapi/v1/'+name+(params?'?'+new URLSearchParams({symbol:a.symbol,...params}):''),
    binanceBars:records=>records.map(r=>({time:r[0]/1000,open:+r[1],high:+r[2],low:+r[3],close:+r[4],volume:+r[5]})),
    fetch:async raw=>{
      const url=new URL(raw),name=url.pathname.split('/').at(-1);let data;
      if(name==='time')data={serverTime:now*1000};
      else if(name==='bookTicker')data={symbol:asset.symbol,bidPrice:'299',askPrice:'300',time:now*1000};
      else if(name==='klines')data=klines.slice(-3);
      else if(name==='fundingRate')data=[row];
      else if(name==='24hr')data={priceChangePercent:'1',quoteVolume:'1000000',closeTime:now*1000};
      else if(name==='premiumIndex')data={lastFundingRate:'0.0001',markPrice:'200',time:now*1000};
      else if(name==='openInterest')data={openInterest:'1000'};
      else throw Error('unexpected offline bridge request '+name);
      return {ok:true,status:200,json:async()=>data};
    }};
  vm.runInNewContext(bridgeSource,sandbox,{filename:'trend-bridge.js'});
  const api=sandbox.window.TrendBridge,signal=new AbortController().signal;
  const history=await api.context(asset,signal,{bars:[{time:close-10*BS},{time:close-BS}],tf:'1h'});
  const live=await api.live(asset,'1h',signal,{sinceFunding:close-10*BS});
  const recent=api.fundingSince(asset,close-10*BS,signal);
  return {history,live,recent};
}

test('historical bridge preserves unpublished prior settlement while public live/pull feeds defer it',async()=>{
  const availableAt=(close+120)*1000,delayed=await bridgeWith({availableAt});
  assert.equal(delayed.history.fundingComplete,false,
    'an unpublished settlement is retained for replay but cannot prove historical cost coverage');
  assert.equal(delayed.history.fundingFrom,undefined);
  assert.equal(delayed.history.fundingTo,undefined);
  assert.equal(delayed.history.funding.length,1);
  assert.equal(delayed.history.funding[0].time,rawTime/1000);
  assert.equal(delayed.history.funding[0].availableAt,close+120,
    'the publication time is normalized to seconds and must not be stripped from replay input');
  assert.ok(delayed.history.funding[0].time<close&&delayed.history.funding[0].availableAt>close);
  assert.equal(delayed.live.funding.length,0,'paper live feed must defer future publication');
  assert.deepEqual(wire(await delayed.recent),[],'fundingSince must also defer future publication');
});

test('scanner and all three bridge funding adapters reject the same 20 invalid typed fields',async t=>{
  const validScan=await scannerWith(),validBridge=await bridgeWith();
  assert.equal(validScan.session.context.fundingComplete,true,'positive scanner control has complete normal 8-hour funding');
  assert.ok(validScan.session.context.funding.some(r=>r.time===rawTime/1000&&r.availableAt===rawTime/1000+1));
  assert.equal(validBridge.history.fundingComplete,true,'positive bridge history control must be complete');
  assert.equal(validBridge.history.funding[0].availableAt,rawTime/1000+1);
  assert.equal(validBridge.live.funding.length,1);
  assert.equal((await validBridge.recent).length,1);
  const cases=[['false',false],['true',true],['empty array',[]],['zero array',[0]],['blank string','   ']];
  for(const field of ['fundingRate','fundingTime','markPrice','availableAt']){
    for(const [label,value] of cases){
      await t.test(`${field}: ${label}`,async()=>{
        const change={[field]:value};
        const scanner=await scannerWith(change),bridge=await bridgeWith(change);
        assert.equal(scanner.session.context.fundingComplete,false,'scanner must reject malformed '+field);
        assert.deepEqual(wire(scanner.session.context.funding),[],'scanner must discard invalid batch rather than fabricate zero');
        assert.equal(bridge.history.fundingComplete,false,'bridge history must reject malformed '+field);
        assert.deepEqual(wire(bridge.history.funding),[]);
        assert.equal(bridge.live.fundingComplete,false,'bridge live feed must reject malformed '+field);
        assert.deepEqual(wire(bridge.live.funding),[]);
        await assert.rejects(bridge.recent,/资金费|无效/,'bridge fundingSince must reject malformed '+field);
      });
    }
  }
});
