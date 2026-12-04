'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const E=require('../trend-engine.js');

const START=1700002800,BS=3600,ASSET='UM:BTCUSDT',ROOT=path.resolve(__dirname,'..');
const kline=(i,buy)=>{const open=100+i,close=open+1,time=(START+i*BS)*1000;
  return [time,String(open),String(close+.2),String(open-.2),String(close),'100',time+BS*1000-1,'100000','100',buy,'0','0'];};

test('web binanceBars omits five malformed taker-buy columns instead of manufacturing a zero vote',()=>{
  // Execute the in-use page functions directly in an isolated VM, without network or DOM.
  const html=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
  const from=html.indexOf('const validBars='),to=html.indexOf('async function json(',from);
  assert.ok(from>=0&&to>from,'index.html exposes the in-use binanceBars / validBars pipeline');
  const sandbox={};vm.runInNewContext(html.slice(from,to)+'\nglobalThis.parseClosedBars=binanceBars;',sandbox,{filename:'index.html:binanceBars'});
  const invalid=['   ',false,true,[],null];
  for(const value of invalid){
    const result=sandbox.parseClosedBars([kline(0,value)],10);
    assert.equal(result.length,1,'invalid optional field must not discard valid OHLCV');
    assert.ok(!Object.hasOwn(result[0],'takerBuyVolume'),`invalid taker buy ${String(value)} must be missing, not 0`);
  }
  for(const [raw,expected] of [['0',0],['25',25],[75,75]]){
    const [bar]=sandbox.parseClosedBars([kline(0,raw)],10);
    assert.equal(bar.takerBuyVolume,expected,'legitimate zero and nonzero numeric values remain observable');
  }
  const rows=Array.from({length:85},(_,i)=>kline(i,invalid[i%invalid.length]));
  const candles=sandbox.parseClosedBars(rows,100);
  const prepared=E.prepare(candles,{assetId:ASSET,period:'1h',barSeconds:BS,fast:2,slow:3,breakout:4,atrPeriod:2,
    minAgreement:.2,evidenceMode:'technical',costComplete:true});
  assert.equal(E.evaluate(E.contextFor(prepared),null,prepared.options).agreement.dimensions[1].status,'missing');
});
