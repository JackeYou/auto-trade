(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TrendEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const strategyVersion='trend-pit-4',normalized=Symbol('normalized trend config'),configKey=Symbol('exact strategy key');
  const periods={'1h':3600,'4h':14400,'1d':86400,'1w':604800};
  const formulaKeys=Object.freeze(['maType','fast','slow','triggerType','breakout','minAgreement']);
  const defaults=Object.freeze({capital:10000,riskPerTrade:.005,maxExposure:1,fee:.001,slip:.0005,
    maType:'ema',fast:20,slow:50,triggerType:'channel',breakout:20,atrPeriod:14,atrMultiple:3,exitConfirm:2,minSamples:12,
    minAgreement:0,minProbability:.6,evidenceMode:'technical',startIndex:0,allowLong:true,allowShort:true});
  const stableKeys=['assetId','period','barSeconds',...formulaKeys,'atrPeriod','atrMultiple','exitConfirm',
    'allowLong','allowShort','minSamples','minProbability','evidenceMode','capital','fee','slip','riskPerTrade','maxExposure'];
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const positive=x=>finite(x)&&x>0;
  const sum=xs=>xs.reduce((a,b)=>a+b,0);
  const mean=xs=>xs.length?sum(xs)/xs.length:0;
  const text=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
  const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  const action=(side,opening)=>opening?(side===1?'openLong':'openShort'):(side===1?'closeLong':'closeShort');
  const direction=side=>side===1?'多头':'空头';
  const trendBuckets=['bull','neutral','bear','unknown'], eventBuckets=['normal','pause','unknown'];

  function formulaOptionsFor(input={}) {
    const formula={};
    for(const key of formulaKeys) formula[key]=input[key]===undefined?defaults[key]:input[key];
    if(!['ema','sma'].includes(formula.maType)) throw Error('趋势均线类型须为 EMA 或 SMA。');
    if(!['channel','roc'].includes(formula.triggerType)) throw Error('开仓触发类型须为价格通道或 ROC。');
    for(const [key,label] of [['fast','快线'],['slow','慢线'],['breakout','触发']]){
      if(!Number.isInteger(formula[key])||formula[key]<2||formula[key]>200) throw Error(label+'周期须为 2–200 的整数。');
    }
    if(formula.fast>=formula.slow) throw Error('快线周期必须小于慢线周期。');
    if(!finite(formula.minAgreement)||formula.minAgreement<0||formula.minAgreement>1) throw Error('最低一致度设底必须介于 0 和 1 之间。');
    return formula;
  }

  function optionsFor(input={}) {
    if (input[normalized]) return input;
    const o={...defaults,...input,...formulaOptionsFor(input)};
    o.assetId=input.assetId??null;
    o.period=input.period??Object.keys(periods).find(key=>periods[key]===input.barSeconds)??'1d';
    o.barSeconds=input.barSeconds??periods[o.period];
    // Legacy switches cannot opt out of the hard admission gate.
    o.requirePositiveExpectancy=true;
    if (o.assetId!==null&&!text(o.assetId)) throw Error('标的标识无效。');
    if (!text(o.period)||!positive(o.barSeconds)) throw Error('K 线周期无效。');
    if (o.assetId!==null&&!o.assetId.startsWith('UM:')) o.allowShort=false;
    for (const key of ['capital','riskPerTrade','maxExposure','atrMultiple']) {
      if (!positive(o[key])) throw Error(key+' 必须是正数。');
    }
    if (o.riskPerTrade>1||o.maxExposure>1) throw Error('风险比例和名义仓位上限不能超过 100%。');
    for (const key of ['fee','slip']) {
      if (!finite(o[key])||o[key]<0||o[key]>=.1) throw Error(key+' 必须介于 0 和 10% 之间。');
    }
    for (const key of ['atrPeriod','exitConfirm','minSamples']) {
      if (!Number.isInteger(o[key])||o[key]<(key==='exitConfirm'||key==='minSamples'?1:2)) throw Error(key+' 必须是有效正整数。');
    }
    if (!finite(o.minProbability)||o.minProbability<0||o.minProbability>1) throw Error('最低净获利概率必须介于 0 和 1 之间。');
    if (!['combined','technical'].includes(o.evidenceMode)) throw Error('证据模式无效。');
    if (o.costComplete!==undefined&&typeof o.costComplete!=='boolean') throw Error('成本覆盖状态无效。');
    if (o.fundingFetched!==undefined&&typeof o.fundingFetched!=='boolean') throw Error('资金费抓取状态 fundingFetched 必须是布尔值。');
    if (![o.allowLong,o.allowShort].every(x=>typeof x==='boolean')) throw Error('交易方向无效。');
    if (!Number.isInteger(o.startIndex)||o.startIndex<0) throw Error('startIndex 必须是非负整数。');
    if (o.asOf!==undefined&&!finite(o.asOf)) throw Error('截止时间无效。');
    const key=JSON.stringify([strategyVersion,...stableKeys.map(k=>o[k])]);
    let hash=2166136261;
    for(const ch of key) hash=Math.imul(hash^ch.charCodeAt(0),16777619);
    Object.defineProperties(o,{[normalized]:{value:(hash>>>0).toString(16).padStart(8,'0')},[configKey]:{value:key}});
    return Object.freeze(o);
  }

  const strategyKey=input=>optionsFor(input)[configKey];
  const configHashFor=input=>optionsFor(input)[normalized];
  function warmupBars(input={}) {
    const o=optionsFor(input);
    // Keep the established EMA seed history; never under-fetch a longer lookback.
    return Math.max(250,o.slow-1,o.breakout,o.atrPeriod-1,o.fast+o.exitConfirm-2,70);
  }

  const agreementMetricRules={
    obi:[v=>finite(v)&&v>=-1&&v<=1,'必须介于 -1 和 1 之间或为 null。'],
    oiChange:[v=>finite(v)&&v>-1,'必须是大于 -1 的有限数或 null。'],
    fgi:[v=>finite(v)&&v>=0&&v<=100,'必须介于 0 和 100 之间或为 null。'],
    stablecoinNetFlow:[finite,'必须是有限数值或 null。'],btcDominanceChange:[finite,'必须是有限数值或 null。']
  };
  function normalizeSnapshots(rows) {
    if (!Array.isArray(rows)) throw Error('时点证据 snapshots 必须是数组。');
    const byId=new Map(),byTime=new Map(),result=[];
    for (const [i,row] of rows.entries()) {
      const fail=why=>{throw Error('第 '+(i+1)+' 条快照：'+why);};
      if (!record(row)||![row.id,row.assetId,row.source].every(text)) fail('需要非空 id、assetId 和 source。');
      if (!Number.isSafeInteger(row.availableAt)||row.availableAt<=0||row.availableAt>253402300799||
          (row.expiresAt!==undefined&&(!Number.isSafeInteger(row.expiresAt)||row.expiresAt<=row.availableAt||row.expiresAt>253402300799))) {
        fail('availableAt 和 expiresAt 必须使用 Unix 秒，失效时间须晚于发布时间。');
      }
      if (!trendBuckets.includes(row.fundamental)||!eventBuckets.includes(row.event)||
          (row.sentiment!==undefined&&!trendBuckets.includes(row.sentiment))) fail('基本面、事件或情绪分类无效；未知请明确填写 unknown。');
      const snapshot={id:row.id,assetId:row.assetId,availableAt:row.availableAt,
        ...(row.expiresAt!==undefined?{expiresAt:row.expiresAt}:{}),fundamental:row.fundamental,event:row.event,
        ...(row.sentiment!==undefined?{sentiment:row.sentiment}:{}),source:row.source};
      if (row.metrics!==undefined) {
        if (!record(row.metrics)) fail('metrics 必须是对象。');
        const metrics={};
        for (const key of ['marketCap','circulatingSupply','totalSupply','maxSupply']) {
          if (row.metrics[key]===undefined) continue;
          if (row.metrics[key]!==null&&(!finite(row.metrics[key])||row.metrics[key]<0)) fail(key+' 必须是非负数或 null。');
          metrics[key]=row.metrics[key];
        }
        for(const [key,[valid,message]] of Object.entries(agreementMetricRules)){
          const value=row.metrics[key];if(value===undefined)continue;
          if(value!==null&&!valid(value))fail(key+' '+message);
          metrics[key]=value;
        }
        if (Object.keys(metrics).length) snapshot.metrics=Object.freeze(metrics);
      }
      const encoded=JSON.stringify(snapshot),timeKey=JSON.stringify([snapshot.assetId,snapshot.availableAt]);
      if (byId.has(row.id)||byTime.has(timeKey)) {
        if (byId.get(row.id)===encoded&&byTime.get(timeKey)===encoded) continue;
        fail('快照 id 或同一标的的发布时间冲突，未覆盖原证据。');
      }
      byId.set(row.id,encoded);byTime.set(timeKey,encoded);result.push(Object.freeze(snapshot));
    }
    return Object.freeze(result.sort((a,b)=>a.assetId.localeCompare(b.assetId)||a.availableAt-b.availableAt));
  }

  function parseEvidenceSnapshots(raw) {
    let document=raw;
    if (typeof raw==='string') {
      try { document=JSON.parse(raw); } catch (_) { throw Error('无法读取快照文件：需要有效 JSON。'); }
    }
    if (!record(document)||document.schema!==1||!Array.isArray(document.snapshots)) throw Error('快照文件需要 schema: 1 和 snapshots 数组。');
    return normalizeSnapshots(document.snapshots);
  }

  function indexEvidence(rows) {
    const indexed=new Map();
    for (const row of normalizeSnapshots(rows??[])) {
      if (!indexed.has(row.assetId)) indexed.set(row.assetId,[]);
      indexed.get(row.assetId).push(row);
    }
    return indexed;
  }

  function firstIndex(rows,predicate) {
    let lo=0,hi=rows.length;
    while (lo<hi) { const mid=(lo+hi)>>>1;if (predicate(rows[mid])) hi=mid;else lo=mid+1; }
    return lo;
  }

  function evidenceAt(index,assetId,time) {
    const rows=index.get(assetId)??[],snapshot=rows[firstIndex(rows,row=>row.availableAt>time)-1];
    if (!snapshot) return {snapshot:null,status:'missing'};
    if (snapshot.expiresAt!==undefined&&snapshot.expiresAt<=time) return {snapshot:null,status:'expired'};
    return {snapshot,status:'available'};
  }

  function validateBars(input,o,live=false) {
    if (!Array.isArray(input)) throw Error('需要 K 线数组。');
    const bars=live?input:input.filter(b=>o.asOf===undefined||!b||!finite(b.time)||
      (b.time+o.barSeconds<=o.asOf&&(!finite(b.closeTime)||b.closeTime<=o.asOf)));
    let previous=-Infinity;
    for (const b of bars) {
      if (!b||!['time','open','high','low','close','volume'].every(k=>finite(b[k]))||b.time<previous+o.barSeconds||
          b.low<=0||b.high<b.low||b.volume<0||b.open<b.low||b.open>b.high||b.close<b.low||b.close>b.high) {
        throw Error('K 线必须按时间递增且不重叠，并提供有效价格与成交量。');
      }
      if(b.takerBuyVolume!==undefined&&(!finite(b.takerBuyVolume)||b.takerBuyVolume<0||b.takerBuyVolume>b.volume)){
        throw Error('K 线主动买量 takerBuyVolume 必须是 0 至成交量之间的有限数值，缺失时应省略。');
      }
      previous=b.time;
    }
    if(live&&!bars.length)throw Error('等待当前周期的 K 线');
    if(!live&&bars.length<Math.max(o.slow,o.atrPeriod,o.breakout+1))throw Error('完整 K 线不足以计算所选指标，请增加历史范围。');
    if(!live&&o.startIndex>=bars.length-1)throw Error('回测区间至少需要两根完整 K 线。');
    return bars;
  }

  const valueOrNull=x=>finite(x)?x:null;
  const emaNext=(last,value,alpha)=>alpha*value+(1-alpha)*last;
  function smaAt(valueAt,index,period) {
    if(index<period-1)return null;
    let total=0;
    for(let i=index-period+1;i<=index;i++){
      const value=valueAt(i);if(!finite(value))return null;total+=value;
    }
    return valueOrNull(total/period);
  }
  function sma(values,period) {
    const valueAt=i=>values[i];
    return values.map((_,i)=>smaAt(valueAt,i,period));
  }
  function ema(values,period) {
    const out=Array(values.length).fill(null),alpha=2/(period+1);
    if (values.length<period) return out;
    out[period-1]=mean(values.slice(0,period));
    for (let i=period;i<values.length;i++) out[i]=emaNext(out[i-1],values[i],alpha);
    return out;
  }
  const average=(values,period,type)=>(type==='sma'?sma:ema)(values,period);
  const rangeFor=(b,last)=>Math.max(b.high-b.low,Math.abs(b.high-last.close),Math.abs(b.low-last.close));
  const atrNext=(last,range,n)=>(last*(n-1)+range)/n;
  const rocFor=(close,base)=>positive(close)&&positive(base)?valueOrNull(close/base-1):null;

  function readTrigger(bars,i,o,ind,bar=bars[i]) {
    const type=o.triggerType,period=o.breakout,close=bar?.close;
    let upper=null,lower=null,baseClose=null,value=null;
    if(type==='roc'){
      const base=bars[i-period]?.close;baseClose=positive(base)?base:null;
      value=rocFor(close,baseClose);
      return {known:value!==null,type,period,value,baseClose,upper,lower,long:value!==null&&value>0,short:value!==null&&value<0};
    }
    if(ind?.high&&ind?.low){upper=valueOrNull(ind.high[i]);lower=valueOrNull(ind.low[i]);}
    else if(i>=period){
      let high=-Infinity,low=Infinity;
      for(let j=i-period;j<i;j++){
        high=Math.max(high,bars[j]?.high);low=Math.min(low,bars[j]?.low);
      }
      upper=valueOrNull(high);lower=valueOrNull(low);
    }
    const known=finite(close)&&upper!==null&&lower!==null;
    return {known,type,period,value,baseClose,upper,lower,long:known&&close>upper,short:known&&close<lower};
  }
  const triggerAt=(bars,index,input={})=>readTrigger(bars,index,formulaOptionsFor(input));
  function readTrend(fastValue,slowValue) {
    const known=finite(fastValue)&&finite(slowValue);
    return {known,long:known&&fastValue>slowValue,short:known&&fastValue<slowValue};
  }
  function technicalAt(bars,index,input={}) {
    const o=formulaOptionsFor(input),close=bars.slice(0,index+1).map(b=>b.close);
    const fastValue=valueOrNull(average(close,o.fast,o.maType).at(-1)),slowValue=valueOrNull(average(close,o.slow,o.maType).at(-1));
    return {fastValue,slowValue,trend:readTrend(fastValue,slowValue),trigger:readTrigger(bars,index,o)};
  }

  const returnWindow=10,regimeWindow=60,quantileRank=Math.ceil(.9*regimeWindow)-1;
  // Population deviation of ten closed log returns. Work locally: neither a future
  // return nor a drifting rolling variance can change a strict P90 comparison.
  function realizedVolatility(barAt,i){
    if(i<returnWindow)return null;
    const returns=[];
    for(let j=i-returnWindow+1;j<=i;j++)returns.push(Math.log(barAt(j).close/barAt(j-1).close));
    const mu=mean(returns);
    return valueOrNull(Math.sqrt(sum(returns.map(r=>(r-mu)**2))/returnWindow));
  }
  function volatilityThreshold(rvAt,i){
    if(i<returnWindow+regimeWindow-1)return null;
    const window=[];
    for(let j=i-regimeWindow+1;j<=i;j++){
      const v=rvAt(j);if(!finite(v))return null;window.push(v);
    }
    return window.sort((a,b)=>a-b)[quantileRank];
  }
  function rollingVolatilityThreshold(rv){
    const out=Array(rv.length).fill(null),ordered=[];
    for(let i=0;i<rv.length;i++){
      const expired=rv[i-regimeWindow];
      if(i>=regimeWindow&&finite(expired))ordered.splice(firstIndex(ordered,value=>value>=expired),1);
      const current=rv[i];
      // Append equal values after older ones, matching the stable numeric sort
      // of the exact chronological window (including signed-zero ties).
      if(finite(current))ordered.splice(firstIndex(ordered,value=>value>current),0,current);
      if(i>=returnWindow+regimeWindow-1&&ordered.length===regimeWindow)out[i]=ordered[quantileRank];
    }
    return out;
  }
  function volatilityState(current,p90){
    const known=finite(current)&&finite(p90),high=known&&p90>0&&current>p90;
    return Object.freeze({current,p90,high,factor:high?.7:1,known});
  }

  function indicators(bars,o) {
    const close=bars.map(b=>b.close),fast=average(close,o.fast,o.maType),slow=average(close,o.slow,o.maType);
    const atr=Array(bars.length).fill(null),high=Array(bars.length).fill(null),low=Array(bars.length).fill(null),roc=Array(bars.length).fill(null);
    const volumeRatio=Array(bars.length).fill(null),tr=bars.map((b,i)=>i?rangeFor(b,bars[i-1]):b.high-b.low);
    if(tr.length>=o.atrPeriod)atr[o.atrPeriod-1]=mean(tr.slice(0,o.atrPeriod));
    for (let i=o.atrPeriod;i<bars.length;i++) atr[i]=atrNext(atr[i-1],tr[i],o.atrPeriod);
    // Monotone queues keep the preceding-N channel linear; ROC needs only two closes.
    const highs=[],lows=[];
    let h=0,l=0,volume=0;
    for (let i=0;i<bars.length;i++) {
      const b=bars[i];
      if(o.triggerType==='roc') roc[i]=rocFor(b.close,bars[i-o.breakout]?.close);
      else {
        while (h<highs.length&&highs[h]<i-o.breakout) h++;
        while (l<lows.length&&lows[l]<i-o.breakout) l++;
        if (i>=o.breakout) { high[i]=bars[highs[h]].high;low[i]=bars[lows[l]].low; }
        while (highs.length>h&&bars[highs.at(-1)].high<=b.high) highs.pop();
        while (lows.length>l&&bars[lows.at(-1)].low>=b.low) lows.pop();
        highs.push(i);lows.push(i);
      }
      if (i>=20) { volumeRatio[i]=volume>0?b.volume/(volume/20):null;volume-=bars[i-20].volume; }
      volume+=b.volume;
    }
    const barAt=j=>bars[j],rv=bars.map((_,i)=>realizedVolatility(barAt,i));
    const p90=rollingVolatilityThreshold(rv);
    return {fast,slow,atr,high,low,roc,volumeRatio,rv,p90};
  }

  const dimension=(key,label,score,status,detail,value=null)=>Object.freeze({key,label,score,status,detail,value});
  const displayValue=n=>finite(n)?Number(n.toPrecision(6)).toString():'—';
  function priceVote(barAt,i,n,fast,slow){
    const vote=(score,status,detail,value)=>dimension('trend','价格动量与趋势',score,status,detail,value);
    if(i<n-1||!finite(fast)||!finite(slow))return vote(0,'missing','均线或收阳占比窗口不足');
    let ups=0;
    for(let j=i-n+1;j<=i;j++)if(barAt(j).close>barAt(j).open)ups++;
    const ratio=ups/n,close=barAt(i).close;
    const score=close>fast&&close>slow&&ratio>.6?1:close<fast&&close<slow&&ratio<.4?-1:0;
    return vote(score,'known','价格 '+displayValue(close)+'，快/慢线 '+displayValue(fast)+' / '+displayValue(slow)+'，收阳 '+ups+'/'+n,ratio);
  }
  function flowVote(barAt,i,n){
    const vote=(score,status,detail,value)=>dimension('cvd','主动订单流 CVD',score,status,detail,value);
    if(i<n-1)return vote(0,'missing','主动量窗口尚未就绪');
    // Local cumulative differences: the arbitrary CVD baseline cancels in
    // centered OLS and in comparisons with prior extrema (including c[0]=0).
    let c=0,priorMin=0,priorMax=0,slopeNum=0;
    for(let m=1;m<=n;m++){
      const b=barAt(i-n+m),buy=b.takerBuyVolume;
      if(!finite(buy)||buy<0||buy>b.volume)return vote(0,'missing','窗口缺少有效主动买量；不以 OHLCV 代理');
      priorMin=Math.min(priorMin,c);priorMax=Math.max(priorMax,c);
      c+=2*buy-b.volume;slopeNum+=(m-(n+1)/2)*c;
    }
    if(![c,slopeNum].every(finite))return vote(0,'missing','主动量计算超出有限范围');
    return vote(slopeNum>0&&c>priorMax?1:slopeNum<0&&c<priorMin?-1:0,'known',
      '净主动量 '+displayValue(c)+'，OLS 斜率 '+displayValue(12*slopeNum/(n*(n*n-1))),c);
  }
  function leverageVote(barAt,i,oi,funding,live){
    const vote=(score,status,detail,value)=>dimension('leverage','杠杆与仓位结构',score,status,detail,value);
    if(live?.derivative===null)return vote(0,'missing','现货无衍生品数据');
    if(!funding)return vote(0,'missing','费率数据不足');
    const rate=funding.rate,extreme=.0005,mild=.00001,info=(funding.preview?'预估费率':'结算费率')+' '+displayValue(rate*100)+'%';
    if(live&&!finite(oi))return vote(0,'missing',info+'，缺少本周期 OI');
    if(!finite(oi))return vote(rate>=extreme?-1:rate<=-extreme?1:0,'partial',info+'；缺少 OI 变化，仅判断极端拥挤');
    const bearish=(oi>0&&rate>=extreme)||(oi<0&&i>0&&barAt(i).close<barAt(i-1).close);
    const bullish=(oi>0&&rate>=mild&&rate<extreme)||(oi<0&&rate<=-extreme);
    return vote(bearish?-1:bullish?1:0,'known',info+'，OI 变化 '+displayValue(oi*100)+'%',oi);
  }
  function sentimentVote(fgi,ratio,live){
    const vote=(score,status,detail,value)=>dimension('fgi','情绪极端逆向',score,status,detail,value);
    const fear=finite(fgi)?(fgi<=25?1:fgi>=75?-1:0):null;
    const crowd=positive(ratio)?(ratio>=1.5?-1:ratio<=2/3?1:0):null;
    const detail='FGI '+displayValue(fgi)+(live?'，多空人数比 '+displayValue(ratio):'');
    if(fear===null||(live&&crowd===null))return vote(0,'missing',detail);
    return vote(Math.sign(fear+(crowd??0)),'known',detail,live?ratio:fgi);
  }
  function macroVote(metrics,live){
    const {breadth,btcDominanceChange:delta,stablecoinNetFlow}=metrics;
    const flow=live?breadth:stablecoinNetFlow;
    const share=finite(metrics.btcTurnoverShare)?'，BTC 成交额占比 '+displayValue(metrics.btcTurnoverShare)+'%':'';
    const detail=(live?'成交额涨跌广度 '+(finite(flow)?displayValue(100*flow)+'%':'—')+share:'稳定币净流入 '+displayValue(flow))+
      (live?'，占比变化 ':'，BTC 主导率变化 ')+displayValue(delta)+' 个百分点';
    if(!finite(flow)||!finite(delta))return dimension('macro','跨市场资金流',0,'missing',detail+(live&&finite(flow)?'，等待下一次市场采样':''));
    return dimension('macro','跨市场资金流',flow>0&&delta<=0?1:flow<0&&delta>.5?-1:0,'known',detail,delta);
  }

  // All timestamps are Unix seconds. asOf is when the whole sample became
  // available; individual exchange timestamps can be older, even on a cache hit.
  function metricsAt(sample,o,at){
    if(!record(sample)||!positive(sample.asOf)||sample.asOf>at||!text(sample.assetId)||
        sample.assetId!==o.assetId||sample.period!==o.period)return null;
    const observedAt={},result={asOf:sample.asOf,assetId:o.assetId,period:o.period};
    if(sample.derivative===null||text(sample.derivative))result.derivative=sample.derivative;
    const limits={obi:15,oiChange:o.barSeconds,lsRatio:o.barSeconds,fgi:2*86400,breadth:120,
      btcTurnoverShare:120,btcDominanceChange:120,settledRate:86400,premiumRate:30};
    for(const [key,maxAge] of Object.entries(limits)){
      const stamp=sample.observedAt?.[key],v=sample[key];
      if(!finite(v)||!positive(stamp)||stamp>sample.asOf||at-stamp>maxAge)continue;
      if((agreementMetricRules[key]&&!agreementMetricRules[key][0](v))||(key==='lsRatio'&&v<=0)||
          (key==='breadth'&&Math.abs(v)>1)||(key==='btcTurnoverShare'&&(v<0||v>100))||(key==='settledRate'&&stamp>=at))continue;
      result[key]=v;observedAt[key]=stamp;
    }
    return Object.freeze({...result,observedAt:Object.freeze(observedAt)});
  }
  function readAgreement(context,o,barAt,i,fast,slow,snapshot,volatility,rows=fundingFor(o,context.funding??o.funding),previewRate=false){
    const live=context.liveMetrics,metrics=live??snapshot?.metrics??{};
    const {obi,oiChange,fgi,lsRatio}=metrics;
    const at=context.decisionAt;
    // The settlement clock is not the signal clock. Exclude the boundary print
    // and look past unpublished rows without losing an earlier observable rate.
    let funding=null;
    for(let j=firstIndex(rows,f=>f.time>=at)-1;j>=0&&at-rows[j].time<=86400;j--){
      if(rows[j].availableAt<=at){funding=rows[j];break;}
    }
    if(finite(live?.settledRate)&&(!funding||live.observedAt.settledRate>funding.time)){
      funding={rate:live.settledRate,time:live.observedAt.settledRate};
    }
    if(!funding&&previewRate&&finite(live?.premiumRate))funding={rate:live.premiumRate,preview:true};
    const dimensions=Object.freeze([
      priceVote(barAt,i,o.breakout,fast,slow),flowVote(barAt,i,o.breakout),
      finite(obi)?dimension('obi','盘口深度 OBI',obi>.3?1:obi<-.3?-1:0,'known','买卖深度差 '+displayValue(obi*100)+'%',obi):
        dimension('obi','盘口深度 OBI',0,'missing','缺少有效盘口'),
      leverageVote(barAt,i,oiChange,funding,live),sentimentVote(fgi,lsRatio,!!live),macroVote(metrics,!!live)
    ]);
    let bullCount=0,bearCount=0,knownDimensions=0;
    for(const d of dimensions){if(d.status!=='missing')knownDimensions++;if(d.score===1)bullCount++;if(d.score===-1)bearCount++;}
    const known=knownDimensions>=2,denominator=Math.max(knownDimensions,3),sumScore=bullCount-bearCount;
    const raw=known?sumScore/denominator:null,adjusted=known?raw*volatility.factor:null;
    const conflict=known&&Math.abs(raw)<.3&&Math.min(bullCount,bearCount)>=Math.ceil(knownDimensions/3);
    const bull=known?(conflict?0:Math.max(0,adjusted)):null,bear=known?(conflict?0:Math.max(0,-adjusted)):null;
    return Object.freeze({totalDimensions:6,knownDimensions,denominator,bullCount,bearCount,flatCount:knownDimensions-bullCount-bearCount,
      sumScore,raw,adjusted,bull,bear,flat:known?1-bull-bear:null,conflict,state:!known?'unknown':conflict?'conflict':bull?'bull':bear?'bear':'flat',direction:bull?1:bear?-1:0,
      minAgreement:o.minAgreement,volatility,dimensions,disclaimer:'信号一致度衡量六维指标方向共振，不等于上涨或获利概率。'});
  }
  function passesAgreement(a,side,minAgreement){
    const strength=side===1?a?.bull:side===-1?a?.bear:null;
    return a?.knownDimensions>=2&&a.conflict===false&&finite(strength)&&strength>=0&&strength<=1&&(minAgreement===0||strength+1e-12>=minAgreement);
  }

  function livePreview(input,config,sample,at=sample?.asOf){
    const o=optionsFor(config);
    if(!positive(at))throw Error('缺少实时采样时间。');
    const bars=validateBars(input,o,true),i=bars.length-1,bar=bars[i],ind=indicators(bars,o);
    if(bar.time>at||bar.time+o.barSeconds<=at)throw Error('等待当前周期的 K 线');
    const fastValue=ind.fast[i],slowValue=ind.slow[i],trigger=readTrigger(bars,i,o,ind);
    const liveMetrics=metricsAt(sample,o,at);
    const agreement=readAgreement({decisionAt:at,liveMetrics},o,j=>bars[j],i,fastValue,slowValue,null,
      volatilityState(ind.rv[i],ind.p90[i]),undefined,true);
    const formula=Object.freeze({...formulaOptionsFor(o),close:bar.close,fastValue,slowValue,upper:trigger.upper,lower:trigger.lower,
      roc:trigger.value,baseClose:trigger.baseClose,atr:ind.atr[i],atrMultiple:o.atrMultiple,stopDistance:finite(ind.atr[i])?ind.atr[i]*o.atrMultiple:null});
    return {assetId:o.assetId,period:o.period,asOf:at,formula,agreement,liveMetrics};
  }

  function preview(context,bar,inputOptions={}) {
    const o=configForContext(context,inputOptions),{bars,indicators:ind,index}=context,last=bars[index];
    if(!bar||!last||bar.time!==last.time+o.barSeconds||!positive(bar.close)||!positive(bar.low)||!finite(bar.high)||
       bar.close<bar.low||bar.close>bar.high||!finite(bar.volume)||bar.volume<0)return null;
    requirePreparedConfig(context,o);
    const i=index+1,valueAt=j=>j===i?bar.close:bars[j].close;
    const next=(period,prior)=>o.maType==='ema'&&finite(prior)?emaNext(prior,bar.close,2/(period+1)):smaAt(valueAt,i,period);
    const fastValue=next(o.fast,ind.fast[index]),slowValue=next(o.slow,ind.slow[index]),trigger=readTrigger(bars,i,o,null,bar);
    // The hypothetical bar replaces, never reads, index i of a longer report.
    // External inputs are locked to the last actual close, not a future close.
    const barAt=j=>j===i?bar:bars[j],rv=realizedVolatility(barAt,i);
    const rvAt=j=>j===i?rv:ind.rv?ind.rv[j]:realizedVolatility(barAt,j);
    const locked={...context,decisionAt:last.time+o.barSeconds,liveMetrics:metricsAt(context.liveMetrics,o,last.time+o.barSeconds)};
    const {snapshot}=evidenceAt(locked.evidenceIndex??indexEvidence(locked.evidenceSnapshots??o.evidenceSnapshots),o.assetId,locked.decisionAt);
    const agreement=readAgreement(locked,o,barAt,i,fastValue,slowValue,snapshot,volatilityState(rv,volatilityThreshold(rvAt,i)));
    return {time:bar.time,close:bar.close,volume:bar.volume,maType:o.maType,fast:o.fast,slow:o.slow,triggerType:o.triggerType,breakout:o.breakout,
      minAgreement:o.minAgreement,agreement,
      fastValue,slowValue,upper:trigger.upper,lower:trigger.lower,roc:trigger.value,
      atr:finite(ind.atr[index])?valueOrNull(atrNext(ind.atr[index],rangeFor(bar,last),o.atrPeriod)):null};
  }

  function featureAt(bars,ind,i) {
    const a=ind.atr[i],strength=positive(a)&&finite(ind.fast[i])&&finite(ind.slow[i])?Math.abs(ind.fast[i]-ind.slow[i])/a:null;
    const volatility=finite(a)?a/bars[i].close:null,volumeRatio=ind.volumeRatio[i]??null;
    return {volumeRatio,trendStrength:strength,volatility,
      volumeBucket:volumeRatio===null?'missing':volumeRatio>=1.2?'expanded':'normal',
      trendBucket:strength===null?'missing':strength>=1?'strong':'moderate',
      volatilityBucket:volatility===null?'missing':volatility>=.02?'high':'normal'};
  }

  const priceKey=f=>f&&[f.volumeBucket,f.trendBucket,f.volatilityBucket].every(k=>text(k)&&k!=='missing')?
    [f.volumeBucket,f.trendBucket,f.volatilityBucket].join('/') : null;
  const evidenceKey=e=>e&&['bull','neutral','bear'].includes(e.fundamental)&&eventBuckets.includes(e.event)&&e.event!=='unknown'?
    [e.fundamental,e.event,e.sentiment??'unreported'].join('/') : null;
  function keyFor(assetId,period,side,features,evidence,mode) {
    const price=priceKey(features),group=mode==='combined'?evidenceKey(evidence):'technical';
    return price&&group?JSON.stringify([assetId,period,side,price,group]):null;
  }

  function accumulate(totals,t) {
    const {grossReturn:g,costReturn:c,netReturn:n}=t;
    if (![g,c,n].every(finite)||t.costComplete===false) return false;
    totals.n++;totals.gross+=g;totals.cost+=c;
    if (n>0) { totals.wins++;totals.netWin+=n; } else totals.netLoss-=n;
    if (g>0) { totals.grossWins++;totals.grossWin+=g; } else totals.grossLoss-=g;
    return true;
  }
  const emptyTotals=Object.freeze({n:0,wins:0,grossWins:0,gross:0,cost:0,netWin:0,netLoss:0,grossWin:0,grossLoss:0});

  // Closed-trade ledger rows show corrections known by the report cutoff.
  // Reconstruct their earlier visible value without subtracting a future fee
  // from the final value: same operation order as a replay with that fee absent.
  function accumulateAt(totals,t,time){
    if(!t.fundingItems?.some(f=>f.availableAt>time))return accumulate(totals,t);
    if(finite(t.baseCosts)&&positive(t.entryNotional)&&finite(t.grossPnl)){
      let funding=0;for(const f of t.fundingItems)if(f.availableAt<=time)funding+=f.amount;
      const costs=t.baseCosts+funding;
      return accumulate(totals,{...t,costReturn:costs/t.entryNotional,netReturn:(t.grossPnl-costs)/t.entryNotional});
    }
    // Standalone evaluate() may receive normalized-return samples only.
    let cost=t.baseCostReturn;for(const f of t.fundingItems)if(f.availableAt<=time)cost+=f.costReturn;
    return accumulate(totals,{...t,costReturn:cost,netReturn:t.grossReturn-cost});
  }
  function indexSamples(trades,mode,hasDelayed=false) {
    const map=new Map(),revised=hasDelayed?new Set():null;
    if(revised)for(const t of trades){
      if(t.fundingItems.some(f=>f.availableAt>t.exitTime))revised.add(keyFor(t.assetId,t.period,t.side,t.features,t.evidenceBuckets,mode));
    }
    for (const t of [...trades].sort((x,y)=>x.exitTime-y.exitTime)) {
      const key=keyFor(t.assetId,t.period,t.side,t.features,t.evidenceBuckets,mode);
      if (!key||!finite(t.exitTime)) continue;
      if (!map.has(key)) map.set(key,[]);
      const rows=map.get(key),totals={...(rows.at(-1)?.totals??emptyTotals)};
      if (!accumulate(totals,t))continue;
      if(revised?.has(key)){
        // Only groups with a post-exit revision need historical revaluation;
        // the prefix table remains usable once the selected prefix is final.
        const finalAt=t.fundingItems.reduce((last,f)=>Math.max(last,f.availableAt),rows.at(-1)?.finalAt??0);
        rows.push({time:t.exitTime,totals,trade:t,finalAt});
      }else rows.push({time:t.exitTime,totals});
    }
    return map;
  }

  function distribution(totals,minSamples,mode,reason=null) {
    const {n,wins,grossWins}=totals,known=!reason&&n>=minSamples,p=known?wins/n:null;
    const z=1.959963984540054,den=known?1+z*z/n:1;
    const center=known?(p+z*z/(2*n))/den:null;
    const radius=known?z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den:null;
    const avgCost=known?totals.cost/n:null,grossExpectation=known?totals.gross/n:null;
    const expectancy=known?grossExpectation-avgCost:null;
    const method=(mode==='combined'?'同标的、周期、方向、量价及当时非价格证据分组相同的已结束影子交易':'同标的、周期、方向及量价波动分组相同的已结束影子交易（技术诊断）');
    return {known,n,wins,p,pNet:p,netP:p,low:known?Math.min(p,Math.max(0,center-radius)):null,
      high:known?Math.max(p,Math.min(1,center+radius)):null,
      avgWin:known?(wins?totals.netWin/wins:0):null,avgLoss:known?(n>wins?totals.netLoss/(n-wins):0):null,avgCost,
      expectancy,netExpectation:expectancy,grossExpectation,grossP:known?grossWins/n:null,
      avgGrossWin:known?(grossWins?totals.grossWin/grossWins:0):null,avgGrossLoss:known?(n>grossWins?totals.grossLoss/(n-grossWins):0):null,
      method:method+(known?'':'；'+(reason??'匹配样本不足，不回退到其他分组')),
      featureDefinition:'固定分组：量比 1.2、均线差 / ATR 1、ATR / 价格 2%；各标的、周期与方向分开。',
      posteriorMean:known?(wins+1)/(n+2):null,
      posteriorVariance:known?(wins+1)*(n-wins+1)/((n+2)*(n+2)*(n+3)):null,
      prior:{alpha:1,beta:1},minSamples,costBasis:'毛盈亏与往返成本均按每笔入场名义金额归一，资金费保留正负号；净胜率以成本后盈利严格大于零计。',
      limitation:'历史条件样本估计，未经独立概率校准；不代表未来保证。'};
  }

  // Diagnostic compatibility helper; the actual decision always uses timed,
  // instrument- and period-specific matches in evaluate(). Never fall back.
  function probability(trades,side,features,minSamples=defaults.minSamples,beforeIndex=Infinity) {
    const totals={...emptyTotals},key=priceKey(features);
    const scopes=new Set(trades.map(t=>JSON.stringify([t.assetId??null,t.period??null])));
    if (key&&scopes.size<=1) for (const t of trades) {
      if (t.side===side&&(beforeIndex===Infinity||t.exitIndex<beforeIndex)&&priceKey(t.features)===key) accumulate(totals,t);
    }
    return distribution(totals,minSamples,'technical');
  }

  function matchingTotals(context,o,side,features,evidence) {
    const key=keyFor(o.assetId,o.period,side,features,evidence,o.evidenceMode);
    if (!key) return emptyTotals;
    const time=context.decisionAt;
    if (context.sampleIndex) {
      const group=context.sampleIndex.get(key)??[];
      const end=firstIndex(group,row=>row.time>=time),last=group[end-1];
      if(!last||!last.trade||last.finalAt<=time)return last?.totals??emptyTotals;
      const totals={...emptyTotals};
      for(let j=0;j<end;j++)accumulateAt(totals,group[j].trade,time);
      return totals;
    }
    const totals={...emptyTotals};
    for (const t of context.sampleTrades??[]) {
      if (finite(t.exitTime)&&t.exitTime<time&&keyFor(t.assetId??null,t.period??o.period,t.side,t.features,t.evidenceBuckets,o.evidenceMode)===key) {
        accumulateAt(totals,t,time);
      }
    }
    return totals;
  }

  function protect(context,state,o) {
    const {bars,indicators:ind,index:i,decisionAt}=context;
    if (!state) return {exit:false,exitReason:'',stop:null,extreme:null,trailAsOf:null};
    const side=state.side;
    if (![-1,1].includes(side)||!positive(state.stop)) throw Error('持仓方向或保护线无效。');
    let extreme=state.closedExtreme??state.extreme??state.entryPrice,stop=state.stop;
    if (!positive(extreme)) throw Error('持仓极值无效。');
    if (state.entryTime>=decisionAt) return {exit:false,exitReason:'',stop,extreme,trailAsOf:state.trailAsOf??null};
    const from=state.entryTime??bars[i].time,previous=state.trailAsOf??-Infinity;
    for (let j=i;j>=0&&bars[j].time>=from&&bars[j].time+o.barSeconds>previous;j--) {
      extreme=side===1?Math.max(extreme,bars[j].high):Math.min(extreme,bars[j].low);
    }
    const distance=o.atrMultiple*ind.atr[i],proposal=extreme-side*distance;
    if (positive(distance)&&positive(proposal)) stop=side===1?Math.max(stop,proposal):Math.min(stop,proposal);
    let confirms=i>=o.exitConfirm-1;
    for (let j=i;j>i-o.exitConfirm&&confirms;j--) {
      confirms=finite(ind.fast[j])&&(side===1?bars[j].close<ind.fast[j]:bars[j].close>ind.fast[j]);
    }
    const beyond=side===1?bars[i].close<=stop:bars[i].close>=stop;
    const exitReason=beyond?'收盘已越过保护线，下一可成交时刻退出':confirms?
      '连续 '+o.exitConfirm+' 根收盘穿过 '+o.maType.toUpperCase()+o.fast+'，趋势退出':'';
    return {exit:beyond||confirms,exitReason,stop,extreme,trailAsOf:Math.max(previous,decisionAt)};
  }

  function costsCoveredAt(context,o,funding){
    const perpetual=o.assetId?.startsWith('UM:')===true;
    if(!perpetual)return (context.costComplete??o.costComplete??true)===true;
    if(o.fundingFetched===false||context.costComplete===false||o.costComplete===false)return false;
    const delayed=delayedRows.get(funding)?.length>0,at=context.decisionAt,start=context.bars[0].time;
    // Pre-existing explicit-cost fixtures have no transport metadata. Only
    // this narrow compatibility path can substitute an assertion for history.
    if(o.fundingFetched===undefined&&o.costComplete===true&&!delayed)return true;
    if(!delayed){
      if(!funding.length||funding[0].time>start+86400||at>=firstFundingGap.get(funding))return false;
      const last=funding[firstIndex(funding,f=>f.time>at)-1];
      return !!last&&at-last.time<=86400;
    }
    // Unordered disclosures: an internal settlement can bridge a previous gap
    // only from its publication onward. Future rows cannot certify either edge.
    let previous=null;
    for(const f of funding){
      if(f.time>at)break;
      if(f.availableAt>at)continue;
      if(f.time-(previous??context.bars[0].time)>86400)return false;
      previous=f.time;
    }
    return previous!==null&&at-previous<=86400;
  }

  function entryEvidence(context,o,features,funding) {
    const {snapshot,status}=evidenceAt(context.evidenceIndex??indexEvidence(context.evidenceSnapshots??o.evidenceSnapshots),o.assetId,context.decisionAt);
    const buckets=snapshot?{fundamental:snapshot.fundamental,event:snapshot.event,sentiment:snapshot.sentiment??null}:null;
    const costComplete=costsCoveredAt(context,o,funding);
    const combined=o.evidenceMode==='combined',priceReady=!!priceKey(features);
    const available=priceReady&&(!combined||!!evidenceKey(buckets));
    let missing=null;
    if (!priceReady) missing='完整量价特征不足';
    else if (combined&&!snapshot) missing=status==='expired'?'最新时点证据已失效，不回退旧快照':'缺少当时已公开的同标的基本面与事件证据';
    else if (combined&&!available) missing='快照中的基本面或事件尚未评估';
    return {snapshot,status,buckets,costComplete,combined,available,missing,eventAllowed:snapshot?.event!=='pause'};
  }

  function evaluatePolicy(context,state,o,shadow) {
    const {bars,indicators:ind,index:i,decisionAt}=context,b=bars[i];
    const funding=fundingFor(o,context.funding??o.funding),features=featureAt(bars,ind,i),ev=entryEvidence(context,o,features,funding);
    const fastValue=valueOrNull(ind.fast[i]),slowValue=valueOrNull(ind.slow[i]),trends=readTrend(fastValue,slowValue);
    const trigger=readTrigger(bars,i,o,ind),atr=positive(ind.atr[i])?ind.atr[i]:null;
    const ready=trends.known&&trigger.known&&atr!==null;
    const protection=protect(context,state,o),barAt=j=>bars[j];
    const rvAt=j=>ind.rv?ind.rv[j]:realizedVolatility(barAt,j);
    const volatility=volatilityState(rvAt(i),ind.p90?ind.p90[i]:volatilityThreshold(rvAt,i));
    const agreement=readAgreement(context,o,barAt,i,fastValue,slowValue,ev.snapshot,volatility,funding);
    const assessment=(side)=>{
      const dir=side===1?'long':'short',enabled=side===1?o.allowLong:o.allowShort;
      const trend=trends[dir],breakout=trigger[dir],signal=ready&&enabled&&trend&&breakout;
      const fundamental=!ev.combined||ev.buckets?.fundamental==='neutral'||ev.buckets?.fundamental===(side===1?'bull':'bear');
      const underlying={enabled,trend,breakout,agreement:passesAgreement(agreement,side,o.minAgreement),
        evidence:ev.available,event:ev.eventAllowed,fundamental,cost:ev.costComplete};
      if (shadow) return {signal,allowed:signal&&Object.values(underlying).every(Boolean)};
      const totals=ev.available&&ev.costComplete?matchingTotals(context,o,side,features,ev.buckets):emptyTotals;
      const prob=distribution(totals,o.minSamples,o.evidenceMode,!ev.costComplete?'成本数据不完整':ev.missing);
      const gates={...underlying,probability:prob.known&&prob.pNet>o.minProbability,expectancy:prob.known&&prob.expectancy>0};
      return {signal,allowed:signal&&Object.values(gates).every(Boolean),prob,gates};
    };
    const long=assessment(1),short=assessment(-1);
    const side=long.signal?1:short.signal?-1:0,selected=side===1?long:side===-1?short:null;
    const stateAllowsLong=!state||(protection.exit&&state.side!==1),stateAllowsShort=!state||(protection.exit&&state.side!==-1);
    const stateAllows=side===1?stateAllowsLong:stateAllowsShort,equityAllows=context.equity===undefined||positive(context.equity);
    const canOpen=!!selected?.allowed&&stateAllows&&equityAllows;
    if (shadow) return {...protection,canOpen,side:canOpen?side:0,atr,features,evidenceBuckets:ev.buckets};
    const triggerLabel=o.triggerType==='roc'?'ROC 方向':'收盘突破';
    let entryReason=!trends.known?'已收盘数据不足，所选快慢均线未就绪':!trigger.known?'已收盘数据不足，'+triggerLabel+'未就绪':
      atr===null?'已收盘 ATR 无效，不能新增仓位':o.triggerType==='roc'?'等待收盘均线趋势与 ROC 方向条件':'等待已收盘的趋势与突破条件';
    if (selected) {
      if (!stateAllows) entryReason=side===state?.side?'已有同向仓位，不重复开仓':'必须先触发原仓退出，不直接反手';
      else if (!equityAllows) entryReason='账户权益不足，不能新增仓位';
      else if (!ev.eventAllowed) entryReason='时点事件风险要求暂停新增仓位';
      else if (!selected.gates.agreement) entryReason=agreement.state==='unknown'?'观测维度不足两项，一致度未知，等待更多数据':agreement.conflict?'六维指标存在多空冲突（无共识），归为看平观望，不新增仓位':
        (side===1?'看涨':'看跌')+'一致度 '+(100*(side===1?agreement.bull:agreement.bear)).toFixed(1)+'% 未达到设底 '+(100*o.minAgreement).toFixed(2).replace(/\.?0+$/,'')+'%';
      else if (!ev.costComplete) entryReason='资金费等历史成本数据不完整，不能开仓';
      else if (!ev.available) entryReason=ev.missing;
      else if (!selected.gates.fundamental) entryReason='时点基本面与拟交易方向冲突';
      else if (!selected.prob.known) entryReason='信号之前成熟的同组样本不足，不输出开仓概率';
      else if (!selected.gates.probability) entryReason='历史成本后净胜率未严格超过 '+(100*o.minProbability).toFixed(2).replace(/\.?0+$/,'')+'% 阈值';
      else if (!selected.gates.expectancy) entryReason='历史每笔净期望不为正';
      else entryReason=direction(side)+'趋势与'+triggerLabel+'成立，净胜率严格超过阈值且每笔净期望为正';
    }
    const reverse=canOpen&&!!state,exit=protection.exit;
    const reason=exit?protection.exitReason+(reverse?'；先平仓再开反向仓':side&&side!==state?.side?'；'+entryReason:''):
      state?'未触发退出，继续持有；'+entryReason:entryReason;
    const focus=side||state?.side||(ind.fast[i]>=ind.slow[i]?1:-1);
    const focusProb=focus===1?long.prob:short.prob;
    const evidenceIds=ev.snapshot?[ev.snapshot.id]:[];
    const pending=reverse?(side===1?'reverseLong':'reverseShort'):exit?action(state.side,false):canOpen?action(side,true):null;
    const formula=Object.freeze({maType:o.maType,triggerType:o.triggerType,fast:o.fast,slow:o.slow,breakout:o.breakout,minAgreement:o.minAgreement,
      fastValue,slowValue,close:valueOrNull(b.close),upper:trigger.upper,lower:trigger.lower,roc:trigger.value,
      stateAllowsLong,stateAllowsShort,equityAllows});
    const d={...protection,side,canOpen,atr,formula,agreement,minAgreement:o.minAgreement,time:decisionAt,decisionAt,barTime:b.time,
      assetId:o.assetId,period:o.period,index:i,longSignal:long.signal,shortSignal:short.signal,
      reason,entryReason,features,evidence:ev.snapshot,evidenceStatus:ev.status,evidenceIds,evidenceBuckets:ev.buckets,
      minProbability:o.minProbability,evidenceMode:o.evidenceMode,costComplete:ev.costComplete,
      probability:focusProb,probabilities:{long:long.prob,short:short.prob},gates:{long:long.gates,short:short.gates},
      configHash:o[normalized],strategyVersion,pending,
      decisionId:JSON.stringify([o.assetId,o.period,decisionAt,o[normalized]]),
      questions:{entry:{allowed:canOpen,text:entryReason},
        hold:{allowed:!!state&&!exit,text:state?(exit?'退出已触发，不再继续持有':'保护线与收盘退出条件均未触发，继续持有'):'当前空仓，无需持有'},
        exit:{allowed:exit,text:exit?protection.exitReason:state?'等待触及保护线或连续收盘穿越快线':'当前空仓，无持仓可退出'},
        reverse:{allowed:reverse,text:reverse?'先平原仓；确认后独立开反向仓':exit&&side&&side!==state?.side?'仅退出原仓；'+entryReason:'须先触发原仓退出，再通过反向开仓门槛'}}};
    d.decisionSnapshot={decisionId:d.decisionId,time:d.time,assetId:d.assetId,period:d.period,side:focus,
      configHash:d.configHash,strategyVersion,pNet:focusProb.pNet,grossP:focusProb.grossP,n:focusProb.n,low:focusProb.low,high:focusProb.high,
      expectancy:focusProb.expectancy,minProbability:d.minProbability,evidenceMode:d.evidenceMode,evidenceIds,
      costComplete:d.costComplete,canOpen,formula,agreement,liveMetrics:context.liveMetrics??null,minAgreement:o.minAgreement,reason:canOpen?entryReason:reason};
    return d;
  }

  function requirePreparedConfig(context,o) {
    if(context.strategyKey!==undefined&&context.strategyKey!==o[configKey]){
      throw Error('策略配置已更改，请重新计算已收盘指标及影子样本。');
    }
  }

  function configForContext(context,config) {
    const assetId=context.assetId??config.assetId??null,period=context.period??config.period;
    return config[normalized]&&assetId===config.assetId&&period===config.period?config:optionsFor({...config,assetId,...(period===undefined?{}:{period})});
  }

  function evaluate(context,state=null,config={}) {
    const o=configForContext(context,config);
    requirePreparedConfig(context,o);
    const {bars,indicators:ind}=context,i=context.index??bars?.length-1,b=bars?.[i];
    if (!b||!ind||!Number.isInteger(i)) throw Error('收盘决策需要有效的 K 线、指标与索引。');
    const decisionAt=context.decisionAt??b.time+o.barSeconds;
    if (!finite(decisionAt)||decisionAt!==b.time+o.barSeconds) throw Error('决策时间必须是对应的 K 线收盘时点。');
    const sample=context.liveMetrics??o.liveMetrics;
    const closed=context.index===i&&context.decisionAt===decisionAt?context:{...context,index:i,decisionAt};
    return evaluatePolicy(sample?{...closed,liveMetrics:metricsAt(sample,o,decisionAt)}:closed,state,o,false);
  }

  const emptyFunding=Object.freeze([]),fundingScope=new WeakMap(),delayedRows=new WeakMap(),firstFundingGap=new WeakMap();
  function fundingFor(options,input=options.funding) {
    if(input==null||input===emptyFunding)return emptyFunding;
    if(fundingScope.has(input)&&fundingScope.get(input)===options.assetId)return input;
    const seen=new Map();
    if (!Array.isArray(input)) throw Error('资金费记录无效。');
    for (const f of input) {
      if (!f||!finite(f.time)||!finite(f.rate)||(f.markPrice!==undefined&&!positive(f.markPrice))||
          (f.availableAt!==undefined&&(!finite(f.availableAt)||f.availableAt<f.time))) throw Error('资金费记录无效：availableAt 若提供，必须是有限数值且不早于结算时点。');
      if (f.assetId!==undefined&&f.assetId!==options.assetId) continue;
      const availableAt=f.availableAt??f.time,old=seen.get(f.time);
      if (old&&(old.rate!==f.rate||old.markPrice!==f.markPrice||old.availableAt!==availableAt)) throw Error('同一时点的历史资金费记录冲突。');
      seen.set(f.time,Object.freeze({assetId:options.assetId,time:f.time,availableAt,rate:f.rate,markPrice:f.markPrice}));
    }
    const rows=Object.freeze([...seen.values()].sort((a,b)=>a.time-b.time));
    firstFundingGap.set(rows,rows.find((f,i)=>i>0&&f.time-rows[i-1].time>86400)?.time??Infinity);
    delayedRows.set(rows,rows.filter(f=>f.availableAt>f.time).sort((a,b)=>a.availableAt-b.availableAt||a.time-b.time));
    fundingScope.set(rows,options.assetId);return rows;
  }

  function replay(base,shadow) {
    const {bars,indicators:ind,options:o,first,funding}=base;
    const trades=[],fills=[],equity=[],stopSeries=[],decisions=[];
    let balance=o.capital,position=null,pending=null,cursor=0,peak=balance,maxDrawdown=0,current=null;
    let totalFees=0,totalSlippage=0,totalFunding=0,fundingApproximate=false,equityExhausted=false;
    const benchmarkQuantity=o.capital/(bars[first].open*(1+o.slip)*(1+o.fee));
    // Settlement fixes ownership and fallback price. Publication fixes when the
    // account, closed-trade ledger and shadow estimates may first see the amount.
    const publications=base.delayedFunding,outstanding=publications.length?new Map():null;
    let publicationCursor=0;
    function postFunding(owner,item,approximate){
      balance-=item.amount;owner.funding+=item.amount;totalFunding+=item.amount;
      fundingApproximate||=approximate;
      if(owner.fundingItems===emptyFunding)owner.fundingItems=[];
      owner.fundingItems.push(item);
      const trade=owner.closedTrade;
      if(!trade)return;
      // A delayed item is credited to the original exposure, not a later position.
      trade.fundingItems=owner.fundingItems;trade.funding=owner.funding;trade.costs=trade.baseCosts+trade.funding;
      trade.netPnl=trade.grossPnl-trade.costs;trade.costReturn=trade.costs/trade.entryNotional;trade.netReturn=trade.netPnl/trade.entryNotional;
      if(owner.exitFill){owner.exitFill.costs=trade.costs;owner.exitFill.pnl=trade.netPnl;}
    }
    function disclose(time,inclusive){
      while(publicationCursor<publications.length){
        const f=publications[publicationCursor];if(inclusive?f.availableAt>time:f.availableAt>=time)break;
        publicationCursor++;
        const pendingItem=outstanding.get(f);
        if(pendingItem){postFunding(pendingItem.owner,pendingItem.item,pendingItem.approximate);outstanding.delete(f);}
      }
    }
    function chargeFunding(time,price,inclusive,approximate=false) {
      while (cursor<funding.length&&(inclusive?funding[cursor].time<=time:funding[cursor].time<time)) {
        const f=funding[cursor++];
        if (!position||f.time<=position.entryTime) continue;
        const amount=position.side*position.quantity*(f.markPrice??price)*f.rate;
        const item=Object.freeze({time:f.time,availableAt:f.availableAt,amount,costReturn:amount/position.notional});
        const estimated=approximate||f.markPrice===undefined;
        if(f.availableAt>f.time)outstanding.set(f,{owner:position,item,approximate:estimated});
        else{
          if(outstanding)disclose(f.time,true);
          postFunding(position,item,estimated);
        }
      }
      if(outstanding)disclose(time,inclusive);
    }
    function open(i,d) {
      if (position||balance<=0) return;
      const side=d.side,raw=bars[i].open,price=raw*(1+side*o.slip),distance=o.atrMultiple*d.atr;
      const stop=price-side*distance;
      if (!positive(distance)||!positive(stop)) return;
      const stopPrice=stop*(1-side*o.slip);
      const riskPerUnit=distance+Math.abs(stopPrice-stop)+(price+stopPrice)*o.fee;
      const quantity=Math.min(balance*o.riskPerTrade/riskPerUnit,balance*o.maxExposure/(price*(1+o.fee)));
      if (!positive(quantity)) return;
      const fee=quantity*price*o.fee,slippage=quantity*Math.abs(price-raw),entryDecision=d.decisionSnapshot??null;
      balance-=fee;totalFees+=fee;totalSlippage+=slippage;
      position={side,quantity,entryPrice:price,entryRaw:raw,entryIndex:i,entryTime:bars[i].time,
        entryFee:fee,entrySlippage:slippage,notional:quantity*price,funding:0,fundingItems:emptyFunding,stop,extreme:price,
        trailAsOf:d.time??null,features:d.features,evidenceBuckets:d.evidenceBuckets,entryDecision,reason:d.entryReason??''};
      if (!shadow) fills.push({assetId:o.assetId,time:bars[i].time,barTime:bars[i].time,index:i,action:action(side,true),side,
        price,quantity,fee,slippage,costs:fee+slippage,reason:d.entryReason,signalIndex:d.index,signalTime:d.time,decisionSnapshot:entryDecision,entryDecision});
    }
    function close(i,time,raw,reason,d=null) {
      const p=position,price=raw*(1-p.side*o.slip),fee=p.quantity*price*o.fee;
      const slippage=p.quantity*Math.abs(price-raw),pricePnl=p.side*p.quantity*(price-p.entryPrice);
      const grossPnl=p.side*p.quantity*(raw-p.entryRaw),baseCosts=p.entryFee+fee+p.entrySlippage+slippage,costs=baseCosts+p.funding;
      const netPnl=grossPnl-costs;
      balance+=pricePnl-fee;totalFees+=fee;totalSlippage+=slippage;
      trades.push({assetId:o.assetId,period:o.period,side:p.side,entryIndex:p.entryIndex,exitIndex:i,entryTime:p.entryTime,exitTime:time,
        entryPrice:p.entryPrice,exitPrice:price,quantity:p.quantity,entryNotional:p.notional,
        grossPnl,netPnl,costs,baseCosts,baseCostReturn:baseCosts/p.notional,fundingItems:p.fundingItems,
        fees:p.entryFee+fee,funding:p.funding,slippage:p.entrySlippage+slippage,
        grossReturn:grossPnl/p.notional,costReturn:costs/p.notional,netReturn:netPnl/p.notional,
        costComplete:costsCoveredAt({bars,decisionAt:time},o,funding),
        features:p.features,evidenceBuckets:p.evidenceBuckets,entryReason:p.reason,exitReason:reason,
        entryDecision:p.entryDecision,exitDecision:d?.decisionSnapshot??null});
      if (!shadow) fills.push({assetId:o.assetId,time,barTime:bars[i].time,index:i,action:action(p.side,false),side:p.side,
        price,quantity:p.quantity,fee,slippage,costs,pnl:netPnl,reason,signalIndex:d?.index??null,signalTime:d?.time??null,
        decisionSnapshot:d?.decisionSnapshot??null,entryDecision:p.entryDecision});
      if(outstanding){p.closedTrade=trades.at(-1);if(!shadow)p.exitFill=fills.at(-1);}
      position=null;
    }
    for (let i=first;i<bars.length;i++) {
      const b=bars[i],decisionAt=b.time+o.barSeconds;
      chargeFunding(b.time,b.open,true);
      let stopped=false;
      if (position&&(position.side===1?b.open<=position.stop:b.open>=position.stop)) {
        close(i,b.time,b.open,'跳空越过保护线，按开盘可成交价退出');stopped=true;
      }
      if (pending) {
        if (pending.exit&&position) close(i,b.time,b.open,pending.exitReason,pending);
        if (pending.canOpen&&!stopped) open(i,pending);
      }
      const activeStop=position?.stop??null,activeSide=position?.side??0;
      const hit=position&&(position.side===1?b.low<=position.stop:b.high>=position.stop);
      // OHLC does not reveal the intra-bar stop time. Its outcome becomes
      // observable at the close; funding/stop order within the bar is estimated.
      chargeFunding(decisionAt,b.close,false,!!hit);
      if (hit) { close(i,decisionAt,position.stop,'价格触及已生效的 ATR 保护线（根内成交，时间按收盘记）');stopped=true; }
      // A position surviving the close owes/receives that boundary settlement
      // even if this is the last bar. The advanced cursor prevents a second charge at the next open.
      if(position||outstanding)chargeFunding(decisionAt,b.close,true,false);
      const value=balance+(position?position.side*position.quantity*(b.close-position.entryPrice):0);
      const context={assetId:o.assetId,period:o.period,bars,indicators:ind,index:i,decisionAt,
        funding,evidenceIndex:base.evidenceIndex,sampleIndex:base.sampleIndex,equity:value};
      const d=shadow?evaluatePolicy(context,position,o,true):evaluate(context,position,o);
      if (position) { position.stop=d.stop;position.extreme=d.extreme;position.trailAsOf=d.trailAsOf; }
      pending=d.canOpen||d.exit?d:null;
      if (shadow) continue;
      peak=Math.max(peak,value);maxDrawdown=Math.max(maxDrawdown,1-value/peak);equityExhausted||=value<=0;
      equity.push({time:b.time,value,benchmark:benchmarkQuantity*b.close});
      stopSeries.push({time:b.time,value:activeStop,stop:activeStop,side:activeSide});
      decisions.push(d);
      current={position:position?(position.side===1?'long':'short'):'flat',quantity:position?.quantity??0,
        entryPrice:position?.entryPrice??null,stop:position?.stop??null,reason:stopped?'本根已执行保护性退出；'+d.reason:d.reason,
        pending:d.pending,pendingSide:d.canOpen?d.side:0,asOf:d.time,features:d.features,signals:{long:d.longSignal,short:d.shortSignal},
        questions:stopped?{...d.questions,exit:{allowed:true,text:'本根已执行保护性退出'}}:d.questions,
        probability:d.probability,gates:d.gates,evidence:d.evidence,evidenceStatus:d.evidenceStatus,evidenceIds:d.evidenceIds,decision:d};
    }
    return {trades,fills,equity,stopSeries,decisions,current,position,maxDrawdown,totalFees,totalSlippage,totalFunding,fundingApproximate,equityExhausted};
  }

  const prepared=new WeakMap();
  function prepare(input,inputOptions={}) {
    const options=optionsFor(inputOptions),bars=validateBars(input,options),ind=indicators(bars,options);
    const first=Math.max(options.startIndex,options.slow-1,options.atrPeriod-1,options.breakout);
    const base={options,bars,indicators:ind,first,evidenceIndex:indexEvidence(options.evidenceSnapshots),funding:fundingFor(options)};
    base.delayedFunding=delayedRows.get(base.funding)??emptyFunding;
    const sampleTrades=replay(base,true).trades;
    base.sampleIndex=indexSamples(sampleTrades,options.evidenceMode,base.delayedFunding.length>0);
    // The report's terminal status is display data, never an input to historical decisions.
    const costComplete=costsCoveredAt({bars,decisionAt:bars.at(-1).time+options.barSeconds},options,base.funding);
    const report={version:2,strategyVersion,options,bars,indicators:ind,sampleTrades,costComplete};
    prepared.set(report,base);
    return report;
  }

  function contextFor(report,index=report.bars.length-1) {
    const base=prepared.get(report),o=report.options;
    const bars=base?.bars??report.bars;
    if (!bars[index]) throw Error('回放索引超出已收盘行情范围。');
    return {assetId:o.assetId,period:o.period,bars,indicators:report.indicators,index,decisionAt:bars[index].time+o.barSeconds,
      strategyKey:strategyKey(o),costComplete:o.costComplete,sampleTrades:report.sampleTrades,sampleIndex:base?.sampleIndex,
      funding:base?.funding??fundingFor(o),evidenceIndex:base?.evidenceIndex,evidenceSnapshots:o.evidenceSnapshots};
  }

  function run(input,inputOptions={}) {
    const report=prepare(input,inputOptions),base=prepared.get(report),o=report.options,bars=base.bars;
    const r=replay(base,false),trades=r.trades,ending=r.equity.at(-1).value;
    const won=trades.filter(t=>t.netPnl>0),lost=trades.filter(t=>t.netPnl<0);
    const realizedPnl=sum(trades.map(t=>t.netPnl)),subgroup=side=>{
      const group=trades.filter(t=>t.side===side);
      return {closed:group.length,wins:group.filter(t=>t.netPnl>0).length,netProfit:sum(group.map(t=>t.netPnl))};
    };
    const warnings=['不模拟保证金清算，名义仓位最多为权益的 1 倍；期末未平仓按收盘估值，不造平仓。',
      '概率来自历史匹配样本，未经独立校准。当前行情快照不会倒灌历史。'];
    const costComplete=r.current?.decision?.costComplete??report.costComplete;
    if (!costComplete) warnings.push('末根收盘时历史资金费等成本覆盖不完整：该时点禁止新增仓位，不输出净获利概率。');
    if (r.equityExhausted) warnings.push('账户权益已耗尽，停止新增仓位。');
    if (r.fundingApproximate) warnings.push('部分资金费使用估算标记价，或与止损处于同根 K 线，先后顺序按退出前的仓位估算。');
    return Object.assign(report,{costComplete,capital:o.capital,from:bars[base.first].time,to:bars.at(-1).time,
      equity:r.equity,fills:r.fills,trades,stopSeries:r.stopSeries,decisions:r.decisions,current:r.current,
      probability:r.current.decision.probabilities,evidenceSource:'无概率与期望门槛的影子账本；仅取决策时点之前成熟的同组样本。',
      stats:{netReturn:ending/o.capital-1,netProfit:ending-o.capital,maxDrawdown:r.maxDrawdown,
        closed:trades.length,fills:r.fills.length,realizedPnl,wins:won.length,winRate:trades.length?won.length/trades.length:null,
        profitFactor:lost.length?sum(won.map(t=>t.netPnl))/-sum(lost.map(t=>t.netPnl)):won.length?Infinity:null,
        totalFees:r.totalFees,totalFunding:r.totalFunding,totalSlippage:r.totalSlippage,
        long:subgroup(1),short:subgroup(-1),endingEquity:ending,
        unrealizedPnl:r.position?r.position.side*r.position.quantity*(bars.at(-1).close-r.position.entryPrice):0,
        openPositionCosts:r.position?r.position.entryFee+r.position.funding:0},warnings});
  }

  function describeDirection(decision,direction) {
    const p=decision.probabilities[direction],gates=decision.gates[direction],flags=Object.values(gates);
    return {...p,G:p.avgGrossWin,L:p.avgGrossLoss,c:p.avgCost,trend:gates.trend,breakout:gates.breakout,
      enabled:gates.enabled,gates,passed:flags.filter(Boolean).length,total:flags.length,
      canOpen:decision.canOpen&&decision.side===(direction==='long'?1:-1),minProbability:decision.minProbability};
  }

  return Object.freeze({run,prepare,contextFor,evaluate,describeDirection,parseEvidenceSnapshots,optionsFor,formulaOptionsFor,formulaKeys,
    strategyKey,configHashFor,warmupBars,triggerAt,technicalAt,preview,livePreview,passesAgreement,defaults,ema,sma,probability,strategyVersion});
});
